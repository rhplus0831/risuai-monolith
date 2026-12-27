// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    extractThoughtsBlocks,
    removeThoughtsBlocks,
    stripLeadingThoughtsBlocks,
} from "../../../shared/llm/responseChecks.ts";
import { stripThoughtsBlock } from "../prompt/thoughts.ts";
import { parseChatML } from "../prompt/triggers.ts";

// Prompt assembly and the display trigger's ChatML parser strip `<Thoughts>` blocks with a linear
// scan that pairs the tags as the tab renders them, except where a provider's reasoning names one:
// one capture per block, the text between two blocks and tags without a partner stay, and so does
// an empty block. The former regex
// `/<Thoughts>(.+)<\/Thoughts>/gms` backtracked once per unmatched opening tag (quadratic: about
// 2.4 s for 200 KB, minutes for 1 MB), so the large case below fails by Vitest's timeout on that
// implementation and needs no wall-clock assertion.

describe("stripThoughtsBlock", () => {
    it.each([
        ["no tags", "plain\ntext", "plain\ntext", []],
        ["one block", "a<Thoughts>x</Thoughts>b", "ab", ["x"]],
        ["a block spanning lines", "a<Thoughts>x\ny</Thoughts>b", "ab", ["x\ny"]],
        ["an empty block stays", "a<Thoughts></Thoughts>b", "a<Thoughts></Thoughts>b", []],
        ["two blocks become two captures", "a<Thoughts>x</Thoughts>b<Thoughts>y</Thoughts>c", "abc", ["x", "y"]],
        ["nested blocks", "a<Thoughts>x<Thoughts>y</Thoughts>z</Thoughts>b", "ab", ["x<Thoughts>y</Thoughts>z"]],
        ["an unmatched opening", "a<Thoughts>x", "a<Thoughts>x", []],
        ["an unmatched closing", "a</Thoughts>x", "a</Thoughts>x", []],
        ["a closing before the opening", "</Thoughts>a<Thoughts>", "</Thoughts>a<Thoughts>", []],
        ["a trailing unmatched opening", "a<Thoughts>x</Thoughts>b<Thoughts>", "ab<Thoughts>", ["x"]],
        ["a trailing unmatched closing", "a<Thoughts>x</Thoughts>b</Thoughts>c", "ab</Thoughts>c", ["x"]],
        [
            "an empty block before a block",
            "<Thoughts></Thoughts>a<Thoughts>x</Thoughts>",
            "<Thoughts></Thoughts>a",
            ["x"],
        ],
        ["case-sensitive tags", "<thoughts>x</Thoughts>", "<thoughts>x</Thoughts>", []],
        ["no attributes", "<Thoughts foo>x</Thoughts>", "<Thoughts foo>x</Thoughts>", []],
    ])("%s", (_name, input, text, thoughts) => {
        expect(stripThoughtsBlock(input)).toEqual({ text, thoughts });
    });

    // Blocks as the provider adapters write them: both tags end their line.
    const openAI = (reasoning: string) => `<Thoughts>\n${reasoning}\n</Thoughts>\n`;
    const claude = (reasoning: string) => `<Thoughts>\n${reasoning}</Thoughts>\n\n`;

    it.each([
        ["the opening tag", "The preset wants <Thoughts> first, then the scene."],
        ["the closing tag", "I must end with </Thoughts> before the scene."],
        ["a tag in backticks", "A `<Thoughts>` block, then the scene."],
        ["one tag more than once", "End with </Thoughts>. Only one </Thoughts>, then the scene."],
        ["both tags", "Start with <Thoughts> and end with </Thoughts> before the scene."],
        ["a block that ends its line", "The format: <Thoughts>[plan]</Thoughts>\nThen the scene."],
        ["a block that starts at a line's end", "The format: <Thoughts>\n[plan]</Thoughts> and the scene."],
        ["a block on lines of its own", "The format:\n<Thoughts>\n[plan]\n</Thoughts>\nThen the scene."],
    ])("takes out reasoning that names %s", (_name, reasoning) => {
        for (const block of [openAI, claude]) {
            const { text, thoughts } = stripThoughtsBlock(`${block(reasoning)}She waved.`);
            expect(text.trim()).toBe("She waved.");
            expect(thoughts.map((thought) => thought.trim())).toEqual([reasoning]);
            // The model follows the preset and writes a block of its own.
            const own = stripThoughtsBlock(`${block(reasoning)}Look. <Thoughts>Mood: calm.</Thoughts>\nShe waved.`);
            expect(own.text.trim()).toBe("Look. \nShe waved.");
        }
    });

    it("keeps the text between two blocks when each reasoning names a tag", () => {
        const reply = `${openAI("Now <Thoughts> first.")}She waved.${openAI("It ends with </Thoughts> here.")}He left.`;
        expect(stripThoughtsBlock(reply).text).toBe("\nShe waved.\nHe left.");
    });

    it.each([
        [
            "after reasoning that named the opening tag",
            `${openAI("Now <Thoughts> first.")}It ends with </Thoughts> here.`,
            "\nIt ends with </Thoughts> here.",
        ],
        [
            "in front of a further block",
            `${openAI("Plan.")}Type <Thoughts> to think.${openAI("End with </Thoughts> now.")}Done.`,
            "\nType <Thoughts> to think.\nDone.",
        ],
        [
            "between two blocks that the model wrote itself",
            "<Thoughts>\nMood: calm.</Thoughts>She waved.<Thoughts>Mood: sad.</Thoughts>\nHe left.",
            "She waved.\nHe left.",
        ],
    ])("keeps the text of a reply %s", (_name, reply, text) => {
        expect(stripThoughtsBlock(reply).text).toBe(text);
    });

    it("leaves a megabyte of unmatched opening tags unchanged without backtracking", () => {
        const input = "<Thoughts>".repeat(100_000);
        expect(input.length).toBe(1_000_000);
        const result = stripThoughtsBlock(input);
        expect(result.thoughts).toEqual([]);
        expect(result.text).toBe(input);
    });

    it("takes one block out among many unmatched openings, nearest opening to its closing", () => {
        const input = "<Thoughts>".repeat(50_000) + "x</Thoughts>" + "<Thoughts>".repeat(50_000);
        const result = stripThoughtsBlock(input);
        expect(result.text).toBe("<Thoughts>".repeat(99_999));
        expect(result.thoughts).toEqual(["x"]);
    });
});

