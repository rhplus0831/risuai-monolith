import os from "node:os";
import { createHash } from "node:crypto";
import { LRUMap } from "mnemonist";
import type { Database } from "../../../shared/database.ts";
import { customEmbeddingRoute } from "../../../shared/auxTargets.ts";
import {
    batchByTokenBudget,
    batchContextualGroupsByBudget,
    countEmbeddingTokensBatch,
    countUtf8Bytes,
    MAX_EMBEDDING_TOKENS_PER_REQUEST,
    usesVoyageTokenizer,
} from "../../../shared/embeddingBatch.ts";
import { SECRET_QUERY_FIELDS } from "../../../shared/logRedaction.ts";
import { textHash } from "../../../shared/textHash.ts";
import {
    type HypaModel,
    VOYAGE_CONTEXT_MODELS,
    VOYAGE_EMBEDDING_MODELS,
    isVoyageContextModel,
    isVoyageEmbeddingModel,
    voyageContextOutputOptions,
    voyageKeyMissing,
} from "../../../shared/memory.ts";
import { type BatchResult, TaskCanceledError, TaskRateLimiter } from "../../../shared/taskRateLimiter.ts";
import type { CachedVector, VectorCache } from "../data/vectorCache.ts";
import { createRedactor } from "../llm/redact.ts";
import { createStringCache } from "./stringCache.ts";
import type { TransformersService } from "./transformers.ts";

/**
 * The server's embeddings: `HypaProcesser` (`src/ts/process/memory/hypamemory.ts`),
 * `HypaProcessorV2` (`hypamemoryv2.ts`), and the Voyage contextual providers
 * (`contextualEmbedding.ts`), ported with an `EmbeddingEnv` in place of the
 * client's module state. One env is bound to one job (`createEmbeddings(...).forJob`).
 *
 * What differs from the tab, on purpose:
 * - The vectors are in the server's `VectorCache`, not LocalForage. The cache keys keep the client's
 *   bases (text, model, custom-model suffix and endpoint digest, Voyage suffixes). Grouped contextual
 *   document keys add the chunk position and key version. The cache
 *   holds vectors only: a hit is rebuilt with the text it was asked for, which is what the client
 *   stored with it.
 * - The providers are called from the server: OpenAI with the stored memory key (`supaMemoryKey`, a
 *   write-only credential), Voyage and the custom URL with the keys the settings hold. The custom
 *   URL is fetched as the settings name it (the hazard recorded for provider URLs).
 * - One service-lifetime registry shares in-flight elements across jobs, including warmers. Identity
 *   includes the cache generation, a digest of the provider's full request shape (URL, sent credentials,
 *   non-input fields), logical query/document kind, and text or ordered contextual group. No raw
 *   credentials enter registry keys. Per-text sharing assumes batch-independent vectors, as the
 *   per-text cache does; contextual groups stay whole. Settled flights retain no results here.
 * - Stale-generation envs bypass the registry; cache writes stay with each waiter and its generation.
 *   Each physical batch has its own controller. One job's abort releases its waiters immediately;
 *   a batch is cancelled only when no waiters remain. HTTP timeouts apply only to fetch and become
 *   ordinary provider failures; they do not abort the batch controller. Settled
 *   batches are removed before releasing waiters, and cleanup cannot remove replacement flights.
 * - A local model runs in the Transformers worker on the CPU; the `GPU` variants run the same model.
 *   Sharing sits below each job's timing/refusal wrappers and keeps the worker's own deadlines.
 *   HTTP timing belongs to the issuer's fetch wrapper; a joiner's wait is not metered by its wrapper.
 * - A provider's answer is checked before it is used or stored: the expected number of vectors, each
 *   a list of finite numbers, all of one length. Anything else is an error (the client would rank
 *   with it).
 * - Every error text passes the job's embedding redactor (the three keys, in their plain,
 *   JSON-escaped, and URL-encoded forms) before it leaves this module.
 *
 * Its users go beyond the memory algorithms (prompt assembly, scripts, the Lua bindings,
 * post-processing, the internal MCP tools); the tab's own `HypaProcesser` serves only the tab's callers.
 */

export type VectorArray = number[] | Float32Array;

export type memoryVector = {
    embedding: number[] | Float32Array;
    content: string;
    alreadySaved?: boolean;
};

type EmbeddingKind = "query" | "document";
type FlightKind = EmbeddingKind | "contextual-document";
type EmbeddingTransformers = Omit<TransformersService, "runEmbedding"> & {
    runEmbedding(texts: string[], model: string, signal?: AbortSignal, kind?: EmbeddingKind): Promise<Float32Array[]>;
};

/**
 * What the embeddings read: one env is bound to one job or memory task (`createEmbeddings(...).forJob`)
 * with that run's settings projection, stored memory key, and abort signal; the vector cache is the
 * server's one, shared by every client.
 */
export type EmbeddingEnv = {
    /** The job's projection: `hypaModel`, `hypaCustomSettings`, `voyageApiKey`. */
    db: Pick<Database, "hypaModel" | "hypaCustomSettings" | "voyageApiKey">;
    /** The stored memory key (`llmSecrets.supaMemoryKey`), for the OpenAI embedding models. */
    supaMemoryKey: string;
    cache: VectorCache;
    /** Writes from this job are dropped if the vector cache epoch changes. */
    generation: number;
    transformers: EmbeddingTransformers;
    /** Shared by every env from one service; omitted by standalone embedding envs. */
    flights?: EmbeddingFlights;
    /** Winning asset indexes by digest of the vector generation, embedding space, ordered names and query. */
    assetMatches?: ReturnType<typeof createStringCache>;
    /** Optional Voyage embedding tokenizer counter; omitted callers fall back to UTF-8 byte lengths. */
    countVoyageTokens?: (text: string, signal?: AbortSignal) => Promise<number>;
    signal: AbortSignal;
    fetchImpl: typeof fetch;
    /** Removes the embedding keys from a text. */
    redact(text: string): string;
    /** Whether one of the keys (in any of its forms) occurs in `value`, at any depth. */
    carries(value: unknown): boolean;
};

export type EmbeddingsService = {
    forJob(arg: { db: EmbeddingEnv["db"]; supaMemoryKey: string; signal: AbortSignal }): EmbeddingEnv;
};

export const EMBEDDING_FETCH_TIMEOUT_MS = 120 * 1000;

/**
 * The embeddings service (one per server, on its vector cache and Transformers worker). `forJob`
 * builds a run's env: its redactor covers the stored memory key, `voyageApiKey`, and the custom
 * embedding key, plain and trimmed; a whitespace-only value is no key.
 */
