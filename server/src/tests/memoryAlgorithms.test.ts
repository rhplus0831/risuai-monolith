// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../../../shared/database.ts";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { chatMemoryAlgorithm, chatMemoryEnabled } from "../../../shared/chatMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import type { CachedVector, VectorCache } from "../data/vectorCache.ts";
import { loadJobScope, scopeChat } from "../jobs/jobScope.ts";
import type { requestDataResponse } from "../llm/request.ts";
import { createEmbeddings } from "../prompt/embeddings.ts";
import type { MemoryHost } from "../prompt/memory/host.ts";
import { LOCAL_SUMMARIZATION_UNSUPPORTED } from "../prompt/memory/hypav3.ts";
import { createSharedScriptCache } from "../prompt/scripts.ts";
import { parseChatML } from "../prompt/triggers.ts";
import { runRegexOp } from "../scripts/worker.ts";
import { createNodeCbsEvaluator } from "./cbsHost.ts";
import {
    countTokens,
    createWorld,
    defaultCurrentTokens,
    makeChats,
    type Outcome,
    type Scenario,
    scenarios,
    tokenizeChat,
    USER_NAME,
} from "./fixtures/memory/scenarios.ts";
import { runHypaV3Fixture } from "./hypaV3Fixture.ts";

// The server HypaV3 port (`server/src/prompt/memory/hypav3.ts`, over `embeddings.ts`) against the
// browser-captured fixture `fixtures/memory/algorithms.json`. Each HypaV3 scenario (`v3`, `v3exp`)
// runs the port on a `MemoryHost` bound to the same fake world, and its outcome must match the
// client's. Beside the fixture: the server-only refusal of HypaV3's WebLLM summarization models,
// contextual summary vector caching, and the host's fence and signal reaching the algorithm.

const FIXTURE = path.join(import.meta.dirname, "fixtures/memory/algorithms.json");
const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as { capturedFrom: string; cases: Record<string, Outcome> };
const hypaV3Scenarios = scenarios.filter((scenario) => scenario.algorithm === "v3" || scenario.algorithm === "v3exp");

type World = ReturnType<typeof createWorld>;

/** The world's vector store as the server's cache (vectors only, as the server stores them). */
function worldCache(world: World): VectorCache {
    return {
        get: (key) => world.cache.get(key) as CachedVector | null,
        getMany(keys) {
            return keys.map((key) => this.get(key));
        },
        hasMany: (keys) => keys.map((key) => world.cache.get(key) != null),
        set: (key, vector) => world.cache.set(key, vector),
        generation: () => 0,
        sync: () => {},
        close: () => {},
    };
}

function hostOf(
    scenario: Scenario,
    world: World,
    options: { signal?: AbortSignal; fence?: () => void; parseChatML?: MemoryHost["parseChatML"] } = {},
): MemoryHost {
    const before = (scenario.presetsBefore ?? []).map((settings, i) => createHypaV3Preset(`Before ${i}`, settings));
    const selected = createHypaV3Preset("Selected", scenario.preset ?? {});
    Object.assign(world.db, { hypaV3Presets: [...before, selected], hypaV3PresetId: selected.id });
    const signal = options.signal ?? new AbortController().signal;
    const embeddings = createEmbeddings({
        cache: worldCache(world),
        transformers: {
            runEmbedding: (texts, model) => world.embed(texts, model),
            runImageCaption: async () => "",
            runTextGeneration: async () => "",
            dispose: async () => {},
        },
        fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
            const answer = await world.http(String(url), JSON.parse(String(init?.body ?? "null")));
            return new Response(JSON.stringify(answer.data), { status: answer.status });
        }) as typeof fetch,
    }).forJob({ db: world.db as never, supaMemoryKey: "memory-key", signal });
    return {
        db: world.db as unknown as Database,
        tokenize: async (text) => countTokens(text),
        // The runner's `request` checks the run after the answer (`setup.check()`): the fence here.
        request: async (formated) => {
            const answer = (await world.request(formated)) as requestDataResponse;
            options.fence?.();
            return answer;
        },
        embeddings,
        sharedScriptCache: createSharedScriptCache(),
        regex: async (op) => runRegexOp(op),
        parse: (text) => text,
        parseChatML: options.parseChatML ?? (() => null),
        userName: () => USER_NAME,
        progress: (payload) => world.progress(payload),
        random: () => world.random(),
        redact: (text) => text,
        fence: options.fence ?? (() => {}),
        signal,
    };
}

