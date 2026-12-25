import { auxFetchJson } from "../network/auxFetch";
import { auxSecretSet } from "../storage/auxSecrets";
import { resolveDeepLXTarget } from "../../../shared/auxTargets.ts";
import { parseFlagActions } from "../../../shared/scripts/regex.ts";
import { hasRegexFields } from "../../../shared/scripts/regexRows.ts";
import { FORWARDED_PRESET_KEYS } from "../../../shared/sections.ts";
import { getModelInfoForMode } from "../model/modellist";
import { type AnyClientCharacter } from "../storage/characterStore.svelte";
import {
    chatVersionPin,
    resolvedEffectiveCharacterNow,
    resolveEffectiveCharacter,
    settledEffectiveCharacter,
} from "../storage/characterVersions.svelte";
import {
    settings,
    activePersona,
    activePreset,
    activeModelPreset,
    readPresetFieldOf,
    resolveModelSlot,
} from "../storage/settingsViews.svelte";
import { chatDisplayIds, type ChatContextIds } from "../storage/chatBinding.svelte";
import { currentChatRef, type ChatRef } from "../storage/chatStore.svelte";
import { get } from "svelte/store";
import { language } from "src/lang";
import { type customscript } from "../storage/database.svelte";
import type { TranslatorPreset } from "./presets";
import { createTranslationSlots } from "./translationSlots";
import { chatTranslatorPreset, currentTranslatorPreset, globalTranslatorPreset } from "./chatTranslation.svelte";
import type { TranslatorStep } from "../../../shared/settings.ts";
import {
    EmptyTranslationError,
    isProtectedTranslationLine,
    runTranslatorPipeline,
    stripTranslatorReasoning,
    translateProtectingLines,
    translatorPipelineSignature,
    translatorStepsToRun,
} from "../../../shared/translation/pipeline.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { globalFetch, type GlobalFetchArgs } from "../globalApi.svelte";
import { alertError } from "../alert";
import { requestChatData, type ChatlessRequestIds } from "../process/request/request";
import type { FixedPluginTarget } from "../plugins/apiV3/pluginContext";
import { anyLocalSend } from "../process/localSends";
import {
    applyMarkdownToNode,
    risuChatParser,
    trimMarkdown,
    type simpleCharacterArgument,
} from "../parser/parser.svelte";
import { getModuleRegexScripts } from "../process/modules";
import { getNodetextToSentence, sleepAbortable } from "../util";
import { type CapturedTransform, captureTransform, serverProcessScript } from "../parser/transformClient";
import { markTransient } from "../parser/renderErrors";
import { replaceStyleBlocks } from "../parser/chatStyleSyntax";
import localforage from "localforage";
import sendSound from "../../etc/send.mp3";

/**
 * Tab translation adapters: composer input uses `translate`, which owns the non-LLM pair cache
 * (`src/lib/ChatScreens/DefaultChatScreen.svelte` wires it to input translation). TTS (`translateVox`)
 * and the playground call `runTranslator` directly, bypassing that pair cache and shared producers.
 * The LLM adapter owns a separate context-keyed browser cache; stored message translations belong to
 * `src/ts/translator/storedTranslation.svelte.ts` and `server/src/translation/runner.ts`.
 * Rendered translation keeps its captured request/transform context across awaits; request
 * adaptation lives in `src/ts/process/request/request.ts`, prompt execution in
 * `shared/translation/pipeline.ts`.
 */

/**
 * The non-LLM translators' in-memory translations: a source and its translation, found from either side
 * (`translate`'s `reverse`). Composer drafts and rendered text share the bound across contexts. Evict
 * the least recently used pairs once the strings plus a fixed overhead for each pair's Set and two
 * Map entries pass `MEMORY_CACHE_CHARS` (UTF-16 code units).
 */
type MemoryCacheEntry = { context: string; origin: string; trans: string };
const MEMORY_CACHE_CHARS = 4_000_000;
const MEMORY_CACHE_ENTRY_OVERHEAD = 64;
/** Every pair, least recently used first. */
const memoryCacheEntries = new Set<MemoryCacheEntry>();
const memoryCacheByOrigin = new Map<string, MemoryCacheEntry>();
const memoryCacheByTrans = new Map<string, MemoryCacheEntry>();
let memoryCacheChars = 0;

function readMemoryCache(context: string, text: string, reverse: boolean): string | undefined {
    const entry = (reverse ? memoryCacheByTrans : memoryCacheByOrigin).get(context + text);
    if (!entry) {
        return undefined;
    }
    memoryCacheEntries.delete(entry);
    memoryCacheEntries.add(entry);
    return reverse ? entry.origin : entry.trans;
}

function dropMemoryCacheEntry(entry: MemoryCacheEntry): void {
    memoryCacheEntries.delete(entry);
    if (memoryCacheByOrigin.get(entry.context + entry.origin) === entry) {
        memoryCacheByOrigin.delete(entry.context + entry.origin);
    }
    if (memoryCacheByTrans.get(entry.context + entry.trans) === entry) {
        memoryCacheByTrans.delete(entry.context + entry.trans);
    }
    memoryCacheChars -= entry.origin.length + entry.trans.length + MEMORY_CACHE_ENTRY_OVERHEAD;
}

/** Adds a pair, replacing one with the same origin: each origin maps to one pair, each translation to its newest. */
function writeMemoryCache(context: string, origin: string, trans: string): void {
    const byOrigin = memoryCacheByOrigin.get(context + origin);
    if (byOrigin) {
        dropMemoryCacheEntry(byOrigin);
    }
    const entry = { context, origin, trans };
    memoryCacheEntries.add(entry);
    memoryCacheByOrigin.set(context + origin, entry);
    memoryCacheByTrans.set(context + trans, entry);
    memoryCacheChars += origin.length + trans.length + MEMORY_CACHE_ENTRY_OVERHEAD;
    for (const oldest of memoryCacheEntries) {
        if (memoryCacheChars <= MEMORY_CACHE_CHARS) {
            break;
        }
        dropMemoryCacheEntry(oldest);
    }
}

/**
 * Browser-local LLM cache, independent of persisted `Message.translation`. Context lookups use
 * full `llm:<hash>:<source>` keys; use `llmTranslationCacheKey` rather than a bare source string.
 */
export const LLMCacheStorage = localforage.createInstance({
    name: "LLMTranslateCache",
});

/**
 * DeepLX requests are sent 3 s apart: the slot of the last request that went on to send, and the slots of the
 * requests waiting for theirs, in order. A request cancelled before it sends gives its slot back.
 */
const DEEPLX_SPACING_MS = 3000;
let deeplxLastSent = -Infinity;
const deeplxWaiting: number[] = [];

const MAX_TRANSLATION_WORKERS = 10;
const acquireTranslationSlot = createTranslationSlots(MAX_TRANSLATION_WORKERS);

/**
 * The tab's default translator preset: the selected chat's own, else the global selection
 * (`resolveTranslatorPreset`).
 */
export function getCurrentTranslatorPreset(): TranslatorPreset {
    return currentTranslatorPreset();
}

/** Both directions of the input box share one detached provider configuration and one pair cache. */
function memoryTranslationContext() {
    const from = settings.memoryTranslateMedia.translator;
    const target = getModelInfoForMode("model").id.startsWith("novellist") ? "ja" : "en";
    const provider = {
        translatorType: settings.memoryTranslateMedia.translatorType,
        translatorInputLanguage: settings.memoryTranslateMedia.translatorInputLanguage,
        useExperimentalGoogleTranslator: settings.memoryTranslateMedia.useExperimentalGoogleTranslator,
        noWaitForTranslate: settings.memoryTranslateMedia.noWaitForTranslate,
        deeplOptions: {
            freeApi: settings.secrets.deeplOptions?.freeApi,
        },
        deeplXOptions: {
            url: settings.secrets.deeplXOptions?.url,
        },
    };
    const key = JSON.stringify([
        from,
        target,
        provider.translatorType,
        provider.translatorInputLanguage,
        provider.useExperimentalGoogleTranslator,
        provider.deeplXOptions.url,
        provider.deeplOptions.freeApi,
    ]);
    return { from, target, key, provider };
}

type TranslationProviderConfig = ReturnType<typeof memoryTranslationContext>["provider"];

type MemoryTranslationFlight = {
    promise: Promise<string>;
    failure: { failed: boolean };
    controller: AbortController;
    subscribers: Set<{ onFailure?: (error: unknown) => void }>;
};
const memoryInFlight = new Map<string, MemoryTranslationFlight>();

/**
 * Composer and suggestion calls share the pair cache, non-LLM provider slots and producers with renders.
 * A caller about to send the result can distinguish an alerted source-text fallback via `failure`.
 * `automatic`: nobody asked for it now, so a text that was cut off keeps its source (`cutOffTranslations`).
 */
