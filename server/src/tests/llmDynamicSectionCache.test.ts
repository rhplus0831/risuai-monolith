// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { LLMFormat } from "../../../shared/llm.ts";
import { createClaudeObserver } from "../llm/claudeObserver.ts";
import { DYNAMIC_UPDATE_GUIDANCE } from "../prompt/dynamicSection.ts";
import {
    SECTION_BEFORE_LAST_MESSAGE,
    SECTION_BEHIND_FIXED_HISTORY,
    SECTION_WITH_CACHE_CARD,
    type SectionSend,
    sendSectionTurns,
} from "./dynamicSectionCacheSends.ts";
import {
    type CannedResponse,
    chat,
    createAdapterRuns,
    json,
    ROLL_DICE,
    SECRETS,
    type Settings,
} from "./llmProviderAdaptersHarness.ts";

// The five sends of `dynamicSectionCacheSends.ts` as the provider adapters put them on the wire: where the
// `dynamic` card's section stands in each request, which blocks carry a cache marker, and whether a send
// repeats the last one's bytes up to the end of that send's section. No provider is called: the adapters
// build their requests for a recording upstream, so what a provider's cache then reads is not measured here.
//
// What each route can carry:
// - Claude Messages (Anthropic and Bedrock here; NanoGPT Messages goes through the same builder) takes four
//   markers a request, a request-wide `cache_control` counted among them, and reads at a marker from an entry
//   an earlier request wrote up to twenty blocks in front of it. A send adds at most one block to the section.
//   Where a request has fewer places, long-term memory, the lorebook card and the section's end keep theirs.
// - OpenRouter takes the same markers on message content blocks. A marked message goes as a one-block array
//   and an unmarked one as a string, except the section's entries, which are arrays whether marked or not.
// - OpenAI-compatible Chat, Responses and Gemini take no marker and no field for one. Their providers cache a
//   repeated prefix by themselves, so only the bytes in front of the first difference matter.

const { run } = createAdapterRuns({ next: 0 });

const BASE = "Ongoing details:\n[Ada: relationship with Ben]\nBen: Trusts him";
const UPDATE_1 = `${DYNAMIC_UPDATE_GUIDANCE}\n\n<Update 1>\nUpdated: [Ada: relationship with Ben]\nBen: Distrusts him\n</Update 1>`;
const UPDATE_2 = "<Update 2>\nUpdated: [Lore]\nHail\n</Update 2>";
const COMPACTED = [
    "Ongoing details:\n[Ada: relationship with Ben]\nBen: Distrusts him",
    "<Active Lorebook Entries>\n[Lore]\nHail\n</Active Lorebook Entries>",
];
/** The section each send transmits: a base, its updates in order, then a new base. */
const SECTIONS = [[BASE], [BASE, UPDATE_1], [BASE, UPDATE_1, UPDATE_2], [BASE, UPDATE_1, UPDATE_2], COMPACTED];
/** The history each send transmits behind the section. */
const HISTORY = [
    ["Hi!", "first", "Ben waits.", "fog"],
    ["Hi!", "first", "Ben waits.", "fog", "Ben nods 3.", "quiet"],
    ["Hi!", "first", "Ben waits.", "fog", "Ben nods 3.", "quiet", "Ben nods 4.", "hail"],
    ["Hi!", "first", "Ben waits.", "fog", "Ben nods 3.", "quiet", "Ben nods 4.", "hail", "Ben nods 5.", "hail"],
    [
        "Hi!",
        "first",
        "Ben waits.",
        "fog",
        "Ben nods 3.",
        "quiet",
        "Ben nods 4.",
        "hail",
        "Ben nods 5.",
        "hail",
        "Ben nods 6.",
        "hail",
    ],
];
const MEMORY = expect.stringContaining("Current facts:\nAda | identity: Lighthouse keeper");
const EPHEMERAL = { type: "ephemeral" };
/** Assembly's own cache hints, which no route sends. */
const HINTS = /cachePoint|cacheBlock|cacheYield/;
/** Those, and the marker a route without one must not send either. */
const MARKERS = /cache_control|cachePoint|cacheBlock|cacheYield/;

/** One piece of a request in the order a provider reads it: the route's own object, and whether a marker ends on it. */
type Piece = { raw: unknown; marked: boolean };

