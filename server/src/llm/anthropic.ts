// Port of the former `src/ts/process/request/anthropic.ts` (the client's dependencies are `arg.ctx`'s).
import { randomUUID } from "node:crypto";
import { Sha256 } from "@aws-crypto/sha256-js";
import { HttpRequest } from "@smithy/protocol-http";
import { SignatureV4 } from "@smithy/signature-v4";
import { LLMFlags, LLMFormat } from "../../../shared/llm.ts";
import { parseAnthropicUsage } from "../../../shared/llm/usage.ts";
import { resolveClaudeThinkingType } from "../../../shared/llm/thinkingResolver.ts";
import { NANOGPT_MESSAGES_ENDPOINT } from "../../../shared/llm/providers/nanogpt.ts";
import { defaultCredentialKey } from "./credentials.ts";
import { getClaudeCacheControls, limitCacheControls, yieldingCacheControl } from "./claudeObserver.ts";
import type { RPCToolCallContent } from "../../../shared/llm/request.ts";
import { toolInputObject } from "./toolHistory.ts";
import type { MultiModal } from "../../../shared/openai.ts";
import { deferFirstByte, textifyReadableStream, type BufferedFetchResult } from "./transport.ts";
import { replaceAsync, simplifySchema, sleep, toolRetryDelay } from "./util.ts";
import { extractJSON } from "./jsonSchema.ts";
import { forEachSsePayload, SseEvents } from "./sseLines.ts";
import type { RequestDataArgumentExtended, requestDataResponse, StreamResponseChunk } from "./request.ts";
import {
    answerEnd,
    applyAdditionalParameters,
    applyParameters,
    getAdditionalParameters,
    hasNoRetry,
    keepsToolRounds,
    providerFailureOptions,
    snapshotEnd,
} from "./shared.ts";

/**
 * Builds Anthropic Messages bodies with user/assistant content blocks, a separate leading system prompt, image and
 * cache blocks, thinking settings, and tool schemas. NanoGPT fixes its Messages endpoint; Ollama Cloud uses bearer
 * auth; Bedrock signs a nonstreaming invoke body with SigV4. Messages batching submits once and polls for results.
 *
 * The HTTP stream emits cumulative text at key `"0"`, wrapping thinking in `<Thoughts>`; malformed SSE lines are
 * skipped individually. EOF flushes the final line, closes any open thinking block, and ends the stream; message-stop
 * events alone do not close it. Batching emits a single full answer on success and closes without text on cancellation.
 * Tool execution and remembered output are handled by buffered Messages follow-ups, not the SSE parser.
 * A request offering tools is therefore always buffered and never batched: the SSE parser and the batch result
 * parser read text and thinking only, so its tool calls would be dropped.
 *
 * Unlike the shared HTTP prefix in `server/src/llm/messages.ts`, HTTP failures here carry provider text/JSON directly.
 * HTTP 529 and failures containing "overload" set `failByServerError`, and permanent failures set `noRetry`, on every
 * route (buffered, streaming handshake, batch submission, Bedrock); once tools execute in a buffered run,
 * follow-up fetches retry transient failures inside the adapter with `toolRetryDelay` backoff. When the retries run
 * out, a reply ends with the text and tool markers collected so far and an alert. A permanent error, an abort, or
 * exhaustion with nothing collected fails. All of these return `noRetry: true` so outer retry loops do not re-run
 * executed tools. SSE error events append a redacted `Error:` message to the answer. Batch errored/expired results
 * error their stream, while polling exceptions are logged and polling continues until its timeout. Body read failures
 * propagate through the HTTP stream.
 */

interface Claude3TextBlock {
    type: "text";
    text: string;
    cache_control?: {
        type: "ephemeral";
        ttl?: "5m" | "1h";
    };
}

interface Claude3ImageBlock {
    type: "image";
    source: {
        type: "base64";
        media_type: string;
        data: string;
    };
    cache_control?: {
        type: "ephemeral";
        ttl?: "5m" | "1h";
    };
}

interface Claude3ToolUseBlock {
    type: "tool_use";
    id: string;
    name: string;
    input: any;
    cache_control?: {
        type: "ephemeral";
        ttl?: "5m" | "1h";
    };
}

interface Claude3ToolResponseBlock {
    type: "tool_result";
    tool_use_id: string;
    is_error?: true;
    content: Claude3ContentBlock[];
    cache_control?: {
        type: "ephemeral";
        ttl?: "5m" | "1h";
    };
}

type Claude3ContentBlock = Claude3TextBlock | Claude3ImageBlock | Claude3ToolUseBlock | Claude3ToolResponseBlock;

interface Claude3Chat {
    role: "user" | "assistant";
    content: Claude3ContentBlock[];
}

interface Claude3ExtendedChat {
    role: "user" | "assistant";
    content: Claude3ContentBlock[] | string;
}

function toolResultBlock(block: RPCToolCallContent): Claude3ContentBlock {
    if (block.type === "text") return { type: "text", text: block.text };
    if (block.type === "image") {
        return {
            type: "image",
            source: { type: "base64", media_type: block.mimeType, data: block.data },
        };
    }
    return { type: "text", text: "Unsupported tool response type: " + block.type };
}

async function answerTool(
    arg: RequestDataArgumentExtended,
    call: Claude3ToolUseBlock,
): Promise<Claude3ToolResponseBlock> {
    arg.ctx.tools.attempt?.();
    let used: RPCToolCallContent[];
    try {
        used = await arg.ctx.tools.call(call.name, call.input);
    } catch (error) {
        // A tool's own error is an answer. A cancelled request or a failed callback protocol must stop the loop.
        if (
            arg.ctx.signal.aborted ||
            arg.abortSignal?.aborted ||
            hasNoRetry(error) ||
            (error as { name?: string })?.name === "AbortError"
        ) {
            throw error;
        }
        const message = arg.ctx.redactText(error instanceof Error ? error.message : String(error));
        return {
            type: "tool_result",
            tool_use_id: call.id,
            is_error: true,
            content: [{ type: "text", text: "Tool call failed: " + message }],
        };
    }

    if (arg.rememberToolUsage) {
        arg.additionalOutput ??= "";
        arg.additionalOutput += await arg.ctx.tools.encode({
            call: { id: call.id, name: call.name, arg: call.input },
            response: used,
        });
    }
    return { type: "tool_result", tool_use_id: call.id, content: used.map(toolResultBlock) };
}