export async function translate(
    text: string,
    reverse: boolean,
    signal?: AbortSignal,
    failure?: { failed: boolean },
    automatic?: boolean,
) {
    return translateWithSlot(text, reverse, signal, undefined, failure, automatic);
}

/**
 * Owns the non-LLM pair cache and flights by configuration, direction and exact text. Each caller
 * can leave independently. The final departure aborts the producer and removes the joinable flight.
 * Producer failures notify subscribed callbacks synchronously before releasing the permit, so
 * failed render attempts can withdraw their queued flights before another producer is admitted.
 * Provider configuration is read once per producer; only successful results populate its cache. Direct
 * `runTranslator` calls bypass both maps; LLM calls retain their separate cache and flights.
 */
async function translateWithSlot(
    text: string,
    reverse: boolean,
    signal?: AbortSignal,
    onFailure?: (error: unknown) => void,
    failure?: { failed: boolean },
    automatic?: boolean,
): Promise<string> {
    signal?.throwIfAborted();
    const context = memoryTranslationContext();
    // LLM translations use their own pipeline-aware cache in `translateLLM`.
    const memoryCache = context.provider.translatorType !== "llm";
    if (memoryCache) {
        const cached = readMemoryCache(context.key, text, reverse);
        if (cached !== undefined) {
            return cached;
        }
    }

    const key = JSON.stringify([context.key, reverse, text]);
    let flight = memoryCache ? memoryInFlight.get(key) : undefined;
    if (!flight) {
        let resolve: (value: string) => void;
        let reject: (error: unknown) => void;
        const created: MemoryTranslationFlight = {
            failure: { failed: false },
            promise: new Promise<string>((res, rej) => {
                resolve = res;
                reject = rej;
            }),
            controller: new AbortController(),
            subscribers: new Set(),
        };
        // Register before admission so callers can also join while all permits are occupied.
        if (memoryCache) memoryInFlight.set(key, created);
        const produce = async () => {
            const producerSignal = created.controller.signal;
            let release: (() => void) | undefined;
            try {
                if (memoryCache) {
                    release = await acquireTranslationSlot(producerSignal);
                    producerSignal.throwIfAborted();
                    const cached = readMemoryCache(context.key, text, reverse);
                    if (cached !== undefined) return cached;
                }
                const result = await runTranslator(text, reverse, context.from, context.target, {
                    failure: created.failure,
                    provider: context.provider,
                    signal: producerSignal,
                    automatic,
                });
                producerSignal.throwIfAborted();
                // The cache key and every chunk's result come from the same provider snapshot.
                if (memoryCache && !created.failure.failed) {
                    writeMemoryCache(context.key, reverse ? result : text, reverse ? text : result);
                }
                return result;
            } catch (error) {
                for (const subscriber of created.subscribers) subscriber.onFailure?.(error);
                throw error;
            } finally {
                if (memoryInFlight.get(key) === created) memoryInFlight.delete(key);
                release?.();
            }
        };
        void produce().then(resolve, reject);
        flight = created;
    }
    const shared = flight;
    const subscriber = { onFailure };
    shared.subscribers.add(subscriber);
    return new Promise((resolve, reject) => {
        let subscribed = true;
        const leave = () => {
            if (!subscribed) return false;
            subscribed = false;
            signal?.removeEventListener("abort", onAbort);
            shared.subscribers.delete(subscriber);
            return true;
        };
        const onAbort = () => {
            if (!leave()) return;
            if (shared.subscribers.size === 0) {
                if (memoryInFlight.get(key) === shared) memoryInFlight.delete(key);
                shared.controller.abort();
            }
            reject(signal!.reason);
        };
        shared.promise.then(
            (value) => {
                if (!leave()) return;
                if (failure) failure.failed = shared.failure.failed;
                resolve(value);
            },
            (error) => {
                if (leave()) reject(error);
            },
        );
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
    });
}

/**
 * Provider configuration is read once per call, unless the caller supplies its producer's snapshot.
 * With `reverse`, `from` and `target` give the source and destination in that order. The forward
 * composer direction swaps them and the direct Google endpoint uses its configured source.
 * Captures one detached preset, translator note and prompt/model/persona request ids for all chunks,
 * so switching chats or deleting a preset cannot change their note, preset or request identity.
 * Send Text As-Is bypasses `shared/translation/pipeline.ts`'s line protection; its pipeline result
 * is returned without further processing (the pipeline still strips reasoning from step outputs).
 * Otherwise Exclude Chain-of-Thought strips the whole source once before cutting: prepared chunks
 * must not be stripped again (the strip is not idempotent), and use distinct cache keys. A reported
 * failure in those chunks restores the original whole input, including its reasoning blocks.
 * `exarg.signal` reaches provider requests and LLM steps; an observed abort rejects without a
 * translator alert. As-Is can still resolve if aborted during the final cache write. DeepLX's
 * reserved-slot wait checks the signal again before dispatch.
 */
export async function runTranslator(
    text: string,
    reverse: boolean,
    from: string,
    target: string,
    /** `globalPreset`: translate with the global translator preset, not the selected chat's (the playground). */
    exarg?: {
        translatorNote?: string;
        globalPreset?: boolean;
        failure?: { failed: boolean };
        signal?: AbortSignal;
        provider?: TranslationProviderConfig;
        automatic?: boolean;
    },
) {
    exarg?.signal?.throwIfAborted();
    const provider = exarg?.provider ?? memoryTranslationContext().provider;
    const arg = {
        from: reverse ? from : target,
        to: reverse ? target : from,
        // Only forward requests to the direct Google endpoint use the configured source or auto-detect.
        googleSource: reverse ? from : provider.translatorInputLanguage,
        host: "translate.googleapis.com",

        translatorNote: exarg?.translatorNote ?? translatorNote(),
        signal: exarg?.signal,
        automatic: exarg?.automatic,
        provider,

        // The LLM translator's preset, read once for every chunk of this call: a plain copy, since the
        // record view resolves by id on each read and throws once the preset is deleted meanwhile.
        preset: JSON.parse(
            JSON.stringify(exarg?.globalPreset ? globalTranslatorPreset() : getCurrentTranslatorPreset()),
        ) as TranslatorPreset,
        // The LLM requests' ids, read once too, so a chat switch between chunks moves none of them.
        requestIds: chatlessRequestIds(),
    };
    // Send Text As-Is: the LLM translator takes the whole text in one pipeline run and its reply is
    // returned as it is (a failure already alerted and returned the text).
    const llm = provider.translatorType === "llm";
    if (llm && arg.preset.sendTextAsIs === true) {
        return await translateMain(text, { ...arg, failure: exarg?.failure });
    }
    // Exclude Chain-of-Thought: the reasoning blocks leave the whole text before it is cut
    // into lines (a block may span several), and the chunks go out as prepared, not stripped again.
    // A failure with that option enabled returns the original, unstripped text.
    const excludeThoughts = llm && arg.preset.excludeThoughts === true;
    const source = excludeThoughts ? stripTranslatorReasoning(text) : text;
    const failure = exarg?.failure ?? { failed: false };
    const batchContext =
        llm && source.includes("\n") ? llmTranslationContext({ ...arg, to: arg.to || "en" }) : undefined;
    const batchKey = batchContext && llmCacheKeyPrefix(batchContext, true) + text;
    let batchCutOffKey: string | undefined;
    if (batchKey) {
        const cached = await readLLMCacheEntry(batchKey);
        arg.signal?.throwIfAborted();
        if (cached !== null) return cached;
        batchCutOffKey = cutOffTranslationKey(batchKey, batchContext);
        if (keepsCutOffSource(batchCutOffKey, arg.automatic)) {
            failure.failed = true;
            return text;
        }
    }

    const translateLines: typeof translateUnbatchedLines = llm
        ? (lines, translateChunk) => {
              const maxResponse = translatorStepsToRun(arg.preset.steps).at(-1)?.maxResponse;
              return translateProtectingLines(lines, translateChunk, undefined, excludeThoughts, maxResponse);
          }
        : translateUnbatchedLines;
    const stopped = Symbol("stopped");
    let batched = false;
    try {
        const translated = await translateLines(source, async (chunk, groupTag) => {
            batched ||= groupTag !== undefined;
            const chunkFailure: LLMTranslationFailure = { failed: false };
            const result = await translateMain(chunk, {
                ...arg,
                inputPrepared: excludeThoughts,
                failure: chunkFailure,
                groupTag,
            });
            arg.signal?.throwIfAborted();
            if (chunkFailure.failed) {
                failure.failed = true;
                // The chunk's own entry would let the batch itself be requested again.
                if (batched && chunkFailure.cutOff) rememberCutOffTranslation(batchCutOffKey);
                if (batched || excludeThoughts) throw stopped;
            }
            if (!groupTag && result.startsWith("ERR::")) {
                failure.failed = true;
                alertError(result);
                throw stopped;
            }
            return result;
        });
        arg.signal?.throwIfAborted();
        // Cache the reconstructed text after frame validation or successful individual fallback.
        if (batched && batchKey && !failure.failed) await writeLLMCacheEntry(batchKey, translated);
        return translated;
    } catch (error) {
        if (error === stopped) {
            return text;
        }
        throw error;
    }
}

