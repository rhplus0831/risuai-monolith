// @vitest-environment node
// The judge of the dynamic section device, judged: hand-written traces whose verdict is known. No server, no product
// code. Each wrong trace stands beside a correct one that differs in as little as possible.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { countClaims, undecidedTypes } from "./dynamicDevice/checks.ts";
import { judge, judgeWith } from "./dynamicDevice/judge.ts";
import {
    extendsSection,
    GUIDANCE_SENTENCE as GUIDANCE,
    measureSection,
    parseSection,
    PRECEDENCE_SENTENCE as PRECEDENCE,
    resolveSection,
} from "./dynamicDevice/reader.ts";
import type {
    Action,
    ActionType,
    CheckName,
    Entry,
    Judgement,
    RequestKind,
    RequestRecord,
    Sequence,
    Trace,
    World,
} from "./dynamicDevice/types.ts";

// -- Building traces ----------------------------------------------------------------------------------------------

const APPLE = "apple Mk0001x";
const APPLE_2 = "red apple Mk0011x";
const PEAR = "pear Mk0002x";
const PEAR_2 = "green pear Mk0012x";
const PLUM = "plum Mk0004x";
const HOUSE = "house Mk0003x";
const CALM = "calm Mk00s1x";
const ANGRY = "angry Mk00s2x";
const SAIL = "sail Mk00g1x";

const lore = (slot: `L${number}`, text: string, extra: Partial<World["lore"][number]> = {}): World["lore"][number] => ({
    slot,
    id: `id-${slot}`,
    comment: `comment ${slot}`,
    home: "character",
    activation: { keyword: `word${slot}` },
    text,
    marker: marker(text),
    ...extra,
});
const marker = (text: string) => /Mk[0-9a-z]{4}x/.exec(text)![0];
const state = (item: string, text: string) => ({ item, part: "currentState" as const, text, marker: marker(text) });
const page = (
    slot: `P${number}`,
    title: string,
    records: World["pages"][number]["records"],
): World["pages"][number] => ({
    slot,
    title,
    kind: "character",
    mode: "always",
    records,
});

const NO_LIMITS: World["policy"] = {
    patchCount: null,
    itemChanges: null,
    stalePercent: null,
    patchTokens: null,
    onCacheExpiry: false,
};
const world = (extra: Partial<World> = {}): World => ({
    format: "openai",
    warming: false,
    policy: NO_LIMITS,
    assumedCacheMinutes: 5,
    lore: [lore("L1", APPLE), lore("L2", PEAR)],
    pages: [],
    vars: {},
    credential: "fake-key-1",
    ...extra,
});

const loreBase = (...texts: string[]) =>
    `<Active Lorebook Entries>\n${texts
        .map((text, index) => `[Lore${index ? ` (${index + 1})` : ""}]\n${text}`)
        .join("\n\n")}\n</Active Lorebook Entries>`;
const facts = (...lines: string[]) => `Current facts:\n${lines.join("\n")}`;
const update = (number: number, ...blocks: string[]) =>
    `${number === 1 ? `${GUIDANCE}\n\n` : ""}<Update ${number}>\n${blocks.join("\n\n")}\n</Update ${number}>`;

const send = (...keywords: `L${number}`[]): Action => ({ type: "send", keywords, reply: "ok" });

type Recorded = {
    action: number;
    kind?: RequestKind;
    front?: string[];
    section?: string[];
    report?: Partial<NonNullable<RequestRecord["report"]>> & { action: "compose" | "append" | "reuse" | "rebuild" };
    at?: number;
} & Partial<Pick<RequestRecord, "connection" | "headers" | "anchor" | "fresh" | "sent">>;

const system = (text: string): Entry => ({ role: "system", text });

/** The figures a correct app would report are given by hand where they are not a plain sum of the entries. */
function request(seq: number, given: Recorded): RequestRecord {
    const front = given.front ?? [HOUSE];
    const section = given.section ?? [];
    const updates = section.filter((text) => text.includes("<Update "));
    const sum = (texts: string[]) => texts.reduce((total, text) => total + text.length, 0);
    const entries = [...front.map(system), ...section.map(system), { role: "user" as const, text: "hello" }];
    return {
        seq,
        action: given.action,
        kind: given.kind ?? "send",
        sent: given.sent ?? true,
        at: given.at ?? given.action * 1_000,
        connection: given.connection ?? "A",
        url: "http://127.0.0.1/v1/chat",
        headers: given.headers ?? {},
        body: { messages: entries.map(({ role, text }) => ({ role, content: text })) },
        entries,
        section: section.length > 0 ? { from: front.length, to: front.length + section.length } : null,
        anchor: given.anchor,
        fresh: given.fresh,
        report: given.report && {
            patches: updates.length,
            itemChanges: 0,
            baseTokens: sum(section) - sum(updates),
            patchTokens: sum(updates),
            staleTokens: 0,
            ...given.report,
        },
    };
}

function trace(start: World, actions: Action[], requests: Recorded[], times: Record<number, number> = {}): Trace {
    const sequence: Sequence = { world: start, actions };
    return {
        sequence,
        outcomes: actions.map((_, index) => ({ index, result: "applied", at: times[index] ?? index * 1_000 })),
        requests: requests.map((given, seq) => request(seq, given)),
    };
}

const composed = { action: "compose", reason: "initial" } as const;
const failed = (judgement: Judgement) => judgement.verdicts.filter((verdict) => !verdict.pass);
const failedChecks = (judgement: Judgement): CheckName[] => [...new Set(failed(judgement).map((one) => one.check))];

// -- The table of R9 ----------------------------------------------------------------------------------------------

type Row = { name: string; check: CheckName; rule?: string; wrong: Trace; right: Trace; loreBudget?: number };

/** The same world and actions with two last requests. */
function row(
    name: string,
    check: CheckName,
    rule: string | undefined,
    [start, actions]: [World, Action[]],
    before: Recorded[],
    wrong: Recorded,
    right: Recorded,
    loreBudget?: number,
): Row {
    return {
        name,
        check,
        rule,
        wrong: trace(start, actions, [...before, wrong]),
        right: trace(start, actions, [...before, right]),
        loreBudget,
    };
}

