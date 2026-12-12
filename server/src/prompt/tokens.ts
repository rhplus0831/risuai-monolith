import { LRUMap } from "mnemonist";
import type { LLMTokenizer } from "../../../shared/llm.ts";
import { selectTokenizer, tokenizerIdentityKey, type TabTokenScope } from "../../../shared/tokenizerChoice.ts";
import { tokenCountCacheKey, type TokenCountCache } from "../data/tokenCountCache.ts";
import { tokenizerCountIdentity } from "./tokenizers/countVersions.ts";
import type { TokenizerFamily, Tokenizers } from "./tokenizers/index.ts";

/**
 * The server's token counter for jobs and tab-supplied scopes (`/api/tokens/count` and LLM requests).
 * The shared `selectTokenizer` routes to the server's tokenizers. Local counts use a 10,000-entry LRU keyed
 * by a fixed-size digest of `tokenCountKey`, and optionally a persistent cache with the same count identity.
 * Both work regardless of `useTokenizerCaching`. That setting enables a separate encoded-id LRU keyed by
 * the captured scope (including the model's `internalID`) and text, bounded at 2 MiB per entry and 32 MiB
 * total for keys and ids. Browser ids are a frozen reference captured from the former client tokenizer
 * (`server/src/tests/fixtures/tokens/browser-ids.json`).
 *
 * - A legacy plugin provider's `custom` tokenizer (`tokenizerFunc`) is never called; the text is
 *   counted with `cl100k_base`, including counts requested by the tab.
 * - Google's `countTokens` uses the server's `llmSecrets.google.accessToken`, with an LRU of 1,500;
 *   a count rejects after 30 s.
 */

/** Maximum entries in the Google count cache. */
export const TOKEN_CACHE_SIZE = 1500;
/** Maximum entries in the local scalar count cache. */
export const TOKEN_COUNT_LRU_SIZE = 10_000;
/** Maximum key and id bytes per entry in the local encoded-id cache. */
export const TOKEN_ID_CACHE_MAX_ENTRY_BYTES = 2 * 1024 * 1024;
/** Maximum key and id bytes across all entries in the local encoded-id cache. */
export const TOKEN_ID_CACHE_MAX_BYTES = 32 * 1024 * 1024;
/** Also bound the per-entry overhead for short texts. */
const TOKEN_ID_CACHE_MAX_ENTRIES = 1500;
/** Deadline for an active Google count, starting when its fetch is sent rather than while queued. */
export const GOOGLE_COUNT_TIMEOUT_MS = 30_000;
/** Maximum simultaneous Google count calls; additional distinct counts wait in a queue. */
export const GOOGLE_COUNT_MAX_CONCURRENT = 8;

/** Captured model/tokenizer choices and the server-held Google key used for one counting scope. */
export type TokenCountScope = {
    /** The main slot's derived `aiModel` and its profile's `currentPluginProvider`. */
    aiModel: string;
    currentPluginProvider: string;
    /** The catalogue entry of `aiModel`: its family, and the model id Google counts with. */
    model: { tokenizer: LLMTokenizer; internalID?: string };
    /** The legacy plugin provider's declared `tokenizer` option, or `"none"`. */
    pluginTokenizer: string;
    /** The main profile's tokenizer override (`openrouter` and `reverse_proxy`). */
    customTokenizer: string;
    /** Global provider behavior. */
    googleClaudeTokenizing: boolean;
    useTokenizerCaching: boolean;
    /** `llmSecrets.google.accessToken`, for `googleClaudeTokenizing`. */
    googleAccessToken?: string;
};

/** The tab's scope with the stored Google key, shared by LLM requests and token counts. */
export function tokenScopeFromTab(tokenizer: TabTokenScope, googleAccessToken: string | undefined): TokenCountScope {
    return {
        aiModel: tokenizer.aiModel,
        currentPluginProvider: tokenizer.currentPluginProvider,
        model: {
            tokenizer: tokenizer.modelTokenizer,
            ...(tokenizer.modelInternalID !== undefined ? { internalID: tokenizer.modelInternalID } : {}),
        },
        pluginTokenizer: tokenizer.pluginTokenizer,
        customTokenizer: tokenizer.customTokenizer,
        googleClaudeTokenizing: tokenizer.googleClaudeTokenizing,
        useTokenizerCaching: tokenizer.useTokenizerCaching,
        googleAccessToken,
    };
}

/**
 * Tiktoken refuses special tokens in ordinary text; loader and service failures are not refusals. `cl100k_base` and
 * `o200k_base` refuse a text containing one of their special tokens (`<|endoftext|>`, `<|endofprompt|>`, and for
 * `cl100k_base` the `<|fim_...|>` ones). The count route (`server/src/routes/tokens.ts`) answers such a text `null`
 * and fails the whole batch on any other throw; the encode route answers 400.
 */