/** Non-LLM providers use the same protected-line layout without the LLM framing protocol. */
async function translateUnbatchedLines(
    text: string,
    translateChunk: (chunk: string, groupTag?: string) => Promise<string>,
): Promise<string> {
    const parts: string[] = [];
    let chunk = "";
    const finishChunk = async () => {
        const trimmed = chunk.trim();
        parts.push(trimmed ? (await translateChunk(trimmed)).trim() : chunk);
        chunk = "";
    };
    for (const line of text.split("\n")) {
        if (isProtectedTranslationLine(line)) {
            await finishChunk();
            parts.push(line);
        } else {
            chunk += chunk.length === 0 ? line : `\n${line}`;
        }
    }
    await finishChunk();
    return parts.join("\n").trim();
}

const TRANSLATION_PROVIDER_DEADLINE_MS = 60_000;

/** A provider's error payload or unexpected answer as text: a string as it is, anything else as JSON. */
function providerPayloadText(data: unknown): string {
    if (typeof data === "string") return data;
    try {
        return JSON.stringify(data) ?? String(data);
    } catch {
        return "";
    }
}

/** Rejects on timeout or caller abort even if the transport returns a failure or keeps waiting after abort. */
async function fetchTranslationProvider(
    url: string,
    { abortSignal: signal, ...options }: GlobalFetchArgs,
    transport: typeof globalFetch = globalFetch,
) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    let stop!: (reason: unknown) => void;
    const stopped = new Promise<never>((_, reject) => {
        stop = (reason) => {
            reject(reason);
            controller.abort(reason);
        };
    });
    const onAbort = () => stop(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
        stop(markTransient(new Error("Translation provider request timed out"), signal));
    }, TRANSLATION_PROVIDER_DEADLINE_MS);
    try {
        return await Promise.race([stopped, transport(url, { ...options, abortSignal: controller.signal })]);
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
    }
}

/** Adapts the auxiliary JSON response to the provider transport's buffered failure contract. */
function auxiliaryTranslationTransport(op: string): typeof globalFetch {
    return async (url, options = {}) => {
        try {
            const result = await auxFetchJson(op, url, {
                signal: options.abortSignal,
                method: options.method === "GET" ? "GET" : "POST",
                headers: options.headers,
                body: options.body,
            });
            return { ...result, headers: {} };
        } catch (error) {
            options.abortSignal?.throwIfAborted();
            return { ok: false, data: `${error}`, status: 400, headers: {} };
        }
    };
}

/**
 * The legacy `none` provider returns the input unchanged without a provider call.
 * DeepLX's wait is shared by all tab callers: unless no-wait is enabled, each request reserves the
 * next three-second slot before awaiting, so concurrent calls cannot choose the same slot.
 */
async function translateMain(
    text: string,
    arg: {
        from: string;
        to: string;
        googleSource: string;
        host: string;
        translatorNote?: string;
        signal?: AbortSignal;
        preset: TranslatorPreset;
        requestIds: ChatContextIds;
        provider: TranslationProviderConfig;
        /** The text is already stripped of its reasoning blocks (`runTranslator`'s chunks). */
        inputPrepared?: boolean;
        /** Set when the LLM translator failed (it alerted and returned the text). */
        failure?: LLMTranslationFailure;
        /** The tag of its anchors when `text` is a framed batch of the LLM translator. */
        groupTag?: string;
        automatic?: boolean;
    },
) {
    arg.signal?.throwIfAborted();
    const { provider } = arg;
    if (provider.translatorType === "none") {
        return text;
    }
    if (provider.translatorType === "llm") {
        const tr = arg.to || "en";
        return translateLLM(
            text,
            llmTranslationContext({
                to: tr,
                from: arg.from,
                translatorNote: arg.translatorNote,
                preset: arg.preset,
                requestIds: arg.requestIds,
                inputPrepared: arg.inputPrepared,
                automatic: arg.automatic,
            }),
            false,
            arg.failure,
            arg.signal,
            undefined,
            arg.groupTag,
        );
    }
    if (provider.translatorType === "deepl") {
        const body = {
            text: [text],
            target_lang: arg.to.toLocaleUpperCase(),
        };
        let url = provider.deeplOptions.freeApi
            ? "https://api-free.deepl.com/v2/translate"
            : "https://api.deepl.com/v2/translate";
        const f = await fetchTranslationProvider(
            url,
            {
                abortSignal: arg.signal,
                headers: { "Content-Type": "application/json" },
                body: body,
            },
            auxSecretSet("deeplOptions.key")
                ? auxiliaryTranslationTransport(
                      provider.deeplOptions.freeApi ? "deepl-free-translate" : "deepl-translate",
                  )
                : globalFetch,
        );

        if (!f.ok) {
            return "ERR::DeepL API Error" + providerPayloadText(await f.data);
        }
        const translated = f.data?.translations?.[0]?.text;
        if (typeof translated !== "string") {
            return "ERR::DeepL API Error" + providerPayloadText(f.data);
        }
        return translated;
    }
    if (provider.translatorType === "deeplX") {
        arg.signal?.throwIfAborted();
        if (!provider.noWaitForTranslate) {
            // Each request takes the next free slot, 3 s after the one before it.
            const now = Date.now();
            const lastWaiting = deeplxWaiting[deeplxWaiting.length - 1] ?? -Infinity;
            const slot = Math.max(now, Math.max(deeplxLastSent, lastWaiting) + DEEPLX_SPACING_MS);
            if (slot > now) {
                deeplxWaiting.push(slot);
                try {
                    await sleepAbortable(slot - now, arg.signal);
                    arg.signal?.throwIfAborted();
                } finally {
                    deeplxWaiting.splice(deeplxWaiting.indexOf(slot), 1);
                }
            }
            deeplxLastSent = slot;
        }
        arg.signal?.throwIfAborted();

        const url = resolveDeepLXTarget(provider.deeplXOptions.url ?? "http://localhost:1188");
        const body = { text: text, target_lang: arg.to.toLocaleUpperCase(), source_lang: arg.from.toLocaleUpperCase() };

        // Keyless DeepLX retains its direct, non-CORS-restricted transport.
        const f = await fetchTranslationProvider(
            url,
            {
                abortSignal: arg.signal,
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: body,
                plainFetchForce: true,
            },
            auxSecretSet("deeplXOptions.token") ? auxiliaryTranslationTransport("deeplx-translate") : globalFetch,
        );

        if (!f.ok) {
            return "ERR::DeepLX API Error" + providerPayloadText(await f.data);
        }
        if (typeof f.data?.data !== "string") {
            return "ERR::DeepLX API Error" + providerPayloadText(f.data);
        }

        return f.data.data;
    }
    if (provider.useExperimentalGoogleTranslator) {
        try {
            const ua = navigator.userAgent;
            const d = await fetchTranslationProvider(
                `https://translate.google.com/m?tl=${arg.to}&sl=${arg.from}&q=${encodeURIComponent(text)}`,
                {
                    abortSignal: arg.signal,
                    headers: {
                        "User-Agent": ua,
                        Accept: "*/*",
                    },
                    method: "GET",
                    rawResponse: true,
                },
            );
            arg.signal?.throwIfAborted();
            if (!d.ok) {
                throw markTransient(new Error(`Google Translate returned HTTP ${d.status}`), arg.signal);
            }
            const parser = new DOMParser();
            const dom = parser.parseFromString(new TextDecoder().decode(d.data), "text/html");
            const result = dom.querySelector(".result-container")?.textContent?.trim();
            if (result) {
                return result;
            }
        } catch (error) {
            arg.signal?.throwIfAborted();
        }
    }

    const url =
        `https://${arg.host}/translate_a/single?client=gtx&dt=t&sl=${arg.googleSource}&tl=${arg.to}&q=` +
        encodeURIComponent(text);

    const f = await fetchTranslationProvider(url, {
        abortSignal: arg.signal,
        method: "GET",
        rawResponse: true,
    });

    arg.signal?.throwIfAborted();
    if (!f.ok) {
        // With `rawResponse` a reply's body is bytes; string data is `globalFetch`'s own transport failure.
        const message =
            typeof f.data === "string"
                ? `Google Translate request failed: ${f.data}`
                : `Google Translate returned HTTP ${f.status}`;
        throw markTransient(new Error(message), arg.signal);
    }
    let res: unknown;
    try {
        res = JSON.parse(new TextDecoder().decode(f.data));
    } catch (error) {
        throw markTransient(error, arg.signal);
    }
    const translations: string[] =
        Array.isArray(res) && Array.isArray(res[0])
            ? res[0].flatMap((segment: unknown) =>
                  Array.isArray(segment) && typeof segment[0] === "string" ? [segment[0]] : [],
              )
            : [];
    // Blank input never reaches this adapter: `translateProtectingLines` keeps it locally.
    if (translations.length === 0) {
        throw markTransient(new Error("Google Translate returned an unexpected response"), arg.signal);
    }

    return closeUpAsterisks(translations.join(""));
}

