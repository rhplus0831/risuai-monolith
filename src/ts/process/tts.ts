import { normalizeOpenAITTSBaseURL, resolveOpenAITTSTarget } from "../../../shared/auxTargets.ts";
import { auxSecretSet } from "../storage/auxSecrets";
import { withoutHiddenCalls } from "../../../shared/cbs/comments.ts";
import { LLM_CALLBACK_TIMEOUT_MS } from "../../../shared/llm/request.ts";
import { visibleResponseText } from "../../../shared/llm/responseChecks.ts";
import { type ClientCharacter, selectedCharacter } from "../storage/characterStore.svelte";
import { settings } from "../storage/settingsViews.svelte";
import { auxFetch, auxFetchJson } from "../network/auxFetch";
import { isSecretSet } from "../storage/llmSecrets.svelte";
import { alertError } from "../alert";
import { type character } from "../storage/database.svelte";
import { runTranslator, translateVox } from "../translator/translator";
import { globalFetch, loadAsset } from "../globalApi.svelte";
import { assetContentHash } from "../storage/assetClient";
import { language } from "src/lang";
import { runVITS } from "./transformers";
import {
    getTTSPreprocessors,
    getTTSPostprocessors,
    runHookPipeline,
    type BeforeTTSContext,
    type BeforeTTSResult,
    type AfterTTSContext,
    type AfterTTSResult,
} from "./ttsHooks";

/**
 * Character TTS, dispatched by the literal `character.ttsMode` values. Each `sayTTS` run
 * registers its own AbortController in `activeSpeechControllers`. Identical buffered synthesis
 * shares a provider controller until its last waiter leaves; completed raw bytes use a bounded LRU.
 * HTTP requests receive that controller as `signal` for fetch/auxFetch and `abortSignal` for globalFetch.
 * `src/ts/globalApi.svelte.ts` returns `ok: false` on abort rather than throwing, so the
 * provider branches check cancellation after requests and body reads before alerts or
 * further work. Translation and the unabortable `loadAsset` and `runVITS` awaits also
 * have cancellation checks; an aborted run ends without a TTS alert.
 *
 * Each run captures the Stop generation at entry and carries it in `TTSPlaybackContext`,
 * so work finishing after `stopTTS` cannot start playback. Preprocessors run before the
 * provider request; audio postprocessors run in playback before decoding. Web Speech
 * and VITS bypass audio postprocessors, but still receive preprocessed text.
 */

type SpeechPlayback = { source: AudioBufferSourceNode; context: AudioContext };
type TTSPlaybackContext = { ttsMode: string; characterId: string; generation: number; signal?: AbortSignal };
const activeSpeech = new Set<SpeechPlayback>();
/** Contexts still decoding: Stop closes them too, so none stays open after it. */
const pendingContexts = new Set<AudioContext>();
const activeSpeechControllers = new Set<AbortController>();
let stopGeneration = 0;

type SynthesizedAudio = { bytes: Uint8Array; mimeType: string };
type SynthesisCharacter = Pick<
    ClientCharacter,
    | "chaId"
    | "ttsMode"
    | "ttsSpeech"
    | "oaiVoice"
    | "oaiTTSConfig"
    | "voicevoxConfig"
    | "naittsConfig"
    | "hfTTS"
    | "gptSoVitsConfig"
    | "fishSpeechConfig"
>;
type PendingAudio<T> = { controller: AbortController; promise: Promise<T>; waiters: number };
const synthesisCache = new Map<string, SynthesizedAudio>();
const synthesisInFlight = new Map<string, PendingAudio<SynthesizedAudio | undefined>>();
const referenceInFlight = new Map<string, PendingAudio<string>>();
/** Keep one verified GPT-SoVITS clip, bounded by its size before base64 encoding. */
const MAX_REFERENCE_BYTES = 4 * 1024 * 1024;
let lastReference: { assetId: string; encoded: string } | undefined;
const MAX_SYNTHESIS_ENTRIES = 32;
const MAX_SYNTHESIS_BYTES = 32 * 1024 * 1024;
let synthesisBytes = 0;
let synthesisCacheGeneration = 0;

/** Clear stored audio without cancelling listeners or allowing older synthesis to refill the cache. */
export function clearTTSCache() {
    synthesisCache.clear();
    lastReference = undefined;
    referenceInFlight.clear();
    synthesisBytes = 0;
    synthesisCacheGeneration++;
}

function rawAudio(data: Uint8Array | ArrayBuffer, mimeType: string): SynthesizedAudio {
    const bytes = data instanceof Uint8Array ? data.slice() : new Uint8Array(data).slice();
    return { bytes, mimeType };
}

