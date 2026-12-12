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
 * kept in Cache Storage (`tfCache`) when available; an imported VITS model's
 * files are served from the tab's assets (`tfMap`, filled by `runVITS`). The server runs its own copy
 * of the models in a child process (`server/src/prompt/transformers.ts`) and shares no files with this.
 */

/** The generation options of the text-generation pipeline; the package stopped exporting the type by name. */
type TextGenerationConfig = NonNullable<Parameters<TextGenerationPipeline["_call"]>[1]>;
let tfLoaded = false;
let tfMap: { [key: string]: string } = {};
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
                if (Object.keys(tfMap).includes(url)) {
                    const assetId = tfMap[url];
                    return new Response(asBuffer(await loadAsset(assetId)));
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
 * and only the latest request can leave its generator in the cache.
 */
export const runTransformers = async (
    baseText: string,
    model: string,
    config: TextGenerationConfig,
    device: GeneratorSlot["device"] = "wasm",
) => {
    await initTransformers();
    const { pipeline } = await import("@huggingface/transformers");
    const previous = generation;
    const current: GeneratorSlot = { model, device };
    generation = current;
    let generator: TextGenerationPipeline | undefined;
    if (previous?.idle) {
        clearTimeout(previous.idle.timer);
        if (previous.model === model && previous.device === device) generator = previous.idle.generator;
        else await releaseGenerator(previous.idle.generator);
    }
    generator ??= await pipeline("text-generation", model, { device });
    try {
        const output = (await generator(baseText, config)) as TextGenerationOutput;
        if (generation === current) {
            const timer = setTimeout(() => {
                generation = undefined;
                void releaseGenerator(generator);
            }, 5 * 60_000);
            current.idle = { generator, timer };
        }
        return output[0];
    } finally {
        if (!current.idle) await releaseGenerator(generator);
    }
};

type EmbeddingModel =
    | "Xenova/all-MiniLM-L6-v2"
    | "nomic-ai/nomic-embed-text-v1.5"
    | "Xenova/bge-small-en-v1.5"
    | "Xenova/bge-m3"
    | "Xenova/paraphrase-multilingual-MiniLM-L12-v2"
    | "HyperBlaze/BGE-m3-ko";
type EmbeddingDevice = "webgpu" | "wasm";
let cachedExtractor: { model: EmbeddingModel; device: EmbeddingDevice; pipeline: FeatureExtractionPipeline } | null =
    null;

/**
 * One normalized, mean-pooled vector per text, with 8-bit weights on `device`. Callers cache the
 * vectors (`hypaVector`). A model or device switch evicts the extractor before disposal so a failed
 * disposal or load leaves the next call free to reload either model.
 */
export const runEmbedding = async (
    texts: string[],
    model: EmbeddingModel = "Xenova/all-MiniLM-L6-v2",
    device: EmbeddingDevice,
): Promise<Float32Array[]> => {
    await initTransformers();
    const { pipeline } = await import("@huggingface/transformers");
    if (!cachedExtractor || cachedExtractor.model !== model || cachedExtractor.device !== device) {
        const previous = cachedExtractor;
        cachedExtractor = null;
        if (previous) await previous.pipeline.dispose();
        const extractor = await pipeline<"feature-extraction">("feature-extraction", model, {
            // Default dtype for webgpu is fp32, so we can use q8, which is the default dtype in wasm.
            dtype: "q8",
            device,
            progress_callback: (progress) => {
                debugLog(progress);
            },
        });
        cachedExtractor = { model, device, pipeline: extractor };
        debugLog("extractor loaded");
    }
    const result = await cachedExtractor.pipeline(texts, { pooling: "mean", normalize: true });
    const data = result.data as Float32Array;
    const lenPerText = data.length / texts.length;
    const vectors: Float32Array[] = [];
    for (let i = 0; i < texts.length; i++) {
        // IndexedDB clones the whole backing buffer for each hypaVector record.
        vectors.push(data.slice(i * lenPerText, (i + 1) * lenPerText));
    }
    return vectors;
};

let synthesizer: { id: string; speak: TextToAudioPipeline } | undefined;

export type { OnnxModelFiles } from "../../../shared/settings.ts";

/**
 * Synthesizes `text` and returns the WAV bytes, or undefined without a model. Playback belongs to
 * `tts.ts`, whose registry `stopTTS` stops.
 */
export const runVITS = async (
    text: string,
    modelData: string | OnnxModelFiles = "Xenova/mms-tts-eng",
): Promise<ArrayBuffer | undefined> => {
    await initTransformers();
    const { WaveFile } = await import("wavefile");
    const { pipeline, env } = await import("@huggingface/transformers");
    if (modelData === null) {
        return;
    }
    const id = typeof modelData === "string" ? modelData : modelData.id;
    if (synthesizer?.id !== id) {
        if (typeof modelData !== "string") {
            for (const [key, asset] of Object.entries(modelData.files)) {
                const fileURL = env.localModelPath + id + "/" + key;
                tfMap[fileURL] = asset;
                tfMap[location.origin + fileURL] = asset;
            }
        }
        const speak = await pipeline<"text-to-speech">("text-to-speech", id);
        synthesizer = { id, speak };
    }
    const out = await synthesizer.speak(text, {});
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
