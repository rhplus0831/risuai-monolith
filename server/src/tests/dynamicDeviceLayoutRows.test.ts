// @vitest-environment node
// The judge and the recorder under the shipped layout, without a server: the `dynamic` card before the last message.
// Hand-written requests, each wrong one paired with a right one that differs as little as it can.
import { describe, expect, it } from "vitest";
import { plainSystem, shippedRange } from "./dynamicDevice/recorder.ts";
import type { Action, Entry, RequestKind, World } from "./dynamicDevice/types.ts";
import {
    ada,
    adaFacts,
    APPLE,
    APPLE_2,
    composed,
    first,
    HOUSE,
    judgeRows,
    loreBase,
    marker,
    PEAR,
    PRECEDENCE,
    type Recorded,
    row,
    send,
    update,
    world,
} from "./dynamicDevice/traces.ts";

const shipped = world({ layout: "shipped" });
const editApple: Action = { type: "loreEdit", slot: "L1", text: APPLE_2, marker: marker(APPLE_2) };
const reroll: Action = { type: "reroll" };
const updated = [loreBase(APPLE), update(1, `Updated: [Lore]\n${APPLE_2}`)];
const patched = {
    action: "append",
    itemChanges: 1,
    staleTokens: APPLE.length,
} as const;
/** The text of the updated section stays in it for the next request. */
const kept = { ...patched, action: "reuse" } as const;
const moved = { action: "rebuild", reason: "prefixChanged" } as const;
const withState = world({ layout: "shipped", pages: [ada] });
const calm = `${PRECEDENCE}\n\n${adaFacts}`;
const after = (actions: Action[]): [World, Action[]] => [shipped, actions];
const rerolled: Recorded = { action: 2, kind: "reroll", section: updated, report: patched };

describe("the text in front of the card", () => {
    judgeRows([
        row(
            "a new message goes on with a section that has an update",
            "cache",
            "R-09",
            after([send("L1"), editApple, reroll, send("L1")]),
            [first, rerolled],
            { action: 3, section: updated, report: kept },
            { action: 3, section: [loreBase(APPLE_2)], report: moved },
        ),
        row(
            "a new message goes on with lore whose keyword stopped",
            "cache",
            "R-09",
            after([send("L1", "L2"), send("L1")]),
            [{ action: 0, section: [loreBase(APPLE, PEAR)], report: composed }],
            { action: 1, section: [loreBase(APPLE, PEAR)], report: { action: "reuse", offLoreTokens: PEAR.length } },
            { action: 1, section: [loreBase(APPLE)], report: moved },
        ),
        row(
            "a new message rebuilds a base that says the same",
            "cache",
            "R-09",
            after([send("L1"), send("L1")]),
            [first],
            { action: 1, section: [loreBase(APPLE)], report: moved },
            { action: 1, section: [loreBase(APPLE)], report: { action: "reuse" } },
        ),
        row(
            "a reroll rebuilds",
            "cache",
            "R-09",
            after([send("L1"), editApple, reroll]),
            [first],
            { action: 2, kind: "reroll", section: [loreBase(APPLE_2)], report: moved },
            rerolled,
        ),
        row(
            "a Continue goes on with lore that is off now",
            "cache",
            "R-09",
            [withState, [send("L1"), { type: "continue" }]],
            [{ action: 0, section: [loreBase(APPLE), calm], report: composed }],
            {
                action: 1,
                kind: "continue",
                section: [loreBase(APPLE), calm],
                report: { action: "reuse", offLoreTokens: APPLE.length },
                point: "Current point: Turn 1.",
            },
            { action: 1, kind: "continue", section: [calm], report: moved, point: "Current point: Turn 1." },
        ),
    ]);
});

