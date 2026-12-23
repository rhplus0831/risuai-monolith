// @vitest-environment node
// Wrong inputs for what the second round of validation showed the judge to miss, each beside a correct one that
// differs in as little as possible. The builders are those of the other two tables.
import { describe, expect, it } from "vitest";
import { KNOWN_DEFECTS, runCase, type Run } from "./dynamicDevice/shrink.ts";
import { judge } from "./dynamicDevice/judge.ts";
import {
    adaFacts,
    ANGRY,
    APPLE,
    APPLE_2,
    both,
    CALM,
    composed,
    editPear,
    editState,
    failed,
    first,
    HOUSE,
    judgeRows,
    lore,
    loreBase,
    marker,
    NO_LIMITS,
    page,
    PEAR,
    PEAR_2,
    pearUpdate,
    plain,
    PLUM,
    PRECEDENCE,
    type Recorded,
    type Row,
    row,
    SAIL,
    send,
    state,
    trace,
    update,
    withPages,
    world,
} from "./dynamicDevice/traces.ts";
import type { Action, Trace, World } from "./dynamicDevice/types.ts";

const [reuse, append] = [{ action: "reuse" }, { action: "append" }] as const;
const rebuilt = (reason: "compact" | "revoked" | "promoted" | "prefixChanged" | "budget") =>
    ({ action: "rebuild", reason }) as const;
const compact = (when: "now" | "expiry"): Action => ({ type: "compact", when });
const wait = (ms: number): Action => ({ type: "advance", ms });
const limits = (policy: Partial<World["policy"]>) => world({ policy: { ...NO_LIMITS, ...policy } });
const always = world({ lore: [lore("L1", APPLE), lore("L2", PEAR), lore("L3", HOUSE, { activation: "always" })] });
const injected = (more: Partial<World["lore"][number]> = {}) =>
    world({ lore: [lore("L1", APPLE), lore("L2", PEAR, { injectInto: "L1", ...more })] });
const joined = `${APPLE}\n${PEAR}`;

const LORE: Row[] = [
    row(
        "a target left standing whose injected text may not be kept while off",
        "meaning",
        "L-23",
        [injected({ fleeting: true }), [send("L1", "L2"), send()]],
        [{ action: 0, section: [loreBase(joined)], report: composed }],
        { action: 1, section: [loreBase(joined)], report: reuse },
        {
            action: 1,
            section: [loreBase(joined), update(1, "Removed: [Lore]")],
            report: { ...append, itemChanges: 1, staleTokens: joined.length },
        },
    ),
    row(
        "the old copy of an entry in the section beside the new one at its position",
        "scope",
        "L-20",
        [
            plain,
            [
                send("L1", "L2"),
                { type: "loreEdit", slot: "L2", text: PEAR_2, marker: marker(PEAR_2), at: "depth" },
                send("L1", "L2"),
            ],
        ],
        [both],
        {
            action: 2,
            section: [loreBase(APPLE, PEAR), update(1, "Removed: [Lore (2)]")],
            chat: ["hello (step 1)", "hello (step 3)", PEAR_2],
            report: { ...append, itemChanges: 1, staleTokens: PEAR.length },
        },
        {
            action: 2,
            section: [loreBase(APPLE)],
            chat: ["hello (step 1)", "hello (step 3)", PEAR_2],
            report: rebuilt("promoted"),
        },
    ),
    row(
        "injected text that a like-named entry does not take over",
        "scope",
        "L-17",
        [
            injected(),
            [
                send("L1", "L2"),
                { type: "loreTwin", slot: "L4", like: "L1", sameId: false, text: PLUM, marker: marker(PLUM) },
                { type: "loreDelete", slot: "L1" },
                send("L1", "L2"),
            ],
        ],
        [{ action: 0, section: [loreBase(joined)], report: composed }],
        { action: 3, section: [loreBase(PLUM)], report: rebuilt("revoked") },
        { action: 3, section: [loreBase(`${PLUM}\n${PEAR}`)], report: rebuilt("revoked") },
    ),
];

