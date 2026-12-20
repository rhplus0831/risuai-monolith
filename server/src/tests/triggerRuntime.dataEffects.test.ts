// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ef, harness, out, setVar, trig, v } from "./triggerRuntimeHarness.ts";

describe("arrays, dictionaries, strings, and the calculator", () => {
    it("runs the array effects and writes the client's fallback values on invalid JSON", async () => {
        const h = harness({
            triggers: [
                trig([
                    ef("v2MakeArrayVar", { var: "a" }),
                    ef("v2PushArrayVar", { var: "a", ...v("x") }),
                    ef("v2PushArrayVar", { var: "a", ...v("y") }),
                    ef("v2UnshiftArrayVar", { var: "a", ...v("w") }),
                    ef("v2SpliceArrayVar", { var: "a", start: "1", startType: "value", item: "s", itemType: "value" }),
                    ef("v2SetArrayVar", { var: "a", index: "0", indexType: "value", ...v("W") }),
                    ef("v2SetArrayVar", { var: "a", index: "nan", indexType: "value", ...v("Z") }),
                    out("v2GetArrayVarLength", "len", { var: "a" }),
                    out("v2GetArrayVar", "at1", { var: "a", index: "1", indexType: "value" }),
                    out("v2GetArrayVar", "at9", { var: "a", index: "9", indexType: "value" }),
                    out("v2GetIndexOfValueInArrayVar", "idx", { var: "a", ...v("y") }),
                    out("v2SliceArrayVar", "sl", {
                        var: "a",
                        start: "1",
                        startType: "value",
                        end: "3",
                        endType: "value",
                    }),
                    out("v2JoinArrayVar", "joined", {
                        var: "a",
                        varType: "var",
                        delimiter: "-",
                        delimiterType: "value",
                    }),
                    out("v2PopArrayVar", "popped", { var: "a" }),
                    out("v2ShiftArrayVar", "shifted", { var: "a" }),
                    ef("v2RemoveIndexFromArrayVar", { var: "a", index: "0", indexType: "value" }),
                    // The fallbacks: an invalid array.
                    setVar("bad", "=", "not json"),
                    out("v2GetArrayVarLength", "badLen", { var: "bad" }),
                    out("v2GetArrayVar", "badAt", { var: "bad", index: "0", indexType: "value" }),
                    out("v2GetIndexOfValueInArrayVar", "badIdx", { var: "bad", ...v("y") }),
                    out("v2SliceArrayVar", "badSl", {
                        var: "bad",
                        start: "0",
                        startType: "value",
                        end: "1",
                        endType: "value",
                    }),
                    out("v2JoinArrayVar", "badJoin", {
                        var: "bad",
                        varType: "var",
                        delimiter: "-",
                        delimiterType: "value",
                    }),
                    out("v2PopArrayVar", "badPop", { var: "bad" }),
                    setVar("bad2", "=", "not json"),
                    ef("v2PushArrayVar", { var: "bad2", ...v("x") }),
                ]),
            ],
        });
        const s = (await h.run())?.chat.scriptstate ?? {};
        expect(s).toMatchObject({
            $len: "4", // ["W","s","x","y"]
            $at1: "s",
            $at9: "null",
            $idx: "3",
            $sl: '["s","x"]',
            $joined: "W-s-x-y",
            $popped: "y",
            $shifted: "W",
            $a: '["x"]',
            $badLen: "0",
            $badAt: "null",
            $badIdx: "-1",
            $badSl: "[]",
            $badJoin: "",
            $badPop: "null",
            // The pop fallback resets the variable; the push fallback does too.
            $bad: "[]",
            $bad2: "[]",
        });
    });

    it("runs the dictionary effects with the client's fallbacks, including a set on a non-dictionary creating one", async () => {
        const h = harness({
            triggers: [
                trig([
                    ef("v2MakeDictVar", { var: "d" }),
                    ef("v2SetDictVar", { var: "d", varType: "var", key: "k", keyType: "value", ...v("1") }),
                    ef("v2SetDictVar", { var: "d", varType: "var", key: "j", keyType: "value", ...v("2") }),
                    ef("v2SetDictVar", { var: "ignored", varType: "value", key: "k", keyType: "value", ...v("1") }),
                    out("v2GetDictVar", "g", { var: "d", varType: "var", key: "k", keyType: "value" }),
                    out("v2GetDictVar", "gm", { var: "d", varType: "var", key: "zz", keyType: "value" }),
                    out("v2HasDictKey", "h", { var: "d", varType: "var", key: "j", keyType: "value" }),
                    out("v2GetDictSize", "n", { var: "d", varType: "var" }),
                    out("v2GetDictKeys", "keys", { var: "d", varType: "var" }),
                    out("v2GetDictValues", "vals", { var: "d", varType: "var" }),
                    ef("v2DeleteDictKey", { var: "d", varType: "var", key: "k", keyType: "value" }),
                    out("v2GetDictKeys", "remaining", { var: "d", varType: "var" }),
                    setVar("bad", "=", "oops"),
                    ef("v2SetDictVar", { var: "bad", varType: "var", key: "k", keyType: "value", ...v("v") }),
                    setVar("bad2", "=", "oops"),
                    out("v2GetDictVar", "bg", { var: "bad2", varType: "var", key: "k", keyType: "value" }),
                    out("v2HasDictKey", "bh", { var: "bad2", varType: "var", key: "k", keyType: "value" }),
                    out("v2GetDictSize", "bn", { var: "bad2", varType: "var" }),
                    out("v2GetDictKeys", "bk", { var: "bad2", varType: "var" }),
                    ef("v2DeleteDictKey", { var: "bad2", varType: "var", key: "k", keyType: "value" }),
                    ef("v2ClearDict", { var: "d" }),
                ]),
            ],
        });
        const s = (await h.run())?.chat.scriptstate ?? {};
        expect(s).toMatchObject({
            $g: "1",
            $gm: "null",
            $h: "1",
            $n: "2",
            $keys: '["k","j"]',
            $vals: '["1","2"]',
            $remaining: '["j"]',
            $bad: '{"k":"v"}',
            $bg: "null",
            $bh: "0",
            $bn: "0",
            $bk: "[]",
            $bad2: "{}",
            $d: "{}",
        });
        expect(s.$ignored).toBeUndefined();
    });

    it("stores an extracted value holding a non-finite number as the text a read returns, other values raw", async () => {
        const get = (name: string, key: string) =>
            out("v2GetDictVar", name, { var: "d", varType: "var", key, keyType: "value" });
        const h = harness({
            triggers: [
                trig([
                    // JSON `1e400` parses to Infinity, which the store refuses.
                    setVar("d", "=", '{"score":1e400,"ok":5,"nest":{"a":[1,-1e400]},"fine":{"a":1}}'),
                    get("score", "score"),
                    get("ok", "ok"),
                    get("nest", "nest"),
                    get("fine", "fine"),
                    setVar("a", "=", "[1e400,2]"),
                    out("v2GetArrayVar", "at0", { var: "a", index: "0", indexType: "value" }),
                    out("v2GetArrayVar", "at1", { var: "a", index: "1", indexType: "value" }),
                    setVar("p", "=", "[1,-1e400]"),
                    out("v2PopArrayVar", "popped", { var: "p" }),
                    setVar("q", "=", "[1e400,1]"),
                    out("v2ShiftArrayVar", "shifted", { var: "q" }),
                ]),
            ],
        });
        const s = (await h.run())?.chat.scriptstate ?? {};
        expect(s).toMatchObject({
            $score: "Infinity",
            $ok: 5,
            $nest: "[object Object]",
            $fine: { a: 1 },
            $at0: "Infinity",
            $at1: 2,
            $popped: "-Infinity",
            $shifted: "Infinity",
        });
        // The store's side gets the same values.
        expect(h.varWrites).toEqual(
            expect.arrayContaining([
                ["score", "Infinity"],
                ["nest", "[object Object]"],
                ["popped", "-Infinity"],
                ["shifted", "Infinity"],
            ]),
        );
    });

    it("takes only a finite lorebook insert order: a create defaults to 100 and a modify keeps the previous one", async () => {
        const lore = (name: string, insertOrder: string, insertOrderType = "value") => ({
            name,
            nameType: "value",
            key: name,
            keyType: "value",
            content: name,
            contentType: "value",
            insertOrder,
            insertOrderType,
        });
        const h = harness({
            triggers: [
                trig([
                    setVar("order", "=", "1e400"),
                    ef("v2CreateLorebook", lore("A", "1e400")),
                    ef("v2CreateLorebook", lore("B", "order", "var")),
                    ef("v2CreateLorebook", lore("C", "-Infinity")),
                    ef("v2CreateLorebook", lore("D", "7")),
                    ef("v2ModifyLorebookByIndex", { index: "3", indexType: "value", ...lore("{{slot}}", "Infinity") }),
                ]),
            ],
        });
        await h.run();
        expect(h.stored.globalLore.map((book) => [book.comment, book.insertorder])).toEqual([
            ["A", 100],
            ["B", 100],
            ["C", 100],
            ["D", 7],
        ]);
    });

    it("runs the string effects and the calculator with `$var` substitution (an unparsable variable counts 0)", async () => {
        const h = harness({
            triggers: [
                trig([
                    setVar("s", "=", "Hello World"),
                    out("v2GetCharAt", "c1", { source: "s", sourceType: "var", index: "1", indexType: "value" }),
                    out("v2GetCharAt", "c9", { source: "s", sourceType: "var", index: "99", indexType: "value" }),
                    out("v2GetCharCount", "n", { source: "s", sourceType: "var" }),
                    out("v2ToLowerCase", "lo", { source: "s", sourceType: "var" }),
                    out("v2ToUpperCase", "up", { source: "s", sourceType: "var" }),
                    out("v2SetCharAt", "set", {
                        source: "s",
                        sourceType: "var",
                        index: "0",
                        indexType: "value",
                        ...v("J"),
                    }),
                    out("v2SplitString", "sp", {
                        source: "s",
                        sourceType: "var",
                        delimiter: " ",
                        delimiterType: "value",
                    }),
                    out("v2ConcatString", "cat", {
                        source1: "a",
                        source1Type: "value",
                        source2: "s",
                        source2Type: "var",
                    }),
                    setVar("x", "=", "4"),
                    setVar("w", "=", "word"),
                    out("v2Calculate", "calc", { expression: "($x + 2) * 3 - $w", expressionType: "value" }),
                    out("v2Calculate", "calcBad", { expression: "(", expressionType: "value" }),
                ]),
            ],
        });
        const s = (await h.run())?.chat.scriptstate ?? {};
        expect(s).toMatchObject({
            $c1: "e",
            $c9: "null",
            $n: "11",
            $lo: "hello world",
            $up: "HELLO WORLD",
            $set: "Jello World",
            $sp: '["Hello","World"]',
            $cat: "aHello World",
            $calc: "18",
        });
        expect(["0", "NaN"]).toContain(s.$calcBad);
    });

    it("evaluates an output name against its value in the client's order (name before a throwing access, and before an awaited count)", async () => {
        const h = harness({
            triggers: [
                trig([out("v2GetArrayVarLength", "out", { var: "arr" }), out("v2Tokenize", "tout", { ...v("text") })]),
            ],
            chat: { scriptstate: { $arr: "null" } },
        });
        await h.run();
        expect(h.trace).toEqual([
            // `setVar(parse(outputVar), JSON.parse(getVar(parse(var))).length)`: the name, then the throw, then the fallback's name again.
            "parse:arr",
            "parse:out",
            "parse:out",
            // `setVar(parse(outputVar), (await tokenize(parse(value))).toString())`: both names before the count.
            "parse:text",
            "parse:tout",
            "tokens:text",
        ]);
    });
});

