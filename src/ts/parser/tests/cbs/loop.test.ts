import { beforeEach, describe, expect, test, vi } from "vitest";
import { showCbs } from "../../../../../shared/cbs/evaluator.ts";
import { risuChatParser } from "../../parser.svelte";
import { holdMockedChats, resetChatVariables, type MockedCharacter } from "./lib";
import { setChatVar } from "../../chatVar.svelte";
import { selection } from "../../../storage/selection.svelte";

//#region module mocks

vi.mock(import("../../../globalApi.svelte"), async () =>
    (await import("../../../tests/globalApiMock")).createGlobalApiMock({ getFileSrc: () => Promise.resolve("") }),
);

// `stores.svelte` runs module effects over the selection and the chat; nothing under test reads it.
vi.mock(import("../../../stores.svelte"), async () => (await import("src/ts/tests/storesMock")).createStoresMock({}));

//#endregion

// The fixture character in the legacy shape.
const characters: MockedCharacter[] = [
    { chaId: "c", chatPage: 0, chats: [{ id: "k", scriptstate: {} } as any], defaultVariables: "" },
];

// The readers resolve the selected character by `selection.characterId`, over
// the character list (`characterList()`, the records): the fixture's character is the selected one.
selection.characterId = "c";
// The chat module holds the chat: the character in the records, its chat assembled.
holdMockedChats(characters);

const template = (op: string, body: string) => `{{${op}}}${body}{{/}}`;
const quickParse = (...args: Parameters<typeof template>) => risuChatParser(template(...args));

beforeEach(() => {
    vi.resetAllMocks();
    resetChatVariables(characters);
});

