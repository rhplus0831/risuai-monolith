// Port of the former `src/ts/process/request/openAI/responses.ts` (the client's dependencies are `arg.ctx`'s).
import { toolInputJson } from "../toolHistory.ts";
import { messages as language } from "../messages.ts";
import { LLMFlags } from "../../../../shared/llm.ts";
import { parseOpenAIUsage } from "../../../../shared/llm/usage.ts";
import { simplifySchema, sleep, toolRetryDelay } from "../util.ts";
import { NANOGPT_RESPONSES_ENDPOINT } from "../../../../shared/llm/providers/nanogpt.ts";

import { extractJSON, getOpenAIJSONSchema } from "../jsonSchema.ts";
import type { RequestDataArgumentExtended, requestDataResponse, StreamResponseChunk } from "../request.ts";
import {
    answerEnd,
    applyAdditionalParameters,
    applyParameters,
    enforceOutputTokenCap,
    getAdditionalParameters,
    hasNoRetry,
    isOutputTokenCap,
    isReasoningCapabilityParameter,
    keepsToolRounds,
    normalizeGPT5Sampling,
    openAIWireParameters,
    providerFailureOptions,
    ProviderResponseError,
    requestProviderStream,
} from "../shared.ts";

import type {
    OpenAIChatExtra,
    ResponseFunctionCallItem,
    ResponseInputItem,
    ResponseItem,
    ResponseOutputItem,
} from "./types.ts";
import {
    getLocalNetworkRequestOptions,
    getOpenAIRequestKey,
    isOpenRouterURL,
    isResponsesPdf,
    unsupportedMediaFailure,
    type LocalNetworkRequestOptions,
} from "./shared.ts";
import {
    addPromptCacheBreakpoint,
    getGPT56PromptCacheKey,
    isGPT56Model,
    responsesCacheableContentTypes,
} from "./promptCache.ts";

function responseTextContentToString(content: any): string {
    if (typeof content === "string") {
        return content;
    }
    if (Array.isArray(content)) {
        return content.map((c) => c?.text ?? "").join("\n");
    }
    return "";
}

async function decodeRememberedToolCallsForResponses(
    text: string,
    arg: RequestDataArgumentExtended,
): Promise<ResponseItem[]> {
    const items: ResponseItem[] = [];
    const segments = text.split(/(<tool_call>.*?<\/tool_call>)/gms);
    let currentContent = "";

    for (const segment of segments) {
        const toolCallMatch = segment.match(/<tool_call>(.*?)<\/tool_call>/s);
        if (!toolCallMatch) {
            currentContent += segment;
            continue;
        }

        if (currentContent.trim()) {
            items.push({
                content: [{ type: "output_text", text: currentContent, annotations: [] }],
                role: "assistant",
                status: "completed",
                type: "message",
            });
            currentContent = "";
        }

        const decoded = await arg.ctx.tools.decode(toolCallMatch[1]);
        const args = decoded && toolInputJson(decoded.call.arg);
        if (decoded && args) {
            items.push({
                type: "function_call",
                call_id: decoded.call.id,
                name: decoded.call.name,
                arguments: args,
                status: "completed",
            });
            items.push({
                type: "function_call_output",
                call_id: decoded.call.id,
                output: decoded.response
                    .filter((m) => m.type === "text")
                    .map((m) => (m as { text: string }).text)
                    .join("\n"),
            });
        }
    }

    if (currentContent.trim()) {
        items.push({
            content: [{ type: "output_text", text: currentContent, annotations: [] }],
            role: "assistant",
            status: "completed",
            type: "message",
        });
    }

    return items;
}

async function buildResponseInputItems(arg: RequestDataArgumentExtended, openrouter: boolean): Promise<ResponseItem[]> {
    const items: ResponseItem[] = [];
    const developerRole = arg.modelInfo.flags.includes(LLMFlags.DeveloperRole);
    const db = arg.ctx.db;
    const supportsExplicitPromptCaching = !openrouter && isGPT56Model(getResponsesRequestModel(arg));

    for (const content of arg.formated as OpenAIChatExtra[]) {
        switch (content.role) {
            case "function":
                break;
            case "tool": {
                items.push({
                    type: "function_call_output",
                    call_id: content.tool_call_id ?? "",
                    output: responseTextContentToString(content.content),
                });
                break;
            }
            case "assistant": {
                if (typeof content.content === "string" && content.content.includes("<tool_call>")) {
                    items.push(...(await decodeRememberedToolCallsForResponses(content.content, arg)));
                    break;
                }

                const text = responseTextContentToString(content.content);
                const item: ResponseOutputItem = {
                    content: text ? [{ type: "output_text", text: text, annotations: [] }] : [],
                    role: "assistant",
                    status: "completed",
                    type: "message",
                };
                items.push(item);

                if (content.tool_calls) {
                    for (const toolCall of content.tool_calls) {
                        items.push({
                            type: "function_call",
                            call_id: toolCall.id,
                            name: toolCall.function.name,
                            arguments: toolCall.function.arguments,
                            status: "completed",
                        });
                    }
                }
                break;
            }
            case "user":
            case "developer":
            case "system": {
                const role = content.role === "system" && developerRole ? "developer" : content.role;
                const item: ResponseInputItem = {
                    content: [],
                    role: role as "user" | "system" | "developer",
                };

                const text = responseTextContentToString(content.content);
                if (text || db.newOAIHandle === false) {
                    item.content.push({ type: "input_text", text });
                }

                const multimodals = content.multimodals ?? [];
                for (const multimodal of multimodals) {
                    if (multimodal.type === "image") {
                        item.content.push({
                            type: "input_image",
                            detail: (db.gptVisionQuality ?? "auto") as "high" | "low" | "auto",
                            image_url: multimodal.base64,
                        });
                    } else if (isResponsesPdf(multimodal)) {
                        item.content.push({
                            type: "input_file",
                            file_data: multimodal.base64,
                        });
                    }
                }

                if (item.content.length > 0) {
                    if (content.cachePoint && supportsExplicitPromptCaching) {
                        item.content = addPromptCacheBreakpoint(item.content, responsesCacheableContentTypes);
                    }
                    items.push(item);
                }
                break;
            }
        }
    }

    return items;
}