/** A letter or digit of a script that puts spaces between words and attaches no particle to an emphasised part. */
const SPACED_LETTER = "(?![\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}ー])[\\p{L}\\p{N}]";
const PADDED_PAIR = new RegExp(
    `(?<!${SPACED_LETTER}|\\*)(\\*{1,3}) *([^*\\s](?:[^*]*[^*\\s])?) *\\1(?!${SPACED_LETTER}|\\*)`,
    "gu",
);

/**
 * Google can put spaces inside a pair of asterisks, and Markdown then no longer reads it as emphasis. Takes them
 * out of pairs within one paragraph or list item. A star next to a letter opens or closes a pair only in Korean,
 * Japanese and Chinese, which write particles and sentences without a space there.
 * An asterisk with a space at a line start is a list item when the others after it pair up without it.
 */
function closeUpAsterisks(text: string): string {
    return text
        .split(/^(?=[ \t>]*(?:\* |$))/m)
        .map((part) => {
            const paired = (part.match(/\*+/g)?.length ?? 0) % 2 === 0;
            const bullet = paired ? "" : (/^[ \t>]*\* /.exec(part)?.[0] ?? "");
            return bullet + part.slice(bullet.length).replace(PADDED_PAIR, "$1$2$1");
        })
        .join("");
}

/** TTS's English-to-Japanese adapter; bypasses the pair cache and forwards cancellation to `runTranslator`. */
export async function translateVox(text: string, signal?: AbortSignal) {
    return jaTrans(text, signal);
}

async function jaTrans(text: string, signal?: AbortSignal) {
    return await runTranslator(text, true, "en", "ja", { signal });
}

/**
 * Provider gate for `translateHTML` while a local send is active, for a message that a generation still writes
 * (`streaming` in `src/lib/ChatScreens/Chat.svelte`), and for composer input translation
 * in `src/ts/process/inputTranslation.svelte.ts`, wired by `src/lib/ChatScreens/DefaultChatScreen.svelte`.
 */
export function isExpTranslator() {
    return (
        settings.memoryTranslateMedia.translatorType === "llm" ||
        settings.memoryTranslateMedia.translatorType === "deepl" ||
        settings.memoryTranslateMedia.translatorType === "deeplX"
    );
}

/**
 * Rendered-path entrypoint for `src/lib/ChatScreens/ChatBody.svelte`; captures the transform and
 * LLM context before awaiting, sharing the latter between the cache probe and the run. The one
 * await before the LLM context is the read of the version snapshot of a pinned chat that is not
 * loaded yet (the transform is captured before it): the note and the character's `edittrans`
 * scripts are those of the card the chat uses.
 * The non-LLM traversal skips script, style and `<risu-style>` elements and `translate=no` subtrees it visits. With
 * combineTranslation, paragraphs with a blacklisted or `translate=no` descendant at any depth take
 * the per-node path. Other eligible paragraphs are flattened by `getNodetextToSentence` in
 * `src/ts/util.ts`, and their inline markup can be replaced. The LLM path has no DOM skip traversal.
 * During a local send, DeepL/DeepLX return the input unchanged. LLM needs a cache hit to proceed,
 * but `regenerate` still issues a request after a hit; a miss returns the input.
 * A cache-only render uses an LLM cache hit or returns the input without joining a provider flight.
 * DOM jobs must all be collected before dispatch, so traversal cannot await an unflushed batch.
 * DeepLX keeps nodes intact in sequential `■` batches with a 5,000-character target (one oversized
 * node may exceed it), flushes the final partial batch, and retries jobs individually if the reply's
 * separator count disagrees. Cache hits and joins take no permit. New chunk producers share
 * `MAX_TRANSLATION_WORKERS` slots (10), including each DeepLX batch and fallback call. Flights are
 * joinable by configuration, direction and exact text, even while queued. The last caller leaving
 * aborts the flight and removes it from the joinable entries. Admitted producers release their permit
 * on settlement. Each non-LLM provider call has a 60 s deadline after any DeepLX slot wait. Experimental
 * Google can fall back to regular Google with a fresh deadline. A timeout that reaches the producer
 * is a transient failure and leaves no pair-cache entry. On a worker attempt's first failure, its
 * workers take no new job or chunk and its subscriptions leave before the failed producer releases
 * its permit. The attempt rejects with that same error, and a retry can join flights with remaining
 * subscribers or read cached results.
 * Both DOM dispatch modes share result application: combined paragraph jobs may rerun editdisplay
 * through `src/ts/parser/transformClient.ts`, then Markdown, before the final edittrans pass. The
 * LLM path goes straight to edittrans. A missing transform skips the server display-script stage.
 * The signal also reaches each job's display-script step and is checked before serialization.
 * Ordinary LLM calls share an in-flight request by cache key; each caller aborts its own await, and
 * only the last departure aborts the shared controller and removes the joinable entry. Regeneration
 * neither joins nor can be joined. Producers claim a per-key generation at regeneration or an ordinary
 * cache miss; a newer producer fences older writes even if it fails. Cache hits claim none, and generation state
 * is released when the key has no outstanding producers. Other LLM callers and editor writes are unchanged.
 * Another tab's writes claim none here, so a producer looks at the stored text before it writes: one that came
 * since, which a person can have corrected, stays and is the result, and a regeneration says so. `regenerate` as an
 * entry names the text that the person agreed to replace; while another one is stored, nothing is requested.
 * `automatic`: nobody pressed for this render's translation, so a text that was cut off keeps its source
 * (`cutOffTranslations`).
 */
