// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { character, groupChat } from "../../../shared/database.ts";
import {
    displayAllowList,
    requestAllowList,
    type triggerEffect,
    type triggerscript,
} from "../../../shared/triggers.ts";
import { LuaJobFatalError } from "../lua/bindings.ts";
import { createCommandExecutor } from "../prompt/commands.ts";
import {
    hasRequestTriggers,
    MAX_TRIGGER_EFFECTS,
    parseKeyValue,
    type TriggerArg,
    type TriggerMode,
} from "../prompt/triggers.ts";
import { ef, harness, out, say, setVar, texts, trig, v } from "./triggerRuntimeHarness.ts";

const lua = (code: string, extra: Partial<triggerscript> = {}) =>
    trig([ef("triggerlua", { code })], { comment: "lua", ...extra });

type Harness = ReturnType<typeof harness>;
const notice = (h: Harness, kind: string) => h.notices.filter((entry) => entry.kind === kind);

afterEach(() => {
    vi.restoreAllMocks();
});

describe("trigger stage chat copies", () => {
    it("returns null without copying the chat when the character and modules have no triggers", async () => {
        const h = harness({ triggers: [] });
        const clone = vi.spyOn(globalThis, "structuredClone");

        for (const mode of ["start", "input", "output", "manual"] as const) {
            clone.mockClear();
            const result = await h.runtime.runTrigger(h.stored, mode, { chat: h.live });

            expect(result, mode).toBeNull();
            expect(
                clone.mock.calls.filter(([value]) => value === h.live),
                mode,
            ).toHaveLength(0);
        }
    });

    it("keeps a working chat copy and a non-null result when a character or module trigger exists, even for another stage", async () => {
        for (const source of ["character", "module"] as const) {
            const trigger = trig([]);
            const h = harness({
                triggers: source === "character" ? [trigger] : [],
                moduleTriggers: source === "module" ? [trigger] : [],
            });
            const clone = vi.spyOn(globalThis, "structuredClone");
            try {
                for (const mode of ["start", "input", "output", "manual"] as const) {
                    clone.mockClear();
                    const result = await h.runtime.runTrigger(h.stored, mode, { chat: h.live, manualName: "go" });
                    const label = `${source} trigger, ${mode} stage`;

                    expect(result, label).toMatchObject({ chat: h.live });
                    expect(
                        clone.mock.calls.filter(([value]) => value === h.live),
                        label,
                    ).toHaveLength(0);
                    expect(result?.chat, label).not.toBe(h.live);
                    expect(result?.chat.message, label).not.toBe(h.live.message);
                    expect(result?.chat.message[0], label).toBe(h.live.message[0]);
                    expect(result?.chat.scriptstate, label).toBe(h.live.scriptstate);
                }
            } finally {
                clone.mockRestore();
            }
        }
    });
});

