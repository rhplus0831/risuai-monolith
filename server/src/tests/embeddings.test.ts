// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { TaskCanceledError, TaskRateLimiter } from "../../../shared/taskRateLimiter.ts";
import { createVectorCache, type VectorCache } from "../data/vectorCache.ts";
import {
    contextHash,
    ContextualEmbeddingCountError,
    createEmbeddings,
    type EmbeddingEnv,
    getContextProvider,
    HypaProcesser,
    HypaProcessorV2,
    postJson,
} from "../prompt/embeddings.ts";
import type { TransformersService } from "../prompt/transformers.ts";
import { openTestVectorCache } from "./vectorCacheHarness.ts";

/** The custom-endpoint part of a vector key: a digest of the framed routing URL without credentials. */
const endpointV2 = (pathname: string) =>
    `endpoint-v2:${createHash("sha256")
        .update(JSON.stringify(["http:", "embed.test", pathname, []]))
        .digest("hex")}`;

// The server embeddings (`server/src/prompt/embeddings.ts`) over a fake `fetch`, a fake model
// process, and a real vector cache in a temporary file. The providers: the custom URL (`/embeddings`
// appended unless present, the settings' model and trimmed key, the `-<model>` key suffix and the endpoint), OpenAI
// (the job's stored memory key), Voyage contextual (document groups and queries,
// the `|voyageContext3` and `|ctx:` suffixes, the missing-key error; Context 4 under its own model
// and suffix), Voyage `/v1/embeddings` (`input_type`, the `|query` key of a V2 query), a local model (the model process,
// `Float32Array` vectors stored as float32). The cache: cold and warm request counts, the batches of
// 50, duplicates, a `HypaProcessorV2` hit without an `id`, a contextual group with a partial miss
// embedded whole. The checks: malformed answers refused and not cached; error texts without the keys
// in their plain, JSON-escaped, and URL-encoded forms, a whitespace-only key not a key; an abort
// before a cache write, a write of an earlier cache generation dropped, the rate limiter's waiting
// tasks ended by an abort; `postJson`'s two JSON contracts; `carries`.

type Call = { url: string; headers: Record<string, string>; body: any; signal?: AbortSignal | null };

const CUSTOM_KEY = 'cust"key&x=1 y';
const VOYAGE_KEY = "voy-key";
const MEMORY_KEY = "sk-mem\\back";
const vector = (text: string): number[] => {
    // A deterministic small vector per text, with a nonzero first component.
    let h = 7;
    for (let i = 0; i < text.length; i++) {
        h = (h * 31 + text.charCodeAt(i)) % 1009;
    }
    return [1 + (h % 10) / 10, (h % 7) / 10, (h % 3) / 10];
};

function fakeFetch(options: {
    calls: Call[];
    answer?: (call: Call) => { status?: number; body: unknown } | { raw: string; status?: number } | Promise<any>;
    reject?: Error;
}): typeof fetch {
    return (async (input: string | URL | Request, init?: RequestInit) => {
        const call: Call = {
            url: String(input),
            headers: (init?.headers as Record<string, string>) ?? {},
            body: init?.body ? JSON.parse(String(init.body)) : null,
            signal: init?.signal,
        };
        options.calls.push(call);
        if (options.reject) {
            throw options.reject;
        }
        const answered = (await options.answer?.(call)) ?? defaultAnswer(call);
        if ("raw" in answered) {
            return new Response(answered.raw, { status: answered.status ?? 200 });
        }
        return new Response(JSON.stringify(answered.body), { status: answered.status ?? 200 });
    }) as typeof fetch;
}

/** The OpenAI-compatible shape for `input`, the Voyage shape for `inputs` (groups). */
function defaultAnswer(call: Call): { body: unknown } {
    if (Array.isArray(call.body?.inputs)) {
        return {
            body: {
                data: call.body.inputs.map((group: string[]) => ({
                    data: group.map((t) => ({ embedding: vector(t) })),
                })),
            },
        };
    }
    const inputs = Array.isArray(call.body?.input) ? call.body.input : [call.body?.input];
    return { body: { data: inputs.map((t: string) => ({ embedding: vector(t) })) } };
}

const dirs: string[] = [];
const caches: VectorCache[] = [];
function cache() {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-embeddings-"));
    dirs.push(dir);
    const created = openTestVectorCache({ file: path.join(dir, "vectors.sqlite") });
    caches.push(created);
    return created;
}
const fakeTransformers = (calls: { texts: string[]; model: string }[] = []): TransformersService => ({
    runEmbedding: async (texts, model) => {
        calls.push({ texts, model });
        return texts.map((t) => Float32Array.from(vector(t)));
    },
    runImageCaption: async () => "",
    runTextGeneration: async () => "",
    dispose: async () => {},
});

function env(options: {
    cache?: VectorCache;
    fetch?: typeof fetch;
    transformers?: TransformersService;
    db?: Partial<EmbeddingEnv["db"]>;
    supaMemoryKey?: string;
    signal?: AbortSignal;
    countVoyageTokens?: (text: string, signal?: AbortSignal) => Promise<number>;
}): EmbeddingEnv {
    const service = createEmbeddings({
        cache: options.cache ?? cache(),
        transformers: options.transformers ?? fakeTransformers(),
        fetchImpl: options.fetch ?? fakeFetch({ calls: [] }),
        countVoyageTokens: options.countVoyageTokens,
    });
    return service.forJob({
        db: {
            hypaModel: "custom",
            hypaCustomSettings: { url: "http://embed.test/v1/", key: ` ${CUSTOM_KEY} `, model: " emb-model " },
            voyageApiKey: ` ${VOYAGE_KEY} `,
            ...options.db,
        } as EmbeddingEnv["db"],
        supaMemoryKey: options.supaMemoryKey ?? MEMORY_KEY,
        signal: options.signal ?? new AbortController().signal,
    });
}

