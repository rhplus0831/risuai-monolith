// Port of the former `src/ts/process/request/google.ts` (the client's dependencies are `arg.ctx`'s). The
// Vertex access token comes from the server's cache (`ctx.vertexAccessToken`), and the inlays it
// writes are written in the client's tab (`ctx.inlays`).
import { randomUUID } from "node:crypto";
import { LLMFlags, LLMFormat, type LLMModel } from "../../../shared/llm.ts";
import { parseGeminiUsageMetadata } from "../../../shared/llm/usage.ts";
import type { InlaySignature, RPCToolCallContent, ToolCallRecord } from "../../../shared/llm/request.ts";
import { defaultCredentialKey } from "./credentials.ts";
import { toolInputObject } from "./toolHistory.ts";
import { textifyReadableStream } from "./transport.ts";
import { simplifySchema, sleep, toolRetryDelay } from "./util.ts";
import { forEachSsePayload, SseEvents } from "./sseLines.ts";
import { extractJSON, getGeneralJSONSchema } from "./jsonSchema.ts";
import { messages } from "./messages.ts";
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
    type LLMParameter,
} from "./shared.ts";

/**
 * Builds Gemini generateContent/streamGenerateContent requests for Google API-key or Vertex bearer authentication:
 * user/model `contents` with text, inline media, and function parts; separate `systemInstruction`, generation config,
 * safety settings, and tool declarations. Media output forces buffered generation. Selected global-only Vertex model
 * ids override the configured region; Vertex access tokens come from `server/src/llm/vertexToken.ts` via the context.
 *
 * Each response body gets a fresh SSE parser. It emits whole-text snapshots plus accumulated thought, signature, tool,
 * usage, and model-status metadata, skips malformed lines, and stops parsing at `[DONE]` (the stream closes at EOF).
 * The tool wrapper exposes cumulative text at key `"0"`, adds thought markup and prior tool turns, and continues with
 * fresh provider requests for function calls. Metadata is sent to the interceptor on the final tool-free completion.
 * EOF flushes an unterminated final line and emits an empty state if the parser never emitted a snapshot.
 *
 * `server/src/llm/messages.ts` supplies dispatch/credential refusals and the failure for a buffered success whose
 * body is empty or not JSON; this adapter's other failures use provider bodies/status or its own literals.
 * Missing Vertex auth both alerts and fails. `RESOURCE_EXHAUSTED` returns a server failure so the caller
 * owns the retry budget. Exhausted tool follow-ups alert and return the answer collected so far
 * (buffered success or stream close), while body read failures propagate to the reader.
 */

type GeminiFunctionCall = {
    id?: string;
    name: string;
    args: any;
};

type GeminiFunctionResponse = {
    id?: string;
    name: string;
    response: { data: unknown } | { error: string };
};

interface GeminiPart {
    text?: string;
    thought?: boolean;
    thoughtSignature?: string;
    inlineData?: {
        mimeType: string;
        data: string;
    };
    functionCall?: GeminiFunctionCall;
    functionResponse?: GeminiFunctionResponse;
}

interface GeminiChat {
    role: "user" | "model";
    parts: GeminiPart[];
}

function buildFunctionResponse(
    call: Pick<GeminiFunctionCall, "name" | "id">,
    result: RPCToolCallContent[] | null | undefined,
    error = "No response from tool.",
): GeminiPart {
    const values = (result ?? [])
        .filter((block) => block.type === "text")
        .map(({ text }): unknown => {
            try {
                return JSON.parse(text);
            } catch {
                return text;
            }
        });
    return {
        functionResponse: {
            ...(typeof call.id === "string" && call.id !== "" ? { id: call.id } : {}),
            name: call.name,
            response: values.length > 0 ? { data: values.length === 1 ? values[0] : values } : { error },
        },
    };
}

async function appendToolTurn(
    chat: GeminiChat[],
    modelParts: GeminiPart[],
    calls: GeminiFunctionCall[],
    arg: RequestDataArgumentExtended,
): Promise<string[]> {
    const { ctx } = arg;
    // Signatures are tied to their original parts, including parts that carry no display text.
    const parts = ctx.db.simplifiedToolUse
        ? modelParts.filter(
              (part) =>
                  part.text === undefined || part.thought || part.thoughtSignature !== undefined || part.functionCall,
          )
        : modelParts;
    const previous = chat.at(-1);
    if (previous?.role === "model") {
        previous.parts.push(...parts);
    } else {
        chat.push({ role: "model", parts });
    }

    const responses: GeminiPart[] = [];
    const callCodes: string[] = [];
    for (const call of calls) {
        ctx.signal.throwIfAborted();
        arg.abortSignal?.throwIfAborted();
        ctx.tools.attempt?.();
        if (!arg.tools?.some((tool) => tool.name === call.name)) {
            responses.push(buildFunctionResponse(call, undefined, `Tool ${call.name} not found.`));
            continue;
        }

        let result: RPCToolCallContent[];
        try {
            // Tool execution gets its own arguments so the upstream part stays intact.
            result =
                (await ctx.tools.call(call.name, structuredClone(call.args)))?.filter(
                    (block) => block.type === "text",
                ) ?? [];
        } catch (error) {
            if (
                ctx.signal.aborted ||
                arg.abortSignal?.aborted ||
                hasNoRetry(error) ||
                (error as { name?: string })?.name === "AbortError"
            ) {
                throw error;
            }
            const message = ctx.redactText(error instanceof Error ? error.message : String(error));
            responses.push(buildFunctionResponse(call, undefined, `Tool call failed: ${message}`));
            continue;
        }
        ctx.signal.throwIfAborted();
        arg.abortSignal?.throwIfAborted();
        responses.push(buildFunctionResponse(call, result));
        if (arg.rememberToolUsage) {
            callCodes.push(
                await ctx.tools.encode({
                    call: { id: call.id ?? "", name: call.name, arg: structuredClone(call.args) },
                    response: result,
                }),
            );
        }
    }
    chat.push({ role: "user", parts: responses });
    return callCodes;
}