/** Endpoint credentials are excluded just like the provider's authorization headers. */
function cacheEndpoint(endpoint: string): string {
    try {
        const url = new URL(endpoint);
        url.username = "";
        url.password = "";
        for (const key of [...url.searchParams.keys()]) {
            if (/key|token|secret|auth|password|signature/i.test(key)) url.searchParams.delete(key);
        }
        return url.toString();
    } catch {
        return endpoint;
    }
}

function huggingFaceTTSUrl(model: string): string {
    return `https://router.huggingface.co/hf-inference/models/${model.trim().replace(/\/+$/, "")}`;
}

function synthesisCacheKey(
    character: SynthesisCharacter,
    text: string,
    voicevoxUrl: string,
    translates: boolean,
): string | undefined {
    const key = (endpoint: string, ...parameters: unknown[]) =>
        JSON.stringify([character.ttsMode, text, cacheEndpoint(endpoint), ...parameters]);
    switch (character.ttsMode) {
        case "elevenlab":
            return key(
                `https://api.elevenlabs.io/v1/text-to-speech/${character.ttsSpeech}`,
                character.ttsSpeech,
                "eleven_multilingual_v2",
            );
        case "VOICEVOX": {
            const cfg = character.voicevoxConfig;
            return key(
                voicevoxUrl.replace(/\/+$/, "") + "/synthesis",
                character.ttsSpeech,
                cfg?.SPEED_SCALE,
                cfg?.PITCH_SCALE,
                cfg?.VOLUME_SCALE,
                cfg?.INTONATION_SCALE,
                translates,
            );
        }
        case "openai": {
            const cfg = character.oaiTTSConfig?.enabled ? character.oaiTTSConfig : null;
            return key(
                resolveOpenAITTSTarget(cfg?.baseURL),
                cfg?.model || "tts-1",
                cfg?.voice || character.oaiVoice || "alloy",
                cfg?.format || "mp3",
            );
        }
        case "novelai":
            return key(
                "https://api.novelai.net/ai/generate-voice",
                -1,
                character.naittsConfig.voice,
                false,
                character.naittsConfig.version,
            );
        case "huggingface":
            return key(huggingFaceTTSUrl(character.hfTTS.model), character.hfTTS.language, translates);
        case "gptsovits": {
            const cfg = character.gptSoVitsConfig;
            return key(
                `${cfg.url}/tts`,
                cfg.text_lang,
                cfg.ref_audio_data.assetId,
                cfg.ref_audio_data.fileName,
                cfg.ref_audio_path,
                cfg.use_auto_path,
                cfg.use_prompt,
                cfg.use_prompt ? cfg.prompt : undefined,
                cfg.prompt_lang,
                cfg.top_p,
                cfg.temperature,
                cfg.speed,
                cfg.top_k,
                cfg.text_split_method,
                cfg.use_long_audio,
                true,
                "audio/wav",
            );
        }
        case "fishspeech":
            return key(
                "https://api.fish.audio/v1/tts",
                character.fishSpeechConfig.model._id,
                character.fishSpeechConfig.chunk_length,
                character.fishSpeechConfig.normalize,
                "mp3",
                192,
            );
    }
}

function sharedSynthesis(
    key: string,
    signal: AbortSignal,
    synthesize: (signal: AbortSignal) => Promise<SynthesizedAudio | undefined>,
): Promise<SynthesizedAudio | undefined> {
    if (signal.aborted) return Promise.reject(signal.reason);
    const cached = synthesisCache.get(key);
    if (cached) {
        synthesisCache.delete(key);
        synthesisCache.set(key, cached);
        return Promise.resolve(cached);
    }
    return sharedRequest(synthesisInFlight, key, signal, (providerSignal) => {
        const cacheGeneration = synthesisCacheGeneration;
        return Promise.resolve()
            .then(() => synthesize(providerSignal))
            .then((audio) => {
                providerSignal.throwIfAborted();
                if (
                    cacheGeneration === synthesisCacheGeneration &&
                    audio &&
                    audio.bytes.byteLength > 0 &&
                    audio.bytes.byteLength <= MAX_SYNTHESIS_BYTES
                ) {
                    const previous = synthesisCache.get(key);
                    if (previous) {
                        synthesisBytes -= previous.bytes.byteLength;
                        synthesisCache.delete(key);
                    }
                    synthesisCache.set(key, audio);
                    synthesisBytes += audio.bytes.byteLength;
                    while (synthesisCache.size > MAX_SYNTHESIS_ENTRIES || synthesisBytes > MAX_SYNTHESIS_BYTES) {
                        const oldest = synthesisCache.keys().next().value!;
                        synthesisBytes -= synthesisCache.get(oldest)!.bytes.byteLength;
                        synthesisCache.delete(oldest);
                    }
                }
                return audio;
            });
    });
}