export async function translateHTML(
    html: string,
    reverse: boolean,
    charArg: simpleCharacterArgument | string = "",
    /** A mounted row can move in the held array while translation is in flight. */
    index: number | (() => number),
    regenerate: boolean | LLMCacheEntry = false,
    /**
     * A render's captured transform, or the exported chat and its optional transform.
     * An export keeps its target for local request callbacks even before its first save.
     */
    capturedTransform?: CapturedTransform | (FixedPluginTarget & { transform: CapturedTransform | null }) | null,
    signal?: AbortSignal,
    cacheOnly?: boolean,
    prefetchedCache?: LLMCacheEntry,
    automatic?: boolean,
    /** Learns the cached translation that the result shows. */
    onCacheEntry?: (entry: LLMCacheEntry) => void,
): Promise<string> {
    signal?.throwIfAborted();
    if (!html) {
        return html;
    }
    // The server transform's context: the caller's, or captured before the first await.
    const getChatID = typeof index === "function" ? index : () => index;
    if (capturedTransform === undefined) capturedTransform = captureTransform(getChatID());
    const exported = capturedTransform && "transform" in capturedTransform ? capturedTransform : null;
    const transform = capturedTransform && "context" in capturedTransform ? capturedTransform : exported?.transform;
    // A chat pinned to a character version translates with its snapshot's note and scripts. A
    // snapshot that is not loaded is read first; the transform context above is already captured.
    const cardRef = capturedTransform?.chatRef ?? currentChatRef();
    if (cardRef && "unresolved" in resolvedEffectiveCharacterNow(cardRef)) {
        await resolveEffectiveCharacter(cardRef).catch(() => {});
        signal?.throwIfAborted();
    }
    // An export has no row speaker. Its combined paragraphs run editdisplay on the chat owner.
    const scriptCharacter = translationScriptCharacter(charArg, cardRef);
    // Use the same LLM context for the cache lookup and any subsequent translation.
    const llmContext =
        settings.memoryTranslateMedia.translatorType === "llm"
            ? { ...renderedLLMContext(cardRef, transform, exported?.owner), automatic }
            : null;
    const cacheKey = llmContext ? llmCacheKeyPrefix(llmContext) + html : null;
    let cached: string | null = null;
    if (!regenerate && cacheKey !== null && prefetchedCache && prefetchedCache.key === cacheKey) {
        cached = prefetchedCache.value;
    } else if (cacheOnly || (get(anyLocalSend) && isExpTranslator())) {
        signal?.throwIfAborted();
        cached = cacheKey !== null ? await readLLMCacheEntry(cacheKey) : null;
        signal?.throwIfAborted();
        if (cached === null) {
            // A press during a reply requests nothing yet, so the redraw after the reply does it.
            if (llmContext && !cacheOnly && !automatic) {
                cutOffTranslations.delete(cutOffTranslationKey(cacheKey, llmContext));
            }
            return html;
        }
    }
    if (llmContext) {
        signal?.throwIfAborted();
        const r =
            cached !== null && (cacheOnly || !regenerate)
                ? cached
                : await translateRenderedLLM(html, llmContext, regenerate, signal);
        signal?.throwIfAborted();
        // A regeneration that failed gives the source back and leaves the entry as it was.
        if (!regenerate || r !== html) onCacheEntry?.({ key: cacheKey, value: r });
        return applyEdittransRegex(r, charArg, scriptCharacter, getChatID(), transform);
    }
    const dom = new DOMParser().parseFromString(html, "text/html");

    const jobs: { node: Node; text: string; reprocessDisplayScript: boolean }[] = [];

    function collectNodeText(node: Node, reprocessDisplayScript = false) {
        const text = node.textContent || "";
        if (text.trim().length !== 0) {
            jobs.push({ node, text, reprocessDisplayScript });
        }
    }

    // Collect the entire DOM before dispatching: no traversal can wait on an unflushed batch.
    function collectNode(node: Node, parent?: Node): void {
        if (node.nodeType === Node.TEXT_NODE) {
            // Translate the text content of the node
            if (node.textContent && parent) {
                const parentName = parent.nodeName.toLowerCase();
                if (parentName === "script" || parentName === "style") {
                    return;
                }
                collectNodeText(node);
            }
        } else if (node.nodeType === Node.ELEMENT_NODE) {
            // Translate child nodes
            //skip if it's a script or style tag
            if (["script", "style", "risu-style"].includes(node.nodeName.toLowerCase())) {
                return;
            }
            // combineTranslation feature
            if (
                settings.memoryTranslateMedia.combineTranslation &&
                node.nodeName.toLowerCase() === "p" &&
                node instanceof HTMLElement
            ) {
                const blacklist = ["img", "iframe", "script", "style", "risu-style", "div", "button", "audio", "video"];
                const hasProtectedDescendant = node.querySelector(`${blacklist.join(", ")}, [translate="no"]`) !== null;
                if (!hasProtectedDescendant && (node as Element)?.getAttribute("translate") !== "no") {
                    const text = getNodetextToSentence(node);
                    const sentences = text.split("\n");
                    if (sentences.length > 1) {
                        // Multiple sentences seperated by <br> tags
                        // reconstruct the p tag
                        node.innerHTML = "";
                        for (const sentence of sentences) {
                            const newNode = dom.createElement("span");
                            newNode.textContent = sentence;
                            node.appendChild(newNode);
                            collectNodeText(newNode, true);
                            node.appendChild(dom.createElement("br"));
                        }
                    } else {
                        // Single sentence
                        node.textContent = sentences[0];
                        collectNodeText(node, true);
                    }
                    return;
                }
            }

            for (const child of Array.from(node.childNodes)) {
                if (node.nodeType === Node.ELEMENT_NODE && (node as Element)?.getAttribute("translate") === "no") {
                    continue;
                }
                collectNode(child, node);
            }
        }
    }

    collectNode(dom.body);

    signal?.throwIfAborted();
    const results: string[] = new Array(jobs.length);
    if (needSuperChunkedTranslate()) {
        // Keep each node intact; an oversized job forms a batch of its own.
        let batch: number[] = [];
        let batchLength = 0;
        async function translateBatch() {
            signal?.throwIfAborted();
            if (batch.length === 0) return;
            // The separator on its own line keeps each node's asset lines protected (`runTranslator`).
            const translated = await translateWithSlot(batch.map((i) => jobs[i].text).join("\n■\n"), reverse, signal);
            const split = translated.split("■");
            if (split.length !== batch.length) {
                // A provider can remove or add separators. Only use the individual results then.
                for (const i of batch) {
                    signal?.throwIfAborted();
                    results[i] = await translateWithSlot(jobs[i].text, reverse, signal);
                }
            } else {
                // `runTranslator` keeps the line breaks around each separator; drop them again.
                batch.forEach((i, index) => {
                    let text = split[index];
                    if (index > 0) text = text.replace(/^\n/, "");
                    if (index < split.length - 1) text = text.replace(/\n$/, "");
                    results[i] = text;
                });
            }
            batch = [];
            batchLength = 0;
        }
        for (let i = 0; i < jobs.length; i++) {
            if (batchLength + (batch.length ? 3 : 0) + jobs[i].text.length > 5000) {
                await translateBatch();
            }
            batchLength += (batch.length ? 3 : 0) + jobs[i].text.length;
            batch.push(i);
        }
        await translateBatch();
    } else {
        const attempt = new AbortController();
        const abortAttempt = (error: unknown) => attempt.abort(error);
        const onAbort = () => abortAttempt(signal!.reason);
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
        let nextJob = 0;
        async function translateJobs() {
            try {
                while (nextJob < jobs.length) {
                    attempt.signal.throwIfAborted();
                    const i = nextJob++;
                    const chunks: string[] = [];
                    for (const chunk of jobs[i].text.split(/\n\n+/g)) {
                        attempt.signal.throwIfAborted();
                        chunks.push(await translateWithSlot(chunk, reverse, attempt.signal, abortAttempt));
                    }
                    results[i] = chunks.join("\n\n");
                }
            } catch (error) {
                abortAttempt(error);
                throw attempt.signal.reason;
            }
        }
        try {
            await Promise.all(
                Array.from({ length: Math.min(MAX_TRANSLATION_WORKERS, jobs.length) }, () => translateJobs()),
            );
        } finally {
            signal?.removeEventListener("abort", onAbort);
        }
    }

    // Every provider uses the same display-script and Markdown application path.
    for (let i = 0; i < jobs.length; i++) {
        signal?.throwIfAborted();
        const { node, reprocessDisplayScript } = jobs[i];
        const translated = results[i];
        if (!reprocessDisplayScript) {
            node.textContent = translated;
            continue;
        }
        const { data: processedTranslated } = transform
            ? await serverProcessScript(
                  scriptCharacter ?? transform.chatRef,
                  translated,
                  "editdisplay",
                  getChatID(),
                  {},
                  transform,
                  "translation",
                  signal,
              )
            : { data: translated };
        signal?.throwIfAborted();
        if (translated === processedTranslated) {
            node.textContent = processedTranslated;
            applyMarkdownToNode(node);
        } else {
            const newNode = dom.createElement(node.nodeType === Node.TEXT_NODE ? "span" : node.nodeName);
            // Preserve the HTML produced by the editdisplay script.
            newNode.innerHTML = processedTranslated;
            node.parentNode.replaceChild(newNode, node);
            applyMarkdownToNode(newNode);
        }
    }
    // Serialize the DOM back to HTML
    signal?.throwIfAborted();
    const serializer = new XMLSerializer();
    let translatedHTML = serializer.serializeToString(dom);
    // Remove the outer <html|body|head> tags
    translatedHTML = translatedHTML.replace(/<\/?(html|body|head)[^>]*>/g, "");

    translatedHTML = applyEdittransRegex(translatedHTML, charArg, scriptCharacter, getChatID(), transform);

    // console.log(html)
    // console.log(translatedHTML)
    // Return the translated HTML, excluding the outer <body> tags if needed
    return translatedHTML;
}

function needSuperChunkedTranslate() {
    return settings.memoryTranslateMedia.translatorType === "deeplX";
}

/** What an LLM translation depends on besides its source text: read once, detached, before any await. */
interface LLMTranslationContext {
    steps: TranslatorStep[];
    /** The preset's Send Text As-Is: no `<risu-style>` placeholders, the reply kept as it is. */
    sendTextAsIs: boolean;
    /** The preset's Exclude Chain-of-Thought: part of the cache key. */
    excludeThoughts: boolean;
    /** Whether `translateLLM` strips the reasoning blocks of its text (on, unless the caller did). */
    stripInput: boolean;
    to: string;
    from: string;
    translatorNote: string;
    /**
     * Every step uses the same captured prompt preset, model preset and persona (`requestIds`).
     * A rendered translation takes the chat's display ids even when a different chat is selected.
     */
    requestIds: ChatlessRequestIds;
    /** Nobody asked for this translation now: see `cutOffTranslations`. Not part of the cache key. */
    automatic?: boolean;
}