const toB: Action = { type: "connection", to: "B" };
const toA: Action = { type: "connection", to: "A" };
const onB = { connection: "B", url: "http://b/" } as const;
const pearChanged = update(1, `Updated: [Lore (2)]\n${PEAR_2}`);
const grown = {
    section: [loreBase(APPLE, PEAR), pearChanged],
    report: { ...append, itemChanges: 1, staleTokens: PEAR.length },
};
/** Both connections hold a section; A's has an update, and its compaction is scheduled before a send on B. */
const scheduled: Action[] = [
    send("L1", "L2"),
    toB,
    send("L1", "L2"),
    toA,
    editPear,
    send("L1", "L2"),
    compact("expiry"),
    toB,
    send("L1", "L2"),
    toA,
    wait(400_000),
    send("L1", "L2"),
];
const beforeDue = (onOther: Partial<Recorded>): Recorded[] => [
    both,
    { ...both, ...onB, action: 2 },
    { action: 5, ...grown },
    { action: 8, ...onB, ...grown, ...onOther },
];

const CACHE: Row[] = [
    row(
        "a rebuild reported for changed text in front although the section stayed as it was",
        "cache",
        "R-09",
        [always, [send("L1"), { type: "loreEdit", slot: "L3", text: PLUM, marker: marker(PLUM) }, send("L1")]],
        [first],
        { action: 2, front: [PLUM], section: [loreBase(APPLE)], report: rebuilt("prefixChanged") },
        { action: 2, front: [PLUM], section: [loreBase(APPLE)], report: reuse },
    ),
    row(
        "a due rebuild that did not happen: exactly at the cache's assumed end",
        "cache",
        "R-15",
        [limits({ onCacheExpiry: true }), [send("L1", "L2"), wait(300_000), send("L1")]],
        [both],
        { action: 2, at: 300_000, section: [loreBase(APPLE, PEAR)], report: reuse },
        { action: 2, at: 299_999, section: [loreBase(APPLE, PEAR)], report: reuse },
    ),
    row(
        "a scheduled compaction that an update on another connection cancelled",
        "cache",
        "R-10",
        [plain, scheduled],
        beforeDue({}),
        { action: 11, at: 500_000, ...grown, report: { ...grown.report, ...reuse } },
        {
            action: 11,
            at: 500_000,
            section: [loreBase(APPLE, PEAR_2)],
            report: { ...rebuilt("compact"), requested: "expiry" },
        },
    ),
    row(
        "a compaction named over a withdrawal of what the compaction kept",
        "cache",
        "R-17",
        [plain, [send("L1", "L2"), send("L1"), compact("now"), { type: "loreDelete", slot: "L1" }, send("L2")]],
        [both, { action: 1, section: [loreBase(APPLE, PEAR)], report: reuse }],
        { action: 4, section: [loreBase(PEAR)], report: rebuilt("compact") },
        { action: 4, section: [loreBase(PEAR)], report: rebuilt("revoked") },
    ),
];

const report = (more: Partial<NonNullable<Recorded["report"]>>): Recorded => ({
    action: 1,
    section: [loreBase(APPLE)],
    report: { ...reuse, ...more },
});
const LIMITED = limits({ patchCount: 1 });
const limited = (more: Partial<NonNullable<Recorded["report"]>>): Recorded => ({
    action: 2,
    section: [loreBase(APPLE, PEAR_2)],
    report: { action: "rebuild", reason: "patchCount", ...more },
});
const asked = (requested: "now" | "expiry"): Recorded => ({
    action: 2,
    section: [loreBase(APPLE)],
    report: { ...rebuilt("compact"), requested },
});
const estimate = { sent: { patches: 0, itemChanges: 0, baseTokens: 1, patchTokens: 0, staleTokens: 0 } };
const panel = (held: boolean) => ({ held, estimate, scheduled: false }) as unknown as Recorded["preview"];
const TOKENS: Row[] = [
    ...(
        [
            ["compaction policy", "R-16", { policy: { ...NO_LIMITS, patchCount: 3 } }, { policy: NO_LIMITS }],
            ["assumed lifetime", "R-15", { cacheTtlMs: 60_000 }, { cacheTtlMs: 300_000 }],
            ["start of the request", "R-15", { sentAt: 999 }, { sentAt: 1_000 }],
            ["limit named as reached", "R-12", { reached: ["patchCount"] }, {}],
        ] as const
    ).map(([what, rule, wrong, right]) =>
        row(
            `a wrong ${what}`,
            "tokens",
            rule,
            [plain, [send("L1"), send("L1")]],
            [first],
            report(wrong),
            report(right),
        ),
    ),
    row(
        "a limit that made the rebuild and is not named as reached",
        "tokens",
        "R-12",
        [LIMITED, [send("L1", "L2"), editPear, send("L1", "L2")]],
        [both],
        limited({ reached: [] }),
        limited({ reached: ["patchCount"] }),
    ),
    row(
        "a compaction made now reported as a scheduled one",
        "tokens",
        "R-10",
        [plain, [send("L1", "L2"), compact("now"), send("L1")]],
        [both],
        asked("expiry"),
        asked("now"),
    ),
    row(
        "a memory's change booked to the lorebook as what changed most",
        "tokens",
        "R-13",
        [withPages, [send("L1"), editState, send("L1")]],
        [{ action: 0, section: [loreBase(APPLE), `${PRECEDENCE}\n\n${adaFacts}`], report: composed }],
        ...((["lore", "memory"] as const).map((owner): Recorded => ({
            action: 2,
            section: [
                loreBase(APPLE),
                `${PRECEDENCE}\n\n${adaFacts}`,
                update(1, `Updated: [Ada: currentState]\n${ANGRY}`),
            ],
            report: {
                ...append,
                itemChanges: 1,
                staleTokens: CALM.length,
                changedMost: [{ owner, item: 1 }],
            },
        })) as unknown as [Recorded, Recorded]),
    ),
    row(
        "a compaction panel with a held section after a send that left none",
        "tokens",
        "R-01",
        [plain, [send("L1"), { type: "loreDelete", slot: "L1" }, send(), compact("expiry")]],
        [first],
        { action: 2, report: rebuilt("revoked"), preview: panel(true) },
        { action: 2, report: rebuilt("revoked"), preview: panel(false) },
    ),
];