beforeAll(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
    for (const created of caches.splice(0)) {
        created.close();
    }
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

describe("HypaProcesser over the providers", () => {
    it("returns empty rankings without embedding queries and still honors cancellation", async () => {
        const calls: Call[] = [];
        const controller = new AbortController();
        const e = env({ fetch: fakeFetch({ calls }), signal: controller.signal });
        const first = new HypaProcesser(e);
        const second = new HypaProcessorV2(e);
        expect(await first.similaritySearch("q")).toEqual([]);
        expect(await first.similaritySearchScored("q")).toEqual([]);
        expect(await second.similaritySearchScoredBatch(["q", "other", "q"])).toEqual([[], [], []]);

        const reason = new Error("search canceled");
        controller.abort(reason);
        await expect(first.similaritySearch("q")).rejects.toBe(reason);
        await expect(first.similaritySearchScored("q")).rejects.toBe(reason);
        await expect(second.similaritySearchScoredBatch(["q"])).rejects.toBe(reason);
        expect(calls).toEqual([]);
    });

    it("bounds direct arrays at 50 texts while preserving scalar queries, input type and vector order", async () => {
        const calls: Call[] = [];
        const processor = new HypaProcesser(env({ fetch: fakeFetch({ calls }), db: { hypaModel: "voyage4" } }));
        await expect(processor.getEmbeds("scalar")).resolves.toEqual([vector("scalar")]);
        expect(calls[0].body).toEqual({ input: "scalar", model: "voyage-4", input_type: "query" });
        for (const [length, inputType, sizes] of [
            [50, "document", [50]],
            [51, "query", [50, 1]],
            [101, "document", [50, 50, 1]],
        ] as const) {
            calls.length = 0;
            const texts = Array.from({ length }, (_, i) => `direct ${i}`);
            await expect(processor.getEmbeds(texts, inputType)).resolves.toEqual(texts.map(vector));
            expect(calls.map(({ body }) => body.input.length)).toEqual(sizes);
            expect(calls.map(({ body }) => body.input_type)).toEqual(sizes.map(() => inputType));
            expect(calls.flatMap(({ body }) => body.input)).toEqual(texts);
        }
    });

    for (const failure of ["provider failure", "abort"] as const) {
        it(`stops a direct embedding call after a later batch's ${failure}`, async () => {
            const calls: Call[] = [];
            const controller = new AbortController();
            const processor = new HypaProcesser(
                env({
                    signal: controller.signal,
                    db: { hypaModel: "voyage4" },
                    fetch: fakeFetch({
                        calls,
                        answer: (call) => {
                            if (calls.length !== 2) return defaultAnswer(call);
                            if (failure === "abort") {
                                controller.abort(new Error("later batch aborted"));
                                return defaultAnswer(call);
                            }
                            return { status: 503, body: { error: "later batch failed" } };
                        },
                    }),
                }),
            );
            await expect(
                processor.getEmbeds(
                    Array.from({ length: 101 }, (_, i) => `direct ${i}`),
                    "document",
                ),
            ).rejects.toThrow(failure === "abort" ? "later batch aborted" : "later batch failed");
            expect(calls.map(({ body }) => body.input.length)).toEqual([50, 50]);
        });
    }

    it("calls the custom server with the settings' model and trimmed key, caches under the model suffix, and reuses the vectors", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const e = env({ cache: shared, fetch: fakeFetch({ calls }) });
        const first = new HypaProcesser(e);
        await first.addText(["near", "far", "near"]);
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe("http://embed.test/v1/embeddings");
        expect(calls[0].headers).toEqual({ "Content-Type": "application/json", Authorization: `Bearer ${CUSTOM_KEY}` });
        expect(calls[0].body).toEqual({ input: ["near", "far"], model: "emb-model" });
        expect(first.vectors.map((v) => v.content)).toEqual(["near", "far"]);
        // The key carries the custom model and the requested endpoint, never the API key.
        expect(shared.get(`near|custom-emb-model|${endpointV2("/v1/embeddings")}`)).toEqual(vector("near"));
        expect(shared.get("near|custom")).toBeNull();
        expect(shared.storedStats().rows).toBe(2);
        // The query is sent as a string, and the ranking follows the dot product.
        const ranked = await first.similaritySearch("q");
        expect(calls[1].body).toEqual({ input: "q", model: "emb-model" });
        const q = vector("q");
        const dot = (t: string) => vector(t).reduce((sum, x, i) => sum + x * q[i], 0);
        expect(ranked.slice(0, 1)).toEqual([dot("near") >= dot("far") ? "near" : "far"]);
        expect(ranked).toHaveLength(2);
        // Another processor reuses both the documents and the query.
        const second = new HypaProcesser(e);
        await second.addText(["far", "near"]);
        expect(await second.similaritySearch("q")).toEqual(ranked);
        expect(calls).toHaveLength(2);
        expect(second.vectors.map((v) => [v.content, v.alreadySaved])).toEqual([
            ["far", true],
            ["near", true],
        ]);
        // Partly warm: only the new text is sent.
        await second.addText(["far", "new"]);
        expect(calls[2].body.input).toEqual(["new"]);
    });

    it("embeds the query again when the custom model or endpoint changes", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const endpoint = "http://embed.test/v1/embeddings";
        const other = "http://other-embed.test/v1/embeddings";
        for (const [url, model] of [
            [endpoint, "first-model"],
            [endpoint, "second-model"],
            [other, "second-model"],
        ]) {
            const processor = new HypaProcesser(
                env({
                    cache: shared,
                    fetch: fakeFetch({ calls }),
                    db: { hypaCustomSettings: { url, model, key: "" } },
                }),
            );
            await processor.addText(["document"]);
            expect(await processor.similaritySearch("question")).toEqual(["document"]);
        }
        expect(calls.filter(({ body }) => body.input === "question").map(({ url, body }) => [url, body.model])).toEqual(
            [
                [endpoint, "first-model"],
                [endpoint, "second-model"],
                [other, "second-model"],
            ],
        );
    });

    it("reuses a Voyage query across processors without using the document vector for the same text", async () => {
        const calls: Call[] = [];
        const e = env({
            db: { hypaModel: "voyage4" },
            fetch: fakeFetch({
                calls,
                answer: ({ body }) => ({
                    body: { data: [{ embedding: body.input_type === "document" ? [1, 0] : [0, 1] }] },
                }),
            }),
        });
        for (const processor of [new HypaProcesser(e), new HypaProcesser(e)]) {
            await processor.addText(["same text"]);
            expect(await processor.similaritySearchScored("same text")).toEqual([["same text", 0]]);
        }
        expect(calls.map(({ body }) => [body.input, body.input_type])).toEqual([
            [["same text"], "document"],
            ["same text", "query"],
        ]);
    });

    it("keeps a custom URL that already ends with /embeddings, and refuses an empty one", async () => {
        const calls: Call[] = [];
        const e = env({
            fetch: fakeFetch({ calls }),
            db: { hypaCustomSettings: { url: "http://embed.test/x/embeddings", key: "", model: "" } },
        });
        await new HypaProcesser(e).addText(["t"]);
        expect(calls[0].url).toBe("http://embed.test/x/embeddings");
        // No key, no model: neither is sent; the key suffix is absent.
        expect(calls[0].headers).toEqual({ "Content-Type": "application/json" });
        expect(calls[0].body).toEqual({ input: ["t"] });
        expect(e.cache.get(`t|custom|${endpointV2("/x/embeddings")}`)).toEqual(vector("t"));
        const empty = env({ fetch: fakeFetch({ calls }), db: { hypaCustomSettings: { url: "", key: "", model: "" } } });
        await expect(new HypaProcesser(empty).addText(["t2"])).rejects.toThrow(
            "Custom model requires a Custom Server URL",
        );
    });

    it.each(["/v1/", "/v1/embeddings"])(
        "keeps the query and fragment on a custom embedding URL at %s",
        async (path) => {
            const calls: Call[] = [];
            const e = env({
                fetch: fakeFetch({ calls }),
                db: { hypaCustomSettings: { url: `http://embed.test${path}?model=A%2FB#section`, key: "", model: "" } },
            });
            await new HypaProcesser(e).addText(["test"]);
            expect(calls.map(({ url }) => url)).toEqual(["http://embed.test/v1/embeddings?model=A%2FB#section"]);
        },
    );

    it("sends OpenAI requests in batches of 50 and uses each job's stored memory key", async () => {
        const calls: Call[] = [];
        const e = env({ fetch: fakeFetch({ calls }) });
        const processer = new HypaProcesser(e, "openai3small");
        const texts = Array.from({ length: 101 }, (_, i) => `text ${i}`);
        await processer.addText(texts);
        expect(calls.map((call) => call.body.input.length)).toEqual([50, 50, 1]);
        expect(calls.every((call) => call.url === "https://api.openai.com/v1/embeddings")).toBe(true);
        expect(calls.every((call) => call.headers.Authorization === `Bearer ${MEMORY_KEY}`)).toBe(true);
        expect(calls.every((call) => call.body.model === "text-embedding-3-small")).toBe(true);
        expect(processer.vectors).toHaveLength(101);
        expect(e.cache.get("text 100|openai3small")).toEqual(vector("text 100"));
        const next = env({ fetch: fakeFetch({ calls }), db: { hypaModel: "ada" }, supaMemoryKey: "next-key" });
        await new HypaProcessorV2(next).addTexts([{ id: "next", content: "mine" }]);
        expect(calls.at(-1)!.headers.Authorization).toBe("Bearer next-key");
        expect(calls.at(-1)!.body.model).toBe("text-embedding-ada-002");
    });

    it("calls Voyage with document groups and query inputs, the trimmed key, and the contextual key suffix", async () => {
        const calls: Call[] = [];
        const e = env({ fetch: fakeFetch({ calls }), db: { hypaModel: "voyageContext3" } });
        const processer = new HypaProcesser(e);
        await processer.addText(["a", "b"]);
        expect(calls[0].url).toBe("https://api.voyageai.com/v1/contextualizedembeddings");
        expect(calls[0].headers.Authorization).toBe(`Bearer ${VOYAGE_KEY}`);
        expect(calls[0].body).toEqual({ model: "voyage-context-3", inputs: [["a"], ["b"]], input_type: "document" });
        expect(e.cache.get("a|voyageContext3")).toEqual(vector("a"));
        await processer.similaritySearch("q");
        expect(calls[1].body).toEqual({ inputs: [["q"]], model: "voyage-context-3", input_type: "query" });
        const keyless = env({ fetch: fakeFetch({ calls }), db: { hypaModel: "voyageContext3", voyageApiKey: "  " } });
        await expect(new HypaProcesser(keyless).addText(["c"])).rejects.toThrow(
            "Voyage Context 3 requires a Voyage API Key",
        );
    });

    it("keeps Voyage document groups intact across the 16,000-chunk request limit and returns vectors in input order", async () => {
        const calls: Call[] = [];
        const model = "voyageContext3";
        const e = env({
            db: { hypaModel: model },
            fetch: fakeFetch({
                calls,
                answer: (call) => ({
                    body: {
                        data: call.body.inputs.map((group: string[]) => ({
                            data: group.map((chunk) => ({ embedding: [Number(chunk)] })),
                        })),
                    },
                }),
            }),
        });
        const groups = Array.from({ length: 17 }, (_, group) =>
            Array.from({ length: 1000 }, (_, chunk) => String(group * 1000 + chunk)),
        );

        const vectors = await getContextProvider(e, model)!.embedDocumentGroups(groups);

        const batches: string[][][] = calls.map((call) => call.body.inputs);
        expect(batches.map((batch) => batch.flat().length)).toEqual([16_000, 1000]);
        expect(batches.flat()).toEqual(groups);
        expect(vectors).toEqual(groups.map((group) => group.map((chunk) => [Number(chunk)])));
    });

    it("calls Voyage Context 4 under its own model id, 2048-dim options, and key suffix", async () => {
        const calls: Call[] = [];
        const e = env({ fetch: fakeFetch({ calls }), db: { hypaModel: "voyageContext4" } });
        await new HypaProcesser(e).addText(["a"]);
        expect(calls[0].url).toBe("https://api.voyageai.com/v1/contextualizedembeddings");
        expect(calls[0].body).toEqual({
            model: "voyage-context-4",
            inputs: [["a"]],
            input_type: "document",
            output_dimension: 2048,
            output_dtype: "float",
        });
        expect(e.cache.get("a|voyageContext4|dim:2048")).toEqual(vector("a"));
        expect(e.cache.get("a|voyageContext4")).toBeNull();
        const keyless = env({ fetch: fakeFetch({ calls }), db: { hypaModel: "voyageContext4", voyageApiKey: "" } });
        await expect(new HypaProcesser(keyless).addText(["c"])).rejects.toThrow(
            "Voyage Context 4 requires a Voyage API Key",
        );
    });

    it("calls Voyage /v1/embeddings with the trimmed key, the model id, and documents or queries as input_type", async () => {
        const calls: Call[] = [];
        const e = env({ fetch: fakeFetch({ calls }), db: { hypaModel: "voyage4Large" } });
        const processer = new HypaProcesser(e);
        await processer.addText(["a", "b"]);
        expect(calls[0].url).toBe("https://api.voyageai.com/v1/embeddings");
        expect(calls[0].headers.Authorization).toBe(`Bearer ${VOYAGE_KEY}`);
        expect(calls[0].body).toEqual({ input: ["a", "b"], model: "voyage-4-large", input_type: "document" });
        expect(e.cache.get("a|voyage4Large")).toEqual(vector("a"));
        await processer.similaritySearch("q");
        expect(calls[1].body).toEqual({ input: "q", model: "voyage-4-large", input_type: "query" });
        await new HypaProcesser(e, "voyage4").addText(["c"]);
        expect(calls[2].body.model).toBe("voyage-4");
        await new HypaProcesser(e, "voyage4Lite").addText(["d"]);
        expect(calls[3].body.model).toBe("voyage-4-lite");
        const keyless = env({ fetch: fakeFetch({ calls }), db: { hypaModel: "voyage4Lite", voyageApiKey: " " } });
        await expect(new HypaProcesser(keyless).addText(["e"])).rejects.toThrow(
            "Voyage 4 Lite requires a Voyage API Key",
        );
        expect(calls).toHaveLength(4);
    });

    it("runs a local model in the model process (the GPU variant on the same model) and stores Float32Array vectors as float32", async () => {
        const runs: { texts: string[]; model: string }[] = [];
        const shared = cache();
        const e = env({ cache: shared, transformers: fakeTransformers(runs), db: { hypaModel: "MiniLMGPU" } });
        const processer = new HypaProcesser(e);
        await processer.addText(["x", "y"]);
        expect(runs).toEqual([{ texts: ["x", "y"], model: "Xenova/all-MiniLM-L6-v2" }]);
        expect(processer.vectors[0].embedding).toBeInstanceOf(Float32Array);
        const stored = shared.get("x|MiniLMGPU");
        expect(stored).toBeInstanceOf(Float32Array);
        expect(Array.from(stored as Float32Array)).toEqual(Array.from(Float32Array.from(vector("x"))));
        // The hit comes back as a Float32Array too, and the query runs the model.
        const again = new HypaProcesser(e, "MiniLMGPU");
        await again.addText(["x"]);
        expect(runs).toHaveLength(1);
        expect(again.vectors[0].embedding).toBeInstanceOf(Float32Array);
        await again.similaritySearch("q");
        expect(runs[1]).toEqual({ texts: ["q"], model: "Xenova/all-MiniLM-L6-v2" });
    });

    it("refuses a model without a provider", async () => {
        const e = env({ db: { hypaModel: "nothing" as never } });
        await expect(new HypaProcesser(e).addText(["t"])).rejects.toThrow("Unsupported model: nothing");
    });
});

