// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat, Database } from "../../../shared/database.ts";
import { eligibleHistory } from "../../../shared/eligibleHistory.ts";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { chatMemoryAlgorithm, chatMemoryEnabled } from "../../../shared/chatMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { normalizeMemoryTranslateMedia } from "../data/normalize/memoryTranslateMedia.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import type { CachedVector, VectorCache } from "../data/vectorCache.ts";
import { loadJobScope, scopeChat } from "../jobs/jobScope.ts";
import type { requestDataResponse } from "../llm/request.ts";
import { createEmbeddings } from "../prompt/embeddings.ts";
import { hanuraiMemory } from "../prompt/memory/hanurai.ts";
import type { MemoryHost } from "../prompt/memory/host.ts";
import { hypaMemoryV2 } from "../prompt/memory/hypav2.ts";
import { LOCAL_SUMMARIZATION_UNSUPPORTED } from "../prompt/memory/hypav3.ts";
import { supaMemory } from "../prompt/memory/supaMemory.ts";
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
    TOO_MUCH_TOKEN,
    tokenizeChat,
    USER_NAME,
} from "./fixtures/memory/scenarios.ts";
import { runHypaV3Fixture } from "./hypaV3Fixture.ts";

// The server memory ports (`server/src/prompt/memory/*`, over `embeddings.ts`) against the
// browser-captured fixture `fixtures/memory/algorithms.json`, which
// `src/ts/process/memory/memoryOracle.test.ts` records from the flag-off client code and verifies on
// every run. Each scenario runs the port on a `MemoryHost` bound to the same fake world (the token
// counts, vectors, canned answers, random sequence, and vector store the client mocks are bound to),
// and its outcome must equal the client's: the result or the thrown message, the ordered summary
// requests, summarizer inputs, completions bodies, embedding requests, local model runs, cache keys
// written, progress payloads, and alerts. Expectations below account for intentional server
// differences (the `hanurai-plain` and `hanurai-split-paragraphs` cases were
// hand-edited on 2026-10-17 for the corrected Hanurai prefix and duplicate check; see the fixture
// README). Beside the fixture: the server-only refusal of HypaV3's WebLLM summarization models, and
// the host's fence and signal reaching the algorithms.

