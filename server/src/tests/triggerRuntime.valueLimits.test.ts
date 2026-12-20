// @vitest-environment node
import { describe, expect, it } from "vitest";
import { upgradeLorebook } from "../../../shared/modules.ts";
import { TriggerEffectLimitError } from "../prompt/triggers.ts";
import { ef, harness, out, setVar, trig, v } from "./triggerRuntimeHarness.ts";

const limits = { valueChars: 48, arrayItems: 4 };
const full = "a".repeat(limits.valueChars);
const at = (index: number) => ({ index: String(index), indexType: "value" });
const editChar = (index: number) =>
    out("v2SetCharAt", "text", { source: "A🙂Z", sourceType: "value", ...at(index), ...v("B") });
const editRow = (index: number, value = "X") =>
    out("v2SetCharAt", "text", { source: "row", sourceType: "var", ...at(index), ...v(value) });
const append = out("v2ConcatString", "x", { source1: "x", source1Type: "var", source2: "!", source2Type: "value" });
const split = (source: string, delimiter: string) =>
    out("v2SplitString", "parts", { source, sourceType: "value", delimiter, delimiterType: "value" });
const regexFields = (regex: string, result: string) => ({
    regex,
    regexType: "value",
    flags: "g",
    flagsType: "value",
    result,
    resultType: "value",
});
const extract = (value: string, regex: string, result: string) =>
    out("v2ExtractRegex", "x", { ...v(value), ...regexFields(regex, result) });
const replace = (source: string, regex: string, result: string, replacement = "") =>
    out("v2ReplaceString", "x", {
        source,
        sourceType: "value",
        ...regexFields(regex, result),
        replacement,
        replacementType: "value",
    });
const lore = (content: string) => ({
    name: "Book",
    nameType: "value",
    key: "key",
    keyType: "value",
    content,
    contentType: "value",
    insertOrder: "10",
    insertOrderType: "value",
});

