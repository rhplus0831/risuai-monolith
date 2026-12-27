import { debugLog } from "../diagnostics/debugLog";
import type {
    TextToAudioPipeline,
    FeatureExtractionPipeline,
    TextGenerationOutput,
    TextGenerationPipeline,
} from "@huggingface/transformers";
import { language } from "src/lang";
import { alertError, alertNormal, alertWait } from "src/ts/alert";
import { loadAsset } from "src/ts/globalApi.svelte";
import { saveAssets } from "src/ts/storage/assetQueue";
import { selectSingleFileHandle, asBuffer } from "src/ts/util";
import { readZipEntry, readZipIndex, type ZipFileIndex } from "./zipFile";
import { v4 } from "uuid";
import type { OnnxModelFiles } from "../../../shared/settings.ts";

/**
 * The tab's Transformers.js wrappers. Model files come from the mirror at `env.localModelPath` and are
 * kept in Cache Storage (`tfCache`) when available; an imported VITS model's files are served from the
 * tab's assets while `runVITS` holds that model (`tfMap`). Embedding and VITS each keep one shared
 * pipeline (`createPipelineHolder`). The server runs its own copy of the models in a child process
 * (`server/src/prompt/transformers.ts`) and shares no files with this.
 */

/** The generation options of the text-generation pipeline; the package stopped exporting the type by name. */
type TextGenerationConfig = NonNullable<Parameters<TextGenerationPipeline["_call"]>[1]>;
let tfLoaded = false;
/**
 * Model URL -> asset id, one map per held imported VITS pipeline: two pipelines of the same model can
 * be held at once, and releasing one must leave the other's entries.
 */
const tfMap = new Set<Map<string, string>>();
export async function initTransformers() {
    if (tfLoaded) {
        return;
    }
    const { env } = await import("@huggingface/transformers");
    // Model loading can continue uncached when Cache Storage is absent or cannot open.
    let tfCache: Cache | undefined;
    try {
        tfCache = await globalThis.caches?.open("tfCache");
    } catch (error) {
        debugLog("Could not open the Transformers model cache", error);
    }
    env.localModelPath = "https://sv.risuai.xyz/transformers/";
    env.useBrowserCache = false;
    env.useFSCache = false;
    env.useCustomCache = true;
    env.allowLocalModels = true;
    env.customCache = {
        put: async (url: URL | string, response: Response) => {
            await tfCache?.put(url, response);
        },
        match: async (url: URL | string) => {
            if (typeof url === "string") {
                for (const files of tfMap) {
                    const assetId = files.get(url);
                    if (assetId !== undefined) return new Response(asBuffer(await loadAsset(assetId)));
                }
            }
            return await tfCache?.match(url);
        },
    };
    tfLoaded = true;
    debugLog("transformers loaded");
}

type GeneratorSlot = {
    model: string;
    device: "webgpu" | "wasm";
    idle?: { generator: TextGenerationPipeline; timer: ReturnType<typeof setTimeout> };
};
let generation: GeneratorSlot | undefined;

async function releaseGenerator(generator: TextGenerationPipeline) {
    try {
        await generator.dispose();
    } catch (error) {
        debugLog("Could not dispose text generator", error);
    }
}

/**
 * Text generation for `requestWebLLM` returns the first output, prompt included. Reuse one idle
 * pipeline for five minutes. Overlapping requests keep exclusive use of their own generators,
 * and only the latest request can leave its generator in the cache. An optional `abortSignal`
 * stops loading/generation via `InterruptableStoppingCriteria` and rejects with `AbortError`.
 */
export const runTransformers = async (
    baseText: string,
    model: string,
    config: TextGenerationConfig,
    device: GeneratorSlot["device"] = "wasm",
    abortSignal?: AbortSignal | null,
) => {
    const throwIfAborted = () => {
        if (abortSignal?.aborted) {
            throw new DOMException("Aborted", "AbortError");
        }
    };
    throwIfAborted();
    await initTransformers();
    throwIfAborted();
    const { pipeline, InterruptableStoppingCriteria, StoppingCriteriaList } = await import("@huggingface/transformers");
    throwIfAborted();
    const previous = generation;
    const current: GeneratorSlot = { model, device };
    generation = current;
    let generator: TextGenerationPipeline | undefined;
    let removeAbort: (() => void) | undefined;
    try {
        if (previous?.idle) {
            clearTimeout(previous.idle.timer);
            if (previous.model === model && previous.device === device) generator = previous.idle.generator;
            else await releaseGenerator(previous.idle.generator);
        }
        throwIfAborted();
        generator ??= await pipeline("text-generation", model, { device });
        throwIfAborted();
        let runConfig = config;
        if (abortSignal) {
            const stopper = new InterruptableStoppingCriteria();
            const onAbort = () => stopper.interrupt();
            abortSignal.addEventListener("abort", onAbort, { once: true });
            removeAbort = () => abortSignal.removeEventListener("abort", onAbort);
            const existing = config.stopping_criteria;
            const stopping_criteria = !existing
                ? [stopper]
                : existing instanceof StoppingCriteriaList
                  ? [...existing, stopper]
                  : Array.isArray(existing)
                    ? [...existing, stopper]
                    : [existing, stopper];
            runConfig = { ...config, stopping_criteria };
        }
        const output = (await generator(baseText, runConfig)) as TextGenerationOutput;
        throwIfAborted();
        if (generation === current) {
            const timer = setTimeout(() => {
                generation = undefined;
                void releaseGenerator(generator);
            }, 5 * 60_000);
            current.idle = { generator, timer };
        }
        return output[0];
    } finally {
        removeAbort?.();
        if (!current.idle) {
            if (generation === current) generation = undefined;
            if (generator) await releaseGenerator(generator);
        }
    }
};