/** Distinct lines can use one clip. A mutable or unverified asset is never retained. */
function sovitsReference(assetId: string, signal: AbortSignal): Promise<string> {
    if (lastReference && lastReference.assetId === assetId) return Promise.resolve(lastReference.encoded);
    const hash = assetContentHash(assetId);
    const read = async (readSignal: AbortSignal) => {
        const generation = synthesisCacheGeneration;
        const audio = await loadAsset(assetId);
        readSignal.throwIfAborted();
        if (!audio?.byteLength) return "";
        const bytes = Buffer.from(audio);
        const encoded = bytes.toString("base64");
        if (hash && bytes.length <= MAX_REFERENCE_BYTES) {
            // Content names alone are not proof. If hashing is unavailable, use the clip just once.
            const digest = await globalThis.crypto?.subtle?.digest("SHA-256", bytes).catch(() => null);
            readSignal.throwIfAborted();
            if (generation === synthesisCacheGeneration && digest && Buffer.from(digest).toString("hex") === hash) {
                lastReference = { assetId, encoded };
            }
        }
        return encoded;
    };
    return hash ? sharedRequest(referenceInFlight, assetId, signal, read) : read(signal);
}

/** Abort shared work only when its last waiter leaves. A pending loadAsset then discards its result. */
function sharedRequest<T>(
    pending: Map<string, PendingAudio<T>>,
    key: string,
    signal: AbortSignal,
    start: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
    let shared = pending.get(key);
    if (!shared) {
        const controller = new AbortController();
        const promise = start(controller.signal);
        shared = { controller, promise, waiters: 0 };
        pending.set(key, shared);
        const current = shared;
        const clean = () => {
            if (pending.get(key) === current) pending.delete(key);
        };
        void promise.then(clean, clean);
    }
    const current = shared;
    current.waiters++;
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = () => {
            if (settled) return false;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            current.waiters--;
            return true;
        };
        const onAbort = () => {
            if (!finish()) return;
            reject(signal.reason);
            if (current.waiters === 0) {
                if (pending.get(key) === current) pending.delete(key);
                current.controller.abort(signal.reason);
            }
        };
        signal.addEventListener("abort", onAbort, { once: true });
        void current.promise.then(
            (audio) => {
                if (finish()) resolve(audio);
            },
            (error) => {
                if (finish()) reject(error);
            },
        );
        if (signal.aborted) onAbort();
    });
}

/** Waits before retrying, releasing the timer and listener on completion or cancellation. */
function retryDelay(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const cleanup = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
        };
        const onAbort = () => {
            cleanup();
            reject(signal.reason);
        };
        const timer = setTimeout(() => {
            cleanup();
            resolve();
        }, ms);
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

function closePending(context: AudioContext) {
    if (!pendingContexts.delete(context)) return;
    void context.close().catch(() => {});
}

function retireSpeech(playback: SpeechPlayback) {
    if (!activeSpeech.delete(playback)) return;
    playback.source.onended = null;
    void playback.context.close().catch(() => {});
}

/** OpenAI's pcm format has no file header for decodeAudioData. */
function decodeOpenAIPcm(context: AudioContext, audio: ArrayBuffer): AudioBuffer {
    const samples = new DataView(audio);
    const buffer = context.createBuffer(1, Math.floor(samples.byteLength / 2), 24000);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < channel.length; i++) {
        channel[i] = samples.getInt16(i * 2, true) / 32768;
    }
    return buffer;
}

/**
 * Both buffered playback paths share cancellation and context cleanup. `playAudio`,
 * the GPT-SoVITS gain path, and VITS all arrive here with their final bytes. VITS's
 * `runVITS` in `src/ts/process/transformers.ts` only synthesizes WAV bytes; no audio
 * hooks run on those bytes.
 *
 * The captured generation is checked before decoding and before starting a source.
 * Each playing source/context enters `activeSpeech` and is retired on `ended`.
 * A cancelled or failed decode closes its unused context; rejection after Stop closed
 * the decoding context is suppressed so cancellation produces no alert.
 */
async function playProcessedAudio(audio: ArrayBuffer, ctx: TTSPlaybackContext, mimeType?: string, volume = 1) {
    if (ctx.generation !== stopGeneration || ctx.signal?.aborted) return;
    const context = new AudioContext();
    pendingContexts.add(context);
    try {
        const decoded =
            ctx.ttsMode === "openai" && mimeType === "audio/pcm"
                ? decodeOpenAIPcm(context, audio)
                : await context.decodeAudioData(audio);
        const source = context.createBufferSource();
        source.buffer = decoded;
        if (volume !== 1) {
            const gain = context.createGain();
            gain.gain.value = volume;
            source.connect(gain);
            gain.connect(context.destination);
        } else {
            source.connect(context.destination);
        }
        // Stop may have run during a fetch, hook, or decode belonging to this speech.
        if (ctx.generation !== stopGeneration || ctx.signal?.aborted) {
            closePending(context);
            return;
        }
        const playback = { source, context };
        source.onended = () => retireSpeech(playback);
        source.start();
        pendingContexts.delete(context);
        activeSpeech.add(playback);
    } catch (error) {
        closePending(context);
        // Stop closes a decoding context, which may reject the decode.
        if (ctx.generation !== stopGeneration || ctx.signal?.aborted) return;
        throw error;
    }
}

