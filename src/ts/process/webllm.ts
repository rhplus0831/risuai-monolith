import { language } from "src/lang";
import { debugLog } from "../diagnostics/debugLog";
import type { ChatCompletionMessageParam, ChatCompletionRequestNonStreaming, MLCEngine } from "@mlc-ai/web-llm";

let loaded: { model: string; engine: MLCEngine } | null = null;
let idle = Promise.resolve();

/** Keep the engine through generation so a concurrent summary or unload cannot replace it mid-request. */
function enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = idle.then(run);
    idle = result.then(
        () => {},
        () => {},
    );
    return result;
}

async function releaseEngine(): Promise<void> {
    const previous = loaded;
    loaded = null;
    await previous?.engine.unload();
}

export function chatCompletion(
    messages: { role: string; content: string }[],
    model: string,
    config: Record<string, any>,
    signal?: AbortSignal,
): Promise<string> {
    return enqueue(async () => {
        signal?.throwIfAborted();
        try {
            if (!loaded || loaded.model !== model) {
                await releaseEngine();
                const { CreateMLCEngine } = await import("@mlc-ai/web-llm");
                signal?.throwIfAborted();
                const engine = await CreateMLCEngine(
                    model,
                    { initProgressCallback: (progress) => debugLog("[WebLLM]", progress) },
                    { context_window_size: 16384 },
                );
                loaded = { model, engine };
            }

            const request: ChatCompletionRequestNonStreaming = {
                messages: messages as ChatCompletionMessageParam[],
                temperature: 0,
                max_tokens: 4096,
                ...config,
            };
            signal?.throwIfAborted();
            const { engine } = loaded;
            const interrupt = () => void engine.interruptGenerate().catch(() => {});
            signal?.addEventListener("abort", interrupt, { once: true });
            try {
                const completion = await engine.chat.completions.create(request);
                signal?.throwIfAborted();
                const { finish_reason, message } = completion.choices[0];
                // The caller keeps what it gets as a finished summary.
                if (finish_reason === "length") {
                    throw new Error(language.hypaV3Modal.localSummaryCutOff, { cause: "length" });
                }
                return message.content;
            } finally {
                signal?.removeEventListener("abort", interrupt);
                // WebLLM can retain the interrupt flag for the next request. Release only after generation settles.
                if (signal?.aborted) await releaseEngine();
            }
        } catch (error) {
            if (error instanceof Error) {
                throw error;
            }

            throw new Error(JSON.stringify(error));
        }
    });
}

export function unloadEngine(): Promise<void> {
    return enqueue(releaseEngine);
}