describe("custom embedding spaces and cache admission", () => {
    it("isolates routing query values while sharing userinfo and credential-query changes without exposing secrets", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const gets = vi.spyOn(shared, "getMany");
        const sets = vi.spyOn(shared, "set");
        const fetchImpl = fakeFetch({
            calls,
            answer: (call) => ({
                body: {
                    data: call.body.input.map(() => ({
                        embedding: call.url.includes("model=A") ? [1, 0] : [0, 1],
                    })),
                },
            }),
        });
        const read = async (url: string) => {
            const job = env({
                cache: shared,
                fetch: fetchImpl,
                db: {
                    hypaCustomSettings: { url, key: "header-secret", model: "same-model" },
                },
            });
            const queries = await new HypaProcesser(job).getCachedQueries(["question"]);
            const documents = new HypaProcessorV2(job);
            await documents.addTexts([{ id: "doc", content: "document" }]);
            return { queries, documents: [...documents.vectors.values()].map(({ embedding }) => embedding) };
        };
        const endpoint = "http://embed.test/v1/embeddings";
        expect(await read(`${endpoint}?model=A`)).toEqual({ queries: [[1, 0]], documents: [[1, 0]] });
        expect(await read(`${endpoint}?model=B`)).toEqual({ queries: [[0, 1]], documents: [[0, 1]] });
        expect(calls).toHaveLength(4);

        // Credential names match case-insensitively.
        const credentials = ["KEY", "Api_Key", "Token", "SESSION_ID"].map((name, index) => [
            name,
            `query-secret-${index}`,
        ]);
        const rotated = new URL(endpoint);
        rotated.username = "user-secret";
        rotated.password = "password-secret";
        for (const [name, secret] of credentials) rotated.searchParams.append(name, secret);
        rotated.searchParams.append("model", "A");
        expect(await read(rotated.href)).toEqual({ queries: [[1, 0]], documents: [[1, 0]] });
        expect(calls).toHaveLength(4);
        const keys = [...gets.mock.calls, ...sets.mock.calls].map(([key]) => key).join("\n");
        for (const secret of [
            "header-secret",
            "user-secret",
            "password-secret",
            ...credentials.map(([, value]) => value),
        ]) {
            expect(keys).not.toContain(secret);
        }
    });

    it("refreshes documents after a custom endpoint switch and reuses the original space and key rotations", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const endpointA = "http://embed.test/a/embeddings";
        const endpointB = "http://embed.test/b/embeddings";
        const fetchImpl = fakeFetch({
            calls,
            answer: (call) => {
                const inputs: string[] = Array.isArray(call.body.input) ? call.body.input : [call.body.input];
                const vectors: Record<string, number[]> =
                    call.url === endpointA
                        ? { left: [1, 0], right: [0, 1], query: [1, 0] }
                        : { left: [0, 1], right: [1, 0], query: [1, 0] };
                return { body: { data: inputs.map((text) => ({ embedding: vectors[text] })) } };
            },
        });
        const job = (url: string, key = CUSTOM_KEY) =>
            env({ cache: shared, fetch: fetchImpl, db: { hypaCustomSettings: { url, key, model: "same-model" } } });
        const texts = ["left", "right"];
        await new HypaProcesser(job(endpointA)).addText(texts);
        expect(calls.map(({ url, body }) => [url, body])).toEqual([[endpointA, { input: texts, model: "same-model" }]]);

        const switchedJob = job(endpointB);
        const switched = new HypaProcesser(switchedJob);
        expect(switched.loadCachedDocuments(texts)).toEqual(texts);
        expect(switched.vectors).toEqual([]);
        await switched.addText(texts);
        expect(calls).toHaveLength(2);
        expect(calls[1]).toMatchObject({ url: endpointB, body: { input: texts, model: "same-model" } });
        expect(switched.vectors.map(({ embedding }) => embedding)).toEqual([
            [0, 1],
            [1, 0],
        ]);
        expect(await switched.similaritySearch("query")).toEqual(["right", "left"]);
        expect(calls[2]).toMatchObject({ url: endpointB, body: { input: "query", model: "same-model" } });

        // An explicit URL overrides the settings when returning to the warmed original endpoint.
        const returned = new HypaProcesser(switchedJob, "custom", endpointA);
        expect(returned.loadCachedDocuments(texts)).toEqual([]);
        await returned.addText(texts);
        expect(returned.vectors.map(({ embedding }) => embedding)).toEqual([
            [1, 0],
            [0, 1],
        ]);
        const rotated = new HypaProcesser(job(endpointB, "rotated-key"));
        await rotated.addText(texts);
        expect(rotated.vectors.map(({ embedding }) => embedding)).toEqual([
            [0, 1],
            [1, 0],
        ]);
        expect(calls).toHaveLength(3);
    });

    it("keeps Structured Memory query vectors in their custom endpoint's space across switches and key rotations", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const endpointA = "http://embed.test/a/embeddings";
        const endpointB = "http://embed.test/b/embeddings";
        const fetchImpl = fakeFetch({
            calls,
            answer: (call) => ({
                body: { data: call.body.input.map(() => ({ embedding: call.url === endpointA ? [1, 0] : [0, 1] })) },
            }),
        });
        const job = (url: string, key = CUSTOM_KEY) =>
            env({ cache: shared, fetch: fetchImpl, db: { hypaCustomSettings: { url, key, model: "same-model" } } });
        const queries = ["question", "question"];
        expect(await new HypaProcesser(job(endpointA)).getCachedQueries(queries)).toEqual([
            [1, 0],
            [1, 0],
        ]);
        expect(await new HypaProcesser(job(endpointB)).getCachedQueries(queries)).toEqual([
            [0, 1],
            [0, 1],
        ]);
        expect(calls.map(({ url, body }) => [url, body])).toEqual([
            [endpointA, { input: ["question"], model: "same-model" }],
            [endpointB, { input: ["question"], model: "same-model" }],
        ]);
        const returned = new HypaProcesser(job(endpointB), "custom", endpointA);
        expect(await returned.getCachedQueries(queries)).toEqual([
            [1, 0],
            [1, 0],
        ]);
        expect(await new HypaProcesser(job(endpointB, "rotated-key")).getCachedQueries(queries)).toEqual([
            [0, 1],
            [0, 1],
        ]);
        expect(calls).toHaveLength(2);
    });

    it("refreshes V2 documents and queries for an explicit custom endpoint and reuses them through settings and key rotations", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const endpointA = "http://embed.test/v1/embeddings";
        const endpointB = "http://other-embed.test/v1/embeddings";
        const fetchImpl = fakeFetch({
            calls,
            answer: (call) => {
                const vectors: Record<string, number[]> =
                    call.url === endpointA
                        ? { left: [1, 0], right: [0, 1], query: [1, 0] }
                        : { left: [1, 1], right: [0, 2], query: [0, 1] };
                return { body: { data: call.body.input.map((text: string) => ({ embedding: vectors[text] })) } };
            },
        });
        const job = (url: string, key = CUSTOM_KEY) =>
            env({ cache: shared, fetch: fetchImpl, db: { hypaCustomSettings: { url, key, model: "same-model" } } });
        const items = [
            { id: "left", content: "left" },
            { id: "right", content: "right" },
        ];
        const first = new HypaProcessorV2(job(endpointA));
        await first.addTexts(items);
        const [initial] = await first.similaritySearchScoredBatch(["query"]);
        expect(initial.map(([item]) => item.content)).toEqual(["left", "right"]);
        const switched = new HypaProcessorV2(job(endpointA), { customEmbeddingUrl: endpointB });
        await switched.addTexts(items);
        expect(Array.from(switched.vectors.values(), ({ embedding }) => embedding)).toEqual([
            [1, 1],
            [0, 2],
        ]);
        const [ranked] = await switched.similaritySearchScoredBatch(["query"]);
        expect(ranked.map(([item]) => item.content)).toEqual(["right", "left"]);
        expect(calls.map(({ url, body }) => [url, body])).toEqual([
            [endpointA, { input: ["left", "right"], model: "same-model" }],
            [endpointA, { input: ["query"], model: "same-model" }],
            [endpointB, { input: ["left", "right"], model: "same-model" }],
            [endpointB, { input: ["query"], model: "same-model" }],
        ]);

        for (const [url, key, expected] of [
            [endpointA, CUSTOM_KEY, ["left", "right"]],
            [endpointB, CUSTOM_KEY, ["right", "left"]],
            [endpointB, "rotated-key", ["right", "left"]],
        ] as const) {
            const warm = new HypaProcessorV2(job(url, key));
            await warm.addTexts(items);
            const [cached] = await warm.similaritySearchScoredBatch(["query"]);
            expect(cached.map(([item]) => item.content)).toEqual(expected);
        }
        expect(calls).toHaveLength(4);
    });

    it("shares custom vectors across URL credentials and key changes without putting credentials in cache keys", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const gets = vi.spyOn(shared, "getMany");
        const sets = vi.spyOn(shared, "set");
        const fetchImpl = fakeFetch({ calls });
        const job = (url: string, key: string) =>
            env({ cache: shared, fetch: fetchImpl, db: { hypaCustomSettings: { url, key, model: "same-model" } } });
        const urls = [
            "http://embed.test/v1/embeddings",
            "http://url-user-secret:url-password-secret@embed.test/v1/embeddings",
            "http://embed.test/v1/embeddings?key=url-query-secret",
            "http://embed.test/v1/embeddings#url-fragment-secret",
            "http://url-user-secret:url-password-secret@embed.test/v1/embeddings?key=url-query-secret#url-fragment-secret",
        ];
        const items = [{ id: "v2-document", content: "v2 document" }];
        const firstJob = job(urls[0], "api-key-secret");
        await new HypaProcesser(firstJob).addText(["document"]);
        await new HypaProcesser(firstJob).getCachedQueries(["question"]);
        const firstV2 = new HypaProcessorV2(firstJob);
        await firstV2.addTexts(items);
        await firstV2.similaritySearchScoredBatch(["v2 query"]);
        expect(calls).toHaveLength(4);

        for (const url of urls) {
            calls.length = 0;
            const nextJob = job(url, "rotated-api-key-secret");
            const documents = new HypaProcesser(nextJob);
            await documents.addText(["document"]);
            expect(documents.vectors.map(({ embedding }) => embedding)).toEqual([vector("document")]);
            const loaded = new HypaProcesser(nextJob);
            expect(loaded.loadCachedDocuments(["document"]), url).toEqual([]);
            expect(await new HypaProcesser(nextJob).getCachedQueries(["question"])).toEqual([vector("question")]);
            const nextV2 = new HypaProcessorV2(nextJob);
            await nextV2.addTexts(items);
            const [ranked] = await nextV2.similaritySearchScoredBatch(["v2 query"]);
            expect(ranked[0][0].content).toBe("v2 document");
            expect(calls, url).toHaveLength(0);
        }
        const keys = [...gets.mock.calls, ...sets.mock.calls].map(([key]) => key).join("\n");
        for (const secret of [
            "url-user-secret",
            "url-password-secret",
            "url-query-secret",
            "url-fragment-secret",
            "api-key-secret",
            "rotated-api-key-secret",
        ]) {
            expect(keys).not.toContain(secret);
        }
    });

    it.each(["addText", "loadCachedDocuments", "addTexts"] as const)(
        "%s isolates cached vectors across jobs and refreshes used_at only after a minute",
        async (method) => {
            const dir = mkdtempSync(path.join(os.tmpdir(), "risu-embeddings-"));
            dirs.push(dir);
            const file = path.join(dir, "vectors.sqlite");
            let now = 0;
            const texts = Array.from({ length: 300 }, (_, index) => `document ${index}`);
            const seed = createVectorCache({ file, now: () => now });
            for (const text of texts) seed.set(`${text}|ada`, vector(text), seed.generation());
            seed.close();
            const shared = createVectorCache({ file, now: () => now });
            caches.push(shared);
            const calls: Call[] = [];
            const db = new DatabaseSync(file, { readOnly: true });
            try {
                const usedAts: unknown[] = [];
                for (now of [61_000, 121_000, 121_001]) {
                    const job = env({ cache: shared, db: { hypaModel: "ada" }, fetch: fakeFetch({ calls }) });
                    const processor = method === "addTexts" ? new HypaProcessorV2(job) : new HypaProcesser(job);
                    if (processor instanceof HypaProcessorV2) {
                        await processor.addTexts(texts.map((content) => ({ content, id: content })));
                    } else if (method === "addText") {
                        await processor.addText(texts);
                    } else {
                        expect(processor.loadCachedDocuments(texts)).toEqual([]);
                    }
                    const loaded = [...processor.vectors.values()];
                    expect(loaded.map(({ content }) => content)).toEqual(texts);
                    expect(loaded.map(({ embedding }) => embedding)).toEqual(texts.map(vector));
                    loaded[0].embedding[0] = -1;
                    usedAts.push(db.prepare("SELECT DISTINCT used_at FROM vectors").all());
                }
                expect(calls).toEqual([]);
                expect(usedAts).toEqual([[{ used_at: 61_000 }], [{ used_at: 61_000 }], [{ used_at: 121_001 }]]);
            } finally {
                db.close();
            }
        },
    );

    it("loads 2,000 warm texts with linear work and admits each cold or warm text once", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const e = env({ cache: shared, fetch: fakeFetch({ calls }) });
        const texts = Array.from({ length: 2_000 }, (_, i) => `t${i}`);
        const cold = new HypaProcesser(e);
        await cold.addText([texts[0], ...texts]);
        expect(calls.flatMap(({ body }) => body.input)).toEqual(texts);
        expect(cold.vectors.map(({ content }) => content)).toEqual(texts);

        calls.length = 0;
        const lookups = vi.spyOn(shared, "getMany");
        const warm = new HypaProcesser(e);
        let contentReads = 0;
        // Instrument entries as they are admitted, so a scan during the first warm call is counted too.
        warm.vectors = new Proxy(warm.vectors, {
            set(target, property, value, receiver) {
                if (typeof property === "string" && /^\d+$/.test(property)) {
                    const content = value.content;
                    value = {
                        ...value,
                        get content() {
                            contentReads++;
                            return content;
                        },
                    };
                }
                return Reflect.set(target, property, value, receiver);
            },
        });
        await warm.addText(texts);
        expect(contentReads).toBeLessThanOrEqual(3 * texts.length);
        expect(lookups.mock.calls.map(([keys]) => keys.length)).toEqual([texts.length]);
        expect(warm.vectors.map(({ content }) => content)).toEqual(texts);
        expect(calls).toHaveLength(0);

        contentReads = 0;
        lookups.mockClear();
        await warm.addText(texts);
        expect(warm.vectors).toHaveLength(texts.length);
        expect(contentReads).toBeLessThanOrEqual(3 * texts.length);
        expect(lookups).not.toHaveBeenCalled();
        expect(calls).toHaveLength(0);
    });
});

