// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database, customscript } from "../../../shared/database.ts";
import {
    createScriptCache,
    regexScriptCacheKey,
    runRegexScripts,
    type RegexScriptEffect,
    type RegexScriptRun,
} from "../../../shared/scripts/regex.ts";
import { createNodeCbsEvaluator } from "./cbsHost.ts";

/**
 * The shared regex engine under plain Node: the script loop as `processScriptFull`
 * ran it on the client (flags, `<order n>` and the other `<...>` actions, the `@@` directives, the
 * skipped scripts), the effects applied where their script matched, and the cache helpers.
 */
const script = (fields: Partial<customscript>): customscript => ({
    comment: "",
    in: "",
    out: "",
    type: "editoutput",
    ...fields,
});

const identity = (text: string) => text;

function run(data: string, scripts: customscript[], fields: Partial<RegexScriptRun> = {}) {
    const effects: RegexScriptEffect[] = [];
    const result = runRegexScripts(data, scripts, {
        mode: "editoutput",
        chatID: -1,
        parse: identity,
        repeatBackSource: () => "",
        ...fields,
        applyEffect(effect) {
            effects.push(effect);
            fields.applyEffect?.(effect);
        },
    });
    return { data: result, effects };
}

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("the script loop", () => {
    it("runs the scripts of the mode only, in declaration order", () => {
        const scripts = [
            script({ in: "a", out: "b" }),
            script({ in: "b", out: "c", type: "editinput" }),
            script({ in: "b", out: "d" }),
        ];
        expect(run("a", scripts).data).toBe("d");
        expect(run("a", scripts, { mode: "editinput" }).data).toBe("a");
    });

    it("sorts by <order n> descending once any script carries one; unordered scripts count as 0", () => {
        const scripts = [
            script({ in: "a", out: "b" }),
            script({ in: "a", out: "z", ableFlag: true, flag: "g<order 1>" }),
            script({ in: "z", out: "y", ableFlag: true, flag: "g<order 5>" }),
        ];
        // order 5 (no match), order 1 (a -> z), then the unordered script (a -> b: no match left).
        expect(run("a", scripts).data).toBe("z");
    });

    it("logs a malformed pattern and runs the later scripts on every run", () => {
        const scripts = [
            script({ in: "", out: "X" }),
            script({ in: "(unclosed", out: "Y" }),
            script({ in: "hello", out: "bye" }),
        ];
        for (const attempt of [1, 2]) {
            expect(run("hello", scripts)).toEqual({ data: "bye", effects: [] });
            expect(console.error).toHaveBeenCalledTimes(attempt);
            expect(console.error).toHaveBeenNthCalledWith(attempt, expect.any(SyntaxError));
        }
    });

    it("drops unsupported and repeated flags, falls back to u, and ignores the flag without ableFlag", () => {
        expect(run("Hello hello", [script({ in: "hello", out: "hi", ableFlag: true, flag: "ggi z" })]).data).toBe(
            "hi hi",
        );
        expect(run("😀😀", [script({ in: "\\p{Emoji}", out: "b", ableFlag: true, flag: "z" })]).data).toBe("b😀");
        // Quirk: an action-only flag leaves an empty flag string, which falls back to `g`, not `u`.
        expect(run("aaa", [script({ in: "a", out: "b", ableFlag: true, flag: "<cbs>" })]).data).toBe("bbb");
        expect(run("aaa", [script({ in: "a", out: "b", flag: "i" })]).data).toBe("bbb");
    });

    it("reads an action block up to the next > of its line, never closed by the character right after <", () => {
        const parse = (text: string) => text.replaceAll("{{char}}", "Risu");
        const matches = (flag: string) =>
            run("Risu", [script({ in: "{{char}}", out: "x", ableFlag: true, flag })], { parse }).data === "x";
        for (const flag of ["<cbs>", "<no_end_nl><cbs><", "<\n<cbs>", "<a\u2028<cbs>\n>"]) {
            expect(matches(flag), JSON.stringify(flag)).toBe(true);
        }
        // The actions here are "<cbs" and ">cbs", and a block across a line end is none at all.
        for (const flag of ["<<cbs>", "<>cbs>", "<\ncbs>", "<c\nbs>"]) {
            expect(matches(flag), JSON.stringify(flag)).toBe(false);
        }
        // Whatever is left of the flag gives the native flags: "gi" around two blocks.
        expect(run("Aa", [script({ in: "a", out: "b", ableFlag: true, flag: "<x>g<y>i" })]).data).toBe("bb");
    });

    it("expands $n to a newline; quirk: {{data}} in the output stays literal", () => {
        // `outScript.replace(/{{data}}/g, "$&")` inserts the match itself, so nothing changes.
        expect(run("cat dog", [script({ in: "cat", out: "[{{data}}]$n" })]).data).toBe("[{{data}}]\n dog");
    });

    it("appends a newline to an output ending in > unless <no_end_nl>", () => {
        expect(run("x", [script({ in: "x", out: "<em>x</em>" })]).data).toBe("<em>x</em>\n");
        expect(run("x", [script({ in: "x", out: "<em>x</em>", ableFlag: true, flag: "g<no_end_nl>" })]).data).toBe(
            "<em>x</em>",
        );
    });

    it("parses a <cbs> pattern and the replaced text through the run's parse", () => {
        const parse = (text: string) => text.replaceAll("{{char}}", "Risu");
        const scripts = [script({ in: "{{char}}", out: "{{char}}!", ableFlag: true, flag: "g<cbs>" })];
        expect(run("Risu said hi", scripts, { parse }).data).toBe("Risu! said hi");
        // Without the action the pattern is literal and does not match.
        expect(run("Risu said hi", [script({ in: "{{char}}", out: "x" })], { parse }).data).toBe("Risu said hi");
    });

    it("moves matches to the top or the bottom with group substitution; a named group stays literal", () => {
        expect(
            run("body\n<note>keep</note>", [
                script({ in: "<note>(.*?)</note>", out: "@@move_top [$1]", ableFlag: true, flag: "g" }),
            ]).data,
        ).toBe("[keep]\nbody\n");
        expect(
            run("<note>keep</note>\nbody", [
                script({ in: "<note>(?<n>.*?)</note>", out: "$<n> $&", ableFlag: true, flag: "g<move_bottom>" }),
            ]).data,
        ).toBe("\nbody\n$<n> <note>keep</note>");
        expect(run("body", [script({ in: "<x>", out: "@@move_top", ableFlag: true, flag: "g" })]).data).toBe("body");
    });

    it("parses a moved result through the run's parse, like the other replacements (crosscheck row 11)", () => {
        const parse = (text: string) => text.replaceAll("{{user}}", "Uma");
        expect(
            run("<note>hi</note> body", [script({ in: "<note>(.*?)</note>", out: "@@move_top {{user}}: $1" })], {
                parse,
            }).data,
        ).toBe("Uma: hi\n body");
        expect(
            run(
                "<note>hi</note> body",
                [script({ in: "<note>(.*?)</note>", out: "{{user}}: $1", ableFlag: true, flag: "g<move_bottom>" })],
                { parse },
            ).data,
        ).toBe(" body\nUma: hi");
    });
});

