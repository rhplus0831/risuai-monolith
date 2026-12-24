// @vitest-environment happy-dom

import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ClientCharacter } from "../storage/characterStore.svelte";
import { LLM_CALLBACK_TIMEOUT_MS } from "../../../shared/llm/request.ts";

const deps = vi.hoisted(() => ({
    fetch: vi.fn(),
    globalFetch: vi.fn(),
    loadAsset: vi.fn<typeof import("../globalApi.svelte").loadAsset>(),
    auxFetch: vi.fn(),
    isSecretSet: vi.fn((_path: { field: string }) => false),
    // The stored auxiliary keys' masked status: the tab's mirror never holds the key itself.
    auxSecretsSet: new Set(["elevenLabKey"]),
    translateVox: vi.fn(),
    alert: vi.fn(),
    settings: {
        memoryTranslateMedia: { voicevoxUrl: "https://voicevox.test/" },
        secrets: { elevenLabKey: "" },
    },
}));
vi.mock("../storage/settingsViews.svelte", () => ({ settings: deps.settings }));
vi.mock("../storage/characterStore.svelte", () => ({ selectedCharacter: () => null }));
vi.mock("../storage/database.svelte", () => ({}));
vi.mock("../network/auxFetch", () => ({ auxFetch: deps.auxFetch }));
vi.mock("../storage/llmSecrets.svelte", () => ({
    isSecretSet: (path: { field: string }, kind?: string) =>
        kind === "secrets" ? deps.auxSecretsSet.has(path.field) : deps.isSecretSet(path),
}));
vi.mock("../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: deps.alert,
    }),
);
vi.mock("../translator/translator", () => ({ runTranslator: vi.fn(), translateVox: deps.translateVox }));
vi.mock("../globalApi.svelte", async () =>
    (await import("../tests/globalApiMock")).createGlobalApiMock({
        globalFetch: deps.globalFetch,
        loadAsset: deps.loadAsset,
    }),
);
vi.mock("../util", () => ({ sleep: vi.fn() }));
vi.mock("./transformers", () => ({ runVITS: vi.fn() }));
vi.mock("src/lang", () => ({ language: { errors: { httpError: "HTTP error: " } } }));

import { clearTTSCache, sayTTS, stopTTS } from "./tts";
import { runVITS } from "./transformers";
import { runTranslator } from "../translator/translator";
import {
    registerTTSPreprocessor,
    unregisterTTSPreprocessor,
    registerTTSPostprocessor,
    unregisterTTSPostprocessor,
    type BeforeTTSContext,
    type BeforeTTSResult,
    type AfterTTSContext,
    type AfterTTSResult,
    type TTSHookFn,
} from "./ttsHooks";

const originalGlobals = new Map(
    ["fetch", "AudioContext", "speechSynthesis", "SpeechSynthesisUtterance"].map((key) => [
        key,
        Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
);

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}
class Source {
    buffer: unknown = null;
    connect = vi.fn();
    start = vi.fn();
    onended: (() => void) | null = null;
    stop = vi.fn(() => this.onended?.());
}
const contexts: AudioContextMock[] = [];
const sources: Source[] = [];
const decode = vi.fn();
const cancel = vi.fn();
class AudioContextMock {
    destination = {};
    close = vi.fn(async () => undefined);
    decodeAudioData = decode;
    createBuffer = vi.fn((_channels: number, length: number, _sampleRate: number) => {
        const samples = new Float32Array(length);
        return { getChannelData: (_channel: number) => samples };
    });
    gain = { gain: { value: 1 }, connect: vi.fn() };
    createGain = vi.fn(() => this.gain);
    constructor() {
        contexts.push(this);
    }
    createBufferSource() {
        const source = new Source();
        sources.push(source);
        return source;
    }
}
function character(ttsMode: string) {
    return {
        chaId: "speaker",
        ttsMode,
        ttsSpeech: "42",
        voicevoxConfig: { SPEED_SCALE: 1, PITCH_SCALE: 0, VOLUME_SCALE: 1, INTONATION_SCALE: 1 },
        gptSoVitsConfig: {
            url: "https://sovits.test",
            ref_audio_data: { assetId: "reference", fileName: "ref.wav" },
            ref_audio_path: "/reference",
            use_auto_path: false,
            volume: 0.5,
        },
    } as ClientCharacter;
}
const audioKey = (audio: Uint8Array) => `assets/${createHash("sha256").update(audio).digest("hex")}.png`;
const audioResponse = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/wav" } });
const globalResponse = () => ({
    ok: true,
    status: 200,
    headers: { "content-type": "audio/wav" } as Record<string, string>,
    data: new Uint8Array([1, 2, 3]),
});
const globalJson = (body: unknown, status: number) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { "content-type": "application/json" } as Record<string, string>,
    data: new TextEncoder().encode(JSON.stringify(body)),
});
const globalSignal = (urlPart: string): AbortSignal =>
    deps.globalFetch.mock.calls.findLast(([url]) => String(url).includes(urlPart))![1].abortSignal;
// The stored ElevenLabs key sends synthesis through the server's auxiliary operation.
const elevenCalls = () => deps.auxFetch.mock.calls.filter(([op]) => op === "elevenlabs-tts");
const auxSignal = (op: string): AbortSignal => deps.auxFetch.mock.calls.findLast(([name]) => name === op)![2].signal;