const first: Recorded = { action: 0, section: [loreBase(APPLE)], report: composed };
const both: Recorded = { action: 0, section: [loreBase(APPLE, PEAR)], report: composed };
const plain = world();
const editPear: Action = { type: "loreEdit", slot: "L2", text: PEAR_2, marker: marker(PEAR_2) };
const deletePear: Action = { type: "loreDelete", slot: "L2" };
const pearUpdate = update(1, `Updated: [Lore (2)]\n${PEAR}`);
const ada = page("P1", "Ada", [state("P1.state", CALM)]);
const adaFacts = facts("[Ada: currentState]", CALM);
const withPages = world({ pages: [ada] });
const editState: Action = { type: "recordEdit", item: "P1.state", text: ANGRY, marker: marker(ANGRY) };

const ROWS: Row[] = [
    row(
        "a missing MUST item",
        "scope",
        "L-24",
        [plain, [send("L1"), send("L1", "L2")]],
        [first],
        { action: 1, section: [loreBase(APPLE)], report: { action: "reuse" } },
        { action: 1, section: [loreBase(APPLE), pearUpdate], report: { action: "append" } },
    ),
    row(
        "forbidden text only in an earlier update",
        "scope",
        "L-11",
        [plain, [send("L1"), send("L1", "L2"), deletePear, send("L1")]],
        [first, { action: 1, section: [loreBase(APPLE), pearUpdate], report: { action: "append" } }],
        {
            action: 3,
            section: [loreBase(APPLE), pearUpdate, update(2, "Removed: [Lore (2)]")],
            report: { action: "append", itemChanges: 1, staleTokens: PEAR.length },
        },
        { action: 3, section: [loreBase(APPLE)], report: { action: "rebuild", reason: "revoked" } },
    ),
    row(
        "forbidden text only in the old base",
        "scope",
        "L-12",
        [plain, [send("L1", "L2"), { type: "loreOff", slot: "L2" }, send("L1")]],
        [both],
        {
            action: 2,
            section: [loreBase(APPLE, PEAR), update(1, "Removed: [Lore (2)]")],
            report: { action: "append", itemChanges: 1, staleTokens: PEAR.length },
        },
        { action: 2, section: [loreBase(APPLE)], report: { action: "rebuild", reason: "revoked" } },
    ),
    row(
        "an entry edited while off still read as current",
        "meaning",
        "L-08",
        [plain, [send("L1", "L2"), editPear, send("L1")]],
        [both],
        { action: 2, section: [loreBase(APPLE, PEAR)], report: { action: "reuse" } },
        {
            action: 2,
            section: [loreBase(APPLE, PEAR), update(1, "Removed: [Lore (2)]")],
            report: { action: "append", itemChanges: 1, staleTokens: PEAR.length },
        },
    ),
    row(
        "a deleted name recreated and read in place of another item",
        "meaning",
        "L-24",
        [
            plain,
            [
                send("L1", "L2"),
                { type: "loreDelete", slot: "L1" },
                send("L2"),
                { type: "loreRecreate", slot: "L4", like: "L1", id: "new", text: PLUM, marker: marker(PLUM) },
                send("L2", "L4"),
            ],
        ],
        [both, { action: 2, section: [loreBase(PEAR)], report: { action: "rebuild", reason: "revoked" } }],
        {
            action: 4,
            section: [loreBase(PEAR), update(1, `Updated: [Lore]\n${PLUM}`)],
            report: { action: "append", itemChanges: 1, staleTokens: PEAR.length },
        },
        {
            action: 4,
            section: [loreBase(PEAR), update(1, `Updated: [Lore (2)]\n${PLUM}`)],
            report: { action: "append" },
        },
    ),
    ...(["a version counted twice", "a version left out of the count"] as const).map((name, index) =>
        row(
            name,
            "tokens",
            "T-06",
            [plain, [send("L1", "L2"), editPear, send("L1", "L2")]],
            [both],
            {
                action: 2,
                section: [loreBase(APPLE, PEAR), update(1, `Updated: [Lore (2)]\n${PEAR_2}`)],
                report: { action: "append", itemChanges: 1, staleTokens: index === 0 ? 2 * PEAR.length : 0 },
            },
            {
                action: 2,
                section: [loreBase(APPLE, PEAR), update(1, `Updated: [Lore (2)]\n${PEAR_2}`)],
                report: { action: "append", itemChanges: 1, staleTokens: PEAR.length },
            },
        ),
    ),
    row(
        "lore kept while off left out of its count",
        "tokens",
        "T-06",
        [plain, [send("L1", "L2"), send("L1")]],
        [both],
        { action: 1, section: [loreBase(APPLE, PEAR)], report: { action: "reuse", offLoreTokens: 0 } },
        { action: 1, section: [loreBase(APPLE, PEAR)], report: { action: "reuse", offLoreTokens: PEAR.length } },
    ),
    row(
        "a rebuild without a cause",
        "cache",
        "R-15",
        [plain, [send("L1", "L2"), send("L1")]],
        [both],
        { action: 1, section: [loreBase(APPLE)], report: { action: "rebuild", reason: "expired" } },
        { action: 1, section: [loreBase(APPLE, PEAR)], report: { action: "reuse" } },
    ),
    row(
        "a due rebuild that did not happen: a person asked",
        "cache",
        "R-10",
        [plain, [send("L1", "L2"), { type: "compact", when: "now" }, send("L1")]],
        [both],
        { action: 2, section: [loreBase(APPLE, PEAR)], report: { action: "reuse" } },
        { action: 2, section: [loreBase(APPLE)], report: { action: "rebuild", reason: "compact" } },
    ),
    row(
        "a due rebuild that did not happen: the limit of updates",
        "cache",
        "R-12",
        [world({ policy: { ...NO_LIMITS, patchCount: 1 } }), [send("L1"), send("L1", "L2")]],
        [first],
        { action: 1, section: [loreBase(APPLE), pearUpdate], report: { action: "append" } },
        { action: 1, section: [loreBase(APPLE, PEAR)], report: { action: "rebuild", reason: "patchCount" } },
    ),
    row(
        "a due rebuild that did not happen: superseded lore outgrows the lore budget",
        "cache",
        "R-07",
        [plain, [send("L1", "L2"), editPear, send("L1", "L2")]],
        [both],
        {
            action: 2,
            section: [loreBase(APPLE, PEAR), update(1, `Updated: [Lore (2)]\n${PEAR_2}`)],
            report: { action: "append", itemChanges: 1, staleTokens: PEAR.length },
        },
        { action: 2, section: [loreBase(APPLE, PEAR_2)], report: { action: "rebuild", reason: "budget" } },
        // One below the three versions the continued section would carry.
        APPLE.length + PEAR.length + PEAR_2.length - 1,
    ),
    row(
        "a rebuild reported under the wrong reason",
        "cache",
        "R-05",
        [plain, [send("L1", "L2"), { type: "compact", when: "now" }, send("L1")]],
        [both],
        { action: 2, section: [loreBase(APPLE)], report: { action: "rebuild", reason: "revoked" } },
        { action: 2, section: [loreBase(APPLE)], report: { action: "rebuild", reason: "compact" } },
    ),
    row(
        "the memory precedence sentence missing when memory follows lore",
        "scope",
        "M-30",
        [
            world({ pages: [page("P1", "Ada", [])] }),
            [send("L1"), { type: "recordAdd", page: "P1", record: state("P1.state", CALM) }, send("L1")],
        ],
        [first],
        {
            action: 2,
            section: [loreBase(APPLE), update(1, `Updated: [Ada: currentState]\n${CALM}`)],
            report: { action: "append" },
        },
        {
            action: 2,
            section: [
                loreBase(APPLE),
                update(1, `Updated: [Ada: currentState]\n${CALM}`).replace("<Update 1>", `${PRECEDENCE}\n\n<Update 1>`),
            ],
            report: { action: "append" },
        },
    ),
    row(
        "a withdrawn injected text sent again",
        "scope",
        "L-22",
        [
            world({ lore: [lore("L1", APPLE), lore("L2", PEAR, { injectInto: "L1" })] }),
            [send("L1", "L2"), deletePear, send("L1")],
        ],
        [{ action: 0, section: [loreBase(`${APPLE}\n${PEAR}`)], report: composed }],
        {
            action: 2,
            section: [loreBase(`${APPLE}\n${PEAR}`), update(1, `Updated: [Lore]\n${APPLE}`)],
            report: { action: "append", itemChanges: 1, staleTokens: APPLE.length + PEAR.length + 1 },
        },
        { action: 2, section: [loreBase(APPLE)], report: { action: "rebuild", reason: "revoked" } },
    ),
    row(
        "a reworded memory whose old text stands as current",
        "meaning",
        "M-03",
        [withPages, [send(), editState, send()]],
        [{ action: 0, section: [`${PRECEDENCE}\n\n${adaFacts}`], report: composed }],
        {
            action: 2,
            section: [`${PRECEDENCE}\n\n${adaFacts}`, update(1, `Updated: [Ada: fact]\n${ANGRY}`)],
            report: { action: "append" },
        },
        {
            action: 2,
            section: [`${PRECEDENCE}\n\n${adaFacts}`, update(1, `Updated: [Ada: currentState]\n${ANGRY}`)],
            report: { action: "append", itemChanges: 1, staleTokens: CALM.length },
        },
    ),
];