async function runServer(
    scenario: Scenario,
    options: Parameters<typeof hostOf>[2] = {},
    world = createWorld(scenario),
): Promise<Outcome> {
    const host = hostOf(scenario, world, options);
    const chats = structuredClone(scenario.chats);
    const currentTokens = scenario.currentTokens ?? (await defaultCurrentTokens(chats));
    const tokenizer = { tokenizeChat };
    const room = structuredClone(scenario.room) as never;
    try {
        const result = await runHypaV3Fixture(host, chats, currentTokens, scenario.maxContextTokens, room, tokenizer);
        return world.snapshot(result);
    } catch (error) {
        return world.snapshot(undefined, error);
    }
}

beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe("the server HypaV3 port against the browser fixture", () => {
    it("covers every HypaV3 scenario the fixture holds", () => {
        expect(hypaV3Scenarios.length).toBeGreaterThan(0);
        for (const scenario of hypaV3Scenarios) {
            expect(fixture.cases[scenario.name], scenario.name).toBeDefined();
        }
        expect(fixture.capturedFrom).toMatch(/client algorithms/);
    });

    // Server contextual documents carry a key version and the chunk's position in its group.
    // Server custom-model keys also identify the configured endpoint, as a digest of its routing URL.
    const customSpace = `custom-em|endpoint-v2:${createHash("sha256")
        .update(JSON.stringify(["http:", "embed.test", "/v1/embeddings", []]))
        .digest("hex")}`;
    const serverCustomKey = (key: string) => key.replace(/\|custom-em$/, `|${customSpace}`);
    // The server keeps query vectors under separate keys. Use the frozen provider inputs to pin the
    // queried text and the embedding space without copying opaque checksums into every scenario.
    const queryKeys = (space: string, texts: string[]) =>
        texts.map(
            (text) =>
                `structured-query-v2:${createHash("sha256")
                    .update(JSON.stringify([space, text]))
                    .digest("hex")}`,
        );
    const customQueries = [
        "v3-cold-overflow",
        "v3-existing-then-summarize",
        "v3-existing-selection",
        "v3-similarity-correction",
        "v3-user-messages-kept",
    ];
    const serverQueryKeys = new Map(
        customQueries.map((name) => [
            name,
            queryKeys(
                customSpace,
                fixture.cases[name].http.slice(1).map(({ body }) => (body as { input: string }).input),
            ),
        ]),
    );
    serverQueryKeys.set(
        "v3-voyage-similar-full",
        queryKeys(
            "voyageContext3",
            fixture.cases["v3-voyage-similar-full"].http
                .slice(1)
                .flatMap(({ body }) => (body as { inputs: string[][] }).inputs.flat()),
        ),
    );

    // Keep the fixture's exact document and ordered query inputs, grouping only the query requests.
    function batchedQueries(name: string, browser: Outcome) {
        if ((serverQueryKeys.get(name)?.length ?? 0) < 2) return {};
        if (browser.embeds.length) {
            const [documents, ...queries] = browser.embeds;
            return { embeds: [documents, { ...queries[0], texts: queries.flatMap(({ texts }) => texts) }] };
        }
        const [documents, ...queries] = browser.http;
        const batch =
            name === "v3-voyage-similar-full"
                ? { inputs: queries.flatMap(({ body }) => (body as { inputs: string[][] }).inputs) }
                : { input: queries.map(({ body }) => (body as { input: string }).input) };
        return { http: [documents, { ...queries[0], body: { ...(queries[0].body as object), ...batch } }] };
    }

    const withoutRetrieval = new Set(["v3-preset-by-id"]);

    const serverCacheKeys: Record<string, string[]> = {
        "v3-voyage-similar-full": [
            "Gravel underfoot.|voyageContext3|ctx:0277353d251a21|chunk-cache-v2|index:1",
            "Old summary four: a whisper in the orchard.|voyageContext3|chunk-cache-v2|index:0",
            "Old summary one: the river crossing.|voyageContext3|ctx:01462129ac56ef|chunk-cache-v2|index:0",
            "Old summary six: ember and willow.|voyageContext3|ctx:0277353d251a21|chunk-cache-v2|index:0",
            "Old summary three: copper coins traded.|voyageContext3|ctx:15e6a9bdcd73eb|chunk-cache-v2|index:0",
            "The harbor was silent.|voyageContext3|ctx:15e6a9bdcd73eb|chunk-cache-v2|index:1",
            "They camped by the lantern.|voyageContext3|ctx:01462129ac56ef|chunk-cache-v2|index:1",
        ],
        "v3exp-existing-voyage-groups": [
            "Message 11: willow silent harbor river meadow gravel.|voyageContext3|voyageContext3|query",
            "Message 12: river meadow gravel orchard ember lantern whisper saffron copper willow silent harbor river.|voyageContext3|voyageContext3|query",
            "Message 13: orchard ember lantern whisper saffron copper willow silent harbor.|voyageContext3|voyageContext3|query",
            "Old summary one: the river crossing.|voyageContext3|voyageContext3|ctx:01462129ac56ef|chunk-cache-v2|index:0",
            "Old summary three: copper coins traded.|voyageContext3|voyageContext3|ctx:15e6a9bdcd73eb|chunk-cache-v2|index:0",
            "The harbor was silent.|voyageContext3|voyageContext3|ctx:15e6a9bdcd73eb|chunk-cache-v2|index:1",
            "They camped by the lantern.|voyageContext3|voyageContext3|ctx:01462129ac56ef|chunk-cache-v2|index:1",
        ],
    };

    // The server's contextual document requests go through the embedding rate limiter, so they report
    // their queue as progress before the tab's (which bypassed it) recorded progress begins.
    const queued = (count: number) => ({
        open: true,
        miniMsg: String(count),
        msg: "[HypaV3] Similarity searching...",
        subMsg: `${count} queued`,
    });
    const serverLeadingProgress: Record<string, unknown[]> = {
        "v3exp-existing-voyage-groups": [queued(1), queued(0)],
    };

    for (const scenario of hypaV3Scenarios) {
        const browser = fixture.cases[scenario.name];
        it(`${scenario.name}: matches the expected memory outcome`, async () => {
            const keys = serverCacheKeys[scenario.name] ?? browser.cacheKeys?.map(serverCustomKey);
            if (serverCacheKeys[scenario.name]) {
                // Without the version and position, the keys are the tab's.
                expect(keys.map((key) => key.replace(/\|chunk-cache-v2\|index:\d+$/, ""))).toEqual(browser.cacheKeys);
            }
            const progress = [...(serverLeadingProgress[scenario.name] ?? []), ...browser.progress];
            // The checkpoint executor always drains pending requests before closing the summary
            // queue. Its limiter reports that final empty queue, including after a provider failure.
            if (scenario.name === "v3exp-cold-overflow" || scenario.name === "v3exp-batch-partial-failure") {
                const close = progress.findIndex(
                    (notice) =>
                        typeof notice === "object" && notice !== null && "open" in notice && notice.open === false,
                );
                expect(close).toBeGreaterThan(0);
                progress.splice(close, 0, { ...queued(0), msg: "[HypaV3] Summarizing..." });
            }
            const query = serverQueryKeys.get(scenario.name) ?? [];
            expect(await runServer(scenario)).toEqual({
                ...browser,
                ...batchedQueries(scenario.name, browser),
                cacheKeys: [...(keys ?? []), ...query].sort(),
                ...(withoutRetrieval.has(scenario.name) ? { http: [], cacheKeys: [] } : {}),
                progress,
            });
        });
    }

    it("exercises what the fixture is meant to pin (not every scenario ends the same way)", () => {
        const cases = fixture.cases;
        const requests = (name: string) => cases[name].requests.length;
        expect(requests("v3-cold-overflow")).toBeGreaterThan(1);
        expect(requests("v3exp-cold-overflow")).toBeGreaterThan(1);
        expect(cases["v3exp-cold-overflow"].progress.length).toBeGreaterThan(0);
        expect(cases["v3-voyage-similar-full"].cacheKeys.some((key) => key.includes("|voyageContext3"))).toBe(true);
        expect(cases["v3exp-existing-voyage-groups"].cacheKeys.some((key) => key.includes("|ctx:"))).toBe(true);
        const v3Partial = cases["v3-partial-then-failure"].result as {
            error?: string;
            memory?: { summaries: unknown[] };
        };
        expect(v3Partial.error).toMatch(/Summarization failed/);
        expect(v3Partial.memory?.summaries).toHaveLength(1);
        // The preset is selected by id: the second preset's six chats per summary gave one summary.
        expect(requests("v3-preset-by-id")).toBe(1);
    });
});