/**
 * Builds, previews, or sends a Gemini request with media/tool follow-ups. Consumes a leading system entry from
 * `arg.formated` when present and omits a blank system instruction. Provider signature tokens are saved only when
 * `arg.saveSignatures` is set; buffered markers are appended after text processing and do not make an empty reply
 * succeed. Replay uses `db.saveSignatures` and reads raw JSON inlays for the matching model, skipping malformed
 * signatures. Signature-only parts are saved without changing another part's text.
 */
export async function requestGoogleCloudVertex(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const formated = arg.formated;
    const db = arg.ctx.db;
    const maxTokens = arg.maxTokens;

    let reformatedChat: GeminiChat[] = [];
    let systemPrompt = "";

    if (formated[0]?.role === "system") {
        systemPrompt = formated[0].content;
        formated.shift();
    }

    for (let i = 0; i < formated.length; i++) {
        const chat = formated[i];

        const prevChat = reformatedChat[reformatedChat.length - 1];

        if (chat.multimodals && chat.multimodals.length > 0) {
            let geminiParts: GeminiPart[] = [];

            geminiParts.push({
                text: chat.content,
            });

            for (const modal of chat.multimodals) {
                if (
                    (modal.type === "image" && arg.modelInfo.flags.includes(LLMFlags.hasImageInput)) ||
                    (modal.type === "audio" && arg.modelInfo.flags.includes(LLMFlags.hasAudioInput)) ||
                    (modal.type === "video" && arg.modelInfo.flags.includes(LLMFlags.hasVideoInput))
                ) {
                    const dataurl = modal.base64;
                    const base64 = dataurl.split(",")[1];
                    const mediaType = dataurl.split(";")[0].split(":")[1];

                    geminiParts.push({
                        inlineData: {
                            mimeType: mediaType,
                            data: base64,
                        },
                    });
                }

                if (modal.type === "signature" && db.saveSignatures) {
                    let sig: InlaySignature;
                    try {
                        sig = JSON.parse(modal.base64);
                    } catch {
                        continue;
                    }
                    if (
                        typeof sig?.signatures?.[0]?.content === "string" &&
                        (sig.source === arg.modelInfo.internalID || sig.source === arg.modelInfo.id)
                    ) {
                        geminiParts.push({
                            thought: true,
                            thoughtSignature: sig.signatures[0].content,
                        });
                    }
                }
            }

            reformatedChat.push({
                role: chat.role === "user" ? "user" : "model",
                parts: geminiParts,
            });
        } else if (chat.role === "system") {
            if (prevChat?.role === "user") {
                reformatedChat[reformatedChat.length - 1].parts[0].text += "\nsystem:" + chat.content;
            } else {
                reformatedChat.push({
                    role: "user",
                    parts: [
                        {
                            text: chat.role + ":" + chat.content,
                        },
                    ],
                });
            }
        } else if (chat.role === "assistant" || chat.role === "user") {
            reformatedChat.push({
                role: chat.role === "user" ? "user" : "model",
                parts: [
                    {
                        text: chat.content,
                    },
                ],
            });
        } else {
            reformatedChat.push({
                role: "user",
                parts: [
                    {
                        text: chat.role + ":" + chat.content,
                    },
                ],
            });
        }
    }

    for (let i = 0; i < reformatedChat.length; i++) {
        let chat = reformatedChat[i];
        for (let j = 0; j < chat.parts.length; j++) {
            const part = chat.parts[j];
            if (part.text && part.text.includes("<tool_call>")) {
                // Analyze the entire text to sequentially process multiple tool_calls
                const toolCallMatches = [...part.text.matchAll(/<tool_call>(.*?)<\/tool_call>/g)];
                if (toolCallMatches.length > 0) {
                    // Split the text by tool_call and reconstruct in order
                    const segments: (
                        | { type: "text"; content: string; role: GeminiChat["role"] }
                        | { type: "functionCall"; call: ToolCallRecord }
                    )[] = [];
                    let lastIndex = 0;

                    for (let k = 0; k < toolCallMatches.length; k++) {
                        const match = toolCallMatches[k];
                        // Text before tool_call
                        if (match.index! > lastIndex) {
                            segments.push({
                                type: "text",
                                content: part.text.substring(lastIndex, match.index).trim(),
                                role: chat.role,
                            });
                        }

                        // Handle tool_call
                        const call = await arg.ctx.tools.decode(match[1]);
                        if (call && arg.tools?.some((tool) => tool.name === call.call.name)) {
                            segments.push({ type: "functionCall", call });
                        }

                        lastIndex = match.index! + match[0].length;
                    }
                    // Last text after the last tool_call
                    if (lastIndex < part.text.length) {
                        segments.push({
                            type: "text",
                            content: part.text.substring(lastIndex).trim(),
                            role: chat.role,
                        });
                    }
                    // Keep the first text in the current part
                    if (segments.length > 0 && segments[0].type === "text") {
                        part.text = segments[0].content.trim() ? segments[0].content : "";
                        segments.shift();
                    } else {
                        part.text = "";
                    }

                    // Mark the current part for removal if its text is empty
                    const shouldRemoveCurrentPart = !part.text!.trim();

                    // Insert the remaining segments in order
                    let insertIndex = i + 1;
                    for (const segment of segments) {
                        if (segment.type === "text") {
                            // Insert only non-empty text
                            if (segment.content.trim()) {
                                reformatedChat.splice(insertIndex, 0, {
                                    role: segment.role,
                                    parts: [
                                        {
                                            text: segment.content,
                                        },
                                    ],
                                });
                                insertIndex++;
                            }
                        } else if (segment.type === "functionCall") {
                            // A remembered record's id may have been generated locally for its marker.
                            const args = toolInputObject(segment.call.call.arg);
                            if (!args) continue;
                            const functionCall = { name: segment.call.call.name, args };
                            reformatedChat.splice(
                                insertIndex,
                                0,
                                { role: "model", parts: [{ functionCall }] },
                                { role: "user", parts: [buildFunctionResponse(functionCall, segment.call.response)] },
                            );
                            insertIndex += 2;
                        }
                    }
                    // Remove the current part if its text is empty
                    if (shouldRemoveCurrentPart) {
                        chat.parts.splice(j--, 1);
                    }
                    if (chat.parts.length === 0) {
                        reformatedChat.splice(i, 1);
                        insertIndex--;
                    }
                    i = insertIndex - 1;
                }
            }
        }
    }

    // After tool parsing, merge consecutive chats with the same role
    for (let i = reformatedChat.length - 1; i >= 1; i--) {
        const currentChat = reformatedChat[i];
        const prevChat = reformatedChat[i - 1];

        if (
            currentChat.role === prevChat.role &&
            !currentChat.parts.some((part) => part.functionResponse) &&
            !prevChat.parts.some((part) => part.functionResponse)
        ) {
            // If the same role is consecutive, merge the parts arrays and remove the current chat

            // If the last part of the previous chat and the first part of the current chat are both text, join with \n\n
            const prevLastPart = prevChat.parts[prevChat.parts.length - 1];
            const currentFirstPart = currentChat.parts[0];

            if (
                prevLastPart.text &&
                currentFirstPart.text &&
                !prevLastPart.thoughtSignature &&
                !currentFirstPart.thoughtSignature
            ) {
                prevLastPart.text += "\n\n" + currentFirstPart.text;
                // Add the rest of the current chat's parts except the first
                prevChat.parts.push(...currentChat.parts.slice(1));
            } else {
                // If not text, just merge the parts arrays
                prevChat.parts.push(...currentChat.parts);
            }

            // Remove the current chat
            reformatedChat.splice(i, 1);
        }
    }

    const uncensoredCatagory = [
        {
            category: "HARM_CATEGORY_SEXUALLY_EXPLICIT",
            threshold: "BLOCK_NONE",
        },
        {
            category: "HARM_CATEGORY_HATE_SPEECH",
            threshold: "BLOCK_NONE",
        },
        {
            category: "HARM_CATEGORY_HARASSMENT",
            threshold: "BLOCK_NONE",
        },
        {
            category: "HARM_CATEGORY_DANGEROUS_CONTENT",
            threshold: "BLOCK_NONE",
        },
        {
            category: "HARM_CATEGORY_CIVIC_INTEGRITY",
            threshold: "BLOCK_NONE",
        },
    ];

    if (arg.modelInfo.flags.includes(LLMFlags.noCivilIntegrity)) {
        uncensoredCatagory.splice(4, 1);
    }

    if (arg.modelInfo.flags.includes(LLMFlags.geminiBlockOff)) {
        for (let i = 0; i < uncensoredCatagory.length; i++) {
            uncensoredCatagory[i].threshold = "OFF";
        }
    }

    let para: LLMParameter[] = ["temperature", "top_p", "top_k", "presence_penalty", "frequency_penalty"];

    if (arg.modelInfo.flags.includes(LLMFlags.geminiThinking)) {
        para.push(
            "thinking_tokens",
            "reasoning_effort",
            "reasoning_effort_min_medium",
            "reasoning_effort_none",
            "reasoning_effort_xhigh",
        );
    }

    para = para.filter((v) => {
        return arg.modelInfo.parameters.includes(v);
    });

    let body: any = {
        contents: reformatedChat,
        generation_config: applyParameters(
            {
                maxOutputTokens: maxTokens,
            },
            para,
            {
                top_p: "topP",
                top_k: "topK",
                presence_penalty: "presencePenalty",
                frequency_penalty: "frequencyPenalty",
                thinking_tokens: "thinkingBudget",
                reasoning_effort: "thinkingConfig.thinkingLevel",
            },
            {
                ignoreTopKIfZero: true,
                modelId: arg.modelInfo.id,
            },
            arg.ctx.db,
        ),
        safetySettings: uncensoredCatagory,
        systemInstruction: {
            parts: [
                {
                    text: systemPrompt,
                },
            ],
        },
        tools: {
            functionDeclarations:
                arg?.tools?.map((tool, i) => {
                    return {
                        name: tool.name,
                        description: tool.description,
                        parameters: simplifySchema(tool.inputSchema),
                    };
                }) ?? [],
        },
    };

    if (arg.modelInfo.flags.includes(LLMFlags.geminiThinking)) {
        const generationConfig = body.generation_config;

        // 2.5's flat thinkingBudget is wrapped into thinkingConfig here.
        // 3.x's thinkingConfig.thinkingLevel was already set by the rename above.
        if (generationConfig.thinkingBudget !== undefined) {
            generationConfig.thinkingConfig = {
                thinkingBudget: generationConfig.thinkingBudget,
                includeThoughts: true,
            };
            delete generationConfig.thinkingBudget;
        } else if (generationConfig.thinkingConfig) {
            // Models without a `minimal` level (e.g. Gemini 3.1 Pro) — map it to `low`, as Google does.
            if (
                generationConfig.thinkingConfig.thinkingLevel === "minimal" &&
                arg.modelInfo.flags.includes(LLMFlags.geminiThinkingNoMinimal)
            ) {
                generationConfig.thinkingConfig.thinkingLevel = "low";
            }
            generationConfig.thinkingConfig.includeThoughts = true;
        }
    }

    // A whitespace-only system prompt is a blank `systemInstruction`, which the API refuses.
    if (systemPrompt.trim() === "") {
        delete body.systemInstruction;
    }

    if (arg.modelInfo.flags.includes(LLMFlags.hasAudioOutput)) {
        body.generation_config.responseModalities = ["TEXT", "AUDIO"];
        arg.useStreaming = false;
    }
    if (arg.imageResponse || arg.modelInfo.flags.includes(LLMFlags.hasImageOutput)) {
        body.generation_config.responseModalities = ["TEXT", "IMAGE"];
        arg.useStreaming = false;
    }

    let headers: { [key: string]: string } = {
        "Content-Type": "application/json",
    };

    if (db.gptVisionQuality === "high") {
        body.generation_config.mediaResolution = "MEDIA_RESOLUTION_MEDIUM";
    }

    const PROJECT_ID = arg.vertexCredential?.projectId || db.google.projectId;
    const REGION = db.vertexRegion;

    const isVertexGlobalOnlyModel = (modelId: string) => {
        // Gemini 3 preview models and the 3.5/3.6/3.7/3.8 Flash family are not served from the regions
        // selectable in settings (us-central1, us-west1); route them through the global endpoint.
        // Vertex serves Gemini 4 (Argon, Carbon, Neon, Hydrogen) and Gemini Helium from global and the
        // multi-regions (us, eu), not those single regions.
        // Flash Latest follows its global-only Flash target.
        return (
            /^gemini-3-.*-preview$/.test(modelId) ||
            /^gemini-3\.[5678]-flash/.test(modelId) ||
            /^gemini-4-(?:argon|carbon|neon|hydrogen)\b/.test(modelId) ||
            /^gemini-helium\b/.test(modelId) ||
            modelId === "gemini-flash-latest"
        );
    };

    if (arg.modelInfo.format === LLMFormat.VertexAIGemini) {
        // The client reused the token it had stored until its expiry; the server keeps it in memory
        // (`vertexToken.ts`), so a token is generated on the first Vertex request after a restart.
        const { clientEmail, privateKey } = arg.vertexCredential ?? {
            clientEmail: defaultCredentialKey(arg.aiModel, db.vertexClientEmail),
            privateKey: defaultCredentialKey(arg.aiModel, db.vertexPrivateKey),
        };
        if (!clientEmail || !privateKey) {
            arg.ctx.alertError(
                "Vertex AI authentication information is missing or incomplete. Please check your settings.",
            );
            return {
                type: "fail",
                result: "Vertex AI authentication information is missing or incomplete. Please check your settings.",
            };
        }
        headers["Authorization"] = "Bearer " + (await arg.ctx.vertexAccessToken(clientEmail, privateKey));
    }

    if (db.jsonSchemaEnabled || arg.schema) {
        body.generation_config.response_mime_type = "application/json";
        body.generation_config.response_schema = await getGeneralJSONSchema(arg.ctx, arg.schema, [
            "$schema",
            "additionalProperties",
        ]);
    }

    let url = "";
    let apiKey = arg.key ?? defaultCredentialKey(arg.aiModel, db.google.accessToken);

    if (arg.customURL) {
        let baseURL = arg.customURL;
        if (!baseURL.endsWith("/")) {
            baseURL += "/";
        }
        const endpoint = arg.useStreaming ? "streamGenerateContent" : "generateContent";
        const u = new URL(`models/${arg.modelInfo.internalID}:${endpoint}`, baseURL);
        u.searchParams.set("key", apiKey);
        if (arg.useStreaming) {
            u.searchParams.set("alt", "sse");
        }
        url = u.toString();
    } else if (arg.modelInfo.format === LLMFormat.VertexAIGemini) {
        const endpoint = arg.useStreaming ? "streamGenerateContent?alt=sse" : "generateContent";

        // Some models (e.g. Gemini 3 preview) are only available via the global endpoint.
        const effectiveRegion = isVertexGlobalOnlyModel(arg.modelInfo.internalID!) ? "global" : REGION;

        url =
            effectiveRegion === "global"
                ? `https://aiplatform.googleapis.com/v1/projects/${PROJECT_ID}/locations/${effectiveRegion}/publishers/google/models/${arg.modelInfo.internalID}:${endpoint}`
                : `https://${effectiveRegion}-aiplatform.googleapis.com/v1/projects/${PROJECT_ID}/locations/${effectiveRegion}/publishers/google/models/${arg.modelInfo.internalID}:${endpoint}`;
    } else if (arg.modelInfo.format === LLMFormat.GoogleCloud && arg.useStreaming) {
        url = `https://generativelanguage.googleapis.com/v1beta/models/${arg.modelInfo.internalID}:streamGenerateContent?key=${apiKey}&alt=sse`;
    } else {
        url = `https://generativelanguage.googleapis.com/v1beta/models/${arg.modelInfo.internalID}:generateContent?key=${apiKey}`;
    }
    // will return error if functionDeclarations is empty
    if (body.tools?.functionDeclarations?.length === 0) {
        body.tools = undefined;
    }

    body = applyAdditionalParameters(body, headers, getAdditionalParameters(arg.ctx.db, arg.aiModel));

    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                url: url,
                body: body,
                headers: headers,
            }),
        };
    }

    return requestGoogle(url, body, headers, arg);
}