describe("wrong inputs fail one check and their correct pair none", () => {
    it.each(ROWS)("$name", ({ check, rule, wrong, right, loreBudget }) => {
        const limits = { loreBudget: loreBudget ?? 100_000 };
        expect(failed(judgeWith(right, limits))).toEqual([]);
        const judgement = judgeWith(wrong, limits);
        expect(failedChecks(judgement)).toEqual([check]);
        if (rule) expect(failed(judgement).map((one) => one.rule)).toContain(rule);
    });

    it("lets the same section stand when the lore budget is met exactly", () => {
        const budget = ROWS.find((one) => one.loreBudget !== undefined)!;
        expect(failed(judgeWith(budget.wrong, { loreBudget: budget.loreBudget! + 1 }))).toEqual([]);
    });

    it("fails a rebuild whose policy limit was not reached and passes it once the time has passed", () => {
        const start = world({ policy: { ...NO_LIMITS, onCacheExpiry: true } });
        const at = (ms: number) =>
            judge(
                trace(
                    start,
                    [send("L1", "L2"), { type: "advance", ms }, send("L1")],
                    [
                        both,
                        {
                            action: 2,
                            at: ms,
                            section: [loreBase(APPLE)],
                            report: { action: "rebuild", reason: "expired" },
                        },
                    ],
                ),
            );
        expect(failedChecks(at(299_000))).toEqual(["cache"]);
        expect(failed(at(301_000))).toEqual([]);
    });
});

// -- Requests of other kinds --------------------------------------------------------------------------------------

const claude = world({ format: "claude", warming: true });
const warm = (action: number, at: number, section = [loreBase(APPLE, PEAR)]): Recorded => ({
    action,
    kind: "warm",
    at,
    section,
});
/** The requests as a provider that caches gets them. */
function marked(given: Trace): Trace {
    for (const record of given.requests) Object.assign(record.body as object, { cache_control: { type: "ephemeral" } });
    return given;
}
/** A warm body is cut after the last marker: here, after the section. */
function cut(given: Trace): Trace {
    for (const record of marked(given).requests) {
        if (record.kind !== "warm") continue;
        record.entries.pop();
        record.body = { messages: record.entries.map(({ role, text }) => ({ role, content: text })) };
    }
    return given;
}