/** `users` counts the calls from picking the slot, so also while it loads, until their run settles. */
type PipelineSlot<T> = { key: string; users: number; loading?: Promise<T>; loaded?: T };

/**
 * Shares one loaded pipeline between the calls with its key and returns the function that runs a call
 * on it. A call with another key replaces the slot at once: an idle old pipeline is disposed before the
 * new one loads, so two idle models are never held, and one in use is disposed by its last call, which
 * does not wait for it. A rejected idle disposal or load rejects the calls waiting on the new slot and
 * clears it, so the next call loads again.
 */
function createPipelineHolder<T extends { dispose(): Promise<void> }>() {
    let current: PipelineSlot<T> | undefined;

    async function load(slot: PipelineSlot<T>, previous: PipelineSlot<T> | undefined, loader: () => Promise<T>) {
        try {
            if (previous?.users === 0) await previous.loaded?.dispose();
            slot.loaded = await loader();
            return slot.loaded;
        } catch (error) {
            if (current === slot) current = undefined;
            throw error;
        }
    }

    async function release(slot: PipelineSlot<T>) {
        try {
            await slot.loaded?.dispose();
        } catch (error) {
            debugLog("Could not dispose replaced pipeline", error);
        }
    }

    return async <R>(key: string, loader: () => Promise<T>, run: (pipeline: T) => Promise<R>): Promise<R> => {
        let slot = current;
        if (slot?.key !== key) {
            const previous = current;
            slot = current = { key, users: 0 };
            slot.loading = load(slot, previous, loader);
        }
        slot.users++;
        try {
            return await run(await slot.loading);
        } finally {
            slot.users--;
            if (slot.users === 0 && slot !== current) void release(slot);
        }
    };
}

type EmbeddingModel =
    | "Xenova/all-MiniLM-L6-v2"
    | "nomic-ai/nomic-embed-text-v1.5"
    | "Xenova/bge-small-en-v1.5"
    | "Xenova/bge-m3"
    | "Xenova/paraphrase-multilingual-MiniLM-L12-v2"
    | "HyperBlaze/BGE-m3-ko";
type EmbeddingDevice = "webgpu" | "wasm";
const withExtractor = createPipelineHolder<FeatureExtractionPipeline>();

/**
 * One normalized, mean-pooled vector per text, with 8-bit weights on `device`. Callers cache the
 * vectors (`hypaVector`). Calls with the same model and device share one extractor. A switch disposes
 * the old one first when it is idle, and rejects if that fails; otherwise its last call disposes it.
 * A failed disposal or load leaves the next call free to reload either model.
 */
export const runEmbedding = async (
    texts: string[],
    model: EmbeddingModel = "Xenova/all-MiniLM-L6-v2",
    device: EmbeddingDevice,
): Promise<Float32Array[]> => {
    await initTransformers();
    const { pipeline } = await import("@huggingface/transformers");
    const result = await withExtractor(
        `${device}:${model}`,
        async () => {
            const extractor = await pipeline<"feature-extraction">("feature-extraction", model, {
                // Default dtype for webgpu is fp32, so we can use q8, which is the default dtype in wasm.
                dtype: "q8",
                device,
                progress_callback: (progress) => {
                    debugLog(progress);
                },
            });
            debugLog("extractor loaded");
            return extractor;
        },
        (extractor) => extractor(texts, { pooling: "mean", normalize: true }),
    );
    const data = result.data as Float32Array;
    const lenPerText = data.length / texts.length;
    const vectors: Float32Array[] = [];
    for (let i = 0; i < texts.length; i++) {
        // IndexedDB clones the whole backing buffer for each hypaVector record.
        vectors.push(data.slice(i * lenPerText, (i + 1) * lenPerText));
    }
    return vectors;
};