function getResponsesRequestURL(arg: RequestDataArgumentExtended): { requestURL: string; risuIdentify: boolean } {
    const db = arg.ctx.db;
    const aiModel = arg.aiModel;
    // NanoGPT does not expose a subscription Responses endpoint.
    let requestURL =
        aiModel === "nanogpt" ? NANOGPT_RESPONSES_ENDPOINT : (arg.customURL ?? "https://api.openai.com/v1/responses");
    if (arg.modelInfo?.endpoint) {
        requestURL = arg.modelInfo.endpoint;
    }

    let risuIdentify = false;
    if (requestURL.startsWith("risu::")) {
        risuIdentify = true;
        requestURL = requestURL.replace("risu::", "");
    }

    if (aiModel === "reverse_proxy" && db.autofillRequestUrl) {
        try {
            const url = new URL(requestURL);
            const pathSegments = url.pathname.split("/").filter(Boolean);
            const lastSegment = pathSegments[pathSegments.length - 1] ?? "";

            if (url.searchParams.has("api-version") && url.pathname.includes("/responses")) {
                // Azure-style Responses API URL already includes the endpoint
            } else if (lastSegment === "responses") {
                // keep as-is
            } else if (lastSegment === "v1") {
                url.pathname = url.pathname.replace(/\/?$/, "/responses");
            } else {
                url.pathname = url.pathname.replace(/\/?$/, "/v1/responses");
            }

            requestURL = url.toString();
        } catch {
            const [baseURL, query] = requestURL.split("?", 2);
            let nextURL = baseURL;
            const pathSegments = nextURL.split("/").filter(Boolean);
            const lastSegment = pathSegments[pathSegments.length - 1] ?? "";
            const hasApiVersion = query?.includes("api-version=");

            if (hasApiVersion && nextURL.includes("/responses")) {
                // Azure-style Responses API URL already includes the endpoint
            } else if (lastSegment === "responses") {
                // keep as-is
            } else if (lastSegment === "v1") {
                nextURL += nextURL.endsWith("/") ? "responses" : "/responses";
            } else {
                nextURL += nextURL.endsWith("/") ? "v1/responses" : "/v1/responses";
            }

            requestURL = query ? `${nextURL}?${query}` : nextURL;
        }
    }

    return { requestURL, risuIdentify };
}

function buildResponsesHeaders(arg: RequestDataArgumentExtended, risuIdentify: boolean): Record<string, string> {
    const db = arg.ctx.db;
    const aiModel = arg.aiModel;
    const headers: Record<string, string> = {
        Authorization: "Bearer " + getOpenAIRequestKey(arg, aiModel === "nanogpt" ? db.nanogptKey : db.openAIKey),
        "Content-Type": "application/json",
    };

    if (risuIdentify) {
        headers["X-Proxy-Risu"] = "RisuAI";
    }
    if (aiModel === "nanogpt" && db.nanogptProvider && !db.nanogptUseSubscriptionEndpoint) {
        headers["X-Provider"] = db.nanogptProvider;
    }

    return headers;
}

function getResponsesRequestModel(arg: RequestDataArgumentExtended): string {
    const db = arg.ctx.db;
    if (arg.aiModel === "nanogpt") {
        return db.nanogptRequestModel || arg.modelInfo.internalID || arg.aiModel;
    }
    return arg.modelInfo.internalID || arg.aiModel || "gpt-4.1";
}