/**
 * Run every registered TTS postprocessor hook against the audio bytes, honoring
 * replacement audio / mimeType / skip semantics. Before each hook invocation a
 * fresh slice of the current base audio is handed to the hook as its disposable
 * copy — the plugin sandbox postMessage layer transfers that buffer into the
 * iframe and neuters it on the host side, so reusing a single slice across
 * multiple hooks would leave all hooks after the first with a detached buffer.
 *
 * Returns the final audio bytes (possibly replaced by a hook), the final
 * mimeType, and whether a hook requested a skip. Hooks run sequentially; a thrown
 * error or a timeout at the shared callback allowance is logged and the next hook runs.
 * Timed-out hooks may finish, but their results are ignored.
 */
async function runPostprocessorPipeline(
    audio: ArrayBuffer,
    mimeType: string,
    ctx: { ttsMode: string; characterId: string },
): Promise<{ audio: ArrayBuffer; mimeType: string; skip: boolean }> {
    const hooks = getTTSPostprocessors();
    if (hooks.length === 0) return { audio, mimeType, skip: false };

    let currentAudio = audio;
    let currentMime = mimeType;

    for (const hook of hooks) {
        const disposable = currentAudio.slice(0); // fresh clone per hook
        let result: AfterTTSResult | void;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            result = await Promise.race([
                Promise.resolve().then(() =>
                    hook({
                        audio: disposable,
                        mimeType: currentMime,
                        ttsMode: ctx.ttsMode,
                        characterId: ctx.characterId,
                    }),
                ),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error("TTS hook timed out")), LLM_CALLBACK_TIMEOUT_MS);
                }),
            ]);
        } catch (err) {
            console.error("[TTS postprocessor] threw, continuing with next hook:", err);
            continue;
        } finally {
            clearTimeout(timer);
        }

        if (!result) continue;
        if (result.skip) return { audio: currentAudio, mimeType: currentMime, skip: true };
        if (result.audio && result.audio.byteLength > 0) currentAudio = result.audio;
        if (typeof result.mimeType === "string" && result.mimeType) currentMime = result.mimeType;
    }

    return { audio: currentAudio, mimeType: currentMime, skip: false };
}

async function playAudio(audio: ArrayBuffer, mimeType: string, ctx: TTSPlaybackContext): Promise<void> {
    const processed = await runPostprocessorPipeline(audio, mimeType, ctx);
    if (processed.skip) return;

    await playProcessedAudio(processed.audio, ctx, processed.mimeType);
}

/**
 * Speaks through webspeech, elevenlab, VOICEVOX, openai, novelai, huggingface, vits,
 * gptsovits, or fishspeech, selected by `character.ttsMode`; null uses the selected
 * non-group character. Hooks use the shared callback timeout and ignore late results.
 *
 * VOICEVOX and Hugging Face pass the shared synthesis signal to their translators in
 * `src/ts/translator/translator.ts`, suppressing translator alerts after synthesis is cancelled.
 * Cancelling one run releases its wait and aborts synthesis if it was the last waiter.
 * When `character.hfTTS.language !== "en"`, Hugging Face uses `runTranslator` to translate
 * from English into the voice language once and reuses the result for retries.
 * With Translator Language set to Disabled both speak the text as it is.
 * A JSON 503 with a usable `estimated_time` waits with `retryDelay` on the same signal
 * before retrying. Any other 503, like any other status of 400 or above, alerts the
 * HTTP error with the response body.
 * GPT-SoVITS with non-default gain runs `runPostprocessorPipeline` explicitly before
 * `playProcessedAudio`, preserving audio hooks while adding its GainNode.
 */