describe("CBS after ordinary replacements", () => {
    function countingParser(deferred = "") {
        const db = {
            username: "Uma",
            personas: [],
            globalChatVariables: {},
            templateDefaultVariables: "",
            characters: [
                {
                    type: "character",
                    chaId: "c",
                    name: "Risu",
                    chatPage: 0,
                    chats: [{ id: "chat", message: [], scriptstate: { $deferred: deferred } }],
                },
            ],
        } as unknown as Database;
        const evaluator = createNodeCbsEvaluator(db, { selectedCharID: 0 });
        return vi.fn((text: string) => evaluator.risuChatParser(text));
    }

    it("leaves plain text unchanged without parsing when ordinary replacements miss", () => {
        const parse = countingParser();
        const text = "Plain prose <b>with HTML</b> and {one brace}.";
        const result = run(text, [script({ in: "absent", out: "replacement" })], { parse });
        expect(result).toEqual({ data: text, effects: [] });
        expect(parse).not.toHaveBeenCalled();
    });

    it.each([
        ["{{user}}", "Uma"],
        ["{#if 1\nkept#}", "kept"],
        ["<USER>", "Uma"],
        ["<Char>", "Risu"],
        ["<bot>", "Risu"],
    ])("parses CBS text %j even when an ordinary replacement misses", (text, expected) => {
        const parse = countingParser();
        expect(run(text, [script({ in: "absent", out: "replacement" })], { parse })).toEqual({
            data: expected,
            effects: [],
        });
        expect(parse).toHaveBeenCalledExactlyOnceWith(text);
    });

    it("parses a changed ordinary replacement even when its result is plain text", () => {
        const parse = countingParser();
        expect(run("before", [script({ in: "before", out: "after" })], { parse })).toEqual({
            data: "after",
            effects: [],
        });
        expect(parse).toHaveBeenCalledExactlyOnceWith("after");
    });

    it.each([
        ["{#if 1\nkept#}", "kept"],
        ["{{user}}", "Uma"],
    ])("parses CBS %j introduced by an earlier replacement when a later script misses", (deferred, expected) => {
        const parse = countingParser(deferred);
        const scripts = [
            script({ in: "seed", out: "{{getvar::deferred}}" }),
            script({ in: "absent", out: "replacement" }),
        ];
        // getvar returns the variable's literal CBS text for the next script to evaluate.
        expect(run("seed", scripts, { parse })).toEqual({ data: expected, effects: [] });
        expect(parse).toHaveBeenCalledTimes(2);
        expect(parse).toHaveBeenNthCalledWith(1, "{{getvar::deferred}}");
        expect(parse).toHaveBeenNthCalledWith(2, deferred);
    });

    it("resolves multi-pass CBS introduced by a regex replacement without relying on later scripts", () => {
        const parse = vi.fn((v: string) =>
            v.includes("{{outer}}") ? v.replaceAll("{{outer}}", "{{marker}}") : v.replaceAll("{{marker}}", "PARSED"),
        );
        const result = run("foo bar", [script({ in: "foo", out: "{{outer}}" })], { parse });
        expect(result.data).toBe("PARSED bar");
        expect(parse).toHaveBeenCalledTimes(2);
    });

    it("parses CBS introduced by @@inject, @@move_top, @@move_bottom, and @@repeat_back", () => {
        const parse = vi.fn((v: string) => v.replaceAll("{{marker}}", "PARSED"));
        const injected = run("drop{{marker}}", [script({ in: "drop", out: "@@inject" })], { chatID: 0, parse });
        expect(injected.data).toBe("PARSED");
        expect(parse).toHaveBeenCalledWith("{{marker}}");

        const moved = run(
            "foo bar",
            [
                script({ in: "foo", out: "@@move_top {{marker}} $&", ableFlag: false }),
                script({ in: "bar", out: "{{marker}} $&", ableFlag: true, flag: "g<move_bottom>" }),
            ],
            { parse },
        );
        expect(moved.data).toBe("PARSED foo\n \nPARSED bar");

        const repeated = run("now", [script({ in: "\\{\\{marker\\}\\}", out: "@@repeat_back end_nl" })], {
            chatID: 1,
            parse,
            repeatBackSource: () => "prev {{marker}}",
        });
        expect(repeated.data).toBe("now\nPARSED");
    });

    it("caps multi-pass CBS evaluation at 5 passes and stops on fixed point for forStorage comments", () => {
        let n = 0;
        const loopParse = vi.fn((v: string) => (v.includes("{{loop}}") ? `{{loop}}-${++n}` : v));
        const looped = run("foo", [script({ in: "foo", out: "{{loop}}" })], { parse: loopParse });
        expect(looped.data).toBe("{{loop}}-5");
        expect(loopParse).toHaveBeenCalledTimes(5);

        const storageParse = vi.fn((v: string) => v.replaceAll("{{user}}", "Uma"));
        const stored = run("seed", [script({ in: "seed", out: "{{user}} {{comment::note}}" })], {
            parse: storageParse,
        });
        expect(stored.data).toBe("Uma {{comment::note}}");
        expect(storageParse).toHaveBeenCalledTimes(2);
    });
});

