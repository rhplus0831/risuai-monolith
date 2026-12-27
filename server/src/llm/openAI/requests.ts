// Port of the former `src/ts/process/request/openAI/requests.ts`: the client's database, fetch helpers, alert,
// tokenizer, tool seam, and CBS parser are the request context's (`arg.ctx`).
import { randomUUID } from "node:crypto";
import { toolInputJson } from "../toolHistory.ts";
import { messages as language } from "../messages.ts";
import { LLMFlags, LLMFormat, LLMProvider } from "../../../../shared/llm.ts";
import { extractThoughtsBlocks } from "../../../../shared/llm/responseChecks.ts";
import { parseOpenAIUsage } from "../../../../shared/llm/usage.ts";
import {
    NANOGPT_LEGACY_ENDPOINT,
    NANOGPT_SUBSCRIPTION_LEGACY_ENDPOINT,
} from "../../../../shared/llm/providers/nanogpt.ts";
import { getFreeOpenRouterModels } from "../openrouter.ts";
import { defaultCredentialKey } from "../credentials.ts";
import { limitCacheControls, yieldingCacheControl } from "../claudeObserver.ts";
import { simplifySchema, sleep, toolRetryDelay } from "../util.ts";
import { forEachSsePayload, SseEvents } from "../sseLines.ts";

import { extractJSON, getOpenAIJSONSchema } from "../jsonSchema.ts";
import { applyChatTemplate } from "../chatTemplate.ts";
import type { RequestDataArgumentExtended, requestDataResponse, StreamResponseChunk } from "../request.ts";
import {
    answerEnd,
    applyAdditionalParameters,
    applyParameters,
    getAdditionalParameters,
    hasNoRetry,
    keepsToolRounds,
    normalizeGPT5Sampling,
    providerFailureOptions,
    ProviderResponseError,
    requestProviderStream,
    snapshotEnd,
} from "../shared.ts";

import type { Contents, OpenAIChatExtra, OpenAIChatFull, ToolCall } from "./types.ts";
import {
    addPromptCacheBreakpoint,
    chatCacheableContentTypes,
    getGPT56PromptCacheKey,
    isGPT56Model,
} from "./promptCache.ts";

import {
    getLocalNetworkRequestOptions,
    getOpenAIRequestKey,
    isOpenRouterURL,
    unsupportedMediaFailure,
    type LocalNetworkRequestOptions,
} from "./shared.ts";

/**
 * Builds OpenAI-compatible Chat Completions bodies (`model`, `messages`, generation fields, and optional tools),
 * or legacy Completions bodies with a flattened `prompt`. OpenRouter can replace `messages` with a chat-template
 * prompt; Mistral uses its own role conversion and a buffered request. Responses API requests are re-exported from
 * server/src/llm/openAI/responses.ts.
 *
 * The Chat parser accumulates content, reasoning, and tool arguments from SSE deltas into whole-text snapshots.
 * Malformed data lines are skipped; `[DONE]` stops parsing, and upstream EOF closes the stream after flushing any
 * pending line. The tool wrapper renders `__reasoning` for display and consumes `__tool_calls`, prefixing key `"0"`
 * with prior tool-round text and remembered markers. Tool follow-ups use a fresh parser. JSON events with a truthy
 * top-level `error` fail the stream with the provider's message; other events without `choices` contribute no text.
 *
 * Buffered HTTP/shape failures become `fail` text prefixed by `messages.errors.httpError` from
 * server/src/llm/messages.ts. Initial streaming HTTP or content-type failures return the raw body as `fail` text;
 * a missing Content-Type counts as unsupported. Streaming tool follow-ups retry unsupported responses, then fail
 * the stream with the last body text if the final response is HTTP 200 and the request is not aborted. Exhausted
 * retryable non-200 or aborted follow-ups alert and retain the accumulated answer, as do exhausted buffered
 * follow-ups. Permanent failures propagate without another send. Body read failures reject the stream;
 * handshake transport failures return a retryable failure, and malformed legacy success payloads propagate.
 * An abort or an ended Lua run during a tool call stops the loop by throwing.
 */

export { requestOpenAIResponseAPI } from "./responses.ts";

function isOfficialOpenAIURL(url: string): boolean {
    try {
        return new URL(url).hostname === "api.openai.com";
    } catch {
        return false;
    }
}

function shouldUseOpenAIFlexProcessing(aiModel: string, url: string, provider: LLMProvider): boolean {
    const isCustomEndpoint = aiModel === "reverse_proxy" || aiModel.startsWith("xcustom:::");
    return provider === LLMProvider.OpenAI || (isCustomEndpoint && isOfficialOpenAIURL(url));
}

/**
 * Runs before the calls enter the history. A call the provider sent without an id gets one, so the assistant
 * message, its tool message, and a remembered record all name the same call. Provider deltas for parameterless
 * calls can end with an empty string. Replay valid JSON on every follow-up.
 */
function normalizeToolCalls(calls: ToolCall[]): void {
    for (const call of calls) {
        if (!call.id) call.id = randomUUID();
        if (call.function?.arguments === "") call.function.arguments = "{}";
    }
}

/** A tool's own error is an answer for the model. A cancelled request or an ended Lua run must stop the loop. */
function stopsToolLoop(error: unknown, arg: RequestDataArgumentExtended): boolean {
    return (
        arg.ctx.signal.aborted ||
        !!arg.abortSignal?.aborted ||
        hasNoRetry(error) ||
        (error as { name?: string })?.name === "AbortError"
    );
}

/**
 * Turns assembly's cache hints into what the route takes, and takes the hints off every message. OpenRouter
 * gets a marker on the entry's last content block (and `cacheBlock` stays a text block even without a marker,
 * so that it reads the same once its marker has moved on to a later entry). Non-OpenRouter GPT-5.6 models
 * convert `cachePoint` into `prompt_cache_breakpoint` instead, never stacking both markers.
 */
function sanitizeChatCachePoints(messages: any, openrouter: boolean, model: unknown): void {
    if (!Array.isArray(messages)) return;
    const explicitGPT56 = !openrouter && isGPT56Model(model);
    for (const message of messages) {
        if (!message || typeof message !== "object") continue;
        if (openrouter && (message.cachePoint || message.cacheBlock)) {
            const marker = () =>
                message.cacheYield ? yieldingCacheControl({ type: "ephemeral" }) : { type: "ephemeral" };
            if (typeof message.content === "string") {
                message.content = [
                    { type: "text", text: message.content, ...(message.cachePoint ? { cache_control: marker() } : {}) },
                ];
            } else if (message.cachePoint && Array.isArray(message.content)) {
                const block = message.content.findLast(
                    (item: any) => item?.type === "text" || item?.type === "image_url",
                );
                if (block) block.cache_control = marker();
            }
        } else if (explicitGPT56 && message.cachePoint) {
            if (typeof message.content === "string") {
                message.content = [
                    {
                        type: "text",
                        text: message.content,
                        prompt_cache_breakpoint: { mode: "explicit" },
                    },
                ];
            } else if (Array.isArray(message.content)) {
                message.content = addPromptCacheBreakpoint(message.content, chatCacheableContentTypes);
            }
        }
        delete message.cachePoint;
        delete message.cacheBlock;
        delete message.cacheYield;
    }
}