/** Each send's request body, as the adapter the settings select builds it. */
async function wireBodies(sends: readonly SectionSend[], settings: Settings, answer: CannedResponse): Promise<any[]> {
    const bodies: unknown[] = [];
    for (const { formated } of sends) {
        const { calls, result } = await run({
            settings,
            arg: { formated, bias: {}, useStreaming: false },
            upstream: () => answer,
        });
        expect(result).toMatchObject({ type: "success" });
        expect(calls).toHaveLength(1);
        bodies.push(calls[0].body);
    }
    return bodies;
}

/** A Claude request's blocks, each with whose it is: the system blocks, then every message's. */
const anthropicPieces = (body: any): Piece[] => [
    ...body.system.map((block: any) => ({ raw: ["system", block], marked: !!block.cache_control })),
    ...body.messages.flatMap((message: any) =>
        message.content.map((block: any) => ({ raw: [message.role, block], marked: !!block.cache_control })),
    ),
];
/** A Chat request's messages, whole. */
const chatPieces = (body: any): Piece[] =>
    body.messages.map((message: any) => ({
        raw: message,
        marked: Array.isArray(message.content) && message.content.some((block: any) => block.cache_control),
    }));

const marked = (pieces: readonly Piece[]) => pieces.flatMap((piece, index) => (piece.marked ? [index] : []));
/** The pieces as a provider hashes them: every field but the markers. */
const withoutMarkers = (pieces: readonly Piece[]): unknown[] =>
    JSON.parse(
        JSON.stringify(
            pieces.map(({ raw }) => raw),
            (key, value) => (key === "cache_control" ? undefined : value),
        ),
    );
/** How many leading pieces of `next` are `before`'s in every field but the markers. */
function sharedPieces(before: readonly Piece[], next: readonly Piece[]): number {
    const [a, b] = [withoutMarkers(before), withoutMarkers(next)].map((pieces) =>
        pieces.map((piece) => JSON.stringify(piece)),
    );
    const at = a.findIndex((piece, index) => piece !== b[index]);
    return at === -1 ? a.length : at;
}

/**
 * Every send before the compaction repeats the last one's pieces up to the end of that send's section, one
 * piece an entry and the same in every field but the markers, and differs right behind it. The compacted send
 * differs at the section's first piece, behind the front. `ends` are the indexes of each request's last section
 * piece, `start` that of the first.
 */
function expectContinued(requests: readonly Piece[][], ends: readonly number[], start = 3) {
    for (let index = 1; index < requests.length; index += 1) {
        const [before, next] = [requests[index - 1], requests[index]];
        const shared = sharedPieces(before, next);
        if (index === requests.length - 1) {
            expect(shared).toBe(start);
            expect(shared).toBeLessThanOrEqual(ends[index - 1]);
        } else {
            const upTo = ends[index - 1] + 1;
            expect(withoutMarkers(next.slice(0, upTo))).toEqual(withoutMarkers(before.slice(0, upTo)));
            expect(shared).toBe(upTo);
        }
    }
}

const CLAUDE = "claude-sonnet-4-5-20250929";
const claudeAnswer = () => json({ content: [{ type: "text", text: "OK" }] });
const anthropic = (sends: readonly SectionSend[], providers: Record<string, unknown> = {}) =>
    wireBodies(sends, { preset: { aiModel: CLAUDE }, providers }, claudeAnswer());

afterEach(() => {
    vi.useRealTimers();
});