describe("balanced Thoughts helpers", () => {
    it("extractThoughtsBlocks removes nested and empty blocks and strips trailing LF newlines only", () => {
        expect(extractThoughtsBlocks("<Thoughts>outer<Thoughts>inner</Thoughts>tail</Thoughts>\n\nAnswer")).toEqual({
            text: "Answer",
            thoughts: ["outer<Thoughts>inner</Thoughts>tail"],
        });
        expect(extractThoughtsBlocks("A <Thoughts></Thoughts><Thoughts>plan</Thoughts>  \n\nB")).toEqual({
            text: "A   \n\nB",
            thoughts: ["", "plan"],
        });
        expect(extractThoughtsBlocks("A <Thoughts>a</Thoughts>\n<Thoughts>b</Thoughts>\n\nC")).toEqual({
            text: "A C",
            thoughts: ["a", "b"],
        });
    });

    it("removeThoughtsBlocks removes nested blocks and empty blocks while preserving newlines", () => {
        expect(removeThoughtsBlocks("<Thoughts>outer<Thoughts>inner</Thoughts>tail</Thoughts>\nOK")).toBe("\nOK");
        expect(removeThoughtsBlocks("a<Thoughts></Thoughts>b")).toBe("ab");
    });

    it("stripLeadingThoughtsBlocks strips leading balanced blocks and preserves tags inside JSON", () => {
        expect(
            stripLeadingThoughtsBlocks(
                '<Thoughts>outer<Thoughts>inner</Thoughts>tail</Thoughts>\n<Thoughts>two</Thoughts>\n{"text":"<Thoughts>quoted</Thoughts>"}',
            ),
        ).toBe('{"text":"<Thoughts>quoted</Thoughts>"}');
        expect(stripLeadingThoughtsBlocks('<Thoughts>unclosed {"ok":true}')).toBe('<Thoughts>unclosed {"ok":true}');
        expect(stripLeadingThoughtsBlocks('<Thoughts>\nMention <Thoughts> here.\n</Thoughts>\n{"text":"ok"}')).toBe(
            '{"text":"ok"}',
        );
    });
});

describe("parseChatML thoughts", () => {
    const identity = (text: string) => text;

    it("moves a message's block into its thoughts", () => {
        const data = "<|im_start|>assistant<|im_sep|><Thoughts>plan</Thoughts>hi<|im_end|>";
        expect(parseChatML(data, identity)).toEqual([{ role: "assistant", content: "hi", thoughts: ["plan"] }]);
    });

    it("keeps unmatched openings in the content and parses them in linear time", () => {
        const body = "<Thoughts>".repeat(100_000);
        const data = `<|im_start|>user<|im_sep|>${body}<|im_end|>`;
        expect(parseChatML(data, identity)).toEqual([{ role: "user", content: body, thoughts: [] }]);
    });
});