function sanitizeResponsesContinuationItem(item: any): ResponseItem | null {
    if (item?.type === "reasoning") {
        const summary = Array.isArray(item.summary)
            ? item.summary
                  .filter((part: any) => part?.type === "summary_text" && typeof part.text === "string")
                  .map((part: any) => ({ type: "summary_text", text: part.text }))
            : [];
        const content = Array.isArray(item.content)
            ? item.content
                  .filter((part: any) => part?.type === "reasoning_text" && typeof part.text === "string")
                  .map((part: any) => ({ type: "reasoning_text", text: part.text }))
            : [];
        const encrypted = typeof item.encrypted_content === "string" && item.encrypted_content.length > 0;
        // With storage disabled, replay requires encrypted reasoning even when summary or content text is present.
        if (!encrypted) return null;
        const reasoning = {
            type: "reasoning" as const,
            ...(typeof item.id === "string" ? { id: item.id } : {}),
            ...(["in_progress", "completed", "incomplete"].includes(item.status) ? { status: item.status } : {}),
            summary,
            ...(content.length ? { content } : {}),
            encrypted_content: item.encrypted_content,
        };
        return reasoning;
    }
    if (item?.type === "function_call" && item.call_id && item.name) {
        return {
            type: "function_call",
            call_id: item.call_id,
            name: item.name,
            arguments: item.arguments ?? "",
            status: item.status ?? "completed",
        };
    }

    if (item?.type === "message") {
        const content = (item.content ?? []).flatMap((contentItem: any) => {
            if (contentItem?.type === "output_text") {
                return [
                    { type: "output_text", text: contentItem.text ?? "", annotations: contentItem.annotations ?? [] },
                ];
            }
            if (contentItem?.type === "refusal") {
                return [{ type: "refusal", refusal: contentItem.refusal ?? "" }];
            }
            return [];
        });

        return {
            type: "message",
            role: item.role ?? "assistant",
            status: item.status ?? "completed",
            content,
        };
    }

    return null;
}

function toExternalResponsesBody(body: Record<string, any>): Record<string, any> {
    const requestBody = { ...body };
    if (!Array.isArray(requestBody.input)) return requestBody;
    // A tool follow-up only appends to input. Keep this send's list independent and share the immutable payloads.
    if (requestBody.store === false) {
        requestBody.input = requestBody.input.flatMap((item: any) => {
            const sanitized = sanitizeResponsesContinuationItem(item);
            if (sanitized) {
                return [sanitized];
            }
            if (item?.type === "reasoning") {
                return [];
            }
            if (item && typeof item === "object") {
                const { id: _serverItemId, ...clientItem } = item;
                return [clientItem];
            }
            return [item];
        });
    } else {
        requestBody.input = requestBody.input.slice();
    }
    return requestBody;
}

async function buildResponsesBody(
    arg: RequestDataArgumentExtended,
    openrouter = arg.aiModel === "openrouter" || isOpenRouterURL(getResponsesRequestURL(arg).requestURL),
): Promise<Record<string, any>> {
    const db = arg.ctx.db;
    const tools: any[] = [];

    if (arg.tools && arg.tools.length > 0) {
        tools.push(
            ...arg.tools.map((tool) => ({
                type: "function",
                name: tool.name,
                description: tool.description,
                parameters: simplifySchema(tool.inputSchema),
            })),
        );
    }
    if ((arg.tools?.length !== 0 || arg.allowConfiguredTools === true) && db.modelTools.includes("search")) {
        tools.push({ type: "web_search_preview" });
    }

    const responseParameters = arg.modelInfo.parameters.filter(
        (p) =>
            ["temperature", "top_p", "reasoning_effort", "verbosity"].includes(p) || isReasoningCapabilityParameter(p),
    );

    let body = applyParameters(
        {
            model: getResponsesRequestModel(arg),
            input: await buildResponseInputItems(arg, openrouter),
            max_output_tokens: arg.maxTokens,
            tools: tools,
            store: false,
        },
        responseParameters,
        {
            reasoning_effort: "reasoning.effort",
            verbosity: "text.verbosity",
        },
        {
            modelId: arg.modelInfo.id,
        },
        arg.ctx.db,
    );

    if (body.tools.length === 0) {
        delete body.tools;
    }
    if (arg.modelInfo.parameters.includes("reasoning_effort" as any)) {
        body.reasoning ??= {};
        body.reasoning.summary ??= "auto";
    }
    if (arg.aiModel === "ollama-cloud") {
        delete body.store;
    }
    if (db.jsonSchemaEnabled || arg.schema) {
        body.text ??= {};
        body.text.format = {
            type: "json_schema",
            ...(await getOpenAIJSONSchema(arg.ctx, arg.schema)),
        };
    }

    normalizeGPT5Sampling(body, arg.modelInfo.parameters, "responses");
    if (!openrouter) {
        const promptCacheKey = getGPT56PromptCacheKey(body.model, body.input, arg.chatRef?.chatId);
        if (promptCacheKey) {
            body.prompt_cache_key = promptCacheKey;
        }
    }
    return body;
}

