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
const append = out("v2ConcatString", "x", { source1: "x", source1Type: "var", source2: "!", source2Type: "value" });
const split = (source: string, delimiter: string) =>
    out("v2SplitString", "parts", { source, sourceType: "value", delimiter, delimiterType: "value" });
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
    it("preserves code point indexing, appends beyond the string and keeps bounded sparse array writes", async () => {
        const h = harness({
            limits,
            triggers: [
                trig([
                    editChar(1),
                    editChar(6),
                    setVar("a", "=", "[]"),
                    ef("v2SetArrayVar", { var: "a", ...at(3), ...v("four") }),
                    split("abcd", ""),
                ]),
            ],
        });
        await h.run();
        expect(h.varWrites).toEqual([
            ["text", "ABZ"],
            ["text", "A🙂ZB"],
            ["a", "[]"],
            ["a", '[null,null,null,"four"]'],
            ["parts", '["a","b","c","d"]'],
        ]);
    });

    it("joins local array elements after replacing one element without changing the array", async () => {
        const edit = (index: number) =>
            out("v2SetCharAt", "text", { source: "row", sourceType: "var", ...at(index), ...v("X") });
        const h = harness({
            limits,
            chat: { scriptstate: { $rows: '[["A","B","C","D"]]' } },
            triggers: [
                trig([
                    ef("v2DeclareLocalVar", { var: "row", ...v("") }),
                    out("v2GetArrayVar", "row", { var: "rows", ...at(0) }),
                    edit(1),
                    edit(6),
                    edit(-1),
                ]),
            ],
        });
        await h.run();
        expect(h.varWrites).toEqual([
            ["text", "AXCD"],
            ["text", "ABCDX"],
            ["text", "ABCD"],
        ]);
    });

    it("preserves join conversions for nulls and nested elements from a dictionary", async () => {
        const h = harness({
            limits,
            triggers: [
                trig([
                    ef("v2DeclareLocalVar", { var: "row", ...v("") }),
                    out("v2GetDictVar", "row", {
                        var: '{"a":[null,123,["a","b"],false]}',
                        varType: "value",
                        key: "a",
                        keyType: "value",
                    }),
                    out("v2SetCharAt", "text", { source: "row", sourceType: "var", ...at(1), ...v("X") }),
                ]),
            ],
        });
        await h.run();
        expect(h.varWrites).toEqual([["text", "Xa,bfalse"]]);
    });

    it("limits character edits on an extracted array before saving the joined text", async () => {
        const h = harness({
            limits,
            chat: { scriptstate: { $rows: '[[null,"A","B"]]' } },
            triggers: [
                trig([
                    ef("v2DeclareLocalVar", { var: "row", ...v("") }),
                    out("v2GetArrayVar", "row", { var: "rows", ...at(0) }),
                    out("v2SetCharAt", "text", { source: "row", sourceType: "var", ...at(0), ...v(full) }),
                ]),
            ],
        });
        await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
        expect(h.varWrites).toEqual([]);
    });

    it("rejects a character index past the text limit without writing the output", async () => {
        const h = harness({ limits, triggers: [trig([editChar(limits.valueChars)])] });
        await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
        expect(h.varWrites).toEqual([]);
    });

    it.each([
        ef("v2SetArrayVar", { var: "a", ...at(4), ...v("fifth") }),
        ef("v2SetDictVar", { var: "a", varType: "var", key: "4", keyType: "value", ...v("fifth") }),
        ef("v2SetDictVar", { var: "a", varType: "var", key: "length", keyType: "value", ...v("5") }),
    ])("blocks sparse extension in $type ($#) without a fallback write", async (edit) => {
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

    it("does not replace a refused join with empty text", async () => {
        const join = out("v2JoinArrayVar", "x", {
            var: "[1,2,3]",
            varType: "value",
            delimiter: full,
            delimiterType: "value",
        });
        const h = harness({ limits, triggers: [trig([join])] });
        await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
        expect(h.varWrites).toEqual([]);
    });

    it("accepts a full chat variable and refuses a longer concatenation before saving", async () => {
        const h = harness({ limits, triggers: [trig([setVar("x", "=", full), append])] });
        await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
        expect(h.varWrites).toEqual([["x", full]]);
    });

    it("also checks local declarations and ordinary variable writes", async () => {
        for (const effect of [ef("v2DeclareLocalVar", { var: "x", ...v(full + "!") }), setVar("x", "=", full + "!")]) {
            const h = harness({ limits, triggers: [trig([effect])] });
            await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
            expect(h.varWrites).toEqual([]);
        }
    });

    it.each(["display", "request"] as const)("keeps the previous %s temporary on overflow", async (type) => {
        const tempVars = { x: full };
        const h = harness({ limits, triggers: [trig([append], { type })] });
        await expect(h.run(type, { displayMode: true, tempVars })).rejects.toThrow(TriggerEffectLimitError);
        expect(tempVars).toEqual({ x: full });
        expect(h.varWrites).toEqual([]);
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

    it("checks the serialized split result, even when the parts fit", async () => {
        const h = harness({ limits, triggers: [trig([split(full, "-")])] });
        await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
        expect(h.varWrites).toEqual([]);
    });

    it("rejects an oversized new lore entry before publishing a patch", async () => {
        const h = harness({ limits, triggers: [trig([ef("v2CreateLorebook", lore(full + "!"))])] });
        await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
        expect(h.characterPatches).toEqual([]);
    });

    it("keeps an imported zero order when filling lore slots and defaults only an absent order", async () => {
        const entry = { comment: "Book", key: "key", content: "old", mode: "normal" };
        const globalLore = upgradeLorebook([{ ...entry, insertorder: 0 }, entry]);
        const edit = (index: number) =>
            ef("v2ModifyLorebookByIndex", {
                ...at(index),
                ...lore("{{slot}} updated"),
                name: "{{slot}}",
                key: "{{slot}}",
                insertOrder: "{{slot}}",
            });
        const h = harness({ char: { globalLore }, triggers: [trig([edit(0), edit(1)])] });
        await h.run();
        expect(h.stored.globalLore).toMatchObject([
            { content: "old updated", insertorder: 0 },
            { content: "old updated", insertorder: 100 },
        ]);
    });

    it("accepts lore expanded to the exact limit without charging removed slots", async () => {
        const h = harness({
            limits,
            triggers: [
                trig([
                    ef("v2CreateLorebook", lore(full.slice(1))),
                    ef("v2ModifyLorebookByIndex", { ...at(0), ...lore("{{slot}}a") }),
                ]),
            ],
        });
        await h.run();
        expect(h.stored.globalLore[0].content).toBe(full);
    });

    it.each([limits.valueChars, 500])(
        "inserts stored lore literally under a %i-character limit",
        async (valueChars) => {
            const text = "$$ $& $` $'".padEnd(limits.valueChars / 2, "a");
            const h = harness({
                limits: { ...limits, valueChars },
                triggers: [
                    trig([
                        ef("v2CreateLorebook", { ...lore(text), name: text, key: text }),
                        ef("v2ModifyLorebookByIndex", {
                            ...at(0),
                            ...lore("{{slot}}{{slot}}"),
                            name: "[{{slot}}]",
                            key: "{{slot}}",
                        }),
                    ]),
                ],
            });
            await h.run();
            expect(h.stored.globalLore[0]).toMatchObject({ comment: `[${text}]`, key: text, content: text + text });
        },
    );

    it("checks expanded lore fields before publishing a patch and preserves earlier edits", async () => {
        const initial = "a".repeat(24);
        const modify = (content: string) => ef("v2ModifyLorebookByIndex", { ...at(0), ...lore(content) });
        const h = harness({
            limits,
            triggers: [trig([ef("v2CreateLorebook", lore(initial)), modify("{{slot}}!"), modify("{{slot}}{{slot}}")])],
        });
        await expect(h.run()).rejects.toThrow(TriggerEffectLimitError);
        expect(h.characterPatches).toHaveLength(2);
        expect(h.stored.globalLore[0].content).toBe(initial + "!");
    });
});