describe("the effects", () => {
    it("applies @@emo and @@inject in script order and removes an injected match", () => {
        const scripts = [
            script({ in: "A", out: "@@emo  happy " }),
            script({ in: "B", out: "@@inject" }),
            script({ in: "C", out: "@@emo sad" }),
            script({ in: "D", out: "x", ableFlag: true, flag: "g<inject>" }),
        ];
        const result = run("ABCD", scripts, { chatID: 0 });
        expect(result.data).toBe("AC");
        expect(result.effects).toEqual([
            { kind: "emotion", name: "happy" },
            { kind: "inject", text: "ABCD" },
            { kind: "emotion", name: "sad" },
            { kind: "inject", text: "ACD" },
        ]);
    });

    it("quirk: @@inject needs a message index; at -1 the directive text replaces the match", () => {
        const result = run("XY", [script({ in: "X", out: "@@inject" })]);
        expect(result.data).toBe("@@injectY");
        expect(result.effects).toEqual([]);
    });

    it("starts a sticky expression at zero on every run and replaces from the position left by test", () => {
        const scripts = [script({ in: "[ab]", out: "@@inject", ableFlag: true, flag: "y" })];
        // test matches `a`, then replace removes `b` and leaves lastIndex at 2.
        const expected = { data: "a!", effects: [{ kind: "inject", text: "ab!" }] };
        expect(run("ab!", scripts, { chatID: 0 })).toEqual(expected);
        expect(run("ab!", scripts, { chatID: 0 })).toEqual(expected);
    });

    it("evicts the least recently used compiled expression after 512 expanded patterns", () => {
        const exec = vi.spyOn(RegExp.prototype, "exec");
        const scripts = [script({ in: "{{pattern}}", out: "matched", ableFlag: true, flag: "g<cbs>" })];
        const expand = (index: number) => {
            const input = `compiled-cache-${index}`;
            const pattern = `^${input}$`;
            exec.mockClear();
            const result = run(input, scripts, { parse: (text) => (text === "{{pattern}}" ? pattern : text) });
            const regex = exec.mock.contexts.find((regex) => regex instanceof RegExp && regex.source === pattern);
            expect(result.data).toBe("matched");
            expect(regex).toBeInstanceOf(RegExp);
            return regex;
        };
        const first = expand(0);
        const second = expand(1);
        for (let i = 2; i < 512; i++) expand(i);
        expect(expand(0)).toBe(first);
        expand(512);
        expect(expand(0)).toBe(first);
        expect(expand(1)).not.toBe(second);
    });

    it("preserves the outer sticky match position when an inject effect runs the same script", () => {
        const scripts = [script({ in: "[xy]", out: "@@inject", ableFlag: true, flag: "y" })];
        const nestedRuns: ReturnType<typeof run>[] = [];
        const outer = run("xy!", scripts, {
            chatID: 0,
            applyEffect: () => {
                nestedRuns.push(run("yx?", scripts, { chatID: 0 }));
            },
        });

        // The inner use matches `y` and removes `x` while the outer use is between test and replace.
        expect(nestedRuns).toEqual([{ data: "y?", effects: [{ kind: "inject", text: "yx?" }] }]);
        expect(outer).toEqual({ data: "x!", effects: [{ kind: "inject", text: "xy!" }] });
    });

    it("applies each effect where its script matched, so a later script's CBS reads the write", () => {
        const db = {
            username: "User",
            personas: [],
            globalChatVariables: {},
            templateDefaultVariables: "",
            characters: [
                {
                    type: "character",
                    chaId: "c",
                    name: "Bot",
                    chatPage: 0,
                    chats: [{ id: "chat", fmIndex: -1, message: [{ chatId: "m", role: "char", data: "OLD" }] }],
                },
            ],
        } as unknown as Database;
        // The chat is read-only to the app outside the chat module; this sink stands in for it.
        const chat = db.characters[0].chats[0] as unknown as { message: { data: string }[] };
        const chatRef = { chaId: "c", chatId: "chat" };
        const evaluator = createNodeCbsEvaluator(db, { selectedCharID: 0 });
        const parse = (text: string) => evaluator.risuChatParser(text, { chatID: 0, chatRef });
        const seen: RegexScriptEffect[] = [];
        const scripts = [
            script({ in: "X", out: "@@inject" }),
            script({ in: "Y", out: "{{lastmessage}}" }),
            script({ in: "{{lastmessage}}", out: "[seen:$&]", ableFlag: true, flag: "g<cbs>" }),
        ];
        const applied = run("XY", scripts, {
            chatID: 0,
            parse,
            applyEffect: (effect) => {
                seen.push(effect);
                if (effect.kind === "inject") {
                    chat.message[0].data = effect.text;
                }
            },
        });
        expect(applied.data).toBe("[seen:XY]");
        expect(chat.message[0].data).toBe("XY");
        expect(applied.effects).toEqual([{ kind: "inject", text: "XY" }]);
        expect(seen).toEqual(applied.effects);

        // A collecting sink leaves the original chat text for later CBS.
        chat.message[0].data = "OLD";
        const collected = run("XY", scripts, { chatID: 0, parse });
        expect(collected.data).toBe("[seen:OLD]");
        expect(collected.effects).toEqual([{ kind: "inject", text: "XY" }]);
        expect(chat.message[0].data).toBe("OLD");
    });

    it("a throwing sink skips the rest of that script only; the effect stays recorded", () => {
        const scripts = [
            script({ in: "X", out: "@@inject" }),
            script({ in: "A", out: "@@emo happy" }),
            script({ in: "Y", out: "y!" }),
        ];
        const result = run("XAY", scripts, {
            chatID: 0,
            applyEffect: (effect) => {
                if (effect.kind === "inject") {
                    throw new Error("message locked");
                }
            },
        });
        // The injected match is not removed (the removal follows the sink), the later scripts run.
        expect(result.data).toBe("XAy!");
        expect(result.effects).toEqual([
            { kind: "inject", text: "XAY" },
            { kind: "emotion", name: "happy" },
        ]);
        expect(console.error).toHaveBeenCalledTimes(1);
    });
});