const FIXTURE = path.join(import.meta.dirname, "fixtures/memory/algorithms.json");
const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as { capturedFrom: string; cases: Record<string, Outcome> };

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
            runSummarizer: async () => "",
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
        completions: (body) => world.completions(body),
        summarizer: (text) => world.summarizer(text),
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
    const char = { ...scenario.char } as never;
    try {
        let result: unknown;
        switch (scenario.algorithm) {
            case "supa":
            case "hyper":
                result = await supaMemory(
                    host,
                    chats,
                    currentTokens,
                    scenario.maxContextTokens,
                    room,
                    char,
                    tokenizer,
                    {
                        asHyper: scenario.algorithm === "hyper",
                    },
                );
                break;
            case "v2":
                result = await hypaMemoryV2(
                    host,
                    chats,
                    currentTokens,
                    scenario.maxContextTokens,
                    room,
                    char,
                    tokenizer,
                );
                break;
            case "v3":
            case "v3exp":
                result = await runHypaV3Fixture(host, chats, currentTokens, scenario.maxContextTokens, room, tokenizer);
                break;
            case "hanurai": {
                const answer = await hanuraiMemory(host, chats, {
                    currentTokens,
                    maxContextTokens: scenario.maxContextTokens,
                    tokenizer,
                    tooMuchToken: TOO_MUCH_TOKEN,
                });
                // The client alerts and returns false where the port returns the alert's text.
                if ("alert" in answer) {
                    world.alert(answer.alert);
                    result = false;
                } else {
                    result = answer;
                }
                break;
            }
        }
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

describe("the server ports against the browser fixture", () => {
    it("covers every scenario the fixture holds", () => {
        expect(Object.keys(fixture.cases).sort()).toEqual(scenarios.map((scenario) => scenario.name).sort());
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
        "hyper-existing-data",
        "v3-cold-overflow",
        "v3-existing-then-summarize",
        "v3-existing-selection",
        "v3-similarity-correction",
        "v3-user-messages-kept",
        "hanurai-split-paragraphs",
        "hanurai-exhaustion",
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
        "hanurai-plain",
        queryKeys(
            "MiniLM",
            fixture.cases["hanurai-plain"].embeds.slice(1).flatMap(({ texts }) => texts),
        ),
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

    // These runs have no candidates. The two V2 runs render every detail in the main summary,
    // so the detail slot is empty and only the smaller card's token cost changes.
    const repeatedV2Details = new Set(["v2-cold-overflow", "v2-existing-with-orphan"]);
    const withoutRetrieval = new Set(["v2-fits", "v3-preset-by-id", ...repeatedV2Details]);
    function withoutRepeatedDetails(result: { currentTokens: number; chats: OpenAIChat[] }) {
        const [card, ...history] = result.chats;
        const content = card.content.replace(
            /<Past Events Details>[\s\S]*$/,
            "<Past Events Details></Past Events Details>",
        );
        return {
            ...result,
            chats: [{ ...card, content }, ...history],
            currentTokens: result.currentTokens - countTokens(card.content) + countTokens(content),
        };
    }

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

    // The server marks a stored memory cursor missing from the history, which the browser's result
    // never carried, so an OOC preview can tell it from other memory errors.
    const serverCursorMissing = new Set(["supa-id-not-found", "hyper-id-not-found"]);

    for (const scenario of scenarios) {
        const browser = fixture.cases[scenario.name];
        // The frozen client skipped failed windows. The server retries them before moving coverage.
        if (scenario.name === "v2-repeated-failure") {
            it(`${scenario.name}: the port stops after three tries on the same window`, async () => {
                const [request] = browser.requests;
                expect(await runServer(scenario)).toEqual({
                    ...browser,
                    requests: [request, request, request],
                    result: {
                        ...(browser.result as object),
                        error: "[HypaV2] Summarization failed multiple times. Aborting to prevent infinite loop.",
                    },
                });
            });
            continue;
        }
        if (scenario.name === "hyper-plain-data-ignored") {
            it("preserves plain SupaMemory and refuses legacy Hypa before summarization", async () => {
                const world = createWorld(scenario);
                const room = structuredClone(scenario.room) as unknown as Chat;
                const before = structuredClone(room);
                const result = await supaMemory(
                    hostOf(scenario, world),
                    structuredClone(scenario.chats),
                    scenario.currentTokens ?? (await defaultCurrentTokens(scenario.chats)),
                    scenario.maxContextTokens,
                    room,
                    scenario.char as never,
                    { tokenizeChat },
                    { asHyper: true },
                );
                expect(result.error).toContain("Existing SupaMemory text is preserved");
                expect(result.memory).toBeUndefined();
                expect(room).toEqual(before);
                expect(world.snapshot(result).requests).toEqual([]);
                const fresh = await runServer({ ...scenario, room: { ...scenario.room, supaMemoryData: "" } });
                expect((fresh.result as { memory: string }).memory).toMatch(/^hypa:/);
                expect(fresh.requests.length).toBeGreaterThan(0);
            });
            continue;
        }
        if (scenario.name === "v2-one-failure-then-success") {
            it(`${scenario.name}: the port records the same window after recovery`, async () => {
                const recovered = await runServer({ ...scenario, summaries: scenario.summaries?.slice(1) });
                expect(await runServer(scenario)).toEqual({
                    ...recovered,
                    requests: [browser.requests[0], ...recovered.requests],
                });
            });
            continue;
        }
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
                ...(repeatedV2Details.has(scenario.name)
                    ? {
                          result: withoutRepeatedDetails(
                              browser.result as { currentTokens: number; chats: OpenAIChat[] },
                          ),
                      }
                    : {}),
                progress,
                ...(serverCursorMissing.has(scenario.name)
                    ? { result: { ...(browser.result as object), cursorMissing: true } }
                    : {}),
            });
        });
    }

    it("exercises what the fixture is meant to pin (not every scenario ends the same way)", () => {
        const cases = fixture.cases;
        const requests = (name: string) => cases[name].requests.length;
        // Summaries were requested, written, and persisted.
        expect(requests("supa-cold-overflow")).toBeGreaterThan(0);
        expect(typeof (cases["supa-cold-overflow"].result as { memory?: unknown }).memory).toBe("string");
        expect(requests("hyper-cold-overflow")).toBeGreaterThan(0);
        expect(requests("v2-cold-overflow")).toBeGreaterThan(0);
        expect(requests("v3-cold-overflow")).toBeGreaterThan(1);
        expect(requests("v3exp-cold-overflow")).toBeGreaterThan(1);
        expect(cases["v3exp-cold-overflow"].progress.length).toBeGreaterThan(0);
        // The provider paths: completions, the local summarizer, embeddings over HTTP and the local model.
        expect(cases["supa-instruct-completions"].completions).toHaveLength(1);
        expect(cases["supa-distilbart"].summarizer).toHaveLength(1);
        expect(cases["hyper-existing-data"].http.length).toBeGreaterThan(0);
        expect(cases["hanurai-plain"].embeds.length).toBeGreaterThan(0);
        expect(cases["v3-voyage-similar-full"].cacheKeys.some((key) => key.includes("|voyageContext3"))).toBe(true);
        expect(cases["v3exp-existing-voyage-groups"].cacheKeys.some((key) => key.includes("|ctx:"))).toBe(true);
        // The error paths, with and without a returned memory.
        const v3Partial = cases["v3-partial-then-failure"].result as {
            error?: string;
            memory?: { summaries: unknown[] };
        };
        expect(v3Partial.error).toMatch(/Summarization failed/);
        expect(v3Partial.memory?.summaries).toHaveLength(1);
        expect((cases["v2-repeated-failure"].result as { error?: string; memory?: unknown }).memory).toBeUndefined();
        expect((cases["supa-summary-fails"].result as { error?: string }).error).toMatch(/^SupaMemory: HTTP: /);
        expect((cases["supa-distilbart-fails"].result as { error?: string }).error).toMatch(
            /^SupaMemory: Summarizer: /,
        );
        expect(cases["hanurai-exhaustion"].result).toBe(false);
        expect(cases["hanurai-exhaustion"].alerts).toEqual([expect.stringContaining(TOO_MUCH_TOKEN)]);
        // The preset is selected by id: the second preset's six chats per summary gave one summary.
        expect(requests("v3-preset-by-id")).toBe(1);
    });
});

