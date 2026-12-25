import { CCardLib } from "@risuai/ccardlib";
import { describe, expect, it } from "vitest";
import { createCbsEvaluator } from "../../../shared/cbs/evaluator.ts";
import type { Database } from "../../../shared/database.ts";
import {
    callsGreetingIndex,
    greetingIndex,
    greetingText,
    nextGreetingIndex,
    previousGreetingIndex,
    renumberGreetingLines,
} from "../../../shared/greetings.ts";
import { createNodeCbsHost } from "./cbsHost.ts";

// A chat's greeting index (`fmIndex`) as every converted reader reads it (`shared/greetings.ts`): a
// missing, non-integer, or out-of-range index is the main first message (-1).

const character = { firstMessage: "main", alternateGreetings: ["alt0", "alt1"] };
const invalid = [undefined, null, "0", 1.5, Number.NaN, -2, 2, 7];

describe("greetingIndex and greetingText", () => {
    it("keeps -1 and each alternate's index, and reads every other value as -1", () => {
        expect([-1, 0, 1].map((index) => greetingIndex(index, 2))).toEqual([-1, 0, 1]);
        expect([-1, 0, 1].map((index) => greetingText(character, index))).toEqual(["main", "alt0", "alt1"]);
        for (const index of invalid) {
            expect(greetingIndex(index, 2), String(index)).toBe(-1);
            expect(greetingText(character, index), String(index)).toBe("main");
        }
        // A character without alternates (a group has none) shows its first message for any index.
        expect(greetingText({ firstMessage: "group" }, 0)).toBe("group");
        expect(greetingText({ firstMessage: "solo", alternateGreetings: [] }, 0)).toBe("solo");
    });

    it("rerolls forward and back from the normalized index, wrapping through -1", () => {
        expect([-1, 0, 1].map((index) => nextGreetingIndex(index, 2))).toEqual([0, 1, -1]);
        expect([-1, 0, 1].map((index) => previousGreetingIndex(index, 2))).toEqual([1, -1, 0]);
        // A stale index starts from the main first message, so the next page is the first alternate and
        // the previous one the last; neither lands out of range again.
        expect(nextGreetingIndex(7, 2)).toBe(0);
        expect(previousGreetingIndex(7, 2)).toBe(1);
        expect(nextGreetingIndex(undefined, 2)).toBe(0);
        // Without alternates both stay on the first message.
        expect(nextGreetingIndex(-1, 0)).toBe(-1);
        expect(previousGreetingIndex(-1, 0)).toBe(-1);
        expect(previousGreetingIndex(3, 0)).toBe(-1);
    });
});

describe("renumberGreetingLines", () => {
    // Greeting 1 became 12, greeting 2 was deleted. Every other number stays.
    const renumber = (number: number) => (number === 1 ? 12 : number === 2 ? -1 : number);
    /** The numbers lore activation reads (`CCardLib`, then `parseInt`), and the text it leaves. */
    const read = (content: string) => {
        const numbers: number[] = [];
        const text = CCardLib.decorator.parse(content, (name, [arg]) => {
            if (name !== "is_greeting") return name !== "ignored";
            numbers.push(parseInt(arg));
        });
        return { numbers, text };
    };

    it.each([
        ["a single line", "@@is_greeting 1\nRules", "@@is_greeting 12\nRules"],
        ["a deleted greeting", "@@is_greeting 2\nRules", "@@is_greeting -1\nRules"],
        ["a line without a text below", "@@is_greeting 1", "@@is_greeting 12"],
        [
            "other decorators, a fallback, indented lines and Windows line ends",
            "\r\n \t@@depth 1\r\n  @@is_greeting  1  \r\n@@ignored 2\r\n@@@is_greeting 2, 1\r\n@@role user\r\n Rules 1 \r\n\r\n",
            "\r\n \t@@depth 1\r\n  @@is_greeting  12  \r\n@@ignored 2\r\n@@@is_greeting -1, 1\r\n@@role user\r\n Rules 1 \r\n\r\n",
        ],
    ])("gives %s the new number and keeps every other character", (_, content, renumbered) => {
        expect(renumberGreetingLines(content, renumber)).toBe(renumbered);
        const before = read(content);
        expect(before.numbers.length).toBeGreaterThan(0);
        expect(read(renumbered)).toEqual({ numbers: before.numbers.map(renumber), text: before.text });
    });

    it.each([
        [
            "the first message, a missing greeting and a deleted one",
            "@@is_greeting 0\n@@is_greeting 9\n@@is_greeting -1",
        ],
        ["a line of the text", "@@depth 1\nRules\n@@is_greeting 1"],
        ["a line below an empty one, which ends the decorators", "@@depth 1\n\n@@is_greeting 1"],
        ["another decorator or no number", "@@is_greetings 1\n@@is_greeting\t1\n@@is_greeting one\n@@is_greeting\n"],
        ["an empty entry", ""],
    ])("leaves %s as it is", (_, content) => {
        expect(renumberGreetingLines(content, renumber)).toBe(content);
    });
});

describe("the CBS greeting reads", () => {
    const message = { role: "user", data: "An actual message" };
    function parse(fmIndex: unknown, text: string, firstMessageDisabled = false) {
        const db = {
            characters: [
                {
                    chaId: "c",
                    type: "character",
                    name: "C",
                    ...character,
                    chatPage: 0,
                    chats: [{ id: "k", message: [message], fmIndex, firstMessageDisabled, scriptstate: {} }],
                },
            ],
            personas: [],
        } as unknown as Database;
        return createCbsEvaluator(createNodeCbsHost(db, { selectedCharID: 0 })).risuChatParser(text, { chatID: 0 });
    }

    it.each([
        "{{firstmsgindex}}",
        "{{firstmessageindex}}",
        "{{first_msg_index}}",
        "{{ First-Message Index }}",
        "{{equal::{{FIRST_MSG_INDEX::x}}::1}}",
    ])("callsGreetingIndex finds %s, which answers the chat's index", (text) => {
        expect(parse(0, text)).not.toBe(parse(1, text));
        expect(callsGreetingIndex(text)).toBe(true);
    });

    it.each(["firstmsgindex", "{{firstmsgindexes}}", "{{first.msg.index}}", "{{previouscharchat}}"])(
        "callsGreetingIndex passes over %s",
        (text) => {
            expect(callsGreetingIndex(text)).toBe(false);
        },
    );

    it("previouscharchat and history answer the chosen greeting, and the first message for an index out of range", () => {
        expect(parse(1, "{{previouscharchat}}")).toBe("alt1");
        expect(parse(1, "{{history}}")).toContain("alt1");
        for (const index of [2, 9, -2, undefined]) {
            expect(parse(index, "{{previouscharchat}}"), String(index)).toBe("main");
            expect(parse(index, "{{history}}"), String(index)).toContain("main");
        }
    });

    it.each([
        ["previouscharchat", ""],
        ["previoususerchat", ""],
        ["history", JSON.stringify([JSON.stringify(message)])],
    ])("omits the disabled chat greeting from %s", (name, expected) => {
        expect(parse(1, `{{${name}}}`, true)).toBe(expected);
        expect(parse(1, `{{${name}}}`)).toContain("alt1");
    });
});
