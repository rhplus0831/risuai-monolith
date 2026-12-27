// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createCbsEvaluator } from "../../../shared/cbs/evaluator.ts";
import type { CbsParseArg } from "../../../shared/cbs/evaluator.ts";
import { defaultCBSRegisterArg, registerCBS } from "../../../shared/cbs/registry.ts";
import type { Chat, Database, character, groupChat, loreBook } from "../../../shared/database.ts";
import { runRegexScripts } from "../../../shared/scripts/regex.ts";
import { createNodeCbsEvaluator, createNodeCbsHost } from "./cbsHost.ts";

/**
 * The shared CBS evaluator under plain Node: the browser-path baseline
 * (`fixtures/baseline/markdown.json`, captured from the client before the extraction) and the
 * host-parity cases (`fixtures/cbs-parity.json`, which the client wrapper also answers in
 * `src/ts/parser/tests/cbs/hostParity.test.ts`) must come out the same from a Node host.
 */
const FIXTURES = path.join(import.meta.dirname, "fixtures");
const readJson = (file: string) => JSON.parse(readFileSync(path.join(FIXTURES, file), "utf8"));
const scenario = readJson("baseline/scenario.json");
const markdown = readJson("baseline/markdown.json");
const parity = readJson("cbs-parity.json");

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const previousTz = process.env.TZ;

beforeAll(() => {
    // The baseline was captured with `timezoneId: "UTC"`; the date functions use the runtime's zone.
    process.env.TZ = "UTC";
    expect(new Date(scenario.environment.fixedTime).getHours()).toBe(12);
});

