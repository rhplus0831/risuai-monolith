import { CreateMLCEngine, type ChatCompletionRequestNonStreaming } from "@mlc-ai/web-llm";
import { afterEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { chatCompletion, unloadEngine } from "./webllm";

vi.mock("@mlc-ai/web-llm", () => ({
    CreateMLCEngine: vi.fn(async (model: string) => {
        let unloaded = false;
        return {
            async unload() {
                unloaded = true;
            },
            chat: {
                completions: {
                    async create({ messages }: ChatCompletionRequestNonStreaming) {
                        if (unloaded) throw new Error("Model not loaded");
                        return { choices: [{ message: { content: model + " " + messages[0].content } }] };
                    },
                },
            },
        };
    }),
}));

const summarize = (model: string, content = "text") => chatCompletion([{ role: "user", content }], model, {});

afterEach(async () => {
    await unloadEngine();
    vi.mocked(CreateMLCEngine).mockClear();
});

it("loads a single engine for concurrent local summaries and answers each request", async () => {
    const load = vi.mocked(CreateMLCEngine).getMockImplementation()!;
    let second: Promise<string>;
    vi.mocked(CreateMLCEngine).mockImplementationOnce((model) => {
        second = summarize("A", "two");
        return load(model);
    });
    const first = await summarize("A", "one");
    expect([first, await second]).toEqual(["A one", "A two"]);
    expect(CreateMLCEngine).toHaveBeenCalledTimes(1);
});

it("finishes an in-flight summary before unloading its engine", async () => {
    await Promise.all([summarize("A"), unloadEngine()]);
    await summarize("A");
    expect(CreateMLCEngine).toHaveBeenCalledTimes(2);
});

it("skips a cancelled summary and waits for interrupted generation and unload before loading again", async () => {
    const load = vi.mocked(CreateMLCEngine).getMockImplementation()!;
    const active = new AbortController();
    const queued = new AbortController();
    let finishGeneration!: () => void;
    let finishUnload!: () => void;
    const generating = new Promise<void>((resolve) => (finishGeneration = resolve));
    const unloading = new Promise<void>((resolve) => (finishUnload = resolve));
    const interrupt = vi.fn(async () => {});
    const unload = vi.fn(() => unloading);
    vi.mocked(CreateMLCEngine).mockImplementationOnce(async (model) => {
        const engine = await load(model);
        engine.interruptGenerate = interrupt;
        engine.unload = unload;
        const create = engine.chat.completions.create.bind(engine.chat.completions);
        vi.spyOn(engine.chat.completions, "create").mockImplementationOnce(async (request) => {
            active.abort();
            await generating;
            return create(request);
        });
        return engine;
    });
    const messages = [{ role: "user", content: "first" }];
    const first = chatCompletion(messages, "A", {}, active.signal);
    const second = chatCompletion(messages, "B", {}, queued.signal);
    queued.abort();
    const results = Promise.allSettled([first, second, summarize("A")]);
    try {
        await vi.dynamicImportSettled();
        expect(interrupt).toHaveBeenCalledOnce();
        expect(unload).not.toHaveBeenCalled();
        finishGeneration();
        await vi.dynamicImportSettled();
        expect(unload).toHaveBeenCalledOnce();
        expect(CreateMLCEngine).toHaveBeenCalledOnce();
    } finally {
        finishGeneration();
        finishUnload();
    }
    expect(await results).toEqual([
        { status: "rejected", reason: expect.any(Error) },
        { status: "rejected", reason: expect.any(Error) },
        { status: "fulfilled", value: "A text" },
    ]);
    expect(vi.mocked(CreateMLCEngine).mock.calls.map(([model]) => model)).toEqual(["A", "A"]);
});

it("refuses a summary cut off at the model's limit and answers the next one", async () => {
    const load = vi.mocked(CreateMLCEngine).getMockImplementation()!;
    vi.mocked(CreateMLCEngine).mockImplementationOnce(async (model) => {
        const engine = await load(model);
        vi.spyOn(engine.chat.completions, "create").mockResolvedValueOnce({
            choices: [{ finish_reason: "length", message: { content: "Half a sen" } }],
        } as never);
        return engine;
    });
    await expect(summarize("A")).rejects.toMatchObject({
        message: language.hypaV3Modal.localSummaryCutOff,
        cause: "length",
    });
    await expect(summarize("A")).resolves.toBe("A text");
    expect(CreateMLCEngine).toHaveBeenCalledTimes(1);
});

it("loads the old model afresh after a failed switch", async () => {
    await summarize("A");
    vi.mocked(CreateMLCEngine).mockRejectedValueOnce(new Error("Cannot load B"));
    await expect(summarize("B")).rejects.toThrow("Cannot load B");
    await expect(summarize("A")).resolves.toBe("A text");
    expect(CreateMLCEngine).toHaveBeenCalledTimes(3);
});