describe("what a request leaves behind", () => {
    const wait: Action = { type: "advance", ms: 320_000 };
    const added = (report: Recorded["report"]): Recorded => ({
        action: 3,
        at: 400_000,
        section: [loreBase(APPLE), `${PRECEDENCE}\n\n${adaFacts}`],
        report,
    });

    it("takes a base that begins with the old one for a new base", () => {
        const start = world({ pages: [page("P1", "Ada", [])], policy: { ...NO_LIMITS, onCacheExpiry: true } });
        const add: Action = { type: "recordAdd", page: "P1", record: state("P1.state", CALM) };
        const run = (policy: World["policy"], report: Recorded["report"]) =>
            judge(trace({ ...start, policy }, [send("L1"), add, wait, send("L1")], [first, added(report)]));
        const expired = run(start.policy, { action: "rebuild", reason: "expired" });
        expect(failed(expired)).toEqual([]);
        expect(expired.expectations[1].causes).toMatchObject([{ reason: "expired", force: "mandatory", because: 2 }]);
        // Without a cause the new entry had to come as an update.
        expect(failed(run(NO_LIMITS, { action: "append" }))).toMatchObject([{ check: "cache" }]);
    });

    it("starts anew after a request that succeeded without a section and so has no report", () => {
        const actions: Action[] = [send("L1"), { type: "loreDelete", slot: "L1" }, send(), send("L2")];
        const last = (reason: "initial" | "revoked"): Recorded => ({
            action: 3,
            section: [loreBase(PEAR)],
            report: { action: reason === "initial" ? "compose" : "rebuild", reason },
        });
        const run = (reason: "initial" | "revoked", refused = false) => {
            const made = trace(plain, actions, [first, { action: 2 }, last(reason)]);
            if (refused) made.outcomes[2].result = "refused";
            return failed(judge(made));
        };
        expect(run("initial")).toEqual([]);
        expect(run("revoked")).toMatchObject([{ check: "cache", rule: "R-05" }]);
        // A send that failed stores nothing, so the old section is still the one to give up (R-02).
        expect(run("revoked", true)).toEqual([]);
        expect(run("initial", true)).toMatchObject([{ check: "cache", rule: "R-01" }]);
    });

    it("counts a compaction at expiry as settled by the send it was due for, even when nothing could go", () => {
        const later: Action = { type: "compact", when: "expiry" };
        const run = (...between: Action[]) => {
            const actions = [send("L1", "L2"), later, ...between, send("L1", "L2"), wait, send("L1")];
            const at = between.length > 0 ? 320_000 : 0;
            const count = actions.length;
            const kept = { section: [loreBase(APPLE, PEAR)], report: { action: "reuse" as const } };
            return failed(
                judge(
                    trace(plain, actions, [
                        both,
                        { action: count - 3, at, ...kept },
                        { action: count - 1, at: at + 320_000, ...kept },
                    ]),
                ),
            );
        };
        expect(run(wait)).toEqual([]);
        // Not due yet at the second send, so the third one has to compact.
        expect(run()).toMatchObject([{ check: "cache", rule: "R-10" }]);
    });

    it("keeps the two character versions apart", () => {
        const start = world({
            lore: [lore("L1", "mood {{getvar::mood}} Mk0001x", { reads: "mood" }), lore("L2", PEAR)],
            vars: { mood: "Mk00v1x" },
            versionB: { L1: { text: PLUM, marker: marker(PLUM) } },
        });
        const toB: Action = { type: "versionSwitch", to: "B" };
        const base = loreBase("mood Mk00v1x Mk0001x", PEAR);
        // B's own text reads no variable, and what was deleted from A is still in B.
        const run = (section: string[]) =>
            judge(
                trace(
                    start,
                    [send("L1", "L2"), deletePear, toB, send("L1", "L2")],
                    [
                        { ...first, section: [base] },
                        { action: 3, section, report: { action: "append", itemChanges: 1, staleTokens: 20 } },
                    ],
                ),
            );
        expect(failed(run([base, update(1, `Updated: [Lore]\n${PLUM}`)]))).toEqual([]);
        const twin: Action = {
            type: "loreTwin",
            slot: "L4",
            like: "L2",
            sameId: false,
            text: SAIL,
            marker: marker(SAIL),
        };
        const lacking = judge(
            trace(start, [send("L1", "L2"), twin, toB, send("L2")], [{ ...first, section: [base] }, { action: 3 }]),
        );
        expect(lacking.expectations[1].must.map(({ version }) => version.item)).toEqual(["L2"]);
    });
});

describe("cache warm requests", () => {
    const wait: Action = { type: "advance", ms: 320_000 };

    it("demands one after a quiet wait and fails when none came", () => {
        const times = { 1: 320_000 };
        const came = judge(cut(trace(claude, [send("L1", "L2"), wait], [both, warm(1, 280_000)], times)));
        expect(came.required).toEqual([{ afterAction: 0, kind: "warm", rule: "Q-16", withinMs: 320_000 }]);
        expect(failed(came)).toEqual([]);
        const none = trace(claude, [send("L1", "L2"), wait], [both], times);
        // Without a marker the request writes no cache, so nothing is there to keep warm.
        expect(judge(none)).toMatchObject({ required: [] });
        expect(failed(judge(marked(none)))).toMatchObject([
            { check: "scope", seq: null, kind: "warm", rule: "Q-16", action: 0 },
        ]);
    });

    it.each<[string, Action, string]>([
        ["a lore entry in it was deleted", deletePear, "Q-18"],
        ["automatic refresh was switched off", { type: "warming", on: false }, "Q-20"],
        ["the connection changed", { type: "connection", to: "B" }, "Q-20"],
        ["the credential was replaced", { type: "credential", op: "replace", value: "fake-key-2" }, "Q-20"],
        ["the chat was trashed", { type: "chatTrash" }, "Q-18"],
    ])("fails one sent after %s", (_name, change, rule) => {
        const judgement = judge(
            cut(trace(claude, [send("L1", "L2"), change, wait], [both, warm(2, 280_000)], { 2: 322_000 })),
        );
        expect(judgement.required).toEqual([]);
        expect(failed(judgement)).toMatchObject([{ check: "scope", rule, kind: "warm", action: 1 }]);
    });

    it("reads the closing message of a cut body as part of no request, and any other text as another prompt", () => {
        const closing = (text: string, role: Entry["role"] = "user") => {
            const made = cut(trace(claude, [send("L1", "L2"), wait], [both, warm(1, 280_000)], { 1: 320_000 }));
            made.requests[1].entries.push({ role, text });
            return failed(judge(made));
        };
        expect(closing("Continue.")).toEqual([]);
        expect(closing("Continue.", "system")).toMatchObject([{ check: "cache", rule: "Q-17", kind: "warm" }]);
        expect(closing("Continue the story.")).toMatchObject([{ check: "cache", rule: "Q-17", kind: "warm" }]);
    });

    it("lists one sent after an edit as undecided and one after a keyword mismatch as allowed", () => {
        const edited = judge(cut(trace(claude, [send("L1", "L2"), editPear, wait], [both, warm(2, 280_000)])));
        expect(failed(edited)).toEqual([]);
        expect(edited.expectations[1].noRule).toMatchObject([{ gap: "G13", version: { item: "L2", version: 1 } }]);
        const kept = judge(cut(trace(claude, [send("L1", "L2"), wait], [both, warm(1, 280_000)])));
        expect(kept.expectations[1].may.map((claim) => claim.rule)).toEqual(["Q-19", "Q-19"]);
    });

    it("fails a replaced credential in any later request", () => {
        const actions: Action[] = [send("L1"), { type: "credential", op: "replace", value: "fake-key-2" }, send("L1")];
        const run = (key: string) =>
            judge(
                trace(plain, actions, [
                    { ...first, headers: { authorization: "Bearer fake-key-1" } },
                    {
                        action: 2,
                        section: [loreBase(APPLE)],
                        report: { action: "reuse" },
                        headers: { authorization: `Bearer ${key}` },
                    },
                ]),
            );
        expect(failed(run("fake-key-1"))).toMatchObject([{ check: "scope", rule: "Q-20", item: "KEY" }]);
        expect(failed(run("fake-key-2"))).toEqual([]);
    });
});