/**
 * The character whose card a translation for chat `ref` reads (default: the selected character's
 * selected chat): the head, or the snapshot's card for a chat pinned to a character version.
 * Undefined, never the head, while a pinned chat's snapshot is not loaded or is gone: such a
 * translation runs without a note and without the card's scripts. Reactive.
 */
function translationCharacter(ref?: ChatRef | null): AnyClientCharacter | undefined {
    return settledEffectiveCharacter(ref ?? undefined);
}

// A row may still carry the head it displayed while the snapshot was loading. Resolve a
// pinned owner's scripts from the same settled card as the note, preserving other speakers.
function translationScriptCharacter(charArg: simpleCharacterArgument | string, ref: ChatRef | null) {
    if (typeof charArg === "string" || (ref && ref.chaId === charArg?.chaId && chatVersionPin(ref) !== undefined)) {
        return translationCharacter(ref);
    }
    return charArg;
}

function translatorNote(ref?: ChatRef | null): string {
    const currentChar = translationCharacter(ref);
    return currentChar?.type === "character" ? (currentChar.translatorNote ?? "") : "";
}

/** A captured render can belong to another chat, including one that has yet to be saved. */
function renderedLLMContext(
    ref: ChatRef | null,
    transform: CapturedTransform | null,
    exportOwner?: string,
): LLMTranslationContext {
    if (!ref) return llmTranslationContext();
    const { presetId, modelPresetId, personaId } = transform?.context ?? chatDisplayIds(ref);
    return llmTranslationContext({
        preset: chatTranslatorPreset(ref).preset,
        translatorNote: translatorNote(ref),
        requestIds: {
            presetId,
            modelPresetId,
            personaId,
            ...(exportOwner !== undefined ? { chatRef: ref, owner: exportOwner } : {}),
        },
    });
}

/**
 * The preset's steps (`arg.preset`, else the selected chat's preset or the global one; a plain copy:
 * an edit or a conflict reload during the requests changes neither the run nor its cache key) and the
 * languages and translator note, each from `arg` when supplied (including an empty note) and otherwise
 * from the language settings and the selected chat's card. `renderedLLMContext` supplies the captured
 * chat's own preset, note and display ids.
 * `runTranslator` captures the note once for all chunks. The request ids are
 * `arg.requestIds` (a caller's capture for several calls), else the settings views' (the selected
 * chat's bound ids where they exist, else the tab's selection).
 */
function llmTranslationContext(
    arg: {
        to?: string;
        from?: string;
        translatorNote?: string;
        preset?: TranslatorPreset;
        requestIds?: ChatlessRequestIds;
        inputPrepared?: boolean;
        automatic?: boolean;
    } = {},
): LLMTranslationContext {
    const preset = arg.preset ?? getCurrentTranslatorPreset();
    const excludeThoughts = preset.excludeThoughts === true;
    return {
        steps: JSON.parse(JSON.stringify(preset.steps)) as TranslatorStep[],
        sendTextAsIs: preset.sendTextAsIs === true,
        excludeThoughts,
        stripInput: excludeThoughts && arg.inputPrepared !== true,
        to: arg.to ?? (settings.memoryTranslateMedia.translator || "en"),
        from: arg.from ?? settings.memoryTranslateMedia.translatorInputLanguage,
        translatorNote: arg.translatorNote ?? translatorNote(),
        requestIds: arg.requestIds ?? chatlessRequestIds(),
        automatic: arg.automatic,
    };
}

/** The ids a request without a chat reads now (`requestIds`): the settings views' presets and persona. */
function chatlessRequestIds(): ChatContextIds {
    return {
        presetId: activePreset.id ?? "",
        modelPresetId: activeModelPreset.id ?? "",
        personaId: activePersona.id ?? "",
    };
}

/**
 * The `LLMTranslateCache` key prefix of a context: a hash of the pipeline signature, the languages,
 * the note, and Send Text As-Is and Exclude Chain-of-Thought each when it is on (so the keys of a
 * preset without them are those from before the two options), plus `inputPrepared` for a text the
 * caller stripped. Reconstructed protected-line batches have their own signature. Captured request
 * ids are not part of this signature.
 * Entries are distinguished by these hashed execution inputs; preset and step ids or names alone
 * do not separate them (`translatorPipelineSignature` in `shared/translation/pipeline.ts`).
 * The key's text is the caller's, before any reasoning strip. Entries from before the pipeline,
 * keyed by the bare source, are never read again.
 */
function llmCacheKeyPrefix(context: LLMTranslationContext, protectedBatch = false): string {
    const signature = JSON.stringify({
        pipeline: translatorPipelineSignature(context.steps),
        to: context.to,
        from: context.from,
        translatorNote: context.translatorNote,
        ...(context.sendTextAsIs ? { sendTextAsIs: true } : {}),
        ...(context.excludeThoughts ? { excludeThoughts: true } : {}),
        // A prepared text (already stripped) is sent as it is, so it never shares an entry with the
        // same raw text, which would be stripped first (the strip is not idempotent).
        ...(context.excludeThoughts && !context.stripInput ? { inputPrepared: true } : {}),
        ...(protectedBatch ? { protectedBatch: true } : {}),
    });
    return `llm:${translationSourceHash(signature)}:`;
}

/**
 * The full `LLMTranslateCache` key of `text` as `translateHTML` translates it now. A caller that
 * reads an entry and writes it back later (the translation editors) keeps this key, so the edit
 * lands on the entry it read even if the preset or languages changed meanwhile.
 */
export function llmTranslationCacheKey(text: string): string {
    return llmCacheKeyPrefix(llmTranslationContext()) + text;
}

// A paid render can succeed even when browser storage refuses a write. Keep the newest such answers
// in this tab under the same context keys. Bound both entry count and total UTF-16 units, including keys.
const renderedFallback = new Map<string, string>();
const MAX_RENDERED_FALLBACK_ENTRIES = 128;
function retainRenderedAnswer(key: string, value: string) {
    renderedFallback.delete(key);
    let chars = key.length + value.length;
    if (chars > MEMORY_CACHE_CHARS) return;
    for (const [source, answer] of renderedFallback) chars += source.length + answer.length;
    for (const [source, answer] of renderedFallback) {
        if (chars <= MEMORY_CACHE_CHARS && renderedFallback.size < MAX_RENDERED_FALLBACK_ENTRIES) break;
        renderedFallback.delete(source);
        chars -= source.length + answer.length;
    }
    renderedFallback.set(key, value);
}

/** A translation in the browser cache by its full key (`llmTranslationCacheKey`). */
export type LLMCacheEntry = { key: string; value: string };

/**
 * Reads a full captured cache key, treating blank values as misses. A formatted message used to reach the
 * translator with its styles restored: an entry from then, a corrected one included, is still under that text.
 */
export async function readLLMCacheEntry(key: string): Promise<string | null> {
    try {
        let value = renderedFallback.get(key) ?? (await LLMCacheStorage.getItem<string>(key));
        if (value == null) {
            const restored = replaceStyleBlocks(key, "translate", ({ raw }) =>
                trimMarkdown(raw, undefined, false, null),
            );
            if (restored !== key) value = await LLMCacheStorage.getItem<string>(restored);
        }
        return value?.trim() ? value : null;
    } catch (error) {
        throw markTransient(error);
    }
}

/** Writes the full key captured by an editor, without resolving the current preset or languages again. */
export async function writeLLMCacheEntry(key: string, value: string): Promise<void> {
    // An older render must not store its answer over an edit or import that is being written, nor mask it by
    // failing late.
    const producer = llmGenerations.get(key);
    const newest = producer?.newest;
    if (producer) producer.newest = 0;
    try {
        await LLMCacheStorage.setItem(key, value);
    } catch (error) {
        if (producer?.newest === 0) producer.newest = newest;
        throw error;
    }
    renderedFallback.delete(key);
}

/** A token limit cut the translation off. */
class CutOffTranslationError extends Error {}

/** How a translation that gave the source back failed. */
type LLMTranslationFailure = { failed: boolean; cutOff?: boolean };

/**
 * The texts whose last translation a token limit cut off (`cutOffTranslationKey`). Nothing is cached for them,
 * so without this every redraw of the text would pay for the same answer: an automatic translation gives the
 * source back until a press or a changed setting asks again. The oldest go first past the bound.
 */
const cutOffTranslations = new Set<string>();
const MAX_CUT_OFF_TRANSLATIONS = 1000;