function normalizeThinkingSampling(body: any) {
    if (body.thinking?.type === "enabled" || body.thinking?.type === "adaptive") {
        delete body.temperature;
        delete body.top_p;
        delete body.top_k;
    }
}

/**
 * Keeps one of `temperature` and `top_p` for a model that refuses the pair. A value typed in Additional Parameters
 * beats a slider. Of two sliders the one left at 1, its neutral value, goes; if neither or both are at 1, Top P goes.
 */
function keepOneSamplingValue(body: any, flags: readonly LLMFlags[], additionalParams: [string, string][]) {
    if (!flags.includes(LLMFlags.claudeTemperatureOrTopP) || body.temperature == null || body.top_p == null) return;
    const typed = applyAdditionalParameters(
        {} as { temperature?: unknown; top_p?: unknown },
        {},
        additionalParams.filter(([key]) => key === "temperature" || key === "top_p"),
    );
    const typedTemperature = typed.temperature !== undefined;
    const typedTopP = typed.top_p !== undefined;
    if (typedTemperature && typedTopP) return;
    if (typedTopP || (!typedTemperature && body.top_p !== 1 && body.temperature === 1)) delete body.temperature;
    else delete body.top_p;
}

/**
 * Builds, previews, or sends a Claude Messages/Bedrock request, optionally returning a live HTTP or batch stream
 * (never for a request offering tools, which is sent buffered, as are its tool follow-ups).
 * Empty input returns `No input`; system-only input becomes a user turn containing the trimmed system text. A
 * signed Bedrock request without all three `accessKeyId:secretAccessKey:region` key parts throws before preview/send.
 * Reverse proxies receive the same structured content blocks, including image-only turns and cache boundaries.
 */