export function createEmbeddings(options: {
    cache: VectorCache;
    transformers: TransformersService;
    fetchImpl?: typeof fetch;
    countVoyageTokens?: (text: string, signal?: AbortSignal) => Promise<number>;
}): EmbeddingsService {
    const flights: EmbeddingFlights = new Map();
    const assetMatches = createStringCache({ maxBytes: 1024 ** 2 });
    const voyageTokenCounts = new LRUMap<string, number>(1500);
    return {
        forJob({ db, supaMemoryKey, signal }) {
            // A value of whitespace only is no credential (no request sends it), and as a secret it would
            // match every space of an answer.
            const keys = [supaMemoryKey, db.voyageApiKey, db.hypaCustomSettings?.key].filter(
                (key): key is string => typeof key === "string" && key.trim() !== "",
            );
            // The trimmed forms are what the Authorization headers carry.
            const redactor = createRedactor([...keys, ...keys.map((key) => key.trim())]);
            const env: EmbeddingEnv = {
                db,
                supaMemoryKey,
                cache: options.cache,
                generation: options.cache.generation(),
                flights,
                assetMatches,
                countVoyageTokens: options.countVoyageTokens
                    ? async (text, countSignal = signal) => {
                          const key =
                              text.length <= 512 ? `t:${text}` : `h:${createHash("sha256").update(text).digest("hex")}`;
                          const cached = voyageTokenCounts.get(key);
                          if (cached !== undefined) return cached;
                          const count = await options.countVoyageTokens!(text, countSignal);
                          countSignal.throwIfAborted();
                          voyageTokenCounts.set(key, count);
                          return count;
                      }
                    : undefined,
                transformers: {
                    ...options.transformers,
                    async runEmbedding(texts, model, signal = env.signal, kind = "query") {
                        const results = await shareEmbeddingElements(
                            { ...env, signal },
                            ["local", model],
                            kind,
                            texts,
                            async (inputs, batchSignal) => {
                                const vectors = await options.transformers.runEmbedding(inputs, model, batchSignal);
                                return checkVectors<Float32Array>(vectors, inputs.length).map((vector) => [vector]);
                            },
                        );
                        checkAborted({ ...env, signal });
                        return checkVectors<Float32Array>(
                            results.map((group) => group[0]),
                            texts.length,
                        );
                    },
                },
                signal,
                fetchImpl: options.fetchImpl ?? fetch,
                redact: (text) => redactor.text(text),
                carries: (value) => redactor.carries(value),
            };
            return env;
        },
    };
}

/**
 * The Transformers.js embedding models by `hypaModel` value, as the tab's registry
 * (`src/ts/process/memory/hypamemory.ts`) lists them; a `GPU` name runs the same model on the CPU
 * here. In a typical environment, bge-m3 is a heavy model.
 */
export const localModels = {
    models: {
        MiniLM: "Xenova/all-MiniLM-L6-v2",
        MiniLMGPU: "Xenova/all-MiniLM-L6-v2",
        nomic: "nomic-ai/nomic-embed-text-v1.5",
        nomicGPU: "nomic-ai/nomic-embed-text-v1.5",
        bgeSmallEn: "Xenova/bge-small-en-v1.5",
        bgeSmallEnGPU: "Xenova/bge-small-en-v1.5",
        bgem3: "Xenova/bge-m3",
        bgem3GPU: "Xenova/bge-m3",
        multiMiniLM: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
        multiMiniLMGPU: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
        bgeM3Ko: "HyperBlaze/BGE-m3-ko",
        bgeM3KoGPU: "HyperBlaze/BGE-m3-ko",
    } as Record<string, string>,
};

const openAIModels: Record<string, string> = {
    ada: "text-embedding-ada-002",
    openai3small: "text-embedding-3-small",
    openai3large: "text-embedding-3-large",
};

/** Raises the job's abort (before work is started, and before a result is used). */
function checkAborted(env: EmbeddingEnv): void {
    if (env.signal.aborted) {
        throw env.signal.reason ?? new Error("request aborted");
    }
}

type FetchResult = { ok: boolean; data: any };

/**
 * The client's `globalFetch` for a JSON POST: the parsed body (the text when it is not JSON) with
 * `ok`, and `{ ok: false, data: "<error>" }` for a failure of the fetch itself. An abort of the job
 * rejects. With `strictJson` it is the client's `auxFetchJson` instead: a body that is not JSON is
 * `ok: false` with the text.
 */
export async function postJson(
    env: EmbeddingEnv,
    url: string,
    arg: { headers?: Record<string, string>; body: unknown },
    options: { strictJson?: boolean } = {},
): Promise<FetchResult> {
    checkAborted(env);
    try {
        const response = await env.fetchImpl(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(arg.headers ?? {}) },
            body: JSON.stringify(arg.body),
            signal: AbortSignal.any([env.signal, AbortSignal.timeout(EMBEDDING_FETCH_TIMEOUT_MS)]),
        });
        const text = await response.text();
        checkAborted(env);
        let data: unknown;
        try {
            data = JSON.parse(text);
        } catch {
            if (options.strictJson) {
                return { ok: false, data: text };
            }
            data = text;
        }
        return { ok: response.ok, data };
    } catch (error) {
        checkAborted(env);
        return { ok: false, data: `${error}` };
    }
}

/** Serialize a provider failure; the physical request and waiter redactors run before it escapes. */
function errorText(data: unknown): string {
    let text: string;
    try {
        text = JSON.stringify(data);
    } catch {
        text = String(data);
    }
    return text ?? String(data);
}

/**
 * The vectors a provider or a local model answered: `count` of them, each a list of finite numbers,
 * all of one length. Checked before anything is ranked or stored.
 */
function checkVectors<T extends VectorArray>(vectors: unknown, count: number): T[] {
    const malformed = () => new Error("The embedding provider returned malformed vectors");
    if (!Array.isArray(vectors) || vectors.length !== count) {
        throw malformed();
    }
    let length = -1;
    for (const vector of vectors) {
        const isArray = Array.isArray(vector) || vector instanceof Float32Array;
        if (!isArray || vector.length === 0 || (length !== -1 && vector.length !== length)) {
            throw malformed();
        }
        length = vector.length;
        for (let i = 0; i < vector.length; i++) {
            if (typeof vector[i] !== "number" || !Number.isFinite(vector[i])) {
                throw malformed();
            }
        }
    }
    return vectors as T[];
}

type EmbeddingFlight = {
    key: string;
    batch: EmbeddingBatch;
    generation: number;
    waiters: number;
    promise: Promise<VectorArray[]>;
    resolve(vectors: VectorArray[]): void;
    reject(error: unknown): void;
};

type EmbeddingBatch = {
    state: "pending" | "settled" | "abandoned";
    controller: AbortController;
    signal: AbortSignal;
    flights: EmbeddingFlight[];
    onAbort(): void;
};

type EmbeddingFlights = Map<string, EmbeddingFlight>;

/** Preserve error classes and own properties without invoking constructors with different signatures. */
function copyEmbeddingError(error: unknown, redact: (text: string) => string): Error {
    if (!(error instanceof Error)) return new Error(redact(String(error)));
    const copy = error instanceof DOMException ? new DOMException(redact(error.message), error.name) : new Error();
    Object.setPrototypeOf(copy, Object.getPrototypeOf(error));
    const properties = Object.getOwnPropertyDescriptors(error);
    for (const property of Object.values(properties)) {
        if (typeof property.value === "string") property.value = redact(property.value);
    }
    properties.message = {
        configurable: true,
        writable: true,
        ...properties.message,
        value: redact(error.message),
    };
    Object.defineProperties(copy, properties);
    return copy;
}

