const explicitCacheBreakpoint = {
    mode: "explicit",
} as const;

/** Whether a wire model id belongs to the OpenAI GPT-5.6 family that supports explicit cache breakpoints. */
export function isGPT56Model(model: unknown): boolean {
    return typeof model === "string" && (model === "gpt-5.6" || model.startsWith("gpt-5.6-"));
}

/** Attaches an explicit cache breakpoint to the last supported content block without mutating inputs. */
export function addPromptCacheBreakpoint<T extends { type?: string }>(
    content: T[],
    supportedTypes: ReadonlySet<string>,
): T[] {
    let breakpointIndex = -1;
    for (let index = content.length - 1; index >= 0; index--) {
        const type = content[index].type;
        if (type && supportedTypes.has(type)) {
            breakpointIndex = index;
            break;
        }
    }
    if (breakpointIndex === -1) {
        return content;
    }

    return content.map((block, index) =>
        index === breakpointIndex
            ? {
                  ...block,
                  prompt_cache_breakpoint: explicitCacheBreakpoint,
              }
            : block,
    );
}

export const chatCacheableContentTypes = new Set(["text", "image_url", "input_audio", "file", "refusal"]);

export const responsesCacheableContentTypes = new Set(["input_text", "input_image", "input_file"]);

/** Converts a single Chat message's `cachePoint` into a GPT-5.6 breakpoint when supported and strips the flag. */
export function applyGPT56ChatCachePoints<T extends { cachePoint?: boolean; content?: unknown }>(
    messages: T[],
    model: unknown,
): Omit<T, "cachePoint">[] {
    return messages.map((message) => {
        const { cachePoint, ...requestMessage } = message;
        if (!isGPT56Model(model) || !cachePoint) {
            return requestMessage;
        }

        if (typeof requestMessage.content === "string") {
            return {
                ...requestMessage,
                content: [
                    {
                        type: "text",
                        text: requestMessage.content,
                        prompt_cache_breakpoint: explicitCacheBreakpoint,
                    },
                ],
            };
        }
        if (Array.isArray(requestMessage.content)) {
            return {
                ...requestMessage,
                content: addPromptCacheBreakpoint(requestMessage.content, chatCacheableContentTypes),
            };
        }
        return requestMessage;
    });
}

export function hasPromptCacheBreakpoint(items: readonly { content?: unknown }[]): boolean {
    return items.some(
        (item) =>
            Array.isArray(item.content) &&
            item.content.some((block) =>
                Boolean(
                    block &&
                    typeof block === "object" &&
                    "prompt_cache_breakpoint" in block &&
                    block.prompt_cache_breakpoint,
                ),
            ),
    );
}

/** Derives a default chat-scoped `prompt_cache_key` (max 64 chars) only when GPT-5.6 explicit breakpoints exist. */
export function getGPT56PromptCacheKey(
    model: unknown,
    items: readonly { content?: unknown }[],
    chatSessionId?: string,
): string | undefined {
    const normalizedChatSessionId = chatSessionId?.trim();
    if (!normalizedChatSessionId || !isGPT56Model(model) || !hasPromptCacheBreakpoint(items)) {
        return undefined;
    }
    return normalizedChatSessionId.slice(0, 64);
}