describe("variables", () => {
    it("applies every operator on the working copy's scriptstate, hands the store one key per change, and CBS reads the write", async () => {
        const h = harness({
            triggers: [
                trig([
                    setVar("x", "=", "5"),
                    setVar("x", "+=", "2"),
                    setVar("y", "-=", "3"), // "null" → 0 - 3
                    setVar("x", "*=", "3"),
                    setVar("x", "/=", "7"),
                    setVar("x", "%=", "2"),
                    setVar("x", "=", "{{getvar::x}}"), // no change: no write
                    say("char", "x={{getvar::x}} y={{getvar::y}}"),
                ]),
            ],
        });
        const result = await h.run();
        expect(result?.chat.scriptstate).toEqual({ $x: "1", $y: "-3" });
        expect(texts(result?.chat).at(-1)).toBe("char:x=1 y=-3");
        expect(h.varWrites).toEqual([
            ["x", "5"],
            ["x", "7"],
            ["y", "-3"],
            ["x", "21"],
            ["x", "3"],
            ["x", "1"],
        ]);
        expect(h.metaWrites).toEqual([]);
        expect(notice(h, "updateGUI")).toHaveLength(1);
    });

    it("reads a local, then the scriptstate, then the character's and the template's defaults, else \"null\"", async () => {
        const h = harness({
            triggers: [
                trig([
                    ef("v2DeclareLocalVar", { var: "dv", ...v("local") }),
                    out("v2ConcatString", "o1", {
                        source1: "dv",
                        source1Type: "var",
                        source2: "",
                        source2Type: "value",
                    }),
                    ef("v2EndIndent", {}, 0),
                    out("v2ConcatString", "o2", {
                        source1: "dv",
                        source1Type: "var",
                        source2: "",
                        source2Type: "value",
                    }),
                    out("v2ConcatString", "o3", {
                        source1: "tv",
                        source1Type: "var",
                        source2: "",
                        source2Type: "value",
                    }),
                    out("v2ConcatString", "o4", {
                        source1: "zz",
                        source1Type: "var",
                        source2: "",
                        source2Type: "value",
                    }),
                    out("v2ConcatString", "o5", {
                        source1: "s",
                        source1Type: "var",
                        source2: "",
                        source2Type: "value",
                    }),
                ]),
            ],
            chat: { scriptstate: { $s: "stored" } },
        });
        const result = await h.run();
        expect(result?.chat.scriptstate).toMatchObject({
            $o1: "local",
            $o2: "7",
            $o3: "9",
            $o4: "null",
            $o5: "stored",
        });
        // `parseKeyValue` keeps only `key=value` lines.
        expect(parseKeyValue("dv=7\nbad\n=x\n")).toEqual([["dv", "7"]]);
        expect(parseKeyValue(undefined)).toEqual([]);
    });

    it("scopes a local to its indent, writes a set of it to the local and not the chat, and clears it at the indent's end", async () => {
        const h = harness({
            triggers: [
                trig([
                    setVar("g", "=", "1"),
                    ef("v2If", { condition: "=", source: "g", target: "1", targetType: "value" }),
                    ef("v2DeclareLocalVar", { var: "l", ...v("a") }, 1),
                    setVar("l", "=", "b", 1),
                    say("char", "in {{getvar::l}}", 1),
                    out(
                        "v2ConcatString",
                        "inner",
                        { source1: "l", source1Type: "var", source2: "", source2Type: "value" },
                        1,
                    ),
                    ef("v2EndIndent", {}, 1),
                    out("v2ConcatString", "after", {
                        source1: "l",
                        source1Type: "var",
                        source2: "",
                        source2Type: "value",
                    }),
                ]),
            ],
        });
        const result = await h.run();
        // The local never reaches the chat: CBS (the stored chat) sees "null"; the native read sees it.
        expect(texts(result?.chat).at(-1)).toBe("char:in null");
        expect(result?.chat.scriptstate).toEqual({ $g: "1", $inner: "b", $after: "null" });
    });

    it("in display mode writes temporary variables only, reads them after the defaults, and persists nothing", async () => {
        // A manual run with `displayMode` reaches the writers' guards (a display run's allowlist
        // would filter them first); the guards are the same.
        const h = harness({
            triggers: [
                trig([
                    setVar("x", "=", "1"),
                    setVar("dv", "=", "2"),
                    out("v2ConcatString", "o", { source1: "x", source1Type: "var", source2: "dv", source2Type: "var" }),
                    ef("v2SetAuthorNote", v("n")),
                    ef("v2SetCharacterDesc", v("d")),
                    ef("v2SetPersonaDesc", v("p")),
                    ef("v2CreateLorebook", {
                        name: "L",
                        nameType: "value",
                        key: "",
                        keyType: "value",
                        content: "",
                        contentType: "value",
                        insertOrder: "",
                        insertOrderType: "value",
                    }),
                ]),
            ],
        });
        const tempVars: Record<string, string> = {};
        const result = await h.run("manual", { displayMode: true, tempVars });
        // The defaults still win over a temporary value: `dv` reads the character's "7".
        expect(tempVars).toEqual({ x: "1", dv: "2", o: "17" });
        expect(result?.tempVars).toBe(tempVars);
        expect(result?.chat.note).toBe("n");
        expect(h.metaWrites).toEqual([]);
        expect(h.varWrites).toEqual([]);
        expect(h.characterPatches).toEqual([]);
        expect(h.personaWrites).toEqual([]);
        expect(notice(h, "updateGUI")).toEqual([]);
    });

    it("owns and returns the temporary-variable map when the caller gives none", async () => {
        const h = harness({ triggers: [trig([setVar("x", "=", "yes")], { type: "display" })] });
        const result = await h.run("display", { displayMode: true });
        expect(result?.tempVars).toEqual({ x: "yes" });
    });

    it("warns and goes on when the chat is gone, writing nothing", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const h = harness({ triggers: [trig([setVar("x", "=", "1"), ef("v2SetAuthorNote", v("n"))])] });
        h.state.chatGone = true;
        const result = await h.run();
        expect(result?.chat.scriptstate).toEqual({ $x: "1" });
        expect(result?.chat.note).toBe("n");
        expect(h.metaWrites).toEqual([]);
        expect(h.varWrites).toEqual([]);
        expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
            expect.stringMatching(/chat is gone/),
            expect.stringMatching(/chat is gone/),
        ]);
    });
});