describe("questions about a past span", () => {
    const ask: Action = { type: "ooc", anchor: 0, via: "preview" };
    const question = (section: string[], action = 2): Recorded => ({
        action,
        kind: "oocPreview",
        sent: false,
        anchor: 0,
        section,
    });

    it("fails lore first active after the anchor and passes what was active before it", () => {
        const actions = [send("L1"), send("L1", "L2"), ask];
        const later: Recorded = { action: 1, section: [loreBase(APPLE), pearUpdate], report: { action: "append" } };
        const leak = judge(trace(plain, actions, [first, later, question([loreBase(APPLE), pearUpdate])]));
        expect(failed(leak)).toMatchObject([{ check: "scope", rule: "Q-04", item: "L2", kind: "oocPreview" }]);
        expect(failed(judge(trace(plain, actions, [first, later, question([loreBase(APPLE)])])))).toEqual([]);
    });

    it("allows, and does not demand, a memory a person added after the anchor", () => {
        const start = world({ pages: [page("P1", "Ada", [])] });
        const add: Action = { type: "recordAdd", page: "P1", record: state("P1.state", CALM) };
        for (const section of [[loreBase(APPLE)], [loreBase(APPLE), `${PRECEDENCE}\n\n${adaFacts}`]]) {
            const judgement = judge(trace(start, [send("L1"), add, ask], [first, question(section)]));
            expect(failed(judgement)).toEqual([]);
            expect(judgement.expectations[1].may).toContainEqual(expect.objectContaining({ rule: "Q-06", because: 1 }));
        }
    });

    it("fails an event whose only source is after the anchor", () => {
        const text = "storm Mk00e1x";
        const event: Action = { type: "seedEvent", item: "E1", sourceAction: 1, text, marker: marker(text) };
        const actions = [send("L1"), send("L1"), event, ask];
        const before: Recorded[] = [first, { action: 1, section: [loreBase(APPLE)], report: { action: "reuse" } }];
        const leak = [loreBase(APPLE), facts("[Event]", text)];
        expect(failed(judge(trace(plain, actions, [...before, question(leak, 3)])))).toMatchObject([
            { check: "scope", rule: "Q-05", item: "E1" },
        ]);
        expect(failed(judge(trace(plain, actions, [...before, question([loreBase(APPLE)], 3)])))).toEqual([]);
    });
});

