// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { env } from "@huggingface/transformers";
import { language } from "src/lang";
import { alertSelect } from "src/ts/alert";
import * as globalApi from "src/ts/globalApi.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import type { requestDataResponse, StreamResponseChunk } from "src/ts/process/request/request";

const deps = vi.hoisted(() => ({
    selectFileByDom: vi.fn<typeof import("src/ts/util").selectFileByDom>(),
    auxFetch: vi.fn<typeof import("src/ts/network/auxFetch").auxFetch>(),
    requestChatData: vi.fn<typeof import("src/ts/process/request/request").requestChatData>(),
    alertError: vi.fn<typeof import("src/ts/alert").alertError>(),
    pipeline: vi.fn(),
}));

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({ alertError: deps.alertError }),
);
vi.mock("src/ts/util", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/util")>()),
    selectFileByDom: deps.selectFileByDom,
}));
vi.mock("src/ts/network/auxFetch", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/network/auxFetch")>()),
    auxFetch: deps.auxFetch,
}));
vi.mock("src/ts/process/request/request", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/process/request/request")>()),
    requestChatData: deps.requestChatData,
}));
vi.mock("@huggingface/transformers", () => ({
    env: { useCustomCache: false, customCache: null },
    pipeline: deps.pipeline,
}));

import PlaygroundSubtitle from "./PlaygroundSubtitle.svelte";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

type MockVideoProbe = {
    element: HTMLVideoElement;
    play: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
    load: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    removeAttribute: ReturnType<typeof vi.fn>;
};

type MockAudioContextRecord = {
    decodeAudioData: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
};

let target: HTMLElement;
let instance: ReturnType<typeof mount> | undefined;
let createdVideos: MockVideoProbe[];
let createdContexts: MockAudioContextRecord[];
let nextVideoPlay: () => Promise<void>;
let nextVideoDuration: number;
let deviceSampleRate: number;
let nextDecodeAudio: (sampleRate: number) => Promise<AudioBuffer>;
let nextCloseAudio: () => Promise<void>;
let createObjectURL: ReturnType<typeof vi.spyOn>;
let revokeObjectURL: ReturnType<typeof vi.spyOn>;
let originalAudioContext: typeof globalThis.AudioContext;
let originalAudio: typeof globalThis.Audio;

function fakeAudioBuffer(sampleRate: number, samples = 4, numberOfChannels = 2): AudioBuffer {
    const channels = Array.from({ length: numberOfChannels }, (_, i) =>
        new Float32Array(samples).fill(i ? 0.75 : 0.25),
    );
    return {
        sampleRate,
        numberOfChannels,
        length: samples,
        getChannelData(index: number) {
            if (!channels[index]) throw new RangeError("Missing channel");
            return channels[index];
        },
    } as unknown as AudioBuffer;
}

