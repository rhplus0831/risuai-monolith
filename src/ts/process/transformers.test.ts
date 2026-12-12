import { afterEach, beforeEach, expect, it, vi } from "vitest";

const pipeline = vi.hoisted(() => vi.fn());
vi.mock("@huggingface/transformers", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@huggingface/transformers")>()),
    env: {},
    pipeline,
}));
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

beforeEach(() => {
    vi.stubGlobal("caches", { open: async () => ({}) });
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    pipeline.mockReset();
    vi.resetModules();
});

function generator() {
    const generate = vi.fn(async (text: string) => [{ generated_text: text + "!" }, { generated_text: "extra" }]);
    return Object.assign(generate, { dispose: vi.fn(async () => {}) });
}

it("reuses one idle generator until its model or device changes or it expires", async () => {
    const { runTransformers } = await import("./transformers");
    vi.useFakeTimers();
    const first = generator();
    const gpu = generator();
    const second = generator();
    pipeline.mockResolvedValueOnce(first).mockResolvedValueOnce(gpu).mockResolvedValueOnce(second);
    await expect(runTransformers("one", "first", {})).resolves.toEqual({ generated_text: "one!" });
    await expect(runTransformers("two", "first", { max_new_tokens: 1 })).resolves.toEqual({ generated_text: "two!" });
    expect(pipeline).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenLastCalledWith("two", { max_new_tokens: 1 });

    await runTransformers("three", "first", {}, "webgpu");
    expect(first.dispose).toHaveBeenCalledOnce();
    expect(pipeline).toHaveBeenLastCalledWith("text-generation", "first", { device: "webgpu" });
    await runTransformers("four", "second", {}, "webgpu");
    expect(gpu.dispose).toHaveBeenCalledOnce();
    expect(second.dispose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(second.dispose).toHaveBeenCalledOnce();
});

it("disposes a failed generator without losing the original error or poisoning the retry", async () => {
    const { runTransformers } = await import("./transformers");
    vi.useFakeTimers();
    const first = generator();
    const failure = new Error("inference failed");
    first.mockRejectedValueOnce(failure);
    first.dispose.mockRejectedValueOnce(new Error("release failed"));
    pipeline.mockResolvedValueOnce(first).mockResolvedValueOnce(generator());
    await expect(runTransformers("one", "model", {})).rejects.toBe(failure);
    expect(first.dispose).toHaveBeenCalledOnce();
    await expect(runTransformers("two", "model", {})).resolves.toEqual({ generated_text: "two!" });
    expect(pipeline).toHaveBeenCalledTimes(2);
});

it("leaves an overlapping generator alone until its own request finishes", async () => {
    const { runTransformers } = await import("./transformers");
    vi.useFakeTimers();
    const first = generator();
    const second = generator();
    first.mockImplementationOnce(async () => {
        await runTransformers("two", "second", {});
        expect(first.dispose).not.toHaveBeenCalled();
        return [{ generated_text: "one!" }];
    });
    pipeline.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await expect(runTransformers("one", "first", {})).resolves.toEqual({ generated_text: "one!" });
    expect(first.dispose).toHaveBeenCalledOnce();
    await runTransformers("three", "second", {});
    expect(second).toHaveBeenCalledTimes(2);
});

function extractor(value: number) {
    const dispose = vi.fn(async () => {});
    return Object.assign(
        async () => {
            if (dispose.mock.calls.length) throw new Error("extractor disposed");
            return { data: Float32Array.of(value) };
        },
        { dispose },
    );
}

const mini = "Xenova/all-MiniLM-L6-v2";

it("keeps one vector's bytes per individually cloned embedding record", async () => {
    const { runEmbedding } = await import("./transformers");
    const texts = Array.from({ length: 50 }, (_, i) => String(i));
    const data = Float32Array.from({ length: texts.length * 384 }, (_, i) => i);
    pipeline.mockResolvedValueOnce(async () => ({ data }));

    const vectors = await runEmbedding(texts, mini, "wasm");
    const stored = vectors.map((embedding, i) => structuredClone({ content: texts[i], embedding }));
    expect(stored.reduce((sum, record) => sum + record.embedding.buffer.byteLength, 0)).toBe(data.byteLength);
    expect(new Set(vectors.map((vector) => vector.buffer)).size).toBe(texts.length);
    for (const [i, { embedding }] of stored.entries()) {
        expect(embedding).toEqual(data.slice(i * 384, (i + 1) * 384));
    }
});

it.each(["absent", "rejected"])("loads WASM embeddings uncached when Cache Storage is %s", async (state) => {
    vi.stubGlobal(
        "caches",
        state === "absent" ? undefined : { open: vi.fn().mockRejectedValue(new Error("Cache unavailable")) },
    );
    const { runEmbedding } = await import("./transformers");
    pipeline.mockResolvedValueOnce(extractor(3));
    await expect(runEmbedding(["local"], mini, "wasm")).resolves.toEqual([Float32Array.of(3)]);
    const { env } = await import("@huggingface/transformers");
    const url = "https://example.test/model";
    await expect(env.customCache!.match(url)).resolves.toBeUndefined();
    await expect(env.customCache!.put(url, new Response("model"))).resolves.toBeUndefined();
});

it.each([mini, "Xenova/bge-small-en-v1.5"] as const)(
    "loads and reuses %s on WASM after a failed WebGPU switch",
    async (model) => {
        const { runEmbedding } = await import("./transformers");
        const original = extractor(1);
        const failure = new Error("WebGPU unavailable");
        pipeline.mockResolvedValueOnce(original).mockRejectedValueOnce(failure).mockResolvedValueOnce(extractor(2));

        await runEmbedding(["first"], mini, "wasm");
        await expect(runEmbedding(["switch"], mini, "webgpu")).rejects.toBe(failure);
        await expect(runEmbedding(["retry"], model, "wasm")).resolves.toEqual([Float32Array.of(2)]);
        await expect(runEmbedding(["again"], model, "wasm")).resolves.toEqual([Float32Array.of(2)]);

        expect(original.dispose).toHaveBeenCalledTimes(1);
        expect(pipeline).toHaveBeenCalledTimes(3);
        expect(pipeline).toHaveBeenLastCalledWith(
            "feature-extraction",
            model,
            expect.objectContaining({ device: "wasm" }),
        );
    },
);

it("drops the old extractor even if disposal rejects during a model switch", async () => {
    const { runEmbedding } = await import("./transformers");
    const original = extractor(1);
    const failure = new Error("session release failed");
    original.dispose.mockRejectedValueOnce(failure);
    pipeline.mockResolvedValueOnce(original).mockResolvedValueOnce(extractor(2));

    await runEmbedding(["first"], mini, "wasm");
    await expect(runEmbedding(["switch"], "Xenova/bge-small-en-v1.5", "wasm")).rejects.toBe(failure);
    await expect(runEmbedding(["retry"], mini, "wasm")).resolves.toEqual([Float32Array.of(2)]);
    expect(original.dispose).toHaveBeenCalledTimes(1);
});

it.each(["second", { id: "second", files: { "config.json": "config" } }])(
    "retries a failed VITS switch to %j before synthesizing with that model",
    async (model) => {
        const { runVITS } = await import("./transformers");
        const audio = { sampling_rate: 8000, audio: Float32Array.of(0) };
        const first = vi.fn(async () => audio);
        const second = vi.fn(async () => audio);
        const failure = new Error("Model unavailable");
        pipeline.mockResolvedValueOnce(first).mockRejectedValueOnce(failure).mockResolvedValueOnce(second);
        await runVITS("first text", "first");
        await expect(runVITS("second text", model)).rejects.toBe(failure);
        await runVITS("retry", model);
        await runVITS("again", model);
        expect(first).toHaveBeenCalledExactlyOnceWith("first text", {});
        expect(second.mock.calls).toEqual([
            ["retry", {}],
            ["again", {}],
        ]);
        expect(pipeline).toHaveBeenCalledTimes(3);
    },
);