describe("control flow", () => {
    const branch = (condition: string, source: string, target: string, targetType = "value") => [
        ef("v2If", { condition, source, target, targetType }),
        say("char", "yes", 1),
        ef("v2EndIndent", {}, 1),
        ef("v2Else"),
        say("char", "no", 1),
        ef("v2EndIndent", {}, 1),
    ];

    it.each([
        ["=", "1.0", "1", "yes"],
        ["=", "a", "a", "yes"],
        ["!=", "1.0", "1", "no"],
        [">", "2", "1", "yes"],
        ["<", "2", "1", "no"],
        [">=", "1", "1", "yes"],
        ["<=", "2", "1", "no"],
        ["∈", "a", '["a","b"]', "yes"],
        ["∈", "a", "not json", "no"],
        ["∋", '["a"]', "a", "yes"],
        ["∉", "c", '["a"]', "yes"],
        ["∉", "a", "not json", "yes"],
        ["∌", '["a"]', "a", "no"],
        ["≒", "1.00001", "1", "yes"],
        ["≒", "Hello World", "helloworld", "yes"],
        ["≡", "1", "true", "yes"],
        ["≡", "0", "false", "yes"],
        ["≡", "x", "x", "yes"],
    ])("`%s` with source %j and target %j takes the %s branch", async (condition, source, target, branchTaken) => {
        const h = harness({
            triggers: [trig([setVar("s", "=", source), ...branch(condition, "s", target)])],
        });
        const result = await h.run();
        expect(texts(result?.chat).slice(2)).toEqual([`char:${branchTaken}`]);
    });

    it("reads a v2If source as a variable and a v2IfAdvanced source by its type", async () => {
        const h = harness({
            triggers: [
                trig([
                    setVar("s", "=", "7"),
                    ef("v2IfAdvanced", {
                        condition: "=",
                        source: "7",
                        sourceType: "value",
                        target: "s",
                        targetType: "var",
                    }),
                    say("char", "advanced", 1),
                    ef("v2EndIndent", {}, 1),
                ]),
            ],
        });
        expect(texts((await h.run())?.chat).slice(2)).toEqual(["char:advanced"]);
    });

    it("loops N times with the counter kept per trigger, breaks out of a loop, and stops the trigger", async () => {
        const h = harness({
            triggers: [
                trig([
                    ef("v2LoopNTimes", v("3")),
                    setVar("n", "+=", "1", 1),
                    ef("v2EndIndent", { endOfLoop: true }, 1),
                    ef("v2Loop"),
                    setVar("k", "+=", "1", 1),
                    ef("v2If", { condition: "=", source: "k", target: "2", targetType: "value" }, 1),
                    ef("v2BreakLoop", {}, 2),
                    ef("v2EndIndent", {}, 2),
                    ef("v2EndIndent", { endOfLoop: true }, 1),
                    say("char", "after loops"),
                    ef("v2StopTrigger"),
                    say("char", "never"),
                ]),
                trig([say("char", "second trigger")]),
            ],
        });
        const result = await h.run();
        expect(result?.chat.scriptstate).toEqual({ $n: "3", $k: "2" });
        expect(texts(result?.chat).slice(2)).toEqual(["char:after loops", "char:second trigger"]);
    });

    it("breaks out of the enclosing loop before a nested loop in its body", async () => {
        const h = harness({
            triggers: [
                trig([
                    ef("v2LoopNTimes", v("3")),
                    setVar("outer", "+=", "1", 1),
                    ef("v2BreakLoop", {}, 1),
                    ef("v2LoopNTimes", v("2"), 1),
                    setVar("inner", "+=", "1", 2),
                    ef("v2EndIndent", { endOfLoop: true }, 2),
                    setVar("tail", "+=", "1", 1),
                    ef("v2EndIndent", { endOfLoop: true }, 1),
                    say("char", "after outer {{getvar::outer}}"),
                ]),
            ],
        });

        const result = await h.run();

        expect(result?.chat.scriptstate).toEqual({ $outer: "1" });
        expect(texts(result?.chat).slice(2)).toEqual(["char:after outer 1"]);
    });

    it("breaks out of the enclosing loop from an if before a sibling loop", async () => {
        const h = harness({
            triggers: [
                trig([
                    ef("v2LoopNTimes", v("3")),
                    setVar("outer", "+=", "1", 1),
                    ef("v2If", { condition: "=", source: "outer", target: "1", targetType: "value" }, 1),
                    ef("v2BreakLoop", {}, 2),
                    ef("v2EndIndent", {}, 2),
                    ef("v2LoopNTimes", v("2"), 1),
                    setVar("inner", "+=", "1", 2),
                    ef("v2EndIndent", { endOfLoop: true }, 2),
                    setVar("tail", "+=", "1", 1),
                    ef("v2EndIndent", { endOfLoop: true }, 1),
                    say("char", "after outer {{getvar::outer}}"),
                ]),
            ],
        });

        const result = await h.run();

        expect(result?.chat.scriptstate).toEqual({ $outer: "1" });
        expect(texts(result?.chat).slice(2)).toEqual(["char:after outer 1"]);
    });

    const loopEnd = (indent: number) => ef("v2EndIndent", { endOfLoop: true }, indent);
    // The editor once deleted only the loop's own row: its body kept the indent, and its closing row stayed.
    const deletedLoop = (indent: number) => [setVar("body", "+=", "1", indent), loopEnd(indent)];

    it.each<[string, triggerEffect[], Record<string, string>]>([
        ["in a trigger without another loop", deletedLoop(1), { $body: "1" }],
        [
            "after a loop that has its own closing row",
            [
                ef("v2Loop"),
                setVar("loop", "+=", "1", 1),
                ef("v2If", { condition: "=", source: "loop", target: "2", targetType: "value" }, 1),
                ef("v2BreakLoop", {}, 2),
                ef("v2EndIndent", {}, 2),
                loopEnd(1),
                ...deletedLoop(1),
            ],
            { $loop: "2", $body: "1" },
        ],
        [
            "inside a loop",
            [ef("v2LoopNTimes", v("3")), ...deletedLoop(2), setVar("loop", "+=", "1", 1), loopEnd(1)],
            { $body: "3", $loop: "3" },
        ],
        [
            "around a loop",
            [ef("v2LoopNTimes", v("3"), 1), setVar("loop", "+=", "1", 2), loopEnd(2), ...deletedLoop(1)],
            { $loop: "3", $body: "1" },
        ],
    ])("goes on past the closing row of a deleted loop %s", async (_where, effects, counts) => {
        const h = harness({
            triggers: [trig([setVar("before", "+=", "1"), ...effects, setVar("after", "+=", "1")])],
        });
        const result = await h.run();
        expect(result?.chat.scriptstate).toEqual({ $before: "1", ...counts, $after: "1" });
    });
});