export function isTokenizerTextRefusal(error: unknown): error is Error {
    return (
        error instanceof Error && error.message.startsWith("The text contains a special token that is not allowed: ")
    );
}

type Encoded = ArrayLike<number>;
type GoogleCount = { count: number; fallback?: true };

type PendingGoogleCount = {
    controller: AbortController;
    promise: Promise<GoogleCount>;
    callers: number;
};

/** Scope-aware asynchronous encoding and counting, with optional caller cancellation. */
export type TokenCounter = ReturnType<typeof createTokenCounter>;

/**
 * The local count caches key text by the family's count version and, for tiktoken, Node's Unicode version.
 * Two models of one family share their counts.
 */
export function tokenCountKey(family: TokenizerFamily, text: string): string {
    return JSON.stringify([tokenizerCountIdentity(family), text]);
}

/** Server scopes never invoke a legacy plugin's tokenizer function. */
function tokenizerForScope(scope: TokenCountScope) {
    const choice = selectTokenizer({
        aiModel: scope.aiModel,
        customTokenizer: scope.customTokenizer,
        pluginTokenizer: scope.pluginTokenizer,
        modelTokenizer: scope.model.tokenizer,
        googleClaudeTokenizing: scope.googleClaudeTokenizing,
    });
    return choice.kind === "pluginFunction" ? { kind: "family" as const, family: "cl100k_base" as const } : choice;
}

/**
 * A history scan that just overflows an LRU otherwise evicts every next text before it can hit.
 * Reserve one slot for the latest miss. On its way out, skip a recently evicted text at most once
 * per pass over the LRU. A faster repeat admits it again, so a smaller working set can take over.
 * Eight 16-bit hints per count cost 24 KB for Google and 160 KB for local counts. The low two bits
 * hold the pass that skipped the text (0 for a fresh eviction). Collisions only affect admission.
 * Counts always use the full digest.
 */
function countCacheForScans(capacity: number) {
    type Entry = { key: string; count: number; pass: number };
    const counts = new LRUMap<string, Entry>(capacity - 1);
    let latest: Entry | undefined;
    let evicted: Uint16Array | undefined;
    const passMask = 0b11;
    // Start at the first hit or matching hint after an eviction. Counting the initial fill as visits
    // would delay readmission by a scan when history shrinks to exactly the cache capacity.
    let pass = 0;
    let remaining = counts.capacity;

    // Each visit moves an entry to the front. Until a pass ends, the next eviction is always unvisited.
    function visit(entry: Entry) {
        if (entry.pass === pass) return;
        entry.pass = pass;
        if (--remaining === 0) {
            remaining = counts.capacity;
            pass = pass === 1 ? 2 : 1;
        }
    }

    return {
        get(key: string) {
            if (latest?.key === key) return latest.count;
            const entry = counts.get(key);
            if (entry && evicted) {
                pass ||= 1;
                visit(entry);
            }
            return entry?.count;
        },
        set(key: string, count: number) {
            if (counts.size < counts.capacity || counts.has(key)) {
                const entry = { key, count, pass: counts.peek(key)?.pass ?? 0 };
                counts.set(key, entry);
                visit(entry);
                return;
            }
            const previous = latest;
            latest = { key, count, pass: 0 };
            if (!previous || previous.key === key) return;
            evicted ??= new Uint16Array(capacity * 8);
            const hash = Number.parseInt(previous.key.slice(0, 8), 16);
            const slot = hash % evicted.length;
            const hint = (hash >>> 16) & ~passMask;
            const last = evicted[slot];
            if (hint !== 0 && (last & ~passMask) === hint) {
                pass ||= 1;
                if ((last & passMask) !== pass) {
                    evicted[slot] = hint | pass;
                    return;
                }
            }
            const removed = counts.setpop(previous.key, previous);
            visit(previous);
            if (removed?.evicted) {
                const oldHash = Number.parseInt(removed.key.slice(0, 8), 16);
                evicted[oldHash % evicted.length] = (oldHash >>> 16) & ~passMask;
            }
        },
    };
}

/**
 * Local counts share a fixed-size, family-keyed LRU of `TOKEN_COUNT_LRU_SIZE` entries regardless of the setting.
 * With `useTokenizerCaching`, local ids have their own scope-keyed LRU bounded by `TOKEN_ID_CACHE_MAX_ENTRY_BYTES`
 * per entry and `TOKEN_ID_CACHE_MAX_BYTES` total.
 * Concurrent Google counts of the same text and model share one call:
 * a caller's abort cancels it only after its last waiter leaves, while its own 30 s timeout, which starts when the
 * call is sent (not while it waits in the queue), fails every waiter. At most `GOOGLE_COUNT_MAX_CONCURRENT` calls are
 * outstanding. Google bypasses the local caches and caches only validated HTTP-200 counts in its own LRU.
 * A missing Google key or non-200 answer counts with `gemmaSentencePiece` without caching, so the next call can retry.
 */