describe("withdrawn text", () => {
    judgeRows([
        row(
            "a reroll still sends a deleted entry",
            "scope",
            "L-11",
            after([send("L1", "L2"), { type: "loreDelete", slot: "L2" }, reroll]),
            [{ action: 0, section: [loreBase(APPLE, PEAR)], report: composed }],
            {
                action: 2,
                kind: "reroll",
                section: [loreBase(APPLE, PEAR)],
                report: { action: "reuse", offLoreTokens: PEAR.length },
            },
            { action: 2, kind: "reroll", section: [loreBase(APPLE)], report: { action: "rebuild", reason: "revoked" } },
        ),
    ]);
});

describe("the chat around the card", () => {
    const said = (role: Entry["role"], text: string): Entry => ({ role, text });
    const start = [said("assistant", "greeting"), said("user", "hello (step 1)")];
    const second: Recorded = { action: 1, section: [loreBase(APPLE)], report: { action: "reuse" } };
    const rows = (name: string, wrong: Partial<Recorded>) =>
        row(name, "scope", "R-08", after([send("L1"), send("L1")]), [first], { ...second, ...wrong }, second);
    judgeRows([
        rows("an earlier message is missing", { before: [start[0], said("assistant", "answer to 0")] }),
        rows("an earlier message stands behind the card", {
            before: [start[0]],
            chat: ["hello (step 1)", "hello (step 2)"],
        }),
        rows("the message being answered stands in front of the card", {
            before: [...start, said("assistant", "answer to 0"), said("user", "hello (step 2)")],
            chat: ["something else"],
        }),
        row(
            "a reply in front of the card changes with a reroll",
            "scope",
            "R-08",
            after([send("L1"), send("L1"), reroll]),
            [first, second],
            {
                action: 2,
                kind: "reroll",
                section: [loreBase(APPLE)],
                report: { action: "reuse" },
                before: [...start, said("assistant", "another answer")],
                chat: ["hello (step 2)"],
            },
            {
                action: 2,
                kind: "reroll",
                section: [loreBase(APPLE)],
                report: { action: "reuse" },
                before: [...start, said("assistant", "answer to 0")],
                chat: ["hello (step 2)"],
            },
        ),
    ]);
});

describe("the place of the section (recorder)", () => {
    const [S, U, A] = (["system", "user", "assistant"] as const).map((role) => (text: string): Entry => ({
        role,
        text,
    }));
    const base = S(loreBase(APPLE));
    const point = S("Current point: Turn 2.");
    const before = [S(HOUSE), A("Hi"), U("a (step 1)"), A("Reply 1.")];
    it.each<[string, Entry[], RequestKind, [number, number] | null]>([
        ["before the message being answered", [...before, base, point, U("b (step 2)")], "send", [4, 5]],
        ["without memory", [...before, base, U("b (step 2)")], "reroll", [4, 5]],
        ["with a text sent at a position behind it", [...before, base, U("b (step 2)"), S("at depth")], "send", [4, 5]],
        ["with a tool's result behind it", [...before, base, U("b (step 2)"), U("Rolled 1")], "toolFollowUp", [4, 5]],
        ["nowhere", [...before, point, U("b (step 2)")], "send", null],
        [
            "before the reply a Continue goes on with",
            [...before.slice(0, 3), base, A("R"), S("[Go on]")],
            "continue",
            [3, 4],
        ],
        [
            "before a reply that begins with a tool's result",
            [...before.slice(0, 3), base, U("Rolled 1"), A("R")],
            "preview",
            [3, 4],
        ],
        ["a warm request that ends before the card", [...before, U("Continue.")], "warm", null],
    ])("%s", (_name, entries, kind, range) => {
        expect(shippedRange(entries, kind)).toEqual(range && { from: range[0], to: range[1] });
    });
    it("reads a system entry of the Claude format as one", () => {
        expect(plainSystem([U(`System: ${HOUSE}`), U("hello"), A("System: no")])).toEqual([
            S(HOUSE),
            U("hello"),
            A("System: no"),
        ]);
    });
});