describe("which triggers run", () => {
    it("runs the triggers named by the manual name, every Lua trigger with that name as its mode, and skips legacy conditional ones", async () => {
        const h = harness({
            triggers: [
                trig([say("char", "named")]),
                trig([say("char", "other")], { comment: "other" }),
                trig([say("char", "conditional")], { conditions: [{ type: "var" }] as never }),
                lua("code"),
                lua("module code", { comment: "mod" }),
            ],
            moduleTriggers: [trig([say("char", "from module")], { lowLevelAccess: false })],
        });
        const result = await h.run();
        // A module trigger of that name runs too, after the character's.
        expect(texts(result?.chat).slice(2)).toEqual(["char:named", "char:from module"]);
        expect(h.luaRuns.map((run) => [run.code, run.mode, run.lowLevelAccess])).toEqual([
            ["code", "go", true],
            ["module code", "go", true],
        ]);
    });

    it("without a manual name runs the triggers of the mode, Lua with that mode, and a module trigger with its module's access", async () => {
        const h = harness({
            triggers: [trig([say("char", "manual")]), trig([say("char", "start")], { type: "start" }), lua("code")],
            moduleTriggers: [lua("module", { lowLevelAccess: false })],
        });
        const result = await h.run("start", { manualName: undefined });
        expect(texts(result?.chat).slice(2)).toEqual(["char:start"]);
        expect(h.luaRuns.map((run) => [run.mode, run.lowLevelAccess])).toEqual([
            ["start", true],
            ["start", false],
        ]);
    });

    it('gives Lua the mode "manual" when a manual run names nothing, and the empty name as it is', async () => {
        const h = harness({ triggers: [lua("code")] });
        await h.run("manual", { manualName: undefined });
        await h.run("manual", { manualName: "" });
        expect(h.luaRuns.map((run) => run.mode)).toEqual(["manual", ""]);
    });

    it("returns null when the character and its modules have no trigger", async () => {
        const h = harness({ triggers: [] });
        expect(await h.run()).toBeNull();
        expect(h.effects.count).toBe(0);
    });
});

describe("allowlists and bare returns", () => {
    it("skips what the display and request allowlists exclude and keeps the client's lists", async () => {
        expect(displayAllowList).toContain("v2SetDisplayState");
        expect(displayAllowList).not.toContain("v2RunTrigger");
        expect(requestAllowList).toContain("v2GetRequestStateLength");
        expect(requestAllowList).not.toContain("v2Command");
        const h = harness({
            triggers: [
                trig(
                    [
                        setVar("x", "=", "1"),
                        say("char", "no"),
                        ef("v2Command", v("/echo no")),
                        ef("v2RunTrigger", { target: "go" }),
                    ],
                    {
                        type: "display",
                    },
                ),
            ],
        });
        const result = await h.run("display", { displayMode: true });
        expect(texts(result?.chat)).toHaveLength(2);
        expect(h.commands).toEqual([]);
        expect(result?.tempVars).toEqual({ x: "1" });
    });

    it.each([
        ["v2ShowAlert in a display-mode run", trig([ef("v2ShowAlert", v("x"))]), "manual", { displayMode: true }],
        [
            "v2GetAlertInput in a display-mode run",
            trig([out("v2GetAlertInput", "o", { display: "q", displayType: "value" })]),
            "manual",
            { displayMode: true },
        ],
        [
            "v2GetAlertSelect in a display-mode run",
            trig([out("v2GetAlertSelect", "o", { display: "q", displayType: "value", ...v("a|b") })]),
            "manual",
            { displayMode: true },
        ],
        ["v2GetDisplayState outside display mode", trig([out("v2GetDisplayState", "o")]), "manual", {}],
        [
            "v2SetRequestState outside display mode",
            trig([ef("v2SetRequestState", { index: "0", indexType: "value", ...v("x") })]),
            "manual",
            {},
        ],
        ["a bracketed v2MakeArrayVar name", trig([ef("v2MakeArrayVar", { var: "[x]" })]), "manual", {}],
        ["a braced v2MakeDictVar name", trig([ef("v2MakeDictVar", { var: "{x}" })]), "manual", {}],
        ["a braced v2ClearDict name", trig([ef("v2ClearDict", { var: "{x}" })]), "manual", {}],
    ] as [string, triggerscript, TriggerMode, Partial<TriggerArg>][])(
        "returns no result (undefined) for %s, as the client's bare return",
        async (_name, trigger, mode, arg) => {
            // (A display run's allowlist would filter the UI effects before their guard; a manual
            // run with `displayMode` reaches it.)
            const h = harness({ triggers: [trigger] });
            expect(await h.run(mode, arg)).toBeUndefined();
            expect(h.notices).toEqual([]);
            expect(h.questions).toEqual([]);
        },
    );

    it("skips v2ImgGen, v2RunLLM, v2CheckSimilarity, and v2SendAIprompt without lowLevelAccess", async () => {
        const h = harness({
            triggers: [
                trig([
                    out("v2ImgGen", "i", { ...v("p"), negValue: "", negValueType: "value" }),
                    out("v2RunLLM", "l", { ...v("prompt"), model: "model" }),
                    out("v2CheckSimilarity", "s", { source: "a", sourceType: "value", ...v("b") }),
                    ef("v2SendAIprompt"),
                ]),
            ],
            char: { lowLevelAccess: false },
        });
        const result = await h.run();
        expect(result?.chat.scriptstate).toEqual({});
        expect(result?.sendAIprompt).toBe(false);
        expect(h.images).toEqual([]);
        expect(h.requests).toEqual([]);
    });
});