/** A flight holds a single vector, or the vectors of one indivisible ordered contextual group. */
async function shareEmbeddingElements<T extends string | string[]>(
    env: EmbeddingEnv,
    shape: unknown,
    kind: FlightKind,
    elements: T[],
    execute: (inputs: T[], signal: AbortSignal) => Promise<VectorArray[][]>,
    redact: (text: string) => string = (text) => text,
): Promise<VectorArray[][]> {
    checkAborted(env);
    const registry = env.flights;
    if (!registry || env.generation !== env.cache.generation() || elements.length === 0) {
        try {
            const result = await execute(elements, env.signal);
            checkAborted(env);
            return result;
        } catch (error) {
            checkAborted(env);
            throw copyEmbeddingError(error, (text) => env.redact(redact(text)));
        }
    }

    const shapeKey = createHash("sha256").update(JSON.stringify(shape)).digest("hex");
    let batch: EmbeddingBatch | undefined;
    function createBatch(): EmbeddingBatch {
        const controller = new AbortController();
        const created: EmbeddingBatch = {
            state: "pending",
            controller,
            signal: controller.signal,
            flights: [],
            onAbort: () => abandon(created, created.signal.reason),
        };
        return created;
    }

    function retire(target: EmbeddingBatch, state: "settled" | "abandoned"): boolean {
        if (target.state !== "pending") return false;
        target.state = state;
        target.signal.removeEventListener("abort", target.onAbort);
        for (const flight of target.flights) {
            if (registry!.get(flight.key) === flight) registry!.delete(flight.key);
        }
        return true;
    }

    function abandon(target: EmbeddingBatch, reason: unknown): void {
        if (!retire(target, "abandoned")) return;
        for (const flight of target.flights) flight.reject(reason);
        if (!target.signal.aborted) target.controller.abort(reason);
    }

    const newElements: T[] = [];
    const joined = elements.map((element) => {
        const key = createHash("sha256")
            .update(JSON.stringify([env.generation, shapeKey, kind, element]))
            .digest("hex");
        let flight = registry.get(key);
        if (flight?.batch.signal.aborted) abandon(flight.batch, flight.batch.signal.reason);
        if (!flight || flight.batch.state !== "pending") {
            let resolve!: EmbeddingFlight["resolve"];
            let reject!: EmbeddingFlight["reject"];
            const promise = new Promise<VectorArray[]>((yes, no) => {
                resolve = yes;
                reject = no;
            });
            batch ??= createBatch();
            flight = { key, batch, generation: env.generation, waiters: 0, promise, resolve, reject };
            // Abandoned work can reject after every caller has left; always consume that rejection.
            void flight.promise.catch(() => {});
            registry.set(key, flight);
            batch.flights.push(flight);
            newElements.push(element);
        }
        return flight;
    });
    const subscriptions = new Set(joined);
    for (const flight of subscriptions) flight.waiters++;

    return new Promise<VectorArray[][]>((resolve, reject) => {
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            env.signal.removeEventListener("abort", onAbort);
            const batches = new Set<EmbeddingBatch>();
            for (const flight of subscriptions) {
                flight.waiters--;
                batches.add(flight.batch);
            }
            for (const target of batches) {
                if (target.flights.every((flight) => flight.waiters === 0)) {
                    // Remove synchronously, before aborting: a new caller must not join cancelled work.
                    abandon(target, env.signal.reason);
                }
            }
        };
        const onAbort = () => {
            release();
            reject(env.signal.reason ?? new Error("request aborted"));
        };
        env.signal.addEventListener("abort", onAbort, { once: true });
        void Promise.all(joined.map((flight) => flight.promise)).then(
            (groups) => {
                if (released) return;
                if (env.signal.aborted) return onAbort();
                release();
                resolve(groups.map((group) => group.map((vector) => vector.slice())));
            },
            (error) => {
                if (released) return;
                if (env.signal.aborted) return onAbort();
                release();
                reject(copyEmbeddingError(error, env.redact));
            },
        );
        if (env.signal.aborted) onAbort();
        const dispatched = batch;
        if (!dispatched || dispatched.state !== "pending") return;
        dispatched.signal.addEventListener("abort", dispatched.onAbort, { once: true });
        // All creator subscriptions are installed before the provider can synchronously abort or fail.
        void (async () => {
            try {
                const results = await execute(newElements, dispatched.signal);
                if (dispatched.signal.aborted) return abandon(dispatched, dispatched.signal.reason);
                // execute validates the entire physical response before any flight can resolve.
                if (!retire(dispatched, "settled")) return;
                dispatched.flights.forEach((flight, index) => flight.resolve(results[index]));
            } catch (error) {
                if (!retire(dispatched, "settled")) return;
                const failure = copyEmbeddingError(error, redact);
                for (const flight of dispatched.flights) flight.reject(failure);
            }
        })();
    });
}

/** Include credentials actually sent, including those in a custom URL. */
function requestRedactor(url: string, authorization?: string): (text: string) => string {
    const secrets = authorization ? [authorization, authorization.replace(/^Bearer /i, "")] : [];
    try {
        const parsed = new URL(url);
        secrets.push(decodeURIComponent(parsed.username), decodeURIComponent(parsed.password));
        for (const [name, value] of parsed.searchParams) {
            if (SECRET_QUERY_FIELDS.has(name.toLowerCase())) secrets.push(value);
        }
    } catch {
        // The fetch reports an invalid URL; the redactor still covers its credential-named fields.
    }
    return createRedactor(secrets.filter((value) => value.trim() !== "")).text;
}

/** Provider-specific validation is inside the shared call; callers validate their reassembled list too. */
async function httpEmbeddingElements<T extends string | string[]>(
    env: EmbeddingEnv,
    provider: string,
    url: string,
    authorization: string | undefined,
    body: Record<string, unknown>,
    inputField: "input" | "inputs",
    kind: FlightKind,
    elements: T[],
    encodeInputs: (inputs: T[]) => string | string[] | string[][],
    validate: (data: any, inputs: T[]) => VectorArray[][],
): Promise<VectorArray[][]> {
    const { [inputField]: _inputs, ...fields } = body;
    const redact = requestRedactor(url, authorization);
    return shareEmbeddingElements(
        env,
        [provider, url, authorization, fields],
        kind,
        elements,
        async (inputs, signal) => {
            const response = await postJson({ ...env, signal }, url, {
                headers: authorization === undefined ? {} : { Authorization: authorization },
                // Replacing an existing property preserves body field order and scalar inputs.
                body: { ...body, [inputField]: encodeInputs(inputs) },
            });
            if (!response.ok) throw new Error(errorText(response.data));
            return validate(response.data, inputs);
        },
        redact,
    );
}

async function textEmbeddingRequest(
    env: EmbeddingEnv,
    provider: string,
    url: string,
    authorization: string | undefined,
    body: Record<string, unknown>,
    input: string | string[],
    kind: EmbeddingKind,
): Promise<VectorArray[]> {
    const elements = typeof input === "string" ? [input] : input;
    const results = await httpEmbeddingElements(
        env,
        provider,
        url,
        authorization,
        body,
        "input",
        kind,
        elements,
        (inputs) => (typeof input === "string" ? inputs[0] : inputs),
        (data, inputs) => {
            if (!data?.data) throw new Error(errorText(data));
            return checkVectors<VectorArray>(
                Array.isArray(data?.data) ? data.data.map((item: { embedding: unknown }) => item?.embedding) : null,
                inputs.length,
            ).map((vector) => [vector]);
        },
    );
    checkAborted(env);
    return checkVectors(
        results.map((group) => group[0]),
        elements.length,
    );
}

async function localEmbeds(
    env: EmbeddingEnv,
    model: string,
    inputs: string[],
    kind: EmbeddingKind,
): Promise<Float32Array[]> {
    checkAborted(env);
    const results = await env.transformers.runEmbedding(inputs, localModels.models[model], env.signal, kind);
    checkAborted(env);
    return checkVectors<Float32Array>(results, inputs.length);
}

/** Load one batch, keeping each caller's item identity even where several items share a key. */
function loadVectors<T>(env: EmbeddingEnv, keys: ReadonlyMap<T, string>, resident?: ReadonlyMap<string, CachedVector>) {
    const hits = new Map<T, CachedVector>();
    const pending: T[] = [];
    const requested: string[] = [];
    for (const [item, key] of keys) {
        const cached = resident?.get(key);
        if (cached) hits.set(item, cached);
        else {
            pending.push(item);
            requested.push(key);
        }
    }
    if (requested.length) {
        env.cache.getMany(requested).forEach((vector, index) => {
            if (vector) hits.set(pending[index], vector);
        });
    }
    return hits;
}