async function incompleteResponseError(data: any, arg: RequestDataArgumentExtended, fallback = "") {
    const reason = data?.incomplete_details?.reason ?? "unknown";
    const partialText = (await extractResponsesText(data, { ...arg, extractJson: undefined })) || fallback;
    return new ProviderResponseError(`Incomplete response: ${reason}${partialText ? `\n${partialText}` : ""}`, {
        noRetry: true,
    });
}

/** Reports the usage of an answer, also of an incomplete one: the provider charges for it all the same. */
function reportResponsesUsage(data: any, arg: RequestDataArgumentExtended) {
    const parsedUsage = parseOpenAIUsage(data?.usage);
    if (parsedUsage) arg.ctx.reportUsage?.(parsedUsage);
}

function collectResponsesReasoningText(value: any): string[] {
    if (!value) {
        return [];
    }
    if (typeof value === "string") {
        return [value];
    }
    if (Array.isArray(value)) {
        return value.flatMap((item) => collectResponsesReasoningText(item));
    }
    if (typeof value !== "object") {
        return [];
    }

    const texts: string[] = [];
    for (const key of ["text", "summary_text", "reasoning_text", "reasoning", "summary"]) {
        if (typeof value[key] === "string") {
            texts.push(value[key]);
        }
    }
    return texts;
}

function extractResponsesReasoningTexts(item: any): string[] {
    if (item?.type !== "reasoning") {
        return [];
    }

    const texts = [...collectResponsesReasoningText(item.summary), ...collectResponsesReasoningText(item.content)];
    for (const key of ["text", "summary_text", "reasoning_text", "reasoning"]) {
        if (typeof item[key] === "string") {
            texts.push(item[key]);
        }
    }

    return texts.filter((text) => text.length > 0);
}

async function extractResponsesText(data: any, arg: RequestDataArgumentExtended): Promise<string> {
    const db = arg.ctx.db;
    const texts: string[] = [];
    const refusals: string[] = [];
    const thoughts: string[] = [];
    const hasTopLevelOutputText = typeof data?.output_text === "string";

    if (hasTopLevelOutputText) {
        texts.push(data.output_text);
    }

    for (const item of data?.output ?? []) {
        if (item?.type === "reasoning") {
            thoughts.push(...extractResponsesReasoningTexts(item));
        }
        if (item?.type !== "message") {
            continue;
        }
        for (const content of item.content ?? []) {
            if (!hasTopLevelOutputText && content?.type === "output_text" && content.text) {
                texts.push(content.text);
            }
            if (content?.type === "refusal" && content.refusal) {
                refusals.push(content.refusal);
            }
        }
    }

    if (refusals.length > 0 && texts.length === 0) {
        return refusals.join("\n");
    }

    let result = texts.join("\n");
    if (thoughts.length > 0 && !result.startsWith("<Thoughts>")) {
        result = `<Thoughts>\n\n${thoughts.join("\n\n")}\n\n</Thoughts>\n${result}`;
    }
    if (arg.extractJson && (db.jsonSchemaEnabled || arg.schema)) {
        return await extractJSON(result, arg.extractJson, arg.ctx);
    }

    return result;
}

function extractResponsesFunctionCalls(data: any): ResponseFunctionCallItem[] {
    return (data?.output ?? [])
        .filter((item: any) => item?.type === "function_call" && item.name && item.call_id)
        .map((item: any) => sanitizeResponsesContinuationItem(item))
        .filter((item: any): item is ResponseFunctionCallItem => item?.type === "function_call");
}

async function appendResponsesToolOutputs(
    body: any,
    calls: ResponseFunctionCallItem[],
    arg: RequestDataArgumentExtended,
    assistantText: string,
    outputItems: any[],
): Promise<string> {
    const db = arg.ctx.db;
    const input = body.input as ResponseItem[];
    for (const item of outputItems) {
        const sanitized = sanitizeResponsesContinuationItem(item);
        if (!sanitized) {
            continue;
        }
        if (db.simplifiedToolUse && item?.type === "message") {
            input.push({ ...sanitized, content: [] });
        } else {
            input.push(sanitized);
        }
    }

    const callCodes: string[] = [];
    for (const toolCall of calls) {
        arg.ctx.tools.attempt?.();
        let output = "Tool call failed with no text response";
        try {
            const parsed = toolCall.arguments ? JSON.parse(toolCall.arguments) : {};
            const tool = arg.tools?.find((t) => t.name === toolCall.name);
            if (!tool) {
                output = "No tool found with name: " + toolCall.name;
            } else {
                const used = (await arg.ctx.tools.call(tool.name, parsed)).filter((m) => m.type === "text");
                if (used.length > 0) {
                    output = used.map((block) => block.text).join("\n");
                    if (arg.rememberToolUsage) {
                        callCodes.push(
                            await arg.ctx.tools.encode({
                                call: {
                                    id: toolCall.call_id,
                                    name: toolCall.name,
                                    arg: toolCall.arguments,
                                },
                                response: used,
                            }),
                        );
                    }
                }
            }
        } catch (error) {
            // A tool's own error is an answer. A cancelled request or an ended Lua run must stop the loop.
            if (
                arg.ctx.signal.aborted ||
                arg.abortSignal?.aborted ||
                hasNoRetry(error) ||
                (error as { name?: string })?.name === "AbortError"
            ) {
                throw error;
            }
            output = "Tool call failed with error: " + error;
        }
        input.push({
            type: "function_call_output",
            call_id: toolCall.call_id,
            output,
        });
    }

    return [!db.simplifiedToolUse && keepsToolRounds(arg) ? assistantText : "", callCodes.join("\n\n")]
        .filter(Boolean)
        .join("\n\n");
}