describe("triggerlua", () => {
    it("runs Lua on the working copy with the trigger's access, takes the copy back, propagates stopSending, and reads a Lua character patch natively", async () => {
        const h = harness({
            triggers: [
                trig([
                    ef("triggerlua", { code: "the code" }),
                    out("v2GetCharacterDesc", "d"),
                    say("char", "after lua"),
                ]),
            ],
            char: { lowLevelAccess: false },
        });
        h.state.lua = async (_code, working) => {
            // What the bindings do in working mode: edit the copy's messages, delegate the variables,
            // and notify the setters' patches to the running triggers.
            working.chat.message.push({ role: "char", data: `lua ${working.getVar("dv")}` });
            working.setVar("lv", "1");
            h.luaPatched({ desc: "lua desc" });
            return { stopSending: true };
        };
        const result = await h.run();
        expect(h.luaRuns.map((run) => [run.code, run.mode, run.lowLevelAccess])).toEqual([["the code", "go", false]]);
        expect(texts(result?.chat)).toEqual(["char:greeting", "user:hi there", "char:lua 7", "char:after lua"]);
        expect(result?.chat.scriptstate).toEqual({ $lv: "1", $d: "lua desc" });
        expect(result?.stopSending).toBe(true);
        // The listener is gone with the run.
        expect(h.listeners.size).toBe(0);
    });

    it("lets a Lua failure (a load error, a spent budget) end the run", async () => {
        const h = harness({ triggers: [trig([ef("triggerlua", { code: "x" }), say("char", "never")])] });
        h.state.lua = async () => {
            throw new Error("Lua: boom");
        };
        await expect(h.run()).rejects.toThrow("Lua: boom");
    });
});

