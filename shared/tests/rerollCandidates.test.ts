// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { Chat, Message } from "../database.ts";
import {
    isLatestReply,
    isRerollCarrier,
    MAX_CANDIDATES_BYTES_PER_MESSAGE,
    normalizeCandidateFields,
    rerollTurnStart,
    selectCandidateChange,
    trimCandidates,
    type CandidateNoticeCode,
} from "../rerollCandidates.ts";
import { translationSourceHash } from "../translation/hash.ts";

const message = (chatId: string, role: Message["role"], isComment = false): Message => ({
    chatId,
    role,
    isComment,
    data: chatId,
});
const user = message("user", "user");
const reply = message("reply", "char");
const comment = message("comment", "char", true);

describe("normalizeCandidateFields", () => {
    const refuse = (field: string): never => {
        throw new Error(field);
    };

    it.each([0, 16])("measures only the combined JSON when reading a reply with %i alternatives", (count) => {
        const candidates = Array.from({ length: count }, (_, i) => ({ id: String(i), data: "안녕" }));
        const input = count ? { ...reply, candidates } : reply;
        const stringify = vi.spyOn(JSON, "stringify");
        const encode = vi.spyOn(TextEncoder.prototype, "encode");
        let measurements: number[];
        try {
            normalizeCandidateFields(input);
            measurements = [stringify.mock.calls.length, encode.mock.calls.length];
        } finally {
            stringify.mockRestore();
            encode.mockRestore();
        }
        expect(measurements).toEqual(count ? [1, 1] : [0, 0]);
    });

    it("counts UTF-8, JSON escapes and the checkpoint in the inclusive byte limit", () => {
        const candidates = [
            { id: "a", data: '한🌙\n"' },
            { id: "b", data: "" },
        ];
        const scriptstateCheckpoint = { before: null };
        const bytes = Buffer.byteLength(JSON.stringify({ candidates, scriptstateCheckpoint }));
        candidates[1].data = "x".repeat(MAX_CANDIDATES_BYTES_PER_MESSAGE - bytes);
        const input = { ...reply, candidates, selected: 1, scriptstateCheckpoint };
        expect(normalizeCandidateFields(input)).toBe(input);

        candidates[1].data += "x";
        expect(normalizeCandidateFields(input)).toEqual({ ...reply, scriptstateCheckpoint });
        expect(() => normalizeCandidateFields(input, refuse)).toThrow("candidates");
    });

    it("reports an individually oversized candidate before an invalid selection on strict writes", () => {
        const candidates = [
            { id: "a", data: "🌙".repeat(64 * 1024) },
            { id: "b", data: "B" },
        ];
        expect(() => normalizeCandidateFields({ candidates, selected: 2 }, refuse)).toThrow("candidates");
    });
});

it("protects both switch ids when an edit needs room, refusing if even those two no longer fit", () => {
    const current: Message = {
        ...reply,
        data: "e".repeat(110 * 1024),
        candidates: [
            { id: "edited", data: "old" },
            { id: "requested", data: "r".repeat(60 * 1024) },
            { id: "other", data: "o".repeat(60 * 1024) },
            { id: "newest", data: "new" },
        ],
    };
    const change = selectCandidateChange(current, "requested", {});
    expect(change).not.toBeNull();
    const changed = change!.message;
    expect(changed.candidates?.map(({ id }) => id)).toEqual(["edited", "requested", "newest"]);
    expect(changed.selected).toBe(1);
    expect(changed.data).toEqual(current.candidates![1].data);
    expect(selectCandidateChange(changed, "edited", {})?.message.data).toBe(current.data);

    for (const size of [140, 200]) {
        const tooLarge = { ...current, data: "e".repeat(size * 1024) };
        const before = structuredClone(tooLarge);
        expect(selectCandidateChange(tooLarge, "requested", {})).toBeNull();
        expect(tooLarge).toEqual(before);
    }
});

it("keeps a manual translation's stale hash through repeated candidate switches and rejects malformed translations", () => {
    const translation = {
        text: "수동 번역",
        sourceHash: translationSourceHash("Original A"),
        targetLanguage: "ko",
        translatedAt: 1,
        edited: true,
    };
    let current: Message = {
        ...reply,
        data: "Original A",
        translation,
        candidates: [
            { id: "A", data: "Original A", translation },
            { id: "B", data: "B" },
        ],
        selected: 0,
    };
    current.data = "Edited A";
    expect(translation.sourceHash).not.toBe(translationSourceHash(current.data));
    for (const id of ["B", "A", "B"]) {
        const changed = selectCandidateChange(current, id, {});
        expect(changed).not.toBeNull();
        current = changed!.message;
        expect(current.candidates![0]).toEqual({ id: "A", data: "Edited A", translation });
        if (id === "A") expect(current.translation).toEqual(translation);
    }
    current.candidates![0].translation = { ...translation, sourceHash: "" };
    expect(selectCandidateChange(current, "A", {})).toBeNull();
});