type ResponsesFailResponse = {
    type: "fail";
    result: string;
    endReason?: "length";
    noRetry?: boolean;
    failByServerError?: boolean;
};

type ResponsesRoundResult =
    | { kind: "fail"; response: ResponsesFailResponse }
    | { kind: "calls"; data: any; calls: ResponseFunctionCallItem[] }
    | { kind: "text"; result: string };

/** Execute one buffered OpenAI Responses fetch and classify failures, tool calls, or final text. */
async function fetchResponsesRound(
    requestURL: string,
    body: any,
    headers: Record<string, string>,
    arg: RequestDataArgumentExtended,
): Promise<ResponsesRoundResult> {
    const response = await arg.ctx.transport.fetchBuffered(requestURL, {
        body: toExternalResponsesBody(body),
        headers: headers,
        chatId: arg.chatId,
        abortSignal: arg.abortSignal,
        interceptor: "openai_response_api",
    });

    if (!response.ok) {
        return {
            kind: "fail",
            response: {
                type: "fail",
                result: language.errors.httpError + `${JSON.stringify(response.data)}`,
                ...providerFailureOptions(response.data, response.status),
            },
        };
    }

    const data = response.data as any;
    if (data?.status === "failed" || data?.error) {
        return {
            kind: "fail",
            response: {
                type: "fail",
                result: JSON.stringify(data.error ?? data),
                ...providerFailureOptions(data, response.status),
            },
        };
    }
    reportResponsesUsage(data, arg);
    const end = answerEnd(data?.incomplete_details?.reason);
    if (data?.status === "incomplete") {
        const error = await incompleteResponseError(data, arg);
        return { kind: "fail", response: { type: "fail", result: error.message, noRetry: true, ...end } };
    }

    const calls = extractResponsesFunctionCalls(data);
    if (calls.length > 0) {
        return { kind: "calls", data, calls };
    }

    const result = await extractResponsesText(data, arg);
    if (!result) {
        const incomplete = data?.incomplete_details?.reason
            ? `Incomplete response: ${data.incomplete_details.reason}`
            : "";
        return { kind: "fail", response: { type: "fail", result: incomplete || JSON.stringify(data), ...end } };
    }

    return { kind: "text", result };
}

async function requestHTTPResponsesAPI(
    requestURL: string,
    body: any,
    headers: Record<string, string>,
    arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
    const db = arg.ctx.db;
    const prefixes: string[] = [];
    let toolsExecuted = false;

    while (true) {
        let round: ResponsesRoundResult;
        if (!toolsExecuted) {
            round = await fetchResponsesRound(requestURL, body, headers, arg);
            if (round.kind === "fail") {
                return round.response;
            }
        } else {
            if (arg.abortSignal?.aborted) {
                return { type: "fail", result: "Aborted", noRetry: true };
            }
            let attempt = 0;
            do {
                attempt++;
                if (attempt > 1) arg.ctx.reportRetry?.();
                round = await fetchResponsesRound(requestURL, body, headers, arg);
                if (round.kind !== "fail" || round.response.noRetry || arg.abortSignal?.aborted) {
                    break;
                }
                if (attempt <= db.requestRetrys) {
                    await sleep(toolRetryDelay(attempt), arg.abortSignal);
                    if (arg.abortSignal?.aborted) {
                        break;
                    }
                }
            } while (attempt <= db.requestRetrys);

            if (round.kind === "fail") {
                return { ...round.response, noRetry: true };
            }
        }

        if (round.kind === "calls") {
            if (arg.abortSignal?.aborted) {
                return {
                    type: "fail",
                    result: "Aborted",
                    ...(toolsExecuted ? { noRetry: true } : {}),
                };
            }
            const assistantText = await extractResponsesText(round.data, arg);
            const prefix = await appendResponsesToolOutputs(
                body,
                round.calls,
                arg,
                assistantText,
                round.data.output ?? [],
            );
            if (prefix) {
                prefixes.push(prefix);
            }
            toolsExecuted = true;
            continue;
        }

        return {
            type: "success",
            result: prefixes.length > 0 ? [...prefixes, round.result].join("\n\n") : round.result,
        };
    }
}

type ResponsesStreamState = { output: any[] };