describe("#each", () => {
    test("can loop over a simple array literal", () => {
        expect(quickParse("#each [1, 2, 3] as n", "{{slot::n}} ")).toBe("123");
    });

    test('uses the final "as" to bind the loop slot', () => {
        expect(quickParse('#each ["ice as water","steam"] as item', "{{slot::item}}|")).toBe("ice as water|steam|");
    });

    test("can loop over a simple array in a variable", () => {
        setChatVar("arr", JSON.stringify([1, 2, 3]));
        expect(quickParse("#each {{getvar::arr}} as n", "{{slot::n}} ")).toBe("123");
    });

    test("can loop over a 2D array literal", () => {
        expect(
            quickParse("#each::keep [[1, 2], [3, 4]] as x", template("#each::keep {{slot::x}} as y", "{{slot::y}}\n")),
        ).toBe("1\n2\n3\n4\n");
    });

    test("can loop over a 2D array stored in a variable", () => {
        setChatVar(
            "arr",
            JSON.stringify([
                [1, 2],
                [3, 4],
            ]),
        );
        expect(
            quickParse("#each::keep {{getvar::arr}} as x", template("#each::keep {{slot::x}} as y", "{{slot::y}}\n")),
        ).toBe("1\n2\n3\n4\n");
    });

    test("empty array produces no output", () => {
        expect(quickParse("#each [] as n", "{{slot::n}} ")).toBe("");
    });

    test("does nothing when not a JSON array, pass the input as is", () => {
        expect(quickParse("#each a,b,c as n", "{{slot::n}} ")).toBe("a,b,c");
        expect(quickParse("#each {{getvar::aa}} as n", "{{slot::n}} ")).toBe("null");
        expect(quickParse("#each [1][2] as n", "{{slot::n}} ")).toBe("[1][2]");
    });

    test("trims whitespace around the loop body", () => {
        expect(quickParse("#each [1, 2, 3] as n", " \n - {{slot::n}}\n  ")).toBe(`- 1- 2- 3`);
    });

    test("can be nested", () => {
        expect(
            quickParse("#each::keep [1, 2] as x", template("#each::keep [3, 4] as y", "{{slot::x}}{{slot::y}}\n")),
        ).toBe("13\n14\n23\n24\n");
    });

    test("works in #when ... :else", () => {
        /*
    :else is sensitive to line breaks
    {{#when A}}
      {{#each [1, 2, 3] as n}}{{slot::n}}{{/}}
    {{:else}}
      {{#each [3, 2, 1] as n}}{{slot::n}}{{/}}
    {{/}}
    */
        const nestedTemplate = (a: string) =>
            `{{#when ${a}}}\n{{#each [1, 2, 3] as n}}{{slot::n}}{{/}}\n{{:else}}\n{{#each [3, 2, 1] as n}}{{slot::n}}{{/}}\n{{/}}`;

        expect(risuChatParser(nestedTemplate("1"))).toBe("123");
        expect(risuChatParser(nestedTemplate("0"))).toBe("321");
    });

    test('can omit "as"', () => {
        expect(quickParse("#each [1, 2, 3] n", "{{slot::n}} ")).toBe("123");
        expect(quickParse("#each [1, 2, 3] n", "{{slot::n}} ")).toBe("123");
    });

    describe("a text that a loop, a function or a variable puts into the template", () => {
        const texts = ["{{? 1 + 1}}", "$&", "$$", "a$'b", "{{#if 0}}x{{/if}}y", '{"a":{"b":"c"}}'];
        const loop = "{{#each {{getvar::texts}} as n}}[{{slot::n}}]{{/each}}";
        const call = "{{#func f}}[{{arg::1}}]{{/func}}{{call::f::{{getvar::text}}}}";
        const choice = (macro = "{{getvar::text}}") => `{{#when::1}}a${macro}b{{:else}}c{{/when}}`;
        const decoded = choice("{{#code}}{{getvar::text}}{{/code}}");
        const returned = "{{#func f}}{{return::{{getvar::text}}}}{{/func}}{{#each [1] as n}}{{call::f}}{{/each}}";
        const elseTag = "\\u007b\\u007b:else\\u007d\\u007d";

        const plain = (template: string) => showCbs(risuChatParser(template, { plainValues: true }));
        const draw = (template: string, text: string, read: (template: string) => string = plain) => {
            setChatVar("text", text);
            return read(template);
        };
        beforeEach(() => setChatVar("texts", JSON.stringify(texts)));

        test("is read as a part of it, as in RisuAI", () => {
            expect(risuChatParser(loop)).toBe(`[2][{{slot::n}}][$][a]b][y][${texts[5]}]`);
            const drawn = [...texts, "<user>"].map((text) => draw(call, text, risuChatParser));
            expect(drawn).toEqual(["[2]", "[{{arg::1}}]", "[$]", "[a]b]", "[y]", `[${texts[5]}]`, "[User]"]);
            expect(draw(choice(), "{{:else}}", risuChatParser)).toBe("a");
            expect(draw(choice(), "x\n\ny", risuChatParser)).toBe("ax\n\nyb{{:else}}c");
            expect(draw(decoded, elseTag, risuChatParser)).toBe("a");
            expect(draw(decoded, "x\\ny", risuChatParser)).toBe("ax\nyb{{:else}}c");
            expect(draw(returned, "{{user}}", risuChatParser)).toBe("User");
        });

        test("stays as it is with `plainValues`, also where a macro takes it", () => {
            expect(plain(loop)).toBe(texts.map((text) => `[${text}]`).join(""));
            for (const text of [...texts, "<user>"]) expect(draw(call, text)).toBe(`[${text}]`);
            const temporary = "{{settempvar::t::{{getvar::text}}}}{{tempvar::t}}";
            for (const macro of [undefined, "{{#if 1}}{{getvar::text}}{{/if}}", temporary])
                for (const text of ["{{:else}}", "x\n\ny"]) expect(draw(choice(macro), text)).toBe(`a${text}b`);
            expect(draw(decoded, elseTag)).toBe("a{{:else}}b");
            expect(draw(decoded, "x\\ny")).toBe("ax\nyb");
            expect(draw(returned, "{{user}}")).toBe("{{user}}");
            expect(plain("{{#each {{getvar::texts}} as n}}{{equal::{{slot::n}}::$&}}{{/each}}")).toBe("010000");
            setChatVar("texts", `[${texts[5]}]`);
            expect(plain("{{#each {{getvar::texts}} as n}}{{element::{{slot::n}}::a::b}}{{/each}}")).toBe("c");
        });

        test("does not look like a tag that CBS leaves as text with `plainValues`", () => {
            setChatVar("text", "{{x}}");
            expect(risuChatParser("{{// {{getvar::text}} }}{{getvar::text}}", { plainValues: true })).toMatch(
                /^\{\{\/\/ [^{}]+ \}\}[^{}]+$/,
            );
        });

        test("does not take the slot of a loop out of a function with `plainValues`", () => {
            const func = "{{#func f}}{{#code}}{{getvar::text}}{{slot::n}}{{/code}}{{/func}}";
            const template = `${func}{{#each [1,2] as n}}{{call::f}}|{{/each}}`;
            expect(draw(template, "\\u007b\\u007buser}}$'")).toBe("{{user}}$'1|{{user}}$'2|");
        });

        test.each([
            "{{#if 1}}{{getvar::text}}{{/if}}",
            "{{#when::1}}\n{{getvar::text}}\n{{/when}}",
            "{{#when::1}}{{getvar::text}}{{/when}}",
            "{{#each {{getvar::texts}} as n}}{{slot::n}}{{/each}}",
            "{{#when::0}}a{{:else}} {{/when}}",
            "{{#code}}{{getvar::text}}n{{/code}}",
            "{{getvar::text}}c{{bkspc}}",
            "{#if {{getvar::zero}}\nx#}",
            "{{#func f}}a\nb{{/func}}{{#when::1}}{{call::f}}{{:else}}c{{/when}}",
        ])("loses the same white space with `plainValues` in %s", (template) => {
            setChatVar("text", "\n\n a\n  b\\\n");
            setChatVar("texts", JSON.stringify(["\n a\n", "  b\n"]));
            setChatVar("zero", "0\n");
            expect(plain(template)).toBe(risuChatParser(template));
        });
    });

    describe("Operators: whitespaces", () => {
        test("::keep preserves all whitespaces", () => {
            expect(quickParse("#each::keep [1, 2, 3] as n", "  - {{slot::n}}\n")).toBe(`  - 1\n  - 2\n  - 3\n`);
        });
    });
});