export async function sayTTS(character: ClientCharacter, text: string, abortSignal?: AbortSignal) {
    const generation = stopGeneration;
    const controller = new AbortController();
    const signal = controller.signal;
    activeSpeechControllers.add(controller);
    const onAbort = () => controller.abort(abortSignal?.reason);
    abortSignal?.addEventListener("abort", onAbort, { once: true });
    if (abortSignal?.aborted) onAbort();
    try {
        signal.throwIfAborted();
        if (!character) {
            const selected = selectedCharacter();
            if (!selected || selected.type === "group") return;
            character = selected;
        }

        if (!text) {
            return;
        }

        // Only the visible reply: reasoning may hold quotes of its own, and paid voices charge for it.
        text = withoutHiddenCalls(visibleResponseText(text)).replace(/\*/g, "");

        if (character.ttsReadOnlyQuoted) {
            const matches = text.match(/["「](.*?)["」]/g);
            if (matches && matches.length > 0) {
                text = matches.map((match) => match.slice(1, -1)).join("");
            } else {
                text = "";
            }
        }

        const beforeResult = await runHookPipeline<BeforeTTSContext, BeforeTTSResult>(
            getTTSPreprocessors(),
            {
                text,
                ttsMode: character.ttsMode ?? "",
                characterId: character.chaId,
            },
            LLM_CALLBACK_TIMEOUT_MS,
        );
        if (beforeResult.skip || generation !== stopGeneration || signal.aborted) {
            return;
        }
        text = beforeResult.ctx.text;
        if (!text.trim()) return;
        const hookCtx = { ttsMode: character.ttsMode ?? "", characterId: character.chaId, generation, signal };

        if (character.ttsMode === "webspeech") {
            if (speechSynthesis && SpeechSynthesisUtterance) {
                const utterThis = new SpeechSynthesisUtterance(text);
                const voices = speechSynthesis.getVoices();
                let voiceIndex = 0;
                for (let i = 0; i < voices.length; i++) {
                    if (voices[i].name === character.ttsSpeech) {
                        voiceIndex = i;
                    }
                }
                utterThis.voice = voices[voiceIndex];
                const speak = speechSynthesis.speak(utterThis);
            }
            return;
        }
        if (character.ttsMode === "vits") {
            const audio = await runVITS(text, character.vits);
            signal.throwIfAborted();
            if (audio) await playProcessedAudio(new Uint8Array(audio).slice().buffer, hookCtx);
            return;
        }
        // Capture synthesis parameters before any provider await; credentials never enter the key.
        const synthesisCharacter: SynthesisCharacter = JSON.parse(
            JSON.stringify({
                ttsMode: character.ttsMode,
                ttsSpeech: character.ttsSpeech,
                oaiVoice: character.oaiVoice,
                chaId: character.chaId,
                oaiTTSConfig: character.oaiTTSConfig,
                voicevoxConfig: character.voicevoxConfig,
                naittsConfig: character.naittsConfig,
                hfTTS: character.hfTTS,
                gptSoVitsConfig: character.gptSoVitsConfig,
                fishSpeechConfig: character.fishSpeechConfig,
            }),
        );
        const voicevoxUrl = settings.memoryTranslateMedia.voicevoxUrl ?? "";
        // Disabled keeps a stored translator type (Google by default), which must not receive the text then.
        const translates = settings.memoryTranslateMedia.translator !== "";
        const key = synthesisCacheKey(synthesisCharacter, text, voicevoxUrl, translates);
        if (key === undefined) return;
        const audio = await sharedSynthesis(key, signal, (providerSignal) =>
            synthesize(synthesisCharacter, text, voicevoxUrl, translates, providerSignal),
        );
        signal.throwIfAborted();
        if (!audio) return;
        const volume =
            synthesisCharacter.ttsMode === "gptsovits" ? synthesisCharacter.gptSoVitsConfig.volume : undefined;
        if (volume !== undefined && volume !== 1) {
            const processed = await runPostprocessorPipeline(audio.bytes.slice().buffer, audio.mimeType, hookCtx);
            if (!processed.skip) await playProcessedAudio(processed.audio, hookCtx, processed.mimeType, volume);
        } else {
            await playAudio(audio.bytes.slice().buffer, audio.mimeType, hookCtx);
        }
    } catch (error) {
        if (signal.aborted) return;
        alertError(`TTS Error: ${error}`);
    } finally {
        abortSignal?.removeEventListener("abort", onAbort);
        activeSpeechControllers.delete(controller);
    }
}

/** Buffers auxiliary audio like globalFetch, including transport and body-read failures. */
async function fetchAuxiliaryAudio(op: string, url: string, init: Parameters<typeof auxFetch>[2]) {
    try {
        const response = await auxFetch(op, url, init);
        const data = new Uint8Array(await response.arrayBuffer());
        init.signal?.throwIfAborted();
        return {
            ok: response.ok,
            status: response.status,
            data,
            headers: { "content-type": response.headers.get("content-type") },
        };
    } catch (error) {
        init.signal?.throwIfAborted();
        return { ok: false, status: 400, data: new TextEncoder().encode(`${error}`), headers: {} };
    }
}

/** A failed raw response's text: its bytes, or the message string `globalFetch` gives when the request itself failed. */
function failureText(data: string | Uint8Array): string {
    return typeof data === "string" ? data : new TextDecoder().decode(data);
}

