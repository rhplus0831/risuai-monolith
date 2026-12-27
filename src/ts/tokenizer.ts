import { Sha256 } from "@aws-crypto/sha256-js";
import { type AnyClientCharacter, selectedCharacter } from "./storage/characterStore.svelte";
import {
    activeMainProfile,
    readSettingsRoot,
    scopedPresetRoot,
    settings,
    type PresetScope,
} from "./storage/settingsViews.svelte";
import type { Chat, DeepReadonly } from "./storage/database.svelte";
import type { OpenAIChat } from "./process/index.svelte";
import { supportsInlayImage } from "./process/files/inlays";
import { risuChatParser } from "./parser/parser.svelte";
import { getModelInfoForMode, type LLMModel } from "./model/modellist";
import { pluginHooks } from "./plugins/pluginHooks";
import { authFetch } from "./storage/serverAuth";
import { LRUMap } from "mnemonist";
import { tokenizerIdentityKey, type TabTokenScope } from "../../shared/tokenizerChoice.ts";
import { ChatTokenCounter } from "../../shared/prompt/chatTokens.ts";
import { imageTokenModel } from "../../shared/prompt/imageTokens.ts";

/**
 * The tab's token counts. On-screen counts go through the authenticated `/api/tokens/count` route and playground ids
 * through `/api/tokens/encode`; no tokenizer loads in the tab. `tabTokenScope` is also what
 * `src/ts/process/request/transport.ts` sends with a request, so a request and the counts on screen use one scope.
 */

const MAX_CACHE_SIZE = 1500;
const MAX_INLINE_KEY_UNITS = 512;
const MAX_BATCH_TEXTS = 256;
const MAX_BATCH_TEXT_BYTES = 1024 * 1024;
// Leave room for cancellable counts and playground encodes under the server's shared limit of eight.
const MAX_BATCH_REQUESTS = 4;
const countCache = new LRUMap<string, number>(MAX_CACHE_SIZE);
const voyageCountCache = new LRUMap<string, number>(MAX_CACHE_SIZE);
const textEncoder = new TextEncoder();

type PendingCount = {
    text: string;
    cacheKey: string;
    waiters: Array<{ resolve: (count: number) => void; reject: (error: unknown) => void }>;
};

type PendingBatch = { scope: TabTokenScope; entries: Map<string, PendingCount> };
const pendingBatches = new Map<string, PendingBatch>();
const queuedChunks: { scope: TabTokenScope; entries: PendingCount[] }[] = [];
let activeChunks = 0;

/** The main model's tokenizer scope, captured before any request or queued count yields. */
export function tabTokenScope(presetScope?: PresetScope, mainModel?: LLMModel): TabTokenScope {
    const model = mainModel ?? getModelInfoForMode("model", presetScope);
    const aiModel =
        ((presetScope ? scopedPresetRoot(presetScope, "aiModel") : readSettingsRoot("aiModel")) as
            string | undefined) ?? "";
    const currentPluginProvider =
        ((presetScope
            ? scopedPresetRoot(presetScope, "currentPluginProvider")
            : activeMainProfile.currentPluginProvider) as string | undefined) ?? "";
    const customTokenizer =
        ((presetScope ? scopedPresetRoot(presetScope, "customTokenizer") : activeMainProfile.customTokenizer) as
            string | undefined) ?? "";
    return {
        aiModel,
        currentPluginProvider,
        modelTokenizer: model.tokenizer,
        ...(model.internalID !== undefined ? { modelInternalID: model.internalID } : {}),
        pluginTokenizer: pluginHooks.providerOptions.get(currentPluginProvider)?.tokenizer ?? "none",
        customTokenizer,
        googleClaudeTokenizing: !!settings.providers.googleClaudeTokenizing,
        useTokenizerCaching: !!settings.providers.useTokenizerCaching,
    };
}

/**
 * The scope a server job counts with (`tokenScopeFor` in `server/src/llm/settings.ts`): the tab's, with
 * `pluginTokenizer` forced to `"none"`, as jobs count. That `"none"` is what the context meter compares with a
 * context report's `tokenScope`.
 */