/** Opt in on known compatible routes; local/Ooba and unknown custom servers keep their existing wire contract. */
function supportsStreamingUsage(url: string, provider: LLMProvider, localNetwork: boolean, ooba: boolean): boolean {
    if (localNetwork || ooba) return false;
    try {
        const host = new URL(url).hostname;
        return (
            isOfficialOpenAIURL(url) ||
            isOpenRouterURL(url) ||
            ["api.deepseek.com", "api.deepinfra.com", "nano-gpt.com"].includes(host) ||
            (provider === LLMProvider.OpenAI && host.endsWith(".openai.azure.com"))
        );
    } catch {
        return false;
    }
}

/**
 * Builds and previews or sends a Chat request, with provider/model flags, image input, biases, and tools applied.
 * Mistral always takes the buffered branch. Other models refuse multi-generation with tools before sending;
 * `arg.useStreaming` sets their final `stream` field after additional parameters and selects the response path.
 */
export async function requestOpenAI(
    arg: RequestDataArgumentExtended,
    sourcePrompt = arg.formated,
): Promise<requestDataResponse> {
    const failure = unsupportedMediaFailure(sourcePrompt, "chat");
    if (failure) return failure;
    let formatedChat: OpenAIChatExtra[] = [];
    const formated = arg.formated;
    const db = arg.ctx.db;
    const aiModel = arg.aiModel;

    const processToolCalls = async (text: string, originalMessage: any) => {
        const { cachePoint, ...fragment } = originalMessage;
        // Split text by tool_call tags and process each segment
        const segments = text.split(/(<tool_call>.*?<\/tool_call>)/gms);
        const processedMessages = [];

        let currentContent = "";

        for (let i = 0; i < segments.length; i++) {
            const segment = segments[i];

            if (segment.match(/<tool_call>(.*?)<\/tool_call>/gms)) {
                // This is a tool call segment
                const toolCallMatch = segment.match(/<tool_call>(.*?)<\/tool_call>/s);
                if (toolCallMatch) {
                    const call = await arg.ctx.tools.decode(toolCallMatch[1]);
                    const args = call && toolInputJson(call.call.arg);
                    if (call && args) {
                        // Create assistant message with accumulated content and this tool call
                        processedMessages.push({
                            ...fragment,
                            role: "assistant",
                            content: currentContent,
                            tool_calls: [
                                {
                                    id: call.call.id,
                                    type: "function",
                                    function: {
                                        name: call.call.name,
                                        arguments: args,
                                    },
                                },
                            ],
                        });

                        // Add tool response
                        const textContents: string[] = [];
                        for (const m of call.response) {
                            if (m.type === "text") {
                                textContents.push(m.text);
                            }
                        }

                        processedMessages.push({
                            role: "tool",
                            content: textContents.join("\n"),
                            tool_call_id: call.call.id,
                        });

                        // Reset content for next segment
                        currentContent = "";
                    }
                }
            } else {
                // This is regular text content - accumulate it
                currentContent += segment;
            }
        }

        // If there's remaining content without tool calls, add it as a regular message
        if (currentContent.trim()) {
            processedMessages.push({
                ...fragment,
                role: "assistant",
                content: currentContent,
            });
        }

        const last = processedMessages.at(-1);
        if (last && cachePoint) last.cachePoint = cachePoint;
        return processedMessages;
    };
    for (let i = 0; i < formated.length; i++) {
        const m = formated[i];

        if (m.role === "assistant" && m.content?.includes("<tool_call>")) {
            formatedChat.push(...(await processToolCalls(m.content, m)));
        } else if (m.role === "user" && m.multimodals?.length) {
            const contents: Contents[] = [];
            for (const modal of m.multimodals) {
                if (modal.type !== "image") continue;
                contents.push({
                    type: "image_url",
                    image_url: { url: modal.base64, detail: db.gptVisionQuality },
                });
            }
            if (contents.length) contents.push({ type: "text", text: m.content });
            formatedChat.push({ ...m, content: contents.length ? contents : m.content });
        } else {
            formatedChat.push(m);
        }
    }

    let oobaSystemPrompts: string[] = [];
    for (let i = 0; i < formatedChat.length; i++) {
        if (formatedChat[i].role !== "function") {
            if (!(formatedChat[i].name && formatedChat[i].name!.startsWith("example_") && db.newOAIHandle)) {
                formatedChat[i].name = undefined;
            }
            if (db.newOAIHandle && formatedChat[i].memo && formatedChat[i].memo!.startsWith("NewChat")) {
                formatedChat[i].content = "";
            }
            if (
                arg.modelInfo.flags.includes(LLMFlags.deepSeekPrefix) &&
                i === formatedChat.length - 1 &&
                formatedChat[i].role === "assistant"
            ) {
                formatedChat[i].prefix = true;
            }
            const shouldPreserveReasoning =
                arg.modelInfo.flags.includes(LLMFlags.kimiK3PreservedThinking) ||
                (arg.modelInfo.flags.includes(LLMFlags.deepSeekThinkingInput) && i === formatedChat.length - 1);
            if (
                shouldPreserveReasoning &&
                formatedChat[i].thoughts &&
                formatedChat[i].thoughts!.length > 0 &&
                formatedChat[i].role === "assistant"
            ) {
                formatedChat[i].reasoning_content = formatedChat[i].thoughts!.join("\n");
            }
            delete formatedChat[i].memo;
            delete formatedChat[i].removable;
            delete formatedChat[i].attr;
            delete formatedChat[i].multimodals;
            delete formatedChat[i].thoughts;
        }
        if (aiModel === "reverse_proxy" && db.reverseProxyOobaMode && formatedChat[i].role === "system") {
            const cont = formatedChat[i].content;
            if (typeof cont === "string") {
                oobaSystemPrompts.push(cont);
                formatedChat[i].content = "";
            }
        }
    }

    if (oobaSystemPrompts.length > 0) {
        formatedChat.push({
            role: "system",
            content: oobaSystemPrompts.join("\n"),
        });
    }

    if (db.newOAIHandle) {
        formatedChat = formatedChat.filter((m) => {
            return m.content !== "" || (m.multimodals && m.multimodals.length > 0) || m.tool_calls || m.role === "tool";
        });
    }

    for (let i = 0; i < arg.biasString!.length; i++) {
        const bia = arg.biasString![i];
        if (bia[0].startsWith("[[") && bia[0].endsWith("]]")) {
            const num = parseInt(bia[0].replace("[[", "").replace("]]", ""));
            arg.bias[num] = bia[1];
            continue;
        }

        if (bia[1] === -101) {
            arg.bias = await arg.ctx.strongBan(bia[0], arg.bias);
            continue;
        }
        const tokens = await arg.ctx.tokenizeNum(bia[0]);

        for (const token of Array.from(tokens)) {
            arg.bias[token] = bia[1];
        }
    }

    let requestModel = aiModel === "reverse_proxy" || aiModel === "openrouter" ? db.proxyRequestModel : aiModel;
    let openrouterRequestModel = db.openrouterRequestModel;
    if (aiModel === "reverse_proxy") {
        requestModel = db.customProxyRequestModel;
    }
    if (aiModel === "nanogpt") {
        requestModel = db.nanogptRequestModel;
    }

    if (aiModel === "openrouter" && db.openrouterRequestModel === "risu/free") {
        const discovery = await getFreeOpenRouterModels(arg.ctx, getOpenAIRequestKey(arg, db.openrouterKey));
        if (!discovery.ok) {
            return { type: "fail", result: discovery.reason };
        }
        openrouterRequestModel = discovery.model;
    }

    if (arg.modelInfo.flags.includes(LLMFlags.DeveloperRole)) {
        formatedChat = formatedChat.map((v) => {
            if (v.role === "system") {
                v.role = "developer";
            }
            return v;
        });
    }

    if (arg.modelInfo.format === LLMFormat.Mistral) {
        requestModel = aiModel;

        let reformatedChat: OpenAIChatExtra[] = [];

        for (let i = 0; i < formatedChat.length; i++) {
            const chat = formatedChat[i];
            if (i === 0) {
                if (chat.role === "user" || chat.role === "system") {
                    reformatedChat.push({
                        role: chat.role,
                        content: chat.content,
                    });
                } else {
                    reformatedChat.push({
                        role: "system",
                        content: chat.role + ":" + chat.content,
                    });
                }
            } else {
                const prevChat = reformatedChat[reformatedChat.length - 1];
                if (prevChat?.role === chat.role) {
                    reformatedChat[reformatedChat.length - 1].content += "\n" + chat.content;
                    continue;
                } else if (chat.role === "system") {
                    if (prevChat?.role === "user") {
                        reformatedChat[reformatedChat.length - 1].content += "\nSystem:" + chat.content;
                    } else {
                        reformatedChat.push({
                            role: "user",
                            content: "System:" + chat.content,
                        });
                    }
                } else if (chat.role === "function") {
                    reformatedChat.push({
                        role: "user",
                        content: chat.content,
                    });
                } else {
                    reformatedChat.push({
                        role: chat.role,
                        content: chat.content,
                    });
                }
            }
        }

        const requestURL = arg.customURL ?? "https://api.mistral.ai/v1/chat/completions";

        const targs = {
            body: applyParameters(
                {
                    model: requestModel,
                    messages: reformatedChat,
                    safe_prompt: false,
                    max_tokens: arg.maxTokens,
                },
                ["temperature", "presence_penalty", "frequency_penalty", "top_p"],
                {},
                {
                    modelId: arg.modelInfo.id,
                },
                arg.ctx.db,
            ),
            headers: {
                Authorization: "Bearer " + (arg.key ?? defaultCredentialKey(aiModel, db.mistralKey)),
            },
            abortSignal: arg.abortSignal,
            chatId: arg.chatId,
            interceptor: "mistral",
        } as const;

        if (arg.previewBody) {
            return {
                type: "success",
                result: JSON.stringify({
                    url: requestURL,
                    body: targs.body,
                    headers: targs.headers,
                }),
            };
        }

        const res = await arg.ctx.transport.fetchBuffered(requestURL, targs);

        const dat = res.data as any;
        if (res.ok) {
            try {
                const msg: OpenAIChatFull = dat.choices[0].message;
                return {
                    type: "success",
                    result: msg.content ?? "",
                    ...answerEnd(dat.choices[0].finish_reason),
                };
            } catch (error) {
                return {
                    type: "fail",
                    result: language.errors.httpError + `${JSON.stringify(dat)}`,
                    ...providerFailureOptions(dat, res.status),
                };
            }
        } else {
            if (dat.error && dat.error.message) {
                return {
                    type: "fail",
                    result: language.errors.httpError + `${dat.error.message}`,
                    ...providerFailureOptions(dat, res.status),
                };
            } else {
                return {
                    type: "fail",
                    result: language.errors.httpError + `${JSON.stringify(res.data)}`,
                    ...providerFailureOptions(dat, res.status),
                };
            }
        }
    }

    let body: {
        [key: string]: any;
    } = {
        model:
            aiModel === "nanogpt"
                ? db.nanogptRequestModel
                : aiModel === "openrouter"
                  ? openrouterRequestModel
                  : requestModel === "gpt35"
                    ? "gpt-3.5-turbo"
                    : requestModel === "gpt35_0613"
                      ? "gpt-3.5-turbo-0613"
                      : requestModel === "gpt35_16k"
                        ? "gpt-3.5-turbo-16k"
                        : requestModel === "gpt35_16k_0613"
                          ? "gpt-3.5-turbo-16k-0613"
                          : requestModel === "gpt4"
                            ? "gpt-4"
                            : requestModel === "gpt45"
                              ? "gpt-4.5-preview"
                              : requestModel === "gpt4_32k"
                                ? "gpt-4-32k"
                                : requestModel === "gpt4_0613"
                                  ? "gpt-4-0613"
                                  : requestModel === "gpt4_32k_0613"
                                    ? "gpt-4-32k-0613"
                                    : requestModel === "gpt4_1106"
                                      ? "gpt-4-1106-preview"
                                      : requestModel === "gpt4_0125"
                                        ? "gpt-4-0125-preview"
                                        : requestModel === "gptvi4_1106"
                                          ? "gpt-4-vision-preview"
                                          : requestModel === "gpt35_0125"
                                            ? "gpt-3.5-turbo-0125"
                                            : requestModel === "gpt35_1106"
                                              ? "gpt-3.5-turbo-1106"
                                              : requestModel === "gpt35_0301"
                                                ? "gpt-3.5-turbo-0301"
                                                : requestModel === "gpt4_0314"
                                                  ? "gpt-4-0314"
                                                  : requestModel === "gpt4_turbo_20240409"
                                                    ? "gpt-4-turbo-2024-04-09"
                                                    : requestModel === "gpt4_turbo"
                                                      ? "gpt-4-turbo"
                                                      : requestModel === "gpt4o"
                                                        ? "gpt-4o"
                                                        : requestModel === "gpt4o-2024-05-13"
                                                          ? "gpt-4o-2024-05-13"
                                                          : requestModel === "gpt4om"
                                                            ? "gpt-4o-mini"
                                                            : requestModel === "gpt4om-2024-07-18"
                                                              ? "gpt-4o-mini-2024-07-18"
                                                              : requestModel === "gpt4o-2024-08-06"
                                                                ? "gpt-4o-2024-08-06"
                                                                : requestModel === "gpt4o-2024-11-20"
                                                                  ? "gpt-4o-2024-11-20"
                                                                  : requestModel === "gpt4o-chatgpt"
                                                                    ? "chatgpt-4o-latest"
                                                                    : requestModel === "gpt4o1-preview"
                                                                      ? "o1-preview"
                                                                      : requestModel === "gpt4o1-mini"
                                                                        ? "o1-mini"
                                                                        : arg.modelInfo.internalID
                                                                          ? arg.modelInfo.internalID
                                                                          : !requestModel
                                                                            ? "gpt-3.5-turbo"
                                                                            : requestModel,
        messages: formatedChat,
        max_tokens: arg.maxTokens,
        logit_bias: arg.bias,
        stream: false,
    };

    if (Object.keys(body.logit_bias).length === 0) {
        delete body.logit_bias;
    }

    if (arg.modelInfo.flags.includes(LLMFlags.OAICompletionTokens)) {
        body.max_completion_tokens = body.max_tokens;
        delete body.max_tokens;
    }

    if (db.generationSeed > 0) {
        body.seed = db.generationSeed;
    }

    if ((db.jsonSchemaEnabled || arg.schema) && !arg.modelInfo.flags.includes(LLMFlags.noStructuredOutput)) {
        body.response_format = {
            type: "json_schema",
            json_schema: await getOpenAIJSONSchema(arg.ctx, arg.schema),
        };
    }

    if (db.OAIPrediction) {
        body.prediction = {
            type: "content",
            content: db.OAIPrediction,
        };
    }

    if (aiModel === "openrouter") {
        if (db.openrouterFallback) {
            body.route = "fallback";
        }
        body.transforms = db.openrouterMiddleOut ? ["middle-out"] : [];

        if (db.openrouterProvider) {
            const provider: typeof db.openrouterProvider = {} as typeof db.openrouterProvider;
            if (db.openrouterProvider.order?.length) {
                provider.order = db.openrouterProvider.order;
            }
            if (db.openrouterProvider.only?.length) {
                provider.only = db.openrouterProvider.only;
            }
            if (db.openrouterProvider.ignore?.length) {
                provider.ignore = db.openrouterProvider.ignore;
            }
            if (Object.keys(provider).length) {
                body.provider = provider;
            }
        }

        if (db.useInstructPrompt) {
            delete body.messages;
            const prompt = applyChatTemplate(formated, arg.ctx);
            body.prompt = prompt;
        }
    }

    body = applyParameters(
        body,
        arg.modelInfo.parameters,
        {},
        {
            modelId: arg.modelInfo.id,
        },
        arg.ctx.db,
    );

    if (aiModel === "reverse_proxy" || aiModel.startsWith("xcustom:::")) {
        normalizeGPT5Sampling(body, arg.modelInfo.parameters);
    }

    if (arg.modelInfo.flags.includes(LLMFlags.deepSeekThinkingToggle)) {
        if (db.deepseekThinkingType === "enabled") {
            body.thinking = {
                type: "enabled",
            };
            body.reasoning_effort = db.deepseekReasoningEffort ?? "high";
            delete body.temperature;
            delete body.top_p;
            delete body.frequency_penalty;
            delete body.presence_penalty;
        } else {
            body.thinking = { type: "disabled" };
            delete body.reasoning_effort;
        }
    }

    if (arg.tools && arg.tools.length > 0) {
        body.tools = arg.tools.map((tool) => {
            return {
                type: "function",
                function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: simplifySchema(tool.inputSchema),
                },
            };
        });
    }

    if (aiModel === "reverse_proxy" && db.reverseProxyOobaMode) {
        const OobaBodyTemplate = db.reverseProxyOobaArgs as Record<string, any>;

        const keys = Object.keys(OobaBodyTemplate);
        for (const key of keys) {
            if (OobaBodyTemplate[key] !== undefined && OobaBodyTemplate[key] !== null) {
                body[key] = OobaBodyTemplate[key];
            }
        }
    }

    if (arg.ctx.supportsInlayImage()) {
        // inlay models doesn't support logit_bias
        // OpenAI's gpt based llm model supports both logit_bias and inlay image
        if (!(
            aiModel.startsWith("gpt") ||
            (aiModel == "reverse_proxy" &&
                (db.proxyRequestModel?.startsWith("gpt") ||
                    (db.proxyRequestModel === "custom" && db.customProxyRequestModel.startsWith("gpt"))))
        )) {
            delete body.logit_bias;
        }
    }

    let replacerURL =
        aiModel === "nanogpt"
            ? db.nanogptUseSubscriptionEndpoint
                ? "https://nano-gpt.com/api/subscription/v1/chat/completions"
                : "https://nano-gpt.com/api/v1/chat/completions"
            : aiModel === "openrouter"
              ? "https://openrouter.ai/api/v1/chat/completions"
              : (arg.customURL ?? "https://api.openai.com/v1/chat/completions");

    if (arg.modelInfo?.endpoint) {
        replacerURL = arg.modelInfo.endpoint;
    }

    let risuIdentify = false;
    if (replacerURL.startsWith("risu::")) {
        risuIdentify = true;
        replacerURL = replacerURL.replace("risu::", "");
    }

    if (aiModel === "reverse_proxy" && db.autofillRequestUrl) {
        if (replacerURL.endsWith("v1")) {
            replacerURL += "/chat/completions";
        } else if (replacerURL.endsWith("v1/")) {
            replacerURL += "chat/completions";
        } else if (!(replacerURL.endsWith("completions") || replacerURL.endsWith("completions/"))) {
            if (replacerURL.endsWith("/")) {
                replacerURL += "v1/chat/completions";
            } else {
                replacerURL += "/v1/chat/completions";
            }
        }
    }

    if (db.openAIFlexProcessing && shouldUseOpenAIFlexProcessing(aiModel, replacerURL, arg.modelInfo.provider)) {
        body.service_tier = "flex";
    }

    let headers: Record<string, string> = {
        Authorization:
            "Bearer " +
            getOpenAIRequestKey(
                arg,
                aiModel === "nanogpt" ? db.nanogptKey : aiModel === "openrouter" ? db.openrouterKey : db.openAIKey,
            ),
        "Content-Type": "application/json",
    };

    if (aiModel === "openrouter") {
        headers["X-Title"] = "RisuAI";
        headers["HTTP-Referer"] = "https://risuai.xyz";
    }
    if (aiModel === "nanogpt" && db.nanogptProvider) {
        headers["X-Provider"] = db.nanogptProvider;
    }
    if (risuIdentify) {
        headers["X-Proxy-Risu"] = "RisuAI";
    }
    if (arg.multiGen) {
        // Check if tools are enabled - multiGen with tools is not supported
        if (arg.tools && arg.tools.length > 0) {
            return {
                type: "fail",
                result: "MultiGen mode cannot be used with tool calls. Please disable one of them.",
            };
        }
        body.n = db.genTime;
    }

    const additionalParams = getAdditionalParameters(arg.ctx.db, aiModel);
    const hasAdditionalPromptCacheKey = additionalParams.some(([key]) => key === "prompt_cache_key");
    body = applyAdditionalParameters(body, headers, additionalParams);
    if (aiModel !== "reverse_proxy" && !aiModel.startsWith("xcustom:::")) {
        normalizeGPT5Sampling(body, arg.modelInfo.parameters);
    }
    const isOpenRouter = aiModel === "openrouter" || isOpenRouterURL(replacerURL);
    sanitizeChatCachePoints(body.messages, isOpenRouter, body.model);
    if (!isOpenRouter && Array.isArray(body.messages) && !hasAdditionalPromptCacheKey) {
        const promptCacheKey = getGPT56PromptCacheKey(body.model, body.messages, arg.chatRef?.chatId);
        if (promptCacheKey) {
            body.prompt_cache_key = promptCacheKey;
        }
    }
    limitCacheControls(body, false);

    // Some aux flows are intentionally non-streaming (e.g. memory/translate).
    // If custom Additional Parameters contains stream=true, force non-stream mode back.
    if (!arg.useStreaming) {
        body.stream = false;
    }

    if (arg.useStreaming) {
        const streamingLocalNetworkOptions = getLocalNetworkRequestOptions(replacerURL, db);
        body.stream = true;
        if (
            supportsStreamingUsage(
                replacerURL,
                arg.modelInfo.provider,
                streamingLocalNetworkOptions.networkRoute === "local_network",
                aiModel === "reverse_proxy" && db.reverseProxyOobaMode,
            )
        ) {
            body.stream_options = {
                include_usage: true,
                ...(body.stream_options && typeof body.stream_options === "object" ? body.stream_options : {}),
            };
        }

        if (arg.previewBody) {
            return {
                type: "success",
                result: JSON.stringify({
                    url: replacerURL,
                    body: body,
                    headers: headers,
                }),
            };
        }
        const handshake = await requestProviderStream(arg.ctx.transport, replacerURL, {
            body: JSON.stringify(body),
            method: "POST",
            headers: headers,
            signal: arg.abortSignal,
            chatId: arg.chatId,
            interceptor: "openai_streaming",
            requestTimeoutMs: streamingLocalNetworkOptions.requestTimeoutMs,
        });

        if (!handshake.ok) {
            return {
                type: "fail",
                result: handshake.error.message,
                ...(handshake.error.noRetry ? { noRetry: true } : {}),
            };
        }
        const da = handshake.response;

        // `fetchStream` logged and records this call itself.

        const transtream = getTranStream(arg, body);

        // An aborted or failed body errors the transform\'s readable side, which the reader sees;
        // unhandled, the rejected pipe would end the server process.
        da.body!.pipeTo(transtream.writable).catch(() => {});

        return {
            type: "streaming",
            result: wrapToolStream(transtream.readable, body, headers, replacerURL, arg, streamingLocalNetworkOptions),
        };
    }

    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                url: replacerURL,
                body: body,
                headers: headers,
            }),
        };
    }

    return requestHTTPOpenAI(replacerURL, body, headers, arg);
}