const withSynthesizer = createPipelineHolder<{ speak: TextToAudioPipeline; dispose(): Promise<void> }>();

/** Loads a voice, with an imported model's files in `tfMap` until it is disposed or fails to load. */
async function loadSynthesizer(modelData: string | OnnxModelFiles) {
    const { pipeline, env } = await import("@huggingface/transformers");
    const id = typeof modelData === "string" ? modelData : modelData.id;
    const files = new Map<string, string>();
    if (typeof modelData !== "string") {
        for (const [key, asset] of Object.entries(modelData.files)) {
            const fileURL = env.localModelPath + id + "/" + key;
            files.set(fileURL, asset);
            files.set(location.origin + fileURL, asset);
        }
    }
    tfMap.add(files);
    try {
        const speak = await pipeline<"text-to-speech">("text-to-speech", id);
        return {
            speak,
            // A voice that fails to release must not stop the next one from speaking.
            dispose: async () => {
                try {
                    await speak.dispose();
                } catch (error) {
                    debugLog("Could not dispose speech synthesizer", error);
                } finally {
                    tfMap.delete(files);
                }
            },
        };
    } catch (error) {
        tfMap.delete(files);
        throw error;
    }
}

export type { OnnxModelFiles } from "../../../shared/settings.ts";

/**
 * Synthesizes `text` and returns the WAV bytes, or undefined without a model. Calls with the same model
 * id share one synthesizer; after a switch the old one is disposed once no call uses it, and a failed
 * disposal is only logged. Playback belongs to `tts.ts`, whose registry `stopTTS` stops.
 */
export const runVITS = async (
    text: string,
    modelData: string | OnnxModelFiles = "Xenova/mms-tts-eng",
): Promise<ArrayBuffer | undefined> => {
    await initTransformers();
    const { WaveFile } = await import("wavefile");
    if (modelData === null) {
        return;
    }
    const out = await withSynthesizer(
        typeof modelData === "string" ? modelData : modelData.id,
        () => loadSynthesizer(modelData),
        ({ speak }) => speak(text, {}),
    );
    const wav = new WaveFile();
    wav.fromScratch(1, out.sampling_rate, "32f", out.audio);
    return asBuffer(wav.toBuffer().buffer);
};

/**
 * The largest zip member a model import stores: one record of the batch write route must fit the
 * server's 100 MiB body limit, with room for its framing.
 */
export const MAX_ONNX_MEMBER_BYTES = 100 * 1024 * 1024 - 64 * 1024;

/**
 * Imports a VITS/ONNX model zip: the picked `File` is read by its central directory (`zipFile.ts`),
 * each kept member read and inflated only when its save slot is free, and the members written in
 * batches. A member over {@link MAX_ONNX_MEMBER_BYTES} is skipped with a message. Undefined when
 * nothing is picked or the import fails (alerted).
 */
export const registerOnnxModel = async (): Promise<OnnxModelFiles> => {
    const id = v4().replace(/-/g, "");

    const modelFile = await selectSingleFileHandle(["zip"]);

    if (!modelFile) {
        return;
    }

    let index: ZipFileIndex;
    try {
        index = await readZipIndex(modelFile);
    } catch (error) {
        console.error(error);
        alertError(language.errors.onnxZipInvalid);
        return;
    }

    const members = index.entries.filter(
        (entry) =>
            !entry.directory &&
            (entry.name.endsWith(".onnx") || entry.compressedSize < 10_000_000 || entry.name.includes(".git")),
    );
    const isTooLarge = (entry: (typeof members)[number]) =>
        entry.uncompressedSize > MAX_ONNX_MEMBER_BYTES || entry.compressedSize > MAX_ONNX_MEMBER_BYTES;
    const skipped = members.filter(isTooLarge);
    const kept = members.filter((entry) => !isTooLarge(entry));

    let fids: string[];
    try {
        alertWait(language.onnxSaving);
        // Members can be large: two loaded at a time besides the batch being written.
        fids = await saveAssets(
            kept.map((entry) => ({ load: () => readZipEntry(modelFile, index, entry) })),
            { concurrency: 2 },
        );
    } catch (error) {
        console.error(error);
        alertError(`${error}`);
        return;
    }

    let fileIdMapped: { [key: string]: string } = {};
    for (let i = 0; i < kept.length; i++) {
        let url = kept[i].name;
        if (url.startsWith("/")) {
            url = url.substring(1);
        }
        fileIdMapped[url] = fids[i];
    }

    alertNormal(
        skipped.length > 0
            ? language.onnxFilesSkipped
                  .replace("{count}", String(skipped.length))
                  .replace("{names}", skipped.map((entry) => entry.name).join(", "))
            : language.successImport,
    );

    return {
        files: fileIdMapped,
        name: modelFile.name,
        id: id,
    };
};