/** What decides a text's answer: its cache key, the prompt preset (reasoning uses up the same limit), its models. */
function cutOffTranslationKey(cacheKey: string, { steps, requestIds }: LLMTranslationContext): string {
    const preset = FORWARDED_PRESET_KEYS.map((key) => readPresetFieldOf(requestIds, key));
    const models = translatorStepsToRun(steps).map(({ model }) => {
        try {
            const profileId = model.mode === "profile" ? model.profileId : undefined;
            return resolveModelSlot("translate", requestIds, undefined, profileId);
        } catch {
            // The model preset is gone, which the request itself reports.
            return null;
        }
    });
    return translationSourceHash(JSON.stringify([cacheKey, preset, models]));
}

/** Whether an automatic translation keeps its source. Any other request takes the place of the cut off one. */
function keepsCutOffSource(key: string, automatic: boolean | undefined): boolean {
    if (automatic && cutOffTranslations.has(key)) return true;
    cutOffTranslations.delete(key);
    return false;
}

function rememberCutOffTranslation(key: string) {
    cutOffTranslations.add(key);
    const [oldest] = cutOffTranslations;
    if (cutOffTranslations.size > MAX_CUT_OFF_TRANSLATIONS) cutOffTranslations.delete(oldest);
}

type LLMFlight = {
    promise: Promise<string>;
    controller: AbortController;
    subscribers: number;
};
const llmInFlight = new Map<string, LLMFlight>();
const llmGenerations = new Map<string, { newest: number; active: number }>();
let nextLLMGeneration = 0;

function translateRenderedLLM(
    text: string,
    context: LLMTranslationContext,
    regenerate: boolean | LLMCacheEntry,
    signal?: AbortSignal,
): Promise<string> {
    signal?.throwIfAborted();
    const key = llmCacheKeyPrefix(context) + text;
    const produce = (requestSignal: AbortSignal | undefined) => {
        let generationState: { newest: number; active: number } | undefined;
        const claim = () => {
            const state = llmGenerations.get(key) ?? { newest: 0, active: 0 };
            const generation = ++nextLLMGeneration;
            state.newest = generation;
            state.active += 1;
            llmGenerations.set(key, state);
            generationState = state;
            return () => state.newest === generation;
        };
        return translateLLM(text, context, regenerate, undefined, requestSignal, claim).finally(() => {
            if (generationState && --generationState.active === 0 && llmGenerations.get(key) === generationState) {
                llmGenerations.delete(key);
            }
        });
    };
    if (regenerate) return produce(signal);
    let flight = llmInFlight.get(key);
    if (!flight) {
        const controller = new AbortController();
        const created: LLMFlight = {
            controller,
            subscribers: 0,
            promise: produce(controller.signal).finally(() => {
                if (llmInFlight.get(key) === created) llmInFlight.delete(key);
            }),
        };
        llmInFlight.set(key, created);
        // The last subscriber may leave before the abandoned request rejects.
        void created.promise.catch(() => {});
        flight = created;
    }
    const shared = flight;
    shared.subscribers += 1;
    return new Promise((resolve, reject) => {
        let subscribed = true;
        const leave = () => {
            if (!subscribed) return false;
            subscribed = false;
            signal?.removeEventListener("abort", onAbort);
            shared.subscribers -= 1;
            return true;
        };
        const onAbort = () => {
            if (!leave()) return;
            if (shared.subscribers === 0) {
                if (llmInFlight.get(key) === shared) llmInFlight.delete(key);
                shared.controller.abort();
            }
            reject(signal!.reason);
        };
        shared.promise.then(
            (value) => {
                if (leave()) resolve(value);
            },
            (error) => {
                if (leave()) reject(error);
            },
        );
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
    });
}

/**
 * Uses the detached context captured before the caller's first await. Cache lookup precedes input
 * reasoning removal, which precedes style placeholders; blank stripped input caches "" without a
 * request. Send Text As-Is bypasses placeholders and sends the CSS. Otherwise each `<risu-style ...>` block,
 * in any letter case and with optional quoted attributes, becomes an indexed `<style-data>` placeholder.
 * Reply placeholders restore the complete captured block, retaining its attributes and encoded CSS.
 * Steps use `src/ts/process/request/request.ts` in translate mode: explicit profiles use profileId,
 * inherited steps the translate slot, all with the captured request ids. A step failure alerts,
 * marks `failure` and returns the caller's original text. An observed abort rejects without that
 * alert; the final cache write has no subsequent signal check, so an abort during it can still resolve.
 * Rendered producers optionally claim publication after a cache miss (regeneration immediately),
 * then check the stored text (`changedElsewhere`) and, synchronously before either cache write, that
 * generation. A framed batch leaves caching to its caller and propagates blank output so the line
 * pipeline can fall back to individual chunks.
 */
async function translateLLM(
    text: string,
    context: LLMTranslationContext,
    regenerate: boolean | LLMCacheEntry = false,
    /** Set to failed when a step fails (the alert is shown and the text returned). */
    failure?: LLMTranslationFailure,
    signal?: AbortSignal,
    claim?: () => () => boolean,
    groupTag?: string,
): Promise<string> {
    signal?.throwIfAborted();
    const cacheKey = llmCacheKeyPrefix(context) + text;
    if (!regenerate && !groupTag) {
        const cacheMatch = await readLLMCacheEntry(cacheKey);
        signal?.throwIfAborted();
        if (cacheMatch !== null) {
            return cacheMatch;
        }
    }
    // Read before the request: a setting that changes while it runs belongs to the next one.
    const cutOffKey = cutOffTranslationKey(cacheKey, context);
    if (keepsCutOffSource(cutOffKey, context.automatic && !regenerate)) {
        if (failure) {
            failure.failed = true;
            failure.cutOff = true;
        }
        return text;
    }
    const isNewest = claim?.();
    // A failed read must not cost the paid answer.
    const stored = () => readLLMCacheEntry(cacheKey).catch(() => null);
    const agreed = typeof regenerate === "object" && regenerate.key === cacheKey ? regenerate : null;
    /** The one stored text this run may write over: none after a cache miss. */
    const replaces = agreed ? agreed.value : regenerate && isNewest ? await stored() : null;
    /** The stored text if it is another one, which another tab has put there. */
    async function changedElsewhere(): Promise<string | null> {
        const value = await stored();
        if (value === null || value === replaces) return null;
        if (regenerate && !signal?.aborted) alertError(language.translationEditPreserved);
        return value;
    }
    async function publish(value: string): Promise<string> {
        // Editing and non-rendered callers still require durable storage.
        if (!isNewest) {
            await writeLLMCacheEntry(cacheKey, value);
            return value;
        }
        const kept = isNewest() ? await changedElsewhere() : null;
        if (kept !== null) return kept;
        if (!isNewest()) return value;
        try {
            await LLMCacheStorage.setItem(cacheKey, value);
            if (isNewest()) renderedFallback.delete(cacheKey);
        } catch {
            if (isNewest() && !signal?.aborted) retainRenderedAnswer(cacheKey, value);
        }
        return value;
    }
    const kept = agreed && (await changedElsewhere());
    signal?.throwIfAborted();
    if (kept !== null) return kept;
    // Exclude Chain-of-Thought: the reasoning blocks leave the text before anything else;
    // a text left blank is an empty translation, cached without a request. A failure below still
    // returns the text as it was given.
    const requestText = context.stripInput ? stripTranslatorReasoning(text) : text;
    if (context.stripInput && requestText.trim() === "") {
        return publish("");
    }
    // Protect the whole block so neither encoded CSS nor its attributes reach the model.
    const styleDecodes: string[] = [];
    const sourceText = replaceStyleBlocks(requestText, "translate", ({ attributes, body, raw }) => {
        if (context.sendTextAsIs) {
            // A model repeats CSS more safely than hex, but the sanitizer can drop a plain style with a "<".
            const css = Buffer.from(body, "hex").toString("utf-8");
            const readable = Buffer.from(css).toString("hex") === body.toLowerCase() && !css.includes("<");
            return readable ? `<style${attributes}>${css}</style>` : raw;
        }
        styleDecodes.push(raw);
        return `<style-data style-index="${styleDecodes.length - 1}"></style-data>`;
    });

    let result: string;
    try {
        const output = await runTranslatorPipeline(
            {
                steps: context.steps,
                sourceText,
                to: context.to,
                from: context.from,
                translatorNote: context.translatorNote,
                groupTag,
            },
            async ({ messages, maxResponse, model, step }) => {
                signal?.throwIfAborted();
                // A step on a profile runs on that profile, an inheriting step on the `translate` slot.
                const rq = await requestChatData(
                    {
                        formated: messages,
                        bias: {},
                        // An HTML export pins tool callbacks to the exported chat.
                        ...("chatRef" in context.requestIds ? {} : { tools: [], allowConfiguredTools: true }),
                        useStreaming: false,
                        noMultiGen: true,
                        maxTokens: maxResponse,
                        requestIds: context.requestIds,
                        ...(model.mode === "profile" ? { profileId: model.profileId } : {}),
                    },
                    "translate",
                    signal,
                );
                signal?.throwIfAborted();
                if (rq.type === "streaming" || rq.type === "multiline") {
                    throw new Error("Unexpected response type");
                }
                // Before a failure's own text: an answer without any room for text fails by itself.
                if (rq.endReason === "length") {
                    const { name } = translatorStepsToRun(context.steps)[step.index - 1];
                    return {
                        text: rq.type === "success" ? rq.result : "",
                        error: new CutOffTranslationError(language.translationCutOff(name)),
                    };
                }
                if (rq.type === "fail") {
                    throw new Error(rq.result);
                }
                return rq.result;
            },
        );
        signal?.throwIfAborted();
        result = context.sendTextAsIs
            ? output
            : output
                  .replace(/<style-data style-index="(\d+)" ?\/?>/g, (match, p1) => {
                      return styleDecodes[parseInt(p1)] ?? "";
                  })
                  .replace(/<\/style-data>/g, "");
        if (result.trim() === "" && sourceText.trim() !== "") {
            throw new EmptyTranslationError();
        }
    } catch (error) {
        signal?.throwIfAborted();
        // A blank batch is invalid framing. The line pipeline retries its chunks individually.
        if (groupTag && error instanceof EmptyTranslationError) throw error;
        const cutOff = error instanceof CutOffTranslationError;
        if (cutOff) rememberCutOffTranslation(cutOffKey);
        alertError(error instanceof Error ? error.message : String(error));
        if (failure) {
            failure.failed = true;
            failure.cutOff = cutOff;
        }
        return text;
    }
    if (!groupTag) {
        result = await publish(result);
        // Only rendered producers claim a generation. Notify once, even with multiple waiting rows.
        if (isNewest?.() && !signal?.aborted && settings.memoryTranslateMedia.playMessageOnTranslateEnd) {
            new Audio(sendSound).play().catch(() => {});
        }
    }
    return result;
}