function getResponsesTranStream(
    arg: RequestDataArgumentExtended,
    state: ResponsesStreamState = { output: [] },
): TransformStream<Uint8Array, StreamResponseChunk> {
    const db = arg.ctx.db;
    const decoder = new TextDecoder();
    let buffer = "";
    type StreamPart = { key?: string; text: string; done: boolean };
    const textParts: StreamPart[] = [];
    const reasoningParts: StreamPart[] = [];
    let completedText: string | undefined;
    let clearStreamReasoning = false;
    let lastExtraction: { source: string; value: string } | undefined;
    const calls: Record<string, ResponseFunctionCallItem> = {};
    let callsChanged = false;
    let emitted = false;

    const retainOutput = (item: any, position?: number) => {
        if (!item || !["reasoning", "message", "function_call"].includes(item.type)) return;
        const existing = state.output.findIndex(
            (previous) =>
                previous &&
                ((item.id && previous.id === item.id) || (item.call_id && previous.call_id === item.call_id)),
        );
        const index =
            Number.isInteger(position) && position! >= 0 ? position! : existing >= 0 ? existing : state.output.length;
        const previous = existing >= 0 ? state.output[existing] : state.output[index];
        if (existing >= 0 && existing !== index) delete state.output[existing];
        state.output[index] = { ...previous, ...item };
        if (item.type === "function_call") {
            callsChanged = true;
            for (const key of [item.id, item.call_id, String(index)]) delete calls[key];
            const call = sanitizeResponsesContinuationItem(state.output[index]);
            if (call && "type" in call && call.type === "function_call") calls[call.call_id] = call;
        }
    };

    const outputPartKey = (event: any): string | undefined =>
        event?.item_id !== undefined || event?.output_index !== undefined || event?.content_index !== undefined
            ? `${event.item_id ?? event.output_index ?? ""}:${event.content_index ?? 0}`
            : undefined;

    const reasoningPartKey = (event: any, kind: string): string | undefined =>
        event?.item_id !== undefined ||
        event?.output_index !== undefined ||
        event?.summary_index !== undefined ||
        event?.content_index !== undefined
            ? `${kind}:${event.item_id ?? event.output_index ?? ""}:${event.summary_index ?? event.content_index ?? 0}`
            : undefined;

    const appendPartDelta = (parts: StreamPart[], key: string | undefined, delta?: string) => {
        if (!delta) return;
        let part =
            key !== undefined
                ? parts.find((entry) => entry.key === key)
                : parts.findLast((entry) => !entry.done && entry.key === undefined);
        if (!part) {
            part = { ...(key !== undefined ? { key } : {}), text: "", done: false };
            parts.push(part);
        }
        part.text += delta;
    };

    const finalizePart = (parts: StreamPart[], key: string | undefined, finalPartText?: string) => {
        let part =
            key !== undefined
                ? parts.find((entry) => entry.key === key)
                : parts.findLast((entry) => !entry.done && entry.key === undefined);
        if (!part) {
            if (!finalPartText) return;
            parts.push({ ...(key !== undefined ? { key } : {}), text: finalPartText, done: true });
            return;
        }
        if (finalPartText) {
            part.text = finalPartText;
        }
        part.done = true;
    };

    const currentText = () =>
        completedText ??
        textParts
            .map((part) => part.text)
            .filter((partText) => partText.length > 0)
            .join("\n");
    const currentReasoning = () =>
        clearStreamReasoning
            ? ""
            : reasoningParts
                  .map((part) => part.text)
                  .filter((partText) => partText.length > 0)
                  .join("\n\n");

    const emit = async (controller: TransformStreamDefaultController<StreamResponseChunk>) => {
        let result = currentText();
        const reasoning = currentReasoning();
        if (reasoning) {
            result = `<Thoughts>\n\n${reasoning}\n\n</Thoughts>\n${result}`;
        }
        if (arg.extractJson && (db.jsonSchemaEnabled || arg.schema)) {
            // A tool-only update can repeat the answer. Resolve its CBS path once.
            if (lastExtraction?.source !== result) {
                lastExtraction = { source: result, value: await extractJSON(result, arg.extractJson, arg.ctx) };
            }
            result = lastExtraction.value;
        }
        const chunk: Record<string, string> = { "0": result };
        if (Object.keys(calls).length > 0) {
            chunk["__tool_calls"] = JSON.stringify(calls);
        }
        controller.enqueue(chunk);
        emitted = true;
        callsChanged = false;
    };

    const applyEvent = async (event: any) => {
        const type = event?.type;
        if (type === "response.output_text.delta" || type === "response.refusal.delta") {
            appendPartDelta(textParts, outputPartKey(event), event.delta);
        } else if (type === "response.output_text.done" || type === "response.refusal.done") {
            const doneText =
                typeof event.text === "string"
                    ? event.text
                    : typeof event.refusal === "string"
                      ? event.refusal
                      : undefined;
            finalizePart(textParts, outputPartKey(event), doneText);
        } else if (
            type === "response.reasoning_summary_text.delta" ||
            type === "response.reasoning_text.delta" ||
            type === "response.reasoning.delta"
        ) {
            const kind = type === "response.reasoning_summary_text.delta" ? "summary" : "reasoning";
            appendPartDelta(reasoningParts, reasoningPartKey(event, kind), event.delta);
        } else if (
            type === "response.reasoning_summary_text.done" ||
            type === "response.reasoning_text.done" ||
            type === "response.reasoning.done"
        ) {
            const kind = type === "response.reasoning_summary_text.done" ? "summary" : "reasoning";
            finalizePart(
                reasoningParts,
                reasoningPartKey(event, kind),
                typeof event.text === "string" ? event.text : undefined,
            );
        } else if (type === "response.function_call_arguments.delta") {
            callsChanged = true;
            const key = event.call_id ?? event.item_id ?? event.output_index?.toString() ?? "0";
            calls[key] ??= { type: "function_call", call_id: event.call_id ?? key, name: "", arguments: "" };
            calls[key].arguments += event.delta ?? "";
        } else if (type === "response.output_item.done") {
            retainOutput(event.item, event.output_index);
        } else if (type === "response.failed" || type === "response.error" || type === "error") {
            throw new ProviderResponseError(
                arg.ctx.redactText(JSON.stringify(event.error ?? event.response?.error ?? event)),
                providerFailureOptions(event),
            );
        } else if (type === "response.incomplete" || event.response?.status === "incomplete") {
            reportResponsesUsage(event.response, arg);
            throw await incompleteResponseError(event.response, arg, currentText());
        } else if (type === "response.completed") {
            reportResponsesUsage(event.response, arg);
            for (const [index, item] of (event.response?.output ?? []).entries()) retainOutput(item, index);
            // Preserve the full answer like the deltas above. Only emit applies the JSON path.
            const finalText = await extractResponsesText(event.response, { ...arg, extractJson: undefined });
            if (finalText) {
                completedText = finalText;
                if (finalText.startsWith("<Thoughts>")) {
                    clearStreamReasoning = true;
                }
            }
        }
    };

    const processBufferedEvents = async (
        controller: TransformStreamDefaultController<StreamResponseChunk>,
        final = false,
    ) => {
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() ?? "";
        if (final && buffer.trim()) {
            events.push(buffer);
            buffer = "";
        }

        // Apply all events in order, then publish at most one cumulative snapshot per upstream read.
        const previousText = currentText();
        const previousReasoning = currentReasoning();
        let received = false;
        for (const rawEvent of events) {
            const dataLines = rawEvent
                .split(/\r?\n/)
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.replace(/^data:\s?/, ""));
            if (dataLines.length === 0) {
                continue;
            }
            const data = dataLines.join("\n");
            try {
                if (data !== "[DONE]") await applyEvent(JSON.parse(data));
            } catch (error) {
                if (error instanceof ProviderResponseError || hasNoRetry(error)) {
                    // Preserve partial output preceding a failure in the same read.
                    if (received) await emit(controller);
                    throw error;
                }
            }
            received = true;
        }
        if (
            (!emitted && (received || final)) ||
            callsChanged ||
            previousText !== currentText() ||
            previousReasoning !== currentReasoning()
        ) {
            await emit(controller);
        }
    };

    return new TransformStream<Uint8Array, StreamResponseChunk>({
        async transform(chunk, controller) {
            buffer += decoder.decode(chunk, { stream: true });
            await processBufferedEvents(controller);
        },
        async flush(controller) {
            buffer += decoder.decode();
            await processBufferedEvents(controller, true);
        },
    });
}