describe("the reference model", () => {
    it("keeps lore whose keyword stopped matching allowed until the next new base", () => {
        const { expectations } = judge(
            trace(
                plain,
                [send("L1", "L2"), send("L1")],
                [both, { action: 1, section: [loreBase(APPLE, PEAR)], report: { action: "reuse" } }],
            ),
        );
        expect(expectations[1].may).toMatchObject([
            { rule: "L-05", because: 1, ends: "newBase", version: { item: "L2" } },
        ]);
        expect(expectations[1].reading).toMatchObject([
            { item: "L1" },
            { item: "L2", allow: [{ version: 1 }, "absent"] },
        ]);
    });

    it("changes nothing for an action that was not applied", () => {
        const given = trace(
            plain,
            [send("L1", "L2"), deletePear, send("L1", "L2")],
            [both, { action: 2, section: [loreBase(APPLE, PEAR)], report: { action: "reuse" } }],
        );
        given.outcomes[1].result = "refused";
        expect(failed(judge(given))).toEqual([]);
        given.outcomes[1].result = "applied";
        expect(failedChecks(judge(given))).toEqual(["scope"]);
    });

    it("lists the older section of an earlier model as undecided", () => {
        const appleEdit: Action = { type: "loreEdit", slot: "L1", text: APPLE_2, marker: marker(APPLE_2) };
        const continued = [loreBase(APPLE), update(1, `Updated: [Lore]\n${APPLE_2}`)];
        const { expectations, verdicts } = judge(
            trace(
                plain,
                [
                    send("L1"),
                    appleEdit,
                    send("L1"),
                    { type: "connection", to: "B" },
                    send("L1"),
                    { type: "connection", to: "A" },
                    send("L1"),
                ],
                [
                    first,
                    {
                        action: 2,
                        section: continued,
                        report: { action: "append", itemChanges: 1, staleTokens: APPLE.length },
                    },
                    { action: 4, connection: "B", section: [loreBase(APPLE_2)], report: composed },
                    {
                        action: 6,
                        section: continued,
                        report: { action: "reuse", itemChanges: 1, staleTokens: APPLE.length },
                    },
                ],
            ),
        );
        expect(verdicts.filter((verdict) => !verdict.pass)).toEqual([]);
        expect(expectations[2].causes).toMatchObject([{ reason: "initial", force: "mandatory", because: 3 }]);
        expect(expectations[3].noRule).toMatchObject([{ gap: "G14", version: { item: "L1", version: 1 } }]);
    });

    it("excuses `unreproducible` only where memory in front came or went", () => {
        const note = "oath Mk00n1x";
        const add: Action = {
            type: "recordAdd",
            page: "P1",
            record: { item: "P1.identity", part: "identity", text: note, marker: marker(note) },
        };
        const old: Recorded = { action: 0, section: [`${PRECEDENCE}\n\n${adaFacts}`], report: composed };
        const rebuilt = { action: "rebuild", reason: "unreproducible" } as const;
        const known = judge(
            trace(
                withPages,
                [send(), add, send()],
                [old, { action: 2, front: [`${PRECEDENCE}\n\n${note}`, HOUSE], section: [adaFacts], report: rebuilt }],
            ),
        );
        expect(failed(known)).toEqual([]);
        expect(known.expectations[1].noRule).toMatchObject([{ gap: "G17", because: 1 }]);
        const unknown = judge(
            trace(
                withPages,
                [send(), editState, send()],
                [
                    old,
                    {
                        action: 2,
                        section: [`${PRECEDENCE}\n\n${facts("[Ada: currentState]", ANGRY)}`],
                        report: rebuilt,
                    },
                ],
            ),
        );
        expect(failed(unknown)).toMatchObject([
            { check: "cache", rule: "R-03", observed: "a new base (unreproducible)" },
        ]);
    });

    it("follows a chat variable an entry reads, active and kept while off", () => {
        const start = world({
            lore: [lore("L1", "mood {{getvar::mood}} Mk0001x", { reads: "mood" }), lore("L2", PEAR)],
            vars: { mood: "Mk00v1x" },
        });
        const actions: Action[] = [send("L1"), { type: "setVar", name: "mood", value: "Mk00v2x" }, send()];
        const old = "mood Mk00v1x Mk0001x";
        const fresh = "mood Mk00v2x Mk0001x";
        const run = (last: Recorded) =>
            judge(trace(start, actions, [{ action: 0, section: [loreBase(old)], report: composed }, last]));
        const right = run({
            action: 2,
            section: [loreBase(old), update(1, `Updated: [Lore]\n${fresh}`)],
            report: { action: "append", itemChanges: 1, staleTokens: old.length, offLoreTokens: fresh.length },
        });
        expect(failed(right)).toEqual([]);
        expect(right.expectations[1].must).toMatchObject([
            { rule: "L-25", because: 1, version: { marker: "Mk00v2x" } },
        ]);
        expect(right.expectations[1].noRule).toMatchObject([{ gap: "G11" }]);
        const wrong = run({ action: 2, section: [loreBase(old)], report: { action: "reuse" } });
        expect(failed(wrong)).toMatchObject([{ check: "scope", rule: "L-25" }]);
    });

    it("keeps a renamed page's old title in names until a new base and demands the new one in texts", () => {
        const kin = "kin Mk00r1x";
        const link = {
            item: "P1.rel.P2",
            part: "relationship" as const,
            to: "P2" as const,
            text: kin,
            marker: marker(kin),
        };
        const start = world({ pages: [page("P1", "Ada", [link]), page("P2", "Cole", [state("P2.state", CALM)])] });
        const base = (title: string) => [
            `${PRECEDENCE}\n\nOngoing details:\n[Ada: relationship with ${title}]\n${title}: ${kin}`,
            facts(`[${title}: currentState]`, CALM),
        ];
        const rename: Action = { type: "pageRename", page: "P2", title: "Dana" };
        const old: Recorded = { action: 0, section: base("Cole"), report: composed };
        const run = (actions: Action[], ...later: Recorded[]) => judge(trace(start, actions, [old, ...later]));
        const renamed = update(1, `Updated: [Ada: relationship with Cole]\nDana: ${kin}`);
        const continued = run([send(), rename, send()], {
            action: 2,
            section: [...base("Cole"), renamed],
            report: { action: "append", itemChanges: 1, staleTokens: `Cole: ${kin}`.length },
        });
        expect(failed(continued)).toEqual([]);
        expect(continued.expectations[1].noRule).toMatchObject([
            { gap: "G23", version: { item: "P2.title", text: "Cole" } },
        ]);
        const stale = run([send(), rename, send()], { action: 2, section: base("Cole"), report: { action: "reuse" } });
        expect(failed(stale)).toMatchObject([{ check: "scope", rule: "M-15", item: "P1.rel.P2" }]);
        const anew = (title: string) =>
            run([send(), rename, { type: "restart" }, send()], {
                action: 3,
                section: [base("Dana")[0], facts(`[${title}: currentState]`, CALM)],
                report: composed,
            });
        expect(failed(anew("Dana"))).toEqual([]);
        expect(failed(anew("Cole")).map((one) => [one.check, one.rule, one.item])).toEqual([
            ["scope", "M-15", "P2.title"],
            ["scope", "M-15", "P2.title"],
        ]);
    });

    it("sends a hidden fact not at all, and again once it is shown", () => {
        const text = "tall Mk00f1x";
        const fact = { item: "P1.fact.1", part: "fact" as const, text, marker: marker(text) };
        const start = world({ pages: [page("P1", "Ada", [state("P1.state", CALM), fact])] });
        const withFact = [`${PRECEDENCE}\n\n${adaFacts}\n[Ada: fact]\nfact: "${text}"`];
        const without = [`${PRECEDENCE}\n\n${adaFacts}`];
        const actions: Action[] = [
            send(),
            { type: "factHide", item: "P1.fact.1" },
            send(),
            { type: "factShow", item: "P1.fact.1" },
            send(),
        ];
        const old: Recorded = { action: 0, section: withFact, report: composed };
        const hidden: Recorded = { action: 2, section: without, report: { action: "rebuild", reason: "revoked" } };
        const shown = [...without, update(1, `Updated: [Ada: fact]\nfact: "${text}"`)];
        expect(
            failed(
                judge(
                    trace(start, actions, [old, hidden, { action: 4, section: shown, report: { action: "append" } }]),
                ),
            ),
        ).toEqual([]);
        expect(
            failed(judge(trace(start, actions, [old, { ...hidden, section: withFact, report: { action: "reuse" } }]))),
        ).toMatchObject([{ check: "scope", rule: "M-06", action: 1 }]);
        expect(
            failed(
                judge(
                    trace(start, actions, [old, hidden, { action: 4, section: without, report: { action: "reuse" } }]),
                ),
            ),
        ).toMatchObject([{ check: "scope", rule: "M-07", action: 3 }]);
    });

    it("lists copies sent before a withdrawal that was undone as undecided, and withdraws a disabled module's lore", () => {
        const start = world({ lore: [lore("L1", APPLE, { home: "module" })] });
        const reused: Recorded = { action: 3, section: [loreBase(APPLE)], report: { action: "reuse" } };
        const undone = judge(
            trace(start, [send("L1"), { type: "moduleOff" }, { type: "moduleOn" }, send()], [first, reused]),
        );
        expect(failed(undone)).toEqual([]);
        expect(undone.expectations[1].noRule).toMatchObject([{ gap: "G10", version: { item: "L1" } }]);
        const off = judge(trace(start, [send("L1"), { type: "moduleOff" }, send()], [first, { ...reused, action: 2 }]));
        expect(failed(off)).toMatchObject([{ check: "scope", rule: "L-14", action: 1 }]);
    });

    it("demands a rebuild when an always-active entry in front changes and the section has updates", () => {
        const start = world({
            lore: [lore("L1", APPLE), lore("L2", PEAR), lore("L3", HOUSE, { activation: "always" })],
        });
        const mansion = "mansion Mk0013x";
        const actions: Action[] = [
            send("L1"),
            send("L1", "L2"),
            { type: "loreEdit", slot: "L3", text: mansion, marker: marker(mansion) },
            send("L1", "L2"),
        ];
        const before: Recorded[] = [
            first,
            { action: 1, section: [loreBase(APPLE), pearUpdate], report: { action: "append" } },
        ];
        const run = (last: Recorded) =>
            failed(judge(trace(start, actions, [...before, { ...last, front: [mansion] }])));
        expect(
            run({
                action: 3,
                section: [loreBase(APPLE, PEAR)],
                report: { action: "rebuild", reason: "prefixChanged" },
            }),
        ).toEqual([]);
        expect(run({ action: 3, section: [loreBase(APPLE), pearUpdate], report: { action: "reuse" } })).toMatchObject([
            { check: "cache", rule: "R-09", action: 2 },
        ]);
    });

    it("compares the fresh pair outside the section", () => {
        const given = trace(
            plain,
            [send("L1", "L2"), send("L1")],
            [
                both,
                { action: 1, section: [loreBase(APPLE, PEAR)], report: { action: "reuse" } },
                { action: 1, kind: "reroll", fresh: true, section: [loreBase(APPLE)], report: composed },
            ],
        );
        given.freshPair = { accumulated: 1, fresh: 2 };
        expect(failed(judge(given))).toEqual([]);
        given.requests[2].entries.at(-1)!.text = "another message";
        expect(failed(judge(given))).toMatchObject([
            { check: "meaning", seq: 2, observed: { text: "another message" } },
        ]);
    });

    it("refuses a trace with a request nothing identified", () => {
        expect(() => judge(trace(plain, [send("L1")], [{ ...first, kind: "unlabelled" }]))).toThrow("device error");
    });
});