const goal = { item: "P1.goal.1", part: "goal" as const, label: "Pier", text: SAIL, marker: marker(SAIL) };
const withGoal = world({ pages: [page("P1", "Ada", [state("P1.state", CALM), goal])] });
const memoryBase = `${PRECEDENCE}\n\n${adaFacts}`;
const goalBase = [`${PRECEDENCE}\n\nOngoing details:\n[Ada: goals: Pier]\nPier: ${SAIL}`, adaFacts];
const goalGone: Recorded = {
    action: 2,
    section: [...goalBase, update(1, "Removed: [Ada: goals: Pier]")],
    report: { ...append, itemChanges: 1, staleTokens: `Pier: ${SAIL}`.length },
};
const goalSent: Recorded = { action: 0, section: goalBase, report: composed };
const drop: Action = { type: "writerDrop", item: "P1.goal.1" };
const undo: Action = { type: "dropUndo", item: "P1.goal.1" };
const MEMORY: Row[] = [
    row(
        "a goal the writer dropped that still reads as current",
        "meaning",
        "M-10",
        [withGoal, [send(), drop, send()]],
        [goalSent],
        { action: 2, section: goalBase, report: reuse },
        goalGone,
    ),
    row(
        "a goal the writer dropped and a person restored and deleted, left in the old base",
        "scope",
        "M-09",
        [withGoal, [send(), drop, send(), undo, { type: "recordDelete", item: "P1.goal.1" }, send()]],
        [goalSent, goalGone],
        { ...goalGone, action: 5, report: { ...goalGone.report, ...reuse } },
        { action: 5, section: [memoryBase], report: rebuilt("revoked") },
    ),
];

const ask = (anchor: number, via: "preview" | "answer" = "preview"): Action => ({ type: "ooc", anchor, via });
const q = (action: number) => `Where are we now? (question ${action + 1})`;
const question = (action: number, chat?: string[]): Recorded => ({
    action,
    kind: "oocPreview",
    sent: false,
    anchor: 0,
    section: [loreBase(APPLE)],
    ...(chat && { chat }),
});
const answered: Recorded = { ...question(1), kind: "ooc", sent: true };
const CHAT: Row[] = [
    row(
        "a send that lost a message of the chat",
        "scope",
        "R-08",
        [plain, [send("L1"), send("L1")]],
        [first],
        { action: 1, section: [loreBase(APPLE)], report: reuse, chat: ["hello (step 2)"] },
        { action: 1, section: [loreBase(APPLE)], report: reuse },
    ),
    row(
        "a send that carries a question asked beside the chat",
        "scope",
        "Q-08",
        [plain, [send("L1"), ask(0), send("L1")]],
        [first, question(1)],
        { action: 2, section: [loreBase(APPLE)], report: reuse, chat: ["hello (step 1)", q(1), "hello (step 3)"] },
        { action: 2, section: [loreBase(APPLE)], report: reuse },
    ),
    row(
        "a question that is not in its own request",
        "scope",
        "Q-03",
        [plain, [send("L1"), ask(0)]],
        [first],
        question(1, ["hello (step 1)"]),
        question(1),
    ),
    row(
        "a question without the exchange before it",
        "scope",
        "Q-03",
        [plain, [send("L1"), ask(0, "answer"), ask(0)]],
        [first, answered],
        question(2),
        question(2, ["hello (step 1)", q(1), "Reply 2.", q(2)]),
    ),
];