export function jobTokenScope(presetScope?: PresetScope): TabTokenScope {
    return { ...tabTokenScope(presetScope), pluginTokenizer: "none" };
}

/** The captured scope's identity (`shared/tokenizerChoice.ts` `tokenizerIdentityKey`), the count cache's key part. */
export function tokenScopeKey(captured: TabTokenScope = tabTokenScope()): string {
    return tokenizerIdentityKey({
        ...captured,
        model: { tokenizer: captured.modelTokenizer, internalID: captured.modelInternalID },
    });
}

function tokenCountCacheKey(text: string, scopeKey: string): string {
    // JSON escapes lone surrogates before UTF-8 hashing. Inline keys start with "[" and cannot
    // equal a hex digest. Keep short counts cheap without retaining whole editor revisions.
    const key = JSON.stringify([text, scopeKey]);
    if (key.length <= MAX_INLINE_KEY_UNITS) return key;
    const hash = new Sha256();
    hash.update(key);
    return Buffer.from(hash.digestSync()).toString("hex");
}

async function requestTokenJson(path: string, payload: unknown, signal?: AbortSignal) {
    let response: Response;
    try {
        response = await authFetch(path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal,
        });
    } catch (error) {
        if (signal?.aborted) {
            throw signal.reason;
        }
        throw new Error(`Token request failed (status unavailable): ${path}`, { cause: error });
    }
    if (!response.ok) {
        throw new Error(`Token request failed (status ${response.status}): ${path}`);
    }
    try {
        return { body: (await response.json()) as unknown, status: response.status };
    } catch (error) {
        if (signal?.aborted) {
            throw signal.reason;
        }
        throw new Error(`Malformed token response (status ${response.status}): ${path}`, { cause: error });
    }
}