async function requestGoogle(
    url: string,
    body: any,
    headers: { [key: string]: string },
    arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
    const db = arg.ctx.db;

    // process the text parts into a single text response
    const processTextResponse = async (rDatas: { text: string; thought?: boolean }[]) => {
        if (arg.extractJson && (db.jsonSchemaEnabled || arg.schema)) {
            for (let i = 0; i < rDatas.length; i++) {
                const extracted = await extractJSON(rDatas[i].text, arg.extractJson, arg.ctx);
                rDatas[i].text = extracted;
            }
        }
        const thoughtsArr: string[] = [];
        const contentArr: string[] = [];
        for (const d of rDatas) {
            if (d.thought) {
                thoughtsArr.push(d.text);
            } else {
                contentArr.push(d.text);
            }
        }
        const thoughts = thoughtsArr.join("\n\n");
        const content = contentArr.join("\n\n");
        return (thoughts ? `<Thoughts>\n\n${thoughts}\n\n</Thoughts>\n\n` : "") + content;
    };

    if (
        (arg.modelInfo.format === LLMFormat.GoogleCloud || arg.modelInfo.format === LLMFormat.VertexAIGemini) &&
        arg.useStreaming
    ) {
        const f = await arg.ctx.transport.fetchStream(url, {
            headers: headers,
            body: JSON.stringify(body),
            method: "POST",
            chatId: arg.chatId,
            signal: arg.abortSignal,
            interceptor: "gemini_base_stream",
        });

        if (f.status !== 200) {
            const text = await textifyReadableStream(f.body!);
            const failureOptions = providerFailureOptions(text, f.status);
            if (text.includes("RESOURCE_EXHAUSTED")) {
                return { type: "fail", result: text, failByServerError: true, ...failureOptions };
            }
            return {
                type: "fail",
                result: text,
                ...failureOptions,
            };
        }

        const response = parseGeminiStream(f.body!, {
            ctx: arg.ctx,
            modelInfo: arg.modelInfo,
            saveSignature: arg.saveSignatures ?? false,
        });

        return {
            type: "streaming",
            result: wrapToolStream(response, body, headers, url, arg),
        };
    }

    const res = await arg.ctx.transport.fetchStream(url, {
        headers: headers,
        body: JSON.stringify(body),
        method: "POST",
        chatId: arg.chatId,
        signal: arg.abortSignal,
        interceptor: "gemini_base",
    });

    if (!res.ok) {
        const data = await res.text();
        const text = JSON.stringify(data);
        const failureOptions = providerFailureOptions(data, res.status);
        if (text.includes("RESOURCE_EXHAUSTED")) {
            return { type: "fail", result: text, failByServerError: true, ...failureOptions };
        }
        return {
            type: "fail",
            result: `${text} (status: ${res.status})`,
            ...failureOptions,
        };
    }

    let rDatas: { text: string; thought?: boolean }[] = [];
    const signatureMarkers: string[] = [];
    let finishReason: unknown;
    const processDataItem = async (data: any): Promise<GeminiPart[]> => {
        finishReason = data?.candidates?.[0]?.finishReason || finishReason;
        const parts = data?.candidates?.[0]?.content?.parts as GeminiPart[];

        if (parts) {
            for (let i = 0; i < parts.length; i++) {
                const part = parts[i];

                if (part.text) {
                    rDatas.push({
                        text: part.text,
                        thought: part.thought,
                    });
                }

                if (part.thoughtSignature && arg.saveSignatures) {
                    const sigId = randomUUID();
                    await arg.ctx.inlays.saveSignature(sigId, {
                        source: arg.modelInfo.internalID || arg.modelInfo.id,
                        sourceFormat: arg.modelInfo.format,
                        signatures: [
                            {
                                type: part.functionCall ? "function" : "text",
                                content: part.thoughtSignature,
                            },
                        ],
                    });
                    signatureMarkers.push(`{{inlayeddata::${sigId}}}`);
                }

                if (part.inlineData) {
                    const id = randomUUID();

                    if (part.inlineData.mimeType.startsWith("image/")) {
                        // The client draws the image through a canvas (`writeInlayImage`); the
                        // tab does it here too, before any later event reaches it.
                        await arg.ctx.inlays.writeImage({
                            id: id,
                            mimeType: part.inlineData.mimeType,
                            data: part.inlineData.data,
                        });
                        rDatas.push({
                            text: `{{inlayeddata::${id}}}`,
                        });
                    } else {
                        const id = randomUUID();
                        await arg.ctx.inlays.setAsset({
                            id,
                            name: "gemini-audio",
                            data: `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`,
                            ext: part.inlineData.mimeType.split("/")[1],
                        });
                    }
                }
            }
        }

        if (data?.usageMetadata) {
            const parsedUsage = parseGeminiUsageMetadata(data.usageMetadata);
            if (parsedUsage) {
                arg.ctx.reportUsage?.(parsedUsage);
            }
            {
                try {
                    await arg.ctx.intercept(
                        {
                            usageMetadata: data.usageMetadata,
                            modelStatus: data.modelStatus,
                            promptFeedback: data.promptFeedback,
                        },
                        "meta_gemini",
                    );
                } catch (e) {
                    console.error("[LLM]", arg.ctx.redactText(String(e)));
                }
            }
        }
        return parts;
    };

    // traverse responded data if it contains multipart contents
    let parts: GeminiPart[] = [];
    // A 200 whose body is empty or not JSON fails by name, not with the parser's own message.
    const resText = await res.text();
    let resData: any;
    try {
        resData = JSON.parse(resText);
    } catch {
        return {
            type: "fail",
            result:
                resText.trim() === ""
                    ? messages.errors.emptyResponseBody(res.status)
                    : messages.errors.responseNotJson(res.status, resText),
        };
    }
    if (Array.isArray(resData)) {
        for (const data of resData) {
            const p = await processDataItem(data);
            parts = parts.concat(p);
        }
    } else {
        const p = await processDataItem(resData);
        parts = parts.concat(p);
    }
    parts = parts.filter((p) => p);

    const calls = parts.flatMap((part) => (part.functionCall ? [part.functionCall] : []));

    // If there are function calls, handle calls and send next request
    if (calls.length > 0) {
        const callCodes = await appendToolTurn(body.contents, parts, calls, arg);

        // Send the next request recursively
        let resRec;
        let attempt = 0;
        do {
            attempt++;
            if (attempt > 1) arg.ctx.reportRetry?.();
            resRec = await requestGoogle(url, body, headers, arg);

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

        if (!keepsToolRounds(arg)) return resRec.type === "fail" ? { ...resRec, noRetry: true } : resRec;

        // Does not include the text response if simplifiedToolUse is enabled
        const result =
            (db.simplifiedToolUse ? "" : (await processTextResponse(rDatas)) + "\n\n") +
            callCodes.join("\n\n") +
            signatureMarkers.join("");

        // If the next request fails, only the responses so far are returned
        if (resRec.type === "fail") {
            arg.ctx.alertError(`Failed to fetch model response after tool execution`);
            return {
                type: "success",
                result: result,
                ...answerEnd(resRec.endReason),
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

    const result = await processTextResponse(rDatas);

    // fail if the result is empty
    if (!result) {
        return {
            type: "fail",
            result: `Got empty response: ${JSON.stringify(resData)}`,
            ...answerEnd(finishReason),
        };
    }

    return {
        type: "success",
        result: result + signatureMarkers.join(""),
        ...answerEnd(finishReason),
    };
}

function initStreamState(): StreamResponseChunk {
    return {
        __sign_text: "",
        __sign_function: "",
        __last_thought: "",
        __thoughts: "",
        __tool_calls: "[]",
        "0": "",
    };
}

/**
 * The Gemini (Google/Vertex) stream parser, one per response body (a tool follow-up builds a fresh one). Each
 * blank-line delimited SSE event's `data:` lines are joined and applied once; if a multi-line group fails JSON
 * parsing, each line is tried individually so a malformed line without a blank separator cannot hide following
 * events. `[DONE]` ends the parse. At most one cumulative `StreamResponseChunk` snapshot is emitted per read that
 * applied an event (the flush emits one if none was): text at key `"0"`, and the tool calls, thoughts, signatures,
 * usage, and model status as metadata keys that survive to the final snapshot. Provider signature tokens from text,
 * function-call, and signature-only parts are saved in inlays when enabled. Each save is started (not awaited)
 * before its marker is appended to the text; signature-only parts leave the raw text/function signature metadata
 * unchanged.
 */
function parseGeminiStream(
    stream: ReadableStream<Uint8Array>,
    args: { modelInfo: LLMModel; saveSignature: boolean; ctx: RequestDataArgumentExtended["ctx"] },
) {
    const events = new SseEvents();
    const readed = initStreamState();
    const modelParts: GeminiPart[] = [];
    const toolCalls: GeminiFunctionCall[] = [];
    const signatureMarkers: string[] = [];
    let finishReason: unknown;
    let done = false;
    let emitted = false;
    const { modelInfo, saveSignature, ctx } = args;

    const applyEvents = (completeEvents: string[][]) => {
        let applied = false;
        for (const dataLines of completeEvents) {
            if (done) break;
            const changed = forEachSsePayload(
                dataLines,
                (rawEvent) => {
                    if (done) return false;
                    const jsonData = rawEvent as any;
                    finishReason = jsonData.candidates?.[0]?.finishReason || finishReason;
                    const parts: GeminiPart[] = jsonData.candidates?.[0]?.content?.parts ?? [];
                    for (const part of parts) {
                        if (!part) continue;
                        modelParts.push(part);
                        const signatures: InlaySignature["signatures"] = [];
                        if (part.text) {
                            readed["__thoughts"] += readed["__last_thought"];
                            readed["__last_thought"] = "";
                            if (part.thought) {
                                readed["__last_thought"] = part.text;
                            } else {
                                readed["0"] += part.text;
                            }
                            if (part.thoughtSignature) {
                                readed["__sign_text"] = part.thoughtSignature;
                                signatures.push({ type: "text", content: part.thoughtSignature });
                            }
                        }
                        if (part.functionCall) {
                            toolCalls.push(part.functionCall);
                            if (part.thoughtSignature) {
                                readed["__sign_function"] = part.thoughtSignature;
                                signatures.push({
                                    type: "function",
                                    content: part.thoughtSignature,
                                });
                            }
                        }
                        if (!part.text && !part.functionCall && part.thoughtSignature) {
                            signatures.push({ type: "text", content: part.thoughtSignature });
                        }
                        if (saveSignature && signatures.length > 0) {
                            const sigId = randomUUID();
                            // Start saving before the snapshot can expose the inlay marker.
                            ctx.inlays
                                .saveSignature(sigId, {
                                    source: modelInfo.internalID || modelInfo.id,
                                    sourceFormat: modelInfo.format,
                                    signatures,
                                })
                                .catch(() => {});
                            const marker = `{{inlayeddata::${sigId}}}`;
                            signatureMarkers.push(marker);
                            readed["0"] += marker;
                        }
                    }
                    if (jsonData.usageMetadata) {
                        readed["__usageMetadata"] = JSON.stringify(jsonData.usageMetadata);
                    }
                    if (jsonData.modelStatus) {
                        readed["__modelStatus"] = JSON.stringify(jsonData.modelStatus);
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
        return applied;
    };

    const emit = (control: TransformStreamDefaultController<StreamResponseChunk>) => {
        // The tool wrapper mutates its input while extracting JSON.
        control.enqueue({ ...readed, __tool_calls: JSON.stringify(toolCalls), ...snapshotEnd(finishReason) });
        emitted = true;
    };

    const transform = new TransformStream<Uint8Array, StreamResponseChunk>({
        transform(chunk, control) {
            if (!done && applyEvents(events.push(chunk))) {
                emit(control);
            }
        },
        flush(control) {
            if (!done && (applyEvents(events.end()) || !emitted)) {
                emit(control);
            }
        },
    });
    // An aborted or failed body errors the transform's readable side, which the reader sees.
    stream.pipeTo(transform.writable).catch(() => {});
    return { readable: transform.readable, modelParts, toolCalls, signatureMarkers };
}

function wrapToolStream(
    response: ReturnType<typeof parseGeminiStream>,
    body: any,
    headers: Record<string, string>,
    url: string,
    arg: RequestDataArgumentExtended,
): ReadableStream<StreamResponseChunk> {
    /** What the running exchange named last as its usage. Reported once: when it ends or breaks, or at a Stop. */
    let named: string | undefined;
    let stopped = false;
    const reportStreamUsage = () => {
        if (!named || stopped) return;
        try {
            const parsedUsage = parseGeminiUsageMetadata(JSON.parse(named));
            if (parsedUsage) arg.ctx.reportUsage?.(parsedUsage);
        } catch {}
        named = undefined;
    };

    return new ReadableStream<StreamResponseChunk>({
        async start(controller) {
            const db = arg.ctx.db;
            let reader = response.readable.getReader();
            let prefix = "";
            let lastValue = initStreamState();

            while (true) {
                const { done, value } = await reader.read().catch((error) => {
                    reportStreamUsage();
                    throw error;
                });
                if (done) {
                    reportStreamUsage();
                    if (response.toolCalls.length > 0) {
                        const callCodes = await appendToolTurn(
                            body.contents,
                            response.modelParts,
                            response.toolCalls,
                            arg,
                        );
                        const content = lastValue["0"];
                        const thoughts = lastValue["__thoughts"] + lastValue["__last_thought"];
                        const signatureMarkers = response.signatureMarkers;

                        headers["Content-Type"] = "application/json";

                        let resRec;
                        let attempt = 0;
                        let errorFlag = true;
                        let failure = "";

                        do {
                            attempt++;
                            if (attempt > 1) arg.ctx.reportRetry?.();
                            resRec = await arg.ctx.transport.fetchStream(url, {
                                headers: headers,
                                body: JSON.stringify(body),
                                method: "POST",
                                chatId: arg.chatId,
                                signal: arg.abortSignal,
                                interceptor: "gemini_tool",
                            });

                            if (resRec.status == 200) {
                                // `fetchStream` logged and records this call itself.
                                errorFlag = false;
                                break;
                            }
                            const errorBody = await resRec.text().catch(() => "");
                            failure = `${errorBody} (status: ${resRec.status})`;
                            if (arg.abortSignal?.aborted || providerFailureOptions(errorBody, resRec.status).noRetry) {
                                break;
                            }
                            if (attempt <= db.requestRetrys) {
                                await sleep(toolRetryDelay(attempt), arg.abortSignal);
                                if (arg.abortSignal?.aborted) {
                                    break;
                                }
                            }
                        } while (attempt <= db.requestRetrys); // Retry up to db.requestRetrys times

                        if (errorFlag) {
                            if (!keepsToolRounds(arg) && !arg.abortSignal?.aborted) {
                                throw new Error(failure);
                            }
                            arg.ctx.alertError(`Failed to fetch model response after tool execution`);
                            return controller.close();
                        }

                        response = parseGeminiStream(resRec.body!, {
                            ctx: arg.ctx,
                            modelInfo: arg.modelInfo,
                            saveSignature: arg.saveSignatures ?? false,
                        });
                        reader = response.readable.getReader();
                        lastValue = initStreamState();

                        if (keepsToolRounds(arg) && db.simplifiedToolUse) {
                            prefix += callCodes.join("\n\n") + signatureMarkers.join("");
                        } else if (keepsToolRounds(arg)) {
                            prefix +=
                                (thoughts ? `<Thoughts>\n\n${thoughts}\n\n</Thoughts>\n\n` : "") +
                                (content ? content + "\n\n" : "") +
                                callCodes.join("\n\n");
                        }

                        controller.enqueue({ "0": prefix });

                        continue;
                    }

                    try {
                        await arg.ctx.intercept(lastValue, "meta_gemini_stream");
                    } catch (e) {
                        console.error("[LLM]", arg.ctx.redactText(String(e)));
                    }
                    return controller.close();
                }

                named = value["__usageMetadata"];
                if (arg.extractJson && (db.jsonSchemaEnabled || arg.schema)) {
                    const markers: string[] = [];
                    const text = value["0"].replace(/\{\{inlayeddata::[^}]+\}\}/g, (marker) => {
                        markers.push(marker);
                        return "";
                    });
                    value["0"] = (await extractJSON(text, arg.extractJson, arg.ctx)) + markers.join("");
                }
                lastValue = value;
                const content = value["0"];
                const thoughts = value["__thoughts"];
                const lastThought = value["__last_thought"];
                const end = snapshotEnd(value["__endReason"]);

                if (db.streamGeminiThoughts) {
                    controller.enqueue({
                        "0":
                            (prefix ? prefix + "\n\n" : "") +
                            (thoughts ? `<Thoughts>\n\n${thoughts}\n\n</Thoughts>\n\n` : "") +
                            (lastThought ? lastThought + "\n\n" : "") +
                            content,
                        ...end,
                    });
                } else {
                    controller.enqueue({
                        "0":
                            (prefix ? prefix + "\n\n" : "") +
                            (thoughts + lastThought
                                ? `<Thoughts>\n\n${thoughts + lastThought}\n\n</Thoughts>\n\n`
                                : "") +
                            content,
                        ...end,
                    });
                }
            }
        },
        cancel() {
            reportStreamUsage();
            stopped = true;
        },
    });
}