describe("what a provider answers", () => {
    const malformed = [
        ["fewer vectors than inputs", { data: [{ embedding: [1, 2] }] }],
        ["a non-finite number", { data: [{ embedding: [1, NaN] }, { embedding: [1, 2] }] }],
        ["mixed lengths", { data: [{ embedding: [1, 2] }, { embedding: [1, 2, 3] }] }],
        ["a missing embedding", { data: [{ embedding: [1, 2] }, {}] }],
        ["an empty vector", { data: [{ embedding: [] }, { embedding: [] }] }],
        ["data that is not a list", { data: "nope" }],
        ["a string in a vector", { data: [{ embedding: [1, "2"] }, { embedding: [1, 2] }] }],
    ] as const;

    for (const [label, body] of malformed) {
        it(`refuses ${label} and caches nothing`, async () => {
            const calls: Call[] = [];
            const shared = cache();
            const e = env({ cache: shared, fetch: fakeFetch({ calls, answer: () => ({ body }) }) });
            await expect(new HypaProcesser(e).addText(["a", "b"])).rejects.toThrow(
                "The embedding provider returned malformed vectors",
            );
            expect(shared.storedStats().rows).toBe(0);
            // The next processor asks again.
            await new HypaProcesser(e).addText(["a", "b"]).catch(() => {});
            expect(calls).toHaveLength(2);
        });
    }

    it("rejects a JSON number that overflows to infinity before caching the vector", async () => {
        const shared = cache();
        const e = env({
            cache: shared,
            fetch: fakeFetch({ calls: [], answer: () => ({ raw: '{"data":[{"embedding":[1,1e309]}]}' }) }),
        });

        await expect(new HypaProcesser(e).addText(["document"])).rejects.toThrow(
            "The embedding provider returned malformed vectors",
        );
        expect(shared.storedStats().rows).toBe(0);
    });

    it("refuses malformed Voyage answers (a missing group as a count error, a missing query vector)", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const e = env({
            cache: shared,
            fetch: fakeFetch({
                calls,
                answer: (call) =>
                    call.body.input_type === "document"
                        ? { body: { data: [{ data: [{ embedding: [1, 0] }] }] } }
                        : { body: { data: [{ data: [] }] } },
            }),
            db: { hypaModel: "voyageContext3" },
        });
        await expect(new HypaProcesser(e).addText(["a", "b"])).rejects.toMatchObject({
            name: "ContextualEmbeddingCountError",
        });
        const processor = new HypaProcesser(e);
        await processor.addText(["document"]);
        await expect(processor.similaritySearch("q")).rejects.toThrow("malformed vectors");
        expect(shared.storedStats().rows).toBe(1);
    });

    it("leaves the keys out of an error text: plain, JSON-escaped, and URL-encoded; a whitespace-only key is not one", async () => {
        for (const hypaModel of ["custom", "openai3small", "voyage4"] as const) {
            const body = { error: { message: `model not found: ${CUSTOM_KEY}` } };
            const missingData = env({
                db: { hypaModel },
                fetch: fakeFetch({ calls: [], answer: () => ({ status: 200, body }) }),
            });
            const message = JSON.stringify({ error: { message: "model not found: [redacted]" } });
            await expect(new HypaProcesser(missingData).getEmbeds("t")).rejects.toMatchObject({ message });
            await expect(new HypaProcessorV2(missingData).addTexts([{ id: "t", content: "t" }])).rejects.toMatchObject({
                message,
            });
        }
        const echo = (key: string) =>
            `bad key ${key} / ${JSON.stringify(key).slice(1, -1)} / ${encodeURIComponent(key)} / unrelated text`;
        const custom = env({
            fetch: fakeFetch({ calls: [], answer: () => ({ status: 401, body: { error: echo(CUSTOM_KEY) } }) }),
        });
        const customError = await new HypaProcesser(custom).addText(["t"]).then(
            () => "",
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
        expect(customError).not.toContain(CUSTOM_KEY);
        expect(customError).not.toContain(encodeURIComponent(CUSTOM_KEY));
        expect(customError).toContain("[redacted]");
        expect(customError).toContain("unrelated text");
        const memory = env({
            fetch: fakeFetch({ calls: [], answer: () => ({ status: 401, body: { error: echo(MEMORY_KEY) } }) }),
        });
        const memoryError = await new HypaProcesser(memory, "ada").addText(["t"]).then(
            () => "",
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
        expect(memoryError).not.toContain(MEMORY_KEY);
        expect(memoryError).not.toContain(JSON.stringify(MEMORY_KEY).slice(1, -1));
        expect(memoryError).toContain("[redacted]");
        const voyage = env({
            fetch: fakeFetch({ calls: [], answer: () => ({ status: 401, body: { error: echo(VOYAGE_KEY) } }) }),
            db: { hypaModel: "voyageContext3" },
        });
        await expect(new HypaProcesser(voyage).addText(["t"])).rejects.not.toThrow(VOYAGE_KEY);
        // A whitespace-only unused key: the spaces of an ordinary text survive, and `carries` is false.
        const spaces = env({
            db: { voyageApiKey: " ", hypaCustomSettings: { url: "http://e.test", key: "  ", model: "" } },
        });
        expect(spaces.redact("a legitimate summary.")).toBe("a legitimate summary.");
        expect(spaces.carries({ choices: [{ text: "a legitimate summary." }] })).toBe(false);
        // The usable key in any depth or form is carried.
        expect(spaces.carries({ choices: [{ text: `x ${MEMORY_KEY} y` }] })).toBe(true);
        expect(spaces.carries(JSON.stringify({ k: MEMORY_KEY }))).toBe(true);
        expect(spaces.carries({ [MEMORY_KEY]: 1 })).toBe(true);
        expect(spaces.redact(`k=${encodeURIComponent(MEMORY_KEY)}`)).toBe("k=[redacted]");
    });

    it("postJson: strictJson makes a body that is not JSON a failure with the text; otherwise the text is the data with the response's ok", async () => {
        const text = env({ fetch: fakeFetch({ calls: [], answer: () => ({ raw: "not json" }) }) });
        expect(await postJson(text, "http://x.test", { body: {} }, { strictJson: true })).toEqual({
            ok: false,
            data: "not json",
        });
        expect(await postJson(text, "http://x.test", { body: {} })).toEqual({ ok: true, data: "not json" });
        const failing = env({ fetch: fakeFetch({ calls: [], answer: () => ({ raw: "down", status: 503 }) }) });
        expect(await postJson(failing, "http://x.test", { body: {} })).toEqual({ ok: false, data: "down" });
        const rejecting = env({ fetch: fakeFetch({ calls: [], reject: new Error("ECONNREFUSED") }) });
        expect(await postJson(rejecting, "http://x.test", { body: {} })).toEqual({
            ok: false,
            data: "Error: ECONNREFUSED",
        });
        const calls: Call[] = [];
        const ok = env({ fetch: fakeFetch({ calls, answer: () => ({ body: { fine: 1 } }) }) });
        expect(await postJson(ok, "http://x.test", { headers: { Authorization: "Bearer k" }, body: { a: 1 } })).toEqual(
            { ok: true, data: { fine: 1 } },
        );
        expect(calls[0].headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer k" });
        expect(calls[0].body).toEqual({ a: 1 });
    });
});

describe("the job's end and the cache's generation", () => {
    it("an abort before the answer is used rejects with the reason and stores nothing", async () => {
        const controller = new AbortController();
        const shared = cache();
        const e = env({
            cache: shared,
            signal: controller.signal,
            fetch: fakeFetch({
                calls: [],
                answer: async (call) => {
                    controller.abort(new Error("the job ended"));
                    return defaultAnswer(call);
                },
            }),
        });
        await expect(new HypaProcesser(e).addText(["t"])).rejects.toThrow("the job ended");
        expect(shared.storedStats().rows).toBe(0);
        // Already aborted: nothing is sent.
        const calls: Call[] = [];
        const aborted = env({ cache: shared, signal: controller.signal, fetch: fakeFetch({ calls }) });
        await expect(new HypaProcesser(aborted).addText(["u"])).rejects.toThrow("the job ended");
        expect(calls).toHaveLength(0);
        await expect(postJson(aborted, "http://x.test", { body: {} })).rejects.toThrow("the job ended");
    });

    it("drops a cache write of a job bound before the cache was cleared, so the next job asks again", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const service = createEmbeddings({
            cache: shared,
            transformers: fakeTransformers(),
            fetchImpl: fakeFetch({ calls }),
        });
        const db: EmbeddingEnv["db"] = {
            hypaModel: "custom",
            hypaCustomSettings: { url: "http://e.test", key: "", model: "" },
            voyageApiKey: "",
        };
        const early = service.forJob({ db, supaMemoryKey: "", signal: new AbortController().signal });
        shared.sync("restored");
        await new HypaProcesser(early).addText(["t"]);
        expect(shared.storedStats().rows).toBe(0);
        const late = service.forJob({ db, supaMemoryKey: "", signal: new AbortController().signal });
        await new HypaProcesser(late).addText(["t"]);
        expect(calls).toHaveLength(2);
        expect(shared.storedStats().rows).toBe(1);
    });
});

describe("the memory limiter's retry lifecycle", () => {
    it("cancels the retry and queued tasks once, keeps active work, and gives a fresh batch the original rate window", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        let release!: (value: string) => void;
        const held = new Promise<string>((resolve) => {
            release = resolve;
        });
        const limiter = new TaskRateLimiter({ tasksPerMinute: 2, maxConcurrentTasks: 2 });
        const queued = vi.fn<() => Promise<string>>().mockResolvedValue("unexpected");
        const settled = vi.fn<(value: unknown) => void>();
        try {
            const active = limiter.executeTask(() => held);
            await limiter.executeTask(async () => "spent quota");
            const pending = limiter.executeBatch([queued, queued]).then((value) => {
                settled(value);
                return value;
            });
            await vi.advanceTimersByTimeAsync(10_000);
            expect(vi.getTimerCount()).toBe(1);
            limiter.cancelPendingTasks("cancelled by user");
            limiter.cancelPendingTasks("cancel again");
            const result = await pending;
            expect(result).toEqual({
                results: [
                    { success: false, error: new TaskCanceledError("cancelled by user") },
                    { success: false, error: new TaskCanceledError("cancelled by user") },
                ],
            });
            expect(settled).toHaveBeenCalledTimes(1);
            expect(queued).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);

            const fresh = vi.fn<() => Promise<string>>().mockResolvedValue("fresh");
            const next = limiter.executeBatch([fresh]);
            expect(vi.getTimerCount()).toBe(1);
            await vi.advanceTimersByTimeAsync(49_999);
            expect(fresh).not.toHaveBeenCalled();
            release("active completed");
            await expect(active).resolves.toEqual({ success: true, data: "active completed" });
            await vi.advanceTimersByTimeAsync(101);
            await expect(next).resolves.toEqual({ results: [{ success: true, data: "fresh" }] });
            expect(fresh).toHaveBeenCalledTimes(1);
            expect(queued).not.toHaveBeenCalled();
            expect(settled).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            release("cleanup");
            limiter.cancelPendingTasks("cleanup");
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("removes the minute retry on fail-fast without running or resettling the cancelled queue", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        let reject!: (reason: Error) => void;
        const held = new Promise<string>((_resolve, fail) => {
            reject = fail;
        });
        const limiter = new TaskRateLimiter({ tasksPerMinute: 2, maxConcurrentTasks: 2 });
        const queued = vi.fn<() => Promise<string>>().mockResolvedValue("unexpected");
        const settled = vi.fn<(value: unknown) => void>();
        try {
            const failed = limiter.executeTask(() => held);
            await limiter.executeTask(async () => "spent quota");
            const pending = limiter.executeBatch([queued, queued]).then((value) => {
                settled(value);
                return value;
            });
            await vi.advanceTimersByTimeAsync(0);
            expect(vi.getTimerCount()).toBe(1);
            const error = new Error("provider failed");
            reject(error);
            await expect(failed).resolves.toEqual({ success: false, error });
            const result = await pending;
            expect(result).toEqual({
                results: [
                    { success: false, error: expect.any(TaskCanceledError) },
                    { success: false, error: expect.any(TaskCanceledError) },
                ],
            });
            expect(vi.getTimerCount()).toBe(0);
            await vi.advanceTimersByTimeAsync(61_000);
            expect(queued).not.toHaveBeenCalled();
            expect(settled).toHaveBeenCalledTimes(1);
        } finally {
            reject(new Error("cleanup"));
            limiter.cancelPendingTasks("cleanup");
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });
});

describe("HypaProcessorV2", () => {
    it("misses legacy context keys and warmly reuses separate vectors for old 32-bit collisions", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const e = env({
            cache: shared,
            db: { hypaModel: "voyageContext3" },
            fetch: fakeFetch({
                calls,
                answer: (call) => ({
                    body: {
                        data: call.body.inputs.map((group: string[]) => ({
                            data: group.map(() => ({ embedding: group[1] === "473817d277027566" ? [1, 0] : [0, 1] })),
                        })),
                    },
                }),
            }),
        });
        const oldKey = `shared|voyageContext3|voyageContext3|ctx:${(0xa7bbb898).toString(36)}|chunk-cache-v2|index:0`;
        shared.set(oldKey, [99, 99], e.generation);
        const groups = [
            ["shared", "473817d277027566"],
            ["shared", "5da0dcafcfa539c6"],
        ];
        const hashes = ["1940fe3a49b2e9", "0e84d4b5c73f2e"];
        for (const cacheState of ["cold", "warm"]) {
            for (const [index, group] of groups.entries()) {
                const processor = new HypaProcessorV2<{ group: string }>(e);
                const metadata = { group: `group-${index}` };
                await processor.addTexts(
                    group.map((content, position) => ({ id: String(position), content, metadata })),
                );
                const expected = index === 0 ? [1, 0] : [0, 1];
                expect(processor.vectors.get("0")?.embedding, cacheState).toEqual(expected);
                expect(
                    shared.get(`shared|voyageContext3|voyageContext3|ctx:${hashes[index]}|chunk-cache-v2|index:0`),
                ).toEqual(expected);
            }
            expect(calls).toHaveLength(2);
        }
        expect(calls.map(({ body }) => body.inputs)).toEqual(groups.map((group) => [group]));
        expect(shared.get(oldKey)).toEqual([99, 99]);
    });

    type Meta = { group: string };

    it.each(["custom", "nomic"] as const)(
        "embeds identical %s misses once and ranks both IDs with their own metadata",
        async (model) => {
            const calls: Call[] = [];
            const runs: { texts: string[]; model: string }[] = [];
            const e = env({
                db: { hypaModel: model },
                fetch: fakeFetch({ calls }),
                transformers: fakeTransformers(runs),
            });
            const processor = new HypaProcessorV2<Meta>(e);
            const items = [
                { id: "first", content: "shared", metadata: { group: "a" } },
                { id: "second", content: "shared", metadata: { group: "b" } },
            ];
            await processor.addTexts(items);
            expect([...calls.map(({ body }) => body.input), ...runs.map(({ texts }) => texts)]).toEqual([["shared"]]);
            const [ranked] = await processor.similaritySearchScoredBatch(["shared"]);
            expect(ranked.map(([{ id, content, metadata }]) => ({ id, content, metadata }))).toEqual(items);
            expect(ranked[0][0].embedding).toEqual(ranked[1][0].embedding);
            expect(ranked[0][1]).toBeCloseTo(1);
        },
    );

    it("embeds API texts in chunks of 50 through the rate limiter, keeps metadata, and gives a cache hit the client's shape (no id)", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const e = env({ cache: shared, fetch: fakeFetch({ calls }) });
        const processor = new HypaProcessorV2<Meta>(e, {
            rateLimiter: new TaskRateLimiter({ tasksPerMinute: 1000, maxConcurrentTasks: 4 }),
        });
        const progress: number[] = [];
        processor.progressCallback = (n) => progress.push(n);
        const items = Array.from({ length: 60 }, (_, i) => ({
            id: `s${i}`,
            content: `text ${i}`,
            metadata: { group: "g" },
        }));
        await processor.addTexts(items);
        expect(calls.map((call) => call.body.input.length).sort()).toEqual([10, 50]);
        expect(processor.vectors.size).toBe(60);
        expect(processor.vectors.get("s3")).toEqual({
            id: "s3",
            content: "text 3",
            embedding: vector("text 3"),
            metadata: { group: "g" },
        });
        expect(shared.get(`text 3|custom-emb-model|${endpointV2("/v1/embeddings")}`)).toEqual(vector("text 3"));
        // A hit of another processor: the cached object with the new metadata, and no `id` of its own.
        const warm = new HypaProcessorV2<Meta>(e);
        await warm.addTexts([{ id: "other", content: "text 3", metadata: { group: "h" } }]);
        expect(calls).toHaveLength(2);
        expect(warm.vectors.get("other")).toEqual({
            content: "text 3",
            embedding: vector("text 3"),
            metadata: { group: "h" },
        });
        // The queries: duplicates sent once, each answered with a ranking by cosine, in the asked order.
        const results = await warm.similaritySearchScoredBatch(["q1", "q2", "q1"]);
        expect(calls.at(-1)!.body.input).toEqual(["q1", "q2"]);
        expect(results).toHaveLength(3);
        expect(results[0]).toBe(results[2]);
        expect(results[0][0][0].content).toBe("text 3");
        const cosine = (a: number[], b: number[]) =>
            a.reduce((s, x, i) => s + x * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));
        expect(results[0][0][1]).toBeCloseTo(cosine(vector("q1"), vector("text 3")), 12);
        expect(results[1][0][1]).toBeCloseTo(cosine(vector("q2"), vector("text 3")), 12);
        expect(warm.vectors.size).toBe(1);
        expect(await warm.similaritySearchScoredBatch([])).toEqual([]);
    });

    it("runs a local model one chunk at a time with the progress callback and float32 vectors", async () => {
        const runs: { texts: string[]; model: string }[] = [];
        const e = env({ transformers: fakeTransformers(runs), db: { hypaModel: "nomic" } });
        const processor = new HypaProcessorV2<Meta>(e);
        const progress: number[] = [];
        processor.progressCallback = (n) => progress.push(n);
        const items = Array.from({ length: 25 }, (_, i) => ({ id: `l${i}`, content: `local ${i}` }));
        await processor.addTexts(items);
        expect(runs.every((run) => run.model === "nomic-ai/nomic-embed-text-v1.5")).toBe(true);
        expect(runs.reduce((n, run) => n + run.texts.length, 0)).toBe(25);
        expect(progress).toEqual(runs.map((_, i) => runs.length - i - 1));
        expect(processor.vectors.get("l0")!.embedding).toBeInstanceOf(Float32Array);
        expect(e.cache.get("local 0|nomic")).toBeInstanceOf(Float32Array);
    });

    it("keeps repeated contextual text under distinct positional keys and ranks each chunk by its own vector", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const e = env({
            cache: shared,
            db: { hypaModel: "voyageContext3" },
            fetch: fakeFetch({
                calls,
                answer: (call) => ({
                    body: {
                        data: call.body.inputs.map((group: string[]) => ({
                            data: group.map((_text, index) => ({ embedding: index === 0 ? [1, 0] : [0, 1] })),
                        })),
                    },
                }),
            }),
        });
        const metadata = { group: "repeated" };
        const items = [
            { id: "first", content: "same text", metadata },
            { id: "second", content: "same text", metadata },
        ];
        const baseKey = `same text|voyageContext3|voyageContext3|ctx:${contextHash(["same text", "same text"])}`;

        for (const state of ["cold", "warm"]) {
            const processor = new HypaProcessorV2<Meta>(e);
            await processor.addTexts(items);
            expect(shared.get(`${baseKey}|chunk-cache-v2|index:0`), state).toEqual([1, 0]);
            expect(shared.get(`${baseKey}|chunk-cache-v2|index:1`), state).toEqual([0, 1]);
            const [ranked] = await processor.similaritySearchScoredBatch(["query"]);
            expect(
                ranked.map(([chunk, score]) => [chunk.id, chunk.embedding, score]),
                state,
            ).toEqual([
                ["first", [1, 0], 1],
                ["second", [0, 1], 0],
            ]);
        }
        const documents = calls.filter((call) => call.body.input_type === "document");
        expect(documents).toHaveLength(1);
        expect(documents[0].body.inputs).toEqual([["same text", "same text"]]);
    });

    it("re-embeds a partially cached contextual group in its original order and replaces both positional vectors", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const fetchImpl = fakeFetch({
            calls,
            answer: (call) => ({
                body: {
                    data: call.body.inputs.map((group: string[]) => ({
                        data: group.map((text, index) => ({
                            embedding: [index + 1, (text === "A" ? 10 : 20) + calls.length],
                        })),
                    })),
                },
            }),
        });
        const metadata = { group: "ordered" };
        const items = [
            { id: "a", content: "A", metadata },
            { id: "b", content: "B", metadata },
        ];
        const hash = contextHash(["A", "B"]);
        const keyA = `A|voyageContext3|voyageContext3|ctx:${hash}|chunk-cache-v2|index:0`;
        const keyB = `B|voyageContext3|voyageContext3|ctx:${hash}|chunk-cache-v2|index:1`;
        const cold = new HypaProcessorV2<Meta>(
            env({ cache: shared, fetch: fetchImpl, db: { hypaModel: "voyageContext3" } }),
        );
        await cold.addTexts(items);
        expect(shared.get(keyA)).toEqual([1, 11]);
        expect(shared.get(keyB)).toEqual([2, 21]);

        // VectorCache has no per-key delete: rebuild the warmed cache with only A retained.
        const retained = shared.get(keyA)!;
        shared.sync("restored");
        shared.set(keyA, retained, shared.generation());
        expect(shared.get(keyB)).toBeNull();
        const warm = new HypaProcessorV2<Meta>(
            env({ cache: shared, fetch: fetchImpl, db: { hypaModel: "voyageContext3" } }),
        );
        const before = calls.length;
        await warm.addTexts(items);

        const documents = calls.slice(before).filter((call) => call.body.input_type === "document");
        expect(documents).toHaveLength(1);
        expect.soft(documents[0].body.inputs).toEqual([["A", "B"]]);
        expect.soft(shared.get(keyA)).toEqual([1, 12]);
        expect.soft(shared.get(keyB)).toEqual([2, 22]);
        expect(shared.storedStats().rows).toBe(2);
    });

    it("refreshes contextual vectors when the same ids change order or content and reuses identical groups in memory", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const processor = new HypaProcessorV2<Meta>(
            env({
                cache: shared,
                db: { hypaModel: "voyageContext3" },
                fetch: fakeFetch({
                    calls,
                    answer: (call) => ({
                        body: {
                            data: call.body.inputs.map((group: string[]) => ({
                                data: group.map((_text, index) => ({ embedding: [calls.length, index + 1] })),
                            })),
                        },
                    }),
                }),
            }),
        );
        const metadata = { group: "summary" };
        const a = { id: "a", content: "A", metadata };
        const b = { id: "b", content: "B", metadata };
        await processor.addTexts([a, b]);
        expect(processor.vectors.get("a")?.embedding).toEqual([1, 1]);
        expect(processor.vectors.get("b")?.embedding).toEqual([1, 2]);
        // Remove the persistent cache so the repeated group must hit in memory.
        shared.sync("restored");
        await processor.addTexts([a, b]);
        expect(calls).toHaveLength(1);

        await processor.addTexts([b, a]);
        expect(calls).toHaveLength(2);
        expect(calls[1].body.inputs).toEqual([["B", "A"]]);
        expect(processor.vectors.get("b")?.embedding).toEqual([2, 1]);
        expect(processor.vectors.get("a")?.embedding).toEqual([2, 2]);

        const revised = { ...b, content: "B revised" };
        await processor.addTexts([revised, a]);
        expect(calls).toHaveLength(3);
        expect(calls[2].body.inputs).toEqual([["B revised", "A"]]);
        expect(processor.vectors.get("b")).toMatchObject({ content: "B revised", embedding: [3, 1] });
        expect(processor.vectors.get("a")?.embedding).toEqual([3, 2]);
        await processor.addTexts([revised, a]);
        expect(calls).toHaveLength(3);
    });

    it("limits contextual document requests by concurrency and rate and cancels queued requests on abort", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const controller = new AbortController();
        const reason = new Error("the contextual job ended");
        const calls: Call[] = [];
        let releaseFirst!: () => void;
        let releaseSecond!: () => void;
        const first = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });
        const second = new Promise<void>((resolve) => {
            releaseSecond = resolve;
        });
        const rateLimiter = new TaskRateLimiter({ tasksPerMinute: 2, maxConcurrentTasks: 1 });
        const processor = new HypaProcessorV2<Meta>(
            env({
                signal: controller.signal,
                db: { hypaModel: "voyageContext3" },
                fetch: fakeFetch({
                    calls,
                    answer: async (call) => {
                        await (calls.length === 1 ? first : second);
                        return defaultAnswer(call);
                    },
                }),
            }),
            { rateLimiter },
        );
        // Voyage accepts 1,000 groups per request: these require three requests.
        const items = Array.from({ length: 2001 }, (_, i) => ({
            id: `d${i}`,
            content: `document ${i}`,
            metadata: { group: `g${i}` },
        }));
        const pending = processor.addTexts(items);
        void pending.catch(() => {});
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(calls).toHaveLength(1);
            expect(rateLimiter.queuedTaskCount).toBe(2);
            releaseFirst();
            await vi.advanceTimersByTimeAsync(0);
            expect(calls).toHaveLength(2);
            expect(rateLimiter.queuedTaskCount).toBe(1);
            releaseSecond();
            await vi.advanceTimersByTimeAsync(0);
            // Both requests have finished, but the minute's quota is spent.
            expect(calls).toHaveLength(2);
            expect(rateLimiter.queuedTaskCount).toBe(1);

            controller.abort(reason);
            expect(rateLimiter.queuedTaskCount).toBe(0);
            await expect(pending).rejects.toBe(reason);
            await vi.advanceTimersByTimeAsync(61_000);
            expect(calls).toHaveLength(2);
        } finally {
            controller.abort(reason);
            releaseFirst();
            releaseSecond();
            await vi.advanceTimersByTimeAsync(61_000);
            await pending.catch(() => {});
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("rejects a contextual group missing one vector with ContextualEmbeddingCountError and caches none of the call", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const e = env({
            cache: shared,
            db: { hypaModel: "voyageContext3" },
            fetch: fakeFetch({
                calls,
                answer: (call) => ({
                    body: {
                        data: call.body.inputs.map((group: string[], index: number) => ({
                            // The first group is complete; only the second is one vector short.
                            data: (index === 1 ? group.slice(0, -1) : group).map((text) => ({
                                embedding: vector(text),
                            })),
                        })),
                    },
                }),
            }),
        });
        const groupA = { group: "a" };
        const groupB = { group: "b" };
        const processor = new HypaProcessorV2<Meta>(e);
        await expect(
            processor.addTexts([
                { id: "a1", content: "A", metadata: groupA },
                { id: "a2", content: "B", metadata: groupA },
                { id: "b1", content: "C", metadata: groupB },
                { id: "b2", content: "D", metadata: groupB },
            ]),
        ).rejects.toMatchObject({ name: "ContextualEmbeddingCountError" });
        expect(calls).toHaveLength(1);
        expect(calls[0].body.inputs).toEqual([
            ["A", "B"],
            ["C", "D"],
        ]);
        expect(shared.storedStats().rows).toBe(0);
    });

    it("groups contextual documents by metadata identity and keys them with the group hash, the position, and the key version", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const e = env({ cache: shared, fetch: fakeFetch({ calls }), db: { hypaModel: "voyageContext3" } });
        const groupA = { group: "a" };
        const groupB = { group: "b" };
        const first = new HypaProcessorV2<Meta>(e);
        await first.addTexts([
            { id: "a1", content: "alpha one", metadata: groupA },
            { id: "b1", content: "beta one", metadata: groupB },
            { id: "a2", content: "alpha two", metadata: groupA },
        ]);
        expect(calls[0].body).toEqual({
            model: "voyage-context-3",
            inputs: [["alpha one", "alpha two"], ["beta one"]],
            input_type: "document",
        });
        // The client's V2 key: `<text>|<model>` plus the provider's suffix, which names the model again,
        // plus `|ctx:<hash>` for a group of more than one text; the server adds the key version and the
        // position in the group.
        const hashA = contextHash(["alpha one", "alpha two"]);
        expect(shared.get(`alpha one|voyageContext3|voyageContext3|ctx:${hashA}|chunk-cache-v2|index:0`)).toEqual(
            vector("alpha one"),
        );
        expect(shared.get(`alpha two|voyageContext3|voyageContext3|ctx:${hashA}|chunk-cache-v2|index:1`)).toEqual(
            vector("alpha two"),
        );
        expect(shared.get(`alpha one|voyageContext3|voyageContext3|ctx:${hashA}`)).toBeNull();
        expect(shared.get(`alpha one|voyageContext3|ctx:${hashA}|chunk-cache-v2|index:0`)).toBeNull();
        // A group of one has no `|ctx:` part.
        expect(shared.get("beta one|voyageContext3|voyageContext3|chunk-cache-v2|index:0")).toEqual(vector("beta one"));
        // Warm, the same groups: no request.
        const warm = new HypaProcessorV2<Meta>(e);
        const again = { group: "a" };
        await warm.addTexts([
            { id: "a1", content: "alpha one", metadata: again },
            { id: "a2", content: "alpha two", metadata: again },
        ]);
        expect(calls).toHaveLength(1);
        // A group with a new member has a new group hash: every key misses and the whole group is embedded.
        const grown = new HypaProcessorV2<Meta>(e);
        const groupC = { group: "c" };
        await grown.addTexts([
            { id: "a1", content: "alpha one", metadata: groupC },
            { id: "a2", content: "alpha two", metadata: groupC },
            { id: "a3", content: "alpha three", metadata: groupC },
        ]);
        expect(calls[1].body.inputs).toEqual([["alpha one", "alpha two", "alpha three"]]);
        expect(grown.vectors.size).toBe(3);
        expect(
            shared.get(
                `alpha one|voyageContext3|voyageContext3|ctx:${contextHash(["alpha one", "alpha two", "alpha three"])}|chunk-cache-v2|index:0`,
            ),
        ).toEqual(vector("alpha one"));
        // A query has no group: `input_type: "query"`, the plain suffix.
        await grown.similaritySearchScoredBatch(["find alpha"]);
        expect(calls[2].body).toEqual({ inputs: [["find alpha"]], model: "voyage-context-3", input_type: "query" });
    });

    it("keeps a Voyage /v1/embeddings query vector apart from the document vector of the same text", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const e = env({ cache: shared, fetch: fakeFetch({ calls }), db: { hypaModel: "voyage4" } });
        const processor = new HypaProcessorV2<Meta>(e);
        await processor.addTexts([{ id: "d1", content: "same text" }]);
        expect(calls[0].body).toEqual({ input: ["same text"], model: "voyage-4", input_type: "document" });
        expect(shared.get("same text|voyage4")).toEqual(vector("same text"));
        // The cached document vector does not serve the query: it is asked for and kept under `|query`.
        await processor.similaritySearchScoredBatch(["same text"]);
        expect(calls[1].body).toEqual({ input: ["same text"], model: "voyage-4", input_type: "query" });
        expect(shared.get("same text|voyage4|query")).toEqual(vector("same text"));
        // Warm, neither is asked again.
        const warm = new HypaProcessorV2<Meta>(e);
        await warm.addTexts([{ id: "d1", content: "same text" }]);
        await warm.similaritySearchScoredBatch(["same text"]);
        expect(calls).toHaveLength(2);
    });

    it("keeps a contextual query vector apart from the document vector of a one-text group", async () => {
        const calls: Call[] = [];
        const shared = cache();
        const e = env({ cache: shared, fetch: fakeFetch({ calls }), db: { hypaModel: "voyageContext4" } });
        const processor = new HypaProcessorV2<Meta>(e);
        await processor.addTexts([{ id: "d1", content: "same text" }]);
        expect(calls[0].body).toEqual({
            model: "voyage-context-4",
            inputs: [["same text"]],
            input_type: "document",
            output_dimension: 2048,
            output_dtype: "float",
        });
        expect(shared.get("same text|voyageContext4|voyageContext4|dim:2048|chunk-cache-v2|index:0")).toEqual(
            vector("same text"),
        );
        await processor.similaritySearchScoredBatch(["same text"]);
        expect(calls[1].body).toEqual({
            inputs: [["same text"]],
            model: "voyage-context-4",
            input_type: "query",
            output_dimension: 2048,
            output_dtype: "float",
        });
        expect(shared.get("same text|voyageContext4|voyageContext4|dim:2048|query")).toEqual(vector("same text"));
        // Query first, in a fresh cache: the document is still asked for.
        const queryFirst = env({ fetch: fakeFetch({ calls }), db: { hypaModel: "voyageContext4" } });
        const other = new HypaProcessorV2<Meta>(queryFirst);
        await other.addTexts([{ id: "other", content: "other document" }]);
        await other.similaritySearchScoredBatch(["same text"]);
        await other.addTexts([{ id: "d1", content: "same text" }]);
        expect(calls.slice(2).map(({ body }) => [body.input_type, body.inputs])).toEqual([
            ["document", [["other document"]]],
            ["query", [["same text"]]],
            ["document", [["same text"]]],
        ]);
    });

    it("an abort during a rate-limited batch ends the waiting tasks and rejects with the reason", async () => {
        const controller = new AbortController();
        const calls: Call[] = [];
        const shared = cache();
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        let entered!: () => void;
        const first = new Promise<void>((resolve) => {
            entered = resolve;
        });
        const e = env({
            cache: shared,
            signal: controller.signal,
            fetch: fakeFetch({
                calls,
                answer: async (call) => {
                    entered();
                    await held;
                    return defaultAnswer(call);
                },
            }),
        });
        // One request per minute: the second chunk would wait a minute for the window.
        const rateLimiter = new TaskRateLimiter({ tasksPerMinute: 1, maxConcurrentTasks: 1 });
        const processor = new HypaProcessorV2<Meta>(e, { rateLimiter });
        const items = Array.from({ length: 51 }, (_, i) => ({ id: `r${i}`, content: `rate ${i}` }));
        const pending = processor.addTexts(items);
        await first;
        expect(calls).toHaveLength(1);
        expect(rateLimiter.queuedTaskCount).toBe(1);
        // The abort itself ends the waiting task, while the first request is still held (not the
        // limiter's fail-fast after that request fails).
        controller.abort(new Error("the job ended"));
        expect(rateLimiter.queuedTaskCount).toBe(0);
        release();
        await expect(pending).rejects.toThrow("the job ended");
        // The second chunk never went out, and nothing was stored.
        expect(calls).toHaveLength(1);
        expect(shared.storedStats().rows).toBe(0);
    });
});