describe("trigger value limits", () => {
    it.each([
        {
            name: "code point indexing, append beyond string, and bounded sparse array/split writes",
            effects: [
                editChar(1),
                editChar(6),
                setVar("a", "=", "[]"),
                ef("v2SetArrayVar", { var: "a", ...at(3), ...v("four") }),
                split("abcd", ""),
            ],
            expected: [
                ["text", "ABZ"],
                ["text", "A🙂ZB"],
                ["a", "[]"],
                ["a", '[null,null,null,"four"]'],
                ["parts", '["a","b","c","d"]'],
            ],
        },
        {
            name: "local array element replacement and join without changing the array",
            chat: { scriptstate: { $rows: '[["A","B","C","D"]]' } },
            effects: [
                ef("v2DeclareLocalVar", { var: "row", ...v("") }),
                out("v2GetArrayVar", "row", { var: "rows", ...at(0) }),
                editRow(1),
                editRow(6),
                editRow(-1),
            ],
            expected: [
                ["text", "AXCD"],
                ["text", "ABCDX"],
                ["text", "ABCD"],
            ],
        },
        {
            name: "join conversions for nulls and nested elements from a dictionary",
            effects: [
                ef("v2DeclareLocalVar", { var: "row", ...v("") }),
                out("v2GetDictVar", "row", {
                    var: '{"a":[null,123,["a","b"],false]}',
                    varType: "value",
                    key: "a",
                    keyType: "value",
                }),
                editRow(1),
            ],
            expected: [["text", "Xa,bfalse"]],
        },
    ])("preserves bounded $name", async ({ chat, effects, expected }) => {
        const h = harness({ limits, chat, triggers: [trig(effects)] });
        await h.run();
        expect(h.varWrites).toEqual(expected);
    });

    it.each([
        {
            name: "character edit overflow on an extracted array",
            chat: { scriptstate: { $rows: '[[null,"A","B"]]' } },
            effects: [
                ef("v2DeclareLocalVar", { var: "row", ...v("") }),
                out("v2GetArrayVar", "row", { var: "rows", ...at(0) }),
                editRow(0, full),
            ],
        },
        { name: "character index past the text limit", effects: [editChar(limits.valueChars)] },
        {
            name: "refused array join",
            effects: [
                out("v2JoinArrayVar", "x", {
                    var: "[1,2,3]",
                    varType: "value",
                    delimiter: full,
                    delimiterType: "value",
                }),
            ],
        },
        { name: "serialized split result overflow", effects: [split(full, "-")] },
    ])("rejects $name without writing the output", async ({ chat, effects }) => {
        const h = harness({ limits, chat, triggers: [trig(effects)] });
        await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
        expect(h.varWrites).toEqual([]);
    });

    it.each([
        ["an array index", ef("v2SetArrayVar", { var: "a", ...at(4), ...v("fifth") })],
        [
            "a numeric dictionary key",
            ef("v2SetDictVar", { var: "a", varType: "var", key: "4", keyType: "value", ...v("fifth") }),
        ],
        [
            "the length key",
            ef("v2SetDictVar", { var: "a", varType: "var", key: "length", keyType: "value", ...v("5") }),
        ],
    ] as const)("blocks sparse extension via %s without a fallback write", async (_, edit) => {
        const h = harness({ limits, triggers: [trig([setVar("a", "=", "[]"), edit])] });
        await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
        expect(h.varWrites).toEqual([["a", "[]"]]);
    });

    it("checks numeric local keys before indexing an array as a dictionary", async () => {
        const h = harness({
            limits,
            triggers: [
                trig([
                    ef("v2DeclareLocalVar", { var: "index", ...v("0") }),
                    setVar("items", "=", "[4]"),
                    out("v2GetArrayVar", "index", { var: "items", ...at(0) }),
                    setVar("a", "=", "[]"),
                    ef("v2SetDictVar", { var: "a", varType: "var", key: "index", keyType: "var", ...v("fifth") }),
                ]),
            ],
        });
        await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
        expect(h.live.scriptstate?.$a).toBe("[]");
    });

    it.each([
        ef("v2PushArrayVar", { var: "a", ...v("more") }),
        ef("v2UnshiftArrayVar", { var: "a", ...v("more") }),
        ef("v2SpliceArrayVar", { var: "a", start: "2", startType: "value", item: "more", itemType: "value" }),
    ])("blocks excess entries in $type without clearing the array", async (edit) => {
        const data = "[1,2,3,4]";
        const h = harness({ limits, triggers: [trig([setVar("a", "=", data), edit])] });
        await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
        expect(h.varWrites).toEqual([["a", data]]);
    });

    it.each([
        { name: "chat concatenation past limit", effects: [setVar("x", "=", full), append], writes: [["x", full]] },
        {
            name: "oversized local declaration",
            effects: [ef("v2DeclareLocalVar", { var: "x", ...v(full + "!") })],
            writes: [],
        },
        { name: "oversized chat variable write", effects: [setVar("x", "=", full + "!")], writes: [] },
        { name: "display temporary overflow", type: "display" as const, effects: [append], writes: [] },
        { name: "request temporary overflow", type: "request" as const, effects: [append], writes: [] },
    ])("enforces variable caps on $name", async ({ type, effects, writes }) => {
        const tempVars = type ? { x: full } : undefined;
        const h = harness({ limits, triggers: [trig(effects, type ? { type } : {})] });
        await expect(h.run(type, type ? { displayMode: true, tempVars } : undefined)).rejects.toThrow(
            TriggerEffectLimitError,
        );
        if (tempVars) expect(tempVars).toEqual({ x: full });
        expect(h.varWrites).toEqual(writes);
    });

    it.each([
        ["abcde", ""],
        ["a-b-c-d-e", "-"],
    ])("refuses excess display split parts for %s", async (text, delimiter) => {
        const tempVars = { parts: "original" };
        const h = harness({ limits, triggers: [trig([split(text, delimiter)], { type: "display" })] });
        await expect(h.run("display", { displayMode: true, tempVars })).rejects.toThrow(TriggerEffectLimitError);
        expect(tempVars.parts).toBe("original");
    });

    describe.each([
        {
            name: "groups in an extraction template",
            effect: extract("abcdef", "(bcd)(ef)", "$1$2$1"),
            output: "bcdefbcd",
        },
        { name: "whole matches in an extraction template", effect: extract("abcd", "b.+", "$&$0"), output: "bcdbcd" },
        {
            name: "replacement patterns inside the extracted match",
            effect: extract("x$`y$'z$$", ".+", "<$&>"),
            output: "<x<y>z$>",
        },
        { name: "a `$&` that a group brings in", effect: extract("k$&", "k(.+)", "[$1]"), output: "[k$&]" },
        { name: "many short matches", effect: replace("a-a-a", "a", "$0", "bcd"), output: "bcd-bcd-bcd" },
        { name: "the text after the last match", effect: replace("a-end", "a", "$0", "bc"), output: "bc-end" },
        { name: "one match's template", effect: replace("-abcd-", "a(bcd)", "$1$&"), output: "-bcdabcd-" },
        {
            name: "replacement patterns around a target group",
            effect: replace("abcde", "a(bc)de", "$1", "[$$|$&|$`|$']"),
            output: "a[$|bc|a|de]de",
        },
    ])("a regex output grown by $name", ({ effect, output }) => {
        it("is stored at exactly the limit", async () => {
            const h = harness({ limits: { ...limits, valueChars: output.length }, triggers: [trig([effect])] });
            await h.run();
            expect(h.varWrites).toEqual([["x", output]]);
        });

        it("is refused one character past the limit, before the effect turns to its output variable", async () => {
            const h = harness({ limits: { ...limits, valueChars: output.length - 1 }, triggers: [trig([effect])] });
            await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
            expect(h.varWrites).toEqual([]);
            // The variable write has a check of its own, after the whole output exists and its name is parsed.
            expect(h.trace).not.toContain("parse:x");
        });
    });

    it.each<{
        name: string;
        char?: Parameters<typeof harness>[0]["char"];
        valueChars?: number;
        effects: Parameters<typeof trig>[0];
        expected: Record<string, unknown>[];
    }>([
        {
            name: "imported zero order kept and absent order defaulted",
            char: {
                globalLore: upgradeLorebook([
                    { comment: "Book", key: "key", content: "old", mode: "normal", insertorder: 0 },
                    { comment: "Book", key: "key", content: "old", mode: "normal" },
                ]),
            },
            effects: [0, 1].map((index) =>
                ef("v2ModifyLorebookByIndex", {
                    ...at(index),
                    ...lore("{{slot}} updated"),
                    name: "{{slot}}",
                    key: "{{slot}}",
                    insertOrder: "{{slot}}",
                }),
            ),
            expected: [
                { content: "old updated", insertorder: 0 },
                { content: "old updated", insertorder: 100 },
            ],
        },
        {
            name: "exact-limit expansion without charging removed slots",
            valueChars: limits.valueChars,
            effects: [
                ef("v2CreateLorebook", lore(full.slice(1))),
                ef("v2ModifyLorebookByIndex", { ...at(0), ...lore("{{slot}}a") }),
            ],
            expected: [{ content: full }],
        },
        ...[limits.valueChars, 500].map((valueChars) => {
            const text = "$$ $& $` $'".padEnd(limits.valueChars / 2, "a");
            return {
                name: `literal replacement tokens under ${valueChars}-char limit`,
                valueChars,
                effects: [
                    ef("v2CreateLorebook", { ...lore(text), name: text, key: text }),
                    ef("v2ModifyLorebookByIndex", {
                        ...at(0),
                        ...lore("{{slot}}{{slot}}"),
                        name: "[{{slot}}]",
                        key: "{{slot}}",
                    }),
                ],
                expected: [{ comment: `[${text}]`, key: text, content: text + text }],
            };
        }),
    ])("expands lore slots with $name", async ({ char, valueChars, effects, expected }) => {
        const h = harness({
            char,
            limits: valueChars ? { ...limits, valueChars } : undefined,
            triggers: [trig(effects)],
        });
        await h.run();
        expect(h.stored.globalLore).toMatchObject(expected);
    });

    it.each([
        {
            name: "oversized new lore entry",
            effects: [ef("v2CreateLorebook", lore(full + "!"))],
            patches: 0,
            content: undefined,
        },
        {
            name: "oversized expanded lore field while preserving earlier edits",
            effects: [
                ef("v2CreateLorebook", lore("a".repeat(24))),
                ef("v2ModifyLorebookByIndex", { ...at(0), ...lore("{{slot}}!") }),
                ef("v2ModifyLorebookByIndex", { ...at(0), ...lore("{{slot}}{{slot}}") }),
            ],
            patches: 2,
            content: "a".repeat(24) + "!",
        },
    ])("rejects $name before publishing a patch", async ({ effects, patches, content }) => {
        const h = harness({ limits, triggers: [trig(effects)] });
        await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
        expect(h.characterPatches).toHaveLength(patches);
        expect(h.stored.globalLore[0]?.content).toBe(content);
    });
});