function saveVector(env: EmbeddingEnv, key: string, embedding: VectorArray): void {
    if (!env.signal.aborted) {
        env.cache.set(key, embedding, env.generation);
    }
}

export const CONTEXTUAL_CHUNK_CACHE_VERSION = 2;

/** Repeated text can receive different vectors at different positions in the same group. */
export function contextualChunkCacheKey(baseKey: string, index: number): string {
    if (!Number.isSafeInteger(index) || index < 0) {
        throw new Error(`Invalid contextual chunk index: ${index}`);
    }
    return `${baseKey}|chunk-cache-v${CONTEXTUAL_CHUNK_CACHE_VERSION}|index:${index}`;
}

/**
 * A contextual document answer whose group count, or one group's vector count, differs from what was
 * sent. The check covers one provider call's answer before any of its vectors is stored, so a short
 * answer stores nothing of that call; in a `HypaProcessorV2` batch run, the batches that succeeded
 * are still stored when another fails. Contextual queries are checked by `checkVectors` instead (an
 * ordinary `Error` for a missing vector; a group's extra vectors are ignored).
 */
export class ContextualEmbeddingCountError extends Error {
    constructor(expected: number, received: number) {
        super(`Contextual embedding count mismatch: expected ${expected}, received ${received}`);
        this.name = "ContextualEmbeddingCountError";
    }
}

export interface ContextualEmbeddingProvider {
    readonly modelId: string;
    embedDocumentGroups(groups: string[][]): Promise<VectorArray[][]>;
    embedQueries(queries: string[]): Promise<VectorArray[]>;
    getCacheKeySuffix(contextTexts?: string[]): string;
}

export function isContextModel(model: string): boolean {
    return isVoyageContextModel(model);
}

export function getContextProvider(env: EmbeddingEnv, model: string): ContextualEmbeddingProvider | null {
    return isVoyageContextModel(model) ? new VoyageContextProvider(env, model) : null;
}

const VOYAGE_API_URL = "https://api.voyageai.com/v1/contextualizedembeddings";
const MAX_CHUNKS_PER_REQUEST = 16000;
const MAX_INPUTS_PER_REQUEST = 1000;

function countTextsForModel(
    env: EmbeddingEnv,
    model: HypaModel,
    customModelName: string | undefined,
    texts: readonly string[],
): number[] | Promise<number[]> {
    checkAborted(env);
    if (texts.length === 0) return [];
    if (usesVoyageTokenizer(model, customModelName) && env.countVoyageTokens) {
        return countEmbeddingTokensBatch(texts, async (unique) => {
            const counts: number[] = [];
            for (const text of unique) {
                checkAborted(env);
                counts.push(await env.countVoyageTokens!(text, env.signal));
                checkAborted(env);
            }
            return counts;
        });
    }
    return texts.map(countUtf8Bytes);
}

function sumGroupCounts(groups: readonly (readonly string[])[], flatCounts: readonly number[]): number[] {
    let offset = 0;
    return groups.map((group) => {
        let sum = 0;
        for (let i = 0; i < group.length; i++) {
            sum += flatCounts[offset++];
        }
        return sum;
    });
}

function countGroupTokens(
    env: EmbeddingEnv,
    model: string,
    groups: readonly (readonly string[])[],
): number[] | Promise<number[]> {
    if (groups.length <= 1) return groups.map(() => 0);
    const flatCounts = countTextsForModel(env, model as HypaModel, undefined, groups.flat());
    return Array.isArray(flatCounts)
        ? sumGroupCounts(groups, flatCounts)
        : flatCounts.then((counts) => sumGroupCounts(groups, counts));
}

function batchContextualGroups<T>(groups: T[][], groupTokenCounts: readonly number[]): T[][][] {
    return batchContextualGroupsByBudget(
        groups,
        groupTokenCounts,
        MAX_INPUTS_PER_REQUEST,
        MAX_CHUNKS_PER_REQUEST,
        MAX_EMBEDDING_TOKENS_PER_REQUEST,
    );
}

class VoyageContextProvider implements ContextualEmbeddingProvider {
    readonly modelId: string;
    /** The `hypaModel` value, which names the vectors in the cache keys. */
    private readonly model: string;
    private env: EmbeddingEnv;

    constructor(env: EmbeddingEnv, model: string) {
        this.env = env;
        this.model = model;
        this.modelId = VOYAGE_CONTEXT_MODELS[model].id;
    }

    private getApiKey(): string {
        const apiKey = this.env.db.voyageApiKey?.trim();
        if (!apiKey) {
            throw voyageKeyMissing(this.model);
        }
        return apiKey;
    }

    async embedDocumentGroups(groups: string[][]): Promise<VectorArray[][]> {
        const apiKey = this.getApiKey();
        if (groups.length === 0) return [];
        const groupCountsOrPromise = countGroupTokens(this.env, this.model, groups);
        const groupTokenCounts = Array.isArray(groupCountsOrPromise)
            ? groupCountsOrPromise
            : await groupCountsOrPromise;
        const batches = batchContextualGroups(groups, groupTokenCounts);
        const outputOptions = voyageContextOutputOptions(this.model);
        const allResults: VectorArray[][] = new Array(groups.length);

        let groupOffset = 0;
        for (const batch of batches) {
            const results = await httpEmbeddingElements(
                this.env,
                "voyage-context",
                VOYAGE_API_URL,
                "Bearer " + apiKey,
                { model: this.modelId, inputs: batch, input_type: "document", ...outputOptions },
                "inputs",
                "contextual-document",
                batch,
                (inputs) => inputs,
                (data, inputs) => {
                    if (!data?.data) throw new Error(errorText(data));
                    if (!Array.isArray(data.data)) {
                        throw new Error("The embedding provider returned malformed vectors");
                    }
                    if (data.data.length !== inputs.length) {
                        throw new ContextualEmbeddingCountError(inputs.length, data.data.length);
                    }
                    return inputs.map((group, i) => {
                        const vectors = Array.isArray(data.data[i]?.data)
                            ? data.data[i].data.map((item: { embedding: VectorArray }) => item?.embedding)
                            : null;
                        if (Array.isArray(vectors) && vectors.length !== group.length) {
                            throw new ContextualEmbeddingCountError(group.length, vectors.length);
                        }
                        return checkVectors(vectors, group.length);
                    });
                },
            );
            checkAborted(this.env);
            results.forEach((vectors, i) => {
                allResults[groupOffset + i] = checkVectors(vectors, batch[i].length);
            });

            groupOffset += batch.length;
        }

        return allResults;
    }