afterAll(() => {
    if (previousTz === undefined) {
        delete process.env.TZ;
    } else {
        process.env.TZ = previousTz;
    }
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("the browser-path baseline (markdown.json) from a Node host", () => {
    const md = scenario.markdown as { chaId: string; chatId: string };
    let db: Database;
    let mark: character;
    let parse: (text: string, arg?: CbsParseArg) => string;
    const chatRef = { chaId: md.chaId, chatId: md.chatId };

    beforeEach(() => {
        vi.useFakeTimers({ now: new Date(scenario.environment.fixedTime), toFake: ["Date"] });
        vi.spyOn(console, "log").mockImplementation(() => {});
        db = {
            ...clone(scenario.baseSettings),
            personas: clone(scenario.personas),
            characters: clone(scenario.characters),
            globalChatVariables: {},
            templateDefaultVariables: "",
            enabledModules: [],
            modules: [],
        } as unknown as Database;
        const selectedCharID = db.characters.findIndex((entry) => entry.chaId === md.chaId);
        mark = db.characters[selectedCharID] as character;
        parse = createNodeCbsEvaluator(db, {
            selectedCharID,
            viewport: scenario.environment.viewport,
            browserLanguage: scenario.environment.locale,
        }).risuChatParser;
    });

    /** `processScript(char, data, "editprocess", cbsConditions, ref)` without its Lua and plugin hooks. */
    const editprocess = (data: string, cbsConditions: { firstmsg: boolean; chatRole: string }) => {
        const run = (text: string) => parse(text, { chatID: -1, cbsConditions, chatRef });
        const scripts = (db.presetRegex ?? []).concat(mark.customscript);
        return runRegexScripts(run(data), scripts, {
            mode: "editprocess",
            chatID: -1,
            parse: run,
            repeatBackSource: () => "",
            applyEffect() {},
        });
    };

    /** The `Chat.svelte` pre-pass parse the capture recorded as `prePass.text`. */
    const prePass = (data: string, chatID: number, cbsConditions: { firstmsg: boolean; chatRole: string }) =>
        parse(data, { chara: mark.name, chatID, rmVar: true, visualize: true, cbsConditions });

    const fixture = markdown.withoutHooks as {
        greeting: { prePass: { text: string }; editprocess: string };
        messages: Record<string, { prePass: { text: string }; editprocess: string }>;
    };
    const chat = () => mark.chats[0];
    /** `m-m3` is `{{random}}`/`{{dice}}`/`{{randint}}` under the capture's seeded PRNG: its shape only. */
    const RANDOM_MESSAGE = "m-m3";

    it("answers the greeting as the client did", () => {
        const conditions = { firstmsg: true, chatRole: "char" };
        expect(editprocess(mark.firstMessage, conditions)).toBe(fixture.greeting.editprocess);
        expect(prePass(mark.firstMessage, -1, conditions)).toBe(fixture.greeting.prePass.text);
    });

    it("answers every deterministic message of the Mark chat as the client did", () => {
        const messages = chat().message;
        expect(messages.map((message) => message.chatId)).toEqual(Object.keys(fixture.messages));
        for (const [index, message] of messages.entries()) {
            if (message.chatId === RANDOM_MESSAGE) {
                continue;
            }
            const conditions = { firstmsg: false, chatRole: message.role };
            const expected = fixture.messages[message.chatId!];
            expect(editprocess(message.data, conditions), `${message.chatId} editprocess`).toBe(expected.editprocess);
            expect(prePass(message.data, index, conditions), `${message.chatId} prePass`).toBe(expected.prePass.text);
        }
    });

    it("answers the random message with the client's shape", () => {
        const index = chat().message.findIndex((message) => message.chatId === RANDOM_MESSAGE);
        const message = chat().message[index];
        const shape = /^Random 0\.\d+ pick (alpha|beta|gamma) dice \d+ int \d+\.$/;
        expect(fixture.messages[RANDOM_MESSAGE].editprocess).toMatch(shape);
        expect(editprocess(message.data, { firstmsg: false, chatRole: message.role })).toMatch(shape);
        expect(prePass(message.data, index, { firstmsg: false, chatRole: message.role })).toMatch(shape);
    });

    it("reads the viewport, the browser language, and the fixed clock through the host", () => {
        // The one message that depends on every new host callback and on the clock.
        const message = chat().message.find((entry) => entry.chatId === "m-m4")!;
        expect(editprocess(message.data, { firstmsg: false, chatRole: "char" })).toBe(
            "Date 2026-10-1 time 12:0:0 unix 1790856000 screen 1280x720 lang en-US ui en.",
        );
    });
});

describe("host parity (cbs-parity.json) from a Node host", () => {
    type ParityCase = {
        name: string;
        input: string;
        expected: string;
        triggerId?: string;
        arg?: {
            chatID?: number;
            chatRef?: { chaId: string; chatId: string };
            charaId?: string;
            chara?: string;
            rmVar?: boolean;
            consistantChar?: boolean;
        };
    };
    let db: Database;
    let triggerId: string | null = null;
    let parse: (text: string, arg?: CbsParseArg) => string;

    beforeEach(() => {
        vi.useFakeTimers({ now: new Date(parity.fixedTime), toFake: ["Date"] });
        vi.spyOn(console, "log").mockImplementation(() => {});
        db = clone(parity.database) as Database;
        triggerId = null;
        parse = createNodeCbsEvaluator(db, {
            selectedCharID: parity.selectedCharID,
            viewport: parity.viewport,
            browserLanguage: parity.browserLanguage,
            triggerId: () => triggerId,
        }).risuChatParser;
    });

    it("formats date, time, month, and weekday names and leaves non-finite offsets literal", () => {
        expect(parse("{{date::YYYY-MM-DD}} {{time::HH:mm:ss}}")).toBe("2026-10-01 12:00:00");
        expect(parse("{{date::MMMM MMMM ddd ddd}}")).toBe("October October Thu Thu");
        expect(parse("{{date::MMM dddd}}")).toBe("Oct Thursday");
        expect(parse("{{date::YYYY::Infinity}}")).toBe("{{date::YYYY::Infinity}}");
    });

    it("evaluates transcript callbacks and authornote fallback against the chat owner", () => {
        const owner = db.characters[0];
        const chat = owner.chats[0] as Chat;
        chat.note = "Note";
        chat.message[1].data = "Answer";
        const host = createNodeCbsHost(db, { selectedCharID: 0 });
        const source =
            "{{userhistory}}|{{charhistory}}|{{authornote}}|{{firstmsgindex}}|{{messagetime}}|{{messagedate}}|" +
            "{{messageunixtimearray}}|{{messageidleduration}}|{{idleduration}}|{{role}}|{{previouschatlog::0}}";
        const { risuChatParser } = createCbsEvaluator(host);
        const arg = { chatID: 1, chatRef: { chaId: owner.chaId, chatId: chat.id! } };
        const result = risuChatParser(source, arg);
        expect(result).toContain("Answer");
        expect(result).toContain("|Note|-1|");
        expect(result).toContain("|char|first user line");
        chat.note = "";
        db.promptTemplate = [{ type: "authornote", defaultText: "Fallback {{role}}" }];
        expect(risuChatParser("{{authornote}}", arg)).toBe("Fallback char");
    });

    it("prints messages in the history macros without what their discarded replies had cost", () => {
        const owner = db.characters[0];
        const chat = owner.chats[0] as Chat;
        const cost = { totalUsd: 1, inputUsd: 1, cacheReadUsd: 0, outputUsd: 0, pricingSource: "catalog" as const };
        const question = { role: "user" as const, data: "Question", chatId: "q" };
        const answer = { role: "char" as const, data: "Answer", chatId: "a", time: 5 };
        chat.message = [question, answer].map((message) => ({ ...message, discarded: { cost } }));
        const { risuChatParser } = createCbsEvaluator(createNodeCbsHost(db, { selectedCharID: 0 }));
        const printed = (macro: string) =>
            (JSON.parse(risuChatParser(macro, { chatID: 1 })) as string[]).map((entry) => JSON.parse(entry));
        expect(printed("{{userhistory}}")).toEqual([question]);
        expect(printed("{{charhistory}}")).toEqual([answer]);
        expect(printed("{{history}}").slice(1)).toEqual([question, answer]);
    });

    it("keeps underscore-only names literal, including calls with arguments", () => {
        expect(parse("{{__}} / {{__::x}}")).toBe("{{__}} / {{__::x}}");
    });

    const resolveArg = (entry: ParityCase): CbsParseArg => {
        const { charaId, ...rest } = entry.arg ?? {};
        const arg: CbsParseArg = { ...rest };
        if (charaId) {
            arg.chara = db.characters.find((candidate) => candidate.chaId === charaId) as character | groupChat;
        }
        return arg;
    };

    for (const entry of parity.cases as ParityCase[]) {
        it(entry.name, () => {
            triggerId = entry.triggerId ?? null;
            expect(parse(entry.input, resolveArg(entry))).toBe(entry.expected);
        });
    }
});

it("publishes one time entry with a formatting example for the Playground", () => {
    const descriptions: string[] = [];
    const names: string[] = [];
    registerCBS({
        ...defaultCBSRegisterArg,
        registerFunction: ({ name, description }) => {
            names.push(name);
            if (name === "time") descriptions.push(description);
        },
    });
    expect(descriptions).toEqual([expect.stringContaining("{{time::")]);
    expect(names).not.toContain("__");
});

describe("evaluators", () => {
    it("skips variable writes inside a false #if", () => {
        const setChatVar = vi.fn();
        const { risuChatParser } = createCbsEvaluator({
            ...createNodeCbsHost(parity.database, { selectedCharID: 0 }),
            setChatVar,
        });

        expect(risuChatParser("{{#if 0}}{{setvar::v::new}}{{/if}}", { runVar: true })).toBe("");
        expect(setChatVar).not.toHaveBeenCalled();
    });

    it("strips setvar without writing when both rmVar and runVar are enabled", () => {
        const setChatVar = vi.fn();
        const { risuChatParser } = createCbsEvaluator({
            ...createNodeCbsHost(parity.database, { selectedCharID: 0 }),
            setChatVar,
        });

        expect(risuChatParser("{{setvar::v::new}}", { rmVar: true, runVar: true })).toBe("");
        expect(setChatVar).not.toHaveBeenCalled();
    });

    it("lorebook and worldinfo merge the chat's owner overrides before local and module lore", () => {
        const entry = (id: string, content: string): loreBook => ({
            id,
            key: id,
            secondkey: "",
            comment: id,
            content,
            insertorder: 100,
            mode: "normal",
            alwaysActive: false,
            selective: false,
        });
        const original = entry("replaced", "owner content");
        const disabled = entry("disabled", "hidden owner content");
        const untouched = entry("untouched", "unchanged owner content");
        const replacement = { ...original, comment: "chat comment", content: "chat content", key: "chat key" };
        const local = entry("local", "local content");
        const module = entry("module", "module content");
        const db = clone(parity.database) as Database;
        const owner = db.characters[0] as character;
        owner.globalLore = [original, disabled, untouched];
        const chat = owner.chats[0] as Chat;
        chat.localLore = [local];
        chat.loreOverrides = [
            { entry: entry("orphan", "orphan content"), off: false },
            { entry: { ...disabled, content: "hidden chat content" }, off: true },
            { entry: replacement, off: false },
        ];
        const { risuChatParser } = createCbsEvaluator({
            ...createNodeCbsHost(db, { selectedCharID: 0 }),
            getModuleLorebooks: () => [module],
        });
        const chatRef = { chaId: owner.chaId, chatId: chat.id! };

        for (const name of ["lorebook", "worldinfo"]) {
            expect(JSON.parse(risuChatParser(`{{${name}}}`, { chara: owner, chatRef }))).toEqual(
                [replacement, untouched, local, module].map((book) => JSON.stringify(book)),
            );
        }
    });

    it("lorebook leaves out an off folder and every entry inside it for a single character", () => {
        const entry = (id: string, extra: Partial<loreBook> = {}): loreBook => ({
            id,
            key: id,
            secondkey: "",
            comment: id,
            content: `${id} content`,
            insertorder: 100,
            mode: "normal",
            alwaysActive: false,
            selective: false,
            ...extra,
        });
        const folder = entry("folder", { key: "folder:f", mode: "folder" });
        const member = entry("member", { folder: "folder:f" });
        const outside = entry("outside");
        const db = clone(parity.database) as Database;
        const owner = db.characters[0] as character;
        owner.globalLore = [folder, member, outside];
        const chat = owner.chats[0] as Chat;
        chat.localLore = [];
        chat.loreOverrides = [{ entry: folder, off: true }];
        const { risuChatParser } = createCbsEvaluator({
            ...createNodeCbsHost(db, { selectedCharID: 0 }),
            getModuleLorebooks: () => [],
        });
        const chatRef = { chaId: owner.chaId, chatId: chat.id! };
        expect(JSON.parse(risuChatParser("{{lorebook}}", { chara: owner, chatRef }))).toEqual([
            JSON.stringify(outside),
        ]);
    });

    it("lorebook tells the parse that it was read, from a text the parse evaluates too", () => {
        const db = clone(parity.database) as Database;
        const owner = db.characters[0] as character;
        owner.personality = "{{world_info}}";
        const { risuChatParser } = createNodeCbsEvaluator(db, { selectedCharID: 0 });
        const reads = (text: string) => {
            const noteLorebook = vi.fn();
            risuChatParser(text, { chara: owner, noteLorebook });
            return noteLorebook.mock.calls.length;
        };
        expect(reads("{{lorebook}}")).toBe(1);
        expect(reads("{{personality}}")).toBe(1);
        expect(reads("{{#func book}}{{lorebook}}{{/func}}{{call::book}}")).toBe(1);
        expect(reads("lorebook {{char}}")).toBe(0);
    });

    it("are independent: each evaluator answers its own host", () => {
        const db = clone(parity.database) as Database;
        const wide = createCbsEvaluator(
            createNodeCbsHost(db, { selectedCharID: 0, viewport: { width: 1920, height: 1080 } }),
        );
        const narrow = createCbsEvaluator(
            createNodeCbsHost(db, { selectedCharID: 1, viewport: { width: 390, height: 844 }, triggerId: () => "t" }),
        );
        expect(narrow.risuChatParser("{{screenwidth}} {{char}} {{trigger_id}}")).toBe("390 Other t");
        expect(wide.risuChatParser("{{screenwidth}} {{char}} {{trigger_id}}")).toBe("1920 Sel null");
        expect(narrow.risuChatParser("{{screenheight}}")).toBe("844");
    });

    it("turn a throwing host callback into the literal text", () => {
        const db = clone(parity.database) as Database;
        const evaluator = createCbsEvaluator({
            ...createNodeCbsHost(db, { selectedCharID: 0 }),
            getViewport: () => {
                throw new Error("no viewport here");
            },
        });
        expect(evaluator.risuChatParser("a {{screenwidth}} b {{char}}")).toBe("a {{screenwidth}} b Sel");
    });
});

describe("comments and hidden keys", () => {
    const parse = (text: string, arg?: CbsParseArg, db: Database = parity.database) =>
        createNodeCbsEvaluator(db, { selectedCharID: 0 }).risuChatParser(text, arg);
    const twoLines = "{{comment::x\ny}}{{hidden_key::k\nl}}";

    it.each([
        ["a note with colons", "Hi {{comment::see {{user}}::now}}!", "Hi {{comment::see User::now}}!"],
        ["other spellings", "{{ Comment :x}}{{hidden-key::{{user}}}}", "{{ Comment :x}}{{hidden-key::User}}"],
        ["one in a block", "{{#when::1}}{{comment::x}}{{/when}}", "{{comment::x}}"],
        ["two-line ones in a one-line block", `{{#when::1}}a${twoLines}{{:else}}b{{/when}}`, `a${twoLines}`],
        [
            "two-line ones in the Else of a one-line block",
            `{{#when::0}}a{{:else}}b${twoLines}{{/when}}`,
            `b${twoLines}`,
        ],
        ["none of the branch that does not apply", `{{#when::0}}a${twoLines}{{:else}}b{{/when}}`, "b"],
        ["one a function returns", "{{#func f}}a{{comment::b::c}}{{/func}}{{call::f}}", "a{{comment::b::c}}"],
        ["none without a text", "{{comment}}{{hidden_key}}.", "."],
        ["none in another call", "{{upper::a{{comment::b::c}}{{hidden_key::d}}e}}", "AE"],
        ["none a function returns there", "{{#func f}}a{{comment::b::c}}{{/func}}{{upper::{{call::f}}e}}", "AE"],
    ])("a text to store keeps %s, and storing it again changes nothing", (_title, text, stored) => {
        expect(parse(text, { forStorage: true })).toBe(stored);
        expect(parse(stored, { forStorage: true })).toBe(stored);
    });

    it("a text to store gets none from the card text it quotes", () => {
        const db = clone(parity.database) as Database;
        (db.characters[0] as character).desc = "Tall{{comment::draft}}{{hidden_key::elf}}.";
        expect(parse("{{description}}", { forStorage: true }, db)).toBe("Tall.");
    });

    it("the macros that quote a message leave both out", () => {
        const db = clone(parity.database) as Database;
        const chat = db.characters[0].chats[0] as Chat;
        const calls = "{{comment::a {{x}} b}}{{hidden_key::k}}";
        chat.message = [
            { role: "user", data: `Ask${calls}.` },
            { role: "char", data: `Answer${calls}.` },
        ];
        const quotes = "{{previouschatlog::0}} {{previouscharchat}} {{lastmessage}} {{previouschatlog::2}}";
        expect(parse(quotes, {}, db)).toBe("Ask. Answer. Answer. Out of range");
        expect(parse("{{previoususerchat}}", { chatID: 1 }, db)).toBe("Ask.");
        expect(JSON.parse(parse("{{history::role}}", {}, db))).toEqual(["user: Ask.", "char: Answer."]);
    });
});

describe("number and code block macros", () => {
    const parse = (text: string) => createNodeCbsEvaluator(parity.database, { selectedCharID: 0 }).risuChatParser(text);

    it.each(["0.0", "-0", "00", ".0", "0e5"])("a calculation reads %s as zero", (zero) => {
        expect(parse(`{{? ${zero}+5}} {{? ${zero}=0}} {{calc::7-${zero}}} {{calc::5*${zero}}}`)).toBe("5 1 7 0");
    });

    it.each([
        ["ordinary code", "js", "js"],
        ["a language with a sign in its name", "c#", "c#"],
        ["an empty language", "", "none"],
        ["a language holding a straight quote", 'j"s', "none"],
        ["a language holding an opening angle bracket", "j<s", "none"],
        ["a language holding a closing angle bracket", "j>s", "none"],
        ["a language holding a curly double quote", "j“s", "none"],
        ["a language holding a curly single quote", "j’s", "none"],
        ["a language holding a dollar sign", "j$s", "none"],
        ["a language holding a line break", "j\ns", "none"],
    ])("codeblock answers readable escaped text for %s", (_title, written, lang) => {
        expect(parse(`{{codeblock::${written}::a < b && "c"}}`)).toBe(
            `<pre-hljs-placeholder lang="${lang}">a &lt; b && &quot;c&quot;</pre-hljs-placeholder>`,
        );
    });

    it.each([
        ["{{codeblock::cpp::std::cout << 1;}}", "std::cout &lt;&lt; 1;"],
        ["{{codeblock::cpp::std::vector<int>::iterator ::i{};}}", "std::vector&lt;int&gt;::iterator ::i{};"],
        ["{{codeblock:cpp:for (auto a : std::list<int>()) b:;}}", "for (auto a : std::list&lt;int&gt;()) b:;"],
    ])("codeblock keeps the colons of the code in %s", (written, code) => {
        expect(parse(written)).toBe(`<pre-hljs-placeholder lang="cpp">${code}</pre-hljs-placeholder>`);
    });
});

describe("optimized runtime edge cases", () => {
    const parse = (text: string, db: Database = parity.database) =>
        createNodeCbsEvaluator(db, { selectedCharID: 0 }).risuChatParser(text);

    it("keeps lone unary and operator tokens in calcString identical to the shunting-yard contract", () => {
        expect(parse("{{? -}} {{? --}} {{? +-}} {{? (-)}} {{? 1-+2}} {{? 1--2}}")).toBe("NaN 0 NaN 0 3 3");
        expect(parse("{{? null==0}} {{? NULL!=1}}")).toBe("1 1");
    });

    it("rejoins #each tails when an emitted boundary can form a CBS delimiter", () => {
        expect(parse('{{#each ["{"] as a}}{{slot::a}}{{/each}}{user}}')).toBe("User");
        expect(parse('{{#each ["x"] as a}}{{#each ["{"] as b}}{{slot::b}}{{/each}}{{/each}}{char}}')).toBe("Sel");
        expect(parse('{{#each ["{"] as a}}{{slot::a}}{{/each}}#if 1}}ok{{/if}}')).toBe("{{if 1}}ok{{/if}}");
        expect(parse('{{#each ["a"] as a}}{{#if 1}}{{slot::a}}{{/if}}{{/each}}{{char}}')).toBe("aSel");
        expect(parse('{{#each ["{"] as a}}{{slot::a}}{{/each}}{{#each [""] as b}}{{slot::b}}{{/each}}{user}}')).toBe(
            '{{{{each [""] as b}}{{slot::b}}{{/each}}{user}}',
        );
    });

    it("keeps filter type distinction, order, and mode behavior", () => {
        const list = '["",0,-0,"0",1,"1",true,false,null,"","a","b","a"]';
        expect(parse(`{{filter::${list}::all}}`)).toBe('[0,"0",1,"1",true,false,null,"a","b"]');
        expect(parse(`{{filter::${list}::unique}}`)).toBe('["",0,"0",1,"1",true,false,null,"a","b"]');
        expect(parse(`{{filter::${list}::nonempty}}`)).toBe('[0,0,"0",1,"1",true,false,null,"a","b","a"]');
    });

    it("keeps tonumber whitespace and surrogate handling and crypt shift wrapping", () => {
        expect(parse("{{tonumber::a1😀.2\uD83D3\uDE00\u00a0\t\n}}")).toBe("1.23\u00a0\t\n");
        expect(parse("{{crypt::ab::65536}}")).toBe("ab");
        expect(parse("{{crypt::ab::-1}}")).toBe("`a");
    });

    it("filters chardisplayasset through the Set path when there are more than eight exclusions", () => {
        const db = clone(parity.database) as Database;
        const sel = db.characters[0] as character;
        sel.prebuiltAssetCommand = true;
        sel.prebuiltAssetExclude = Array.from({ length: 12 }, (_, i) => `ex-${i}`);
        sel.additionalAssets = [
            ["keep-0", "ok-0", "png"],
            ["drop-1", "ex-1", "png"],
            ["drop-11", "ex-11", "png"],
            ["keep-1", "ok-1", "png"],
        ];
        expect(parse("{{chardisplayasset}}", db)).toBe('["keep-0","keep-1"]');
    });
});
