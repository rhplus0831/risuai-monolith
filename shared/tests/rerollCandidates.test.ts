// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Chat, Message } from "../database.ts";
import { type GenerationFigures, sumFigures } from "../llm/usage.ts";
import {
    isLatestReply,
    isRerollCarrier,
    MAX_CANDIDATES_BYTES_PER_MESSAGE,
    messageFigures,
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

describe("figures of a reply with versions", () => {
    /** One request that read `tokens`, at a price that tells it from the others. */
    const figures = (tokens: number): Required<GenerationFigures> => ({
        usage: {
            inputTokens: tokens,
            uncachedInputTokens: tokens,
            cacheReadTokens: 0,
            outputTokens: 1,
            totalTokens: tokens + 1,
            calls: 1,
            source: "provider",
            cacheReadReported: true,
        },
        cost: {
            totalUsd: tokens / 1000,
            inputUsd: tokens / 1000,
            cacheReadUsd: 0,
            outputUsd: 0,
            pricingSource: "catalog",
        },
    });
    const version = (id: string, kilobytes: number, tokens: number) => ({
        id,
        data: id[0].repeat(kilobytes * 1024),
        generationInfo: { model: id, ...figures(tokens) },
    });
    const total = (message: Message) => sumFigures(messageFigures(message));

    it("counts each version once, whichever is chosen, also one that a choice drops for the limit", () => {
        const candidates = [version("shown", 60, 1), version("other", 60, 2), version("dropped", 60, 4)];
        // The reply grew by a Continue since its slot was refreshed: only its own figures count.
        const current: Message = {
            ...reply,
            data: "s".repeat(100 * 1024),
            generationInfo: { model: "shown", ...figures(8) },
            candidates,
            selected: 0,
            discarded: figures(16),
        };
        const paid = sumFigures([8, 2, 4, 16].map(figures));
        expect(total(current)).toEqual(paid);
        const there = selectCandidateChange(current, "other", {})!.message;
        expect(there.candidates?.map(({ id }) => id)).toEqual(["shown", "other"]);
        expect(there.discarded).toEqual(sumFigures([16, 4].map(figures)));
        expect(total(there)).toEqual(paid);
        const back = selectCandidateChange(there, "shown", {})!.message;
        expect(back.generationInfo).toEqual(current.generationInfo);
        expect(total(back)).toEqual(paid);
    });

    it.each([
        { bound: "count", kilobytes: 1, versions: 18, kept: 16 },
        { bound: "size of the list", kilobytes: 50, versions: 5, kept: 3 },
        { bound: "size of the chosen version", kilobytes: 200, versions: 3, kept: undefined },
    ])("keeps the figures of versions dropped for the $bound", ({ kilobytes, versions, kept }) => {
        const candidates = Array.from({ length: versions }, (_, index) =>
            version(`${index}`, index === versions - 1 ? kilobytes : Math.min(kilobytes, 50), 2 ** index),
        );
        const { data, generationInfo } = candidates.at(-1)!;
        const current: Message = { ...reply, data, generationInfo, candidates, selected: versions - 1 };
        const trimmed = trimCandidates(current, () => {});
        expect(trimmed.candidates?.length).toBe(kept);
        expect(trimmed.generationInfo).toEqual(generationInfo);
        expect(total(trimmed)).toEqual(total(current));
        expect(current).not.toHaveProperty("discarded");
    });

    it("adds no field when the dropped versions hold no figures, and ignores a malformed one", () => {
        const candidates = Array.from({ length: 17 }, (_, index) => ({ id: `${index}`, data: "x" }));
        expect(trimCandidates({ ...reply, candidates, selected: 16 }, () => {})).not.toHaveProperty("discarded");
        const discarded = { usage: { inputTokens: "many" }, cost: figures(4).cost } as never;
        expect(total({ ...reply, generationInfo: figures(1), discarded })).toEqual({
            usage: figures(1).usage,
            cost: sumFigures([figures(1), figures(4)]).cost,
        });
    });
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