    async embedQueries(queries: string[]): Promise<VectorArray[]> {
        const apiKey = this.getApiKey();
        if (queries.length === 0) return [];
        let batches: string[][];
        if (queries.length > 1) {
            const countsOrPromise = countTextsForModel(this.env, this.model as HypaModel, undefined, queries);
            const counts = Array.isArray(countsOrPromise) ? countsOrPromise : await countsOrPromise;
            batches = batchByTokenBudget(queries, counts, MAX_INPUTS_PER_REQUEST);
        } else {
            batches = [queries];
        }
        const outputOptions = voyageContextOutputOptions(this.model);
        const allResults: VectorArray[] = [];
        for (const batch of batches) {
            const results = await httpEmbeddingElements(
                this.env,
                "voyage-context",
                VOYAGE_API_URL,
                "Bearer " + apiKey,
                { inputs: batch.map((text) => [text]), model: this.modelId, input_type: "query", ...outputOptions },
                "inputs",
                "query",
                batch,
                (inputs) => inputs.map((text) => [text]),
                (data, inputs) => {
                    if (!data?.data) throw new Error(errorText(data));
                    const vectors = Array.isArray(data.data)
                        ? data.data.map((group: { data: { embedding: VectorArray }[] }) => group?.data?.[0]?.embedding)
                        : null;
                    return checkVectors<VectorArray>(vectors, inputs.length).map((vector) => [vector]);
                },
            );
            checkAborted(this.env);
            allResults.push(
                ...checkVectors(
                    results.map((group) => group[0]),
                    batch.length,
                ),
            );
        }
        return allResults;
    }

    getCacheKeySuffix(contextTexts?: string[]): string {
        const ctxPart = contextTexts && contextTexts.length > 1 ? `|ctx:${contextHash(contextTexts)}` : "";
        return `|${VOYAGE_CONTEXT_MODELS[this.model].cacheKeySuffix}${ctxPart}`;
    }
}

function resolveCustomEmbeddingUrl(customEmbeddingUrl: string): string {
    const url = new URL(customEmbeddingUrl);
    const path = url.pathname.replace(/\/+$/, "");
    url.pathname = path.endsWith("/embeddings") ? path : `${path}/embeddings`;
    return url.href;
}

/** The embedding space shared by document and query keys. Defaults match the automatic HypaProcesser. */
export function embeddingSpaceKey(
    env: EmbeddingEnv,
    model: HypaModel = env.db.hypaModel || "MiniLM",
    customEmbeddingUrl = env.db.hypaCustomSettings?.url?.trim() || "",
): string {
    if (isVoyageContextModel(model)) return VOYAGE_CONTEXT_MODELS[model].cacheKeySuffix;
    if (model !== "custom") return model;
    const customModel = env.db.hypaCustomSettings?.model?.trim();
    const suffix = customModel ? `-${customModel}` : "";
    let endpoint = "invalid-url";
    try {
        const url = new URL(resolveCustomEmbeddingUrl(customEmbeddingUrl));
        endpoint = createHash("sha256").update(customEmbeddingRoute(url)).digest("hex");
    } catch {
        // An invalid URL cannot produce vectors; never put its raw, possibly credentialed text in a key.
    }
    return `${model}${suffix}|endpoint-v2:${endpoint}`;
}

/** The custom embedding server's request (`hypaCustomSettings`), shared by both processors. */
async function customEmbeds(
    env: EmbeddingEnv,
    customEmbeddingUrl: string,
    input: string[] | string,
    kind: EmbeddingKind,
): Promise<VectorArray[]> {
    if (!customEmbeddingUrl) {
        throw new Error("Custom model requires a Custom Server URL");
    }
    const settings = env.db.hypaCustomSettings;
    return textEmbeddingRequest(
        env,
        "custom",
        resolveCustomEmbeddingUrl(customEmbeddingUrl),
        settings?.key?.trim() ? "Bearer " + settings.key.trim() : undefined,
        { input, ...(settings?.model?.trim() ? { model: settings.model.trim() } : {}) },
        input,
        kind,
    );
}

async function openAIEmbeds(
    env: EmbeddingEnv,
    model: string,
    input: string[] | string,
    kind: EmbeddingKind,
): Promise<VectorArray[]> {
    return textEmbeddingRequest(
        env,
        "openai",
        "https://api.openai.com/v1/embeddings",
        "Bearer " + env.supaMemoryKey,
        { input, model: openAIModels[model] },
        input,
        kind,
    );
}

/**
 * Voyage `/v1/embeddings` has different document and query vectors, cached separately. Both
 * processors cap batches at 50 texts and `MAX_EMBEDDING_TOKENS_PER_REQUEST` tokens (unless one text
 * exceeds the budget); sharing can only shrink that physical batch.
 */
async function voyageEmbeds(
    env: EmbeddingEnv,
    model: string,
    input: string[] | string,
    inputType: EmbeddingKind,
): Promise<VectorArray[]> {
    const apiKey = env.db.voyageApiKey?.trim();
    if (!apiKey) {
        throw voyageKeyMissing(model);
    }
    return textEmbeddingRequest(
        env,
        "voyage",
        "https://api.voyageai.com/v1/embeddings",
        "Bearer " + apiKey,
        { input, model: VOYAGE_EMBEDDING_MODELS[model].id, input_type: inputType },
        input,
        inputType,
    );
}

/**
 * The tab's `HypaProcesser` on an `EmbeddingEnv`: stored texts' vectors (`addText`, cached in the
 * `VectorCache` under embedding-space keys) and a dot-product search. Search queries use the same
 * disjoint cache namespace as Structured Memory.
 */
export class HypaProcesser {
    vectors: memoryVector[];
    env: EmbeddingEnv;
    model: HypaModel;
    customEmbeddingUrl: string;

    constructor(env: EmbeddingEnv, model: HypaModel | "auto" = "auto", customEmbeddingUrl?: string) {
        this.env = env;
        this.vectors = [];
        const db = env.db;
        if (model === "auto") {
            this.model = db.hypaModel || "MiniLM";
        } else {
            this.model = model;
        }
        this.customEmbeddingUrl = customEmbeddingUrl?.trim() || db.hypaCustomSettings?.url?.trim() || "";
    }

    async embedDocuments(texts: string[]): Promise<VectorArray[]> {
        if (texts.length === 0) return [];
        if (Object.keys(localModels.models).includes(this.model)) {
            const subPrompts = chunkArray(texts, 50);
            const embeddings: VectorArray[] = [];
            for (let i = 0; i < subPrompts.length; i += 1) {
                const data = await this.getEmbeds(subPrompts[i], "document");
                embeddings.push(...data);
            }
            return embeddings;
        }
        return await this.getEmbeds(texts, "document");
    }

    async getEmbeds(input: string[] | string, inputType: "query" | "document" = "query"): Promise<VectorArray[]> {
        if (isContextModel(this.model)) {
            const provider = getContextProvider(this.env, this.model)!;
            const inputs: string[] = Array.isArray(input) ? input : [input];
            if (inputType === "query") {
                return await provider.embedQueries(inputs);
            }
            const groups = inputs.map((s) => [s]);
            const results = await provider.embedDocumentGroups(groups);
            return checkVectors(
                results.map((group) => group[0]),
                inputs.length,
            );
        }
        if (Object.keys(localModels.models).includes(this.model)) {
            if (Array.isArray(input) && input.length > 50) {
                const embeddings: VectorArray[] = [];
                for (const batch of chunkArray(input, 50)) {
                    embeddings.push(...(await this.getEmbeds(batch, inputType)));
                }
                return embeddings;
            }
            const inputs: string[] = Array.isArray(input) ? input : [input];
            return await localEmbeds(this.env, this.model, inputs, inputType);
        }
        if (Array.isArray(input) && input.length > 1) {
            const countsOrPromise = countTextsForModel(
                this.env,
                this.model,
                this.env.db.hypaCustomSettings?.model,
                input,
            );
            const counts = Array.isArray(countsOrPromise) ? countsOrPromise : await countsOrPromise;
            const batches = batchByTokenBudget(input, counts, 50);
            const embeddings: VectorArray[] = [];
            for (const batch of batches) {
                embeddings.push(...(await this.embedApiBatch(batch, inputType)));
            }
            return embeddings;
        }
        return await this.embedApiBatch(input, inputType);
    }