export async function requestClaude(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const formated = arg.formated;
    const db = arg.ctx.db;
    const aiModel = arg.aiModel;
    // Decided once: a request offering tools is buffered, and every `requestClaudeHTTP` call gets `httpArg`.
    const hasTools = arg.tools !== undefined && arg.tools.length > 0;
    const httpArg: RequestDataArgumentExtended = hasTools ? { ...arg, useStreaming: false } : arg;
    const useStreaming = httpArg.useStreaming;
    const nanogpt = aiModel === "nanogpt";
    const ollamaCloudAnthropic = aiModel === "ollama-cloud";
    // NanoGPT does not expose a subscription Messages endpoint.
    let replacerURL = nanogpt ? NANOGPT_MESSAGES_ENDPOINT : (arg.customURL ?? "https://api.anthropic.com/v1/messages");
    let apiKey = arg.key ?? defaultCredentialKey(aiModel, nanogpt ? db.nanogptKey : db.claudeAPIKey);
    const maxTokens = arg.maxTokens;
    if (aiModel === "reverse_proxy" && db.autofillRequestUrl) {
        if (replacerURL.endsWith("v1")) {
            replacerURL += "/messages";
        } else if (replacerURL.endsWith("v1/")) {
            replacerURL += "messages";
        } else if (!(replacerURL.endsWith("messages") || replacerURL.endsWith("messages/"))) {
            if (replacerURL.endsWith("/")) {
                replacerURL += "v1/messages";
            } else {
                replacerURL += "/v1/messages";
            }
        }
    }

    // Resolve tool overrides before replay. Native Bedrock has no generated tools, but an explicit override can supply them.
    const bedrock = arg.modelInfo.format === LLMFormat.AWSBedrockClaude && aiModel !== "reverse_proxy";
    const toolFields: { tools?: unknown } = {};
    if (!bedrock && arg.tools?.length) {
        toolFields.tools = arg.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: simplifySchema(tool.inputSchema),
        }));
    }
    const additionalParams: [string, string][] = [];
    const toolOverrides: [string, string][] = [];
    for (const pair of getAdditionalParameters(db, aiModel)) {
        if (pair[0] === "tools" || pair[0].startsWith("tools.")) toolOverrides.push(pair);
        else additionalParams.push(pair);
    }
    applyAdditionalParameters(toolFields, {}, toolOverrides);
    const canReplay = Array.isArray(toolFields.tools) && toolFields.tools.length > 0;

    const claudeChat: Claude3Chat[] = [];
    let systemPrompt: Claude3TextBlock[] = [];
    const cacheControl: NonNullable<Claude3TextBlock["cache_control"]> = db.claude1HourCaching
        ? { type: "ephemeral", ttl: "1h" }
        : { type: "ephemeral" };
    /** The marker of an entry with `cachePoint`: a new object, named as one that gives way first where the entry says so. */
    const markerOf = (chat: { cachePoint?: boolean; cacheYield?: boolean }) =>
        !chat.cachePoint
            ? undefined
            : chat.cacheYield
              ? yieldingCacheControl({ ...cacheControl })
              : { ...cacheControl };

    const appendBlocks = (target: Claude3ContentBlock[], blocks: Claude3ContentBlock[]) => {
        // Keep entry boundaries stable when rolling cache markers move between requests.
        for (const block of blocks) {
            const previous = target.at(-1);
            if (previous && block.type === "text" && !block.text.trim()) {
                // Blank suffixes cannot stand alone on the wire; retain their cache boundary when possible.
                if (block.cache_control && ["text", "image", "tool_use", "tool_result"].includes(previous.type)) {
                    previous.cache_control = block.cache_control;
                }
                continue;
            }
            target.push(block);
        }
    };
    const appendChat = (chat: Claude3Chat) => {
        const previous = claudeChat.at(-1);
        if (previous?.role === chat.role) {
            appendBlocks(previous.content, chat.content);
        } else {
            claudeChat.push(chat);
        }
    };
    const addClaudeChat = async (
        chat: { role: "user" | "assistant"; content: string; cache: Claude3TextBlock["cache_control"] },
        multimodals?: MultiModal[],
    ) => {
        const content: Claude3ContentBlock[] = [];
        for (const modal of multimodals ?? []) {
            if (modal.type === "image") {
                content.push({
                    type: "image",
                    source: {
                        type: "base64",
                        media_type: modal.base64.split(";")[0].split(":")[1],
                        data: modal.base64.split(",")[1],
                    },
                });
            }
        }

        // Replay remembered tool exchanges before the remaining prose, then mark the completed turn's last block.
        const turns: Claude3Chat[] = [];
        const text = await replaceAsync(chat.content, /<tool_call>(.*?)<\/tool_call>/g, async (match, encoded) => {
            if (chat.role !== "assistant") return match;
            if (!canReplay) return "";
            try {
                const parsed = await arg.ctx.tools.decode(encoded);
                const input = toolInputObject(parsed?.call?.arg);
                if (parsed?.call && parsed?.response && input) {
                    turns.push(
                        {
                            role: "assistant",
                            content: [
                                {
                                    type: "tool_use",
                                    id: parsed.call.id,
                                    name: parsed.call.name,
                                    input,
                                },
                            ],
                        },
                        {
                            role: "user",
                            content: [
                                {
                                    type: "tool_result",
                                    tool_use_id: parsed.call.id,
                                    content: parsed.response.map(toolResultBlock),
                                },
                            ],
                        },
                    );
                }
            } catch {}
            return "";
        });
        // Stored markers include trailing line breaks. Do not turn them into blank assistant text.
        const markerOnly = text !== chat.content && !text.trim();
        if (!markerOnly && (text !== "" || (content.length === 0 && turns.length === 0))) {
            appendBlocks(content, [{ type: "text", text }]);
        }
        if (content.length > 0) turns.push({ role: chat.role, content });
        const lastBlock = turns.at(-1)?.content.at(-1);
        if (chat.cache && lastBlock) lastBlock.cache_control = chat.cache;
        for (const turn of turns) appendChat(turn);
    };

    for (const chat of formated) {
        switch (chat.role) {
            case "user":
            case "assistant":
                await addClaudeChat(
                    { role: chat.role, content: chat.content, cache: markerOf(chat) },
                    chat.multimodals,
                );
                break;
            case "system": {
                if (claudeChat.length === 0) {
                    const text = chat.content.trim();
                    const marker = markerOf(chat);
                    if (text) {
                        appendBlocks(systemPrompt, [
                            { type: "text", text, ...(marker ? { cache_control: marker } : {}) },
                        ]);
                    } else if (marker && systemPrompt.length > 0) {
                        systemPrompt[systemPrompt.length - 1].cache_control = marker;
                    }
                } else {
                    await addClaudeChat({ role: "user", content: "System: " + chat.content, cache: markerOf(chat) });
                }
                break;
            }
            case "function":
                break;
        }
    }
    if (claudeChat.length === 0) {
        for (const block of systemPrompt) {
            await addClaudeChat({ role: "user", content: block.text, cache: block.cache_control });
        }
        systemPrompt = [];
    }
    if (claudeChat.length === 0) {
        return { type: "fail", result: "No input" };
    }
    if (claudeChat[0].role !== "user") {
        claudeChat.unshift({ role: "user", content: [{ type: "text", text: "Start" }] });
    }

    let body = applyParameters(
        {
            model: nanogpt ? db.nanogptRequestModel || arg.modelInfo.internalID : arg.modelInfo.internalID,
            messages: claudeChat,
            ...toolFields,
            ...(systemPrompt.length > 0 ? { system: systemPrompt } : {}),
            max_tokens: maxTokens,
            stream: useStreaming ?? false,
        },
        arg.modelInfo.parameters,
        {
            thinking_tokens: "thinking.budget_tokens",
        },
        {
            modelId: arg.modelInfo.id,
        },
        arg.ctx.db,
    );

    // Handle thinking mode: off, adaptive, or budget
    const thinkingType = resolveClaudeThinkingType(arg.modelInfo.flags, db.thinkingType);
    if (thinkingType === "off") {
        if (arg.modelInfo.flags.includes(LLMFlags.claudeThinkingOnByDefault)) {
            body.thinking = { type: "disabled" };
        } else {
            delete body.thinking;
        }
    } else if (thinkingType === "adaptive" && arg.modelInfo.flags.includes(LLMFlags.claudeAdaptiveThinking)) {
        // Adaptive thinking mode
        delete body.thinking;
        body.thinking = { type: "adaptive", display: "summarized" };
        let effort = db.adaptiveThinkingEffort ?? "high";
        if (effort === "xhigh" && !arg.modelInfo.flags.includes(LLMFlags.claudeXHighEffort)) {
            effort = "high";
        }
        body.output_config = { effort };
    } else if (body?.thinking?.budget_tokens === 0) {
        delete body.thinking;
    } else if (body?.thinking?.budget_tokens && body?.thinking?.budget_tokens > 0) {
        body.thinking.type = "enabled";
        body.thinking.display = "summarized";
    } else if (body?.thinking?.budget_tokens === null) {
        delete body.thinking;
    }

    normalizeThinkingSampling(body);

    const hasCustomAnthropicBeta = additionalParams.some(([key]) => {
        return key.startsWith("header::") && key.slice("header::".length).toLocaleLowerCase() === "anthropic-beta";
    });

    if (bedrock) {
        function getCredentialParts(key: string) {
            const [accessKeyId, secretAccessKey, region] = key.split(":");

            if (!accessKeyId || !secretAccessKey || !region) {
                throw new Error("The key assigned to this request is invalid.");
            }

            return { accessKeyId, secretAccessKey, region };
        }
        const { accessKeyId, secretAccessKey, region } = getCredentialParts(apiKey);

        const AMZ_HOST = "bedrock-runtime.%REGION%.amazonaws.com";
        const host = AMZ_HOST.replace("%REGION%", region);
        const stream = false; // todo?

        // https://docs.claude.com/en/api/claude-on-amazon-bedrock#global-vs-regional-endpoints
        let useGlobal = false;

        const datePart = Number(arg.modelInfo.internalID!.match(/(\d{8})/)?.[0]);
        const versionMatch = arg.modelInfo.internalID!.match(/claude-(?:opus-|sonnet-|haiku-)?(\d+)-(\d+)/);

        if (datePart && !isNaN(datePart)) {
            useGlobal = datePart >= 20250929;
        } else if (versionMatch) {
            const majorVersion = Number(versionMatch[1]);
            const minorVersion = Number(versionMatch[2]);
            useGlobal = majorVersion > 4 || (majorVersion === 4 && minorVersion >= 5);
        }

        const awsModel = useGlobal ? "global." + arg.modelInfo.internalID : "us." + arg.modelInfo.internalID;

        const url = `https://${host}/model/${awsModel}/invoke${stream ? "-with-response-stream" : ""}`;

        let params = { ...body };
        params.anthropic_version = "bedrock-2023-05-31";
        delete params.model;
        delete params.stream;

        let bedrockHeaders: Record<string, string> = {
            ["Host"]: host,
            ["Content-Type"]: "application/json",
            ["accept"]: "application/json",
        };

        if (additionalParams.length > 0) {
            params = applyAdditionalParameters(params, bedrockHeaders, additionalParams);
        }
        normalizeThinkingSampling(params);
        keepOneSamplingValue(params, arg.modelInfo.flags, additionalParams);
        limitCacheControls(params);

        // Intercept once, before the signature binds the exact JSON sent by the transport.
        const payload = arg.previewBody ? params : (await arg.ctx.intercept(params, "anthropic_bedrock")) || params;
        const rq = new HttpRequest({
            method: "POST",
            protocol: "https:",
            hostname: host,
            path: `/model/${awsModel}/invoke${stream ? "-with-response-stream" : ""}`,
            headers: bedrockHeaders,
            body: JSON.stringify(payload),
        });

        const signer = new SignatureV4({
            sha256: Sha256,
            credentials: { accessKeyId, secretAccessKey },
            region,
            service: "bedrock",
        });

        const signed = await signer.sign(rq);

        if (arg.previewBody) {
            return {
                type: "success",
                result: JSON.stringify({
                    url: url,
                    body: params,
                    headers: signed.headers,
                }),
            };
        }

        const res = await arg.ctx.transport.fetchBuffered(url, {
            method: "POST",
            body: payload,
            headers: signed.headers,
            chatId: arg.chatId,
        });

        const fail = claudeBufferedFailure(res);
        if (fail) {
            return fail;
        }
        const contents = res.data.content;
        let resText = "";
        let thinking = false;
        for (const content of contents) {
            if (content.type === "text") {
                if (thinking) {
                    resText += "</Thoughts>\n\n";
                    thinking = false;
                }
                resText += content.text;
            }
            if (content.type === "thinking") {
                if (!thinking) {
                    resText += "<Thoughts>\n";
                    thinking = true;
                }
                resText += content.thinking ?? "";
            }
            if (content.type === "redacted_thinking") {
                if (!thinking) {
                    resText += "<Thoughts>\n";
                    thinking = true;
                }
                resText += "\n{{redacted_thinking}}\n";
            }
        }

        if (thinking) {
            resText += "</Thoughts>\n\n";
        }

        const end = answerEnd(res.data.stop_reason);
        if (arg.extractJson && db.jsonSchemaEnabled) {
            return {
                type: "success",
                result: await extractJSON(resText, arg.extractJson, arg.ctx),
                ...end,
            };
        }
        return {
            type: "success",
            result: resText,
            ...end,
        };
    }

    let headers: {
        [key: string]: string;
    } = {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        accept: "application/json",
    };

    if (ollamaCloudAnthropic) {
        headers["Authorization"] = "Bearer " + apiKey;
        delete headers["x-api-key"];
    }

    if (nanogpt && db.nanogptProvider) {
        headers["X-Provider"] = db.nanogptProvider;
    }

    if (db.usePlainFetch) {
        headers["anthropic-dangerous-direct-browser-access"] = "true";
    }

    if (additionalParams.length > 0) {
        body = applyAdditionalParameters(body, headers, additionalParams);
    }
    limitCacheControls(body);
    // Custom proxies can explicitly override generated defaults; direct providers require compatible sampling.
    if (aiModel !== "reverse_proxy" && !aiModel.startsWith("xcustom:::")) {
        normalizeThinkingSampling(body);
        keepOneSamplingValue(body, arg.modelInfo.flags, additionalParams);
    }

    let betas: string[] = [];

    if (body.max_tokens > 8192) {
        betas.push("output-128k-2025-02-19");
    }

    if (db.claude1HourCaching) {
        betas.push("extended-cache-ttl-2025-04-11");
    }

    if (betas.length > 0 && !hasCustomAnthropicBeta) {
        headers["anthropic-beta"] = betas.join(",");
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

    // A batch returns a stream even though the submitted Messages request has no stream field.
    if (db.claudeBatching && arg.acceptsStream && !ollamaCloudAnthropic && !nanogpt && !hasTools) {
        if (body.stream !== undefined) {
            delete body.stream;
        }
        const id = randomUUID();
        const batchRequestUrl = replacerURL + "/batches";
        const batchRequestBody = {
            requests: [
                {
                    custom_id: id,
                    params: body,
                },
            ],
        };

        const resp = await arg.ctx.transport.fetchStream(batchRequestUrl, {
            body: JSON.stringify(batchRequestBody),
            method: "POST",
            signal: arg.abortSignal,
            headers: headers,
            interceptor: "anthropic_batching",
            logFetch: false,
            // The acknowledgement is not the answer: the request's first byte is the results'.
            firstByte: false,
        });
        // ...unless the submit ends the request: then its first byte is the answer's.
        const submitted = deferFirstByte(resp, arg.ctx.firstByte);

        if (resp.status !== 200) {
            let responseText: string;
            try {
                responseText = await textifyReadableStream(submitted.response.body!);
            } catch (error) {
                arg.ctx.transport.addLog({
                    body: batchRequestBody,
                    headers: headers,
                    response: `The refused batch's answer could not be read: ${error instanceof Error ? error.message : String(error)}`,
                    success: false,
                    url: batchRequestUrl,
                    chatId: arg.chatId,
                    status: resp.status,
                });
                throw error;
            } finally {
                submitted.answered();
            }
            arg.ctx.transport.addLog({
                body: batchRequestBody,
                headers: headers,
                response: responseText,
                success: false,
                url: batchRequestUrl,
                chatId: arg.chatId,
                status: resp.status,
            });
            return claudeFailure(responseText, responseText, resp.status);
        }

        let r: any;
        try {
            r = await submitted.response.json();
        } catch (error) {
            submitted.answered();
            arg.ctx.transport.addLog({
                body: batchRequestBody,
                headers: headers,
                response: `The batch acknowledgement could not be read: ${error instanceof Error ? error.message : String(error)}`,
                success: false,
                url: batchRequestUrl,
                chatId: arg.chatId,
                status: resp.status,
            });
            throw error;
        }

        // The poll URLs are built from it: an acknowledgement without one ends the request here.
        if (typeof r?.id !== "string" || r.id === "") {
            submitted.answered();
            arg.ctx.transport.addLog({
                body: batchRequestBody,
                headers: headers,
                response: r,
                success: false,
                url: batchRequestUrl,
                chatId: arg.chatId,
                status: resp.status,
            });
            return {
                type: "fail",
                result: "No results URL returned from Claude batch request",
            };
        }

        arg.ctx.transport.addLog({
            body: batchRequestBody,
            headers: headers,
            response: r,
            success: true,
            url: batchRequestUrl,
            chatId: arg.chatId,
            status: resp.status,
        });

        const statusUrl = replacerURL + `/batches/${r.id}`;
        const resultsUrl = replacerURL + `/batches/${r.id}/results`;
        const cancelUrl = replacerURL + `/batches/${r.id}/cancel`;
        const abortSignal = arg.abortSignal;

        let cancelPolling = () => {};
        const stream = new ReadableStream<StreamResponseChunk>({
            async start(controller) {
                const batchStartTime = Date.now();
                const BATCH_TIMEOUT = 24 * 60 * 60 * 1000 + 600 * 1000; // 24 hours + 10 minutes
                let stopped = false;
                let finished = false;
                const stop = (close: boolean) => {
                    if (stopped || finished) return;
                    stopped = true;
                    abortSignal?.removeEventListener("abort", onAbort);
                    if (close) controller.close();
                    // Cleanup has its own deadline and signal, so Stop cannot abort the cancellation POST.
                    void arg.ctx.transport
                        .fetchStream(cancelUrl, {
                            body: "{}",
                            method: "POST",
                            headers,
                            cleanup: true,
                        })
                        .then((response) => response.body?.cancel())
                        .catch(() => {});
                };
                const onAbort = () => stop(true);
                cancelPolling = () => stop(false);
                abortSignal?.addEventListener("abort", onAbort, { once: true });
                if (abortSignal?.aborted) onAbort();

                try {
                    while (!stopped) {
                        try {
                            await sleep(3000, abortSignal);
                            if (stopped) return;
                            if (Date.now() - batchStartTime > BATCH_TIMEOUT) {
                                controller.error(new Error("Claude batch request timed out after 24 hours"));
                                return;
                            }

                            const statusRes = await arg.ctx.transport.fetchStream(statusUrl, {
                                method: "GET",
                                headers: headers,
                                signal: abortSignal,
                                interceptor: "anthropic_batching_status",
                                logFetch: false,
                                firstByte: false,
                            });

                            if (stopped) {
                                await statusRes.body?.cancel().catch(() => {});
                                return;
                            }
                            if (statusRes.status !== 200) {
                                // A refused poll ends the request: its first byte is the answer's.
                                const refused = deferFirstByte(statusRes, arg.ctx.firstByte);
                                const statusResponseText = await textifyReadableStream(refused.response.body!);
                                if (stopped) return;
                                refused.answered();
                                arg.ctx.transport.addLog({
                                    body: "",
                                    headers: headers,
                                    response: statusResponseText,
                                    success: false,
                                    url: statusUrl,
                                    chatId: arg.chatId,
                                    status: statusRes.status,
                                });
                                controller.error(new Error(statusResponseText));
                                return;
                            }

                            const statusData: any = await statusRes.json();
                            if (stopped) return;

                            if (statusData.processing_status !== "ended") {
                                continue;
                            }
                            // Only the poll that saw the end is logged (a batch can poll for a day).
                            arg.ctx.transport.addLog({
                                body: "",
                                headers: headers,
                                response: statusData,
                                success: true,
                                url: statusUrl,
                                chatId: arg.chatId,
                                status: statusRes.status,
                            });

                            const batchRes = await arg.ctx.transport.fetchStream(resultsUrl, {
                                method: "GET",
                                headers: headers,
                                signal: abortSignal,
                                interceptor: "anthropic_batching_results",
                                logFetch: false,
                            });

                            if (stopped) {
                                await batchRes.body?.cancel().catch(() => {});
                                return;
                            }
                            if (batchRes.status !== 200) {
                                const resultResponseText = await textifyReadableStream(batchRes.body!);
                                if (stopped) return;
                                arg.ctx.transport.addLog({
                                    body: "",
                                    headers: headers,
                                    response: resultResponseText,
                                    success: false,
                                    url: resultsUrl,
                                    chatId: arg.chatId,
                                    status: batchRes.status,
                                });
                                controller.error(new Error(resultResponseText));
                                return;
                            }

                            //since jsonl
                            const batchResultRawText = await batchRes.text();
                            if (stopped) return;
                            const batchTextData = batchResultRawText
                                .split("\n")
                                .filter((v) => v.trim() !== "")
                                .map((v) => {
                                    try {
                                        return JSON.parse(v);
                                    } catch (error) {
                                        return null;
                                    }
                                })
                                .filter((v) => v !== null);

                            for (const batchData of batchTextData) {
                                const type = batchData?.result?.type;
                                if (batchData?.result?.type === "succeeded") {
                                    const contents = batchData.result.message.content ?? [];
                                    let resText = "";
                                    let thinking = false;
                                    for (const content of contents) {
                                        if (content.type === "text") {
                                            if (thinking) {
                                                resText += "</Thoughts>\n\n";
                                                thinking = false;
                                            }
                                            resText += content.text;
                                        }
                                        if (content.type === "thinking") {
                                            if (!thinking) {
                                                resText += "<Thoughts>\n";
                                                thinking = true;
                                            }
                                            resText += content.thinking ?? "";
                                        }
                                        if (content.type === "redacted_thinking") {
                                            if (!thinking) {
                                                resText += "<Thoughts>\n";
                                                thinking = true;
                                            }
                                            resText += "\n{{redacted_thinking}}\n";
                                        }
                                    }

                                    if (thinking) {
                                        resText += "</Thoughts>\n\n";
                                        thinking = false;
                                    }

                                    if (arg.extractJson && db.jsonSchemaEnabled) {
                                        resText = await extractJSON(resText, arg.extractJson, arg.ctx);
                                        if (stopped) return;
                                    }
                                    controller.enqueue({
                                        "0": resText,
                                        ...snapshotEnd(batchData.result.message.stop_reason),
                                    });
                                    arg.ctx.transport.addLog({
                                        body: "",
                                        headers: headers,
                                        response: batchData,
                                        success: true,
                                        url: resultsUrl,
                                        chatId: arg.chatId,
                                        status: batchRes.status,
                                    });
                                    controller.close();
                                    return;
                                }
                                if (batchData?.result?.type === "errored") {
                                    const batchError = batchData.result.error;

                                    const message = arg.ctx.redactText(
                                        batchError?.error?.message
                                            ? `${batchError.error.type}: ${batchError.error.message}`
                                            : JSON.stringify(batchError),
                                    );

                                    arg.ctx.transport.addLog({
                                        body: "",
                                        headers: headers,
                                        response: batchData,
                                        success: false,
                                        url: resultsUrl,
                                        chatId: arg.chatId,
                                        status: batchRes.status,
                                    });
                                    controller.error(new Error(message));
                                    return;
                                }
                                if (batchData?.result?.type === "canceled") {
                                    arg.ctx.transport.addLog({
                                        body: "",
                                        headers: headers,
                                        response: batchData,
                                        success: false,
                                        url: resultsUrl,
                                        chatId: arg.chatId,
                                        status: batchRes.status,
                                    });
                                    controller.close();
                                    return;
                                }
                                if (batchData?.result?.type === "expired") {
                                    arg.ctx.transport.addLog({
                                        body: "",
                                        headers: headers,
                                        response: batchData,
                                        success: false,
                                        url: resultsUrl,
                                        chatId: arg.chatId,
                                        status: batchRes.status,
                                    });
                                    controller.error(new Error("Claude batch request expired"));
                                    return;
                                }
                            }
                        } catch (error) {
                            if (stopped) return;
                            console.error("[LLM] Claude batch results:", arg.ctx.redactText(String(error)));
                        }
                    }
                } finally {
                    finished = true;
                    abortSignal?.removeEventListener("abort", onAbort);
                }
            },
            cancel() {
                cancelPolling();
            },
        });

        return {
            type: "streaming",
            result: stream,
        };
    }

    return requestClaudeHTTP(replacerURL, headers, body, httpArg);
}

