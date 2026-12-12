import type { TransformersRequest, TransformersResponse, TransformersTask } from "./transformers.ts";

/**
 * The Transformers.js worker process: model loading, tokenization, image decoding, and ONNX inference
 * run here, outside the server's process (`onnxruntime-node` runs its native load and run calls
 * synchronously on the thread that asked, and ending a worker thread in the middle of one aborts the
 * whole process; a child process can be killed). One task at a time, sent by `transformers.ts` over
 * the IPC channel (`serialization: "advanced"`, so vectors cross as typed arrays). Model files come
 * from the package's default host into the folder named by the first argument; a task's failure is
 * its answer's `error`, and the process exits when the server's channel closes.
 */

type PipelineTask = "feature-extraction" | "summarization" | "image-to-text" | "text-generation";
type Pipeline = ((...args: unknown[]) => Promise<unknown>) & { dispose(): Promise<unknown> };

const SUMMARIZER_MODEL = "Xenova/distilbart-cnn-6-6";
const CAPTION_MODEL = "Xenova/vit-gpt2-image-captioning";

const [, , cacheDir, network] = process.argv;

type TransformersModule = typeof import("@huggingface/transformers");
let loaded: Promise<TransformersModule> | null = null;
/** The package, configured once: files from its default host into the save folder, no local model path. */
function transformers(): Promise<TransformersModule> {
    loaded ??= import("@huggingface/transformers").then((module) => {
        module.env.cacheDir = cacheDir;
        module.env.allowLocalModels = false;
        if (network === "none") {
            // Guard fetch so filesystem cache hits still work. Refuse redirects to keep requests on loopback.
            const fetch = module.env.fetch;
            module.env.fetch = async (input, init) => {
                if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(input).hostname)) {
                    throw new TypeError("Model worker: outbound request refused");
                }
                return fetch(input, { ...init, redirect: "error" });
            };
        }
        return module;
    });
    return loaded;
}

// The parent serializes tasks and ends the process when idle. Keep only the last successful
// pipeline, releasing it before loading another task or model, even if disposal itself fails.
let current: { task: PipelineTask; model: string; pipe: Pipeline; reused: boolean } | undefined;

async function disposePipeline(): Promise<void> {
    const previous = current;
    current = undefined;
    await previous?.pipe.dispose();
}

/**
 * Embeddings, summaries and captions use the browser's 8-bit weights. Generation uses the Node
 * default (`fp32`, `onnx/model.onnx`): the catalogue's generation models publish no
 * `model_quantized.onnx`, which is why they do not load in the browser at all.
 */
async function withPipeline<T>(
    task: PipelineTask,
    model: string,
    run: (pipe: Pipeline, module: TransformersModule) => Promise<T>,
): Promise<T> {
    const module = await transformers();
    if (current?.task === task && current.model === model) {
        current.reused = true;
    } else {
        await disposePipeline();
        const pipe = await module.pipeline(task, model, task === "text-generation" ? {} : { dtype: "q8" });
        current = { task, model, pipe: pipe as unknown as Pipeline, reused: false };
    }
    try {
        return await run(current.pipe, module);
    } catch (error) {
        await disposePipeline();
        throw error;
    }
}

async function embed(pipe: Pipeline, texts: string[]): Promise<Float32Array[]> {
    const { data } = (await pipe(texts, { pooling: "mean", normalize: true })) as { data: Float32Array };
    const lenPerText = data.length / texts.length;
    const vectors: Float32Array[] = [];
    for (let i = 0; i < texts.length; i++) {
        // A copy with its own buffer (the pipeline's tensor is one buffer for all texts).
        vectors.push(data.slice(i * lenPerText, (i + 1) * lenPerText));
    }
    return vectors;
}

async function handle(task: TransformersTask): Promise<Omit<TransformersResponse & { ok: true }, "id" | "ok">> {
    switch (task.kind) {
        case "embed":
            return {
                vectors: await withPipeline("feature-extraction", task.model, (pipe) => embed(pipe, task.texts)),
            };
        case "summarize":
            return {
                text: await withPipeline("summarization", SUMMARIZER_MODEL, async (pipe) => {
                    const output = (await pipe(task.text)) as { summary_text: string }[];
                    return output[0].summary_text;
                }),
            };
        case "caption":
            return {
                text: await withPipeline("image-to-text", CAPTION_MODEL, async (pipe, module) => {
                    // The image is decoded here from the data URI (no network read of a `data:` URL).
                    const comma = task.dataUrl.indexOf(",");
                    const mime = /^data:([^;,]*)/.exec(task.dataUrl)?.[1] || "image/png";
                    const bytes = Buffer.from(task.dataUrl.slice(comma + 1), "base64");
                    const image = await module.RawImage.fromBlob(new Blob([bytes], { type: mime }));
                    const output = (await pipe(image)) as { generated_text: string }[];
                    return output[0].generated_text;
                }),
            };
        case "generate":
            return {
                text: await withPipeline("text-generation", task.model, async (pipe) => {
                    const output = (await pipe(task.text, task.config)) as { generated_text: unknown }[];
                    const text = output[0]?.generated_text;
                    return typeof text === "string" ? text : "";
                }),
            };
    }
}

const send = (response: TransformersResponse) => {
    // The server went away between the task and its answer: nothing to tell.
    if (process.connected) {
        process.send!({
            ...response,
            loadedModels: current ? [current.model] : [],
            reusedPipeline: current?.reused ?? false,
        });
    }
};

process.on("message", (request: TransformersRequest) => {
    handle(request.task).then(
        (result) => send({ id: request.id, ok: true, ...result }),
        (error: unknown) =>
            send({ id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) }),
    );
});
// The server ended (or closed the channel): so does this process.
process.on("disconnect", () => process.exit(0));