const claude = world({ format: "claude", warming: true });
const cached = { cache_control: { type: "ephemeral" } };
/** A tool call and its result behind the first request, with the marker on the entry named. */
const toolTrace = (marked: "result" | "none"): Trace => {
    const use: Action = { type: "send", keywords: ["L1"], reply: "toolCall" };
    const given = trace(
        world({ format: "claude" }),
        [use],
        [
            { action: 0, section: [loreBase(APPLE)] },
            { ...first, kind: "toolFollowUp", chat: ["hello (step 1)", "a call", "a result"] },
        ],
    );
    given.requests.forEach((record, index) => {
        const texts = record.entries.slice(0, index ? -2 : undefined).map(({ role, text }, at) => ({
            role,
            content: [{ type: "text", text, ...(at === 0 && cached) }],
        }));
        const result = { type: "tool_result", content: "a result", ...(marked === "result" && cached) };
        const calls = [
            { role: "assistant", content: [{ type: "tool_use" }] },
            { role: "user", content: [result] },
        ];
        record.body = { messages: index ? [...texts, ...calls] : texts };
    });
    return given;
};
const warm = (at: number): Recorded => ({
    action: 1,
    kind: "warm",
    at,
    section: [loreBase(APPLE)],
    chat: ["Continue."],
});
const failing = (...times: number[]): Trace => {
    const given = trace(
        claude,
        [send("L1"), { type: "advance", ms: 900_000, warm: "refused" }],
        [first, ...times.map(warm)],
        {
            1: 900_000,
        },
    );
    for (const record of given.requests) {
        const content = record.entries.map(({ text }, at) => ({
            type: "text",
            text,
            ...(at === record.section!.to - 1 && cached),
        }));
        record.body = { max_tokens: record.kind === "warm" ? 10 : 4_000, messages: [{ role: "user", content }] };
    }
    return given;
};
const REQUESTS: Row[] = [
    {
        name: "a tool follow-up without the cache marker on its newest result",
        check: "cache",
        rule: "Q-09",
        wrong: toolTrace("none"),
        right: toolTrace("result"),
    },
    {
        name: "a warm request repeated after the provider refused one",
        check: "scope",
        rule: "Q-16",
        wrong: failing(280_000, 560_000),
        right: failing(280_000),
    },
];

describe("wrong inputs fail one check and their correct pair none", () => {
    judgeRows([...LORE, ...CACHE, ...TOKENS, ...MEMORY, ...CHAT, ...REQUESTS]);
});

describe("an action the app refuses", () => {
    const refusedAt = (index: number, given: Trace): Trace => ({
        ...given,
        outcomes: given.outcomes.map((one) =>
            one.index === index ? { ...one, result: "refused", detail: "none" } : one,
        ),
    });
    const changed: Recorded = { action: 1, section: [loreBase(APPLE), pearUpdate], report: append };

    it("fails a compaction that had something to leave out (R-10)", () => {
        const given = trace(plain, [send("L1"), send("L2"), compact("now")], [first, { ...changed }]);
        expect(failed(judge(given))).toEqual([]);
        expect(failed(judge(refusedAt(2, given)))).toMatchObject([{ rule: "R-10", kind: "action", action: 2 }]);
    });

    it("accepts the refusal of one with nothing to leave out, or after the lorebook changed", () => {
        const nothing = trace(plain, [send("L1"), compact("now")], [first]);
        expect(failed(judge(refusedAt(1, nothing)))).toEqual([]);
        const later = trace(plain, [send("L1"), send("L2"), editPear, compact("now")], [first, changed]);
        expect(failed(judge(refusedAt(3, later)))).toEqual([]);
    });

    it("fails a refused send unless a switch was left without its entry or the key is gone (L-16)", () => {
        const given = trace(plain, [send("L1"), send("L1")], [first]);
        expect(failed(judge(refusedAt(1, given)))).toMatchObject([{ rule: "L-16", kind: "action", action: 1 }]);
        for (const before of [
            [
                { type: "loreOff", slot: "L2" },
                { type: "loreDelete", slot: "L2" },
            ],
            [{ type: "credential", op: "delete" }],
        ] as Action[][]) {
            const actions = [send("L1"), ...before, send("L1")];
            expect(failed(judge(refusedAt(actions.length - 1, trace(plain, actions, [first]))))).toEqual([]);
        }
    });
});

