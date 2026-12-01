// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import type { requestDataResponse, StreamResponseChunk } from "src/ts/process/request/request";

const deps = vi.hoisted(() => ({
    selectFileByDom: vi.fn<typeof import("src/ts/util").selectFileByDom>(),
    auxFetch: vi.fn<typeof import("src/ts/network/auxFetch").auxFetch>(),
    requestChatData: vi.fn<typeof import("src/ts/process/request/request").requestChatData>(),
    alertError: vi.fn<typeof import("src/ts/alert").alertError>(),
    pipeline: vi.fn(),
    encodeBuffer: vi.fn(() => new Int8Array([1, 2, 3])),
    flush: vi.fn(() => new Int8Array([4])),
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
    pipeline: deps.pipeline,
}));
vi.mock("@breezystack/lamejs", () => ({
    Mp3Encoder: class MockMp3Encoder {
        encodeBuffer = deps.encodeBuffer;
        flush = deps.flush;
    },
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
let nextDecodeAudio: () => Promise<AudioBuffer>;
let nextCloseAudio: () => Promise<void>;
let createObjectURL: ReturnType<typeof vi.spyOn>;
let revokeObjectURL: ReturnType<typeof vi.spyOn>;
let originalAudioContext: typeof globalThis.AudioContext;
let originalAudio: typeof globalThis.Audio;

function fakeAudioBuffer(samples = 4): AudioBuffer {
    const ch0 = new Float32Array(samples).fill(0.25);
    const ch1 = new Float32Array(samples).fill(-0.25);
    return {
        numberOfChannels: 2,
        getChannelData: (index: number) => (index === 0 ? ch0 : ch1),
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

async function selectMode(nextMode: "llm" | "whisper" | "whisperLocal") {
    await flush();
    const selects = [...target.querySelectorAll("select")];
    const modeSelect = selects.at(-1)!;
    // happy-dom does not match `:checked` on `<option>` elements; Svelte 5's `bind:value` queries `:checked`.
    const rawQuerySelector = modeSelect.querySelector.bind(modeSelect);
    modeSelect.querySelector = ((selector: string) =>
        selector === ":checked"
            ? ([...modeSelect.options].find((option) => option.selected) ?? null)
            : rawQuerySelector(selector)) as typeof modeSelect.querySelector;
    modeSelect.value = nextMode;
    modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(modeSelect.value).toBe(nextMode);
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

async function flush(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    flushSync();
    await Promise.resolve();
    await Promise.resolve();
    flushSync();
}

beforeEach(() => {
    vi.useFakeTimers();
    installFlatDatabaseWithChats({ language: "en" });
    for (const dep of Object.values(deps)) dep.mockReset();
    deps.encodeBuffer.mockImplementation(() => new Int8Array([1, 2, 3]));
    deps.flush.mockImplementation(() => new Int8Array([4]));

    createdVideos = [];
    createdContexts = [];
    nextVideoDuration = 65;
    nextVideoPlay = async () => {};
    nextDecodeAudio = async () => fakeAudioBuffer();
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
        decodeAudioData = vi.fn(() => nextDecodeAudio());
        close = vi.fn(() => nextCloseAudio());
        constructor() {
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

describe("PlaygroundSubtitle resource cleanup and abort lifecycle", () => {
    it("cleans up probe video, blob URL, and AudioContext on Whisper video success and passes AbortSignal", async () => {
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("clip.mp4")]);
        deps.auxFetch.mockResolvedValueOnce(new Response("WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n"));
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

        expect(deps.auxFetch).toHaveBeenCalledTimes(1);
        const auxInit = deps.auxFetch.mock.calls[0][2];
        expect(auxInit?.signal).toBeInstanceOf(AbortSignal);
        expect(auxInit?.signal?.aborted).toBe(false);

        expect(deps.requestChatData).toHaveBeenCalledTimes(1);
        expect(deps.requestChatData.mock.calls[0][2]).toBe(auxInit?.signal);
        expect(target.querySelector("pre")?.textContent).toContain("Bonjour");
        expect(deps.alertError).not.toHaveBeenCalled();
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

    it("closes both AudioContexts and disposes the local Transformers pipeline on success and failure", async () => {
        const disposeSuccess = vi.fn(async () => {});
        const transcriberSuccess = Object.assign(
            vi.fn(async () => ({ chunks: [{ timestamp: [0, 1], text: "Local hello" }] })),
            { dispose: disposeSuccess },
        );
        deps.pipeline.mockResolvedValueOnce(transcriberSuccess);
        deps.selectFileByDom.mockResolvedValueOnce([makeFile("clip.mp4")]);
        const { response } = streamingResponse(["```webvtt\nWEBVTT\n\n0 --> 1\nTranslated local\n```"]);
        deps.requestChatData.mockResolvedValueOnce(response);

        mountSubtitle();
        await selectMode("whisperLocal");
        clickButton(language.run);
        await flush(30);

        expect(revokeObjectURL).toHaveBeenCalledTimes(1);
        expect(createdContexts).toHaveLength(2);
        expect(createdContexts[0].close).toHaveBeenCalledTimes(1);
        expect(createdContexts[1].close).toHaveBeenCalledTimes(1);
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

        clickButton(language.run);
        await flush(30);

        expect(createdContexts).toHaveLength(3);
        expect(createdContexts[2].close).toHaveBeenCalledTimes(1);
        expect(disposeFailure).toHaveBeenCalledTimes(1);
        expect(deps.alertError).toHaveBeenCalledTimes(1);
        const alerted = deps.alertError.mock.calls[0][0];
        expect(alerted instanceof Error ? alerted.message : alerted).toBe("onnx inference failed");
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