describe("the regex sites", () => {
    it("v2ExtractRegex substitutes the groups, `$&`, and `$$`, empties them without a match, and throws on an invalid pattern", async () => {
        const extract = (regex: string, result: string, outputVar: string, value = "abc123") =>
            out("v2ExtractRegex", outputVar, {
                ...v(value),
                regex,
                regexType: "value",
                flags: "i",
                flagsType: "value",
                result,
                resultType: "value",
            });
        const h = harness({
            triggers: [
                trig([extract("([A-Z]+)(\\d+)", "$2-$1 [$&] $$ $9", "hit"), extract("zzz", "$1 [$&] $$", "miss")]),
            ],
        });
        const s = (await h.run())?.chat.scriptstate;
        expect(s).toEqual({ $hit: "123-abc [abc123] $ ", $miss: " [] $" });
        const bad = harness({ triggers: [trig([extract("(", "", "o")])] });
        await expect(bad.run()).rejects.toThrow(/Invalid regular expression|Unterminated group/);
    });

    it("v2SplitString splits by a `/pattern/flags` or a bare regex, keeping captured separators, and falls back to [source] on an invalid one", async () => {
        const split = (delimiter: string, outputVar: string) =>
            out("v2SplitString", outputVar, {
                source: "a1b22c",
                sourceType: "value",
                delimiter,
                delimiterType: "regex",
            });
        const h = harness({
            triggers: [trig([split("/\\d+/g", "slashed"), split("(\\d)", "captured"), split("(", "bad")])],
        });
        const s = (await h.run())?.chat.scriptstate;
        expect(s).toEqual({ $slashed: '["a","b","c"]', $captured: '["a","1","b","2","","2","c"]', $bad: '["a1b22c"]' });
    });

    it('v2QuickSearchChat tests the last `depth` messages strictly, loosely, or by regex (an invalid one throws), and answers "0" for a NaN depth', async () => {
        const search = (condition: string, value: string, outputVar: string, depth = "2") =>
            out("v2QuickSearchChat", outputVar, { ...v(value), depth, depthType: "value", condition });
        const h = harness({
            triggers: [
                trig([
                    search("strict", "there", "strict"),
                    search("strict", "ther", "strictPart"),
                    search("loose", "GREET", "loose"),
                    search("loose", "greet", "shallow", "1"),
                    search("regex", "^gre+ting hi", "regex"),
                    search("regex", "x", "nan", "nope"),
                ]),
            ],
        });
        expect((await h.run())?.chat.scriptstate).toEqual({
            $strict: "1",
            $strictPart: "0",
            $loose: "1",
            $shallow: "0",
            $regex: "1",
            $nan: "0",
        });
        const bad = harness({ triggers: [trig([search("regex", "(", "o")])] });
        await expect(bad.run()).rejects.toThrow();
    });

    it("v2QuickSearchChat searches no message for a depth below one, and the whole chat for an infinite one", async () => {
        const search = (depth: string, outputVar: string) =>
            out("v2QuickSearchChat", outputVar, { ...v("e"), depth, depthType: "value", condition: "loose" });
        const h = harness({
            triggers: [
                trig([
                    search("0", "zero"),
                    search("-1", "negative"),
                    search("", "blank"),
                    search("0.5", "fraction"),
                    search("Infinity", "infinite"),
                ]),
            ],
            chat: {
                message: [
                    { role: "char", data: "e" },
                    { role: "user", data: "e" },
                    { role: "char", data: "last" },
                ],
            },
        });
        expect((await h.run())?.chat.scriptstate).toEqual({
            $zero: "0",
            $negative: "0",
            $blank: "0",
            $fraction: "0",
            $infinite: "1",
        });
    });

    it("v2GetLorebookByName matches comments case-insensitively and compiles the pattern even with no entry, so an invalid one throws", async () => {
        const lore = (comment: string) => ({
            key: "",
            comment,
            content: "c",
            mode: "normal",
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false,
        });
        const h = harness({
            triggers: [trig([out("v2GetLorebookByName", "hits", { name: "^L", nameType: "value" })])],
            char: {
                globalLore: [
                    lore("lore one"),
                    lore("other"),
                    lore("Lore two"),
                    { ...lore("x"), comment: undefined } as never,
                ] as never,
            },
        });
        expect((await h.run())?.chat.scriptstate).toEqual({ $hits: "[0,2]" });
        const empty = harness({
            triggers: [trig([out("v2GetLorebookByName", "hits", { name: "(", nameType: "value" })])],
        });
        await expect(empty.run()).rejects.toThrow();
        expect(empty.trace.filter((entry) => entry.startsWith("regex:"))).toEqual(["regex:test:("]);
    });

    it('v2RegexTest answers "1"/"0" and "0" for an invalid pattern', async () => {
        const test = (regex: string, outputVar: string) =>
            out("v2RegexTest", outputVar, { ...v("Hello"), regex, regexType: "value", flags: "i", flagsType: "value" });
        const h = harness({ triggers: [trig([test("^h", "yes"), test("^x", "no"), test("(", "bad")])] });
        expect((await h.run())?.chat.scriptstate).toEqual({ $yes: "1", $no: "0", $bad: "0" });
    });

    describe("v2ReplaceString", () => {
        /**
         * The client's replacer (`v2ReplaceString` of the former `src/ts/process/triggers.ts`), the oracle for the
         * worker-based port.
         */
        const clientReplace = (
            source: string,
            pattern: string,
            flags: string,
            resultFormat: string,
            replacement: string,
        ) =>
            source.replace(new RegExp(pattern, flags), (...args: unknown[]) => {
                const match = args[0] as string;
                const groups = args.slice(1, -2) as (string | number | undefined)[];
                const targetGroupMatch = resultFormat.match(/^\$(\d+)$/);
                if (targetGroupMatch) {
                    const targetIndex = Number(targetGroupMatch[1]);
                    if (targetIndex === 0) {
                        return replacement;
                    }
                    const targetGroup = groups[targetIndex - 1];
                    if (targetGroup) {
                        return match.replace(targetGroup as string, replacement);
                    }
                }
                return resultFormat
                    .replace(/\$[0-9]+/g, (placeholder) => {
                        const index = Number(placeholder.slice(1));
                        return index === 0 ? match : String(groups[index - 1] || "");
                    })
                    .replace(/\$&/g, match)
                    .replace(/\$\$/g, "$");
            });
        const replace = (
            fields: { source: string; regex: string; result: string; replacement: string; flags: string },
            outputVar = "o",
        ) =>
            out("v2ReplaceString", outputVar, {
                source: fields.source,
                sourceType: "value",
                regex: fields.regex,
                regexType: "value",
                result: fields.result,
                resultType: "value",
                replacement: fields.replacement,
                replacementType: "value",
                flags: fields.flags,
                flagsType: "value",
            });

        it.each([
            [
                "a global format replacement",
                { source: "a1b22c", regex: "(\\d+)", result: "[$1|$&|$0|$$]", replacement: "", flags: "g" },
            ],
            [
                "a non-global one (first match only)",
                { source: "a1b2", regex: "\\d", result: "#", replacement: "", flags: "" },
            ],
            [
                "`$0` as the format: the replacement replaces the match",
                { source: "a1b2", regex: "\\d", result: "$0", replacement: "X", flags: "g" },
            ],
            [
                "`$1` as the format: the replacement inside the match",
                { source: "key=val;k2=v2", regex: "(\\w+)=(\\w+)", result: "$2", replacement: "<v>", flags: "g" },
            ],
            [
                "`$1` naming an unmatched group: the format path",
                { source: "ab", regex: "(x)?(b)", result: "$1", replacement: "Z", flags: "g" },
            ],
            [
                "an unmatched capture as an empty string",
                { source: "ab", regex: "(x)?(b)", result: "[$1][$2]", replacement: "", flags: "g" },
            ],
            [
                "named groups: the match offset becomes the last group (the client's `slice(1, -2)`)",
                { source: "aXbX", regex: "(?<l>X)", result: "$1-$2", replacement: "", flags: "g" },
            ],
            [
                "named groups with `$2` as the format: the offset is replaced inside the match",
                { source: "12 and 12", regex: "(?<d>1)2", result: "$2", replacement: "Q", flags: "g" },
            ],
            ["a zero-width global match", { source: "abc", regex: "(?=b)", result: "^", replacement: "", flags: "g" }],
            ["a sticky non-global match", { source: "aab", regex: "a", result: "X", replacement: "", flags: "y" }],
            [
                "unicode and the `$$` escape",
                { source: "😀x😀", regex: "\\p{Emoji}", result: "$$$&", replacement: "", flags: "gu" },
            ],
        ])("reproduces the client's replacer for %s", async (_name, fields) => {
            const h = harness({ triggers: [trig([replace(fields)])] });
            const expected = clientReplace(
                fields.source,
                fields.regex,
                fields.flags,
                fields.result,
                fields.replacement,
            );
            expect((await h.run())?.chat.scriptstate).toEqual({ $o: expected });
        });

        it("falls back to the source on an invalid pattern, reading the source again", async () => {
            const h = harness({
                triggers: [trig([replace({ source: "src", regex: "(", result: "$1", replacement: "", flags: "" })])],
            });
            expect((await h.run())?.chat.scriptstate).toEqual({ $o: "src" });
            expect(h.trace.filter((entry) => entry === "parse:src")).toHaveLength(2);
        });
    });
});