function isTokenNumber(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

async function requestTokenCounts(scope: TabTokenScope, texts: string[], signal?: AbortSignal) {
    const { body, status } = await requestTokenJson("/api/tokens/count", { scope, texts }, signal);
    if (
        !body ||
        typeof body !== "object" ||
        !("counts" in body) ||
        !Array.isArray(body.counts) ||
        body.counts.length !== texts.length ||
        !body.counts.every((count) => count === null || isTokenNumber(count))
    ) {
        throw new Error(`Malformed token counts (status ${status})`);
    }
    return { counts: body.counts as (number | null)[], fallback: "fallback" in body && body.fallback === true };
}

/** Each request settles its own entries, including when another chunk fails. */
async function dispatchCounts(scope: TabTokenScope, entries: PendingCount[], signal?: AbortSignal) {
    if (!entries.length) return;
    try {
        signal?.throwIfAborted();
        const { counts, fallback } = await requestTokenCounts(
            scope,
            entries.map((entry) => entry.text),
            signal,
        );
        signal?.throwIfAborted();
        entries.forEach((entry, index) => {
            const count = counts[index];
            if (count === null) {
                const error = new Error("The server tokenizer refused the text");
                entry.waiters.forEach((waiter) => waiter.reject(error));
                return;
            }
            if (scope.useTokenizerCaching && !fallback) {
                countCache.set(entry.cacheKey, count);
            }
            entry.waiters.forEach((waiter) => waiter.resolve(count));
        });
    } catch (error) {
        const reason = signal?.aborted ? signal.reason : error;
        entries.forEach((entry) => entry.waiters.forEach((waiter) => waiter.reject(reason)));
    }
}

function* tokenCountChunks<T extends { text: string }>(counts: Iterable<T>): Generator<T[]> {
    let entries: T[] = [];
    let bytes = 0;
    for (const entry of counts) {
        // JSON escaping and UTF-8 both affect the wire size. The scope and envelope have
        // the remaining headroom below the server's 2 MiB body limit.
        const textBytes = textEncoder.encode(JSON.stringify(entry.text)).byteLength;
        if (entries.length && (entries.length >= MAX_BATCH_TEXTS || bytes + textBytes > MAX_BATCH_TEXT_BYTES)) {
            yield entries;
            entries = [];
            bytes = 0;
        }
        entries.push(entry);
        bytes += textBytes;
    }
    if (entries.length) yield entries;
}

function drainCounts() {
    while (activeChunks < MAX_BATCH_REQUESTS && queuedChunks.length) {
        const { scope, entries } = queuedChunks.shift()!;
        activeChunks++;
        void dispatchCounts(scope, entries).finally(() => {
            activeChunks--;
            drainCounts();
        });
    }
}

function flushCounts(key: string, batch: PendingBatch) {
    pendingBatches.delete(key);
    for (const entries of tokenCountChunks(batch.entries.values())) queuedChunks.push({ scope: batch.scope, entries });
    drainCounts();
}

/**
 * Counts with the captured main model's scope. Signal-less calls in one macrotask share batches and
 * deduplicate identical texts before dispatch; a signal owns its request. Only the captured caching
 * flag controls cache reads and writes; batches marked `fallback: true` never fill the cache.
 *
 * A batch splits at 256 unique texts or 1 MiB of JSON-escaped UTF-8; an oversized text is sent alone.
 * The 1500-entry LRU is keyed by the text and the tokenizer identity (`tokenScopeKey`). A `null` count
 * rejects that text only; a failed or malformed batch rejects every text in it. An abort ends the
 * request, so the server stops its remaining work (a shared count is cancelled only after its last
 * waiter leaves).
 */
export async function countTokens(text: string, scope?: PresetScope, signal?: AbortSignal): Promise<number> {
    if (signal?.aborted) {
        throw signal.reason;
    }
    return countTokensInScope(text, tabTokenScope(scope), signal);
}

/** `countTokens` with an already captured scope (for example `jobTokenScope()`). */
export async function countTokensInScope(text: string, captured: TabTokenScope, signal?: AbortSignal): Promise<number> {
    if (signal?.aborted) {
        throw signal.reason;
    }
    const cacheKey = captured.useTokenizerCaching ? tokenCountCacheKey(text, tokenScopeKey(captured)) : "";
    if (captured.useTokenizerCaching) {
        const cached = countCache.get(cacheKey);
        if (cached !== undefined) {
            return cached;
        }
    }
    return new Promise<number>((resolve, reject) => {
        if (signal) {
            void dispatchCounts(captured, [{ text, cacheKey, waiters: [{ resolve, reject }] }], signal);
            return;
        }
        const key = JSON.stringify(captured);
        let batch = pendingBatches.get(key);
        if (!batch) {
            batch = { scope: captured, entries: new Map() };
            pendingBatches.set(key, batch);
            const pending = batch;
            setTimeout(() => flushCounts(key, pending), 0);
        }
        let entry = batch.entries.get(text);
        if (!entry) {
            entry = { text, cacheKey, waiters: [] };
            batch.entries.set(text, entry);
        }
        entry.waiters.push({ resolve, reject });
    });
}

/** Counts unique cache misses in order, with one request at a time owned by the caller's signal. */
export async function countTokensBatchInScope(
    texts: readonly string[],
    captured: TabTokenScope,
    signal: AbortSignal,
): Promise<number[]> {
    signal.throwIfAborted();
    const counts = new Map<string, number>();
    const scopeKey = captured.useTokenizerCaching ? tokenScopeKey(captured) : undefined;
    const missing: { text: string; cacheKey: string }[] = [];
    for (const text of new Set(texts)) {
        const cacheKey = scopeKey !== undefined ? tokenCountCacheKey(text, scopeKey) : "";
        const cached = scopeKey !== undefined ? countCache.get(cacheKey) : undefined;
        if (cached === undefined) missing.push({ text, cacheKey });
        else counts.set(text, cached);
    }
    for (const chunk of tokenCountChunks(missing)) {
        signal.throwIfAborted();
        const entries: PendingCount[] = [];
        const results = chunk.map(
            ({ text, cacheKey }) =>
                new Promise<number>((resolve, reject) =>
                    entries.push({ text, cacheKey, waiters: [{ resolve, reject }] }),
                ),
        );
        void dispatchCounts(captured, entries, signal);
        const values = await Promise.all(results);
        chunk.forEach(({ text }, index) => counts.set(text, values[index]));
    }
    signal.throwIfAborted();
    return texts.map((text) => counts.get(text)!);
}

/**
 * The playground's tokenizer names. A new name also gets its `shared/tokenizerChoice.ts` `byName` and
 * `playgroundFamily` cases unless their fallbacks are intended (`tik` relies on them).
 */
export const tokenizerList = [
    ["tik", "Tiktoken (OpenAI)"],
    ["mistral", "Mistral"],
    ["novelai", "NovelAI"],
    ["claude", "Claude"],
    ["llama", "Llama"],
    ["llama3", "Llama3"],
    ["novellist", "Novellist"],
    ["gemma", "Gemma"],
    ["cohere", "Cohere"],
    ["deepseek", "DeepSeek"],
    ["deepseek-v4", "DeepSeek V4"],
    ["glm4", "GLM4"],
    ["glm5", "GLM5"],
] as const;

function voyageCountCacheKey(text: string): string {
    // Disjoint prefixes prevent a short literal text from colliding with a SHA-256 digest.
    if (text.length <= MAX_INLINE_KEY_UNITS) return `t:${text}`;
    const hash = new Sha256();
    hash.update(text);
    return `h:${Buffer.from(hash.digestSync()).toString("hex")}`;
}

/** Counts unique Voyage embedding tokenizer misses sequentially in bounded chunks with an LRU cache. */
export async function countVoyageTokensBatch(texts: readonly string[], signal?: AbortSignal): Promise<number[]> {
    signal?.throwIfAborted();
    if (texts.length === 0) return [];
    const counts = new Map<string, number>();
    const missing: { text: string; cacheKey: string }[] = [];
    for (const text of new Set(texts)) {
        const cacheKey = voyageCountCacheKey(text);
        const cached = voyageCountCache.get(cacheKey);
        if (cached === undefined) missing.push({ text, cacheKey });
        else counts.set(text, cached);
    }
    for (const chunk of tokenCountChunks(missing)) {
        signal?.throwIfAborted();
        const { body, status } = await requestTokenJson(
            "/api/tokens/voyage-count",
            { texts: chunk.map((entry) => entry.text) },
            signal,
        );
        signal?.throwIfAborted();
        if (
            !body ||
            typeof body !== "object" ||
            !("counts" in body) ||
            !Array.isArray(body.counts) ||
            body.counts.length !== chunk.length ||
            !body.counts.every(isTokenNumber)
        ) {
            throw new Error(`Malformed Voyage token counts (status ${status})`);
        }
        chunk.forEach(({ text, cacheKey }, index) => {
            const count = (body.counts as number[])[index];
            voyageCountCache.set(cacheKey, count);
            counts.set(text, count);
        });
    }
    signal?.throwIfAborted();
    return texts.map((text) => counts.get(text)!);
}

/** Counts one text with the server's vendored Voyage embedding tokenizer. */
export async function countVoyageTokens(text: string, signal?: AbortSignal): Promise<number> {
    return (await countVoyageTokensBatch([text], signal))[0];
}

/** Requests playground token ids from `/api/tokens/encode`; failed requests or malformed id arrays reject. */
export async function encodeWithTokenizer(
    data: string,
    tokenizerType: string,
    signal?: AbortSignal,
): Promise<number[]> {
    signal?.throwIfAborted();
    const { body, status } = await requestTokenJson(
        "/api/tokens/encode",
        { tokenizer: tokenizerType, text: data },
        signal,
    );
    if (
        !body ||
        typeof body !== "object" ||
        !("ids" in body) ||
        !Array.isArray(body.ids) ||
        !body.ids.every(isTokenNumber)
    ) {
        throw new Error(`Malformed token ids (status ${status})`);
    }
    return body.ids;
}

/** The token count of `data` with the main model of the captured preset scope, or the tab's. */
export async function tokenize(data: string, scope?: PresetScope) {
    return countTokens(data, scope);
}

function expandTokenCountText(text: string, consistantChar?: boolean): string {
    return risuChatParser(text.replace("{{slot}}", ""), {
        tokenizeAccurate: true,
        consistantChar,
    });
}

/** Synchronously captured expanded text and tokenizer identity, or the failure encountered while preparing them. */
export type TokenCountInput = { text: string; expanded: string; scope: string } | { text: string; error: unknown };

/**
 * Reads count dependencies synchronously, carrying preparation failures to the delayed count. It captures the
 * CBS-expanded text and the tokenizer identity, so a delayed UI count is invalidated by a relevant model or CBS change.
 */
export function tokenCountInput(text: string): TokenCountInput {
    try {
        return { text, expanded: expandTokenCountText(text), scope: tokenScopeKey() };
    } catch (error) {
        return { text, error };
    }
}

/** Counts the text after CBS expansion. */
export async function tokenizeAccurate(data: string, consistantChar?: boolean, signal?: AbortSignal) {
    return countTokens(expandTokenCountText(data, consistantChar), undefined, signal);
}

/** The shared token arithmetic (`shared/prompt/chatTokens.ts`) with the client's server-backed counts. */
export class ChatTokenizer extends ChatTokenCounter {
    constructor(chatAdditionalTokens: number, useName: "name" | "noName") {
        super(chatAdditionalTokens, useName, {
            count: (text) => countTokens(text),
            supportsInlayImage,
            mainModel: () => imageTokenModel(getModelInfoForMode("model"), activeMainProfile),
            requestModel: () => {
                const model = getModelInfoForMode("model");
                if (model.id === "openrouter") return activeMainProfile.openrouterRequestModel;
                if (model.id === "nanogpt") return activeMainProfile.nanogptRequestModel;
                return undefined;
            },
            gptVisionQuality: () => settings.providers.gptVisionQuality,
        });
    }
}

/**
 * Counts description/personality/scenario as `persistant` and lore without empty or `@@` lines as `dynamic`,
 * replacing character-name markers. A missing argument uses the selected character; groups and no selection
 * return zeroes.
 */
export async function getCharToken(char?: AnyClientCharacter | null) {
    char ??= selectedCharacter();
    if (!char || char.type === "group") {
        return { persistant: 0, dynamic: 0 };
    }

    const basicTokenize = async (data: string) => {
        data = data.replace(/{{char}}/g, char.name).replace(/<char>/g, char.name);
        return await tokenize(data);
    };

    const texts = [char.desc, char.personality ?? "", char.scenario ?? ""];
    for (const lore of char.globalLore) {
        const cont = lore.content
            .split("\n")
            .filter((line) => {
                if (line.startsWith("@@")) {
                    return false;
                }
                if (line === "") {
                    return false;
                }
                return true;
            })
            .join("\n");
        texts.push(cont);
    }

    const counts = await Promise.all(texts.map(basicTokenize));
    const persistant = counts.slice(0, 3).reduce((sum, count) => sum + count, 0);
    const dynamic = counts.slice(3).reduce((sum, count) => sum + count, 0);
    return { persistant, dynamic };
}

/** The tokens of a chat's messages (0 for none: a selected chat that is still loading). */
export async function getChatToken(chat: DeepReadonly<Chat> | null) {
    if (!chat) {
        return 0;
    }

    const chatTokenizer = new ChatTokenizer(0, "name");
    const chatf = chat.message.map((d) => {
        return {
            role: d.role === "user" ? "user" : "assistant",
            content: d.data,
        } as OpenAIChat;
    });
    const counts = await Promise.all(chatf.map((message) => chatTokenizer.tokenizeChat(message)));
    return counts.reduce((sum, count) => sum + count, 0);
}
