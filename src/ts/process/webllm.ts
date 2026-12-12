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
): Promise<string> {
    return enqueue(async () => {
        try {
            if (!loaded || loaded.model !== model) {
                await releaseEngine();
                const { CreateMLCEngine } = await import("@mlc-ai/web-llm");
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
            const completion = await loaded.engine.chat.completions.create(request);
            return completion.choices[0].message.content;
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