describe("what the server adds to the algorithms", () => {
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

    describe.each(["supa", "hyper", "v2"])("%s saved summary model", (algorithm) => {
        const scenario = scenarios.find(({ name }) => name === `${algorithm}-cold-overflow`)!;

        it.each(["curie", "davinci", "unknown"])(
            "loads %s and asks for a new model before making a summary request",
            async (supaModelType) => {
                const settings = normalizeMemoryTranslateMedia({
                    supaModelType,
                    hypav2: algorithm === "v2",
                    hypaMemory: algorithm === "hyper",
                });
                expect(settings.supaModelType).toBe(supaModelType);
                const outcome = await runServer({ ...scenario, settings });
                expectNoRetrieval(outcome);
                expect(outcome.result).toMatchObject({
                    error: "The saved SupaMemory model is unsupported. Choose a different model in Settings > Memory.",
                    chats: scenario.chats,
                });
                expect(outcome.result).not.toHaveProperty("memory");
                expect(outcome.result).not.toHaveProperty("lastId");
            },
        );
    });

    it.each(["supa-existing-fits-after-drop", "hyper-existing-fits", "v2-fits"])(
        "%s still works with an unsupported model when no new summary is needed",
        async (name) => {
            const scenario = scenarios.find((scenario) => scenario.name === name)!;
            const settings = { ...scenario.settings, supaModelType: "curie" };
            expect(await runServer({ ...scenario, settings })).toEqual(await runServer(scenario));
        },
    );

    it("assembles the HypaV2 memory card with zero retrieval calls when every detail is already rendered", async () => {
        const chats = makeChats(4);
        const memory = {
            lastMainChunkID: 1,
            mainChunks: [{ id: 1, text: "Main paragraph.", chatMemos: ["m0"], lastChatMemo: "m0" }],
            chunks: [{ mainChunkID: 1, text: " Main paragraph. " }],
        };
        const outcome = await runServer({
            name: "details already rendered",
            algorithm: "v2",
            chats,
            room: { hypaV2Data: memory },
            char: { type: "character", name: "Mira" },
            settings: { maxResponse: 0, hypaAllocatedTokens: 40 },
            maxContextTokens: 500,
        });
        expectNoRetrieval(outcome);
        const card: OpenAIChat = {
            role: "system",
            memo: "supaMemory",
            content:
                "<Past Events Summary>\n\nMain paragraph.</Past Events Summary>\n<Past Events Details></Past Events Details>",
        };
        expect(outcome.result).toEqual({
            chats: [card, ...chats.slice(1)],
            currentTokens: (await defaultCurrentTokens(chats.slice(1))) + (await tokenizeChat(card)),
            memory,
        });
    });

    it("embeds HypaV2 details unless they exactly match a rendered main paragraph and preserves stored detail text", async () => {
        const selected = "  First paragraph. \n\n  Kept paragraph. ";
        const chunks = [
            { mainChunkID: 1, text: " Kept paragraph. " },
            { mainChunkID: 1, text: "Same main ID, new detail." },
            { mainChunkID: 1, text: "Kept paragraph" },
            { mainChunkID: 2, text: "Unselected paragraph." },
        ];
        const memory = {
            lastMainChunkID: 2,
            mainChunks: [
                { id: 1, text: selected, chatMemos: ["m0"], lastChatMemo: "m0" },
                { id: 2, text: `Unselected paragraph.\n\n${"x".repeat(160)}`, chatMemos: ["m1"], lastChatMemo: "m1" },
            ],
            chunks: structuredClone(chunks),
        };
        const scenario: Scenario = {
            name: "rendered paragraphs",
            algorithm: "v2",
            chats: makeChats(6),
            room: { hypaV2Data: memory },
            char: { type: "character", name: "Mira" },
            settings: { maxResponse: 0, hypaAllocatedTokens: 60 },
            maxContextTokens: 500,
        };
        const world = createWorld(scenario);
        const result = await hypaMemoryV2(
            hostOf(scenario, world),
            structuredClone(scenario.chats),
            await defaultCurrentTokens(scenario.chats),
            scenario.maxContextTokens,
            scenario.room as unknown as Chat,
            scenario.char as never,
            { tokenizeChat },
        );
        const eligible = chunks.slice(1).map(({ text }) => text);
        expect(world.log.http[0].body).toEqual({
            model: "em",
            input: eligible.map((text) => `search_document: ${text}`),
        });
        expect(world.log.http.slice(1).map(({ body }) => body)).toEqual([
            {
                model: "em",
                input: scenario.chats
                    .slice(-3)
                    .reverse()
                    .map((chat) => `search_query: ${chat.content}`),
            },
        ]);
        const content = result.chats[0].content;
        expect(content).toContain(`<Past Events Summary>\n\n${selected}</Past Events Summary>`);
        const details = content.split("<Past Events Details>")[1].replace("</Past Events Details>", "").trim();
        expect(details.split("\n\n").sort()).toEqual([...eligible].sort());
        expect(memory.chunks).toEqual(chunks);
        expect(result.memory?.chunks).toEqual(chunks);
    });

    it.each(["hanurai-plain", "hanurai-split-paragraphs"])(
        "keeps the history and empty card without indexing %s when the reservation fits exactly",
        async (name) => {
            const scenario = scenarios.find((value) => value.name === name)!;
            const currentTokens = await defaultCurrentTokens(scenario.chats);
            const outcome = await runServer({
                ...scenario,
                currentTokens,
                maxContextTokens: currentTokens + 20,
                settings: { ...scenario.settings, hanuraiTokens: 20 },
            });
            expectNoRetrieval(outcome);
            expect(outcome.result).toEqual({
                tokens: currentTokens,
                chats: [{ role: "system", memo: "supaMemory", content: "" }, ...scenario.chats],
            });
        },
    );

    it("trims Hanurai history and assembles an empty card when only recent messages have text", async () => {
        const blank = { role: "system" as const, memo: "blank", content: " \n" };
        const recent = makeChats(3);
        const outcome = await runServer({
            name: "empty Hanurai index",
            algorithm: "hanurai",
            chats: [blank, ...recent],
            room: {},
            char: { type: "character", name: "Mira" },
            settings: { hanuraiTokens: 8, hanuraiSplit: true },
            currentTokens: 85,
            maxContextTokens: 90,
        });
        expectNoRetrieval(outcome);
        expect(outcome.result).toEqual({
            tokens: 81,
            chats: [{ role: "system", memo: "supaMemory", content: "" }, ...recent],
        });
    });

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

    it("keeps edited HypaV2 wording across disable and re-enable, but removes truly deleted sources", async () => {
        const mainChunk = { id: 1, text: "Human-edited memory.", chatMemos: ["A"], lastChatMemo: "A" };
        const room = {
            message: ["prior", "A", "B", "C"].map((chatId) => ({
                role: "user" as const,
                chatId,
                data: chatId,
                disabled: chatId === "A",
            })),
            hypaV2Data: { mainChunks: [mainChunk], chunks: [], lastMainChunkID: 1 },
        } as unknown as Chat;
        const scenario: Scenario = {
            name: "edited-memory",
            algorithm: "v2",
            chats: [],
            room: {},
            char: { type: "character", name: "Mira" },
            maxContextTokens: 2000,
            settings: { maxResponse: 0, hypaAllocatedTokens: 20, hypaModel: "MiniLM" },
        };
        const world = createWorld(scenario);
        const host = hostOf(scenario, world);
        const run = () =>
            hypaMemoryV2(
                host,
                eligibleHistory(room.message).messages.map((m) => ({
                    role: "user",
                    memo: m.chatId,
                    content: m.data,
                })),
                1000,
                2000,
                room,
                scenario.char as never,
                { tokenizeChat: async () => 10 },
            );
        const disabled = await run();
        expect(disabled.error).toBeUndefined();
        expect(disabled.memory?.mainChunks).toEqual([mainChunk]);
        expect(disabled.chats.map((m) => m.memo)).toEqual(["supaMemory", "B", "C"]);
        expect(disabled.currentTokens).toBe(1000);
        room.hypaV2Data = disabled.memory!;
        room.message[1].disabled = false;
        const enabled = await run();
        expect(enabled.memory?.mainChunks).toEqual([mainChunk]);
        expect(enabled.chats.map((m) => m.memo)).toEqual(["supaMemory", "B", "C"]);
        expect(enabled.currentTokens).toBe(990);
        room.hypaV2Data = enabled.memory!;
        room.message.splice(1, 1);
        const deleted = await run();
        expect(deleted.error).toBeUndefined();
        expect(deleted.memory?.mainChunks).toEqual([]);
        expect(deleted.chats.map((m) => m.memo)).toEqual(["supaMemory", "prior", "B", "C"]);
        expect(world.log.requests).toEqual([]);
    });

    describe("SupaMemory chunks", () => {
        const cold = scenarios.find(({ name }) => name === "supa-cold-overflow")!;

        it("stores growing legacy Hypa chunks once and resumes a shorter history at its own checkpoint", async () => {
            async function advance(supaMemoryData: string, i: number, chunk: string, tail = `m${i}`) {
                const scenario = { ...cold, summaries: [chunk, "Consolidated."] };
                const result = await supaMemory(
                    { ...hostOf(scenario, createWorld(scenario)), tokenize: async () => 5 },
                    [...makeChats(i), { role: "user", content: "Next.", memo: tail }],
                    300 + (i - 1) * 100,
                    300,
                    { supaMemoryData } as Chat,
                    cold.char,
                    { tokenizeChat: async (chat) => (chat.memo === "hypaMemory" ? 0 : 100) },
                    { asHyper: true },
                );
                expect(result.error).toBeUndefined();
                expect(result.lastId).toBe(tail);
                return result.memory!;
            }
            let memory = "";
            const chunks = Array.from({ length: 12 }, (_, i) => `Chapter ${i}.`);
            for (const [i, chunk] of chunks.entries()) memory = await advance(memory, i + 1, chunk);
            const rows = (text: string) => JSON.parse(text.slice("hypa:\n".length)) as { id: string; hypa: string[] }[];
            const checkpoints = rows(memory);
            expect(checkpoints.map((row) => row.id)).toEqual(chunks.map((_, i) => `m${i + 1}`).reverse());
            expect(checkpoints[0].hypa).toEqual(chunks);
            expect(checkpoints.flatMap((row) => row.hypa)).toHaveLength(chunks.length);
            const resumed = await advance(memory, 5, "Replacement.", "new");
            expect(rows(resumed)[0].hypa).toEqual([...chunks.slice(0, 4), "Replacement."]);
        });

        it("writes no cursor if dropping the examples alone makes history fit exactly", async () => {
            const example: OpenAIChat = { role: "assistant", content: "Example dialogue. ".repeat(10) };
            const outcome = await runServer({
                ...cold,
                currentTokens: cold.maxContextTokens + (await tokenizeChat(example)) - 10,
                chats: [example, { role: "system", memo: "NewChat", content: "[Start a new chat]" }, ...cold.chats],
            });
            expect(outcome.result).toMatchObject({ currentTokens: cold.maxContextTokens });
            expect(outcome.result).not.toHaveProperty("memory");
            expect(outcome.requests).toEqual([]);
        });

        it.each(["system", "function", "assistant", "user"] as const)(
            "summarizes an oversized %s entry once and leaves the cursor at the next message",
            async (role) => {
                const head = { role, memo: "large", content: "Long text. ".repeat(120) };
                const tail: OpenAIChat = { role: "user", memo: "next", content: "I enter." };
                const scenario = { ...cold, chats: [head, tail], summaries: ["The arrival."] };
                const world = createWorld(scenario);
                let counts = 0;
                const result = await supaMemory(
                    hostOf(scenario, world),
                    [head, tail],
                    await defaultCurrentTokens(scenario.chats),
                    300,
                    {} as Chat,
                    scenario.char,
                    {
                        tokenizeChat: async (chat) => {
                            if (++counts > 10) throw new Error("Chunk did not advance");
                            return tokenizeChat(chat);
                        },
                    },
                );
                expect(result.error).toBeUndefined();
                expect(result.lastId).toBe("next");
                expect(result.memory).toBe("next\nThe arrival.");
                expect(result.chats.slice(1)).toEqual([tail]);
                expect(world.log.requests.map((messages) => messages[0].content)).toEqual([
                    expect.stringContaining(head.content),
                ]);
            },
        );

        it("refuses to summarize the last oversized message when no cursor would remain", async () => {
            const outcome = await runServer({
                ...cold,
                chats: [{ role: "user", memo: "only", content: "Long text. ".repeat(180) }],
            });
            expect(outcome.result).toMatchObject({ error: "Not Enough Tokens to summarize in SupaMemory" });
            expect(outcome.result).not.toHaveProperty("memory");
            expect(outcome.requests).toEqual([]);
        });

        const previous = ["Journey.", "Promise.", "Map.", "Alliance."].join("\n\n");
        const thoughts = "<Thoughts>\nprivate <Thoughts>detail</Thoughts> reasoning\n</Thoughts>\n";
        it.each(["supa", "hyper"] as const)(
            "keeps only visible text from %s chunk and consolidation answers",
            async (algorithm) => {
                const supaMemoryData =
                    algorithm === "supa"
                        ? `m0\n${previous}`
                        : `hypa:\n${JSON.stringify([{ id: "m0", supa: previous, hypa: [] }])}`;
                const outcome = await runServer({
                    ...cold,
                    algorithm,
                    room: { supaMemoryData },
                    summaries: [`${thoughts}Recent.`, `${thoughts}Earlier.${thoughts}`],
                });
                const result = outcome.result as Awaited<ReturnType<typeof supaMemory>>;
                expect(outcome.requests).toHaveLength(2);
                expect(result.chats[0].content).toBe("Earlier.\n\nRecent.");
                if (algorithm === "hyper") {
                    expect(JSON.parse(result.memory!.slice("hypa:\n".length))[0]).toEqual({
                        id: "m5",
                        supa: "Earlier.\n\nRecent.",
                        hypa: ["Recent."],
                    });
                } else {
                    expect(result.memory).toBe("m5\nEarlier.\n\nRecent.");
                }
            },
        );

        it.each([
            { stage: "chunk", summaries: [thoughts] },
            { stage: "consolidation", summaries: ["Recent.", thoughts] },
        ])(
            "rejects a reasoning-only $stage without returning a write or exposing the reasoning",
            async ({ summaries }) => {
                const outcome = await runServer({
                    ...cold,
                    room: { supaMemoryData: `m0\n${previous}` },
                    summaries,
                });
                expect(outcome.result).toMatchObject({ error: expect.stringMatching(/^SupaMemory: HTTP: /) });
                expect(outcome.result).not.toHaveProperty("memory");
                expect(outcome.result).not.toHaveProperty("lastId");
                expect(JSON.stringify(outcome.result)).not.toContain("private");
                expect(outcome.requests).toHaveLength(summaries.length);
            },
        );
    });

    describe.each([false, true])("saved cursor with asHyper=%s", (asHyper) => {
        async function resume(exhausted: boolean) {
            const summary = "Human-edited memory.";
            const memory = asHyper
                ? `hypa:\n${JSON.stringify([{ id: "B", supa: summary, hypa: [] }])}`
                : `B\n${summary}`;
            const room = {
                supaMemoryData: memory,
                message: (exhausted ? ["A", "B"] : ["A", "B", "C"]).map((chatId) => ({
                    chatId,
                    data: chatId,
                    role: "user" as const,
                    disabled: chatId === "B",
                })),
            } as Chat;
            const scenario: Scenario = {
                name: "disabled-cursor",
                algorithm: asHyper ? "hyper" : "supa",
                chats: [],
                room: {},
                char: { type: "character", name: "Mira" },
                maxContextTokens: 100,
            };
            const world = createWorld(scenario);
            const result = await supaMemory(
                { ...hostOf(scenario, world), tokenize: async () => 5 },
                eligibleHistory(room.message).messages.map((m) => ({ role: "user", memo: m.chatId, content: m.data })),
                exhausted ? 200 : 120,
                100,
                room,
                scenario.char as never,
                { tokenizeChat: async () => 40 },
                { asHyper },
            );
            expect(result.error).toBeUndefined();
            expect(result.cursorMissing).toBeUndefined();
            expect(room.supaMemoryData).toBe(memory);
            expect(result.chats[0]).toEqual({
                role: "system",
                memo: "supaMemory",
                content: exhausted ? summary : `${summary}\n\n`,
            });
            expect(world.log.requests).toEqual([]);
            return { result, memory };
        }

        it("subtracts eligible history before a disabled cursor and resumes at its first eligible successor", async () => {
            const { result } = await resume(false);
            expect(result.currentTokens).toBe(asHyper ? 90 : 95);
            expect(result.chats.slice(1)).toEqual([{ role: "user", memo: "C", content: "C" }]);
            // Resumption already fits, so the algorithm leaves the saved memory untouched.
            expect(result.memory).toBeUndefined();
        });

        it("keeps an exhausted disabled cursor and summary without consuming more source messages even over budget", async () => {
            const { result, memory } = await resume(true);
            expect(result.currentTokens).toBe(asHyper ? 170 : 175);
            expect(result.chats).toHaveLength(1);
            expect(result.lastId).toBe("B");
            expect(result.memory).toBe(memory);
        });
    });

    describe("HypaV2 summarization retries", () => {
        const coldOverflow = scenarios.find(({ name }) => name === "v2-cold-overflow")!;
        const blank = " \n\t ";
        const blanks = [blank, blank, blank];
        const thoughts = "<Thoughts>\nPlanning <Thoughts>detail</Thoughts> the answer\n</Thoughts>\n";

        it("retries a reasoning-only reply and stores only the visible answer in the card and chunks", async () => {
            const scenario = {
                ...coldOverflow,
                settings: { hypaChunkSize: 160, hypaModel: "MiniLM" },
                maxContextTokens: 572,
            };
            const visible = "They crossed the river.";
            const plain = await runServer({ ...scenario, summaries: [visible] });
            const retried = await runServer({ ...scenario, summaries: [thoughts, thoughts + visible] });
            expect(plain.result).toMatchObject({ memory: { mainChunks: [{ text: visible, lastChatMemo: "m5" }] } });
            expect(retried.requests).toEqual([plain.requests[0], plain.requests[0]]);
            expect(retried.result).toEqual(plain.result);
        });

        describe.each([
            { kind: "blank", replies: blanks },
            { kind: "no visible text", replies: [thoughts, thoughts + blank, thoughts + "{{inlayeddata::signature}}"] },
        ])("$kind", ({ replies }) => {
            it.each([
                { provider: "subModel", calls: "requests", answers: { summaries: replies } },
                { provider: "distilbart", calls: "summarizer", answers: { summarizer: replies } },
                {
                    provider: "instruct35",
                    calls: "completions",
                    answers: { completions: replies.map((text) => ({ ok: true, data: { choices: [{ text }] } })) },
                },
            ] as const)("keeps the same messages uncovered after three unusable $provider summaries", async (row) => {
                const outcome = await runServer({
                    ...coldOverflow,
                    settings: { supaModelType: row.provider, hypaChunkSize: 160, hypaModel: "MiniLM" },
                    ...row.answers,
                });

                expect(outcome.result).toMatchObject({
                    error: "[HypaV2] Summarization failed multiple times. Aborting to prevent infinite loop.",
                    chats: coldOverflow.chats,
                });
                expect(outcome.result).not.toHaveProperty("memory");
                const [first] = outcome[row.calls];
                expect(outcome[row.calls]).toEqual([first, first, first]);
            });
        });

        it("records the failed window when its next summary succeeds and leaves later messages in the prompt", async () => {
            const outcome = await runServer({
                ...coldOverflow,
                settings: { hypaChunkSize: 160, hypaModel: "MiniLM" },
                maxContextTokens: 572,
                summaries: [{ fail: "Provider temporarily unavailable." }, "Recovered summary."],
            });

            expect(outcome.result).toMatchObject({
                memory: {
                    mainChunks: [
                        {
                            text: "Recovered summary.",
                            chatMemos: ["m1", "m2", "m3", "m4", "m5"],
                            lastChatMemo: "m5",
                        },
                    ],
                },
            });
            expect(outcome.result).not.toHaveProperty("error");
            const { chats } = outcome.result as { chats: OpenAIChat[] };
            expect(chats.slice(1)).toEqual(coldOverflow.chats.slice(6));
            const [first] = outcome.requests;
            expect(outcome.requests).toEqual([first, first]);
        });
    });

    it.each([
        ["v3", { summaries: {} }],
        ["v3", { summaries: [null] }],
        ["v3", { summaries: [{ text: "Remember this", chatMemos: {} }] }],
        ["v3", { summaries: [{ text: "Remember this", chatMemos: [42] }] }],
        ["v2", { mainChunks: {} }],
        ["v2", { chunks: "invalid" }],
        ["v2", { mainChunks: [null] }],
        ["v2", { mainChunks: [{ id: 1, text: "Remember this", chatMemos: "m0" }] }],
        ["v2", { mainChunks: [{ id: 1, text: "Remember this", chatMemos: [42] }] }],
        ["v2", { mainChunks: [{ id: 1, text: "Remember this", chatMemos: ["m0"] }], chunks: [null] }],
    ] as const)("refuses malformed %s data before summarizing or writing over %j", async (algorithm, data) => {
        const scenario = scenarios.find(({ name }) => name === `${algorithm}-cold-overflow`)!;
        const room = { [algorithm === "v3" ? "hypaV3Data" : "hypaV2Data"]: data };
        const outcome = await runServer({ ...scenario, room });
        expect(outcome.result).toMatchObject({ chats: scenario.chats, error: expect.stringMatching(/invalid saved/i) });
        expect(outcome.result).not.toHaveProperty("memory");
        expect(outcome.requests).toEqual([]);
        expect(outcome.http).toEqual([]);
    });

    it.each([
        { algorithm: "v3", field: "hypaV3Data", data: {}, missing: "summaries" },
        {
            algorithm: "v3",
            field: "hypaV3Data",
            data: { summaries: [{ text: "A past event", isImportant: false }] },
            missing: "chatMemos",
        },
        { algorithm: "v2", field: "hypaV2Data", data: {}, missing: "both chunk lists" },
        { algorithm: "v2", field: "hypaV2Data", data: { chunks: [], lastMainChunkID: 0 }, missing: "mainChunks" },
        { algorithm: "v2", field: "hypaV2Data", data: { mainChunks: [], lastMainChunkID: 0 }, missing: "chunks" },
        {
            algorithm: "v2",
            field: "hypaV2Data",
            data: { mainChunks: [{ id: 1, text: "Legacy summary", chatMemos: {}, lastChatMemo: "u1" }], chunks: [] },
            missing: "memo list after legacy Set serialization",
        },
    ] as const)(
        "reads stored $algorithm metadata missing $missing without rewriting it",
        async ({ algorithm, field, data }) => {
            const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
            const store = createResourceStore({ file: ":memory:", kinds });
            try {
                const first = (kind: string) => (store.get(kinds.get(kind)!, "main")!.data as { id: string }[])[0].id;
                const binding = {
                    presetId: first("presets"),
                    modelPresetId: first("modelPresets"),
                    personaId: first("personas"),
                };
                const memoryKind = kinds.get("memoryTranslateMedia")!;
                const memory = store.get(memoryKind, "main")!;
                store.put(
                    memoryKind,
                    "main",
                    { ...(memory.data as object), hypav2: algorithm === "v2" },
                    memory.revision,
                );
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
                                        ...(algorithm === "v3" ? { memoryMode: "hypaV3" as const } : {}),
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
                expect(chatMemoryAlgorithm(scope.db, room)).toBe(algorithm === "v3" ? "hypaMemoryV3" : "hypaMemoryV2");
                const scenario: Scenario = {
                    name: "missing stored lists",
                    algorithm,
                    room: {},
                    char: { type: "character", name: "Mira" },
                    chats: [{ role: "user", content: "Hello", memo: "u1" }],
                    maxContextTokens: 4096,
                    settings: { hypaModel: "MiniLM" },
                };
                const world = createWorld(scenario);
                const host = hostOf(scenario, world);
                const chats = structuredClone(scenario.chats);
                const result =
                    algorithm === "v3"
                        ? await runHypaV3Fixture(host, chats, 100, 4096, room, { tokenizeChat })
                        : await hypaMemoryV2(host, chats, 100, 4096, room, character, { tokenizeChat });
                expect(result.error).toBeUndefined();
                expect(result.chats).toContainEqual({ role: "user", content: "Hello", memo: "u1" });
                expect(room[field]).toStrictEqual(data);
                expect(store.readChatSource("c", "k")).toStrictEqual(stored);
                expect(world.snapshot(result).requests).toEqual([]);
            } finally {
                store.close();
            }
        },
    );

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

    describe("Hanurai retrieves only dropped document texts", () => {
        const cases = [
            {
                name: "excludes a retained message without whitespace and retrieves a dropped message once without a leading space",
                split: false,
                dropped: "  Dropped message.  ",
                retained: "Kept message.",
                documents: ["Dropped message.", "Kept message."],
                card: "Dropped message.",
            },
            {
                name: "compares retained messages after trimming, as embedding documents are built",
                split: false,
                dropped: "  Dropped message.  ",
                retained: " \n Kept message. \t",
                documents: ["Dropped message.", "Kept message."],
                card: "Dropped message.",
            },
            {
                name: "excludes both retained paragraphs and retrieves each dropped paragraph once without a leading space",
                split: true,
                dropped: "  Dropped first. \n\n Dropped second.  ",
                retained: " Kept first. \n\n Kept second. ",
                documents: ["Dropped first.", "Dropped second.", "Kept first.", "Kept second."],
                card: "Dropped first.\n\nDropped second.",
            },
        ];

        for (const { name, split, dropped, retained, documents, card } of cases) {
            it(name, async () => {
                const scenario: Scenario = {
                    name,
                    algorithm: "hanurai",
                    settings: { hanuraiSplit: split, hanuraiTokens: 15 },
                    chats: [
                        { role: "user", content: dropped, memo: "dropped" },
                        { role: "assistant", content: retained, memo: "retained" },
                        ...[1, 2, 3].map((i) => ({
                            role: "user" as const,
                            content: `Query ${i}`,
                            memo: `recent-${i}`,
                        })),
                    ],
                    room: {},
                    char: { type: "character", name: "Mira" },
                    maxContextTokens: 26,
                };
                const world = createWorld(scenario);
                // Every old document matches all three recent queries. Aggregating those hits
                // must retrieve each dropped text only once, while excluding every retained text.
                const http = vi.spyOn(world, "http").mockImplementation(async (_url, body) => ({
                    ok: true,
                    status: 200,
                    data: {
                        data: (Array.isArray(body.input) ? body.input : [body.input]).map(() => ({
                            embedding: [1, 0],
                        })),
                    },
                }));
                const result = await hanuraiMemory(hostOf(scenario, world), structuredClone(scenario.chats), {
                    // 12 + 15 reserved > 26: drop exactly one one-token message. After releasing
                    // the reserve, even all four candidates would fit, so the budget cannot hide duplicates.
                    currentTokens: 12,
                    maxContextTokens: scenario.maxContextTokens,
                    tokenizer: { tokenizeChat: async () => 1 },
                    tooMuchToken: TOO_MUCH_TOKEN,
                });
                expect(result).not.toHaveProperty("alert");
                if ("alert" in result) throw new Error(result.alert);
                expect(result.chats.slice(1)).toEqual(scenario.chats.slice(1));
                expect(result.chats[0]).toEqual({ role: "system", memo: "supaMemory", content: card });
                expect(http.mock.calls[0][1].input).toEqual(documents.map((text) => "search_document: " + text));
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

    it.each([
        { model: "subModel", stage: "consolidation", answer: "" },
        { model: "subModel", stage: "consolidation", answer: " \n\t " },
        { model: "subModel", stage: "consolidation", answer: "<Thoughts>reasoning only</Thoughts>" },
        { model: "distilbart", stage: "history summarization", answer: " \n\t " },
    ])(
        "rejects blank $model answers during $stage without replacing stored memory (%j)",
        async ({ model, stage, answer }) => {
            const summary =
                stage === "consolidation"
                    ? ["Earlier journey. ", "A lasting promise. ", "The lost map. ", "An old alliance. "]
                          .map((text) => text.repeat(25))
                          .join("\n\n")
                    : "Earlier journey.";
            const cursor = stage === "consolidation" ? "m14" : "m0";
            const room = { supaMemoryData: `${cursor}\n${summary}`, lastMemory: cursor };
            const scenario: Scenario = {
                name: "blank-supa-summary",
                algorithm: "supa",
                settings: { supaModelType: model },
                chats: makeChats(16),
                room,
                char: { type: "character", name: "Cara" },
                maxContextTokens: 300,
                summaries: [answer],
                summarizer: [answer],
            };
            const world = createWorld(scenario);
            const result = await supaMemory(
                hostOf(scenario, world),
                structuredClone(scenario.chats),
                await defaultCurrentTokens(scenario.chats),
                scenario.maxContextTokens,
                room as Chat,
                scenario.char as never,
                { tokenizeChat },
            );

            expect(result).toMatchObject({
                error: expect.stringMatching(
                    model === "subModel" ? /^SupaMemory: HTTP: / : /^SupaMemory: Summarizer: /,
                ),
            });
            expect(result.memory).toBeUndefined();
            expect(result.lastId).toBeUndefined();
            expect(room.supaMemoryData).toBe(`${cursor}\n${summary}`);
            expect(room.lastMemory).toBe(cursor);
            if (stage === "consolidation") {
                expect(world.log.requests.map((messages) => messages[0].content)).toEqual([summary]);
            } else {
                expect(world.log.summarizer[0]).toMatch(/^User: Message 0: /);
            }
        },
    );

    it.each(["supa", "v2", "v3"])("%s fills ChatML summary slots with literal chat text", async (algorithm) => {
        const scenario = structuredClone(scenarios.find(({ name }) => name === `${algorithm}-cold-overflow`)!);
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
                settings: { supaMemoryPrompt: prompt },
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