describe("the dynamic section's sends as provider requests", () => {
    it.each([
        { route: "Anthropic", settings: { preset: { aiModel: CLAUDE } } },
        {
            route: "Bedrock",
            settings: {
                preset: { aiModel: "anthropic.claude-opus-4-6-v1" },
                secrets: { claudeAPIKey: SECRETS.bedrock },
            },
        },
    ])("$route: one system block an entry, four markers, the last on the section's end", async ({ settings }) => {
        const sends = await sendSectionTurns({ aiModel: settings.preset.aiModel });
        const bodies = await wireBodies(sends, settings, claudeAnswer());
        for (const [index, body] of bodies.entries()) {
            const section = SECTIONS[index];
            expect(body.system.map((block: any) => [block.type, block.text, block.cache_control])).toEqual([
                ["text", "Rules", EPHEMERAL],
                ["text", MEMORY, EPHEMERAL],
                ["text", "Mist", EPHEMERAL],
                ...section.map((text, at) => ["text", text, at === section.length - 1 ? EPHEMERAL : undefined]),
                // What changes on every send follows the last marker: the current point, then the history.
                ["text", `Current point: Turn ${index + 2}.`, undefined],
            ]);
            expect(body.messages.map(({ role, content }: any) => [role, content])).toEqual([
                ["user", [{ type: "text", text: "Start" }]],
                ...HISTORY[index].map((text, at) => [at % 2 ? "user" : "assistant", [{ type: "text", text }]]),
            ]);
            expect(body).not.toHaveProperty("cache_control");
            expect(JSON.stringify(body)).not.toMatch(HINTS);
        }
        const requests = bodies.map(anthropicPieces);
        expect(requests.map(marked)).toEqual(sends.map(({ end }) => [0, 1, 2, end]));
        expectContinued(
            requests,
            sends.map(({ end }) => end),
        );
        // A marker reads from the entry the last request wrote: the same block, or the one in front of it.
        expect(sends.slice(0, 4).map(({ end }) => end)).toEqual([3, 4, 5, 5]);
    });

    it("Anthropic: a request-wide marker takes the leading text's place, and three boundaries keep theirs", async () => {
        const requestWide = {
            applyAdditionalParamsToAll: true,
            additionalParams: [["cache_control", 'json::{"type":"ephemeral"}']],
        };
        const sends = await sendSectionTurns();
        const bodies = await anthropic(sends, requestWide);
        for (const [index, body] of bodies.entries()) {
            expect(body.cache_control).toEqual(EPHEMERAL);
            // Long-term memory, the lorebook card and the section's end, which with the request's own make four.
            const pieces = anthropicPieces(body);
            expect(marked(pieces)).toEqual([1, 2, sends[index].end]);
            expect(JSON.stringify(body).match(/"cache_control"/g)).toHaveLength(4);
            expect(body.system.filter((block: any) => block.cache_control).map((block: any) => block.text)).toEqual([
                MEMORY,
                "Mist",
                SECTIONS[index].at(-1),
            ]);
        }
        // Without a section the same request keeps the three markers it had before there was one.
        const plain = await sendSectionTurns({ section: undefined });
        for (const body of await anthropic(plain, requestWide)) {
            expect(marked(anthropicPieces(body))).toEqual([0, 1, 2]);
        }
    });

    it("Anthropic: a tool round's marker takes the leading text's place, and three boundaries keep theirs", async () => {
        const [, , third] = await sendSectionTurns();
        let requests = 0;
        const { calls } = await run({
            settings: { preset: { aiModel: CLAUDE } },
            arg: { formated: third.formated, bias: {}, useStreaming: false },
            tools: [ROLL_DICE],
            toolAnswer: [{ type: "text", text: "4" }],
            upstream: () =>
                json({
                    content:
                        ++requests === 1
                            ? [{ type: "tool_use", id: "roll", name: "rollDice", input: {} }]
                            : [{ type: "text", text: "OK" }],
                }),
        });
        expect(calls).toHaveLength(2);
        const [first, followUp] = calls.map(({ body }) => {
            const { system, messages } = body as any;
            const blocks = [...system, ...messages.flatMap((message: any) => message.content)];
            return blocks.flatMap((block: any) => (block.cache_control ? [block.text ?? block.tool_use_id] : []));
        });
        expect(first).toEqual(["Rules", MEMORY, "Mist", UPDATE_2]);
        // Four again: long-term memory, the lorebook card, the section's end, and the tool result.
        expect(followUp).toEqual([MEMORY, "Mist", UPDATE_2, "roll"]);
        for (const { body } of calls) {
            expect(JSON.stringify(body).match(/"cache_control"/g)).toHaveLength(4);
        }
    });

    it("Anthropic: behind the first chat message the section is user blocks of its own, marked the same", async () => {
        const sends = await sendSectionTurns({ template: SECTION_BEHIND_FIXED_HISTORY });
        const bodies = await anthropic(sends);
        const text = (value: string, cached = false) => ({
            type: "text",
            text: value,
            ...(cached ? { cache_control: EPHEMERAL } : {}),
        });
        for (const [index, body] of bodies.entries()) {
            const section = SECTIONS[index];
            expect(body.system.map((block: any) => [block.text, block.cache_control])).toEqual([
                ["Rules", EPHEMERAL],
                [MEMORY, EPHEMERAL],
                ["Mist", EPHEMERAL],
            ]);
            const [, ...behind] = HISTORY[index].slice(1);
            expect(body.messages).toEqual([
                { role: "user", content: [text("Start")] },
                { role: "assistant", content: [text("Hi!")] },
                {
                    role: "user",
                    // The system entries become the user's, each a block of its own behind the message in front.
                    content: [
                        text("first"),
                        ...section.map((entry, at) => text(`system: ${entry}`, at === section.length - 1)),
                        text(`system: Current point: Turn ${index + 2}.`),
                    ],
                },
                ...behind.map((entry, at) => ({ role: at % 2 ? "user" : "assistant", content: [text(entry)] })),
            ]);
        }
        const requests = bodies.map(anthropicPieces);
        // One block more than assembly's entries in front of the section: the adapter's opening user turn.
        const ends = sends.map(({ end }) => end + 1);
        expect(requests.map(marked)).toEqual(ends.map((end) => [0, 1, 2, end]));
        expectContinued(requests, ends, sends[0].start + 1);
    });

    it("Anthropic: the cache warmer repeats the request up to the section's end", async () => {
        vi.useFakeTimers();
        const [, , third] = await anthropic(await sendSectionTurns());
        let now = 0;
        const warmed: any[] = [];
        const fetchImpl = (async (_url: string, init: RequestInit) => {
            warmed.push(JSON.parse(init.body as string));
            return new Response(JSON.stringify({ usage: { cache_read_input_tokens: 1 } }));
        }) as typeof fetch;
        const observer = createClaudeObserver({ fetchImpl, now: () => now });
        try {
            observer.register({ url: "https://api.anthropic.com/v1/messages", body: third, headers: {} });
            now += 5 * 60_000;
            await vi.advanceTimersByTimeAsync(20_000);
            expect(warmed).toHaveLength(1);
            expect(warmed[0].system).toEqual(third.system.slice(0, 6));
            expect(warmed[0].system.at(-1)).toEqual({ type: "text", text: UPDATE_2, cache_control: EPHEMERAL });
            // Neither the current point nor the chat is sent again.
            expect(JSON.stringify(warmed[0])).not.toMatch(/Current point|Ben waits|hail/);
        } finally {
            observer.dispose();
        }
    });

    const openRouter = (sends: readonly SectionSend[], providers: Record<string, unknown> = {}) =>
        wireBodies(
            sends,
            {
                preset: { aiModel: "openrouter", openrouterRequestModel: "anthropic/claude-sonnet-4.5" },
                providers,
                secrets: { openrouterKey: "or-key" },
            },
            chat("OK"),
        );

    it("OpenRouter: the same four markers, and every section entry a text block whether marked or not", async () => {
        const sends = await sendSectionTurns({ aiModel: "openrouter" });
        const bodies = await openRouter(sends);
        for (const [index, body] of bodies.entries()) {
            const section = SECTIONS[index];
            const block = (text: unknown, cached = true) => [
                { type: "text", text, ...(cached ? { cache_control: EPHEMERAL } : {}) },
            ];
            expect(body.messages.map(({ role, content }: any) => [role, content])).toEqual([
                ["system", block("Rules")],
                ["system", block(MEMORY)],
                ["system", block("Mist")],
                // An entry the marker has left is the block it was under it.
                ...section.map((text, at) => ["system", block(text, at === section.length - 1)]),
                ["system", `Current point: Turn ${index + 2}.`],
                ...HISTORY[index].map((text, at) => [at % 2 ? "user" : "assistant", text]),
            ]);
            // Only what the route reads is sent: no entry keeps a hint of assembly's.
            expect(body.messages.flatMap((message: any) => Object.keys(message)).sort()).toEqual(
                body.messages.flatMap(() => ["content", "role"]).sort(),
            );
            expect(JSON.stringify(body)).not.toMatch(HINTS);
        }
        const requests = bodies.map(chatPieces);
        expect(requests.map(marked)).toEqual(sends.map(({ end }) => [0, 1, 2, end]));
        expectContinued(
            requests,
            sends.map(({ end }) => end),
        );
    });

    it("OpenRouter: a request-wide marker leaves long-term memory, the lorebook card and the section's end theirs", async () => {
        const sends = await sendSectionTurns({ aiModel: "openrouter" });
        const bodies = await openRouter(sends, {
            applyAdditionalParamsToAll: true,
            additionalParams: [["cache_control", 'json::{"type":"ephemeral"}']],
        });
        for (const [index, body] of bodies.entries()) {
            expect(body.cache_control).toEqual(EPHEMERAL);
            expect(marked(chatPieces(body))).toEqual([1, 2, sends[index].end]);
            expect(JSON.stringify(body).match(/"cache_control"/g)).toHaveLength(4);
        }
    });

    it.each([
        { name: "a template's cache card", options: { template: SECTION_WITH_CACHE_CARD } },
        { name: "no section", options: { section: undefined } },
        { name: "a section behind growing history", options: { template: SECTION_BEFORE_LAST_MESSAGE } },
    ])("OpenRouter: with $name, a marked message alone is a block array", async ({ options }) => {
        const sends = await sendSectionTurns({ aiModel: "openrouter", ...options });
        const bodies = await openRouter(sends);
        for (const [index, body] of bodies.entries()) {
            const { formated } = sends[index];
            expect(formated.some(({ cachePoint }) => cachePoint)).toBe(true);
            expect(
                body.messages.map(({ content }: any) => (typeof content === "string" ? "string" : "blocks")),
            ).toEqual(formated.map(({ cachePoint }) => (cachePoint ? "blocks" : "string")));
            expect(marked(chatPieces(body))).toEqual(
                formated.flatMap(({ cachePoint }, at) => (cachePoint ? [at] : [])),
            );
            expect(JSON.stringify(body)).not.toMatch(HINTS);
        }
    });

    it.each([
        {
            route: "Chat",
            format: LLMFormat.OpenAICompatible,
            messages: (body: any): { role: string; content: unknown }[] => body.messages,
            content: (text: unknown): unknown => text,
            pieces: chatPieces,
        },
        {
            route: "Responses",
            format: LLMFormat.OpenAIResponseAPI,
            messages: (body: any): { role: string; content: unknown }[] => body.input,
            content: (text: unknown, role: string): unknown =>
                role === "assistant"
                    ? [{ type: "output_text", text, annotations: [] }]
                    : [{ type: "input_text", text }],
            pieces: (body: any): Piece[] => body.input.map((item: unknown) => ({ raw: item, marked: false })),
        },
    ])(
        "OpenAI-compatible $route: no marker field, and the same messages up to the last send's section end",
        async ({ format, messages, content, pieces }) => {
            const sends = await sendSectionTurns({ aiModel: "reverse_proxy" });
            const bodies = await wireBodies(
                sends,
                { preset: { aiModel: "reverse_proxy", customAPIFormat: format } },
                format === LLMFormat.OpenAICompatible
                    ? chat("OK")
                    : json({
                          status: "completed",
                          output: [{ type: "message", content: [{ type: "output_text", text: "OK" }] }],
                      }),
            );
            for (const [index, body] of bodies.entries()) {
                const entry = (role: string, text: unknown) => [role, content(text, role)];
                expect(messages(body).map(({ role, content }) => [role, content])).toEqual([
                    entry("system", "Rules"),
                    entry("system", MEMORY),
                    entry("system", "Mist"),
                    ...SECTIONS[index].map((text) => entry("system", text)),
                    entry("system", `Current point: Turn ${index + 2}.`),
                    ...HISTORY[index].map((text, at) => entry(at % 2 ? "user" : "assistant", text)),
                ]);
                expect(JSON.stringify(body)).not.toMatch(MARKERS);
            }
            expectContinued(
                bodies.map(pieces),
                sends.map(({ end }) => end),
            );
        },
    );

    it("Gemini: no marker field, and one system instruction that grows behind the last send's section", async () => {
        const sends = await sendSectionTurns({ aiModel: "gemini-2.5-flash" });
        const bodies = await wireBodies(
            sends,
            { preset: { aiModel: "gemini-2.5-flash" } },
            json({ candidates: [{ content: { parts: [{ text: "OK" }] } }] }),
        );
        const systems: string[] = bodies.map((body) => {
            expect(body.systemInstruction.parts).toHaveLength(1);
            expect(JSON.stringify(body)).not.toMatch(MARKERS);
            return body.systemInstruction.parts[0].text;
        });
        // The adapter joins the leading system entries with a blank line: what a send adds comes behind it.
        const upToSection = (index: number, entries: readonly string[]) =>
            [...sends[index].formated.slice(0, 3).map(({ content }) => content), ...entries].join("\n\n");
        for (const [index, system] of systems.entries()) {
            expect(system).toBe(`${upToSection(index, SECTIONS[index])}\n\nCurrent point: Turn ${index + 2}.`);
            expect(bodies[index].contents.map(({ role, parts }: any) => [role, parts])).toEqual(
                HISTORY[index].map((text, at) => [at % 2 ? "user" : "model", [{ text }]]),
            );
            if (index === 0) continue;
            const before = upToSection(index - 1, SECTIONS[index - 1]);
            // The compacted send alone changes text the last one had sent in its section.
            expect(system.startsWith(`${before}\n\n`)).toBe(index < 4);
            expect(system.startsWith(`${upToSection(index, [])}\n\n`)).toBe(true);
        }
    });

    it("a plugin provider gets the cache points, and none of the hints the server's own adapters read", async () => {
        const [, second] = await sendSectionTurns();
        expect(second.formated.some(({ cacheBlock, cacheYield }) => cacheBlock && !cacheYield)).toBe(true);
        expect(second.formated.some(({ cacheYield }) => cacheYield)).toBe(true);
        const seen: Record<string, unknown>[] = [];
        const { result } = await run({
            settings: { preset: { aiModel: "pluginmodel:::example" } },
            formats: { "pluginmodel:::example": LLMFormat.Plugin },
            arg: { formated: second.formated, bias: {}, useStreaming: false },
            pluginProvider: async (_name, argument) => {
                seen.push(argument);
                return { success: true, content: "OK" };
            },
            upstream: () => chat("unused"),
        });
        expect(result).toMatchObject({ type: "success", result: "OK" });
        const prompt = seen[0].prompt_chat as Record<string, unknown>[];
        expect(prompt).toHaveLength(second.formated.length);
        expect(prompt.flatMap((entry, at) => (entry.cachePoint ? [at] : []))).toEqual([0, 1, 2, second.end]);
        expect(JSON.stringify(prompt)).not.toMatch(/cacheBlock|cacheYield/);
    });

    it("Gemini: behind the first chat message the section joins that user turn, and still only grows at its end", async () => {
        const sends = await sendSectionTurns({ aiModel: "gemini-2.5-flash", template: SECTION_BEHIND_FIXED_HISTORY });
        const bodies = await wireBodies(
            sends,
            { preset: { aiModel: "gemini-2.5-flash" } },
            json({ candidates: [{ content: { parts: [{ text: "OK" }] } }] }),
        );
        // The adapter turns each system entry behind the chat into the user's and joins it to the turn in front.
        const joined = (index: number, entries: readonly string[]) =>
            ["first", ...entries.map((entry) => `system: ${entry}`)].join("\n");
        for (const [index, body] of bodies.entries()) {
            const [, ...behind] = HISTORY[index].slice(1);
            expect(body.contents.map(({ role, parts }: any) => [role, parts])).toEqual([
                ["model", [{ text: "Hi!" }]],
                ["user", [{ text: `${joined(index, SECTIONS[index])}\nsystem: Current point: Turn ${index + 2}.` }]],
                ...behind.map((text, at) => [at % 2 ? "user" : "model", [{ text }]]),
            ]);
            expect(JSON.stringify(body)).not.toMatch(MARKERS);
            if (index === 0) continue;
            const turn: string = body.contents[1].parts[0].text;
            expect(turn.startsWith(`${joined(index - 1, SECTIONS[index - 1])}\n`)).toBe(index < 4);
        }
    });
});