describe("service-wide cold embedding flights", () => {
    function deferred<T>() {
        let resolve!: (value: T) => void;
        let reject!: (reason: unknown) => void;
        const promise = new Promise<T>((yes, no) => {
            resolve = yes;
            reject = no;
        });
        return { promise, resolve, reject };
    }

    const cleanup: (() => Promise<void>)[] = [];
    let timeout: MockInstance<typeof AbortSignal.timeout>;
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        // Native AbortSignal deadlines do not use Vitest's clock. Tests trigger this boundary explicitly.
        timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(new AbortController().signal);
    });
    afterEach(async () => {
        for (const finish of cleanup.splice(0)) await finish();
        timeout.mockRestore();
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    function flights(transformers = fakeTransformers()) {
        const shared = cache();
        const calls: Call[] = [];
        type Answer = { status?: number; body: unknown };
        const answers: ReturnType<typeof deferred<Answer>>[] = [];
        const pending: Promise<unknown>[] = [];
        const service = createEmbeddings({
            cache: shared,
            transformers,
            fetchImpl: fakeFetch({
                calls,
                answer: (call) => {
                    const answer = deferred<Answer>();
                    answers.push(answer);
                    call.signal!.addEventListener("abort", () => answer.reject(call.signal!.reason), { once: true });
                    return answer.promise;
                },
            }),
        });
        const job = (options: Partial<Parameters<typeof service.forJob>[0]> = {}) =>
            service.forJob({
                db: { hypaModel: "openai3small", voyageApiKey: VOYAGE_KEY } as EmbeddingEnv["db"],
                supaMemoryKey: MEMORY_KEY,
                signal: new AbortController().signal,
                ...options,
            });
        const run = <T>(promise: Promise<T>) => {
            pending.push(promise);
            void promise.catch(() => {});
            return promise;
        };
        const reply = (index: number, answer = defaultAnswer(calls[index])) => answers[index].resolve(answer);
        cleanup.push(async () => {
            // Also release later batches if an assertion failed while the first one was held.
            for (let index = 0; index < answers.length; index++) {
                reply(index);
                await vi.advanceTimersByTimeAsync(0);
            }
            await Promise.allSettled(pending);
        });
        return { shared, calls, answers, job, run, reply };
    }

    it("shares each cold batch across eight callers and a warmer, with independent vectors", async () => {
        const h = flights();
        const texts = Array.from({ length: 51 }, (_, i) => `shared ${i}`);
        const direct = Array.from({ length: 4 }, () => new HypaProcesser(h.job()));
        const retrievals = Array.from({ length: 2 }, () => new HypaProcesser(h.job()));
        const v2 = Array.from({ length: 2 }, () => new HypaProcessorV2(h.job()));
        const warmer = new HypaProcesser(h.job());
        const results = direct.map((p) => h.run(p.getEmbeds(texts, "document")));
        const work = [
            ...results,
            ...retrievals.map((p) => h.run(p.addText(texts))),
            ...v2.map((p) => h.run(p.addTexts(texts.map((content) => ({ id: content, content }))))),
            h.run(warmer.addText(texts)),
        ];
        await vi.advanceTimersByTimeAsync(0);
        expect(h.calls.map(({ body }) => body.input)).toEqual([texts.slice(0, 50), texts.slice(50)]);
        h.reply(0);
        await vi.advanceTimersByTimeAsync(0);
        h.reply(1);
        await Promise.all(work);
        expect(h.calls).toHaveLength(2);
        for (const result of await Promise.all(results)) expect(result).toEqual(texts.map(vector));
        for (const p of [...retrievals, warmer]) expect(p.vectors.map((v) => v.embedding)).toEqual(texts.map(vector));
        for (const p of v2) expect([...p.vectors.values()].map((v) => v.embedding)).toEqual(texts.map(vector));
        const [first, second] = await Promise.all(results);
        first[0][0] = -999;
        expect(second[0]).toEqual(vector(texts[0]));
        expect(warmer.vectors[0].embedding).toEqual(vector(texts[0]));
        expect(h.shared.storedStats().rows).toBe(51);
        await new HypaProcesser(h.job()).addText(texts);
        expect(h.calls).toHaveLength(2);
    });

    it("sends only new overlapping elements and rejects one aborted waiter while the others finish", async () => {
        const h = flights();
        const controller = new AbortController();
        const issuer = h.run(new HypaProcesser(h.job({ signal: controller.signal })).getEmbeds(["a", "b"]));
        const overlap = h.run(new HypaProcesser(h.job()).getCachedQueries(["b", "c"]));
        const survivor = h.run(new HypaProcesser(h.job()).getCachedQueries(["a"]));
        expect(h.calls.map(({ body }) => body.input)).toEqual([["a", "b"], ["c"]]);
        const rejected = vi.fn();
        void issuer.catch(rejected);
        const reason = new Error("only the issuing job stopped");
        controller.abort(reason);
        await vi.advanceTimersByTimeAsync(0);
        expect(rejected).toHaveBeenCalledExactlyOnceWith(reason);
        expect(h.calls.map(({ signal }) => signal!.aborted)).toEqual([false, false]);
        h.reply(1);
        h.reply(0);
        expect(await overlap).toEqual([vector("b"), vector("c")]);
        expect(await survivor).toEqual([vector("a")]);
    });

    it("cancels a physical batch only after all of its logical flights lose their waiters", async () => {
        const h = flights();
        const controllers = Array.from({ length: 3 }, () => new AbortController());
        const reasons = controllers.map((_, i) => new Error(`job ${i} stopped`));
        const rejected = controllers.map(() => vi.fn());
        const work = [["a", "b"], ["b", "c"], ["a"]].map((texts, i) => {
            const promise = h.run(new HypaProcesser(h.job({ signal: controllers[i].signal })).getEmbeds(texts));
            void promise.catch(rejected[i]);
            return promise;
        });
        expect(h.calls.map(({ body }) => body.input)).toEqual([["a", "b"], ["c"]]);
        controllers[0].abort(reasons[0]);
        await vi.advanceTimersByTimeAsync(0);
        expect(rejected[0]).toHaveBeenCalledExactlyOnceWith(reasons[0]);
        expect(h.calls.map(({ signal }) => signal!.aborted)).toEqual([false, false]);
        controllers[1].abort(reasons[1]);
        await vi.advanceTimersByTimeAsync(0);
        expect(rejected[1]).toHaveBeenCalledExactlyOnceWith(reasons[1]);
        // The [c] batch is abandoned, but [a,b] still has the third job waiting for a.
        expect(h.calls.map(({ signal }) => signal!.aborted)).toEqual([false, true]);
        controllers[2].abort(reasons[2]);
        await Promise.allSettled(work);
        expect(rejected[2]).toHaveBeenCalledExactlyOnceWith(reasons[2]);
        expect(h.calls.map(({ signal }) => signal!.aborted)).toEqual([true, true]);
        const retry = h.run(new HypaProcesser(h.job()).getEmbeds(["a", "b"]));
        expect(h.calls).toHaveLength(3);
        h.reply(2);
        expect(await retry).toEqual([vector("a"), vector("b")]);
    });

    it("separates query, document and ordered contextual groups even when texts or HTTP bodies match", async () => {
        const h = flights();
        const query = h.run(new HypaProcesser(h.job()).getEmbeds(["a", "b"], "query"));
        const document = h.run(new HypaProcesser(h.job()).getEmbeds(["a", "b"], "document"));
        const queryJoiner = h.run(new HypaProcesser(h.job()).getCachedQueries(["a", "b"]));
        expect(h.calls.map(({ body }) => body)).toEqual([
            { input: ["a", "b"], model: "text-embedding-3-small" },
            { input: ["a", "b"], model: "text-embedding-3-small" },
        ]);
        const provider = () => getContextProvider(h.job(), "voyageContext3")!;
        const group = h.run(provider().embedDocumentGroups([["a", "b"]]));
        const groupJoiner = h.run(provider().embedDocumentGroups([["a", "b"], ["b", "a"], ["a"]]));
        const contextualQuery = h.run(provider().embedQueries(["a"]));
        const contextualQueryJoiner = h.run(provider().embedQueries(["a"]));
        expect(h.calls.slice(2).map(({ body }) => body)).toEqual([
            { model: "voyage-context-3", inputs: [["a", "b"]], input_type: "document" },
            { model: "voyage-context-3", inputs: [["b", "a"], ["a"]], input_type: "document" },
            { model: "voyage-context-3", inputs: [["a"]], input_type: "query" },
        ]);
        // Distinct answers make accidentally using another kind's flight observable.
        h.reply(0, { body: { data: [{ embedding: [1, 0] }, { embedding: [2, 0] }] } });
        h.reply(1, { body: { data: [{ embedding: [0, 1] }, { embedding: [0, 2] }] } });
        h.reply(2, { body: { data: [{ data: [{ embedding: [3, 1] }, { embedding: [3, 2] }] }] } });
        h.reply(3, {
            body: {
                data: [{ data: [{ embedding: [4, 1] }, { embedding: [4, 2] }] }, { data: [{ embedding: [5, 1] }] }],
            },
        });
        h.reply(4, { body: { data: [{ data: [{ embedding: [6, 1] }] }] } });
        expect(await query).toEqual([
            [1, 0],
            [2, 0],
        ]);
        expect(await queryJoiner).toEqual([
            [1, 0],
            [2, 0],
        ]);
        expect(await document).toEqual([
            [0, 1],
            [0, 2],
        ]);
        expect(await group).toEqual([
            [
                [3, 1],
                [3, 2],
            ],
        ]);
        expect(await groupJoiner).toEqual([
            [
                [3, 1],
                [3, 2],
            ],
            [
                [4, 1],
                [4, 2],
            ],
            [[5, 1]],
        ]);
        expect(await contextualQuery).toEqual([[6, 1]]);
        expect(await contextualQueryJoiner).toEqual([[6, 1]]);
    });

    it("shares only requests with compatible credentials, model and endpoint", async () => {
        const h = flights();
        const job = (key: string, model: string, url: string) =>
            h.job({
                db: {
                    hypaModel: "custom",
                    hypaCustomSettings: { key, model, url },
                } as EmbeddingEnv["db"],
            });
        const configurations = [
            ["key-one", "model-one", "http://embed.test/first"],
            ["key-two", "model-one", "http://embed.test/first"],
            ["key-one", "model-two", "http://embed.test/first"],
            ["key-one", "model-one", "http://embed.test/second"],
        ] as const;
        const work = configurations.flatMap(([key, model, url]) =>
            Array.from({ length: 2 }, () => h.run(new HypaProcesser(job(key, model, url)).getEmbeds(["same text"]))),
        );
        expect(h.calls.map(({ url, headers, body }) => [headers.Authorization, body.model, url])).toEqual([
            ["Bearer key-one", "model-one", "http://embed.test/first/embeddings"],
            ["Bearer key-two", "model-one", "http://embed.test/first/embeddings"],
            ["Bearer key-one", "model-two", "http://embed.test/first/embeddings"],
            ["Bearer key-one", "model-one", "http://embed.test/second/embeddings"],
        ]);
        h.calls.forEach((_, i) => h.reply(i, { body: { data: [{ embedding: [i + 1] }] } }));
        expect(await Promise.all(work)).toEqual([[[1]], [[1]], [[2]], [[2]], [[3]], [[3]], [[4]], [[4]]]);
    });

    it("bypasses sharing for stale-generation envs and drops their late cache writes", async () => {
        const h = flights();
        const stale = h.job();
        const old = h.run(new HypaProcesser(stale).addText(["same"]));
        h.shared.sync("restored");
        const staleJoiner = h.run(new HypaProcesser(stale).addText(["same"]));
        const current = h.run(new HypaProcesser(h.job()).addText(["same"]));
        const staleAgain = h.run(new HypaProcesser(stale).addText(["same"]));
        const currentJoiner = h.run(new HypaProcesser(h.job()).addText(["same"]));
        expect(h.calls.map(({ body }) => body.input)).toEqual([["same"], ["same"], ["same"], ["same"]]);
        h.reply(2, { body: { data: [{ embedding: [2] }] } });
        await Promise.all([current, currentJoiner]);
        for (const index of [0, 1, 3]) h.reply(index, { body: { data: [{ embedding: [1] }] } });
        await Promise.all([old, staleJoiner, staleAgain]);
        const warm = new HypaProcesser(h.job());
        await warm.addText(["same"]);
        expect(warm.vectors[0].embedding).toEqual([2]);
        expect(h.shared.storedStats().rows).toBe(1);
        expect(h.calls).toHaveLength(4);
    });

    it("copies shared failures with each waiter's redaction and preserves contextual error classes", async () => {
        const h = flights();
        // The shared URL parameter is covered by the request redactor alone. Each waiter also
        // redacts its own stored memory key.
        const db: EmbeddingEnv["db"] = {
            hypaModel: "custom",
            hypaCustomSettings: { url: "http://embed.test/v1?key=sent-credential", key: "", model: "" },
            voyageApiKey: VOYAGE_KEY,
        };
        const firstEnv = h.job({ db, supaMemoryKey: "first-private" });
        const secondEnv = h.job({ db, supaMemoryKey: "second-private" });
        const processors = [firstEnv, secondEnv].map((e) => new HypaProcesser(e));
        const errors = processors.map((p) => h.run(p.getEmbeds(["same"]).catch((error: Error) => error)));
        expect(h.calls).toHaveLength(1);
        expect(h.calls[0].url).toBe("http://embed.test/v1/embeddings?key=sent-credential");
        h.answers[0].resolve({ status: 503, body: { error: "sent-credential first-private second-private" } });
        const [first, second] = await Promise.all(errors);
        expect(first).toBeInstanceOf(Error);
        expect(second).toBeInstanceOf(Error);
        expect(first).not.toBe(second);
        expect((first as Error).message).toBe('{"error":"[redacted] [redacted] second-private"}');
        expect((second as Error).message).toBe('{"error":"[redacted] first-private [redacted]"}');
        (first as Error).message = "changed by first waiter";
        expect((second as Error).message).toBe('{"error":"[redacted] first-private [redacted]"}');

        const counts = [firstEnv, secondEnv].map((e) =>
            h.run(
                getContextProvider(e, "voyageContext3")!
                    .embedDocumentGroups([["a", "b"]])
                    .catch((error: Error) => error),
            ),
        );
        expect(h.calls).toHaveLength(2);
        h.reply(1, { body: { data: [{ data: [{ embedding: [1] }] }] } });
        const countErrors = await Promise.all(counts);
        for (const error of countErrors) {
            expect(error).toBeInstanceOf(ContextualEmbeddingCountError);
            expect((error as Error).message).toBe("Contextual embedding count mismatch: expected 2, received 1");
        }
        expect(countErrors[0]).not.toBe(countErrors[1]);
    });

    it("reports a shared provider timeout as ordinary independent errors without aborting jobs", async () => {
        const deadline = new AbortController();
        timeout.mockReturnValue(deadline.signal);
        const h = flights();
        const envs = [h.job(), h.job()];
        const work = envs.map((e) => h.run(new HypaProcesser(e).getEmbeds(["same"]).catch((error: Error) => error)));
        expect(h.calls).toHaveLength(1);
        const reason = new DOMException("provider deadline reached", "TimeoutError");
        deadline.abort(reason);
        const errors = await Promise.all(work);
        for (const error of errors) {
            expect(error).toBeInstanceOf(Error);
            expect((error as Error).name).toBe("Error");
            expect((error as Error).message).toContain("provider deadline reached");
            expect(error).not.toBe(reason);
        }
        expect(errors[0]).not.toBe(errors[1]);
        expect(envs.map((e) => e.signal.aborted)).toEqual([false, false]);
    });

    it("shares local inference below each job wrapper and copies typed vectors and error classes", async () => {
        const answer = deferred<Float32Array[]>();
        const failure = deferred<Float32Array[]>();
        cleanup.push(async () => {
            answer.resolve([new Float32Array([1, 2])]);
            failure.resolve([new Float32Array([1, 2])]);
        });
        const runEmbedding = vi.fn<TransformersService["runEmbedding"]>().mockReturnValue(answer.promise);
        const h = flights({ ...fakeTransformers(), runEmbedding });
        const envs = [h.job(), h.job()];
        const wrappers = envs.map((e) => {
            const original = e.transformers.runEmbedding;
            e.transformers = {
                ...e.transformers,
                runEmbedding: vi.fn((...args: Parameters<typeof original>) => original(...args)),
            };
            return e.transformers.runEmbedding;
        });
        const work = envs.map((e) => h.run(new HypaProcesser(e, "MiniLM").getEmbeds(["same"])));
        expect(wrappers.map((wrapper) => vi.mocked(wrapper).mock.calls.length)).toEqual([1, 1]);
        expect(runEmbedding).toHaveBeenCalledTimes(1);
        expect(runEmbedding.mock.calls[0][2]).not.toBe(envs[0].signal);
        answer.resolve([new Float32Array([1, 2])]);
        const [first, second] = await Promise.all(work);
        expect(first[0]).toBeInstanceOf(Float32Array);
        expect(second[0]).toBeInstanceOf(Float32Array);
        first[0][0] = 99;
        expect(second[0]).toEqual(new Float32Array([1, 2]));

        runEmbedding.mockReturnValue(failure.promise);
        const errors = envs.map((e) =>
            h.run(new HypaProcesser(e, "MiniLM").getEmbeds(["same"]).catch((error: Error) => error)),
        );
        expect(runEmbedding).toHaveBeenCalledTimes(2);
        expect(wrappers.map((wrapper) => vi.mocked(wrapper).mock.calls.length)).toEqual([2, 2]);
        const reason = new TypeError(`worker refused ${MEMORY_KEY}`);
        failure.reject(reason);
        const copies = await Promise.all(errors);
        for (const error of copies) {
            expect(error).toBeInstanceOf(TypeError);
            expect((error as Error).message).toBe("worker refused [redacted]");
            expect(error).not.toBe(reason);
        }
        expect(copies[0]).not.toBe(copies[1]);
    });

    it.each(["openai3small", "voyageContext3"] as const)(
        "rechecks queued %s tasks after another job warms part of their batch, and stores only the vectors they compute",
        async (model) => {
            const h = flights();
            const limiter = new TaskRateLimiter({ tasksPerMinute: 1, maxConcurrentTasks: 1 });
            await limiter.executeTask(async () => undefined); // Spend the current minute's quota.
            const options = { db: { hypaModel: model, voyageApiKey: VOYAGE_KEY } as EmbeddingEnv["db"] };
            const queued = new HypaProcessorV2(h.job(options), { rateLimiter: limiter });
            const warmer = new HypaProcessorV2(h.job(options));
            const group = { group: "warm together" };
            const items = [
                { id: "a", content: "a", metadata: group },
                { id: "b", content: "b", metadata: group },
                { id: "c", content: "c", metadata: { group: "still cold" } },
            ];
            const pending = h.run(queued.addTexts(items));
            expect(limiter.queuedTaskCount).toBe(1);
            expect(h.calls).toHaveLength(0);
            const warming = h.run(warmer.addTexts(items.slice(0, 2)));
            h.reply(0);
            await warming;
            const writes = vi.spyOn(h.shared, "set");
            // The warmer has finished: an in-flight join cannot hide a missing cache re-read.
            await vi.advanceTimersByTimeAsync(60_100);
            expect(h.calls).toHaveLength(2);
            expect(h.calls[1].body).toEqual(
                model === "voyageContext3"
                    ? { model: "voyage-context-3", inputs: [["c"]], input_type: "document" }
                    : { model: "text-embedding-3-small", input: ["c"] },
            );
            h.reply(1);
            await pending;
            expect([...queued.vectors.values()].map(({ content, embedding }) => ({ content, embedding }))).toEqual(
                items.map(({ content }) => ({ content, embedding: vector(content) })),
            );
            expect(writes.mock.calls.map(([key]) => key.split("|")[0])).toEqual(["c"]);
        },
    );

    it("embeds and stores a contextual group whole when only part of it is cached during the wait", async () => {
        const h = flights();
        const limiter = new TaskRateLimiter({ tasksPerMinute: 1, maxConcurrentTasks: 1 });
        await limiter.executeTask(async () => undefined); // Spend the current minute's quota.
        const db = { hypaModel: "voyageContext3", voyageApiKey: VOYAGE_KEY } as EmbeddingEnv["db"];
        const queued = new HypaProcessorV2(h.job({ db }), { rateLimiter: limiter });
        const [keyA, keyB] = ["a", "b"].map(
            (text, index) =>
                `${text}|voyageContext3|voyageContext3|ctx:${contextHash(["a", "b"])}|chunk-cache-v2|index:${index}`,
        );
        const pending = h.run(queued.addTexts(["a", "b"].map((text) => ({ id: text, content: text }))));
        h.shared.set(keyA, [9, 9, 9], h.shared.generation());
        await vi.advanceTimersByTimeAsync(60_100);
        expect(h.calls.map(({ body }) => body.inputs)).toEqual([[["a", "b"]]]);
        h.reply(0);
        await pending;
        expect([keyA, keyB].map((key) => h.shared.get(key))).toEqual([vector("a"), vector("b")]);
    });
});