beforeEach(() => {
    clearTTSCache();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.clearAllMocks();
    contexts.length = 0;
    sources.length = 0;
    decode.mockResolvedValue({ decoded: true });
    deps.fetch.mockImplementation(async (input: string | URL) => {
        if (new URL(input).pathname === "/audio_query") {
            return Response.json({
                accent_phrases: [],
                prePhonemeLength: 0,
                postPhonemeLength: 0,
                outputSamplingRate: 24000,
                outputStereo: false,
                kana: "",
            });
        }
        return audioResponse();
    });
    deps.loadAsset.mockReset().mockResolvedValue(new Uint8Array([1]));
    deps.globalFetch.mockImplementation(async () => globalResponse());
    deps.auxFetch.mockImplementation(async () => audioResponse());
    deps.isSecretSet.mockReturnValue(false);
    vi.mocked(runVITS).mockResolvedValue(new Uint8Array([1, 2, 3]).buffer);
    deps.translateVox.mockResolvedValue("こんにちは &speaker=99 # + 100% 日本語");
    vi.stubGlobal("fetch", deps.fetch);
    vi.stubGlobal("AudioContext", AudioContextMock);
    vi.stubGlobal("speechSynthesis", { cancel });
    vi.stubGlobal("SpeechSynthesisUtterance", class {});
    vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
    stopTTS();
    vi.useRealTimers();
    for (const [key, descriptor] of originalGlobals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
    vi.restoreAllMocks();
});

describe("sayTTS and stopTTS", () => {
    it("skips empty quoted speech and sends only the quoted text when present", async () => {
        const speaker = { ...character("elevenlab"), ttsReadOnlyQuoted: true };
        await sayTTS(speaker, "Only narration.");
        await sayTTS(speaker, '"" 「  」');
        expect(deps.auxFetch).not.toHaveBeenCalled();
        expect(sources).toHaveLength(0);
        expect(deps.alert).not.toHaveBeenCalled();

        await sayTTS(speaker, 'She said "Hello" and 「goodbye」.');
        expect(deps.auxFetch).toHaveBeenCalledOnce();
        expect(elevenCalls()[0][2].body.text).toBe("Hellogoodbye");
    });

    it("speaks only the visible reply, without reasoning, tool call records or picture markers", async () => {
        const speaker = character("elevenlab");
        const spoken = () => elevenCalls().map(([, , { body }]) => body.text);
        await sayTTS(speaker, "<Thoughts>secret</Thoughts>Hello");
        expect(spoken()).toEqual(["Hello"]);
        await sayTTS(speaker, "Look{{inlayed::picture}}<tool_call>search</tool_call> here{{inlay::photo}}");
        expect(spoken()).toEqual(["Hello", "Look here"]);
        // Quotes inside the reasoning are not part of the reply either.
        await sayTTS(
            { ...speaker, ttsReadOnlyQuoted: true },
            '<Thoughts>She could say "never".</Thoughts>"Always," she says.',
        );
        expect(spoken()).toEqual(["Hello", "Look here", "Always,"]);
        await sayTTS(speaker, "<Thoughts>only reasoning</Thoughts>\n");
        expect(spoken()).toHaveLength(3);
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it("speaks no comment and no hidden key of a message", async () => {
        await sayTTS(character("elevenlab"), "Hello {{comment::ask about *this*}}{{hidden_key::dragon}}there.");
        expect(elevenCalls().map(([, , { body }]) => body.text)).toEqual(["Hello there."]);
        await sayTTS({ ...character("elevenlab"), ttsReadOnlyQuoted: true }, 'Quiet.{{comment::the "real" one}}');
        await sayTTS(character("elevenlab"), "{{comment::only a note}}");
        expect(deps.auxFetch).toHaveBeenCalledOnce();
    });

    it("reuses one verified GPT-SoVITS reference across distinct lines and clears it with the speech cache", async () => {
        const voice = character("gptsovits");
        const audio = new Uint8Array([1, 0, 128, 255, 3, 4]).subarray(1, 5);
        const assetId = audioKey(audio);
        voice.gptSoVitsConfig.ref_audio_data.assetId = assetId;
        deps.loadAsset.mockResolvedValue(audio);
        await Promise.all([sayTTS(voice, "first"), sayTTS(voice, "second")]);
        voice.gptSoVitsConfig.ref_audio_data.fileName = "renamed.wav";
        await sayTTS(voice, "third");
        expect(deps.loadAsset).toHaveBeenCalledExactlyOnceWith(assetId);
        expect(
            deps.globalFetch.mock.calls.map(([, { body }]) => [body.text, body.ref_audio_name, body.ref_audio_data]),
        ).toEqual([
            ["first", "ref.wav", "AID/Aw=="],
            ["second", "ref.wav", "AID/Aw=="],
            ["third", "renamed.wav", "AID/Aw=="],
        ]);
        expect(sources).toHaveLength(3);
        clearTTSCache();
        await sayTTS(voice, "third");
        expect(deps.loadAsset).toHaveBeenCalledTimes(2);
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it("reloads mutable and mismatched GPT-SoVITS assets and retries a failed read", async () => {
        const voice = character("gptsovits");
        const reference = voice.gptSoVitsConfig.ref_audio_data;
        reference.assetId = audioKey(new Uint8Array([1]));
        deps.loadAsset.mockRejectedValueOnce(new Error("unavailable"));
        await sayTTS(voice, "retry");
        expect(deps.alert).toHaveBeenCalledOnce();
        await sayTTS(voice, "retry");
        expect(deps.loadAsset).toHaveBeenCalledTimes(2);
        expect(deps.globalFetch.mock.calls[0][1].body.ref_audio_data).toBe("AQ==");
        deps.globalFetch.mockClear();
        for (const assetId of ["assets/legacy.wav", `assets/${"0".repeat(64)}.wav`]) {
            reference.assetId = assetId;
            deps.loadAsset.mockResolvedValueOnce(new Uint8Array([9])).mockResolvedValueOnce(new Uint8Array([10]));
            await sayTTS(voice, "one");
            await sayTTS(voice, "two");
        }
        expect(deps.globalFetch.mock.calls.map(([, { body }]) => body.ref_audio_data)).toEqual([
            "CQ==",
            "Cg==",
            "CQ==",
            "Cg==",
        ]);
        expect(deps.loadAsset).toHaveBeenCalledTimes(6);
    });

    it("cancelling one GPT-SoVITS line leaves the shared reference available for another", async () => {
        const voice = character("gptsovits");
        const audio = new Uint8Array([7]);
        voice.gptSoVitsConfig.ref_audio_data.assetId = audioKey(audio);
        const pending = deferred<Uint8Array>();
        deps.loadAsset.mockReturnValue(pending.promise);
        const left = new AbortController();
        const first = sayTTS(voice, "one", left.signal);
        const second = sayTTS(voice, "two");
        await vi.advanceTimersByTimeAsync(0);
        left.abort();
        await first;
        clearTTSCache();
        pending.resolve(audio);
        await second;
        expect(deps.globalFetch.mock.calls.map(([, { body }]) => body.text)).toEqual(["two"]);
        expect(deps.loadAsset).toHaveBeenCalledOnce();
        // The read started before clear, so it cannot refill the cache.
        await sayTTS(voice, "three");
        expect(deps.loadAsset).toHaveBeenCalledTimes(2);
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it("plays OpenAI PCM as signed little-endian mono samples and honors a replacement codec on replay", async () => {
        const speaker = character("openai");
        speaker.oaiTTSConfig = { enabled: true, format: "pcm" };
        const pcm = new Uint8Array([0, 128, 0, 0, 0, 64, 255, 127]);
        deps.globalFetch.mockResolvedValueOnce({ ok: true, data: pcm });
        await sayTTS(speaker, "Hello");
        expect(deps.globalFetch.mock.calls[0][1].body.response_format).toBe("pcm");
        expect(decode).not.toHaveBeenCalled();
        expect(contexts[0].createBuffer).toHaveBeenCalledExactlyOnceWith(1, 4, 24000);
        const buffer = contexts[0].createBuffer.mock.results[0].value;
        expect(Array.from(buffer.getChannelData(0))).toEqual([-1, 0, 0.5, 32767 / 32768]);
        expect(sources[0].buffer).toBe(buffer);
        expect(sources[0].start).toHaveBeenCalledOnce();

        const replacement = new Uint8Array([1, 2, 3]).buffer;
        const post = vi.fn((_ctx: AfterTTSContext) => ({ audio: replacement, mimeType: "audio/wav" }));
        registerTTSPostprocessor(post);
        try {
            await sayTTS(speaker, "Hello");
            expect(deps.globalFetch).toHaveBeenCalledOnce();
            expect(post.mock.calls[0][0].mimeType).toBe("audio/pcm");
            expect(new Uint8Array(post.mock.calls[0][0].audio)).toEqual(pcm);
            expect(decode).toHaveBeenCalledExactlyOnceWith(replacement);
            expect(deps.alert).not.toHaveBeenCalled();
        } finally {
            unregisterTTSPostprocessor(post);
        }
    });

    it("reuses synthesis while running hooks and decoding fresh, detachable buffers on every playback", async () => {
        const seen: number[][] = [];
        const post: TTSHookFn<AfterTTSContext, AfterTTSResult> = (ctx) => {
            seen.push([...new Uint8Array(ctx.audio)]);
        };
        registerTTSPostprocessor(post);
        const buffers: ArrayBuffer[] = [];
        decode.mockImplementation(async (buffer: ArrayBuffer) => {
            expect([...new Uint8Array(buffer)]).toEqual([1, 2, 3]);
            buffers.push(buffer);
            structuredClone(buffer, { transfer: [buffer] });
            return { decoded: true };
        });
        try {
            const speaker = character("elevenlab");
            await sayTTS(speaker, "Hello");
            await sayTTS(speaker, "Hello");
            expect(elevenCalls()).toHaveLength(1);
            // The tab sends no key: not in the headers, the URL or the body.
            const [[, url, init]] = elevenCalls();
            expect(url).toBe("https://api.elevenlabs.io/v1/text-to-speech/42");
            expect(init).toMatchObject({ method: "POST", body: { text: "Hello" } });
            expect(JSON.stringify(elevenCalls()[0])).not.toContain("eleven-fixture-key");
            expect(deps.globalFetch).not.toHaveBeenCalled();
            expect(seen).toEqual([
                [1, 2, 3],
                [1, 2, 3],
            ]);
            expect(buffers).toHaveLength(2);
            expect(buffers[0]).not.toBe(buffers[1]);
            expect(buffers.map((buffer) => buffer.byteLength)).toEqual([0, 0]);
            expect(sources).toHaveLength(2);
            await sayTTS({ ...speaker, ttsSpeech: "another voice" }, "Hello");
            expect(elevenCalls()).toHaveLength(2);
        } finally {
            unregisterTTSPostprocessor(post);
        }
    });

    it.each(["neither", "one", "all"] as const)(
        "coalesces concurrent synthesis and cancels the provider when %s waiters leave",
        async (cancelled) => {
            const response = deferred<Response>();
            const started = deferred<AbortSignal>();
            deps.auxFetch.mockImplementation((_op, _url, init) => {
                const signal = init.signal as AbortSignal;
                signal.addEventListener("abort", () => response.reject(signal.reason), { once: true });
                started.resolve(signal);
                return response.promise;
            });
            const left = new AbortController();
            const right = new AbortController();
            const first = sayTTS(character("elevenlab"), "Shared", left.signal);
            const second = sayTTS(character("elevenlab"), "Shared", right.signal);
            const providerSignal = await started.promise;
            expect(elevenCalls()).toHaveLength(1);
            if (cancelled !== "neither") {
                left.abort(new Error("first listener left"));
                await first;
                expect(providerSignal.aborted).toBe(false);
            }
            if (cancelled === "all") right.abort(new Error("last listener left"));
            else response.resolve(audioResponse());
            await Promise.all([first, second]);
            expect(providerSignal.aborted).toBe(cancelled === "all");
            expect(sources).toHaveLength(cancelled === "all" ? 0 : cancelled === "one" ? 1 : 2);
            expect(elevenCalls()).toHaveLength(1);
            expect(deps.alert).not.toHaveBeenCalled();
        },
    );

    it("evicts the least recently used synthesis after 32 entries and clears cached bytes explicitly", async () => {
        const speaker = character("elevenlab");
        for (let i = 0; i < 32; i++) await sayTTS(speaker, `entry ${i}`);
        await sayTTS(speaker, "entry 0"); // Refresh the oldest entry so entry 1 must leave next.
        expect(elevenCalls()).toHaveLength(32);
        await sayTTS(speaker, "entry 32");
        await sayTTS(speaker, "entry 0");
        expect(elevenCalls()).toHaveLength(33);
        await sayTTS(speaker, "entry 1");
        expect(elevenCalls()).toHaveLength(34);
        clearTTSCache();
        await sayTTS(speaker, "entry 0");
        expect(elevenCalls()).toHaveLength(35);
    });

    it.each([false, true])(
        "times out a real preprocessor, continues with its original text, and honors the next hook's skip=%s",
        async (skip) => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            vi.spyOn(console, "error").mockImplementation(() => {});
            const started = deferred<void>();
            const late = deferred<BeforeTTSResult>();
            const slow: TTSHookFn<BeforeTTSContext, BeforeTTSResult> = () => {
                started.resolve();
                return late.promise;
            };
            const seen: BeforeTTSContext[] = [];
            const next = vi.fn<TTSHookFn<BeforeTTSContext, BeforeTTSResult>>((ctx) => {
                seen.push({ ...ctx });
                return { text: `${ctx.text} next`, skip };
            });
            registerTTSPreprocessor(slow);
            registerTTSPreprocessor(next);
            const work = sayTTS(character("elevenlab"), "Hello");
            try {
                await started.promise;
                await vi.advanceTimersByTimeAsync(LLM_CALLBACK_TIMEOUT_MS - 1);
                expect(next).not.toHaveBeenCalled();
                expect(deps.auxFetch).not.toHaveBeenCalled();
                await vi.advanceTimersByTimeAsync(1);
                expect(seen).toEqual([{ text: "Hello", ttsMode: "elevenlab", characterId: "speaker" }]);
                await work;
                if (skip) {
                    expect(deps.auxFetch).not.toHaveBeenCalled();
                } else {
                    expect(deps.auxFetch.mock.lastCall![0]).toBe("elevenlabs-tts");
                    expect(deps.auxFetch.mock.lastCall![2].body.text).toBe("Hello next");
                }
                expect(sources).toHaveLength(skip ? 0 : 1);
                expect(vi.getTimerCount()).toBe(0);
                if (skip) late.reject(new Error("late plugin rejection"));
                else late.resolve({ text: "late replacement", skip: true });
                await vi.advanceTimersByTimeAsync(0);
                expect(next).toHaveBeenCalledOnce();
                expect(sources).toHaveLength(skip ? 0 : 1);
                expect(deps.alert).not.toHaveBeenCalled();
            } finally {
                late.resolve({});
                await work;
                unregisterTTSPreprocessor(slow);
                unregisterTTSPreprocessor(next);
                vi.clearAllTimers();
                vi.useRealTimers();
            }
        },
    );

    it.each([false, true])(
        "times out a real audio postprocessor and supplies fresh original bytes to the next hook with skip=%s",
        async (skip) => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            vi.spyOn(console, "error").mockImplementation(() => {});
            const started = deferred<void>();
            const late = deferred<AfterTTSResult>();
            let discarded!: ArrayBuffer;
            const slow: TTSHookFn<AfterTTSContext, AfterTTSResult> = (ctx) => {
                discarded = ctx.audio;
                structuredClone(ctx.audio, { transfer: [ctx.audio] });
                started.resolve();
                return late.promise;
            };
            const seen: AfterTTSContext[] = [];
            const seenBytes: number[][] = [];
            const next: TTSHookFn<AfterTTSContext, AfterTTSResult> = (ctx) => {
                seen.push(ctx);
                seenBytes.push([...new Uint8Array(ctx.audio)]);
                structuredClone(ctx.audio, { transfer: [ctx.audio] });
                return { skip };
            };
            const tail = vi.fn<TTSHookFn<AfterTTSContext, AfterTTSResult>>((ctx) => {
                seenBytes.push([...new Uint8Array(ctx.audio)]);
            });
            registerTTSPostprocessor(slow);
            registerTTSPostprocessor(next);
            registerTTSPostprocessor(tail);
            const work = sayTTS(character("elevenlab"), "Hello");
            try {
                await started.promise;
                await vi.advanceTimersByTimeAsync(LLM_CALLBACK_TIMEOUT_MS - 1);
                expect(seen).toHaveLength(0);
                expect(decode).not.toHaveBeenCalled();
                await vi.advanceTimersByTimeAsync(1);
                expect(seen).toHaveLength(1);
                await work;
                expect(discarded.byteLength).toBe(0);
                expect(seen[0]).toMatchObject({ mimeType: "audio/wav", ttsMode: "elevenlab", characterId: "speaker" });
                expect(seen[0].audio).not.toBe(discarded);
                expect(seenBytes).toEqual(
                    skip
                        ? [[1, 2, 3]]
                        : [
                              [1, 2, 3],
                              [1, 2, 3],
                          ],
                );
                expect(tail).toHaveBeenCalledTimes(skip ? 0 : 1);
                expect(decode).toHaveBeenCalledTimes(skip ? 0 : 1);
                if (!skip) expect([...new Uint8Array(decode.mock.lastCall![0])]).toEqual([1, 2, 3]);
                expect(sources).toHaveLength(skip ? 0 : 1);
                expect(vi.getTimerCount()).toBe(0);
                if (skip) late.reject(new Error("late audio rejection"));
                else late.resolve({ audio: new Uint8Array([9]).buffer, mimeType: "audio/mpeg", skip: true });
                await vi.advanceTimersByTimeAsync(0);
                expect(seen).toHaveLength(1);
                expect(sources).toHaveLength(skip ? 0 : 1);
                expect(deps.alert).not.toHaveBeenCalled();
            } finally {
                late.resolve({});
                await work;
                unregisterTTSPostprocessor(slow);
                unregisterTTSPostprocessor(next);
                unregisterTTSPostprocessor(tail);
                vi.clearAllTimers();
                vi.useRealTimers();
            }
        },
    );

    it("encodes the entire translated VOICEVOX audio_query text and one speaker without a doubled slash", async () => {
        await sayTTS(character("VOICEVOX"), "English source");
        expect(deps.translateVox).toHaveBeenCalledWith("English source", expect.any(AbortSignal));
        const query = new URL(deps.fetch.mock.calls[0][0]);
        expect(query.origin + query.pathname).toBe("https://voicevox.test/audio_query");
        expect(query.searchParams.getAll("text")).toEqual(["こんにちは &speaker=99 # + 100% 日本語"]);
        expect(query.searchParams.getAll("speaker")).toEqual(["42"]);
        expect(query.hash).toBe("");
        expect(deps.fetch).toHaveBeenCalledTimes(2);
        expect(sources[0].start).toHaveBeenCalledOnce();
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it("speaks a line anew once Translator Language is set to Disabled, not from its translated audio", async () => {
        const media: { voicevoxUrl: string; translator?: string } = deps.settings.memoryTranslateMedia;
        onTestFinished(() => void delete media.translator);
        const huggingFace = character("huggingface");
        huggingFace.hfTTS = { language: "ja", model: "test/speech-model" };
        vi.mocked(runTranslator).mockResolvedValue("こんにちは");
        deps.translateVox.mockResolvedValue("こんにちは");
        for (const translator of ["ko", "", "ko"]) {
            media.translator = translator;
            await sayTTS(character("VOICEVOX"), "Hello");
            await sayTTS(huggingFace, "Hello");
        }
        const queries = deps.fetch.mock.calls.map(([url]) => new URL(url).searchParams.get("text"));
        expect(queries.filter((text) => text !== null)).toEqual(["こんにちは", "Hello"]);
        expect(deps.globalFetch.mock.calls.map(([, init]) => init.body.inputs)).toEqual(["こんにちは", "Hello"]);
        expect(deps.translateVox).toHaveBeenCalledOnce();
        expect(runTranslator).toHaveBeenCalledOnce();
        expect(sources).toHaveLength(6);
    });

    it("sends VOICEVOX synthesis with one speaker, no doubled slash, and the audio query plus voice configuration in its JSON body", async () => {
        const queryReply = {
            accent_phrases: [
                {
                    moras: [
                        {
                            text: "ア",
                            consonant: null,
                            consonant_length: null,
                            vowel: "a",
                            vowel_length: 0.2,
                            pitch: 5,
                        },
                    ],
                    accent: 1,
                    pause_mora: null,
                    is_interrogative: false,
                },
            ],
            prePhonemeLength: 0.15,
            postPhonemeLength: 0.25,
            outputSamplingRate: 24000,
            outputStereo: true,
            kana: "ア",
        };
        deps.fetch.mockResolvedValueOnce(Response.json(queryReply));
        const speaker = character("VOICEVOX");
        speaker.voicevoxConfig = { SPEED_SCALE: 1.2, PITCH_SCALE: 0.1, VOLUME_SCALE: 0.8, INTONATION_SCALE: 1.3 };
        await sayTTS(speaker, "English source");
        expect(deps.fetch).toHaveBeenCalledTimes(2);
        const [url, init] = deps.fetch.mock.calls[1];
        const synthesis = new URL(url);
        expect(synthesis.origin + synthesis.pathname).toBe("https://voicevox.test/synthesis");
        expect(synthesis.searchParams.getAll("speaker")).toEqual(["42"]);
        expect(synthesis.searchParams.has("text")).toBe(false);
        expect(synthesis.hash).toBe("");
        expect(init.method).toBe("POST");
        expect(init.headers).toEqual({ "Content-Type": "application/json" });
        expect(JSON.parse(init.body)).toEqual({
            ...queryReply,
            speedScale: 1.2,
            pitchScale: 0.1,
            volumeScale: 0.8,
            intonationScale: 1.3,
        });
    });

    it("stops every overlapping buffered source, including gain playback, and closes their contexts", async () => {
        await Promise.all([sayTTS(character("elevenlab"), "first"), sayTTS(character("gptsovits"), "second")]);
        expect(sources).toHaveLength(2);
        expect(contexts.some((context) => context.createGain.mock.calls.length === 1)).toBe(true);
        for (const source of sources) expect(source.start).toHaveBeenCalledOnce();
        stopTTS();
        for (const source of sources) expect(source.stop).toHaveBeenCalledOnce();
        for (const context of contexts) expect(context.close).toHaveBeenCalledOnce();
        expect(cancel).toHaveBeenCalledOnce();
        stopTTS();
        for (const source of sources) expect(source.stop).toHaveBeenCalledOnce();
        for (const context of contexts) expect(context.close).toHaveBeenCalledOnce();
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it("retires a naturally ended source and closes it without stopping it again", async () => {
        await sayTTS(character("elevenlab"), "finished");
        expect(sources[0].onended).toEqual(expect.any(Function));
        sources[0].onended!();
        expect(contexts[0].close).toHaveBeenCalledOnce();
        await sayTTS(character("elevenlab"), "still playing");
        stopTTS();
        expect(sources[0].stop).not.toHaveBeenCalled();
        expect(contexts[0].close).toHaveBeenCalledOnce();
        expect(sources[1].stop).toHaveBeenCalledOnce();
        expect(contexts[1].close).toHaveBeenCalledOnce();
    });

    it("prevents provider requests pending at Stop from starting audio, while allowing later speech", async () => {
        const normal = deferred<Response>();
        const gain = deferred<ReturnType<typeof globalResponse>>();
        deps.auxFetch.mockImplementation(() => normal.promise);
        deps.globalFetch.mockImplementation(() => gain.promise);
        const work = Promise.all([
            sayTTS(character("elevenlab"), "pending"),
            sayTTS(character("gptsovits"), "pending gain"),
        ]);
        await vi.waitFor(() => {
            expect(elevenCalls()).toHaveLength(1);
            expect(deps.globalFetch).toHaveBeenCalledTimes(1);
        });
        stopTTS();
        normal.resolve(audioResponse());
        gain.resolve(globalResponse());
        await work;
        deps.auxFetch.mockImplementation(async () => audioResponse());
        deps.globalFetch.mockImplementation(async () => globalResponse());
        expect(sources.filter((source) => source.start.mock.calls.length)).toHaveLength(0);
        for (const context of contexts) expect(context.close).toHaveBeenCalledOnce();
        await sayTTS(character("elevenlab"), "after stop");
        expect(sources.filter((source) => source.start.mock.calls.length)).toHaveLength(1);
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it("aborts every pending transport on Stop without alerts and gives later speech fresh signals", async () => {
        const directStarted = deferred<void>();
        const globalStarted = deferred<void>();
        const auxStarted = deferred<void>();
        const cancelled = deferred<void>();
        deps.fetch.mockImplementationOnce(() => {
            directStarted.resolve(undefined);
            return cancelled.promise.then(() => {
                throw new DOMException("Request aborted", "AbortError");
            });
        });
        deps.globalFetch.mockImplementation(() => {
            globalStarted.resolve(undefined);
            return cancelled.promise.then(() => ({ ok: false, status: 400, headers: {}, data: "Request aborted" }));
        });
        // Both keyed providers, ElevenLabs and OpenAI, go through the auxiliary transport.
        let auxCalls = 0;
        deps.auxFetch.mockImplementation(() => {
            if (++auxCalls === 2) auxStarted.resolve(undefined);
            return cancelled.promise.then(() => {
                throw new DOMException("Request aborted", "AbortError");
            });
        });
        deps.isSecretSet.mockReturnValue(true);
        const speakers = [character("VOICEVOX"), character("elevenlab"), character("gptsovits"), character("openai")];
        const work = Promise.all(speakers.map((speaker) => sayTTS(speaker, "pending speech")));
        const requestSignals = (): AbortSignal[] => [
            deps.fetch.mock.lastCall![1].signal,
            auxSignal("elevenlabs-tts"),
            globalSignal("sovits.test"),
            auxSignal("openai-tts"),
        ];
        await Promise.all([directStarted.promise, globalStarted.promise, auxStarted.promise]);
        const signals = requestSignals();
        try {
            expect(new Set(signals).size).toBe(speakers.length);
            for (const signal of signals) {
                expect(signal).toBeInstanceOf(AbortSignal);
                expect(signal.aborted).toBe(false);
            }
            stopTTS();
            for (const signal of signals) expect(signal.aborted).toBe(true);
        } finally {
            cancelled.resolve(undefined);
            await work;
        }
        deps.auxFetch.mockImplementation(async () => audioResponse());
        deps.globalFetch.mockImplementation(async () => globalResponse());
        expect(deps.alert).not.toHaveBeenCalled();
        expect(sources).toHaveLength(0);

        await Promise.all(speakers.map((speaker) => sayTTS(speaker, "after Stop")));
        const freshSignals = requestSignals();
        expect(new Set(freshSignals).size).toBe(speakers.length);
        for (const signal of freshSignals) {
            expect(signal).toBeInstanceOf(AbortSignal);
            expect(signal.aborted).toBe(false);
            expect(signals).not.toContain(signal);
        }
        expect(sources).toHaveLength(speakers.length);
        for (const source of sources) expect(source.start).toHaveBeenCalledOnce();
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it.each([
        ["a missing estimate", '{"error":"Service unavailable"}'],
        ["a nonnumeric estimate", '{"error":"Service unavailable","estimated_time":"unknown"}'],
        ["malformed JSON", "Upstream service unavailable"],
    ])("shows the Hugging Face 503 response body for %s without retrying", async (_case, body) => {
        vi.useFakeTimers();
        const speaker = character("huggingface");
        speaker.hfTTS = { language: "en", model: "test/speech-model" };
        deps.globalFetch
            .mockResolvedValueOnce({ ...globalJson(null, 503), data: new TextEncoder().encode(body) })
            .mockResolvedValue(globalJson({ error: "Unexpected retry" }, 502));
        const work = sayTTS(speaker, "Read this");
        try {
            await vi.runAllTimersAsync();
            await work;
            expect(deps.alert).toHaveBeenCalledExactlyOnceWith(`HTTP error: ${body}`);
            expect(deps.globalFetch).toHaveBeenCalledOnce();
        } finally {
            stopTTS();
            vi.useRealTimers();
        }
    });

    it.each([
        ["GPT-SoVITS", "a request that never reached the server", "gptsovits", "request"],
        ["GPT-SoVITS", "the server's error body", "gptsovits", "body"],
        ["Fish Speech", "a request that never reached the server", "fishspeech", "request"],
        ["Fish Speech", "the server's error body", "fishspeech", "body"],
    ] as const)("shows the failure text of %s for %s", async (_provider, _case, ttsMode, failure) => {
        const text = "音声を生成できません: no GPU";
        const bytes = new TextEncoder().encode(`before${text}after`);
        // The response body is a view into a larger buffer.
        const body = bytes.subarray("before".length, bytes.length - "after".length);
        const speaker = character(ttsMode);
        speaker.fishSpeechConfig = {
            model: { _id: "voice", title: "Voice", description: "" },
            chunk_length: 200,
            normalize: false,
        };
        deps.globalFetch.mockResolvedValueOnce({
            ok: false,
            status: 400,
            headers: {},
            data: failure === "request" ? text : body,
        });

        await sayTTS(speaker, "Read this");

        expect(deps.alert).toHaveBeenCalledExactlyOnceWith(`TTS Error: Error: ${text}`);
        expect(sources).toHaveLength(0);
    });

    it("shows the Hugging Face 502 response body without retrying", async () => {
        const speaker = character("huggingface");
        speaker.hfTTS = { language: "en", model: "test/speech-model" };
        const body = { error: "Service unavailable" };
        deps.globalFetch.mockResolvedValueOnce(globalJson(body, 502));

        await sayTTS(speaker, "Read this");

        expect(deps.alert).toHaveBeenCalledExactlyOnceWith(`HTTP error: ${JSON.stringify(body)}`);
        expect(deps.globalFetch).toHaveBeenCalledOnce();
    });

    it("ends a Hugging Face estimated_time wait on Stop without retrying or alerting", async () => {
        vi.useFakeTimers();
        const estimatedSeconds = 5;
        const speaker = character("huggingface");
        speaker.hfTTS = { language: "en", model: "test/speech-model" };
        deps.globalFetch.mockResolvedValueOnce(globalJson({ estimated_time: estimatedSeconds }, 503));
        let finished = false;
        const work = sayTTS(speaker, "waiting for the model").then(() => {
            finished = true;
        });
        try {
            await vi.advanceTimersByTimeAsync(estimatedSeconds * 1000 - 1);
            expect(deps.globalFetch).toHaveBeenCalledOnce();
            expect(finished).toBe(false);

            stopTTS();
            await vi.advanceTimersByTimeAsync(0);
            expect(finished).toBe(true);
            await vi.advanceTimersByTimeAsync(estimatedSeconds * 1000 + 1);
            expect(deps.globalFetch).toHaveBeenCalledOnce();
            expect(sources).toHaveLength(0);
            expect(deps.alert).not.toHaveBeenCalled();
        } finally {
            stopTTS();
            await vi.runOnlyPendingTimersAsync();
            await work;
            vi.useRealTimers();
        }
    });

    it("waits for the Hugging Face estimate and retries when the JSON media type has a charset", async () => {
        vi.useFakeTimers();
        const speaker = character("huggingface");
        speaker.hfTTS = { language: "en", model: "test/speech-model" };
        const loading = globalJson({ estimated_time: 2 }, 503);
        loading.headers["content-type"] = "application/json; charset=utf-8";
        deps.globalFetch.mockResolvedValueOnce(loading).mockResolvedValueOnce(globalResponse());
        const work = sayTTS(speaker, "Read this");
        try {
            await vi.advanceTimersByTimeAsync(1999);
            expect(deps.globalFetch).toHaveBeenCalledOnce();
            expect(sources).toHaveLength(0);
            await vi.advanceTimersByTimeAsync(1);
            await work;
            expect(deps.globalFetch).toHaveBeenCalledTimes(2);
            expect(sources).toHaveLength(1);
            expect(sources[0].start).toHaveBeenCalledOnce();
            expect(deps.alert).not.toHaveBeenCalled();
        } finally {
            stopTTS();
            vi.useRealTimers();
        }
    });

    it("translates Hugging Face speech once and reuses it through estimated_time retries", async () => {
        vi.useFakeTimers();
        const speaker = character("huggingface");
        speaker.hfTTS = { language: "ja", model: "test/speech-model" };
        vi.mocked(runTranslator).mockResolvedValue("こんにちは");
        deps.globalFetch
            .mockResolvedValueOnce(globalJson({ estimated_time: 2 }, 503))
            .mockResolvedValueOnce(globalJson({ estimated_time: 3 }, 503))
            .mockResolvedValueOnce(globalResponse());
        const work = sayTTS(speaker, "Hello");
        try {
            await vi.runAllTimersAsync();
            await work;
            expect(runTranslator).toHaveBeenCalledOnce();
            expect(deps.globalFetch.mock.calls.map(([, init]) => init.body.inputs)).toEqual([
                "こんにちは",
                "こんにちは",
                "こんにちは",
            ]);
            expect(sources).toHaveLength(1);
            expect(sources[0].start).toHaveBeenCalledOnce();
            expect(deps.alert).not.toHaveBeenCalled();
        } finally {
            stopTTS();
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("prevents decodes pending at Stop from starting audio and closes both unused contexts", async () => {
        const pending = deferred<unknown>();
        decode.mockReturnValue(pending.promise);
        const work = Promise.all([
            sayTTS(character("elevenlab"), "decoding"),
            sayTTS(character("gptsovits"), "decoding gain"),
        ]);
        await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(2));
        stopTTS();
        pending.resolve({ decoded: true });
        await work;
        expect(sources.filter((source) => source.start.mock.calls.length)).toHaveLength(0);
        expect(contexts).toHaveLength(2);
        for (const context of contexts) expect(context.close).toHaveBeenCalledOnce();
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it("plays VITS through the shared registry so Stop ends it and leaves no context open", async () => {
        await sayTTS(character("vits"), "vits speech");
        expect(runVITS).toHaveBeenCalledWith("vits speech", undefined);
        expect(contexts).toHaveLength(1);
        expect(sources[0].start).toHaveBeenCalledOnce();
        stopTTS();
        expect(sources[0].stop).toHaveBeenCalledOnce();
        expect(contexts[0].close).toHaveBeenCalledOnce();
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it("plays nothing for a VITS synthesis still running when Stop bumps the generation", async () => {
        const synthesis = deferred<ArrayBuffer>();
        vi.mocked(runVITS).mockReturnValueOnce(synthesis.promise);
        const work = sayTTS(character("vits"), "slow model");
        await vi.waitFor(() => expect(runVITS).toHaveBeenCalledOnce());
        stopTTS();
        synthesis.resolve(new Uint8Array([1, 2, 3]).buffer);
        await work;
        expect(contexts).toHaveLength(0);
        expect(sources).toHaveLength(0);
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it("closes a VITS context still decoding at Stop at once, and alerts nothing when that decode rejects", async () => {
        const pending = deferred<unknown>();
        decode.mockReturnValueOnce(pending.promise.then(() => Promise.reject(new Error("context closed"))));
        const work = sayTTS(character("vits"), "decoding");
        await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
        stopTTS();
        expect(contexts).toHaveLength(1);
        expect(contexts[0].close).toHaveBeenCalledOnce();
        pending.resolve(undefined);
        await work;
        expect(sources.filter((source) => source.start.mock.calls.length)).toHaveLength(0);
        expect(contexts[0].close).toHaveBeenCalledOnce();
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it("still alerts a VITS decode failure without Stop and closes its context", async () => {
        decode.mockRejectedValueOnce(new Error("bad wav"));
        await sayTTS(character("vits"), "broken");
        expect(contexts[0].close).toHaveBeenCalledOnce();
        expect(sources).toHaveLength(0);
        expect(deps.alert).toHaveBeenCalledOnce();
    });
});