describe("recursion and the effect limit", () => {
    it.each(["", undefined, "  "])(
        "skips a blank Run Trigger target %j and keeps the exact name of the next call",
        async (target) => {
            const h = harness({
                triggers: [
                    trig([
                        setVar("visits", "+=", "1"),
                        ef("v2RunTrigger", { target }),
                        ef("v2RunTrigger", { target: " Child " }),
                    ]),
                    trig([setVar("reset", "=", "yes")], { comment: "Reset" }),
                    trig([setVar("child", "=", "yes")], { comment: " Child ", type: "input" }),
                    lua("code"),
                ],
                char: { lowLevelAccess: false },
                moduleTriggers: [trig([setVar("module", "=", "yes")], { comment: "Other" })],
            });
            const result = await h.run("manual", { recursiveCount: 9 });
            expect(result?.chat.scriptstate).toEqual({ $visits: "1", $child: "yes" });
            expect(h.luaRuns.map((run) => run.mode)).toEqual([" Child ", "go"]);
        },
    );

    it("v2RunTrigger nests a manual run sharing the chat, the prompts, stop, display data, and the temporary variables, ten levels deep without lowLevelAccess", async () => {
        const h = harness({
            triggers: [
                trig([
                    setVar("depth", "+=", "1"),
                    say("char", "d{{getvar::depth}}"),
                    ef("v2RunTrigger", { target: "go" }),
                ]),
            ],
            char: { lowLevelAccess: false },
        });
        const result = await h.run();
        // The first run plus ten nested runs (recursiveCount 0..9 pass the guard).
        expect(result?.chat.scriptstate).toEqual({ $depth: "11" });
        expect(texts(result?.chat)).toHaveLength(13);
        expect(h.effects.count).toBe(33);
    });

    it("hands display data and temporary variables through a nested run (recorded: the client loses them)", async () => {
        const h = harness({
            triggers: [
                trig([ef("v2RunTrigger", { target: "inner" }), out("v2GetDisplayState", "seen")], { type: "display" }),
                trig([setVar("t", "=", "temp"), ef("v2SetDisplayState", v("set by inner"))], {
                    comment: "inner",
                    type: "display",
                }),
            ],
        });
        // The allowlists exclude v2RunTrigger from display runs; a manual run with displayMode is
        // the nested shape the port supports.
        const result = await h.run("manual", { manualName: "go", displayMode: true, displayData: "before" });
        expect(result?.displayData).toBe("set by inner");
        expect(result?.tempVars).toEqual({ t: "temp", seen: "set by inner" });
        expect(h.metaWrites).toEqual([]);
        expect(h.varWrites).toEqual([]);
    });

    it.each([false, true])(
        "limits calls to ten levels and restores depth for siblings (lowLevelAccess %s)",
        async (lowLevelAccess) => {
            const h = harness({
                char: { lowLevelAccess },
                triggers: [
                    trig([ef("v2RunTrigger", { target: "child" }), ef("v2RunTrigger", { target: "sibling" })]),
                    trig([ef("v2RunTrigger", { target: "too deep" }), say("char", "child")], { comment: "child" }),
                    trig([say("char", "skipped")], { comment: "too deep" }),
                    trig([say("char", "sibling")], { comment: "sibling" }),
                ],
            });
            const result = await h.run("manual", { recursiveCount: 9 });
            expect(texts(result?.chat).slice(2)).toEqual(["char:child", "char:sibling"]);
        },
    );

    it.each(["v2RunTrigger", "v2Command"])("charges a nested %s call to the same job effect limit", async (kind) => {
        const call = kind === "v2Command" ? ef(kind, v("/trigger child")) : ef(kind, { target: "child" });
        const h = harness({ triggers: [trig([call]), trig([say("char", "over budget")], { comment: "child" })] });
        h.host.runCommand = createCommandExecutor({
            services: h.services,
            ctx: h.ctx,
            character: () => h.stored,
            historyMessages: (chat) => chat.message,
            runManualTrigger: async (name, parentDepth) => {
                await h.runtime.runTrigger(h.stored, "manual", {
                    chat: structuredClone(h.live),
                    manualName: name,
                    recursiveCount: parentDepth + 1,
                });
            },
        }).processMultiCommand;
        h.effects.count = MAX_TRIGGER_EFFECTS - 1;
        await expect(h.run()).rejects.toThrow(`more than ${MAX_TRIGGER_EFFECTS} trigger effects`);
        expect(h.effects.count).toBe(MAX_TRIGGER_EFFECTS + 1);
    });

    it("ends an endless loop with the limit", async () => {
        const h = harness({
            triggers: [trig([ef("v2Loop"), setVar("n", "+=", "1", 1), ef("v2EndIndent", { endOfLoop: true }, 1)])],
        });
        await expect(h.run()).rejects.toThrow(/more than/);
    });

    it.each([
        ["character", 'trigger "child" of character "C"'],
        ["module", 'trigger "child" of module "Rules"'],
    ])("names the trigger and the %s it belongs to at the limit", async (source, named) => {
        const child = trig([setVar("n", "+=", "1"), setVar("n", "+=", "1")], { comment: "child" });
        const h = harness({
            triggers: [trig([ef("v2RunTrigger", { target: "child" })]), ...(source === "character" ? [child] : [])],
            moduleTriggers: source === "module" ? [{ ...child, moduleName: "Rules" }] : [],
        });
        h.effects.count = MAX_TRIGGER_EFFECTS - 2;
        await expect(h.run()).rejects.toThrow(`more than ${MAX_TRIGGER_EFFECTS} trigger effects in one job (${named})`);
    });
});

describe("the fences", () => {
    it("after an abort during the first final token count, starts no other count and rejects", async () => {
        const h = harness({
            triggers: [
                trig([
                    ef("v2SystemPrompt", { location: "start", ...v("one") }),
                    ef("v2SystemPrompt", { location: "historyend", ...v("two") }),
                ]),
            ],
        });
        h.state.tokens = async () => {
            h.controller.abort(new Error("stop"));
            return 1;
        };
        await expect(h.run()).rejects.toBeInstanceOf(LuaJobFatalError);
        expect(h.trace.filter((entry) => entry.startsWith("tokens:"))).toEqual(["tokens:one\n\n"]);
    });

    it("after an abort while a question waits, sets no variable, sends no notice, and writes nothing more", async () => {
        const h = harness({
            triggers: [
                trig([
                    out("v2GetAlertInput", "a", { display: "q", displayType: "value" }),
                    setVar("x", "=", "1"),
                    ef("v2ShowAlert", v("late")),
                ]),
            ],
        });
        h.answers.push(async () => {
            h.controller.abort(new Error("stop"));
            return "late answer";
        });
        await expect(h.run()).rejects.toBeInstanceOf(LuaJobFatalError);
        expect(h.metaWrites).toEqual([]);
        expect(h.varWrites).toEqual([]);
        expect(h.notices).toEqual([]);
    });

    it("never turns an abort or a fatal failure during a regex into the site's fallback value", async () => {
        const abortedRegex = harness({
            triggers: [
                trig([
                    out("v2RegexTest", "o", {
                        ...v("x"),
                        regex: "x",
                        regexType: "value",
                        flags: "",
                        flagsType: "value",
                    }),
                ]),
            ],
        });
        abortedRegex.ctx.regex = async () => {
            abortedRegex.controller.abort(new Error("stop"));
            return { value: true };
        };
        await expect(abortedRegex.run()).rejects.toBeInstanceOf(LuaJobFatalError);
        expect(abortedRegex.metaWrites).toEqual([]);

        const fatalReplace = harness({
            triggers: [
                trig([
                    out("v2ReplaceString", "o", {
                        source: "s",
                        sourceType: "value",
                        regex: "s",
                        regexType: "value",
                        result: "$0",
                        resultType: "value",
                        replacement: "r",
                        replacementType: "value",
                        flags: "",
                        flagsType: "value",
                    }),
                ]),
            ],
        });
        fatalReplace.ctx.regex = async () => {
            throw fatalReplace.services.latch(new LuaJobFatalError("owner lost"));
        };
        await expect(fatalReplace.run()).rejects.toThrow("owner lost");
        expect(fatalReplace.metaWrites).toEqual([]);
    });

    it("checks the abort before every effect: an aborted run with a pending effect writes nothing more", async () => {
        const h = harness({ triggers: [trig([setVar("x", "=", "1"), setVar("y", "=", "2")])] });
        const originalSet = h.services.setChatVar;
        h.services.setChatVar = (key, value, ctx) => {
            const changed = originalSet(key, value, ctx);
            h.controller.abort(new Error("stop after the first write"));
            return changed;
        };
        await expect(h.run()).rejects.toBeInstanceOf(LuaJobFatalError);
        expect(h.varWrites).toEqual([["x", "1"]]);
    });
});