it("matches a <cbs> pattern without the comment its author wrote in it", () => {
    const { risuChatParser } = createNodeCbsEvaluator({ characters: [], personas: [] } as unknown as Database, {
        selectedCharID: 0,
    });
    const parse = (text: string) => risuChatParser(text, { chara: "Risu", forStorage: true });
    const tag = script({ in: "{{comment::the name}}{{char}}", out: "[$&]", ableFlag: true, flag: "g<cbs>" });
    expect(run("Hi Risu {{comment::note}}", [tag], { parse }).data).toBe("Hi [Risu] {{comment::note}}");
});

describe("@@repeat_back", () => {
    const previous = () => "the previous reply ends here";

    it("quotes the previous message without its comments and hidden keys", () => {
        const data = "<status>calm{{comment::check}}{{hidden_key::k}}</status>";
        const scripts = [script({ in: "<status>.*</status>", out: "@@repeat_back end_nl" })];
        expect(run("now", scripts, { chatID: 1, repeatBackSource: () => data }).data).toBe(
            "now\n<status>calm</status>",
        );
    });

    it("appends the previous message's match in the requested position when the text has none", () => {
        const at = (variant: string) =>
            run("now", [script({ in: "ends here", out: `@@repeat_back ${variant}`.trim() })], {
                chatID: 1,
                repeatBackSource: previous,
            }).data;
        expect(at("")).toBe("nowends here");
        expect(at("end")).toBe("nowends here");
        expect(at("start")).toBe("ends herenow");
        expect(at("end_nl")).toBe("now\nends here");
        expect(at("start_nl")).toBe("ends here\nnow");
        expect(at("sideways")).toBe("now");
    });

    it("quirk: when the text already matches, the directive text replaces the match; nothing without a message index", () => {
        const scripts = [script({ in: "now", out: "@@repeat_back" })];
        expect(run("now", scripts, { chatID: 1, repeatBackSource: previous }).data).toBe("@@repeat_back");
        expect(run("x", [script({ in: "ends", out: "@@repeat_back" })], { repeatBackSource: previous }).data).toBe("x");
    });

    it("quirk: a previous message that does not match throws inside the script, which is skipped", () => {
        const scripts = [script({ in: "zzz", out: "@@repeat_back" }), script({ in: "now", out: "later" })];
        const result = run("now", scripts, { chatID: 1, repeatBackSource: previous });
        expect(result.data).toBe("later");
        expect(console.error).toHaveBeenCalledTimes(1);
        expect(vi.mocked(console.error).mock.calls[0][0]).toBeInstanceOf(TypeError);
    });

    it("skips the script when the source throws (no previous message to read)", () => {
        const result = run("now", [script({ in: "zzz", out: "@@repeat_back" })], {
            chatID: 0,
            repeatBackSource: () => {
                throw new Error("no chat");
            },
        });
        expect(result.data).toBe("now");
        expect(console.error).toHaveBeenCalledTimes(1);
    });
});

