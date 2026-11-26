// @vitest-environment node
import { describe, expect, test } from "vitest";
import { chatMemosError, MAX_CHAT_MEMOS, MAX_CHAT_MEMO_TEXT, MAX_CHAT_MEMO_SOURCES } from "./chatMemos.ts";

const memo = { text: "My note", createdAt: 0, updatedAt: 1 };
const map = (entry: unknown) => ({ note: entry });
const without = (key: keyof typeof memo) => Object.fromEntries(Object.entries(memo).filter(([field]) => field !== key));

describe("chatMemosError", () => {
    test("exports the memo limits", () => {
        expect([MAX_CHAT_MEMOS, MAX_CHAT_MEMO_TEXT, MAX_CHAT_MEMO_SOURCES]).toEqual([200, 10_000, 8]);
    });

    test.each<[string, unknown]>([
        ["an empty map", {}],
        ["required and optional fields", { a: memo, "Note-9": { ...memo, messageIds: ["m"], pinned: true } }],
        ["empty text and sources", map({ ...memo, text: "", messageIds: [] })],
        ["64-character memo ids", { ["a".repeat(64)]: memo }],
        ["10,000 UTF-16 text units", map({ ...memo, text: "😀".repeat(5_000) })],
        ["eight distinct sources", map({ ...memo, messageIds: Array.from({ length: 8 }, (_, i) => `m-${i}`) })],
        ["512-character source ids", map({ ...memo, messageIds: ["m".repeat(512)] })],
        ["zero and fractional timestamps", map({ ...memo, createdAt: 0.5, updatedAt: 0 })],
        ...[200, 201].map((count): [string, unknown] => [
            `${count} memos`,
            Object.fromEntries(Array.from({ length: count }, (_, i) => [`memo-${i}`, memo])),
        ]),
    ])("accepts %s", (_label, value) => {
        expect(chatMemosError(value)).toBeNull();
    });

    test.each<[string, unknown]>([
        ...[
            ["undefined", undefined],
            ["a boolean", false],
            ["null", null],
            ["an array", []],
            ["a string", "memo"],
            ["a number", 1],
            ["a custom prototype", Object.create({ inherited: true })],
        ].flatMap(([label, value]): [string, unknown][] => [
            [`${label} as the map`, value],
            [`${label} as an entry`, map(value)],
        ]),
        ["an empty memo id", { "": memo }],
        ["a 65-character memo id", { ["a".repeat(65)]: memo }],
        ["an underscore in a memo id", { memo_id: memo }],
        ["an own __proto__ memo id", JSON.parse(`{"__proto__":${JSON.stringify(memo)}}`)],
        ["a non-ASCII memo id", { 메모: memo }],
        ["an unknown entry field", map({ ...memo, extra: true })],
        ["missing text", map(without("text"))],
        ["non-string text", map({ ...memo, text: 1 })],
        ["10,001 UTF-16 text units", map({ ...memo, text: "😀".repeat(5_000) + "x" })],
        ...[null, undefined, "message"].map((messageIds): [string, unknown] => [
            `non-array sources (${String(messageIds)})`,
            map({ ...memo, messageIds }),
        ]),
        ["nine sources", map({ ...memo, messageIds: Array.from({ length: 9 }, (_, i) => `m-${i}`) })],
        ["duplicate sources", map({ ...memo, messageIds: ["m", "m"] })],
        ...[
            ["empty", ""],
            ["non-string", 1],
            ["513-character", "m".repeat(513)],
        ].map(([label, id]): [string, unknown] => [
            `an invalid source id (${label})`,
            map({ ...memo, messageIds: [id] }),
        ]),
        ...(["createdAt", "updatedAt"] as const).flatMap((key): [string, unknown][] => [
            [`missing ${key}`, map(without(key))],
            ...[
                ["negative", -1],
                ["non-number", "1"],
                ["NaN", NaN],
                ["infinite", Infinity],
            ].map(([label, value]): [string, unknown] => [`${label} ${key}`, map({ ...memo, [key]: value })]),
        ]),
        ...[false, undefined, 1, "true", null].map((pinned): [string, unknown] => [
            `pinned ${JSON.stringify(pinned) ?? "undefined"}`,
            map({ ...memo, pinned }),
        ]),
    ])("refuses %s", (_label, value) => {
        expect(chatMemosError(value)).toEqual(expect.any(String));
        expect(chatMemosError(value)).not.toBe("");
    });
});