type ClaudeCacheContinuation = {
    control?: Claude3ToolResponseBlock["cache_control"];
    previous?: Claude3ToolResponseBlock;
};

type ClaudeFailResponse = {
    type: "fail";
    result: string;
    endReason?: "length";
    noRetry?: boolean;
    failByServerError?: boolean;
};

/** Build a failure with its provider permanence and overload flags. HTTP 529 is an overload whatever the body says. */
function claudeFailure(result: string, data: unknown, status: number): ClaudeFailResponse {
    return {
        type: "fail",
        result,
        failByServerError: status === 529 || result?.toLocaleLowerCase()?.includes("overload"),
        ...providerFailureOptions(data, status),
    };
}

/** Classify an Anthropic buffered response: an HTTP failure, an error body, or an answer without content. */
function claudeBufferedFailure(res: BufferedFetchResult): ClaudeFailResponse | null {
    if (!res.ok) {
        return claudeFailure(JSON.stringify(res.data), res.data, res.status);
    }
    if (res.data?.error) {
        return claudeFailure(JSON.stringify(res.data.error), res.data, res.status);
    }
    const contents = res?.data?.content;
    if (!Array.isArray(contents) || contents.length === 0) {
        return {
            type: "fail",
            result: JSON.stringify(res.data),
            ...answerEnd(res.data?.stop_reason),
        };
    }
    return null;
}