/** Buffered providers synthesize raw bytes; every caller applies its own playback hooks later. */
async function synthesize(
    character: SynthesisCharacter,
    text: string,
    voicevoxUrl: string,
    translates: boolean,
    signal: AbortSignal,
): Promise<SynthesizedAudio | undefined> {
    signal.throwIfAborted();
    switch (character.ttsMode) {
        case "elevenlab": {
            const url = `https://api.elevenlabs.io/v1/text-to-speech/${character.ttsSpeech}`;
            const body = { text: text, model_id: "eleven_multilingual_v2" };
            const headers = { "Content-Type": "application/json" };
            const da = auxSecretSet("elevenLabKey")
                ? await fetchAuxiliaryAudio("elevenlabs-tts", url, { signal, method: "POST", body, headers })
                : await globalFetch(url, { abortSignal: signal, method: "POST", body, headers, rawResponse: true });
            signal.throwIfAborted();
            if (da.ok) {
                const mimeType = da.headers["content-type"] || "audio/mpeg";
                return rawAudio(da.data, mimeType);
            } else {
                alertError(Buffer.from(da.data).toString());
            }
            break;
        }
        case "VOICEVOX": {
            const jpText = translates ? await translateVox(text, signal) : text;
            signal.throwIfAborted();
            const base = voicevoxUrl.replace(/\/+$/, "");
            const queryUrl = new URL(base + "/audio_query");
            queryUrl.searchParams.set("text", jpText);
            queryUrl.searchParams.set("speaker", String(character.ttsSpeech));
            const query = await fetch(queryUrl, {
                signal,
                method: "POST",
                headers: { "Content-Type": "application/json" },
            });
            signal.throwIfAborted();
            if (query.status == 200) {
                const queryJson = await query.json();
                signal.throwIfAborted();
                const bodyData = {
                    accent_phrases: queryJson.accent_phrases,
                    speedScale: character.voicevoxConfig.SPEED_SCALE,
                    pitchScale: character.voicevoxConfig.PITCH_SCALE,
                    volumeScale: character.voicevoxConfig.VOLUME_SCALE,
                    intonationScale: character.voicevoxConfig.INTONATION_SCALE,
                    prePhonemeLength: queryJson.prePhonemeLength,
                    postPhonemeLength: queryJson.postPhonemeLength,
                    outputSamplingRate: queryJson.outputSamplingRate,
                    outputStereo: queryJson.outputStereo,
                    kana: queryJson.kana,
                };
                const synthesisUrl = new URL(base + "/synthesis");
                synthesisUrl.searchParams.set("speaker", String(character.ttsSpeech));
                const getVoice = await fetch(synthesisUrl, {
                    signal,
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(bodyData),
                });
                signal.throwIfAborted();
                if (getVoice.status == 200 && getVoice.headers.get("content-type") === "audio/wav") {
                    const buffer = await getVoice.arrayBuffer();
                    signal.throwIfAborted();
                    return rawAudio(buffer, "audio/wav");
                }
            }
            break;
        }
        case "openai": {
            const cfg = character.oaiTTSConfig?.enabled ? character.oaiTTSConfig : null;
            const baseURL = normalizeOpenAITTSBaseURL(cfg?.baseURL);
            const bound = typeof cfg?.credentialId === "string" && cfg.credentialId.length > 0;
            const official = baseURL === "https://api.openai.com/v1";
            const storedKey = isSecretSet({ kind: "flat", field: "openAIKey" });
            const model = cfg?.model || "tts-1";
            const voice = cfg?.voice || character.oaiVoice || "alloy";
            const format = cfg?.format || "mp3";
            const body = {
                model,
                input: text,
                voice,
                response_format: format,
            };

            let res: { ok: boolean; data: any };
            if (bound || (official && storedKey)) {
                const response = await auxFetch(
                    bound ? "openai-tts-character" : "openai-tts",
                    resolveOpenAITTSTarget(cfg?.baseURL),
                    {
                        ...(bound ? { characterId: character.chaId } : {}),
                        signal,
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body,
                    },
                );
                res = { ok: response.ok, data: new Uint8Array(await response.arrayBuffer()) };
            } else if (!official && storedKey) {
                alertError(language.ttsCustomUrlNeedsKey);
                break;
            } else {
                res = await globalFetch(resolveOpenAITTSTarget(cfg?.baseURL), {
                    abortSignal: signal,
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body,
                    rawResponse: true,
                });
            }
            signal.throwIfAborted();
            const dat = res.data;

            if (res.ok) {
                const mimeType =
                    {
                        mp3: "audio/mpeg",
                        opus: "audio/ogg",
                        aac: "audio/aac",
                        flac: "audio/flac",
                        wav: "audio/wav",
                        pcm: "audio/pcm",
                    }[format] ?? "audio/mpeg";
                return rawAudio(new Uint8Array(Buffer.from(dat)), mimeType);
            } else {
                if (dat.error && dat.error.message) {
                    alertError(language.errors.httpError + `${dat.error.message}`);
                } else {
                    alertError(language.errors.httpError + `${Buffer.from(res.data).toString()}`);
                }
            }
            break;
        }
        case "novelai": {
            const encodedText = encodeURIComponent(text);
            const encodedSeed = encodeURIComponent(character.naittsConfig.voice);

            const url = `https://api.novelai.net/ai/generate-voice?text=${encodedText}&voice=-1&seed=${encodedSeed}&opus=false&version=${character.naittsConfig.version}`;

            const response = auxSecretSet("NAIApiKey")
                ? await fetchAuxiliaryAudio("novelai-tts", url, { signal, method: "GET" })
                : await globalFetch(url, { abortSignal: signal, method: "GET", rawResponse: true });
            signal.throwIfAborted();

            if (response.ok) {
                return rawAudio(response.data, "audio/wav");
            } else {
                alertError("Error fetching or decoding audio data");
            }
            break;
        }
        case "huggingface": {
            signal.throwIfAborted();
            if (translates && character.hfTTS.language !== "en") {
                text = await runTranslator(text, true, "en", character.hfTTS.language, { signal });
            }
            while (true) {
                signal.throwIfAborted();
                const url = huggingFaceTTSUrl(character.hfTTS.model);
                const body = { inputs: text };
                const headers = { "Content-Type": "application/json" };
                const response = auxSecretSet("huggingfaceKey")
                    ? await fetchAuxiliaryAudio("huggingface-tts", url, { signal, method: "POST", body, headers })
                    : await globalFetch(url, { abortSignal: signal, method: "POST", body, headers, rawResponse: true });
                signal.throwIfAborted();

                if (response.status >= 400) {
                    const body = Buffer.from(response.data).toString();
                    const mediaType = response.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase();
                    if (response.status === 503 && mediaType === "application/json") {
                        let estimate: unknown;
                        try {
                            estimate = JSON.parse(body)?.estimated_time;
                        } catch {
                            // A malformed JSON body can still contain the provider's error.
                        }
                        if (typeof estimate === "number" || typeof estimate === "string") {
                            const delay = Number(estimate) * 1000;
                            if (delay > 0 && delay <= 2 ** 31 - 1) {
                                await retryDelay(delay, signal);
                                continue;
                            }
                        }
                    }
                    alertError(language.errors.httpError + body);
                    return;
                } else if (response.status === 200) {
                    const mimeType = response.headers["content-type"] || "audio/wav";
                    return rawAudio(response.data, mimeType);
                } else {
                    alertError("Error fetching or decoding audio data");
                }
                return;
            }
        }
        case "gptsovits": {
            const base64Audio = await sovitsReference(character.gptSoVitsConfig.ref_audio_data.assetId, signal);
            signal.throwIfAborted();

            const body = {
                text: text,
                text_lang: character.gptSoVitsConfig.text_lang,
                ref_audio_path: undefined,
                ref_audio_name: character.gptSoVitsConfig.ref_audio_data.fileName,
                ref_audio_data: base64Audio,
                prompt_text: undefined,
                prompt_lang: character.gptSoVitsConfig.prompt_lang,
                top_p: character.gptSoVitsConfig.top_p,
                temperature: character.gptSoVitsConfig.temperature,
                speed_factor: character.gptSoVitsConfig.speed,
                top_k: character.gptSoVitsConfig.top_k,
                text_split_method: character.gptSoVitsConfig.text_split_method,
                parallel_infer: true,
                // media_type: character.gptSoVitsConfig.ref_audio_data.fileName.split('.')[1],
                ref_free: character.gptSoVitsConfig.use_long_audio || !character.gptSoVitsConfig.use_prompt,
            };

            if (character.gptSoVitsConfig.use_prompt) {
                body.prompt_text = character.gptSoVitsConfig.prompt;
            }

            if (character.gptSoVitsConfig.use_auto_path) {
                const path = await globalFetch(`${character.gptSoVitsConfig.url}/get_path`, {
                    abortSignal: signal,
                    method: "GET",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    rawResponse: false,
                    plainFetchDeforce: true,
                });
                signal.throwIfAborted();
                if (path.ok) {
                    body.ref_audio_path =
                        path.data.message + "/public/audio/" + character.gptSoVitsConfig.ref_audio_data.fileName;
                } else {
                    throw new Error("Failed to Auto get path");
                }
            } else {
                body.ref_audio_path =
                    character.gptSoVitsConfig.ref_audio_path +
                    "/public/audio/" +
                    character.gptSoVitsConfig.ref_audio_data.fileName;
            }

            const response = await globalFetch(`${character.gptSoVitsConfig.url}/tts`, {
                abortSignal: signal,
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                },
                body: body,
                rawResponse: true,
            });
            signal.throwIfAborted();

            if (response.ok) {
                return rawAudio(response.data, "audio/wav");
            } else {
                throw new Error(failureText(response.data));
            }
            break;
        }
        case "fishspeech": {
            if (character.fishSpeechConfig.model._id === "") {
                throw new Error("FishSpeech Model is not selected");
            }

            const body = {
                text: text,
                reference_id: character.fishSpeechConfig.model._id,
                chunk_length: character.fishSpeechConfig.chunk_length,
                normalize: character.fishSpeechConfig.normalize,
                format: "mp3",
                mp3_bitrate: 192,
            };

            const url = "https://api.fish.audio/v1/tts";
            const headers = { "Content-Type": "application/json" };
            const response = auxSecretSet("fishSpeechKey")
                ? await fetchAuxiliaryAudio("fishspeech-tts", url, { signal, method: "POST", headers, body })
                : await globalFetch(url, { abortSignal: signal, method: "POST", headers, body, rawResponse: true });
            signal.throwIfAborted();

            if (response.ok) {
                return rawAudio(response.data, "audio/mpeg");
            } else {
                throw new Error(failureText(response.data));
            }
            break;
        }
    }
}