/** Observe array reads without changing the messages or the array methods. */
function observedChat(messages: Message[]) {
    const visited: number[] = [];
    const chat: Chat = {
        name: "Tail",
        note: "",
        localLore: [],
        message: new Proxy(messages, {
            get(target, key, receiver) {
                if (typeof key === "string" && /^(0|[1-9]\d*)$/.test(key)) visited.push(Number(key));
                return Reflect.get(target, key, receiver);
            },
        }),
    };
    return { chat, visited };
}

describe("trimCandidates", () => {
    it.each([
        {
            bound: "count",
            data: "x",
            kept: [31, ...Array.from({ length: 15 }, (_, index) => 49 + index)],
            dropped: 48,
        },
        {
            bound: "bytes after count trimming",
            // Twelve 16 KiB texts fill the 192 KiB budget before JSON overhead; only eleven fit.
            data: "x".repeat(16 * 1024),
            kept: [31, ...Array.from({ length: 10 }, (_, index) => 54 + index)],
            dropped: 53,
        },
    ])(
        "keeps the selected reply and newest alternatives in order under the $bound bound",
        ({ data, kept, dropped }) => {
            const candidates = Array.from({ length: 64 }, (_, index) => ({ id: `reply-${index}`, data }));
            const notices: CandidateNoticeCode[] = [];
            const result = trimCandidates({ ...reply, data, candidates, selected: 31 }, (code) => notices.push(code));

            expect(result.candidates?.map(({ id }) => id)).toEqual(kept.map((index) => `reply-${index}`));
            expect(result.candidates?.map(({ data }) => data)).toEqual(kept.map(() => data));
            expect(result.selected).toBe(0);
            expect(result.data).toBe(data);
            expect(notices).toEqual(Array(dropped).fill("rerollCandidateDropped"));
        },
    );
});

describe("reply tail predicates", () => {
    it("uses the last real speaker across comments, including when replies have no speaker id", () => {
        const speaker = { ...reply, saying: "a" };
        const other = { ...reply, saying: "b" };
        const note = { ...comment, role: "user" as const, saying: "a" };
        expect(rerollTurnStart([user, speaker, other, note, speaker, comment])).toBe(2);
        expect(rerollTurnStart([user, reply, comment, reply, comment])).toBe(3);
        expect(rerollTurnStart([user, speaker, user, speaker, comment])).toBe(3);
        expect(rerollTurnStart([user, comment, comment])).toBe(3);
    });

    it("recognizes reroll carriers through comments and stops at the preceding non-comment message", () => {
        const cases: { messages: Message[]; id: string; expected: boolean; visited: number[] }[] = [
            {
                messages: [message("older", "char"), user, comment, reply, comment],
                id: "reply",
                expected: true,
                visited: [4, 3, 2, 1],
            },
            { messages: [], id: "reply", expected: false, visited: [] },
            { messages: [comment], id: "reply", expected: false, visited: [0] },
            { messages: [comment, reply, comment], id: "reply", expected: true, visited: [2, 1, 0] },
            {
                messages: [user, message("earlier", "char"), comment, reply, comment],
                id: "reply",
                expected: false,
                visited: [4, 3, 2, 1],
            },
            { messages: [user, reply, comment], id: "user", expected: false, visited: [2, 1] },
            { messages: [reply, user, comment], id: "user", expected: false, visited: [2, 1] },
        ];
        for (const scenario of cases) {
            const { chat, visited } = observedChat(scenario.messages);
            expect(isRerollCarrier(chat, scenario.id), JSON.stringify(scenario)).toBe(scenario.expected);
            expect(visited, JSON.stringify(scenario)).toEqual(scenario.visited);
        }
    });

    it("finds the latest non-comment id without visiting earlier messages or requiring a char role", () => {
        const cases: { messages: Message[]; id: string; expected: boolean; visited: number[] }[] = [
            { messages: [], id: "reply", expected: false, visited: [] },
            { messages: [comment], id: "comment", expected: false, visited: [0] },
            { messages: [user, reply, comment], id: "reply", expected: true, visited: [2, 1] },
            { messages: [user, reply, comment], id: "user", expected: false, visited: [2, 1] },
            { messages: [reply, user, comment], id: "user", expected: true, visited: [2, 1] },
            { messages: [reply, user, comment], id: "reply", expected: false, visited: [2, 1] },
        ];
        for (const scenario of cases) {
            const { chat, visited } = observedChat(scenario.messages);
            expect(isLatestReply(chat, scenario.id), JSON.stringify(scenario)).toBe(scenario.expected);
            expect(visited, JSON.stringify(scenario)).toEqual(scenario.visited);
        }
    });
});