/**
 * Sends a prepared buffered Chat/Completions body and reads text, reasoning, JSON extraction, or multiple choices.
 * Tool responses append to `body.messages` and recurse, retrying failed follow-ups up to `db.requestRetrys` times;
 * exhausted retryable follow-ups alert and return the preceding round's text/remembered markers as a success, or fail
 * for a request that wants the last answer alone (`keepsToolRounds`).
 * Permanent failures stop the entire continuation immediately. An abort or an ended Lua run during a tool
 * call throws through every round.
 * Malformed successful payloads return `fail` with the HTTP error prefix from server/src/llm/messages.ts.
 */
export async function requestHTTPOpenAI(
    replacerURL: string,
    body: any,
    headers: Record<string, string>,
    arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
    const db = arg.ctx.db;
    limitCacheControls(body, false);
    const res = await arg.ctx.transport.fetchBuffered(replacerURL, {
        body: body,
        headers: headers,
        abortSignal: arg.abortSignal,
        chatId: arg.chatId,
        interceptor: "openai_basic",
    });

    async function processTextResponse(dat: any): Promise<string> {
        const choice = dat.choices[0];
        if (arg.extractJson && (db.jsonSchemaEnabled || arg.schema)) {
            return extractJSON(choice.text ?? choice.message.content, arg.extractJson, arg.ctx);
        }
        if (typeof choice.text === "string") return choice.text;
        const msg: OpenAIChatFull = choice.message;
        let result = msg.content ?? "";
        const reasoningContentField = dat?.choices[0]?.reasoning_content ?? dat?.choices[0]?.message?.reasoning_content;
        if (arg.modelInfo.flags.includes(LLMFlags.deepSeekThinkingOutput) && !reasoningContentField) {
            let reasoningContent = "";
            result = result.replace(/(.*)\<\/think\>/gms, (m, p1) => {
                reasoningContent = p1;
                return "";
            });
            if (reasoningContent) {
                reasoningContent = reasoningContent.replace(/\<think\>/gms, "");
                result = `<Thoughts>\n${reasoningContent}\n</Thoughts>\n${result}`;
            }
        }
        if (reasoningContentField && !result.startsWith("<Thoughts>")) {
            result = `<Thoughts>\n${reasoningContentField}\n</Thoughts>\n${result}`;
        }
        // For openrouter, https://openrouter.ai/docs/api/api-reference/chat/send-chat-completion-request#response.body.choices.message.reasoning
        if (dat?.choices?.[0]?.message?.reasoning && !result.startsWith("<Thoughts>")) {
            result = `<Thoughts>\n${dat.choices[0].message.reasoning}\n</Thoughts>\n${result}`;
        }

        return result;
    }

    const dat = res.data as any;

    if (res.ok && !dat?.error) {
        if (dat?.usage) {
            const parsedUsage = parseOpenAIUsage(dat.usage);
            if (parsedUsage) arg.ctx.reportUsage?.(parsedUsage);
        }
        try {
            // Collect all tool_calls from all choices
            let allToolCalls: ToolCall[] = [];
            if (dat.choices) {
                for (const choice of dat.choices) {
                    if (choice.message?.tool_calls && choice.message.tool_calls.length > 0) {
                        allToolCalls = allToolCalls.concat(choice.message.tool_calls);
                    }
                }
            }

            // Replace choices[0].message.tool_calls with all collected tool calls
            if (dat.choices?.[0]?.message && allToolCalls.length > 0) {
                dat.choices[0].message.tool_calls = allToolCalls;
            }

            if (dat.choices?.[0]?.message?.tool_calls && dat.choices[0].message.tool_calls.length > 0) {
                const toolCalls = dat.choices[0].message.tool_calls as ToolCall[];
                normalizeToolCalls(toolCalls);

                const messages = body.messages as OpenAIChatExtra[];

                messages.push(dat.choices[0].message);

                // Remove the last message content if simplifiedToolUse is enabled
                if (db.simplifiedToolUse && messages[messages.length - 1].content) {
                    messages[messages.length - 1].content = "";
                }

                const callCodes: string[] = [];

                for (const toolCall of toolCalls) {
                    arg.ctx.tools.attempt?.();
                    if (
                        !toolCall.function ||
                        !toolCall.function.name ||
                        toolCall.function.arguments === undefined ||
                        toolCall.function.arguments === null
                    ) {
                        messages.push({
                            role: "tool",
                            content: "Tool call failed: malformed tool call payload",
                            tool_call_id: toolCall.id,
                        });
                        continue;
                    }
                    try {
                        const functionArgs = JSON.parse(toolCall.function.arguments);
                        const tool = arg.tools?.find((t) => t.name === toolCall.function.name);
                        if (!tool) {
                            messages.push({
                                role: "tool",
                                content: "No tool found with name: " + toolCall.function.name,
                                tool_call_id: toolCall.id,
                            });
                        } else {
                            const parsed = functionArgs;
                            const x = (await arg.ctx.tools.call(tool.name, parsed)).filter((m) => m.type === "text");
                            if (x.length > 0) {
                                messages.push({
                                    role: "tool",
                                    content: x.map((block) => block.text).join("\n"),
                                    tool_call_id: toolCall.id,
                                });
                                if (arg.rememberToolUsage) {
                                    callCodes.push(
                                        await arg.ctx.tools.encode({
                                            call: {
                                                id: toolCall.id,
                                                name: toolCall.function.name,
                                                arg: toolCall.function.arguments,
                                            },
                                            response: x,
                                        }),
                                    );
                                }
                            } else {
                                messages.push({
                                    role: "tool",
                                    content: "Tool call failed with no text response",
                                    tool_call_id: toolCall.id,
                                });
                            }
                        }
                    } catch (error) {
                        if (stopsToolLoop(error, arg)) throw error;
                        messages.push({
                            role: "tool",
                            content: "Tool call failed with error: " + error,
                            tool_call_id: toolCall.id,
                        });
                    }
                }

                body.messages = messages;

                // Send the next request recursively
                let resRec;
                let attempt = 0;

                do {
                    attempt++;
                    if (attempt > 1) arg.ctx.reportRetry?.();
                    resRec = await requestHTTPOpenAI(replacerURL, body, headers, arg);

                    if (resRec.type != "fail" || resRec.noRetry) {
                        break;
                    }
                    if (attempt <= db.requestRetrys) {
                        await sleep(toolRetryDelay(attempt), arg.abortSignal);
                        if (arg.abortSignal?.aborted) {
                            break;
                        }
                    }
                } while (attempt <= db.requestRetrys); // Retry up to db.requestRetrys times

                if (resRec.type === "fail" && resRec.noRetry) return resRec;
                if (!keepsToolRounds(arg)) return resRec.type === "fail" ? { ...resRec, noRetry: true } : resRec;

                const callCode = callCodes.join("\n\n");

                // Combine the tool call results with the main response (does not include text response if simplifiedToolUse is enabled)
                const result =
                    (db.simplifiedToolUse ? "" : ((await processTextResponse(dat)) ?? "") + "\n\n") + callCode;

                if (resRec.type === "fail") {
                    arg.ctx.alertError(`Failed to fetch model response after tool execution`);
                    return {
                        type: "success",
                        result: result,
                    };
                } else if (resRec.type === "success") {
                    return {
                        type: "success",
                        result: result + "\n\n" + resRec.result,
                        ...answerEnd(resRec.endReason),
                    };
                }

                return resRec;
            }

            const end = answerEnd(dat.choices?.[0]?.finish_reason, dat, body.max_tokens ?? body.max_completion_tokens);
            if (arg.multiGen && dat.choices) {
                if (arg.extractJson && (db.jsonSchemaEnabled || arg.schema)) {
                    const c: ["char", string][] = [];
                    for (const v of dat.choices as { message: { content: string } }[]) {
                        const extracted = await extractJSON(v.message.content ?? "", arg.extractJson!, arg.ctx);
                        c.push(["char", extracted]);
                    }

                    return {
                        type: "multiline",
                        result: c,
                        ...end,
                    };
                }
                return {
                    type: "multiline",
                    result: dat.choices.map((v: any) => {
                        return ["char", v.message.content ?? ""];
                    }),
                    ...end,
                };
            }

            const result = (await processTextResponse(dat)) ?? "";

            return {
                type: "success",
                result: result,
                ...end,
            };
        } catch (error) {
            if (hasNoRetry(error)) {
                return { type: "fail", result: error instanceof Error ? error.message : String(error), noRetry: true };
            }
            // As an ordinary failure, an abort during a tool call would be retried by the enclosing tool round.
            if (stopsToolLoop(error, arg)) throw error;
            return {
                type: "fail",
                result: language.errors.httpError + `${JSON.stringify(dat)}`,
            };
        }
    }

    if (dat?.error && dat.error.message) {
        return {
            type: "fail",
            result: language.errors.httpError + `${dat.error.message}`,
            ...providerFailureOptions(dat, res.status),
        };
    }

    return {
        type: "fail",
        result: language.errors.httpError + `${JSON.stringify(res.data)}`,
        ...providerFailureOptions(dat, res.status),
    };
}