describe("what no rule decides", () => {
    it.each(["compact", "revoked"] as const)(
        "takes `%s` as the name after compact now and a withdrawal of what that had left out, and counts it (G26)",
        (reason) => {
            const actions = [
                send("L1", "L2"),
                send("L1"),
                compact("now"),
                { type: "loreDelete", slot: "L2" },
                send("L1"),
            ];
            const judgement = judge(
                trace(plain, actions as Action[], [
                    both,
                    { action: 1, section: [loreBase(APPLE, PEAR)], report: reuse },
                    { action: 4, section: [loreBase(APPLE)], report: rebuilt(reason) },
                ]),
            );
            expect(failed(judgement)).toEqual([]);
            expect(judgement.expectations[2].noRule).toMatchObject([{ gap: "G26", because: 3 }]);
        },
    );

    it.each(["compact", "budget"] as const)(
        "takes `%s` as the name after compact now where only what that had left out exceeds the lore budget (G26)",
        (reason) => {
            const tight = { ...plain, loreBudget: APPLE.length + APPLE_2.length };
            const reword = { type: "loreEdit", slot: "L1", text: APPLE_2, marker: marker(APPLE_2) } as const;
            const actions = [send("L1", "L2"), send("L1"), compact("now"), reword, send("L1")];
            const judgement = judge(
                trace(tight, actions, [
                    both,
                    { action: 1, section: [loreBase(APPLE, PEAR)], report: reuse },
                    { action: 4, section: [loreBase(APPLE_2)], report: rebuilt(reason) },
                ]),
            );
            expect(failed(judgement)).toEqual([]);
        },
    );

    it("ends a schedule with a new base on another connection", () => {
        const direct: Action[] = [
            send("L1", "L2"),
            editPear,
            send("L1", "L2"),
            compact("expiry"),
            toB,
            send("L1"),
            toA,
            wait(400_000),
            send("L1", "L2"),
        ];
        const given = trace(plain, direct, [
            both,
            { action: 2, ...grown },
            { action: 5, ...onB, section: [loreBase(APPLE)], report: composed },
            { action: 8, at: 500_000, ...grown, report: { ...grown.report, ...reuse } },
        ]);
        expect(failed(judge(given))).toEqual([]);
    });
});

describe("the known defects", () => {
    it("explain a cancelled schedule only where a send on another connection came between", async () => {
        const run = (given: Trace): Run => ({ trace: given, judgement: judge(given) });
        const late: Recorded = { action: 11, at: 500_000, ...grown, report: { ...grown.report, ...reuse } };
        const across = run(trace(plain, scheduled, [...beforeDue({}), late]));
        const { known, failure } = await runCase(across.trace.sequence, async () => across, { cap: 0 });
        expect([known.length, failure]).toEqual([1, null]);
        const alone = [
            send("L1", "L2"),
            editPear,
            send("L1", "L2"),
            compact("expiry"),
            wait(400_000),
            send("L1", "L2"),
        ];
        const same = run(trace(plain, alone, [both, { action: 2, ...grown }, { ...late, action: 5 }]));
        const other = await runCase(same.trace.sequence, async () => same, { known: KNOWN_DEFECTS, cap: 0 });
        expect(other.failure?.signature).toEqual({ check: "cache", rule: "R-10", kind: "send" });
    });
});

it("finds an entry at its position missing", () => {
    const place: Action = { type: "loreEdit", slot: "L1", text: APPLE_2, marker: marker(APPLE_2), at: "depth" };
    const given = trace(plain, [place, send("L1", "L2")], [{ action: 1, section: [loreBase(PEAR)], report: composed }]);
    expect(failed(judge(given))).toMatchObject([{ check: "scope", rule: "L-20", item: "L1" }]);
});