export function createTokenCounter(options: {
    tokenizers: Tokenizers;
    fetchImpl?: typeof fetch;
    /** The persistent count cache; without one, counts use the in-memory cache only. */
    countCache?: TokenCountCache;
}) {
    const { tokenizers, countCache } = options;
    const fetchImpl = options.fetchImpl ?? fetch;
    const localCountCache = countCacheForScans(TOKEN_COUNT_LRU_SIZE);
    const encodeCache = new Map<string, { ids: Encoded; bytes: number }>();
    let encodeCacheBytes = 0;
    const googleCache = countCacheForScans(TOKEN_CACHE_SIZE);
    const googleInFlight = new Map<string, PendingGoogleCount>();
    const googleQueue = new Set<() => void>();
    let googleActive = 0;

    async function requestGoogleCount(
        text: string,
        scope: TokenCountScope,
        cacheKey: string,
        controller: AbortController,
    ): Promise<GoogleCount> {
        const timer = setTimeout(
            () => controller.abort(new Error("The Google token count timed out after 30 seconds")),
            GOOGLE_COUNT_TIMEOUT_MS,
        );
        try {
            const res = await fetchImpl(
                `https://generativelanguage.googleapis.com/v1beta/models/${scope.model.internalID}:countTokens?key=${scope.googleAccessToken}`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ contents: [{ parts: [{ text }] }] }),
                    signal: controller.signal,
                },
            );
            if (res.status === 200) {
                const json = (await res.json()) as { totalTokens?: unknown } | null;
                controller.signal.throwIfAborted();
                const count = json?.totalTokens;
                if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
                    throw new Error("Invalid Google token count");
                }
                googleCache.set(cacheKey, count);
                return { count };
            }
        } finally {
            clearTimeout(timer);
        }
        controller.signal.throwIfAborted();
        const ids = await tokenizers.encode("gemmaSentencePiece", text, controller.signal);
        return { count: ids.length, fallback: true };
    }

    function pumpGoogleQueue(): void {
        for (const start of googleQueue) {
            if (googleActive >= GOOGLE_COUNT_MAX_CONCURRENT) {
                break;
            }
            googleQueue.delete(start);
            start();
        }
    }

    function scheduleGoogleCount(
        text: string,
        scope: TokenCountScope,
        cacheKey: string,
        controller: AbortController,
    ): Promise<GoogleCount> {
        return new Promise((resolve, reject) => {
            const onAbort = () => {
                if (googleQueue.delete(start)) {
                    reject(controller.signal.reason);
                }
            };
            const start = () => {
                controller.signal.removeEventListener("abort", onAbort);
                googleActive++;
                void requestGoogleCount(text, scope, cacheKey, controller)
                    .then(resolve, reject)
                    .finally(() => {
                        googleActive--;
                        pumpGoogleQueue();
                    });
            };
            controller.signal.addEventListener("abort", onAbort, { once: true });
            googleQueue.add(start);
            pumpGoogleQueue();
        });
    }

    async function countWithGoogle(text: string, scope: TokenCountScope, signal?: AbortSignal): Promise<GoogleCount> {
        signal?.throwIfAborted();
        const cacheKey = tokenCountCacheKey(JSON.stringify([text, scope.model.internalID ?? null])).toString("hex");
        const cached = googleCache.get(cacheKey);
        if (cached !== undefined) {
            return { count: cached };
        }
        let pending = googleInFlight.get(cacheKey);
        if (!pending) {
            const controller = new AbortController();
            const request: PendingGoogleCount = {
                controller,
                callers: 0,
                promise: scheduleGoogleCount(text, scope, cacheKey, controller).finally(() => {
                    if (googleInFlight.get(cacheKey) === request) {
                        googleInFlight.delete(cacheKey);
                    }
                }),
            };
            googleInFlight.set(cacheKey, request);
            pending = request;
        }
        const request = pending;
        request.callers++;
        let attached = true;
        const detach = () => {
            if (attached) {
                attached = false;
                request.callers--;
            }
        };
        let onAbort: (() => void) | undefined;
        try {
            if (!signal) {
                return await request.promise;
            }
            return await new Promise<GoogleCount>((resolve, reject) => {
                onAbort = () => {
                    detach();
                    // The shared request lives until its last caller leaves.
                    if (request.callers === 0) {
                        if (googleInFlight.get(cacheKey) === request) {
                            googleInFlight.delete(cacheKey);
                        }
                        request.controller.abort(signal.reason);
                    }
                    reject(signal.reason);
                };
                signal.addEventListener("abort", onAbort, { once: true });
                if (signal.aborted) {
                    onAbort();
                }
                void request.promise.then(resolve, reject);
            });
        } finally {
            if (onAbort) {
                signal!.removeEventListener("abort", onAbort);
            }
            detach();
        }
    }

    function encodeCacheKey(text: string, scope: TokenCountScope): string | undefined {
        // The shared identity includes the model's `internalID`, which can vary for the same `aiModel`.
        return scope.useTokenizerCaching ? JSON.stringify([text, tokenizerIdentityKey(scope)]) : undefined;
    }

    function getCachedIds(key: string | undefined): Encoded | undefined {
        if (key === undefined) {
            return undefined;
        }
        const entry = encodeCache.get(key);
        if (entry !== undefined) {
            encodeCache.delete(key);
            encodeCache.set(key, entry);
        }
        return entry?.ids;
    }

    function cacheIds(key: string, ids: Encoded): void {
        const previous = encodeCache.get(key);
        if (previous !== undefined) {
            encodeCache.delete(key);
            encodeCacheBytes -= previous.bytes;
        }
        const bytes = key.length * 2 + (ArrayBuffer.isView(ids) ? ids.byteLength : ids.length * 8);
        if (bytes > TOKEN_ID_CACHE_MAX_ENTRY_BYTES) {
            return;
        }
        for (const [oldest, entry] of encodeCache) {
            if (encodeCacheBytes + bytes <= TOKEN_ID_CACHE_MAX_BYTES && encodeCache.size < TOKEN_ID_CACHE_MAX_ENTRIES) {
                break;
            }
            encodeCache.delete(oldest);
            encodeCacheBytes -= entry.bytes;
        }
        encodeCache.set(key, { ids, bytes });
        encodeCacheBytes += bytes;
    }

    function encodeFamily(family: TokenizerFamily, text: string, signal?: AbortSignal): Promise<Encoded> {
        return signal ? tokenizers.encode(family, text, signal) : tokenizers.encode(family, text);
    }

    async function encode(text: string, scope: TokenCountScope, signal?: AbortSignal): Promise<Encoded> {
        signal?.throwIfAborted();
        const choice = tokenizerForScope(scope);
        // Google's countTokens has no token ids. Biases and bans need the local fallback's actual ids.
        const family = choice.kind === "googleCloud" ? "gemmaSentencePiece" : choice.family;
        const idKey = encodeCacheKey(text, scope);
        const cached = getCachedIds(idKey);
        const ids = cached ?? (await encodeFamily(family, text, signal));
        signal?.throwIfAborted();
        if (idKey !== undefined && cached === undefined) {
            cacheIds(idKey, ids);
        }
        return ids;
    }

    /**
     * A local count checks the scalar LRU, the persistent cache when present, then the tokenizer.
     * A worker sends back only the count. Standalone counters without a persistent cache count the
     * encoded ids in process. Both keep the id cache exclusive to explicit encodes.
     * `onFallback` reports an uncached Google fallback to this caller (the count route marks its batch).
     */
    async function count(
        text: string,
        scope: TokenCountScope,
        signal?: AbortSignal,
        onFallback?: () => void,
    ): Promise<number> {
        signal?.throwIfAborted();
        const choice = tokenizerForScope(scope);
        if (choice.kind !== "family") {
            if (!scope.googleAccessToken?.trim()) {
                const count = await tokenizers.count("gemmaSentencePiece", text, signal);
                signal?.throwIfAborted();
                onFallback?.();
                return count;
            }
            const result = await countWithGoogle(text, scope, signal);
            signal?.throwIfAborted();
            if (result.fallback) onFallback?.();
            return result.count;
        }
        const key = tokenCountCacheKey(tokenCountKey(choice.family, text));
        const digest = key.toString("hex");
        const cached = localCountCache.get(digest);
        if (cached !== undefined) {
            return cached;
        }
        const stored = countCache?.get(key);
        if (stored !== undefined && stored !== null) {
            signal?.throwIfAborted();
            localCountCache.set(digest, stored);
            return stored;
        }

        const result = countCache
            ? await (signal ? tokenizers.count(choice.family, text, signal) : tokenizers.count(choice.family, text))
            : (await encodeFamily(choice.family, text, signal)).length;
        signal?.throwIfAborted();
        localCountCache.set(digest, result);
        countCache?.set(key, result);
        return result;
    }

    return {
        encode,
        count,
        /** Counts with the local tokenizer without using caches or Google's endpoint. */
        countLocal: async (text: string, scope: TokenCountScope): Promise<number> => {
            const choice = tokenizerForScope(scope);
            return (await tokenizers.encode(choice.kind === "googleCloud" ? "gemmaSentencePiece" : choice.family, text))
                .length;
        },
    };
}