/**
 * Sends buffered legacy Completions with `##` role sections and a final Response cue, using NanoGPT's configured
 * model/endpoint or `gpt-3.5-turbo-instruct`. Preview returns a success containing an unsupported-preview message.
 * HTTP failures use server/src/llm/messages.ts; a successful payload without `choices[0].text` throws.
 */
export async function requestOpenAILegacyInstruct(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const formated = arg.formated;
    const db = arg.ctx.db;
    const nanogpt = arg.aiModel === "nanogpt";
    const maxTokens = arg.maxTokens;
    const prompt =
        formated
            .filter((m) => m.content?.trim())
            .map((m) => {
                let author = "";

                if (m.role == "system") {
                    m.content = m.content.trim();
                }

                switch (m.role) {
                    case "user":
                        author = "User";
                        break;
                    case "assistant":
                        author = "Assistant";
                        break;
                    case "system":
                        author = "Instruction";
                        break;
                    default:
                        author = m.role;
                        break;
                }

                return `\n## ${author}\n${m.content.trim()}`;
                //return `\n\n${author}: ${m.content.trim()}`;
            })
            .join("") + `\n## Response\n`;

    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                error: "This model is not supported in preview mode",
            }),
        };
    }

    let body: any = {
        model: nanogpt ? db.nanogptRequestModel || arg.modelInfo.internalID : "gpt-3.5-turbo-instruct",
        prompt: prompt,
        max_tokens: maxTokens,
        ...applyParameters(
            {},
            ["temperature", "presence_penalty", "frequency_penalty"],
            {},
            { modelId: arg.aiModel, overrides: arg },
            db,
        ),
        top_p: 1,
        stop: ["User:", " User:", "user:", " user:"],
    };

    let headers: any = {
        "Content-Type": "application/json",
        Authorization: "Bearer " + getOpenAIRequestKey(arg, nanogpt ? db.nanogptKey : db.openAIKey),
    };

    if (nanogpt && db.nanogptProvider) {
        headers["X-Provider"] = db.nanogptProvider;
    }

    body = applyAdditionalParameters(body, headers, getAdditionalParameters(arg.ctx.db, arg.aiModel));

    const requestURL = nanogpt
        ? db.nanogptUseSubscriptionEndpoint
            ? NANOGPT_SUBSCRIPTION_LEGACY_ENDPOINT
            : NANOGPT_LEGACY_ENDPOINT
        : (arg.customURL ?? "https://api.openai.com/v1/completions");
    const response = await arg.ctx.transport.fetchBuffered(requestURL, {
        body: body,
        headers: headers,
        chatId: arg.chatId,
        abortSignal: arg.abortSignal,
    });

    if (!response.ok) {
        return {
            type: "fail",
            result: language.errors.httpError + `${JSON.stringify(response.data)}`,
            ...providerFailureOptions(response.data, response.status),
        };
    }
    const text: string = response.data.choices[0].text;
    return {
        type: "success",
        result: text.replace(/##\n/g, ""),
        ...answerEnd(response.data.choices[0].finish_reason, response.data, body.max_tokens),
    };
}