    private async embedApiBatch(input: string[] | string, inputType: "query" | "document"): Promise<VectorArray[]> {
        if (this.model === "custom") {
            return customEmbeds(this.env, this.customEmbeddingUrl, input, inputType);
        }
        if (this.model === "ada" || this.model === "openai3small" || this.model === "openai3large") {
            return openAIEmbeds(this.env, this.model, input, inputType);
        }
        if (isVoyageEmbeddingModel(this.model)) {
            return voyageEmbeds(this.env, this.model, input, inputType);
        }
        throw new Error(`Unsupported model: ${this.model}`);
    }

    private documentKeys(texts: readonly string[]) {
        checkAborted(this.env);
        const space = embeddingSpaceKey(this.env, this.model, this.customEmbeddingUrl);
        // Callers also mutate `vectors` directly, so rebuild membership for each admission.
        const loaded = new Set(this.vectors.map(({ content }) => content));
        const keys = new Map<string, string>();
        for (const text of texts) {
            if (!loaded.has(text) && !keys.has(text)) keys.set(text, `${text}|${space}`);
        }
        return keys;
    }

    /** Cache warmers need only the unique misses, in document order. */
    missingDocuments(texts: readonly string[]): string[] {
        const keys = this.documentKeys(texts);
        const cached = this.env.cache.hasMany([...keys.values()]);
        return [...keys.keys()].filter((_, index) => !cached[index]);
    }

    /** Loads cached documents into this processor without embedding; returns unique missing texts. */
    loadCachedDocuments(texts: readonly string[]): string[] {
        const keys = this.documentKeys(texts);
        const cached = loadVectors(this.env, keys);
        const missing: string[] = [];
        for (const text of keys.keys()) {
            const embedding = cached.get(text);
            if (embedding) this.vectors.push({ content: text, embedding, alreadySaved: true });
            else missing.push(text);
        }
        return missing;
    }

    /**
     * Cached query vectors in input order, embedding only unique misses with query input type.
     * Keys contain no pipe, so no document or HypaProcessorV2 key can equal one. The discriminator
     * matches document keys' embedding space, including the normalized custom endpoint, without credentials.
     */
    async getCachedQueries(input: string | readonly string[]): Promise<VectorArray[]> {
        checkAborted(this.env);
        const texts = typeof input === "string" ? [input] : input;
        const space = embeddingSpaceKey(this.env, this.model, this.customEmbeddingUrl);
        const key = (text: string) =>
            "structured-query-v2:" +
            createHash("sha256")
                .update(JSON.stringify([space, text]))
                .digest("hex");
        const keys = new Map([...new Set(texts)].map((text) => [text, key(text)]));
        const vectors = loadVectors(this.env, keys);
        const missing = [...keys.keys()].filter((text) => !vectors.has(text));
        if (missing.length > 0) {
            const embedded = await this.getEmbeds(typeof input === "string" ? missing[0] : missing, "query");
            checkAborted(this.env);
            missing.forEach((text, index) => {
                vectors.set(text, embedded[index]);
                saveVector(this.env, keys.get(text)!, embedded[index]);
            });
        }
        return texts.map((text) => vectors.get(text)!);
    }

    async addText(texts: string[]) {
        texts = this.loadCachedDocuments(texts);
        if (texts.length === 0) {
            return;
        }
        const space = embeddingSpaceKey(this.env, this.model, this.customEmbeddingUrl);
        const vectors = await this.embedDocuments(texts);

        const memoryVectors: memoryVector[] = vectors.map((embedding, idx) => ({
            content: texts[idx],
            embedding,
        }));

        for (let i = 0; i < memoryVectors.length; i++) {
            const vec = memoryVectors[i];
            if (!vec.alreadySaved) {
                saveVector(this.env, `${texts[i]}|${space}`, vec.embedding);
            }
        }

        this.vectors = memoryVectors.concat(this.vectors);
    }

    async similaritySearch(query: string) {
        const results = await this.similaritySearchScored(query);
        return results.map((result) => result[0]);
    }

    async similaritySearchScored(query: string) {
        checkAborted(this.env);
        if (this.vectors.length === 0) return [];
        const [queryVector] = await this.getCachedQueries(query);
        return this.similaritySearchVectorWithScore(queryVector);
    }

    /** Score one result of getCachedQueries without retaining a ranking for every query. */
    similaritySearchVectorWithScore(query: VectorArray): [string, number][] {
        checkAborted(this.env);
        const memoryVectors = this.vectors;
        const sim = similarity;
        const searches = memoryVectors
            .map((vector, index) => ({
                similarity: sim(query, vector.embedding),
                index,
            }))
            .sort((a, b) => b.similarity - a.similarity);

        const result: [string, number][] = searches.map((search) => [
            memoryVectors[search.index].content,
            search.similarity,
        ]);

        return result;
    }

    /** The cached chunks for the HypaV3 subclass. */
    protected cached<T>(keys: ReadonlyMap<T, string>): Map<T, CachedVector> {
        return loadVectors(this.env, keys);
    }

    /** `this.forage.setItem(key, vector)`. */
    protected store(key: string, vector: memoryVector): void {
        saveVector(this.env, key, vector.embedding);
    }
}

export function similarity(a: VectorArray, b: VectorArray) {
    let dot = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
    }
    return dot;
}

export function cosineSimilarity(a: VectorArray, b: VectorArray): number {
    let dot = 0;
    let magA = 0;
    let magB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        magA += a[i] * a[i];
        magB += b[i] * b[i];
    }
    return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

export function contextHash(texts: string[]): string {
    // JSON preserves chunk boundaries; the shared 53-bit hash replaces the old 32-bit cache keys.
    return textHash(JSON.stringify(texts));
}

const chunkArray = <T>(arr: T[], chunkSize: number) =>
    arr.reduce((chunks, elem, index) => {
        const chunkIndex = Math.floor(index / chunkSize);
        const chunk = chunks[chunkIndex] || [];
        chunks[chunkIndex] = chunk.concat([elem]);
        return chunks;
    }, [] as T[][]);

interface HypaProcessorV2Options {
    model?: HypaModel;
    customEmbeddingUrl?: string;
    rateLimiter?: TaskRateLimiter;
}

export interface EmbeddingText<TMetadata> {
    id: string;
    content: string;
    metadata?: TMetadata;
}

export interface EmbeddingResult<TMetadata> extends EmbeddingText<TMetadata> {
    embedding: EmbeddingVector;
}

export type EmbeddingVector = number[] | Float32Array;

/**
 * The tab's `HypaProcessorV2` on an `EmbeddingEnv`: API requests go through its `TaskRateLimiter`,
 * whose queued tasks the job's abort cancels; grouped contextual documents carry their chunk
 * position in their keys (`contextualChunkCacheKey`).
 */
export class HypaProcessorV2<TMetadata> {
    private readonly options: Required<HypaProcessorV2Options>;
    public progressCallback: ((queuedCount: number) => void) | null = null;
    public vectors: Map<string, EmbeddingResult<TMetadata>> = new Map();
    private contextualVectors = new Map<string, EmbeddingVector>();
    private env: EmbeddingEnv;

    public constructor(env: EmbeddingEnv, options?: HypaProcessorV2Options) {
        this.env = env;
        const db = env.db;

        this.options = {
            model: db.hypaModel || "MiniLM",
            customEmbeddingUrl: db.hypaCustomSettings?.url?.trim() || "",
            rateLimiter: new TaskRateLimiter(),
            ...options,
        };
    }