/** OpenAI voice ids for the voice picker in `src/lib/SideBars/CharConfig.svelte`. */
export const oaiVoices = ["alloy", "echo", "fable", "onyx", "nova", "shimmer"];

/**
 * Advances the playback generation and aborts every registered speech run, including
 * pending provider requests and Hugging Face retry waits; this does not cancel the
 * provider's remote job. Stops and retires every `activeSpeech` source, closes their
 * contexts and all still-decoding `pendingContexts`, then cancels Web Speech.
 */
export function stopTTS() {
    stopGeneration++;
    for (const controller of activeSpeechControllers) controller.abort();
    activeSpeechControllers.clear();
    for (const playback of activeSpeech) {
        try {
            playback.source.stop();
        } catch {
            // A source that already ended still needs its context retired.
        }
        retireSpeech(playback);
    }
    for (const context of pendingContexts) closePending(context);
    if (speechSynthesis && SpeechSynthesisUtterance) {
        speechSynthesis.cancel();
    }
}

/** Returns browser voice names for `src/lib/SideBars/CharConfig.svelte`. */
export function getWebSpeechTTSVoices() {
    return speechSynthesis.getVoices().map((v) => {
        return v.name;
    });
}

/** Returns ElevenLabs voice records for `src/lib/SideBars/CharConfig.svelte`. */
export async function getElevenTTSVoices() {
    try {
        const url = "https://api.elevenlabs.io/v1/voices";
        const res = auxSecretSet("elevenLabKey")
            ? await auxFetchJson("elevenlabs-voices", url, { method: "GET" })
            : await globalFetch(url, { method: "GET" });
        if (!res.ok) {
            console.error("ElevenLabs voices:", res.status, res.data);
            return [];
        }
        return res.data.voices;
    } catch (error) {
        console.error("ElevenLabs voices:", error);
        return [];
    }
}