/** The text of an answer's blocks, with thinking in `<Thoughts>`. Other blocks are left out. */
function claudeBlockText(contents: any[]): string {
    let resText = "";
    let thinking = false;
    for (const content of contents) {
        if (content.type === "text") {
            if (thinking) {
                resText += "</Thoughts>\n\n";
                thinking = false;
            }
            resText += content.text;
        }
        if (content.type === "thinking") {
            if (!thinking) {
                resText += "<Thoughts>\n";
                thinking = true;
            }
            resText += content.thinking ?? "";
        }
        if (content.type === "redacted_thinking") {
            if (!thinking) {
                resText += "<Thoughts>\n";
                thinking = true;
            }
            resText += "\n{{redacted_thinking}}\n";
        }
    }
    return thinking ? resText + "</Thoughts>\n\n" : resText;
}

/** Reports what an answer names as its usage, also one that fails for want of content: it was paid for. */
function reportClaudeUsage(arg: RequestDataArgumentExtended, usage: unknown): void {
    const parsedUsage = parseAnthropicUsage(usage);
    if (parsedUsage) arg.ctx.reportUsage?.(parsedUsage);
}

async function requestClaudeHTTP(
    replacerURL: string,
    headers: { [key: string]: string },
    body: any,
    arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
    limitCacheControls(body);
    const registerCache = (usage: any) => {
        const cached = [usage?.cache_creation_input_tokens, usage?.cache_read_input_tokens].some(
            (tokens) => typeof tokens === "number" && tokens > 0,
        );
        if (
            arg.ctx.db.claudeRetrivalCaching &&
            !arg.abortSignal?.aborted &&
            body.thinking?.type !== "enabled" &&
            body.thinking?.type !== "adaptive" &&
            cached &&
            getClaudeCacheControls(body).length > 0
        ) {
            arg.ctx.registerClaudeObserver({ url: replacerURL, body, headers });
        }
    };
    if (arg.useStreaming) {
        const res = await arg.ctx.transport.fetchStream(replacerURL, {
            body: JSON.stringify(body),
            headers: headers,
            method: "POST",
            chatId: arg.chatId,
            signal: arg.abortSignal,
            interceptor: "anthropic_streaming",
        });

        if (res.status !== 200) {
            const responseText = await textifyReadableStream(res.body!);
            return claudeFailure(responseText, responseText, res.status);
        }
        /**
         * The Anthropic stream parser's event reader, one per response body. Each blank-line delimited SSE event's
         * `data:` lines are joined and applied once; if a multi-line group fails JSON parsing, each line is tried
         * individually so a malformed line without a blank separator cannot hide following events. At most one
         * cumulative snapshot (`StreamResponseChunk`, text at key `"0"`, thinking inside `<Thoughts>`) is emitted
         * per read that applied an event; the flush closes an open thinking block.
         */
        const events = new SseEvents();
        let text = "";
        let thinking = false;
        let model: unknown;
        let usage: Record<string, unknown> = {};
        let stopReason: unknown;
        let completed = false;
        let failed = false;

        const applyEvents = (completeEvents: string[][]) => {
            let applied = false;
            for (const dataLines of completeEvents) {
                const changed = forEachSsePayload(
                    dataLines,
                    (rawData) => {
                        const parsedData = rawData as any;
                        if (parsedData?.type === "message_start") {
                            model = parsedData.message?.model;
                            usage = { ...usage, ...parsedData.message?.usage };
                        }
                        if (parsedData?.type === "message_delta") {
                            usage = { ...usage, ...parsedData.usage };
                            stopReason = parsedData.delta?.stop_reason || stopReason;
                        }
                        if (parsedData?.type === "message_stop") completed = true;
                        if (parsedData?.type === "content_block_delta") {
                            if (parsedData.delta?.type === "text" || parsedData.delta?.type === "text_delta") {
                                if (thinking) {
                                    text += "</Thoughts>\n\n";
                                    thinking = false;
                                }
                                text += parsedData.delta?.text ?? "";
                            }
                            if (parsedData.delta?.type === "thinking" || parsedData.delta?.type === "thinking_delta") {
                                if (!thinking) {
                                    text += "<Thoughts>\n";
                                    thinking = true;
                                }
                                text += parsedData.delta?.thinking ?? "";
                            }
                            if (parsedData.delta?.type === "redacted_thinking") {
                                if (!thinking) {
                                    text += "<Thoughts>\n";
                                    thinking = true;
                                }
                                text += "\n{{redacted_thinking}}\n";
                            }
                        }
                        if (parsedData?.type === "error") {
                            failed = true;
                            // Provider errors, including overloads, are redacted answer text.
                            // Retry policy belongs to requestChatDataOuter.
                            text += "Error:" + arg.ctx.redactText(`${parsedData?.error?.message}`);
                        }
                        return true;
                    },
                    {
                        onMalformed: () => {
                            // A malformed data line must not hide the following events.
                            failed = true;
                        },
                    },
                );
                applied = changed || applied;
            }
            return applied;
        };

        const stream = new TransformStream<Uint8Array, StreamResponseChunk>({
            transform(chunk, controller) {
                if (applyEvents(events.push(chunk))) {
                    controller.enqueue({ "0": text, ...snapshotEnd(stopReason, { model, usage }, body.max_tokens) });
                }
            },
            flush(controller) {
                let changed = applyEvents(events.end());
                if (thinking) {
                    text += "</Thoughts>\n\n";
                    thinking = false;
                    changed = true;
                }
                if (changed) {
                    controller.enqueue({ "0": text, ...snapshotEnd(stopReason, { model, usage }, body.max_tokens) });
                }
                // Flush follows clean EOF, so registration happens before the consumer ends the request.
                if (completed && !failed) {
                    reportClaudeUsage(arg, usage);
                    registerCache(usage);
                }
            },
            // A Stop or a broken connection: what Claude had named by then was paid for.
            cancel() {
                reportClaudeUsage(arg, usage);
            },
        });
        // Body errors reach the readable side; cancellation reaches the upstream body.
        res.body!.pipeTo(stream.writable).catch(() => {});

        return {
            type: "streaming",
            result: stream.readable,
        };
    }

    const db = arg.ctx.db;
    const marker = getClaudeCacheControls(body).at(-1);
    const continuation: ClaudeCacheContinuation = {
        control: marker
            ? {
                  type: "ephemeral",
                  ...(marker.ttl === "1h" || marker.ttl === "5m" ? { ttl: marker.ttl } : {}),
              }
            : undefined,
    };
    let toolsExecuted = false;
    let wroteText = false;
    /** With simplified tool usage, the last text written before a call: the reply when Claude adds nothing to it. */
    let leftOut = "";
    const hasText = (contents: any[]) => contents.some((v) => v.type === "text" && v.text.trim());
    const render = async (contents: any[]) => {
        const text = claudeBlockText(contents);
        return arg.extractJson && db.jsonSchemaEnabled ? await extractJSON(text, arg.extractJson, arg.ctx) : text;
    };
    /** Adds a tool round's blocks to the reply. Called before each tool, so that they stand before its marker. */
    const keepRound = async (contents: any[]) => {
        if (!keepsToolRounds(arg)) return;
        // Thinking that Claude does not show is an empty block.
        const text = (await render(contents.filter((v) => v.type !== "thinking" || v.thinking))).trimEnd();
        if (!text) return;
        const wrote = hasText(contents);
        wroteText ||= wrote;
        if (db.simplifiedToolUse) {
            // Only the marker stays.
            if (wrote) leftOut = text;
            return;
        }
        arg.additionalOutput = `${arg.additionalOutput ?? ""}${text}\n\n`;
    };

    while (true) {
        let res: BufferedFetchResult;
        if (!toolsExecuted) {
            res = await arg.ctx.transport.fetchBuffered(replacerURL, {
                body: body,
                headers: headers,
                method: "POST",
                chatId: arg.chatId,
                abortSignal: arg.abortSignal,
                interceptor: "anthropic_http",
            });
            const fail = claudeBufferedFailure(res);
            if (fail) {
                reportClaudeUsage(arg, res.data?.usage);
                return fail;
            }
        } else {
            if (arg.abortSignal?.aborted) {
                return { type: "fail", result: "Aborted", noRetry: true };
            }
            let fail: ClaudeFailResponse | null = null;
            let attempt = 0;
            do {
                attempt++;
                if (attempt > 1) arg.ctx.reportRetry?.();
                limitCacheControls(body);
                res = await arg.ctx.transport.fetchBuffered(replacerURL, {
                    body: body,
                    headers: headers,
                    method: "POST",
                    chatId: arg.chatId,
                    abortSignal: arg.abortSignal,
                    interceptor: "anthropic_http",
                });
                fail = claudeBufferedFailure(res);
                // Claude may end its turn with an empty answer after a tool's result: its earlier text is the reply.
                if (wroteText && res.ok && Array.isArray(res.data?.content) && res.data.stop_reason === "end_turn") {
                    fail = null;
                }
                if (fail) reportClaudeUsage(arg, res.data?.usage);
                if (!fail || fail.noRetry || arg.abortSignal?.aborted) {
                    break;
                }
                if (attempt <= db.requestRetrys) {
                    await sleep(toolRetryDelay(attempt), arg.abortSignal);
                    if (arg.abortSignal?.aborted) {
                        break;
                    }
                }
            } while (attempt <= db.requestRetrys);

            if (fail) {
                const collected = (arg.additionalOutput ?? "") + leftOut;
                if (fail.noRetry || arg.abortSignal?.aborted || !collected) {
                    return { ...fail, noRetry: true };
                }
                arg.ctx.alertError(`Failed to fetch model response after tool execution: ${fail.result}`);
                // `noRetry`: a response check that refuses this answer must not run the tools again.
                return { type: "success", result: collected, noRetry: true, ...answerEnd(fail.endReason) };
            }
        }

        reportClaudeUsage(arg, res.data?.usage);
        const contents = res.data.content;

        const hasToolUse = (contents as any[]).some((v) => v.type === "tool_use");

        if (hasToolUse) {
            if (arg.abortSignal?.aborted) {
                return {
                    type: "fail",
                    result: "Aborted",
                    ...(toolsExecuted ? { noRetry: true } : {}),
                };
            }
            const messages: Claude3ExtendedChat[] = body.messages;
            const response: Claude3Chat = {
                role: "user",
                content: [],
            };
            let beforeCall: Claude3ContentBlock[] = [];

            for (const content of contents as Claude3ContentBlock[]) {
                if (messages[messages.length - 1].role !== "assistant") {
                    messages.push({
                        role: "assistant",
                        content: [],
                    });
                }
                if (typeof messages[messages.length - 1].content === "string") {
                    messages[messages.length - 1].content = [
                        {
                            type: "text",
                            text: messages[messages.length - 1].content as string,
                        },
                    ];
                }

                if (content.type === "tool_use") {
                    await keepRound(beforeCall);
                    beforeCall = [];
                    response.content.push(await answerTool(arg, content));
                } else {
                    beforeCall.push(content);
                }

                (messages[messages.length - 1] as Claude3Chat).content.push(content);
            }
            await keepRound(beforeCall);

            messages.push(response);

            if (continuation.control) {
                if (continuation.previous) delete continuation.previous.cache_control;
                const result = response.content.findLast((block) => block.type === "tool_result");
                if (result) {
                    result.cache_control = { ...continuation.control };
                    continuation.previous = result;
                }
            }

            body.messages = messages;
            body.stream = false;
            toolsExecuted = true;
            continue;
        }
        arg.additionalOutput ??= "";
        const result = await render(contents);
        registerCache(res.data.usage);
        return {
            type: "success",
            result: arg.additionalOutput + (hasText(contents) ? result : leftOut || result),
            ...answerEnd(res.data.stop_reason, res.data, body.max_tokens),
        };
    }
}