it("separates concatenation collisions and skipped versus expanded-empty sources in job cache keys", () => {
    const parse = (text: string) => text.replaceAll("{{blank}}", "");
    const key = (source: customscript, index: number) =>
        regexScriptCacheKey([source], "old", "editoutput", index, "c/chat", parse);
    expect(key(script({ in: "old", out: "z1" }), 2)).not.toBe(key(script({ in: "old", out: "z" }), 12));

    const skipped = script({ in: "", out: "new", flag: "u<cbs>", ableFlag: true });
    const expanded = { ...skipped, in: "{{blank}}" };
    expect(run("old", [skipped], { parse }).data).toBe("old");
    expect(run("old", [expanded], { parse }).data).toBe("newold");
    expect(key(skipped, 0)).not.toBe(key(expanded, 0));
});

describe("the cache helpers", () => {
    it("keys a run by its text, mode, chat, and the scripts of the mode with <cbs> patterns expanded", () => {
        const scripts = [
            script({ in: "{{char}}", out: "x", ableFlag: true, flag: "g<cbs>" }),
            script({ in: "{{char}}", out: "y", type: "editinput" }),
        ];
        const parse = (text: string) => text.replaceAll("{{char}}", "Risu");
        const key = regexScriptCacheKey(scripts, "text", "editoutput", 0, "c/chat", parse);
        expect(key).toBe(JSON.stringify(["text", "editoutput", "c/chat", 0, [["Risu", "x", "g<cbs>", 1, false]]]));
        expect(regexScriptCacheKey(scripts, "text", "editoutput", 0, "c/other", parse)).not.toBe(key);
        expect(regexScriptCacheKey(scripts, "text", "editoutput", 1, "c/chat", parse)).not.toBe(key);
        expect(regexScriptCacheKey(scripts, "text", "editinput", 0, "c/chat", parse)).toBe(
            JSON.stringify(["text", "editinput", "c/chat", 0, [["{{char}}", "y", "", 0, false]]]),
        );
    });

    it("keeps a disabled <cbs> pattern raw in the key without calling parse", () => {
        const scripts = [script({ in: "{{setvar::x::1}}", out: "x", ableFlag: false, flag: "g<cbs>" })];
        const parse = vi.fn((text: string) => text.replaceAll("{{setvar::x::1}}", ""));

        const key = regexScriptCacheKey(scripts, "text", "editoutput", 0, "c/chat", parse);

        expect(parse).not.toHaveBeenCalled();
        expect(key).toBe(
            JSON.stringify(["text", "editoutput", "c/chat", 0, [["{{setvar::x::1}}", "x", "g<cbs>", 0, false]]]),
        );
    });

    it("expands a combined CBS flag in the cache key only when flags are enabled", () => {
        const pattern = "{{char}}";
        const flag = "g<cbs,no_end_nl>";
        const key = (ableFlag: boolean, name: string) =>
            regexScriptCacheKey(
                [script({ in: pattern, out: "x", ableFlag, flag })],
                "text",
                "editoutput",
                0,
                "c/chat",
                (text) => text.replaceAll(pattern, name),
            );

        expect(key(true, "Risu")).toContain('[["Risu",');
        expect(key(true, "Mira")).not.toBe(key(true, "Risu"));
        expect(key(false, "Risu")).toContain(`[[${JSON.stringify(pattern)},`);
        expect(key(false, "Mira")).toBe(key(false, "Risu"));
    });

    it("expands a CBS action after a spaced comma in both the match and the cache key", () => {
        const scripts = [script({ in: "{{char}}", out: "[$&]", ableFlag: true, flag: "g<order 10, cbs>" })];
        const parse = (text: string) => text.replaceAll("{{char}}", "Risu");
        const data = "Risu met Risu";

        expect(run(data, scripts, { parse }).data).toBe("[Risu] met [Risu]");
        expect(regexScriptCacheKey(scripts, data, "editoutput", 0, "c/chat", parse)).toContain('[["Risu",');
    });

    // Reading the flag again from every "<" takes minutes at this length and fails by Vitest's timeout,
    // so no clock is read here. The server builds this key on its main thread.
    it.each([
        ["no >", "<".repeat(600_000)],
        ["a > on the next line", "<".repeat(600_000) + "\n>"],
    ])("reads a flag of 600,000 unclosed < signs in one pass: %s", (_name, flag) => {
        const parse = vi.fn((text: string) => text);
        const scripts = [script({ in: "a", out: "b", ableFlag: true, flag })];
        const key = regexScriptCacheKey(scripts, "text", "editoutput", 0, "c/chat", parse);
        // Compared as a whole, so that a failure does not print the flag.
        expect(key === JSON.stringify(["text", "editoutput", "c/chat", 0, [["a", "b", flag, 1, false]]])).toBe(true);
        expect(parse).not.toHaveBeenCalled();
    });

    it("keeps the most recent entries up to its limit and isolates runs", () => {
        const cache = createScriptCache(2);
        cache.set("a", "1");
        cache.set("b", "2");
        cache.set("c", "3");
        expect(cache.get("a")).toBeUndefined();
        expect(cache.get("b")).toBe("2");
        expect(cache.get("c")).toBe("3");
        const nextRun = createScriptCache();
        expect(nextRun.get("b")).toBeUndefined();
        nextRun.set("b", "new");
        expect(cache.get("b")).toBe("2");
    });
});