export const __testResponsesAPI = {
    buildResponsesBody,
    extractResponsesText,
    getResponsesTranStream,
    toExternalResponsesBody,
};

function wrapResponsesToolStream(
    stream: ReadableStream<StreamResponseChunk>,
    body: any,
    headers: Record<string, string>,
    requestURL: string,
    arg: RequestDataArgumentExtended,
    networkOptions: LocalNetworkRequestOptions,
    state: ResponsesStreamState,
): ReadableStream<StreamResponseChunk> {
    return new ReadableStream<StreamResponseChunk>({
        async start(controller) {
            const db = arg.ctx.db;
            let reader = stream.getReader();
            let prefix = "";
            let lastValue: StreamResponseChunk = { "0": "" };

            while (true) {
                const { done, value } = await reader.read();
                if (!done) {
                    lastValue = value;
                    controller.enqueue({ "0": (prefix ? prefix + "\n\n" : "") + (value?.["0"] ?? "") });
                    continue;
                }

                const calls = Object.values(
                    JSON.parse(lastValue?.["__tool_calls"] || "{}") || {},
                ) as ResponseFunctionCallItem[];
                if (calls.length === 0) {
                    controller.close();
                    return;
                }

                const outputItems = state.output.filter(Boolean);
                for (const call of calls) {
                    if (!outputItems.some((item) => item.type === "function_call" && item.call_id === call.call_id)) {
                        outputItems.push(call);
                    }
                }
                const callPrefix = await appendResponsesToolOutputs(
                    body,
                    calls,
                    arg,
                    lastValue?.["0"] ?? "",
                    outputItems,
                );
                prefix += (prefix && callPrefix ? "\n\n" : "") + callPrefix;
                if (prefix) {
                    controller.enqueue({ "0": prefix });
                }

                let resRec: Response | undefined;
                let attempt = 0;
                do {
                    attempt++;
                    if (attempt > 1) arg.ctx.reportRetry?.();
                    const handshake = await requestProviderStream(arg.ctx.transport, requestURL, {
                        body: JSON.stringify(toExternalResponsesBody(body)),
                        method: "POST",
                        headers: headers,
                        signal: arg.abortSignal,
                        chatId: arg.chatId,
                        interceptor: "openai_response_api_tool",
                        requestTimeoutMs: networkOptions.requestTimeoutMs,
                    });
                    if (handshake.ok) {
                        resRec = handshake.response;
                        break;
                    }
                    const mustFail = handshake.status === undefined || !keepsToolRounds(arg);
                    if (handshake.error.noRetry || (mustFail && attempt > db.requestRetrys)) {
                        throw handshake.error;
                    }
                    if (attempt <= db.requestRetrys) {
                        await sleep(toolRetryDelay(attempt), arg.abortSignal);
                        if (arg.abortSignal?.aborted) {
                            break;
                        }
                    }
                } while (attempt <= db.requestRetrys);

                if (!resRec) {
                    arg.ctx.alertError(`Failed to fetch model response after tool execution`);
                    controller.close();
                    return;
                }

                // `fetchStream` logged and records this call itself.
                state = { output: [] };
                const transtream = getResponsesTranStream(arg, state);
                // An aborted or failed body errors the transform\'s readable side, which the reader sees;
                // unhandled, the rejected pipe would end the server process.
                resRec.body!.pipeTo(transtream.writable).catch(() => {});
                reader = transtream.readable.getReader();
                lastValue = { "0": "" };
            }
        },
    });
}

