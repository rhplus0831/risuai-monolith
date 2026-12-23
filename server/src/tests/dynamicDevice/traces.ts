// Hand-written traces for the tests of the judge: a world, a list of actions and the requests a right or a wrong app
// would make of them, with the figures it would report. No server and no product code.
import { expect, it } from "vitest";
import { judgeWith } from "./judge.ts";
import { GUIDANCE_SENTENCE as GUIDANCE, messageTag, PRECEDENCE_SENTENCE as PRECEDENCE, questionTag } from "./reader.ts";
import type {
    Action,
    CheckName,
    Entry,
    Judgement,
    RequestKind,
    RequestRecord,
    Sequence,
    Trace,
    World,
} from "./types.ts";

export { GUIDANCE, PRECEDENCE };

// -- Building traces ----------------------------------------------------------------------------------------------

export const APPLE = "apple Mk0001x";
export const APPLE_2 = "red apple Mk0011x";
export const PEAR = "pear Mk0002x";
export const PEAR_2 = "green pear Mk0012x";
export const PLUM = "plum Mk0004x";
export const HOUSE = "house Mk0003x";
export const CALM = "calm Mk00s1x";
export const ANGRY = "angry Mk00s2x";
export const SAIL = "sail Mk00g1x";

export const lore = (
    slot: `L${number}`,
    text: string,
    extra: Partial<World["lore"][number]> = {},
): World["lore"][number] => ({
    slot,
    id: `id-${slot}`,
    comment: `comment ${slot}`,
    home: "character",
    activation: { keyword: `word${slot}` },
    text,
    marker: marker(text),
    ...extra,
});
export const marker = (text: string) => /Mk[0-9a-z]{4}x/.exec(text)![0];
export const state = (item: string, text: string) => ({
    item,
    part: "currentState" as const,
    text,
    marker: marker(text),
});
export const page = (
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

export const NO_LIMITS: World["policy"] = {
    patchCount: null,
    itemChanges: null,
    stalePercent: null,
    patchTokens: null,
    onCacheExpiry: false,
};
export const world = (extra: Partial<World> = {}): World => ({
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

export const loreBase = (...texts: string[]) =>
    `<Active Lorebook Entries>\n${texts
        .map((text, index) => `[Lore${index ? ` (${index + 1})` : ""}]\n${text}`)
        .join("\n\n")}\n</Active Lorebook Entries>`;
export const facts = (...lines: string[]) => `Current facts:\n${lines.join("\n")}`;
export const update = (number: number, ...blocks: string[]) =>
    `${number === 1 ? `${GUIDANCE}\n\n` : ""}<Update ${number}>\n${blocks.join("\n\n")}\n</Update ${number}>`;

export const send = (...keywords: `L${number}`[]): Action => ({ type: "send", keywords, reply: "ok" });

export type Recorded = {
    action: number;
    kind?: RequestKind;
    front?: string[];
    /** Under the shipped layout, the chat's messages in front of the card; given by the builder where absent. */
    before?: Entry[];
    section?: string[];
    report?: Partial<NonNullable<RequestRecord["report"]>> & { action: "compose" | "append" | "reuse" | "rebuild" };
    at?: number;
    /** The chat's messages; given by the builder, one with its step tag for each send so far, where absent. */
    chat?: string[];
    /** The line with the current turn; given by the builder where memory shows anything. */
    point?: string | null;
    /** What the report read again at the end differs in; absent, it was not read again. */
    later?: Partial<NonNullable<RequestRecord["report"]>>;
    url?: string;
    body?: Record<string, unknown>;
} & Partial<Pick<RequestRecord, "connection" | "headers" | "anchor" | "fresh" | "sent" | "meter" | "preview">>;

export const system = (text: string): Entry => ({ role: "system", text });

/** The figures a correct app would report are given by hand where they are not a plain sum of the entries. */
export function request(seq: number, given: Recorded): RequestRecord {
    const front = given.front ?? [HOUSE];
    const before = given.before ?? [];
    const section = given.section ?? [];
    const start = front.length + before.length;
    const updates = section.filter((text) => text.includes("<Update "));
    const sum = (texts: string[]) => texts.reduce((total, text) => total + text.length, 0);
    const entries = [
        ...front.map(system),
        ...before,
        ...section.map(system),
        ...(given.point ? [system(given.point)] : []),
        ...(given.chat ?? ["hello"]).map((text) => ({ role: "user" as const, text })),
    ];
    const report = given.report && {
        patches: updates.length,
        itemChanges: 0,
        baseTokens: sum(section) - sum(updates),
        patchTokens: sum(updates),
        staleTokens: 0,
        ...given.report,
    };
    const record: RequestRecord = {
        seq,
        action: given.action,
        kind: given.kind ?? "send",
        sent: given.sent ?? true,
        at: given.at ?? given.action * 1_000,
        connection: given.connection ?? "A",
        url: given.url ?? "http://127.0.0.1/v1/chat",
        headers: given.headers ?? {},
        body: { messages: entries.map(({ role, text }) => ({ role, content: text })), ...given.body },
        entries,
        section: section.length > 0 ? { from: start, to: start + section.length } : null,
        anchor: given.anchor,
        fresh: given.fresh,
        ...(given.meter && { meter: given.meter }),
        ...(given.preview && { preview: given.preview }),
        ...(report && { report }),
        ...(report && given.later && { laterReport: { ...report, ...given.later } }),
    };
    return record;
}

/** The chat of a right request under the shipped layout: all but its last message in front of the card. */
function shippedChat(actions: Action[], { action, kind = "send" }: Recorded): Pick<Recorded, "before" | "chat"> {
    const texts = actions.slice(0, action + 1).flatMap(({ type }, index): Entry[] =>
        type === "send"
            ? [
                  { role: "user", text: `hello ${messageTag(index)}` },
                  { role: "assistant", text: `answer to ${index}` },
              ]
            : [],
    );
    // The message being answered has no reply yet; a Continue and a preview end with one.
    if (kind !== "continue" && kind !== "preview") texts.pop();
    const last = texts.pop()!;
    return { before: [{ role: "assistant", text: "greeting" }, ...texts], chat: [last.text] };
}

const LIMITS = ["expired", "patchCount", "itemChanges", "stalePercent", "patchTokens"];

export function trace(
    start: World,
    actions: Action[],
    requests: Recorded[],
    times: Record<number, number> = {},
): Trace {
    const sequence: Sequence = { world: start, actions };
    return {
        sequence,
        outcomes: actions.map((_, index) => ({ index, result: "applied", at: times[index] ?? index * 1_000 })),
        requests: requests.map((given, seq) => {
            const memory = [...(given.front ?? []), ...(given.section ?? [])].some((text) => text.includes(PRECEDENCE));
            const turn = actions.slice(0, given.action + 1).filter(({ type }) => type === "send").length;
            const past = given.kind === "ooc" || given.kind === "oocPreview";
            const last = past ? (given.anchor ?? -1) : given.action;
            const shipped =
                start.layout === "shipped" && given.kind !== "warm" ? shippedChat(actions, given) : undefined;
            const chat = actions.flatMap(({ type }, index) =>
                type === "send" && index <= last ? [`hello ${messageTag(index)}`] : [],
            );
            if (past) chat.push(`Where are we now? ${questionTag(given.action)}`);
            // What a right report says of its reason, unless the row says otherwise.
            const reason = given.report?.reason;
            const asked = actions.slice(0, given.action).findLast((action) => action.type === "compact")?.when;
            const about =
                reason === "compact"
                    ? { requested: asked }
                    : reason && LIMITS.includes(reason)
                      ? { reached: [reason] as NonNullable<RequestRecord["report"]>["reached"] }
                      : {};
            const report = given.report && { ...about, ...given.report };
            return request(seq, {
                ...(chat.length > 0 && given.kind !== "warm" && { chat }),
                ...shipped,
                point: memory ? `Current point: Turn ${turn}.` : null,
                ...given,
                report,
            });
        }),
    };
}

export const composed = { action: "compose", reason: "initial" } as const;
export const failed = (judgement: Judgement) => judgement.verdicts.filter((verdict) => !verdict.pass);
export const failedChecks = (judgement: Judgement): CheckName[] => [
    ...new Set(failed(judgement).map((one) => one.check)),
];

// -- The table of R9 ----------------------------------------------------------------------------------------------

export type Row = {
    name: string;
    check: CheckName;
    rule?: string;
    wrong: Trace;
    right: Trace;
    /** Another right one. */
    rebuilt?: Trace;
    loreBudget?: number;
};

/** The same world and actions with two last requests. */
export function row(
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

export const first: Recorded = { action: 0, section: [loreBase(APPLE)], report: composed };
export const both: Recorded = { action: 0, section: [loreBase(APPLE, PEAR)], report: composed };
export const plain = world();
export const editPear: Action = { type: "loreEdit", slot: "L2", text: PEAR_2, marker: marker(PEAR_2) };
export const deletePear: Action = { type: "loreDelete", slot: "L2" };
export const pearUpdate = update(1, `Updated: [Lore (2)]\n${PEAR}`);
export const ada = page("P1", "Ada", [state("P1.state", CALM)]);
export const adaFacts = facts("[Ada: currentState]", CALM);
export const withPages = world({ pages: [ada] });
export const editState: Action = { type: "recordEdit", item: "P1.state", text: ANGRY, marker: marker(ANGRY) };

/** Every wrong trace fails the one check its row names, and its correct pair none. */
export function judgeRows(rows: readonly Row[]) {
    it.each(rows)("$name", ({ check, rule, wrong, right, rebuilt, loreBudget }) => {
        const limits = { loreBudget: loreBudget ?? 100_000 };
        expect(failed(judgeWith(right, limits))).toEqual([]);
        if (rebuilt) expect(failed(judgeWith(rebuilt, limits))).toEqual([]);
        const judgement = judgeWith(wrong, limits);
        expect(failedChecks(judgement)).toEqual([check]);
        if (rule) expect(failed(judgement).map((one) => one.rule)).toContain(rule);
    });
}