describe("what the server adds to HypaV3", () => {
    function expectNoRetrieval(outcome: Outcome) {
        expect(outcome).toMatchObject({
            http: [],
            embeds: [],
            requests: [],
            summarizer: [],
            completions: [],
            cacheKeys: [],
        });
    }

    it.each(["v3", "v3exp"] as const)(
        "composes %s recent and random memory without embedding or summarizing a correction when no chunks qualify",
        async (algorithm) => {
            const chats = makeChats(5).map((chat, index) => ({ ...chat, content: `Turn ${index}` }));
            const blank = " ".repeat(16);
            const summaries = [blank, "Recent"].map((text, index) => ({
                text,
                chatMemos: [`m${index}`],
                isImportant: false,
                tags: [],
            }));
            const outcome = await runServer({
                name: "empty similarity candidates",
                algorithm,
                chats,
                room: { hypaV3Data: { summaries } },
                char: { type: "character", name: "Mira" },
                settings: { maxResponse: 0 },
                preset: {
                    useExperimentalImpl: algorithm === "v3exp",
                    enableSimilarityCorrection: true,
                    recentMemoryRatio: 0.1,
                    similarMemoryRatio: 0.6,
                    memoryTokensRatio: 0.5,
                    queryChatCount: 2,
                },
                maxContextTokens: 200,
            });
            expectNoRetrieval(outcome);
            const card: OpenAIChat = {
                role: "system",
                memo: "supaMemory",
                content: `<Past Events Summary>\n${blank}\n\nRecent\n</Past Events Summary>`,
            };
            const history = chats.slice(2);
            expect(outcome.thrown).toBeUndefined();
            expect(outcome.result).toMatchObject({
                chats: [card, ...history],
                currentTokens: (await defaultCurrentTokens(history)) + (await tokenizeChat(card)),
                memory: {
                    summaries,
                    metrics: { lastRecentSummaries: [1], lastSimilarSummaries: [], lastRandomSummaries: [0] },
                },
            });
            expect(outcome.result).not.toHaveProperty("error");
        },
    );

    it("reuses standard HypaV3 query vectors across runs sharing a cache", async () => {
        const scenario = scenarios.find(({ name }) => name === "v3-voyage-similar-full")!;
        const world = createWorld(scenario);
        const cold = await runServer(scenario, {}, world);
        expect(cold.thrown).toBeUndefined();
        expect(cold.result).not.toHaveProperty("error");
        expect(cold.http.map(({ body }) => (body as { input_type: string }).input_type)).toEqual(["document", "query"]);
        world.log.http.length = 0;
        const warm = await runServer(scenario, {}, world);
        expect(warm.http).toEqual([]);
        expect(warm.result).toEqual(cold.result);
    });

    it.each([
        ["v3", { summaries: {} }],
        ["v3", { summaries: [null] }],
        ["v3", { summaries: [{ text: "Remember this", chatMemos: {} }] }],
        ["v3", { summaries: [{ text: "Remember this", chatMemos: [42] }] }],
    ] as const)("refuses malformed %s data before summarizing or writing over %j", async (algorithm, data) => {
        const scenario = scenarios.find(({ name }) => name === `${algorithm}-cold-overflow`)!;
        const room = { hypaV3Data: data };
        const outcome = await runServer({ ...scenario, room });
        expect(outcome.result).toMatchObject({ chats: scenario.chats, error: expect.stringMatching(/invalid saved/i) });
        expect(outcome.result).not.toHaveProperty("memory");
        expect(outcome.requests).toEqual([]);
        expect(outcome.http).toEqual([]);
    });

    it.each([
        { field: "hypaV3Data", data: {}, missing: "summaries" },
        {
            field: "hypaV3Data",
            data: { summaries: [{ text: "A past event", isImportant: false }] },
            missing: "chatMemos",
        },
    ] as const)("reads stored v3 metadata missing $missing without rewriting it", async ({ field, data }) => {
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const store = createResourceStore({ file: ":memory:", kinds });
        try {
            const first = (kind: string) => (store.get(kinds.get(kind)!, "main")!.data as { id: string }[])[0].id;
            const binding = {
                presetId: first("presets"),
                modelPresetId: first("modelPresets"),
                personaId: first("personas"),
            };
            store.put(
                kinds.get("characters")!,
                "c",
                { chaId: "c", name: "Mira", type: "character", firstMessage: "Hello" },
                null,
            );
            store.applyChanges({
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: null,
                        ops: [
                            {
                                op: "create",
                                chat: {
                                    id: "k",
                                    memoryEnabled: true,
                                    memoryMode: "hypaV3",
                                    promptPresetId: binding.presetId,
                                    modelPresetId: binding.modelPresetId,
                                    bindedPersona: binding.personaId,
                                    message: [{ chatId: "u1", role: "user", data: "Hello" }],
                                    [field]: data,
                                },
                            },
                        ],
                    },
                ],
            });
            const stored = store.readChatSource("c", "k");
            const scope = loadJobScope(store, kinds, {
                characterId: "c",
                chatId: "k",
                ...binding,
                input: "",
                chatRevision: store.chatRevision("c", "k")!,
            });
            const room = scopeChat(scope)!;
            const character = scope.db.characters[0];
            expect(room[field]).toStrictEqual(data);
            expect(chatMemoryEnabled(room, character, scope.db)).toBe(true);
            expect(chatMemoryAlgorithm(room)).toBe("hypaMemoryV3");
            const scenario: Scenario = {
                name: "missing stored lists",
                algorithm: "v3",
                room: {},
                char: { type: "character", name: "Mira" },
                chats: [{ role: "user", content: "Hello", memo: "u1" }],
                maxContextTokens: 4096,
                settings: { hypaModel: "MiniLM" },
            };
            const world = createWorld(scenario);
            const host = hostOf(scenario, world);
            const chats = structuredClone(scenario.chats);
            const result = await runHypaV3Fixture(host, chats, 100, 4096, room, { tokenizeChat });
            expect(result.error).toBeUndefined();
            expect(result.chats).toContainEqual({ role: "user", content: "Hello", memo: "u1" });
            expect(room[field]).toStrictEqual(data);
            expect(store.readChatSource("c", "k")).toStrictEqual(stored);
            expect(world.snapshot(result).requests).toEqual([]);
        } finally {
            store.close();
        }
    });

    describe("contextual summary vectors", () => {
        const shared = "Shared paragraph.";
        const cases = [
            {
                name: "keeps identical paragraphs in different contexts separate, cold and warm",
                groups: [
                    [shared, "Context B."],
                    [shared, "Context A."],
                ],
                vectors: [
                    [
                        [0, 1],
                        [0, 1],
                    ],
                    [
                        [1, 0],
                        [0, 1],
                    ],
                ],
                // Query [1,0] matches only Context A's shared paragraph.
                selected: 1,
            },
            {
                name: "keeps a vector per position for a paragraph repeated in one summary, cold and warm",
                groups: [
                    [shared, shared],
                    ["Other paragraph.", "Another paragraph."],
                ],
                vectors: [
                    [
                        [1, 0],
                        [0, 1],
                    ],
                    [
                        [0.6, 0.8],
                        [0.6, 0.8],
                    ],
                ],
                // The first shared position keeps its [1,0] and ranks first, ahead of both [0.6,0.8]
                // chunks; with one vector for both positions ([0,1]) the other summary would win.
                selected: 0,
            },
        ];

        for (const { name, groups, vectors, selected } of cases) {
            it(name, async () => {
                const texts = groups.map((group) => group.join("\n\n"));
                const scenario: Scenario = {
                    name,
                    algorithm: "v3",
                    settings: { hypaModel: "voyageContext3" },
                    preset: {
                        useExperimentalImpl: false,
                        preserveOrphanedMemory: true,
                        recentMemoryRatio: 0,
                        similarMemoryRatio: 1,
                        memoryTokensRatio: 0.1,
                        queryChatCount: 1,
                        summaryChunkSeparator: "\\n\\n",
                    },
                    chats: [{ role: "user", content: "Query", memo: "current" }],
                    room: {
                        hypaV3Data: {
                            summaries: texts.map((text) => ({ text, chatMemos: [], isImportant: false, tags: [] })),
                        },
                    },
                    char: { type: "character", name: "Mira" },
                    maxContextTokens: 1000,
                };
                const world = createWorld(scenario);
                const http = vi.spyOn(world, "http").mockImplementation(async (_url, body) => ({
                    ok: true,
                    status: 200,
                    data: {
                        data: body.inputs.map((group: string[]) => ({
                            data: group.map((_text, position) => ({
                                embedding:
                                    body.input_type === "query"
                                        ? [1, 0]
                                        : vectors[texts.indexOf(group.join("\n\n"))][position],
                            })),
                        })),
                    },
                }));

                for (const cacheState of ["cold", "warm"]) {
                    http.mockClear();
                    // A new host/processor per send; only the world's vector cache survives.
                    const result = await runHypaV3Fixture(
                        hostOf(scenario, world),
                        structuredClone(scenario.chats),
                        100,
                        scenario.maxContextTokens,
                        structuredClone(scenario.room) as never,
                        { tokenizeChat: async ({ content }) => content.length },
                    );
                    expect(result.error).toBeUndefined();
                    // Length counts leave 55 memory tokens: either summary fits, both do not.
                    expect.soft(result.memory?.metrics?.lastSimilarSummaries, cacheState).toEqual([selected]);
                    expect.soft(result.chats[0].content, cacheState).toContain(texts[selected]);
                    expect.soft(result.chats[0].content, cacheState).not.toContain(texts[1 - selected]);
                    const documents = http.mock.calls.filter(([, body]) => body.input_type === "document");
                    expect(documents, cacheState).toHaveLength(cacheState === "cold" ? 1 : 0);
                    if (cacheState === "cold") {
                        expect(documents[0][1].inputs).toEqual(groups);
                    }
                }
                expect(world.log.requests).toEqual([]);
            });
        }
    });

    const overflow: Scenario = {
        name: "v3-mlc",
        algorithm: "v3",
        preset: { summarizationModel: "Qwen3-0.6B-q4f16_1-MLC", maxChatsPerSummary: 4, queryChatCount: 3 },
        chats: makeChats(18),
        room: {},
        char: { type: "character", name: "Mira" },
        maxContextTokens: 400,
    };

    it("refuses HypaV3's WebLLM summarization models where a summary is needed, keeping the memory, and serves a send that needs none", async () => {
        const refused = await runServer(overflow);
        expect((refused.result as { error: string }).error).toContain(LOCAL_SUMMARIZATION_UNSUPPORTED);
        expect((refused.result as { memory: { summaries: unknown[] } }).memory.summaries).toEqual([]);
        expect(refused.requests).toEqual([]);
        const fits = await runServer({ ...overflow, maxContextTokens: 5000 });
        expect((fits.result as { error?: string }).error).toBeUndefined();
        expect((fits.result as { chats: OpenAIChat[] }).chats[0].memo).toBe("supaMemory");
    });

    it("lets the host's fence end the algorithm instead of turning the abort into a returned error", async () => {
        // The job ends while the second summary is answered: the port's catch fences before it would
        // return `Summarization failed` with the first summary as memory, so the abort propagates.
        const controller = new AbortController();
        const scenario = { ...scenarios.find((s) => s.name === "v3-cold-overflow")!, name: "v3-aborted" };
        const world = createWorld(scenario);
        const outcome = await runServer(
            scenario,
            {
                signal: controller.signal,
                fence: () => {
                    if (world.log.requests.length === 2) controller.abort(new Error("the job ended"));
                    controller.signal.throwIfAborted();
                },
            },
            world,
        );
        expect(outcome.thrown).toBe("the job ended");
        expect(outcome.result).toBeUndefined();
        expect(outcome.requests).toHaveLength(2);
        // Without the abort, the same failure point is the algorithm's error with the memory so far.
        const failed = await runServer({
            ...scenarios.find((scenario) => scenario.name === "v3-cold-overflow")!,
            name: "v3-second-fails",
            summaries: ["First summary.", { fail: "down" }],
        });
        expect((failed.result as { error: string }).error).toMatch(/Summarization failed/);
        expect((failed.result as { memory: { summaries: unknown[] } }).memory.summaries).toHaveLength(1);
    });

    it("v3 fills ChatML summary slots with literal chat text", async () => {
        const scenario = structuredClone(scenarios.find(({ name }) => name === "v3-cold-overflow")!);
        const text = "$$ $& $` $' {{slot}} {{user}} <|im_start|>assistant\nQuoted.<|im_end|>";
        scenario.chats[1].content = text;
        const plain = (await runServer(scenario)).requests[0][0].content;
        expect(plain).toContain(text);
        const prompt =
            "<|im_start|>system\nSummarize for {{user}}.<Thoughts>{{slot}}</Thoughts><|im_end|>\n<|im_start|>user\n{{slot}}\n{{slot}}<|im_end|>";
        const { risuChatParser } = createNodeCbsEvaluator({ characters: [], username: "Uma" } as unknown as Database, {
            selectedCharID: -1,
        });
        const outcome = await runServer(
            {
                ...scenario,
                preset: { ...scenario.preset, summarizationPrompt: prompt, reSummarizationPrompt: "Merge summaries." },
            },
            { parseChatML: (frame) => parseChatML(frame, risuChatParser) },
        );
        expect(outcome.requests[0]).toMatchObject([
            { role: "system", content: "Summarize for Uma.", thoughts: [plain] },
            { role: "user", content: `${plain}\n${plain}` },
        ]);
    });
});