describe("embedding sorting and token-budget batching", () => {
    it("sorts HypaProcesser similarities strictly descending with subtraction", () => {
        const e = env({ db: { hypaModel: "voyageContext4" } });
        const processor = new HypaProcesser(e);
        processor.vectors = [
            { content: "a", embedding: [2] },
            { content: "b", embedding: [10] },
            { content: "c", embedding: [-5] },
            { content: "d", embedding: [10] },
            { content: "e", embedding: [6] },
        ];
        expect(processor.similaritySearchVectorWithScore([1])).toEqual([
            ["b", 10],
            ["d", 10],
            ["e", 6],
            ["a", 2],
            ["c", -5],
        ]);
    });

    it("splits HypaProcesser and HypaProcessorV2 requests by token budget across Voyage, custom voyage-*, and OpenAI", async () => {
        const countsByText: Record<string, number> = {
            a: 60_000,
            b: 60_000,
            c: 10_000,
            huge: 150_000,
        };
        const counted: string[] = [];
        const calls: Call[] = [];
        const countVoyageTokens = async (text: string) => {
            counted.push(text);
            return countsByText[text] ?? 1;
        };

        // Voyage regular embeddings in HypaProcesser (including oversized item alone).
        const voyageEnv = env({ fetch: fakeFetch({ calls }), db: { hypaModel: "voyage4" }, countVoyageTokens });
        await new HypaProcesser(voyageEnv).addText(["huge", "a", "b", "c"]);
        expect(calls.map((call) => call.body.input)).toEqual([["huge"], ["a"], ["b", "c"]]);

        // Custom model starting with voyage-* uses the Voyage tokenizer.
        calls.length = 0;
        counted.length = 0;
        const customVoyageEnv = env({
            fetch: fakeFetch({ calls }),
            db: {
                hypaModel: "custom",
                hypaCustomSettings: { url: "http://embed.test/v1/", key: ` ${CUSTOM_KEY} `, model: " Voyage-3-Large " },
            },
            countVoyageTokens,
        });
        await new HypaProcesser(customVoyageEnv).embedDocuments(["a", "b", "c"]);
        expect(calls.map((call) => call.body.input)).toEqual([["a"], ["b", "c"]]);
        expect(counted).toEqual(["a", "b", "c"]);

        // Non-Voyage OpenAI uses UTF-8 byte lengths instead of the Voyage tokenizer.
        calls.length = 0;
        counted.length = 0;
        const openAiEnv = env({ fetch: fakeFetch({ calls }), db: { hypaModel: "openai3small" }, countVoyageTokens });
        const longA = "x".repeat(70_000);
        const longB = "y".repeat(70_000);
        await new HypaProcesser(openAiEnv).embedDocuments([longA, longB, "short"]);
        expect(calls.map((call) => call.body.input)).toEqual([[longA], [longB, "short"]]);
        expect(counted).toEqual([]);

        // HypaProcessorV2 splits both regular API items and contextual groups before rate limiting.
        calls.length = 0;
        const v2VoyageEnv = env({ fetch: fakeFetch({ calls }), db: { hypaModel: "voyage4" }, countVoyageTokens });
        await new HypaProcessorV2<{ group: string }>(v2VoyageEnv).addTexts([
            { id: "1", content: "a" },
            { id: "2", content: "b" },
            { id: "3", content: "c" },
        ]);
        expect(calls.map((call) => call.body.input)).toEqual([["a"], ["b", "c"]]);

        calls.length = 0;
        const v2CtxEnv = env({ fetch: fakeFetch({ calls }), db: { hypaModel: "voyageContext4" }, countVoyageTokens });
        const g1 = { group: "1" };
        const g2 = { group: "2" };
        const g3 = { group: "3" };
        await new HypaProcessorV2<{ group: string }>(v2CtxEnv).addTexts([
            { id: "1", content: "a", metadata: g1 },
            { id: "2", content: "b", metadata: g2 },
            { id: "3", content: "c", metadata: g3 },
        ]);
        expect(calls.map((call) => call.body.inputs)).toEqual([[["a"]], [["b"], ["c"]]]);
        expect(calls[0].body).toMatchObject({ output_dimension: 2048, output_dtype: "float" });
    });

    it("loads and counts with the vendored Voyage tokenizer payload via worker tokenizers", async () => {
        const { createWorkerTokenizers } = await import("../prompt/tokenizers/workerHost.ts");
        const repoRoot = path.resolve(import.meta.dirname, "../../..");
        const tokenizers = createWorkerTokenizers({ rootDir: repoRoot });
        try {
            const empty = await tokenizers.countVoyage("");
            const hello = await tokenizers.countVoyage("hello world");
            expect(empty).toBe(0);
            expect(hello).toBeGreaterThan(0);
        } finally {
            await tokenizers.dispose();
        }
    }, 60_000);
});