function makeFile(name: string, bytes = new Uint8Array([1, 2, 3, 4])): File {
    const file = new File([bytes], name, { type: name.endsWith(".mp4") ? "video/mp4" : "audio/wav" });
    Object.defineProperty(file, "arrayBuffer", {
        configurable: true,
        value: vi.fn(async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
    });
    return file;
}

function streamingResponse(chunks: string[]): {
    response: requestDataResponse;
    cancel: ReturnType<typeof vi.fn>;
} {
    const cancel = vi.fn(async () => {});
    const stream = new ReadableStream<StreamResponseChunk>({
        start(controller) {
            for (const text of chunks) controller.enqueue({ "0": text });
            controller.close();
        },
        cancel,
    });
    return { response: { type: "streaming", result: stream }, cancel };
}

function mountSubtitle() {
    instance = mount(PlaygroundSubtitle, { target });
    flushSync();
}

async function unmountSubtitle() {
    if (!instance) return;
    const mounted = instance;
    instance = undefined;
    await unmount(mounted);
    flushSync();
}

async function choose(select: HTMLSelectElement, value: string) {
    changeSelect(select, value);
    await flush();
    expect(select.value).toBe(value);
}

async function selectMode(nextMode: "llm" | "whisper" | "whisperLocal") {
    await flush();
    await choose([...target.querySelectorAll("select")].at(-1)!, nextMode);
    if (nextMode !== "llm") {
        expect(target.querySelector("textarea")?.value).toContain("{{slot::data}}");
    }
}

function clickButton(label: string) {
    const found = [...target.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === label);
    expect(found, `button "${label}"`).toBeDefined();
    found!.click();
    flushSync();
}

async function expectSubtitles(vtt: string, srt: string) {
    const track = target.querySelector("track")!.getAttribute("src")!;
    const preview = Buffer.from(track.split(",")[1], "base64").toString();
    expect.soft(preview.trim()).toBe(vtt);

    const download = vi.spyOn(globalApi, "downloadFile").mockResolvedValue(undefined);
    for (const choice of ["0", "1"]) {
        vi.mocked(alertSelect).mockResolvedValueOnce(choice);
        clickButton(language.download);
        await flush();
    }
    expect(download).toHaveBeenCalledWith("subtitle.vtt", preview);
    expect(download).toHaveBeenCalledWith("subtitle.srt", srt);
}

async function flush(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    flushSync();
    await Promise.resolve();
    await Promise.resolve();
    flushSync();
}

beforeAll(async () => {
    // Load the real encoder before the conversion loop runs under fake timers.
    await import("@breezystack/lamejs");
});

beforeEach(() => {
    vi.useFakeTimers();
    installFlatDatabaseWithChats({ language: "en" });
    for (const dep of Object.values(deps)) dep.mockReset();

    createdVideos = [];
    createdContexts = [];
    nextVideoDuration = 65;
    nextVideoPlay = async () => {};
    deviceSampleRate = 48_000;
    nextDecodeAudio = async (sampleRate) => fakeAudioBuffer(sampleRate);
    nextCloseAudio = async () => {};

    let urlCounter = 0;
    createObjectURL = vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:subtitle-${++urlCounter}`);
    revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const rawCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
        const el = rawCreateElement(tagName, options);
        if (tagName.toLowerCase() === "video") {
            const video = el as HTMLVideoElement;
            const play = vi.fn(() => nextVideoPlay());
            const pause = vi.fn();
            const load = vi.fn();
            const remove = vi.fn();
            const removeAttribute = vi.fn(video.removeAttribute.bind(video));
            Object.defineProperties(video, {
                duration: { configurable: true, get: () => nextVideoDuration },
                play: { configurable: true, value: play },
                pause: { configurable: true, value: pause },
                load: { configurable: true, value: load },
                remove: { configurable: true, value: remove },
                removeAttribute: { configurable: true, value: removeAttribute },
            });
            createdVideos.push({ element: video, play, pause, load, remove, removeAttribute });
        }
        return el;
    }) as typeof document.createElement);

    originalAudioContext = globalThis.AudioContext;
    globalThis.AudioContext = class MockAudioContext {
        sampleRate: number;
        decodeAudioData = vi.fn(() => nextDecodeAudio(this.sampleRate));
        close = vi.fn(() => nextCloseAudio());
        constructor(options?: AudioContextOptions) {
            this.sampleRate = options?.sampleRate ?? deviceSampleRate;
            createdContexts.push({ decodeAudioData: this.decodeAudioData, close: this.close });
        }
    } as unknown as typeof AudioContext;

    originalAudio = globalThis.Audio;
    globalThis.Audio = class MockAudio {
        play = vi.fn(async () => {});
    } as unknown as typeof Audio;

    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    await unmountSubtitle();
    target.remove();
    globalThis.AudioContext = originalAudioContext;
    globalThis.Audio = originalAudio;
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe("PlaygroundSubtitle", () => {
    it("defaults to English and offers Whisper's 99 supported languages", async () => {
        mountSubtitle();
        await selectMode("whisperLocal");
        const source = target.querySelector("select")!;
        const codes = new Set([...source.options].map((option) => option.value));
        expect.soft(source.value).toBe("en");
        expect.soft(codes.has("eo")).toBe(false);
        expect.soft(codes.has("ga")).toBe(false);
        expect.soft(codes.has("haw")).toBe(true);
        expect.soft(codes.size).toBe(99);
        // The general translation picker still offers languages outside Whisper's vocabulary.
        expect(globalApi.getLanguageCodes().map(({ code }) => code)).toEqual(expect.arrayContaining(["eo", "ga"]));
    });

    it("keeps bracketed LLM captions and ends the final cue at the measured duration in preview and downloads", async () => {
        nextVideoDuration = 65.125;
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("clip.mp4")]);
        deps.requestChatData.mockResolvedValueOnce(
            streamingResponse(["```webvtt\n[00:05] [Music]\n[01:00] Hello [again]!\n```"]).response,
        );

        mountSubtitle();
        clickButton(language.run);
        await flush();

        await expectSubtitles(
            "WEBVTT\n\n00:00:05.000 --> 00:01:00.000\n[Music]\n\n00:01:00.000 --> 00:01:05.125\nHello [again]!",
            "1\n00:00:05,000 --> 00:01:00,000\n[Music]\n\n2\n00:01:00,000 --> 00:01:05,125\nHello [again]!",
        );
    });

    it("gives the final LLM cue a valid end when duration is unknown", async () => {
        nextVideoDuration = Number.NaN;
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("clip.mp4")]);
        deps.requestChatData.mockResolvedValueOnce(streamingResponse(["```webvtt\n[59:59] Hello\n```"]).response);

        mountSubtitle();
        clickButton(language.run);
        await flush();

        expect(target.querySelector("pre")?.textContent).toContain("00:59:59.000 --> 01:00:04.000");
    });

    it("uses the same model file cache for Whisper before and after a local embedding", async () => {
        const cachesUsed = new Set<typeof env.customCache>();
        deps.pipeline.mockImplementation(async (task: string) => {
            if (task === "feature-extraction") return async () => ({ data: Float32Array.of(1) });
            cachesUsed.add(env.useCustomCache ? env.customCache : null);
            return async () => ({ chunks: [{ timestamp: [0, 1], text: "Hi" }] });
        });
        mountSubtitle();
        await selectMode("whisperLocal");
        const transcribe = async () => {
            deps.selectFileByDom.mockResolvedValueOnce([makeFile("clip.wav")]);
            deps.requestChatData.mockResolvedValueOnce(streamingResponse(["```webvtt\nWEBVTT\nHi\n```"]).response);
            clickButton(language.run);
            await flush(30);
            expect(deps.alertError).not.toHaveBeenCalled();
        };
        await transcribe();
        clickButton(language.reset);
        const { runEmbedding } = await import("src/ts/process/transformers");
        await runEmbedding(["test"], "Xenova/all-MiniLM-L6-v2", "wasm");
        await transcribe();
        expect(cachesUsed.size).toBe(1);
        expect(cachesUsed.has(env.customCache)).toBe(true);
        expect(env.customCache).toBeTruthy();
        expect(deps.requestChatData).toHaveBeenCalledTimes(2);
    });

    it("formats local Whisper seconds and fills missing ends before translation", async () => {
        nextDecodeAudio = async (rate) => fakeAudioBuffer(rate, 3.5 * rate, 1);
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("clip.mp4")]);
        deps.pipeline.mockResolvedValueOnce(async () => ({
            chunks: [
                { timestamp: [0, 0.875], text: "Hi" },
                { timestamp: [1.25, null], text: "There" },
                { timestamp: [2, null], text: "Bye" },
            ],
        }));
        deps.requestChatData.mockImplementationOnce(async ({ formated }) => {
            const transcript = formated[0].content.split("```")[1];
            return streamingResponse(["```" + transcript + "```"]).response;
        });

        mountSubtitle();
        await selectMode("whisperLocal");
        clickButton(language.run);
        await flush(30);

        await expectSubtitles(
            "WEBVTT\n\n00:00:00.000 --> 00:00:00.875\nHi\n\n00:00:01.250 --> 00:00:02.000\nThere\n\n00:00:02.000 --> 00:00:03.500\nBye",
            "1\n00:00:00,000 --> 00:00:00,875\nHi\n\n2\n00:00:01,250 --> 00:00:02,000\nThere\n\n3\n00:00:02,000 --> 00:00:03,500\nBye",
        );
    });

    it("sends uppercase MP4 files to the chat model as video", async () => {
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("clip.MP4")]);
        deps.requestChatData.mockResolvedValueOnce(streamingResponse(["```webvtt\n[00:00] Hello\n```"]).response);

        mountSubtitle();
        clickButton(language.run);
        await flush();

        expect(deps.requestChatData.mock.calls[0][0].formated[0].multimodals).toEqual([
            { type: "video", base64: "data:video/mp4;base64,AQIDBA==" },
        ]);
    });

    it("alerts on a rejected Whisper request and keeps the error body out of translation", async () => {
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("voice.wav")]);
        deps.auxFetch.mockResolvedValueOnce(new Response("Transcription refused", { status: 400 }));

        mountSubtitle();
        await selectMode("whisper");
        clickButton(language.run);
        await flush();

        expect(deps.requestChatData).not.toHaveBeenCalled();
        expect(deps.alertError).toHaveBeenCalledWith(
            expect.objectContaining({ message: expect.stringContaining("400") }),
        );
        expect(target.querySelector("pre")).toBeNull();
    });

    it.each([
        { sampleRate: 48_000, channels: 2, name: "clip.mp4" },
        { sampleRate: 44_100, channels: 1, name: "clip.MOV" },
    ])("uploads a $sampleRate Hz, $channels-channel MP3 and releases $name", async ({ sampleRate, channels, name }) => {
        deviceSampleRate = sampleRate;
        nextDecodeAudio = async (rate) => fakeAudioBuffer(rate, 4096, channels);
        deps.selectFileByDom.mockResolvedValueOnce([makeFile(name)]);
        const transcript = "WEBVTT\n\n00:00.125 --> 00:00.875\nHello from the pier";
        deps.auxFetch.mockResolvedValueOnce(new Response(transcript));
        const { response } = streamingResponse(["```webvtt\nWEBVTT\n\n00:00.000 --> 00:01.000\nBonjour\n```"]);
        deps.requestChatData.mockResolvedValueOnce(response);

        mountSubtitle();
        await selectMode("whisper");
        clickButton(language.run);
        await flush(20);

        expect(createObjectURL).toHaveBeenCalledTimes(1);
        expect(revokeObjectURL).toHaveBeenCalledTimes(1);
        expect(revokeObjectURL).toHaveBeenCalledWith("blob:subtitle-1");
        expect(createdVideos).toHaveLength(1);
        expect(createdVideos[0].pause).toHaveBeenCalledTimes(1);
        expect(createdVideos[0].removeAttribute).toHaveBeenCalledWith("src");
        expect(createdVideos[0].remove).toHaveBeenCalledTimes(1);

        expect(createdContexts).toHaveLength(1);
        expect(createdContexts[0].close).toHaveBeenCalledTimes(1);

        expect(deps.alertError).not.toHaveBeenCalled();
        expect(deps.auxFetch).toHaveBeenCalledTimes(1);
        const [operation, url, auxInit] = deps.auxFetch.mock.calls[0];
        expect(operation).toBe("openai-whisper");
        expect(url).toBe("https://api.openai.com/v1/audio/transcriptions");
        expect(auxInit?.method).toBe("POST");
        expect(auxInit?.signal).toBeInstanceOf(AbortSignal);
        expect(auxInit?.signal?.aborted).toBe(false);
        const form = auxInit?.body as FormData;
        expect(form.get("model")).toBe("whisper-1");
        expect(form.get("response_format")).toBe("vtt");
        const file = form.get("file") as File;
        expect(file.name).toBe("audio.mp3");
        const frame = new Uint8Array(await file.arrayBuffer());
        // MPEG-1 Layer III sync/version/layer, sampling frequency and channel mode.
        expect([frame[0], frame[1] & 0xfe]).toEqual([0xff, 0xfa]);
        expect([44_100, 48_000, 32_000][(frame[2] >> 2) & 3]).toBe(sampleRate);
        expect(frame[3] >> 6 === 3 ? 1 : 2).toBe(channels);

        expect(deps.requestChatData).toHaveBeenCalledTimes(1);
        const [{ formated }, mode, signal] = deps.requestChatData.mock.calls[0];
        expect(mode).toBe("model");
        expect(signal).toBe(auxInit?.signal);
        expect(formated).toContainEqual(
            expect.objectContaining({ role: "user", content: expect.stringContaining(transcript) }),
        );
        expect(target.querySelector("pre")?.textContent).toContain("Bonjour");
    });

    it.each([
        {
            name: "video play() rejects",
            setup: () => {
                nextVideoPlay = () => Promise.reject(new Error("autoplay blocked"));
            },
            expectedError: "autoplay blocked",
        },
        {
            name: "video duration is NaN",
            setup: () => {
                nextVideoDuration = Number.NaN;
            },
            expectedError: "This video does not have a duration",
        },
    ])("revokes blob URL and cleans up probe video when $name", async ({ setup, expectedError }) => {
        setup();
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("clip.mp4")]);

        mountSubtitle();
        await selectMode("whisper");
        clickButton(language.run);
        await flush();

        expect(createObjectURL).toHaveBeenCalledTimes(1);
        expect(revokeObjectURL).toHaveBeenCalledTimes(1);
        expect(createdVideos[0].pause).toHaveBeenCalledTimes(1);
        expect(createdVideos[0].removeAttribute).toHaveBeenCalledWith("src");
        expect(createdVideos[0].remove).toHaveBeenCalledTimes(1);
        expect(createdContexts).toHaveLength(0);
        expect(deps.alertError).toHaveBeenCalledTimes(1);
        const alerted = deps.alertError.mock.calls[0][0];
        expect(alerted instanceof Error ? alerted.message : alerted).toContain(expectedError);
    });

    it.each([
        { name: "clip.mp4", url: "data:video/mp4;base64,AQIDBA==" },
        { name: "voice.mp3", url: "data:audio/mp3;base64,AQIDBA==" },
    ])("previews $name with its own media type after Whisper", async ({ name, url }) => {
        deps.selectFileByDom.mockResolvedValueOnce([makeFile(name)]);
        deps.auxFetch.mockResolvedValueOnce(new Response("WEBVTT\n\n00:00.000 --> 00:01.000\nHello"));
        deps.requestChatData.mockResolvedValueOnce(
            streamingResponse(["```webvtt\nWEBVTT\n\n00:00.000 --> 00:01.000\nBonjour\n```"]).response,
        );

        mountSubtitle();
        await selectMode("whisper");
        clickButton(language.run);
        await flush(20);

        expect(target.querySelector("video")?.getAttribute("src")).toBe(url);
    });

    it("numbers only the timed cues of the SRT download, with or without an identifier line", async () => {
        const vtt = [
            "WEBVTT",
            "NOTE Translated from English",
            "intro\n00:00:00.000 --> 00:00:01.000\nBonjour",
            "NOTE\nThe speaker changes here",
            "00:00:01.000 --> 00:00:02.500\nSalut\nles amis",
        ].join("\n\n");
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("voice.wav")]);
        deps.auxFetch.mockResolvedValueOnce(new Response("WEBVTT\n\n00:00.000 --> 00:01.000\nHello"));
        deps.requestChatData.mockResolvedValueOnce(streamingResponse([`\`\`\`webvtt\n${vtt}\n\`\`\``]).response);

        mountSubtitle();
        await selectMode("whisper");
        clickButton(language.run);
        await flush();

        await expectSubtitles(
            vtt,
            "1\n00:00:00,000 --> 00:00:01,000\nBonjour\n\n2\n00:00:01,000 --> 00:00:02,500\nSalut\nles amis",
        );
    });

    it("closes AudioContext on decode failure without masking the original error when close() rejects", async () => {
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("clip.mp4")]);
        nextDecodeAudio = () => Promise.reject(new Error("corrupt audio stream"));
        nextCloseAudio = () => Promise.reject(new Error("close failed"));

        mountSubtitle();
        await selectMode("whisper");
        clickButton(language.run);
        await flush();

        expect(revokeObjectURL).toHaveBeenCalledTimes(1);
        expect(createdContexts).toHaveLength(1);
        expect(createdContexts[0].close).toHaveBeenCalledTimes(1);
        expect(deps.alertError).toHaveBeenCalledTimes(1);
        const alerted = deps.alertError.mock.calls[0][0];
        expect(alerted instanceof Error ? alerted.message : alerted).toBe("corrupt audio stream");
    });

    it("feeds the whole minute to local Whisper as overlapping 16 kHz mono windows", async () => {
        // Exercise the installed pipeline's windowing without loading any weights.
        const { AutomaticSpeechRecognitionPipeline } =
            await vi.importActual<typeof import("@huggingface/transformers")>("@huggingface/transformers");
        const processAudio = vi.fn((audio: Float32Array) => ({ input_features: audio }));
        const pipeline = new AutomaticSpeechRecognitionPipeline({
            task: "automatic-speech-recognition",
            processor: Object.assign(processAudio, {
                feature_extractor: { config: { sampling_rate: 16_000, chunk_length: 30, hop_length: 160 } },
            }),
            model: {
                config: { model_type: "whisper", max_source_positions: 1500 },
                generate: async () => [{ tolist: () => [] }],
                dispose: async () => {},
            },
            tokenizer: { _decode_asr: () => ["", { chunks: [] }] },
        } as unknown as ConstructorParameters<typeof AutomaticSpeechRecognitionPipeline>[0]);
        deps.pipeline.mockResolvedValueOnce(pipeline);
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("minute.wav")]);
        nextDecodeAudio = async (rate) => {
            const audio = fakeAudioBuffer(rate, 60 * rate);
            audio.getChannelData(1)[audio.length - 1] = -0.75;
            return audio;
        };
        deps.requestChatData.mockResolvedValueOnce(streamingResponse(["```webvtt\nWEBVTT\n```"]).response);

        mountSubtitle();
        await selectMode("whisperLocal");
        clickButton(language.run);
        await flush(30);

        expect(deps.alertError).not.toHaveBeenCalled();
        expect(processAudio.mock.calls.map(([audio]) => [audio.length, audio.at(-1)])).toEqual([
            [30 * 16_000, 0.5],
            [30 * 16_000, 0.5],
            [20 * 16_000, -0.25],
        ]);
    });

    it("decodes local video only once and disposes the Transformers pipeline on success and failure", async () => {
        const disposeSuccess = vi.fn(async () => {});
        const transcriberSuccess = Object.assign(
            vi.fn(async () => ({ chunks: [{ timestamp: [0, 1], text: "Local hello" }] })),
            { dispose: disposeSuccess },
        );
        deps.pipeline.mockResolvedValueOnce(transcriberSuccess);
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("clip.mp4")]);
        const { response } = streamingResponse([
            "```webvtt\nWEBVTT\n\n00:00:00.000 --> 00:00:01.000\nTranslated local\n```",
        ]);
        deps.requestChatData.mockResolvedValueOnce(response);

        mountSubtitle();
        await selectMode("whisperLocal");
        await choose(target.querySelector("select")!, "ko");
        clickButton(language.run);
        await flush(30);

        expect(transcriberSuccess).toHaveBeenCalledWith(
            expect.any(Float32Array),
            expect.objectContaining({ language: "ko" }),
        );
        expect(revokeObjectURL).toHaveBeenCalledTimes(1);
        expect(createdContexts).toHaveLength(1);
        expect(createdContexts[0].close).toHaveBeenCalledTimes(1);
        expect(disposeSuccess).toHaveBeenCalledTimes(1);
        expect(deps.requestChatData.mock.calls[0][2]).toBeInstanceOf(AbortSignal);
        expect(target.querySelector("pre")?.textContent).toContain("Translated local");

        // Inference failure still disposes pipeline without masking the inference error.
        clickButton(language.reset);
        const disposeFailure = vi.fn(() => Promise.reject(new Error("dispose failed")));
        const transcriberFailure = Object.assign(
            vi.fn(() => Promise.reject(new Error("onnx inference failed"))),
            { dispose: disposeFailure },
        );
        deps.pipeline.mockResolvedValueOnce(transcriberFailure);
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("voice.wav")]);

        await choose(target.querySelector("select")!, "en");
        clickButton(language.run);
        await flush(30);

        expect(transcriberFailure).toHaveBeenCalledWith(
            expect.any(Float32Array),
            expect.objectContaining({ language: "en" }),
        );
        expect(createdContexts).toHaveLength(2);
        expect(createdContexts[1].close).toHaveBeenCalledTimes(1);
        expect(disposeFailure).toHaveBeenCalledTimes(1);
        expect(deps.alertError).toHaveBeenCalledTimes(1);
        const alerted = deps.alertError.mock.calls[0][0];
        expect(alerted instanceof Error ? alerted.message : alerted).toBe("onnx inference failed");
    });

    it("cancels the local video decode without starting inference when the buffer arrives late", async () => {
        const decode = deferred<AudioBuffer>();
        nextDecodeAudio = () => decode.promise;
        const dispose = vi.fn(async () => {});
        const transcriber = Object.assign(vi.fn(), { dispose });
        deps.pipeline.mockResolvedValueOnce(transcriber);
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("clip.mp4")]);

        mountSubtitle();
        await selectMode("whisperLocal");
        clickButton(language.run);
        await flush();
        expect(createdContexts[0].decodeAudioData).toHaveBeenCalledTimes(1);

        clickButton(language.cancel);
        decode.resolve(fakeAudioBuffer(16_000));
        await flush(30);

        expect(createdContexts[0].close).toHaveBeenCalledTimes(1);
        expect(dispose).toHaveBeenCalledTimes(1);
        expect(transcriber).not.toHaveBeenCalled();
        expect(deps.requestChatData).not.toHaveBeenCalled();
        expect(deps.alertError).not.toHaveBeenCalled();
    });

    it("disposes a late-arriving pipeline when unmounted during model loading without starting decode", async () => {
        const pendingPipeline = deferred<{
            (...args: unknown[]): Promise<unknown>;
            dispose: ReturnType<typeof vi.fn>;
        }>();
        deps.pipeline.mockReturnValueOnce(pendingPipeline.promise);
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("voice.wav")]);

        mountSubtitle();
        await selectMode("whisperLocal");
        clickButton(language.run);
        await flush();

        expect(deps.pipeline).toHaveBeenCalledTimes(1);
        await unmountSubtitle();

        const dispose = vi.fn(async () => {});
        const infer = vi.fn(async () => ({ chunks: [] }));
        pendingPipeline.resolve(Object.assign(infer, { dispose }));
        await flush();

        expect(dispose).toHaveBeenCalledTimes(1);
        expect(createdContexts).toHaveLength(0);
        expect(infer).not.toHaveBeenCalled();
        expect(deps.requestChatData).not.toHaveBeenCalled();
        expect(deps.alertError).not.toHaveBeenCalled();
    });

    it("defers pipeline disposal until in-flight inference settles on unmount and suppresses late UI output", async () => {
        const pendingInference = deferred<{ chunks: { timestamp: [number, number]; text: string }[] }>();
        const dispose = vi.fn(async () => {});
        const transcriber = Object.assign(
            vi.fn(() => pendingInference.promise),
            { dispose },
        );
        deps.pipeline.mockResolvedValueOnce(transcriber);
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("voice.wav")]);

        mountSubtitle();
        await selectMode("whisperLocal");
        clickButton(language.run);
        await flush(20);

        expect(transcriber).toHaveBeenCalledTimes(1);
        expect(dispose).not.toHaveBeenCalled();

        // Unmount while inference is active: must NOT dispose concurrently.
        await unmountSubtitle();
        expect(dispose).not.toHaveBeenCalled();

        // Once inference settles, dispose runs once and no follow-up translation/UI work runs.
        pendingInference.resolve({ chunks: [{ timestamp: [0, 1], text: "Late transcript" }] });
        await flush();

        expect(dispose).toHaveBeenCalledTimes(1);
        expect(deps.requestChatData).not.toHaveBeenCalled();
        expect(deps.alertError).not.toHaveBeenCalled();
    });

    it("aborts auxFetch on Cancel and suppresses late responses without starting translation", async () => {
        const pendingFetch = deferred<Response>();
        let capturedSignal: AbortSignal | undefined;
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("voice.wav")]);
        deps.auxFetch.mockImplementationOnce((_op, _url, init) => {
            capturedSignal = init?.signal;
            return pendingFetch.promise;
        });

        mountSubtitle();
        await selectMode("whisper");
        clickButton(language.run);
        await flush();

        expect(capturedSignal).toBeInstanceOf(AbortSignal);
        expect(capturedSignal?.aborted).toBe(false);

        clickButton(language.cancel);
        expect(capturedSignal?.aborted).toBe(true);

        pendingFetch.resolve(new Response("WEBVTT\n\n00:00.000 --> 00:01.000\nLate text\n"));
        await flush();

        expect(deps.requestChatData).not.toHaveBeenCalled();
        expect(deps.alertError).not.toHaveBeenCalled();
        expect(target.querySelector("pre")).toBeNull();
    });

    it("aborts LLM mode requestChatData, cancels active stream reader, and releases probe video on unmount", async () => {
        const firstChunk = deferred<ReadableStreamReadResult<StreamResponseChunk>>();
        const readerCancel = vi.fn(async () => {});
        const readerRelease = vi.fn();
        const fakeStream = {
            getReader: () => ({
                read: vi.fn(() => firstChunk.promise),
                cancel: readerCancel,
                releaseLock: readerRelease,
            }),
        } as unknown as ReadableStream<StreamResponseChunk>;

        let capturedSignal: AbortSignal | undefined;
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("clip.mp4")]);
        deps.requestChatData.mockImplementationOnce(async (_arg, _mode, signal) => {
            capturedSignal = signal ?? undefined;
            return { type: "streaming", result: fakeStream };
        });

        mountSubtitle();
        clickButton(language.run);
        await flush();

        expect(createdVideos).toHaveLength(1);
        expect(createdVideos[0].pause).toHaveBeenCalledTimes(1);
        expect(createdVideos[0].removeAttribute).toHaveBeenCalledWith("src");
        expect(createdVideos[0].remove).toHaveBeenCalledTimes(1);
        expect(capturedSignal).toBeInstanceOf(AbortSignal);
        expect(capturedSignal?.aborted).toBe(false);

        await unmountSubtitle();
        expect(capturedSignal?.aborted).toBe(true);
        expect(readerCancel).toHaveBeenCalledTimes(1);

        firstChunk.resolve({ done: false, value: { "0": "late chunk" } });
        await flush();
        expect(readerRelease).toHaveBeenCalledTimes(1);
        expect(deps.alertError).not.toHaveBeenCalled();
    });
});