/**
 * The OpenAI Chat stream parser, one per response body (a tool follow-up builds a fresh one). Each blank-line
 * delimited SSE event's `data:` lines are joined and applied once; if a multi-line group fails JSON parsing, each
 * line is tried individually so a malformed line without a blank separator cannot hide following events. `[DONE]`
 * ends the parse. Content (per choice index with `multiGen`, else at key `"0"`), reasoning, and tool argument
 * deltas are concatenated, and at most one cumulative `StreamResponseChunk` snapshot is emitted per read that
 * applied an event (the flush emits one if none was). Tool calls (`__tool_calls`) ride on every snapshot, so they
 * survive to the final one. Every chunk may carry a cumulative `usage` and the consumer sums reports, so only the
 * last one is reported, once: at EOF (also after `[DONE]`) or before a provider error event fails the stream.
 */
function getTranStream(arg: RequestDataArgumentExtended, body: any): TransformStream<Uint8Array, StreamResponseChunk> {
    const events = new SseEvents();
    const readed: Record<string, string> = { "0": "" };
    const toolCalls: Record<
        string,
        {
            id: string | null;
            type: "function";
            function: { name: string | null; arguments: string };
        }
    > = {};
    let reasoningContent = "";
    let reasoningFromStructured = false;
    let done = false;
    let emitted = false;
    let finishReason: unknown;
    const answer: { model?: unknown; usage?: unknown } = {};
    let latestUsage: ReturnType<typeof parseOpenAIUsage> = null;
    const db = arg.ctx.db;
    // Retain only the latest selection per choice in this round. Usage, finish and [DONE] repeat the answer.
    let selections: Map<string, { source: string; value: string }> | undefined;

    const reportLatestUsage = () => {
        if (latestUsage) arg.ctx.reportUsage?.(latestUsage);
        latestUsage = null;
    };

    const applyEvents = (completeEvents: string[][]) => {
        let applied = false;
        let failure: Error | undefined;
        for (const dataLines of completeEvents) {
            if (done) break;
            const changed = forEachSsePayload(
                dataLines,
                (rawEvent) => {
                    if (done) return false;
                    const event = rawEvent as any;
                    if (event && typeof event === "object" && event.error) {
                        done = true;
                        failure = new ProviderResponseError(
                            typeof event.error === "string"
                                ? event.error
                                : typeof event.error.message === "string"
                                  ? event.error.message
                                  : JSON.stringify(event.error),
                            providerFailureOptions(event),
                        );
                        return false;
                    }
                    answer.model = event.model ?? answer.model;
                    if (event.usage && typeof event.usage === "object") {
                        answer.usage = event.usage;
                        readed["__usage"] = JSON.stringify(event.usage);
                        latestUsage = parseOpenAIUsage(event.usage) ?? latestUsage;
                    }
                    for (const choice of event.choices ?? []) {
                        // The first choice is the answer. Some servers send an empty reason in later chunks.
                        if (!choice.index) finishReason = choice.finish_reason || finishReason;
                        const delta = choice.delta;
                        const content = delta?.content ?? choice.text;
                        if (typeof content === "string") {
                            const index = arg.multiGen ? choice.index.toString() : "0";
                            readed[index] = (readed[index] ?? "") + content;
                        }
                        for (const toolCall of delta?.tool_calls ?? []) {
                            const index = toolCall.index ?? 0;
                            const call = (toolCalls[index] ??= {
                                id: toolCall.id || null,
                                type: "function",
                                function: { name: null, arguments: "" },
                            });
                            if (toolCall.id) call.id = toolCall.id;
                            if (toolCall.function?.name) call.function.name = toolCall.function.name;
                            if (typeof toolCall.function?.arguments === "string") {
                                call.function.arguments += toolCall.function.arguments;
                            }
                        }
                        const reasoning = delta?.reasoning_content ?? delta?.reasoning;
                        if (typeof reasoning === "string" && reasoning) {
                            reasoningFromStructured = true;
                            reasoningContent += reasoning;
                        }
                    }
                    return true;
                },
                {
                    onDone: () => {
                        done = true;
                    },
                },
            );
            applied = changed || applied;
        }
        if (failure) {
            reportLatestUsage();
            throw failure;
        }
        return applied;
    };

    const emit = async (control: TransformStreamDefaultController<StreamResponseChunk>) => {
        const limit = body.max_tokens ?? body.max_completion_tokens;
        const snapshot: StreamResponseChunk = { ...readed, ...snapshotEnd(finishReason, answer, limit) };
        let reasoning = reasoningContent;
        if (arg.modelInfo.flags.includes(LLMFlags.deepSeekThinkingOutput) && !reasoningFromStructured) {
            const content = readed["0"] ?? "";
            const end = content.lastIndexOf("</think>");
            if (end !== -1) {
                reasoning = content.slice(0, end).replace(/<think>/g, "");
                snapshot["0"] = content.slice(end + "</think>".length);
            }
        }
        if (arg.extractJson && (db.jsonSchemaEnabled || arg.schema)) {
            for (const key in snapshot) {
                if (key.startsWith("__")) continue;
                const source = snapshot[key].trim();
                // Only objects, arrays and fenced JSON can yield a selection. Keep partial text visible.
                if (!source.endsWith("}") && !source.endsWith("]") && !source.endsWith("```")) {
                    snapshot[key] = source;
                    continue;
                }
                selections ??= new Map();
                let selected = selections.get(key);
                if (selected?.source !== source) {
                    selected = { source, value: await extractJSON(source, arg.extractJson, arg.ctx) };
                    selections.set(key, selected);
                }
                snapshot[key] = selected.value;
            }
        }
        if (reasoning) {
            snapshot["__reasoning"] = reasoning;
        }
        if (Object.keys(toolCalls).length > 0) {
            snapshot["__tool_calls"] = JSON.stringify(toolCalls);
        }
        control.enqueue(snapshot);
        emitted = true;
    };

    return new TransformStream<Uint8Array, StreamResponseChunk>({
        async transform(chunk, control) {
            if (!done && applyEvents(events.push(chunk))) {
                await emit(control);
            }
        },
        async flush(control) {
            const pending = !done && (applyEvents(events.end()) || !emitted);
            reportLatestUsage();
            if (pending) {
                await emit(control);
            }
        },
    });
}