    public async addTexts(ebdTexts: EmbeddingText<TMetadata>[]): Promise<void> {
        await this.getEmbeds(ebdTexts, true);
    }

    public async similaritySearchScoredBatch(queries: string[]): Promise<[EmbeddingResult<TMetadata>, number][][]> {
        checkAborted(this.env);
        if (this.vectors.size === 0 || queries.length === 0) {
            return queries.map(() => []);
        }

        // Remove duplicate queries
        const uniqueQueries = [...new Set(queries)];

        // Convert queries to EmbeddingText array
        const ebdTexts: EmbeddingText<TMetadata>[] = uniqueQueries.map((query, index) => ({
            id: `query-${index}`,
            content: query,
        }));

        // Get query embeddings (don't save to memory)
        const ebdResults = await this.getEmbeds(ebdTexts, false);
        checkAborted(this.env);

        const scoredResultsMap = new Map<string, [EmbeddingResult<TMetadata>, number][]>();

        // Calculate similarity for each unique query
        for (let i = 0; i < uniqueQueries.length; i++) {
            const ebdResult = ebdResults[i];

            const scoredVectors = Array.from(this.vectors.values())
                .map((vector): [EmbeddingResult<TMetadata>, number] => [
                    vector,
                    this.similarity(ebdResult.embedding, vector.embedding),
                ])
                .sort((a, b) => b[1] - a[1]);

            scoredResultsMap.set(uniqueQueries[i], scoredVectors);
        }

        return queries.map((query) => scoredResultsMap.get(query)!);
    }

    private async getEmbeds(
        ebdTexts: EmbeddingText<TMetadata>[],
        saveToMemory: boolean = true,
    ): Promise<EmbeddingResult<TMetadata>[]> {
        checkAborted(this.env);
        if (ebdTexts.length === 0) {
            return [];
        }

        const resultMap: Map<string, EmbeddingResult<TMetadata>> = new Map();
        // The arrays a task read from the cache after its wait. They are stored already, so only a
        // vector this call computed is saved; a cache read answers a fresh array per hit.
        const warmedVectors = new WeakSet<VectorArray>();
        // Stored texts are documents; the texts of a search (not kept) are its queries.
        const inputType = saveToMemory ? "document" : "query";

        const ctxProvider = isContextModel(this.options.model)
            ? getContextProvider(this.env, this.options.model)
            : null;
        if (ctxProvider && saveToMemory) {
            const metadataGroups = new Map<TMetadata | undefined, EmbeddingText<TMetadata>[]>();
            for (const item of ebdTexts) {
                const group = metadataGroups.get(item.metadata) || [];
                group.push(item);
                metadataGroups.set(item.metadata, group);
            }

            const groupsToEmbed: EmbeddingText<TMetadata>[][] = [];
            const cacheKeys = new Map<string, string>();
            for (const group of metadataGroups.values()) {
                const texts = group.map((item) => item.content);
                group.forEach((item, index) => {
                    cacheKeys.set(item.id, this.getCacheKey(item.content, texts, "document", index));
                });
            }
            const hits = loadVectors(this.env, cacheKeys, this.contextualVectors);
            for (const group of metadataGroups.values()) {
                let allCached = true;
                for (const item of group) {
                    const cached = hits.get(item.id);
                    if (cached) {
                        resultMap.set(item.id, { ...item, embedding: cached });
                    } else {
                        allCached = false;
                    }
                }

                if (!allCached) {
                    // Re-embed every member in its original position, including in-memory hits.
                    groupsToEmbed.push(group);
                }
            }

            if (groupsToEmbed.length > 0) {
                const groupCountsOrPromise = countGroupTokens(
                    this.env,
                    this.options.model,
                    groupsToEmbed.map((group) => group.map((item) => item.content)),
                );
                const groupTokenCounts = Array.isArray(groupCountsOrPromise)
                    ? groupCountsOrPromise
                    : await groupCountsOrPromise;
                const batches = batchContextualGroups(groupsToEmbed, groupTokenCounts);
                const embeddingTasks = batches.map((batch) => async () => {
                    checkAborted(this.env);
                    // Another job may have warmed these groups while this task waited for its slot.
                    const warmed = this.env.cache.getMany(
                        batch.flatMap((group) => group.map((item) => cacheKeys.get(item.id)!)),
                    );
                    for (const vector of warmed) if (vector) warmedVectors.add(vector);
                    let offset = 0;
                    const cached = batch.map((group) => group.map(() => warmed[offset++]));
                    const missing = batch.filter((_group, index) => !cached[index].every(Boolean));
                    const groups = missing.map((group) => group.map((item) => item.content));
                    const results = groups.length > 0 ? await ctxProvider.embedDocumentGroups(groups) : [];

                    // Validate the entire call before saving any of its vectors.
                    if (results.length !== groups.length) {
                        throw new ContextualEmbeddingCountError(groups.length, results.length);
                    }
                    for (let i = 0; i < groups.length; i++) {
                        const received = results[i]?.length ?? 0;
                        if (received !== groups[i].length) {
                            throw new ContextualEmbeddingCountError(groups[i].length, received);
                        }
                    }
                    let index = 0;
                    return batch.map((group, i) =>
                        checkVectors<VectorArray>(
                            cached[i].every(Boolean) ? cached[i] : results[index++],
                            group.length,
                        ),
                    );
                });
                const batchResult = await this.executeEmbeddingTasks(embeddingTasks);
                const errors: Error[] = [];

                batchResult.results.forEach((result, batchIndex) => {
                    if (!result.success) {
                        errors.push(result.error!);
                        return;
                    }
                    if (!result.data) {
                        errors.push(new Error("No embeddings found in the response."));
                        return;
                    }

                    batches[batchIndex].forEach((group, i) => {
                        group.forEach((item, j) => {
                            const embedding = result.data![i][j];
                            if (!warmedVectors.has(embedding)) saveVector(this.env, cacheKeys.get(item.id)!, embedding);
                            resultMap.set(item.id, { ...item, embedding });
                        });
                    });
                });

                if (errors.length > 0) {
                    throw errors.find((error) => !(error instanceof TaskCanceledError)) || errors[0];
                }
            }

            for (const item of ebdTexts) {
                const result = resultMap.get(item.id)!;
                this.contextualVectors.set(cacheKeys.get(item.id)!, result.embedding);
                this.vectors.set(item.id, result);
            }
            return ebdTexts.map((item) => resultMap.get(item.id)!);
        }

        // Context-free misses with the same key share a vector, while results keep their input IDs.
        const misses = new Map<string, EmbeddingText<TMetadata>[]>();
        const missingIds: string[] = [];
        const keys = new Map<EmbeddingText<TMetadata>, string>();
        for (const item of ebdTexts) {
            if (!saveToMemory || !this.vectors.has(item.id)) {
                keys.set(item, this.getCacheKey(item.content, undefined, inputType));
            }
        }
        const hits = loadVectors(this.env, keys);
        for (const item of ebdTexts) {
            const { id, content, metadata } = item;

            // Use if already in memory
            if (saveToMemory && this.vectors.has(id)) {
                resultMap.set(id, this.vectors.get(id)!);
                continue;
            }

            // The client's cached object is `{ content, embedding }`: a hit has no `id` of its own.
            const embedding = hits.get(item);
            if (embedding) {
                const cached = { content, embedding, metadata } as EmbeddingResult<TMetadata>;
                if (saveToMemory) this.vectors.set(id, cached);
                resultMap.set(id, cached);
            } else {
                const key = keys.get(item)!;
                missingIds.push(id);
                const group = misses.get(key);
                if (group) group.push(item);
                else misses.set(key, [item]);
            }
        }

        if (misses.size === 0) {
            return ebdTexts.map((item) => resultMap.get(item.id)!);
        }

        const missKeys = [...misses.keys()];
        const contentsOf = (keys: string[]) => keys.map((key) => misses.get(key)![0].content);
        let chunks: string[][];
        if (this.isLocalModel()) {
            chunks = this.chunkArray(missKeys, this.getOptimalChunkSize());
        } else if (missKeys.length > 1) {
            const countsOrPromise = countTextsForModel(
                this.env,
                this.options.model,
                this.env.db.hypaCustomSettings?.model,
                contentsOf(missKeys),
            );
            const counts = Array.isArray(countsOrPromise) ? countsOrPromise : await countsOrPromise;
            chunks = batchByTokenBudget(missKeys, counts, this.getOptimalChunkSize());
        } else {
            chunks = [missKeys];
        }
        const storeResults = (keys: string[], embeddings: EmbeddingVector[]) => {
            embeddings.forEach((embedding, index) => {
                const key = keys[index];
                if (!warmedVectors.has(embedding)) saveVector(this.env, key, embedding);
                for (const item of misses.get(key)!) {
                    resultMap.set(item.id, { id: item.id, content: item.content, metadata: item.metadata, embedding });
                }
            });
        };

        try {
            if (this.isLocalModel()) {
                // Local model: Sequential processing
                for (let i = 0; i < chunks.length; i++) {
                    this.progressCallback?.(chunks.length - i - 1);

                    const chunk = chunks[i];
                    const embeddings = await this.getLocalEmbeds(contentsOf(chunk), inputType);
                    checkAborted(this.env);
                    storeResults(chunk, embeddings);
                }
            } else {
                // API model: Parallel processing
                const embeddingTasks = chunks.map((chunk) => async () => {
                    checkAborted(this.env);
                    const cached = this.env.cache.getMany(chunk);
                    for (const vector of cached) if (vector) warmedVectors.add(vector);
                    const missing = chunk.filter((_key, index) => !cached[index]);
                    const embedded = missing.length > 0 ? await this.getAPIEmbeds(contentsOf(missing), inputType) : [];
                    let index = 0;
                    return checkVectors<EmbeddingVector>(
                        cached.map((vector) => vector ?? embedded[index++]),
                        chunk.length,
                    );
                });
                const batchResult = await this.executeEmbeddingTasks(embeddingTasks);
                const errors: Error[] = [];

                batchResult.results.forEach((result, i) => {
                    if (!result.success) {
                        errors.push(result.error!);
                        return;
                    }

                    if (!result.data) {
                        errors.push(new Error("No embeddings found in the response."));
                        return;
                    }

                    storeResults(chunks[i], result.data);
                });

                if (errors.length > 0) {
                    throw errors.find((error) => !(error instanceof TaskCanceledError)) || errors[0];
                }
            }
        } finally {
            if (saveToMemory) {
                // Keep admission order for tied scores and retain successful batches on partial failure.
                for (const id of missingIds) {
                    const result = resultMap.get(id);
                    if (result) this.vectors.set(id, result);
                }
            }
        }

        return ebdTexts.map((item) => resultMap.get(item.id)!);
    }