export async function requestOpenAIResponseAPI(
    arg: RequestDataArgumentExtended,
    sourcePrompt = arg.formated,
): Promise<requestDataResponse> {
    const failure = unsupportedMediaFailure(sourcePrompt, "responses");
    if (failure) return failure;
    const db = arg.ctx.db;
    const aiModel = arg.aiModel;
    const { requestURL, risuIdentify } = getResponsesRequestURL(arg);
    const openrouter = aiModel === "openrouter" || isOpenRouterURL(requestURL);
    let body = await buildResponsesBody(arg, openrouter);
    const headers = buildResponsesHeaders(arg, risuIdentify);

    body = applyAdditionalParameters(body, headers, getAdditionalParameters(arg.ctx.db, aiModel));
    if (isOutputTokenCap(arg.maxTokens)) {
        enforceOutputTokenCap(body, "max_output_tokens", arg.maxTokens);
    }
    if (aiModel !== "reverse_proxy" && !aiModel?.startsWith("xcustom:::")) {
        normalizeGPT5Sampling(body, arg.modelInfo.parameters, "responses");
    }
    if (
        body.store === false &&
        openAIWireParameters(body.model, arg.modelInfo.parameters).includes("reasoning_effort")
    ) {
        body.include = [
            ...new Set([...(Array.isArray(body.include) ? body.include : []), "reasoning.encrypted_content"]),
        ];
    }
    if (!arg.useStreaming) {
        body.stream = false;
    }

    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                url: requestURL,
                body: toExternalResponsesBody(body),
                headers: headers,
            }),
        };
    }

    if (arg.useStreaming) {
        const streamingLocalNetworkOptions = getLocalNetworkRequestOptions(requestURL, db);
        body.stream = true;
        const handshake = await requestProviderStream(arg.ctx.transport, requestURL, {
            body: JSON.stringify(toExternalResponsesBody(body)),
            method: "POST",
            headers: headers,
            signal: arg.abortSignal,
            chatId: arg.chatId,
            interceptor: "openai_response_api_streaming",
            requestTimeoutMs: streamingLocalNetworkOptions.requestTimeoutMs,
        });

        if (!handshake.ok) {
            return {
                type: "fail",
                result: handshake.error.message,
                ...(handshake.error.noRetry ? { noRetry: true } : {}),
            };
        }
        const response = handshake.response;

        // `fetchStream` logged and records this call itself.
        const state: ResponsesStreamState = { output: [] };
        const transtream = getResponsesTranStream(arg, state);
        // An aborted or failed body errors the transform\'s readable side, which the reader sees;
        // unhandled, the rejected pipe would end the server process.
        response.body!.pipeTo(transtream.writable).catch(() => {});
        return {
            type: "streaming",
            result: wrapResponsesToolStream(
                transtream.readable,
                body,
                headers,
                requestURL,
                arg,
                streamingLocalNetworkOptions,
                state,
            ),
        };
    }

    return requestHTTPResponsesAPI(requestURL, body, headers, arg);
}