function wrapToolStream(
    stream: ReadableStream<StreamResponseChunk>,
    body: any,
    headers: Record<string, string>,
    replacerURL: string,
    arg: RequestDataArgumentExtended,
    networkOptions: LocalNetworkRequestOptions = {},
): ReadableStream<StreamResponseChunk> {
    return new ReadableStream<StreamResponseChunk>({
        async start(controller) {
            const db = arg.ctx.db;
            let reader = stream.getReader();
            let prefix = "";
            let lastValue: StreamResponseChunk = { "0": "" };

            const extractThoughts = (text: string) => {
                const { text: content, thoughts } = extractThoughtsBlocks(text);
                let reasoningContent = "";
                for (const thought of thoughts) {
                    const trimmed = thought.trim();
                    if (trimmed) reasoningContent += (reasoningContent ? "\n" : "") + trimmed;
                }
                return {
                    content,
                    reasoningContent,
                };
            };

            while (true) {
                const { done, value } = await reader.read();
                if (!done) lastValue = value;
                const { __tool_calls, __reasoning, ...rest } = lastValue;
                const answer = rest["0"] ?? "";
                const content = __reasoning ? `<Thoughts>\n${__reasoning}\n</Thoughts>\n${answer}` : answer;
                if (done) {
                    const toolCalls = Object.values(JSON.parse(__tool_calls || "{}") || {}) as ToolCall[];
                    if (toolCalls && toolCalls.length > 0) {
                        normalizeToolCalls(toolCalls);
                        const messages = body.messages as OpenAIChatExtra[];
                        let assistantContent = answer;
                        let assistantReasoningContent = "";
                        const shouldPassReasoning =
                            arg.modelInfo.flags.includes(LLMFlags.kimiK3PreservedThinking) ||
                            arg.modelInfo.flags.includes(LLMFlags.deepSeekThinkingInput) ||
                            (arg.modelInfo.flags.includes(LLMFlags.deepSeekThinkingToggle) &&
                                db.deepseekThinkingType === "enabled");

                        if (shouldPassReasoning && __reasoning) {
                            // The parser already separated reasoning. The answer can quote literal Thoughts tags.
                            assistantReasoningContent = __reasoning;
                        } else if (shouldPassReasoning) {
                            const extracted = extractThoughts(answer);
                            assistantContent = extracted.content;
                            assistantReasoningContent = extracted.reasoningContent;
                        }

                        const assistantMessage: OpenAIChatExtra = {
                            role: "assistant",
                            content: db.simplifiedToolUse ? "" : assistantContent,
                            tool_calls: toolCalls.map((call) => ({
                                id: call.id,
                                type: "function",
                                function: {
                                    name: call.function.name,
                                    arguments: call.function.arguments,
                                },
                            })),
                        };
                        if (assistantReasoningContent) {
                            assistantMessage.reasoning_content = assistantReasoningContent;
                        }

                        messages.push(assistantMessage);

                        const callCodes: string[] = [];

                        for (const toolCall of toolCalls) {
                            arg.ctx.tools.attempt?.();
                            if (!toolCall.function?.name) {
                                messages.push({
                                    role: "tool",
                                    content: "Tool call failed: malformed tool call payload",
                                    tool_call_id: toolCall.id,
                                });
                                continue;
                            }
                            try {
                                const functionArgs = JSON.parse(toolCall.function.arguments);
                                const tool = arg.tools?.find((t) => t.name === toolCall.function.name);
                                if (!tool) {
                                    messages.push({
                                        role: "tool",
                                        content: "No tool found with name: " + toolCall.function.name,
                                        tool_call_id: toolCall.id,
                                    });
                                } else {
                                    const parsed = functionArgs;
                                    const x = (await arg.ctx.tools.call(tool.name, parsed)).filter(
                                        (m) => m.type === "text",
                                    );
                                    if (x.length > 0) {
                                        messages.push({
                                            role: "tool",
                                            content: x.map((block) => block.text).join("\n"),
                                            tool_call_id: toolCall.id,
                                        });
                                        if (arg.rememberToolUsage) {
                                            callCodes.push(
                                                await arg.ctx.tools.encode({
                                                    call: {
                                                        id: toolCall.id,
                                                        name: toolCall.function.name,
                                                        arg: toolCall.function.arguments,
                                                    },
                                                    response: x,
                                                }),
                                            );
                                        }
                                    } else {
                                        messages.push({
                                            role: "tool",
                                            content: "Tool call failed with no text response",
                                            tool_call_id: toolCall.id,
                                        });
                                    }
                                }
                            } catch (error) {
                                if (stopsToolLoop(error, arg)) throw error;
                                messages.push({
                                    role: "tool",
                                    content: "Tool call failed with error: " + error,
                                    tool_call_id: toolCall.id,
                                });
                            }
                        }

                        body.messages = messages;

                        let resRec: Response | undefined;
                        let attempt = 0;
                        let failure: ProviderResponseError | undefined;
                        let failureStatus: number | undefined;

                        do {
                            attempt++;
                            if (attempt > 1) arg.ctx.reportRetry?.();
                            limitCacheControls(body, false);
                            const handshake = await requestProviderStream(arg.ctx.transport, replacerURL, {
                                body: JSON.stringify(body),
                                method: "POST",
                                headers: headers,
                                signal: arg.abortSignal,
                                chatId: arg.chatId,
                                interceptor: "openai_tool",
                                requestTimeoutMs: networkOptions.requestTimeoutMs,
                            });

                            if (handshake.ok) {
                                resRec = handshake.response;
                                break;
                            }
                            failure = handshake.error;
                            failureStatus = handshake.status;
                            if (failure.noRetry) throw failure;
                            if (attempt <= db.requestRetrys) {
                                await sleep(toolRetryDelay(attempt), arg.abortSignal);
                                if (arg.abortSignal?.aborted) {
                                    break;
                                }
                            }
                        } while (attempt <= db.requestRetrys); // Retry up to db.requestRetrys times

                        if (!resRec) {
                            const mustFail =
                                failureStatus === 200 || failureStatus === undefined || !keepsToolRounds(arg);
                            if (mustFail && !arg.abortSignal?.aborted) {
                                throw new Error(failure?.message);
                            }
                            arg.ctx.alertError(`Failed to fetch model response after tool execution`);
                            return controller.close();
                        }

                        const transtream = getTranStream(arg, body);
                        // An aborted or failed body errors the transform\'s readable side, which the reader sees;
                        // unhandled, the rejected pipe would end the server process.
                        resRec.body!.pipeTo(transtream.writable).catch(() => {});

                        reader = transtream.readable.getReader();
                        lastValue = { "0": "" };

                        if (keepsToolRounds(arg)) {
                            prefix +=
                                (content && !db.simplifiedToolUse ? content + "\n\n" : "") + callCodes.join("\n\n");
                        }
                        controller.enqueue({ "0": prefix });

                        continue;
                    }
                    return controller.close();
                }

                controller.enqueue({ ...rest, "0": (prefix ? prefix + "\n\n" : "") + content });
            }
        },
    });
}