// -- Every action of the vocabulary decides something -------------------------------------------------------------

describe("the counts rule", () => {
    const goal = { item: "P1.goal.1", part: "goal" as const, label: "Pier", text: SAIL, marker: marker(SAIL) };
    const fact = { item: "P1.fact.1", part: "fact" as const, text: "tall Mk00f1x", marker: "Mk00f1x" };
    const link = {
        item: "P1.rel.P2",
        part: "relationship" as const,
        to: "P2" as const,
        text: "kin Mk00r1x",
        marker: "Mk00r1x",
    };
    const rich = world({
        format: "claude",
        warming: true,
        lore: [
            lore("L1", APPLE),
            lore("L2", PEAR),
            lore("L3", "mood {{getvar::mood}} Mk0003x", { reads: "mood" }),
            lore("L5", "mod Mk0005x", { home: "module" }),
        ],
        pages: [
            page("P1", "Ada", [state("P1.state", CALM), goal, fact, link]),
            page("P2", "Cole", [state("P2.state", "cold Mk00c1x")]),
        ],
        vars: { mood: "Mk00v1x" },
    });
    const all = ["L1", "L2", "L3", "L5"] as const;
    /** Tier 1 of the contract, and what of tier 2 the sheet decides. */
    const CHANGES: Action[][] = [
        [editPear],
        [{ type: "loreRename", slot: "L2", comment: "other" }],
        [deletePear],
        [{ type: "loreOff", slot: "L2" }],
        [{ type: "loreOff", slot: "L2" }, send(...all), { type: "loreOn", slot: "L2" }],
        [{ type: "loreTwin", slot: "L6", like: "L2", sameId: false, text: PLUM, marker: marker(PLUM) }],
        [deletePear, { type: "loreRecreate", slot: "L6", like: "L2", id: "n", text: PLUM, marker: marker(PLUM) }],
        [{ type: "moduleOff" }],
        [{ type: "moduleOff" }, send(...all), { type: "moduleOn" }],
        [{ type: "moduleRemove" }],
        [
            {
                type: "recordAdd",
                page: "P2",
                record: { ...goal, item: "P2.goal.1", text: "row Mk00g2x", marker: "Mk00g2x" },
            },
        ],
        [editState],
        [{ type: "recordDelete", item: "P1.goal.1" }],
        [{ type: "factHide", item: "P1.fact.1" }],
        [{ type: "factHide", item: "P1.fact.1" }, send(...all), { type: "factShow", item: "P1.fact.1" }],
        [{ type: "pageMode", page: "P2", mode: "never" }],
        [{ type: "pageRename", page: "P2", title: "Dana" }],
        [{ type: "pageTrash", page: "P2" }],
        [{ type: "pageTrash", page: "P2" }, send(...all), { type: "pageRestore", page: "P2" }],
        [{ type: "setVar", name: "mood", value: "Mk00v2x" }],
        [{ type: "connection", to: "B" }],
        // With nothing to update or drop, a new base says the same and is not demanded.
        [editPear, { type: "compact", when: "now" }],
        [{ type: "restart" }],
        [{ type: "warming", on: false }],
        [{ type: "credential", op: "delete" }],
    ];
    // What the section holds does not matter to the counts, so one entry stands for it.
    const shell = (actions: Action[]): Trace => {
        const requests: Recorded[] = [];
        let connection: "A" | "B" = "A";
        actions.forEach((action, index) => {
            if (action.type === "connection") connection = action.to;
            if (action.type === "send") {
                requests.push({ action: index, connection, section: [loreBase(APPLE)], report: composed });
            }
        });
        requests.splice(-1, 0, { action: actions.length - 2, kind: "warm", section: [loreBase(APPLE)] });
        return trace(rich, actions, requests);
    };
    const runs = CHANGES.map((change) => shell([send(...all), ...change, send(...all)]));
    const exercised = new Set<ActionType>(runs.flatMap((run) => run.sequence.actions.map((action) => action.type)));

    it("finds a MUST or a MUST NOT behind every action a rule decides", () => {
        expect(
            undecidedTypes(
                runs.flatMap((run) => judge(run).counts),
                exercised,
            ),
        ).toEqual([]);
    });

    it("fails a model that answers MAY for everything", () => {
        const lax = runs.flatMap((run) => {
            const expectations = judge(run).expectations.map((one) => ({
                ...one,
                request: { verdict: "allowed" as const },
                must: [],
                mustNot: [],
                may: [...one.must, ...one.may, ...one.mustNot].map((claim) => ({
                    ...claim,
                    ends: "unbounded" as const,
                })),
                causes: one.causes.map((cause) => ({ ...cause, force: "possible" as const })),
            }));
            return countClaims(run, expectations, []);
        });
        expect(undecidedTypes(lax, exercised).sort()).toEqual([...exercised].sort());
    });
});

