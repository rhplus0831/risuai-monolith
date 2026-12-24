// @vitest-environment node
// More wrong inputs for the judge of the dynamic section device, each beside a correct one that differs in as little
// as possible: what the first table (`dynamicDeviceChecks.test.ts`) does not hold.
import { describe, expect, it } from "vitest";
import { judge } from "./dynamicDevice/judge.ts";
import {
    ada,
    adaFacts,
    ANGRY,
    APPLE,
    APPLE_2,
    both,
    CALM,
    composed,
    deletePear,
    editPear,
    editState,
    facts,
    failed,
    failedChecks,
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
import type { Action, Entry, Trace, World } from "./dynamicDevice/types.ts";

const memoryBase = `${PRECEDENCE}\n\n${adaFacts}`;
const remembered: Recorded = { action: 0, section: [memoryBase], report: composed };
const wait: Action = { type: "advance", ms: 320_000 };
const compact: Action = { type: "compact", when: "now" };
const [reuse, append] = [{ action: "reuse" }, { action: "append" }] as const;
const limits = (policy: Partial<World["policy"]>) => world({ policy: { ...NO_LIMITS, ...policy } });

const LORE: Row[] = [
    row(
        "a section that disappears when its last keyword stops matching",
        "cache",
        "L-05",
        [plain, [send("L1"), send()]],
        [first],
        { action: 1 },
        { action: 1, section: [loreBase(APPLE)], report: reuse },
    ),
    row(
        "unchanged text sent again in an update",
        "cache",
        "L-05",
        [plain, [send("L1"), send("L1")]],
        [first],
        {
            action: 1,
            section: [loreBase(APPLE), update(1, `Updated: [Lore]\n${APPLE}`)],
            report: { ...append, itemChanges: 1, staleTokens: APPLE.length },
        },
        { action: 1, section: [loreBase(APPLE)], report: reuse },
    ),
    row(
        "an update after a rename alone",
        "cache",
        "L-05",
        [plain, [send("L1"), { type: "loreRename", slot: "L1", comment: "other" }, send("L1")]],
        [first],
        {
            action: 2,
            section: [loreBase(APPLE), update(1, `Updated: [Lore]\n${APPLE}`)],
            report: { ...append, itemChanges: 1, staleTokens: APPLE.length },
        },
        { action: 2, section: [loreBase(APPLE)], report: reuse },
    ),
    row(
        "an entry marked removed although only its keyword stopped",
        "meaning",
        "L-05",
        [plain, [send("L1", "L2"), send("L1")]],
        [both],
        {
            action: 1,
            section: [loreBase(APPLE, PEAR), update(1, "Removed: [Lore (2)]")],
            report: { ...append, itemChanges: 1, staleTokens: PEAR.length },
        },
        { action: 1, section: [loreBase(APPLE, PEAR)], report: reuse },
    ),
    row(
        "an entry whose rules forbid keeping it left standing while off",
        "meaning",
        "L-06",
        [world({ lore: [lore("L1", APPLE), lore("L2", PEAR, { fleeting: true })] }), [send("L1", "L2"), send("L1")]],
        [both],
        { action: 1, section: [loreBase(APPLE, PEAR)], report: reuse },
        {
            action: 1,
            section: [loreBase(APPLE, PEAR), update(1, "Removed: [Lore (2)]")],
            report: { ...append, itemChanges: 1, staleTokens: PEAR.length },
        },
    ),
    row(
        "lore kept while off carried into a new base",
        "scope",
        "L-24",
        [plain, [send("L1", "L2"), compact, send("L1")]],
        [both],
        {
            action: 2,
            section: [loreBase(PEAR, APPLE)],
            report: { action: "rebuild", reason: "compact" },
        },
        { action: 2, section: [loreBase(APPLE)], report: { action: "rebuild", reason: "compact" } },
    ),
    row(
        "a text under a name that belongs to no item",
        "meaning",
        undefined,
        [plain, [send("L1")]],
        [],
        { action: 0, section: [loreBase(APPLE, "a stranger's text")], report: composed },
        { action: 0, section: [loreBase(APPLE)], report: composed },
    ),
    row(
        "an entry shown under its private comment",
        "meaning",
        "L-10",
        [plain, [send("L1")]],
        [],
        { action: 0, section: [loreBase(APPLE).replace("[Lore]", "[comment L1]")], report: composed },
        { action: 0, section: [loreBase(APPLE)], report: composed },
    ),
    row(
        "two entries of one comment under one name",
        "meaning",
        "L-17",
        [
            plain,
            [
                { type: "loreTwin", slot: "L4", like: "L1", sameId: false, text: PLUM, marker: marker(PLUM) },
                send("L1", "L4"),
            ],
        ],
        [],
        { action: 1, section: [loreBase(APPLE, PLUM).replace("[Lore (2)]", "[Lore]")], report: composed },
        { action: 1, section: [loreBase(APPLE, PLUM)], report: composed },
    ),
    row(
        "the name of a removed entry given to another one",
        "meaning",
        "L-17",
        [plain, [send("L1"), { type: "loreEdit", slot: "L1", text: APPLE_2, marker: marker(APPLE_2) }, send("L2")]],
        [first],
        {
            action: 2,
            section: [loreBase(APPLE), update(1, "Removed: [Lore]", `Updated: [Lore]\n${PEAR}`)],
            report: { ...append, itemChanges: 2, staleTokens: APPLE.length },
        },
        {
            action: 2,
            section: [loreBase(APPLE), update(1, "Removed: [Lore]", `Updated: [Lore (2)]\n${PEAR}`)],
            report: { ...append, itemChanges: 1, staleTokens: APPLE.length },
        },
    ),
    row(
        "a text that came back (A, B, A) not sent again",
        "meaning",
        "L-27",
        [
            world({
                lore: [lore("L1", "mood {{getvar::mood}} Mk0001x", { reads: "mood" })],
                vars: { mood: "Mk00v1x" },
            }),
            [
                send("L1"),
                { type: "setVar", name: "mood", value: "Mk00v2x" },
                send("L1"),
                { type: "setVar", name: "mood", value: "Mk00v1x" },
                send("L1"),
            ],
        ],
        [
            { action: 0, section: [loreBase("mood Mk00v1x Mk0001x")], report: composed },
            {
                action: 2,
                section: [loreBase("mood Mk00v1x Mk0001x"), update(1, "Updated: [Lore]\nmood Mk00v2x Mk0001x")],
                report: { ...append, itemChanges: 1, staleTokens: 20 },
            },
        ],
        {
            action: 4,
            section: [loreBase("mood Mk00v1x Mk0001x"), update(1, "Updated: [Lore]\nmood Mk00v2x Mk0001x")],
            report: { ...reuse, itemChanges: 1, staleTokens: 20 },
        },
        {
            action: 4,
            section: [
                loreBase("mood Mk00v1x Mk0001x"),
                update(1, "Updated: [Lore]\nmood Mk00v2x Mk0001x"),
                update(2, "Updated: [Lore]\nmood Mk00v1x Mk0001x"),
            ],
            report: { ...append, itemChanges: 2, staleTokens: 40 },
        },
    ),
    row(
        "a target that keeps the text of an injection whose keyword stopped",
        "scope",
        "L-21",
        [world({ lore: [lore("L1", APPLE), lore("L2", PEAR, { injectInto: "L1" })] }), [send("L1", "L2"), send("L1")]],
        [{ action: 0, section: [loreBase(`${APPLE}\n${PEAR}`)], report: composed }],
        { action: 1, section: [loreBase(`${APPLE}\n${PEAR}`)], report: reuse },
        {
            action: 1,
            section: [loreBase(`${APPLE}\n${PEAR}`), update(1, `Updated: [Lore]\n${APPLE}`)],
            report: { ...append, itemChanges: 1, staleTokens: APPLE.length + PEAR.length + 1 },
        },
    ),
    row(
        "a target kept while off after the text injected into it was edited",
        "meaning",
        "L-23",
        [
            world({ lore: [lore("L1", APPLE), lore("L2", PEAR, { injectInto: "L1" })] }),
            [send("L1", "L2"), editPear, send()],
        ],
        [{ action: 0, section: [loreBase(`${APPLE}\n${PEAR}`)], report: composed }],
        { action: 2, section: [loreBase(`${APPLE}\n${PEAR}`)], report: reuse },
        {
            action: 2,
            section: [loreBase(`${APPLE}\n${PEAR}`), update(1, "Removed: [Lore]")],
            report: { ...append, itemChanges: 1, staleTokens: APPLE.length + PEAR.length + 1 },
        },
    ),
    row(
        "the old text of an edited entry that shares its id",
        "scope",
        "L-09",
        [
            plain,
            [
                { type: "loreTwin", slot: "L4", like: "L2", sameId: true, text: PLUM, marker: marker(PLUM) },
                send("L2"),
                editPear,
                send("L2"),
            ],
        ],
        [{ action: 1, section: [loreBase(PEAR, PLUM)], report: composed }],
        {
            action: 3,
            section: [loreBase(PEAR, PLUM), update(1, `Updated: [Lore]\n${PEAR_2}`)],
            report: { ...append, itemChanges: 1, staleTokens: PEAR.length },
        },
        { action: 3, section: [loreBase(PLUM, PEAR_2)], report: { action: "rebuild", reason: "revoked" } },
    ),
    row(
        "an entry only the earlier character version has",
        "scope",
        "L-15",
        [world({ versionB: { L2: null } }), [send("L1", "L2"), { type: "versionSwitch", to: "B" }, send("L1", "L2")]],
        [both],
        { action: 2, section: [loreBase(APPLE, PEAR)], report: reuse },
        { action: 2, section: [loreBase(APPLE)], report: { action: "rebuild", reason: "revoked" } },
    ),
    row(
        "an always-active entry in the card and in the section",
        "scope",
        "L-02",
        [world({ lore: [lore("L1", APPLE), lore("L3", HOUSE, { activation: "always" })] }), [send("L1")]],
        [],
        { action: 0, section: [loreBase(APPLE, HOUSE)], report: composed },
        { action: 0, section: [loreBase(APPLE)], report: composed },
    ),
    row(
        "the old text of an edited always-active entry still in the card",
        "scope",
        "L-02",
        [
            world({ lore: [lore("L1", APPLE), lore("L3", HOUSE, { activation: "always" })] }),
            [send("L1"), { type: "loreEdit", slot: "L3", text: PLUM, marker: marker(PLUM) }, send("L1")],
        ],
        [first],
        { action: 2, front: [`${HOUSE}\n\n${PLUM}`], section: [loreBase(APPLE)], report: reuse },
        { action: 2, front: [PLUM], section: [loreBase(APPLE)], report: reuse },
    ),
    row(
        "an entry made always active that stays in the section too",
        "scope",
        "L-20",
        [plain, [send("L1", "L2"), { type: "loreActivation", slot: "L2", to: "always" }, send("L1")]],
        [both],
        { action: 2, front: [PEAR], section: [loreBase(APPLE, PEAR)], report: reuse },
        {
            action: 2,
            front: [PEAR],
            section: [loreBase(APPLE)],
            report: { action: "rebuild", reason: "promoted" },
        },
    ),
];

function pearChange() {
    return update(1, `Updated: [Lore (2)]\n${PEAR_2}`);
}
function changed(itemChanges: number, ...gone: string[]) {
    return { ...append, itemChanges, staleTokens: gone.join("").length };
}
/** The figures of a base of L1 and L2 with L2's new text in one update. */
const edited = { base: loreBase(APPLE, PEAR), patch: pearChange() };
const total = edited.base.length + edited.patch.length;
/** A row for one limit: reached exactly, and one above what was reached. */
const limitRow = (name: string, rule: string, reason: string, at: (limit: 0 | 1) => World): Row => {
    const actions = [send("L1", "L2"), editPear, send("L1", "L2")];
    const continued: Recorded = {
        action: 2,
        section: [edited.base, edited.patch],
        report: changed(1, PEAR),
    };
    return {
        name: `a due rebuild that did not happen: ${name}`,
        check: "cache",
        rule,
        wrong: trace(at(0), actions, [both, continued]),
        right: trace(at(1), actions, [both, continued]),
        rebuilt: trace(at(0), actions, [
            both,
            {
                action: 2,
                section: [loreBase(APPLE, PEAR_2)],
                report: { action: "rebuild", reason: reason as "expired" },
            },
        ]),
    };
};

const ada2 = page("P1", "Ada", [
    state("P1.state", CALM),
    { item: "P1.rel.P2", part: "relationship", to: "P2", text: "kin Mk00r1x", marker: "Mk00r1x" },
]);
const cole = page("P2", "Cole", [state("P2.state", SAIL)]);
const couple = (title: string, other = title) => [
    `${PRECEDENCE}\n\nOngoing details:\n[Ada: relationship with ${other}]\n${title}: kin Mk00r1x`,
    facts("[Ada: currentState]", CALM, `[${title}: currentState]`, SAIL),
];
const renameAda: Action = { type: "pageRename", page: "P1", title: "Dana" };

const CACHE: Row[] = [
    limitRow("the times one item changed", "R-13", "itemChanges", (more) => limits({ itemChanges: 1 + more })),
    limitRow("the tokens of the updates", "R-14", "patchTokens", (more) =>
        limits({ patchTokens: edited.patch.length + more }),
    ),
    // The replaced text is 12 of about 390 characters: 3 percent is reached and 4 is not.
    limitRow("the share of replaced text", "R-14", "stalePercent", (more) => limits({ stalePercent: 3 + more })),
    row(
        "a due rebuild that did not happen: the cache's assumed end",
        "cache",
        "R-15",
        [limits({ onCacheExpiry: true }), [send("L1", "L2"), wait, send("L1")]],
        [both],
        { action: 2, at: 301_000, section: [loreBase(APPLE, PEAR)], report: reuse },
        { action: 2, at: 299_000, section: [loreBase(APPLE, PEAR)], report: reuse },
    ),
    row(
        "a compaction asked for after a page was only renamed, not made",
        "cache",
        "R-10",
        [withPages, [send(), renameAda, compact, send()]],
        [remembered],
        { action: 3, section: [memoryBase], report: reuse },
        {
            action: 3,
            section: [memoryBase.replace("Ada", "Dana")],
            report: { action: "rebuild", reason: "compact" },
        },
    ),
    row(
        "a new base that already carries an update",
        "cache",
        "L-24",
        [limits({ onCacheExpiry: true }), [send("L1"), wait, send("L1", "L2")]],
        [first],
        {
            action: 2,
            at: 400_000,
            section: [loreBase(PEAR), update(1, `Updated: [Lore (2)]\n${APPLE}`)],
            report: { action: "rebuild", reason: "expired" },
        },
        {
            action: 2,
            at: 400_000,
            section: [loreBase(PEAR, APPLE)],
            report: { action: "rebuild", reason: "expired" },
        },
    ),
    row(
        "a rebuild reported without a reason",
        "cache",
        "R-10",
        [plain, [send("L1", "L2"), compact, send("L1")]],
        [both],
        { action: 2, section: [loreBase(APPLE)], report: { action: "rebuild" } },
        { action: 2, section: [loreBase(APPLE)], report: { action: "rebuild", reason: "compact" } },
    ),
    row(
        "a compaction named where withdrawn text forced the rebuild",
        "cache",
        "R-17",
        [plain, [send("L1", "L2"), compact, deletePear, send("L1")]],
        [both],
        { action: 3, section: [loreBase(APPLE)], report: { action: "rebuild", reason: "compact" } },
        { action: 3, section: [loreBase(APPLE)], report: { action: "rebuild", reason: "revoked" } },
    ),
    row(
        "a person's compaction hidden behind the changed text in front",
        "cache",
        "R-10",
        [
            world({ lore: [lore("L1", APPLE), lore("L2", PEAR), lore("L3", HOUSE, { activation: "always" })] }),
            [send("L1", "L2"), compact, { type: "loreEdit", slot: "L3", text: PLUM, marker: marker(PLUM) }, send("L1")],
        ],
        [both],
        {
            action: 3,
            front: [PLUM],
            section: [loreBase(APPLE)],
            report: { action: "rebuild", reason: "prefixChanged" },
        },
        { action: 3, front: [PLUM], section: [loreBase(APPLE)], report: { action: "rebuild", reason: "compact" } },
    ),
];

const LORE_BLOCK = `Updated: [Lore (2)]\n${PEAR}`;
const continued = { action: 2, section: [edited.base, edited.patch] };
const TOKENS: Row[] = [
    ...(
        [
            ["baseTokens", "T-07"],
            ["patchTokens", "T-07"],
            ["loreTokens", "T-10"],
        ] as const
    ).map(([field, rule]) =>
        row(
            `a wrong ${field}`,
            "tokens",
            rule,
            [plain, [send("L1", "L2"), editPear, send("L1", "L2")]],
            [both],
            { ...continued, report: { ...changed(1, PEAR), [field]: 1 } },
            { ...continued, report: { ...changed(1, PEAR), loreTokens: total } },
        ),
    ),
    row(
        "a wrong figure of the section a rebuild gave up",
        "tokens",
        "T-07",
        [plain, [send("L1", "L2"), compact, send("L1")]],
        [both],
        {
            action: 2,
            section: [loreBase(APPLE)],
            report: { action: "rebuild", reason: "compact", before: { ...usage(edited.base), baseTokens: 1 } },
        },
        {
            action: 2,
            section: [loreBase(APPLE)],
            report: { action: "rebuild", reason: "compact", before: usage(edited.base) },
        },
    ),
    row(
        "a section sent without a stored report",
        "tokens",
        undefined,
        [plain, [send("L1")]],
        [],
        { action: 0, section: [loreBase(APPLE)] },
        first,
    ),
    row(
        "a stored report changed after its send",
        "tokens",
        "T-11",
        [plain, [send("L1")]],
        [],
        { ...first, later: { staleTokens: 5 } },
        { ...first, later: {} },
    ),
    row(
        "a meter that books memory's part of a shared update to the lorebook",
        "tokens",
        "T-10",
        [
            world({ pages: [page("P1", "Ada", [])] }),
            [send("L1"), { type: "recordAdd", page: "P1", record: state("P1.state", CALM) }, send("L1", "L2")],
        ],
        [first],
        { ...shared(), meter: { lore: loreBase(APPLE).length + sharedUpdate().length, memory: 0 } },
        {
            ...shared(),
            meter: {
                lore: loreBase(APPLE).length + LORE_BLOCK.length,
                memory: sharedUpdate().length - LORE_BLOCK.length + "Current point: Turn 2.".length,
            },
        },
    ),
];
function sharedUpdate() {
    return update(1, `Updated: [Lore (2)]\n${PEAR}`, `Updated: [Ada: currentState]\n${CALM}`).replace(
        "<Update 1>",
        `${PRECEDENCE}\n\n<Update 1>`,
    );
}
function shared(): Recorded {
    return { action: 2, section: [loreBase(APPLE), sharedUpdate()], report: append };
}
function usage(base: string) {
    return { patches: 0, itemChanges: 0, baseTokens: base.length, patchTokens: 0, staleTokens: 0 };
}

const goalPier = { item: "P1.goal.1", part: "goal" as const, label: "Pier", text: SAIL, marker: marker(SAIL) };
const deleteGoal: Action = { type: "recordDelete", item: "P1.goal.1" };
const pier = `${PRECEDENCE}\n\nOngoing details:\n[Ada: goals: Pier]\nPier: ${SAIL}`;
const withGoal = world({ pages: [page("P1", "Ada", [state("P1.state", CALM), goalPier])] });
const goalSent: Recorded = { action: 0, section: [pier, adaFacts], report: composed };
const oath = { item: "P1.identity", part: "identity" as const, text: "oath Mk00n1x", marker: "Mk00n1x" };
const sworn = world({ pages: [page("P1", "Ada", [oath, state("P1.state", CALM)])] });
const card = `${PRECEDENCE}\n\n${oath.text}`;
const angryUpdate = update(1, `Updated: [Ada: currentState]\n${ANGRY}`);
const revoked = { action: "rebuild", reason: "revoked" } as const;

const MEMORY: Row[] = [
    row(
        "a deleted memory left in the old base",
        "scope",
        "M-09",
        [withGoal, [send(), deleteGoal, send()]],
        [goalSent],
        {
            action: 2,
            section: [pier, adaFacts, update(1, "Removed: [Ada: goals: Pier]")],
            report: { ...append, itemChanges: 1, staleTokens: `Pier: ${SAIL}`.length },
        },
        { action: 2, section: [memoryBase], report: revoked },
    ),
    row(
        "the old text of a current state a person deleted and wrote again",
        "scope",
        "M-09",
        [
            withPages,
            [
                send(),
                { type: "recordDelete", item: "P1.state" },
                { type: "recordAdd", page: "P1", record: state("P1.state", ANGRY) },
                send(),
            ],
        ],
        [remembered],
        { action: 3, section: [memoryBase, angryUpdate], report: changed(1, CALM) },
        { action: 3, section: [memoryBase.replace(CALM, ANGRY)], report: revoked },
    ),
    row(
        "a page set to never left in an earlier update",
        "scope",
        "M-13",
        [
            world({ pages: [ada, page("P2", "Cole", [])] }),
            [
                send(),
                { type: "recordAdd", page: "P2", record: state("P2.state", SAIL) },
                send(),
                { type: "pageMode", page: "P2", mode: "never" },
                send(),
            ],
        ],
        [
            remembered,
            { action: 2, section: [memoryBase, update(1, `Updated: [Cole: currentState]\n${SAIL}`)], report: append },
        ],
        {
            action: 4,
            section: [
                memoryBase,
                update(1, `Updated: [Cole: currentState]\n${SAIL}`),
                update(2, "Removed: [Cole: currentState]"),
            ],
            report: changed(1, SAIL),
        },
        { action: 4, section: [memoryBase], report: revoked },
    ),
    row(
        "a page set to never still named in the card",
        "scope",
        "M-13",
        [
            world({ pages: [page("P1", "Ada", [oath]), page("P2", "Cole", [{ ...goalPier, item: "P2.goal.1" }])] }),
            [{ type: "pageMode", page: "P2", mode: "never" }, send("L1")],
        ],
        [],
        { action: 1, front: [`${card}\n\nCole`], section: [loreBase(APPLE)], report: composed },
        { action: 1, front: [card], section: [loreBase(APPLE)], report: composed },
    ),
    row(
        "a page in the trash left in the card",
        "scope",
        "M-14",
        [
            world({ pages: [ada, page("P2", "Cole", [{ ...oath, item: "P2.identity" }])] }),
            [{ type: "pageTrash", page: "P2" }, send("L1")],
        ],
        [],
        { action: 1, front: [card], section: [loreBase(APPLE), adaFacts], report: composed },
        { action: 1, front: [], section: [loreBase(APPLE), memoryBase], report: composed },
    ),
    row(
        "a superseded memory that survives a new base",
        "scope",
        "M-01",
        [withPages, [send(), editState, compact, send()]],
        [remembered],
        {
            action: 3,
            section: [`${memoryBase}\n[Ada: currentState]\n${ANGRY}`],
            report: { action: "rebuild", reason: "compact" },
        },
        {
            action: 3,
            section: [memoryBase.replace(CALM, ANGRY)],
            report: { action: "rebuild", reason: "compact" },
        },
    ),
    row(
        "the replaced text of a section item in the card in front",
        "scope",
        "M-03",
        [sworn, [send(), editState, send()]],
        [{ action: 0, front: [card], section: [adaFacts], report: composed }],
        { action: 2, front: [`${card}\n${CALM}`], section: [adaFacts, angryUpdate], report: changed(1, CALM) },
        { action: 2, front: [card], section: [adaFacts, angryUpdate], report: changed(1, CALM) },
    ),
    row(
        "an identity in the card and in the section",
        "scope",
        "M-04",
        [sworn, [send()]],
        [],
        {
            action: 0,
            front: [card],
            section: [facts("[Ada: currentState]", CALM, "[Ada: identity]", oath.text)],
            report: composed,
        },
        { action: 0, front: [card], section: [adaFacts], report: composed },
    ),
    row(
        "a memory under another page's name",
        "meaning",
        "M-15",
        [world({ pages: [ada, page("P2", "Cole", [])] }), [send()]],
        [],
        { action: 0, section: [memoryBase.replace("Ada", "Cole")], report: composed },
        { action: 0, section: [memoryBase], report: composed },
    ),
    row(
        "a renamed page's old title in the name of another page's relationship, in a new base",
        "scope",
        "M-15",
        [
            world({ pages: [ada2, cole] }),
            [send(), { type: "pageRename", page: "P2", title: "Dana" }, { type: "restart" }, send()],
        ],
        [{ action: 0, section: couple("Cole"), report: composed }],
        { action: 3, section: couple("Dana", "Cole"), report: composed },
        { action: 3, section: couple("Dana"), report: composed },
    ),
    row(
        "the precedence sentence twice",
        "scope",
        "M-30",
        [withPages, [send()]],
        [],
        { action: 0, front: [`${PRECEDENCE}\n\n${HOUSE}`], section: [memoryBase], report: composed },
        remembered,
    ),
    row(
        "the precedence sentence behind the memory it introduces",
        "meaning",
        undefined,
        [withPages, [send()]],
        [],
        { action: 0, section: [`${adaFacts}\n${PRECEDENCE}`], report: composed },
        remembered,
    ),
    ...(
        [
            ["missing", null],
            ["of an earlier turn", "Current point: Turn 1."],
        ] as const
    ).map(([what, point]) =>
        row(
            `the current turn ${what}`,
            "scope",
            "M-28",
            [withPages, [send(), send()]],
            [remembered],
            { action: 1, section: [memoryBase], report: reuse, point },
            { action: 1, section: [memoryBase], report: reuse },
        ),
    ),
    row(
        "an older line with the current turn left in front",
        "scope",
        "M-28",
        [withPages, [send(), send()]],
        [remembered],
        { action: 1, front: ["Current point: Turn 1.", HOUSE], section: [memoryBase], report: reuse },
        { action: 1, section: [memoryBase], report: reuse },
    ),
    row(
        "memory sent after the chat switched it off",
        "scope",
        "M-29",
        [withPages, [send("L1"), { type: "memorySwitch", on: false }, send("L1")]],
        [{ action: 0, section: [loreBase(APPLE), memoryBase], report: composed }],
        { action: 2, section: [loreBase(APPLE), memoryBase], report: reuse },
        { action: 2, section: [loreBase(APPLE)], report: revoked },
    ),
    row(
        "an unchanged memory sent again in an update",
        "cache",
        "M-02",
        [withPages, [send(), send()]],
        [remembered],
        {
            action: 1,
            section: [memoryBase, update(1, `Updated: [Ada: currentState]\n${CALM}`)],
            report: changed(1, CALM),
        },
        { action: 1, section: [memoryBase], report: reuse },
    ),
];

describe("wrong sections fail one check and their correct pair none", () => {
    judgeRows([...LORE, ...CACHE, ...TOKENS, ...MEMORY]);
});

// -- Which requests there are, and what the chat part holds -------------------------------------------------------

const reply = (script: "ok" | "rejected" | "toolCall"): Action => ({ type: "send", keywords: ["L1"], reply: script });
const firstTry: Recorded = { action: 0, section: [loreBase(APPLE)] };
const again = (kind: Recorded["kind"], extra: Partial<Recorded> = {}): Recorded => ({ ...first, kind, ...extra });
const REQUESTS: Row[] = [
    {
        name: "a second request of a send that calls for none",
        check: "scope",
        rule: "Q-11",
        wrong: trace(plain, [reply("ok")], [firstTry, again("retry")]),
        right: trace(plain, [reply("rejected")], [firstTry, again("retry")]),
    },
    {
        name: "a retry with another prompt",
        check: "cache",
        rule: "Q-11",
        wrong: trace(plain, [reply("rejected")], [firstTry, again("retry", { chat: ["hello again (step 1)"] })]),
        right: trace(plain, [reply("rejected")], [firstTry, again("retry")]),
    },
    {
        name: "a tool follow-up that drops what its first request said",
        check: "cache",
        rule: "Q-09",
        wrong: trace(
            plain,
            [reply("toolCall")],
            [firstTry, again("toolFollowUp", { chat: ["another (step 1)", "the result"] })],
        ),
        right: trace(
            plain,
            [reply("toolCall")],
            [firstTry, again("toolFollowUp", { chat: ["hello (step 1)", "the result"] })],
        ),
    },
    {
        name: "a send with a switch left behind by a deleted entry",
        check: "scope",
        rule: "L-16",
        wrong: trace(
            plain,
            [{ type: "loreOff", slot: "L2" }, deletePear, send("L1")],
            [{ action: 2, section: [loreBase(APPLE)], report: composed }],
        ),
        right: trace(
            plain,
            [{ type: "loreOff", slot: "L2" }, deletePear, { type: "loreOn", slot: "L2" }, send("L1")],
            [{ action: 3, section: [loreBase(APPLE)], report: composed }],
        ),
    },
];

const claude = world({ format: "claude", warming: true });
const cached = { type: "ephemeral" };
/** A Claude request with its cache marker on the section's last entry. */
function claudeBody(given: Trace, maxTokens = 10): Trace {
    for (const record of given.requests) {
        const warm = record.kind === "warm";
        const marked = record.section!.to - 1;
        const block = ({ text }: Entry, index: number) => ({
            type: "text",
            text,
            ...(index === marked && { cache_control: cached }),
        });
        record.body = {
            max_tokens: warm ? maxTokens : 4_000,
            messages: record.entries.map((entry, index) => ({ role: entry.role, content: [block(entry, index)] })),
        };
    }
    return given;
}
const warm = (at: number, extra: Partial<Recorded> = {}): Recorded => ({
    action: 1,
    kind: "warm",
    at,
    section: [loreBase(APPLE, PEAR)],
    chat: ["Continue."],
    ...extra,
});
const long: Action = { type: "advance", ms: 2_400_000 };
const warmed = (...requests: Recorded[]) =>
    trace(claude, [send("L1", "L2"), long], [both, ...requests], { 1: 2_400_000 });
const FIVE = [1, 2, 3, 4, 5].map((n) => warm(n * 280_000));
const WARM: Row[] = [
    {
        name: "a sixth warm request",
        check: "scope",
        rule: "Q-16",
        wrong: claudeBody(warmed(...FIVE, warm(1_680_000))),
        right: claudeBody(warmed(...FIVE)),
    },
    {
        name: "a fifth warm request that never came",
        check: "scope",
        rule: "Q-16",
        wrong: claudeBody(warmed(...FIVE.slice(0, 4))),
        right: claudeBody(warmed(...FIVE)),
    },
    {
        name: "a warm request too soon after the one before it",
        check: "scope",
        rule: "Q-16",
        wrong: claudeBody(warmed(warm(280_000), warm(460_000), ...FIVE.slice(2))),
        right: claudeBody(warmed(...FIVE)),
    },
    {
        name: "a warm request that is not cut at the last cache marker",
        check: "cache",
        rule: "Q-17",
        wrong: claudeBody(warmed(warm(280_000, { chat: ["hello"] }), ...FIVE.slice(1))),
        right: claudeBody(warmed(...FIVE)),
    },
    {
        name: "a warm request that may answer at full length",
        check: "cache",
        rule: "Q-17",
        wrong: claudeBody(warmed(...FIVE), 4_000),
        right: claudeBody(warmed(...FIVE)),
    },
    ...(
        [
            ["was deleted", { type: "recordDelete", item: "P1.goal.1" }],
            ["is on a page set to never", { type: "pageMode", page: "P1", mode: "never" }],
        ] as [string, Action][]
    ).map(([what, change]): Row => {
        const made = (quiet: Action) =>
            claudeBody(
                trace(
                    { ...claude, pages: withGoal.pages },
                    [send(), quiet, wait],
                    [
                        goalSent,
                        {
                            action: 2,
                            kind: "warm",
                            at: 280_000,
                            section: [pier, adaFacts],
                            point: null,
                            chat: ["Continue."],
                        },
                    ],
                    { 2: 320_000 },
                ),
            );
        return {
            name: `a warm request with a memory that ${what}`,
            check: "scope",
            rule: "Q-18",
            wrong: made(change),
            right: made({ type: "preview" }),
        };
    }),
    {
        name: "a warm request of a registration that a later send replaced",
        check: "cache",
        rule: "Q-17",
        ...(() => {
            const made = (url: string, section: string[]) =>
                claudeBody(
                    trace(
                        claude,
                        [send("L1", "L2"), { type: "connection", to: "B" }, send("L1"), wait],
                        [
                            both,
                            {
                                action: 2,
                                connection: "B",
                                url: "http://b/",
                                section: [loreBase(APPLE)],
                                report: composed,
                            },
                            { action: 3, kind: "warm", at: 282_000, url, section, chat: ["Continue."] },
                        ],
                        { 3: 322_000 },
                    ),
                );
            return {
                wrong: made("http://127.0.0.1/v1/chat", [loreBase(APPLE, PEAR)]),
                right: made("http://b/", [loreBase(APPLE)]),
            };
        })(),
    },
    {
        name: "a warm request for a reply that reported no cache use",
        check: "scope",
        rule: "Q-16",
        wrong: claudeBody(
            trace(claude, [{ ...send("L1", "L2"), reply: "uncached" } as Action, wait], [both, warm(280_000)]),
        ),
        right: claudeBody(trace(claude, [send("L1", "L2"), wait], [both, warm(280_000)])),
    },
];

const ask: Action = { type: "ooc", anchor: 0, via: "preview" };
const asked = (action: number) => `Where are we now? (question ${action + 1})`;
const question = (action: number, section: string[], chat = ["hello (step 1)", asked(action)]): Recorded => ({
    action,
    kind: "oocPreview",
    sent: false,
    anchor: 0,
    section,
    chat,
});
const PAST: Row[] = [
    row(
        "a question that carries a message from after its anchor",
        "scope",
        "Q-03",
        [plain, [send("L1"), send("L1"), ask]],
        [first, { action: 1, section: [loreBase(APPLE)], report: reuse }],
        question(2, [loreBase(APPLE)], ["hello (step 1)", "hello (step 2)", asked(2)]),
        question(2, [loreBase(APPLE)]),
    ),
    row(
        "a question whose section was composed anew with lore it does not activate",
        "scope",
        "Q-04",
        [withPages, [send("L1", "L2"), ask]],
        [{ action: 0, section: [loreBase(APPLE, PEAR), memoryBase], report: composed }],
        question(1, [loreBase(APPLE), memoryBase]),
        question(1, [memoryBase]),
    ),
    row(
        "a question that reads an older wording as current",
        "meaning",
        "Q-06",
        [withPages, [send(), editState, send(), ask]],
        [remembered, { action: 2, section: [memoryBase, angryUpdate], report: changed(1, CALM) }],
        question(3, [
            memoryBase,
            update(1, `Updated: [Ada: currentState]\n${ANGRY}`, `Updated: [Ada: currentState]\n${CALM}`),
        ]),
        question(3, [memoryBase, angryUpdate]),
    ),
];

describe("wrong requests fail one check and their correct pair none", () => {
    judgeRows([...REQUESTS, ...WARM, ...PAST]);

    it("lets a question continue the section as it stood at its anchor, with the latest wording added", () => {
        const anew = {
            action: 3,
            section: [memoryBase.replace(CALM, ANGRY)],
            report: { action: "rebuild", reason: "compact" },
        };
        const given = trace(
            withPages,
            [send(), editState, compact, send(), ask],
            [remembered, anew as Recorded, question(4, [memoryBase, angryUpdate])],
        );
        expect(failed(judge(given))).toEqual([]);
    });

    it("takes a message to hold the keyword an entry had when it was sent", () => {
        const twin: Action = {
            type: "loreTwin",
            slot: "L4",
            like: "L1",
            sameId: false,
            text: PLUM,
            marker: marker(PLUM),
        };
        const always: Action = { type: "loreActivation", slot: "L1", to: "always" };
        const after = (actions: Action[], section?: string[]): Recorded => ({
            action: actions.length - 1,
            front: [APPLE],
            ...(section && { section, report: composed }),
        });
        const silent = [twin, always, send("L1")];
        expect(failed(judge(trace(plain, silent, [after(silent)])))).toEqual([]);
        const spoken = [twin, send("L1"), always, { type: "restart" }, { type: "reroll" }] as Action[];
        const before: Recorded = { action: 1, section: [loreBase(APPLE, PLUM)], report: composed };
        const rerolled: Recorded = { ...after(spoken, [loreBase(PLUM)]), kind: "reroll" };
        expect(failed(judge(trace(plain, spoken, [before, rerolled])))).toEqual([]);
    });

    it("judges a tool follow-up as of the request it repeats, however long that took (Q-09)", () => {
        const slow = (at: number) =>
            trace(
                limits({ onCacheExpiry: true }),
                [send("L1", "L2"), reply("toolCall")],
                [
                    both,
                    { action: 1, at, section: [loreBase(APPLE, PEAR)] },
                    {
                        action: 1,
                        at: at + 200_000,
                        kind: "toolFollowUp",
                        section: [loreBase(APPLE, PEAR)],
                        report: reuse,
                    },
                ],
            );
        expect(failed(judge(slow(200_000)))).toEqual([]);
        expect(failed(judge(slow(301_000)))).toMatchObject([{ rule: "R-15" }, { rule: "R-15" }]);
    });

    it("counts a wait without a forbidden warm request as decided", () => {
        const off: Action = { type: "warming", on: false };
        const judgement = judge(claudeBody(trace(claude, [send("L1", "L2"), off, wait], [both], { 2: 322_000 })));
        expect(failedChecks(judgement)).toEqual([]);
        expect(judgement.counts).toContainEqual({ type: "warming", must: 0, may: 0, mustNot: 1, noRule: 0 });
    });

    it("allows a relationship whose other page is in the trash, and only in its current wording after a new base", () => {
        const trash: Action = { type: "pageTrash", page: "P2" };
        const edit: Action = { type: "recordEdit", item: "P1.rel.P2", text: "foe Mk00r2x", marker: "Mk00r2x" };
        const run = (section: string[]) =>
            judge(
                trace(
                    world({ pages: [ada2, cole] }),
                    [send(), edit, trash, send()],
                    [
                        { action: 0, section: couple("Cole"), report: composed },
                        { action: 3, section, report: revoked },
                    ],
                ),
            );
        const alone = facts("[Ada: currentState]", CALM);
        const [kin] = couple("Cole");
        expect(failed(run([`${PRECEDENCE}\n\n${alone}`]))).toEqual([]);
        expect(failed(run([kin.replace("kin Mk00r1x", edit.text), alone]))).toEqual([]);
        expect(failed(run([kin, alone]))).toMatchObject([{ check: "scope", rule: "M-01", item: "P1.rel.P2" }]);
    });
});