describe("the run's character copy", () => {
    it("returns null without copying the character or observing patches when neither character nor modules have triggers", async () => {
        const h = harness({ triggers: [], moduleTriggers: [] });
        const clone = vi.spyOn(globalThis, "structuredClone");
        const observe = vi.spyOn(h.host, "observeCharacterPatches");

        const result = await h.runtime.runTrigger(h.stored, "display", {
            chat: h.live,
            displayMode: true,
            displayData: "hello",
        });

        expect(result).toBeNull();
        expect(clone).not.toHaveBeenCalled();
        expect(observe).not.toHaveBeenCalled();
    });

    it("keeps display text unchanged and returns a detached message list when no effect can run", async () => {
        const h = harness({
            triggers: [lua("code"), trig([setVar("x", "=", "1")], { type: "start" })],
            moduleTriggers: [
                trig([], { type: "display" }),
                trig([say("char", "blocked")], { type: "display" }),
                trig([ef("v2SetDisplayState", v("legacy"))], {
                    type: "display",
                    conditions: [{ type: "var", var: "x" }] as never,
                }),
            ],
        });
        const render = (displayData: string) =>
            h.runtime.runTrigger(h.stored, "display", { chat: h.live, displayMode: true, displayData });

        for (const text of ["first", "second", "third"]) expect((await render(text))?.displayData).toBe(text);
        expect(h.effects.count).toBe(0);

        // A caller reading the result's chat still gets its own list.
        const result = await render("fourth");
        expect(result?.chat.message).not.toBe(h.live.message);
        expect(result?.chat.message[0]).toBe(h.live.message[0]);
    });

    it("copies the character and observes patches with a runnable character or module trigger", async () => {
        const clone = vi.spyOn(globalThis, "structuredClone");
        for (const source of ["character", "module"] as const) {
            // A Lua-first trigger is selected in every mode, even though its Lua effect is excluded.
            const trigger = trig([ef("triggerlua", { code: "no" }), ef("v2SetDisplayState", v("changed"))]);
            const h = harness({
                triggers: source === "character" ? [trigger] : [],
                moduleTriggers: source === "module" ? [trigger] : [],
            });
            const observe = vi.spyOn(h.host, "observeCharacterPatches");
            clone.mockClear();

            const result = await h.runtime.runTrigger(h.stored, "display", {
                chat: h.live,
                displayMode: true,
                displayData: "hello",
            });

            expect(result?.displayData, source).toBe("changed");
            expect(h.luaRuns, source).toHaveLength(0);
            expect(clone, source).toHaveBeenCalledWith(expect.objectContaining({ chaId: "c", desc: "d0" }));
            expect(observe, source).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
        }
    });

    it("shares the asset lists with the source and copies every other field, so the run's edits leave the source alone", async () => {
        const additionalAssets: [string, string, string][] = [["a", "assets/a.png", "png"]];
        const emotionImages: [string, string][] = [["happy", "assets/happy.png"]];
        const ccAssets = [{ type: "x-risu-asset", uri: "assets/b.png", name: "b", ext: "png" }];
        const h = harness({
            triggers: [
                trig([
                    ef("v2SetCharacterDesc", v("desc1")),
                    ef("v2CreateLorebook", {
                        name: "L1",
                        nameType: "value",
                        key: "k",
                        keyType: "value",
                        content: "c",
                        contentType: "value",
                        insertOrder: "5",
                        insertOrderType: "value",
                    }),
                    out("v2GetLorebookCountNew", "n"),
                ]),
            ],
            char: { additionalAssets, emotionImages, ccAssets } as Partial<character>,
        });
        const source = structuredClone(h.stored);
        source.additionalAssets = additionalAssets;
        source.emotionImages = emotionImages;
        source.ccAssets = ccAssets;
        const keys = Object.keys(source);
        let seen: character | undefined;
        const parse = h.services.parse;
        h.services.parse = (text, chara) => {
            seen = chara as character;
            return parse(text, chara);
        };
        const result = await h.runtime.runTrigger(source, "manual", {
            chat: structuredClone(h.live),
            manualName: "go",
        });
        expect(result?.chat.scriptstate).toMatchObject({ $n: "1" });
        expect(seen).toBeDefined();
        expect(seen).not.toBe(source);
        expect(Object.keys(seen!)).toEqual(keys);
        // The asset lists are the source's own arrays (no effect writes them).
        expect(seen!.additionalAssets).toBe(additionalAssets);
        expect(seen!.emotionImages).toBe(emotionImages);
        expect(seen!.ccAssets).toBe(ccAssets);
        // Every other field is the run's: its lore, description, and trigger flags never reach the source.
        expect(seen!.globalLore).toHaveLength(1);
        expect(source.globalLore).toEqual([]);
        expect(seen!.desc).toBe("desc1");
        expect(source.desc).toBe("d0");
        expect(seen!.triggerscript).not.toBe(source.triggerscript);
        expect(source.triggerscript[0].lowLevelAccess).toBeUndefined();
    });

    it("keeps a stored own `__proto__` field as an own field of the copy", async () => {
        const h = harness({ triggers: [trig([setVar("x", "=", "1")])] });
        const source = Object.assign(JSON.parse('{"__proto__":{"x":1}}'), structuredClone(h.stored)) as character;
        let seen: character | undefined;
        const parse = h.services.parse;
        h.services.parse = (text, chara) => {
            seen = chara as character;
            return parse(text, chara);
        };
        await h.runtime.runTrigger(source, "manual", { chat: structuredClone(h.live), manualName: "go" });
        expect(seen).toBeDefined();
        expect(Object.hasOwn(seen!, "__proto__")).toBe(true);
        expect((seen as unknown as Record<string, unknown>)["__proto__"]).toEqual({ x: 1 });
        expect(Object.getPrototypeOf(seen)).toBe(Object.prototype);
    });
});