/**
 * Returns VOICEVOX speakers with JSON style lists and a None entry for `src/lib/SideBars/CharConfig.svelte`,
 * or an empty list when they cannot be loaded.
 */
export async function getVOICEVOXVoices() {
    try {
        const base = settings.memoryTranslateMedia.voicevoxUrl.replace(/\/+$/, "");
        const speakerData = await fetch(new URL(base + "/speakers"));
        if (!speakerData.ok) {
            console.error("VOICEVOX voices:", speakerData.status);
            return [];
        }
        const speakerList = await speakerData.json();
        const speakersInfo = speakerList.map((speaker) => {
            const styles = speaker.styles.map((style) => {
                return { name: style.name, id: `${style.id}` };
            });
            return { name: speaker.name, list: JSON.stringify(styles) };
        });
        speakersInfo.unshift({ name: "None", list: null });
        return speakersInfo;
    } catch (error) {
        console.error("VOICEVOX voices:", error);
        return [];
    }
}

/** Returns built-in NovelAI voice seeds grouped by gender for `src/lib/SideBars/CharConfig.svelte`. */
export function getNovelAIVoices() {
    return [
        {
            gender: "UNISEX",
            voices: ["Anananan"],
        },
        {
            gender: "FEMALE",
            voices: ["Aini", "Orea", "Claea", "Lim", "Aurae", "Naia"],
        },
        {
            gender: "MALE",
            voices: ["Aulon", "Elei", "Ogma", "Raid", "Pega", "Lam"],
        },
    ];
}
