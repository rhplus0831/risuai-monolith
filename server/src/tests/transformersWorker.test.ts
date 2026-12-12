// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import type { TransformersRequest, TransformersResponse, TransformersTask } from "../prompt/transformers.ts";

const pipeline = vi.hoisted(() => vi.fn());
vi.mock("@huggingface/transformers", () => ({
    env: {},
    pipeline,
    RawImage: { fromBlob: (image: Blob) => image.text() },
}));

// Exercise the actual worker's IPC handlers with an in-memory channel and no downloads.
async function startWorker() {
    const channel = new EventEmitter();
    vi.stubGlobal("process", {
        ...process,
        connected: true,
        on: channel.on.bind(channel),
        send: (reply: TransformersResponse) => channel.emit("reply", reply),
    });
    await import("../prompt/transformersWorker.ts");
    let id = 0;
    return (task: TransformersTask) =>
        new Promise<TransformersResponse>((resolve) => {
            channel.once("reply", resolve);
            channel.emit("message", { id: ++id, task } satisfies TransformersRequest);
        });
}

afterEach(() => {
    vi.unstubAllGlobals();
    pipeline.mockReset();
    vi.resetModules();
});

const summary = "Xenova/distilbart-cnn-6-6";
const caption = "Xenova/vit-gpt2-image-captioning";

it("reuses a single pipeline for consecutive tasks with fresh inputs and generation options", async () => {
    const request = await startWorker();
    let live = 0;
    let peak = 0;
    pipeline.mockImplementation(async (kind: string) => {
        peak = Math.max(peak, ++live);
        return Object.assign(
            async (input: string, options?: { temperature: number }) => {
                if (kind === "feature-extraction") return { data: Float32Array.of(1, 2) };
                if (kind === "summarization") return [{ summary_text: input }];
                return [{ generated_text: input + (options?.temperature ?? "") }];
            },
            {
                dispose: async () => {
                    live--;
                },
            },
        );
    });

    const replies = [
        await request({ kind: "summarize", text: "A" }),
        await request({ kind: "summarize", text: "B" }),
        await request({ kind: "caption", dataUrl: "data:image/png;base64,Qw==" }),
        await request({ kind: "caption", dataUrl: "data:image/png;base64,RA==" }),
        // Same model, different task. Even the weights differ for generation.
        await request({ kind: "generate", model: caption, text: "E", config: { temperature: 1 } }),
        await request({ kind: "generate", model: caption, text: "F", config: { temperature: 2 } }),
        await request({ kind: "generate", model: "other", text: "G", config: {} }),
        await request({ kind: "embed", model: "other", texts: ["H"] }),
        await request({ kind: "embed", model: "other", texts: ["I"] }),
    ];
    expect(pipeline).toHaveBeenCalledTimes(5);
    expect(pipeline.mock.calls).toEqual([
        ["summarization", summary, { dtype: "q8" }],
        ["image-to-text", caption, { dtype: "q8" }],
        ["text-generation", caption, {}],
        ["text-generation", "other", {}],
        ["feature-extraction", "other", { dtype: "q8" }],
    ]);
    expect({ live, peak }).toEqual({ live: 1, peak: 1 });
    const reply = (id: number, model: string, reusedPipeline: boolean, text?: string) => ({
        id,
        ok: true,
        loadedModels: [model],
        reusedPipeline,
        ...(text === undefined ? { vectors: [Float32Array.of(1, 2)] } : { text }),
    });
    expect(replies).toEqual([
        reply(1, summary, false, "A"),
        reply(2, summary, true, "B"),
        reply(3, caption, false, "C"),
        reply(4, caption, true, "D"),
        reply(5, caption, false, "E1"),
        reply(6, caption, true, "F2"),
        reply(7, "other", false, "G"),
        reply(8, "other", false),
        reply(9, "other", true),
    ]);
});

it("drops failed loads, failed inference and rejected disposals before retrying", async () => {
    const request = await startWorker();
    const run = vi.fn(async () => [{ summary_text: "ok" }]);
    const dispose = vi.fn(async () => {});
    pipeline.mockRejectedValueOnce(new Error("load")).mockResolvedValue(Object.assign(run, { dispose }));
    const task = { kind: "summarize", text: "sample" } as const;
    const failed = (error: string) => ({ ok: false, error, loadedModels: [], reusedPipeline: false });
    const loaded = { ok: true, text: "ok", loadedModels: [summary], reusedPipeline: false };
    expect(await request(task)).toMatchObject(failed("load"));
    expect(await request(task)).toMatchObject(loaded);
    run.mockRejectedValueOnce(new Error("inference"));
    expect(await request(task)).toMatchObject(failed("inference"));
    expect(await request(task)).toMatchObject(loaded);
    dispose.mockRejectedValueOnce(new Error("dispose"));
    expect(await request({ kind: "embed", model: "other", texts: ["a"] })).toMatchObject(failed("dispose"));
    expect(await request(task)).toMatchObject(loaded);
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(pipeline).toHaveBeenCalledTimes(4);
});