describe("the request-trigger predicate", () => {
    const requestTrig = (effect: triggerEffect[], extra: Partial<triggerscript> = {}) =>
        trig(effect, { type: "request", ...extra });

    it("removes the character patch listener after each out-of-range request edit", async () => {
        const h = harness({
            triggers: [requestTrig([ef("v2SetRequestState", { index: "1", indexType: "value", ...v("edited") })])],
        });
        const displayData = JSON.stringify([{ role: "user", content: "original" }]);
        for (let attempt = 0; attempt < 2; attempt++) {
            await expect(h.run("request", { displayMode: true, displayData })).rejects.toThrow(TypeError);
            expect(h.listeners.size).toBe(0);
        }
    });

    it.each([
        [
            "a character's request trigger with a request effect",
            { triggers: [requestTrig([setVar("x", "=", "1")])] },
            true,
        ],
        ["a module's request trigger", { triggers: [], moduleTriggers: [requestTrig([setVar("x", "=", "1")])] }, true],
        [
            "a request trigger with legacy conditions (never run)",
            { triggers: [requestTrig([setVar("x", "=", "1")], { conditions: [{ type: "var", var: "x" }] as never })] },
            false,
        ],
        [
            "a request trigger whose every effect the request allowlist excludes",
            {
                triggers: [
                    requestTrig([
                        say("char", "no"),
                        ef("v2Command", v("/echo no")),
                        ef("v2RunTrigger", { target: "go" }),
                    ]),
                ],
            },
            false,
        ],
        [
            "a request trigger with one request effect among excluded ones",
            { triggers: [requestTrig([say("char", "no"), ef("v2Comment", { text: "note" })])] },
            true,
        ],
        ["a trigger of another type", { triggers: [trig([setVar("x", "=", "1")], { type: "output" })] }, false],
        [
            "a Lua trigger of another type (selected in every mode, but Lua is not a request effect)",
            { triggers: [lua("code", { type: "output" })] },
            false,
        ],
        ["a character with no trigger", { triggers: [] }, false],
        ["an empty request trigger", { triggers: [requestTrig([])] }, false],
    ] as [string, { triggers: triggerscript[]; moduleTriggers?: triggerscript[] }, boolean][])(
        "agrees with a request run on whether any effect runs: %s",
        async (_case, options, fires) => {
            const h = harness(options);
            await h.run("request", { displayMode: true, displayData: "[]" });
            // Every effect a run reaches counts against the job's limit: the run's own word on it.
            expect(h.effects.count > 0).toBe(fires);
            expect(hasRequestTriggers(h.stored, options.moduleTriggers ?? [])).toBe(fires);
        },
    );

    it("is false for a group and for no owner, whose request trigger the job never runs, whatever their triggers", () => {
        const triggers = [requestTrig([setVar("x", "=", "1")])];
        const group = { chaId: "g", type: "group", triggerscript: triggers } as unknown as groupChat;
        expect(hasRequestTriggers(group, triggers)).toBe(false);
        expect(hasRequestTriggers(undefined, triggers)).toBe(false);
    });
});