    private async executeEmbeddingTasks<T>(tasks: Array<() => Promise<T>>): Promise<BatchResult<T>> {
        const rateLimiter = this.options.rateLimiter;
        rateLimiter.taskQueueChangeCallback = this.progressCallback;

        // An abort of the job ends the tasks still waiting (one may wait a minute for the rate window).
        const onAbort = () => rateLimiter.cancelPendingTasks("request aborted");
        this.env.signal.addEventListener("abort", onAbort, { once: true });
        try {
            checkAborted(this.env);
            const result = await rateLimiter.executeBatch(tasks);
            checkAborted(this.env);
            return result;
        } finally {
            this.env.signal.removeEventListener("abort", onAbort);
        }
    }

    private similarity(a: EmbeddingVector, b: EmbeddingVector): number {
        let dot = 0;
        let magA = 0;
        let magB = 0;

        for (let i = 0; i < a.length; i++) {
            dot += a[i] * b[i];
            magA += a[i] * a[i];
            magB += b[i] * b[i];
        }

        return dot / (Math.sqrt(magA) * Math.sqrt(magB));
    }

    /**
     * The vector's cache key: the text and embedding space, plus any contextual group.
     * Contextual documents also carry their position in the group and the chunk cache version.
     * A Voyage `/v1/embeddings` model embeds queries and documents differently (`input_type`), so its
     * query vectors are kept under their own key.
     */
    private getCacheKey(
        content: string,
        contextTexts?: string[],
        inputType: "query" | "document" = "document",
        chunkIndex?: number,
    ): string {
        const ctxProvider = isContextModel(this.options.model)
            ? getContextProvider(this.env, this.options.model)
            : null;
        // Contextual suffixes carry the model and any dimension tag (e.g. `|voyageContext4|dim:2048`),
        // so keep the prefix at the bare model name to avoid repeating `|dim:2048`.
        const space = ctxProvider
            ? this.options.model
            : embeddingSpaceKey(this.env, this.options.model, this.options.customEmbeddingUrl);
        const ctxSuffix = ctxProvider ? ctxProvider.getCacheKeySuffix(contextTexts) : "";

        const querySuffix =
            inputType === "query" && (isVoyageEmbeddingModel(this.options.model) || isContextModel(this.options.model))
                ? "|query"
                : "";

        const baseKey = `${content}|${space}${ctxSuffix}${querySuffix}`;
        return ctxProvider && inputType === "document" ? contextualChunkCacheKey(baseKey, chunkIndex!) : baseKey;
    }

    /**
     * The client's sizes: 50 for an API, else the browser's WASM branch (its core count, at most 10).
     * A server has no WebGPU; the cores are this process's.
     */
    private getOptimalChunkSize(): number {
        // API
        if (!this.isLocalModel()) {
            return 50;
        }

        const cpuCores = os.availableParallelism() || 4;

        return Math.min(cpuCores, 10);
    }

    private isLocalModel(): boolean {
        return Object.keys(localModels.models).includes(this.options.model);
    }

    private chunkArray<T>(array: T[], size: number): T[][] {
        const chunks: T[][] = [];

        for (let i = 0; i < array.length; i += size) {
            chunks.push(array.slice(i, i + size));
        }

        return chunks;
    }

    private async getLocalEmbeds(contents: string[], inputType: EmbeddingKind): Promise<EmbeddingVector[]> {
        return await localEmbeds(this.env, this.options.model, contents, inputType);
    }

    private async getAPIEmbeds(contents: string[], inputType: EmbeddingKind): Promise<EmbeddingVector[]> {
        if (this.options.model === "custom") {
            return customEmbeds(this.env, this.options.customEmbeddingUrl, contents, inputType);
        } else if (["ada", "openai3small", "openai3large"].includes(this.options.model)) {
            return openAIEmbeds(this.env, this.options.model, contents, inputType);
        } else if (isVoyageEmbeddingModel(this.options.model)) {
            return voyageEmbeds(this.env, this.options.model, contents, inputType);
        } else if (isContextModel(this.options.model)) {
            const provider = getContextProvider(this.env, this.options.model)!;
            return provider.embedQueries(contents);
        }
        throw new Error(`Unsupported model: ${this.options.model}`);
    }
}