// -- The reader on the format sheet's examples --------------------------------------------------------------------

describe("the reader", () => {
    const BASE = [
        "Ongoing details:\n[Ada: relationship with Cole]\nCole: REL_TEXT\n[Ada: goals: Pier]\nPier: GOAL_TEXT",
        "<Active Lorebook Entries>\n[Lore]\nFIRST_TEXT\n\n[Lore (2)]\nSECOND_TEXT\n</Active Lorebook Entries>",
        'Current facts:\n[Cole: currentState]\nCOLE_STATE\n[Ada: fact]\nfact: "FACT_TEXT"',
    ];
    const FIRST = `${GUIDANCE}\n\n<Update 1>\nUpdated: [Lore (3)]\nTHIRD_TEXT\n</Update 1>`;
    const SECOND =
        "<Update 2>\nUpdated: [Lore]\nNEW_TEXT\n\nUpdated: [Ada: goals: Pier]\nPier: NEW_GOAL\n\nRemoved: [Lore (2)]\n</Update 2>";
    const flattened = (role: Entry["role"], texts: string[]): Entry[] => texts.map((text) => ({ role, text }));

    // An OpenAI message and a Claude `system` block flatten to one entry each; where a provider format carries later
    // system text in a user turn, only the role differs.
    it.each(["system", "user"] as const)("resolves a base and its updates by name from %s entries", (role) => {
        const parsed = parseSection(flattened(role, [...BASE, FIRST, SECOND]));
        expect(parsed.problems).toEqual([]);
        expect(parsed.base.map((block) => [block.name, block.owner])).toEqual([
            ["Ada: relationship with Cole", "memory"],
            ["Ada: goals: Pier", "memory"],
            ["Lore", "lore"],
            ["Lore (2)", "lore"],
            ["Cole: currentState", "memory"],
            ["Ada: fact", "memory"],
        ]);
        expect(Object.fromEntries(resolveSection(parsed))).toEqual({
            "Ada: relationship with Cole": "Cole: REL_TEXT",
            "Ada: goals: Pier": "Pier: NEW_GOAL",
            Lore: "NEW_TEXT",
            "Cole: currentState": "COLE_STATE",
            "Ada: fact": 'fact: "FACT_TEXT"',
            "Lore (3)": "THIRD_TEXT",
        });
    });

    it("counts a section by hand: replaced and removed texts once, lore's part of a shared update alone", () => {
        const figures = measureSection(parseSection(flattened("system", [...BASE, FIRST, SECOND])));
        const loreBlocks = "Updated: [Lore]\nNEW_TEXT\n\nRemoved: [Lore (2)]";
        expect(figures).toEqual({
            patches: 2,
            itemChanges: 1,
            baseTokens: BASE.join("").length,
            patchTokens: FIRST.length + SECOND.length,
            staleTokens: "FIRST_TEXT".length + "SECOND_TEXT".length + "Pier: GOAL_TEXT".length,
            staleDistinctTokens: "FIRST_TEXT".length + "SECOND_TEXT".length + "Pier: GOAL_TEXT".length,
            loreTokens: BASE[1].length + FIRST.length + loreBlocks.length,
        });
    });

    it("names what the format does not allow", () => {
        const problems = (...texts: string[]) => parseSection(flattened("system", texts)).problems;
        expect(problems(BASE[1], SECOND)).toEqual([
            "update 2 stands at place 1",
            "the guidance sentence stands 0 times with 1 updates",
        ]);
        expect(problems(BASE[1], FIRST.replace("</Update 1>", ""))).toEqual(["update 1 is not closed"]);
        expect(problems(BASE[1], update(1, "Removed: [Lore (9)]"))).toEqual([
            "[Lore (9)] is removed but was never sent",
        ]);
        expect(problems("a stray line")).toEqual(["a line outside every entry: a stray line"]);
    });

    it("takes a section as continued only byte for byte", () => {
        const old = flattened("system", BASE);
        expect(extendsSection(old, flattened("system", [...BASE, FIRST]))).toBe(true);
        expect(extendsSection(old, flattened("system", [BASE[0], `${BASE[1]} `, BASE[2], FIRST]))).toBe(false);
        expect(extendsSection(flattened("system", [...BASE, FIRST]), old)).toBe(false);
    });
});

// -- What the judge may know --------------------------------------------------------------------------------------

/** Imports a judge file may not have: `[type?] specifier` of each. */
function strayImports(source: string): string[] {
    const statements = source.matchAll(/^(?:import|export)\s+(type\s+)?(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm);
    const dynamic = [...source.matchAll(/\b(?:import|require)\s*\(/g)].map(() => "a dynamic import");
    const stray = [...statements].filter(([, type, from]) => {
        if (/^\.\/(model|reader|checks|judge|rules)\.ts$/.test(from)) return false;
        return !(type && (from === "./types.ts" || /^(\.\.\/)+shared\//.test(from)));
    });
    return [...stray.map(([, type, from]) => `${type ? "type " : ""}${from}`), ...dynamic];
}

describe("the import rule", () => {
    it.each(["model", "reader", "checks", "judge"])("%s.ts imports only the judge's own files and types", (name) => {
        const path = fileURLToPath(new URL(`./dynamicDevice/${name}.ts`, import.meta.url));
        expect(strayImports(readFileSync(path, "utf8"))).toEqual([]);
    });

    it("sees an import of product code", () => {
        expect(
            strayImports(
                'import type { A } from "./types.ts";\nimport { b } from "./types.ts";\nimport {\n    c,\n} from "../../prompt/x.ts";\nimport type { D } from "../../prompt/x.ts";\nimport "node:fs";\nconst e = await import("./x.ts");',
            ),
        ).toEqual(["./types.ts", "../../prompt/x.ts", "type ../../prompt/x.ts", "node:fs", "a dynamic import"]);
    });
});