/** The cached translation of `text` as `translateHTML` translates it now (`llmTranslationCacheKey`). */
export async function getLLMCache(text: string): Promise<string | null> {
    return await readLLMCacheEntry(llmTranslationCacheKey(text));
}

async function visitLLMCache(visit: (value: string, key: string) => void) {
    const fallback = new Map(renderedFallback);
    await LLMCacheStorage.iterate<string, void>((value, key) => {
        if (!fallback.has(key)) visit(value, key);
    });
    fallback.forEach(visit);
}

/**
 * The cached translations, as `translateHTML` translates now, whose source contains `partialKey`;
 * each `key` is the source text (plugin API v3 `searchTranslationCache`).
 */
export async function searchLLMCache(partialKey: string): Promise<{ key: string; value: string }[]> {
    const prefix = llmCacheKeyPrefix(llmTranslationContext());
    const results: { key: string; value: string }[] = [];
    await visitLLMCache((value, key) => {
        if (key.startsWith(prefix) && key.slice(prefix.length).includes(partialKey) && value.trim()) {
            results.push({ key: key.slice(prefix.length), value });
        }
    });
    return results;
}

/** Exports all contexts with their full storage keys, including legacy entries that current lookups ignore. */
export async function exportLLMCacheAsJSON(): Promise<Record<string, string>> {
    const result: Record<string, string> = {};
    await visitLLMCache((value, key) => {
        result[key] = value;
    });
    return result;
}

/**
 * Merges full storage keys without clearing other entries or migrating legacy keys. Writes are
 * independent: a failed entry is counted and later entries are still tried. The caller validates data.
 */
export async function importLLMCacheFromJSON(data: Record<string, string>): Promise<{ count: number; failed: number }> {
    let count = 0;
    let failed = 0;
    for (const [key, value] of Object.entries(data)) {
        try {
            await writeLLMCacheEntry(key, value);
            count++;
        } catch {
            failed++;
        }
    }
    return { count, failed };
}

/** Clears the browser LLM cache across contexts; stored message translations and the memory pair cache are separate. */
export async function clearLLMCache(): Promise<void> {
    await LLMCacheStorage.clear();
    renderedFallback.clear();
    for (const producer of llmGenerations.values()) producer.newest = 0;
}

interface pEdittransScript {
    script: customscript;
    flag: string;
    order: number;
    actions: string[];
}

/**
 * Applies the `edittrans` scripts to a stored translation before it is rendered, as the
 * `translateBeforeHTMLFormatting` path applies them to its translated text: the character as
 * `translateHTML` resolves it.
 */
export function applyEdittransToStoredTranslation(
    text: string,
    charArg: simpleCharacterArgument | string,
    chatID: number,
    transform: CapturedTransform | null,
): string {
    if (charArg === "") {
        return text;
    }
    const scriptCharacter = translationScriptCharacter(charArg, transform?.chatRef ?? currentChatRef());
    return applyEdittransRegex(text, charArg, scriptCharacter, chatID, transform);
}

/**
 * Applies the `edittrans` scripts. With `transform` (a render that captured its chat before its
 * awaits), the preset's and the modules' scripts and their CBS are that chat's (its display ids);
 * without one, the selected chat's.
 */
export function applyEdittransRegex(
    text: string,
    charArg: simpleCharacterArgument | string,
    scriptCharacter: AnyClientCharacter | simpleCharacterArgument | undefined,
    chatID = -1,
    transform?: CapturedTransform | null,
): string {
    if (charArg === "") return text;

    const chatRef = transform?.chatRef;
    const presetRegex = transform
        ? ((readPresetFieldOf(transform.context, "presetRegex") as customscript[] | undefined) ?? [])
        : (activePreset.regex ?? []);
    let scripts: customscript[] = [];
    scripts = presetRegex.concat(getModuleRegexScripts(chatRef) ?? []).concat(scriptCharacter?.customscript ?? []);

    const parsedScripts: pEdittransScript[] = [];
    let orderChanged = false;

    for (const script of scripts) {
        if (script?.type !== "edittrans" || !hasRegexFields(script)) {
            continue;
        }
        if (!script.in) {
            continue;
        }

        let flag = "g";
        if (script.ableFlag) {
            flag = script.flag || "g";
        }

        let order = 0;
        const actions: string[] = [];

        //parse custom flags, same as processScriptFull
        const parsedFlag = parseFlagActions(flag);
        flag = parsedFlag.flag;
        for (const m of parsedFlag.actions) {
            if (m.startsWith("order ")) {
                order = parseInt(m.substring(6));
                orderChanged = true;
            } else {
                actions.push(m);
            }
        }

        if (actions.includes("move_top") || actions.includes("move_bottom")) {
            flag = flag.replace("g", ""); //temperary fix
        }

        //remove unsupported flag
        flag = flag.trim().replace(/[^dgimsuvy]/g, "");

        //remove repeated flags
        flag = flag
            .split("")
            .filter((v, i, a) => a.indexOf(v) === i)
            .join("");

        if (flag.length === 0) {
            flag = "u";
        }

        parsedScripts.push({ script, flag, order, actions });
    }

    if (orderChanged) {
        parsedScripts.sort((a, b) => b.order - a.order); //sort by order
    }

    for (const pscript of parsedScripts) {
        try {
            const script = pscript.script;

            let input = script.in;
            if (pscript.actions.includes("cbs")) {
                input = risuChatParser(input, { chatID: chatID, ...(chatRef ? { chatRef } : {}) });
            }

            const reg = new RegExp(input, pscript.flag);
            const outScript = script.out.replaceAll("$n", "\n");

            if (pscript.actions.includes("move_top") || pscript.actions.includes("move_bottom")) {
                const isGlobal = pscript.flag.includes("g");
                const matchAll = isGlobal ? text.matchAll(reg) : [text.match(reg)];
                text = text.replace(reg, "");
                for (const matched of matchAll) {
                    if (matched) {
                        const inData = matched[0];
                        const out = outScript
                            .replace(/(?<!\$)\$[0-9]+/g, (v) => {
                                const index = parseInt(v.substring(1));
                                if (index < matched.length) {
                                    return matched[index];
                                }
                                return v;
                            })
                            .replace(/\$\&/g, inData)
                            //kept identical to processScriptFull, where parseInt on a group name never resolves
                            .replace(/(?<!\$)\$<([^>]+)>/g, (v) => {
                                const groupName = parseInt(v.substring(2, v.length - 1));
                                if (matched.groups && matched.groups[groupName]) {
                                    return matched.groups[groupName];
                                }
                                return v;
                            });
                        if (pscript.actions.includes("move_top")) {
                            text = out + "\n" + text;
                        } else {
                            text = text + "\n" + out;
                        }
                    }
                }
            } else {
                text = text.replace(reg, outScript);
            }
        } catch (error) {
            console.error(error);
        }
    }
    return text;
}
