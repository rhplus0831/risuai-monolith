import { Ollama } from "ollama";
import type { ModelProfile } from "../../../shared/database.ts";
import { type DynamicCompactionPolicy, resolveDynamicCompactionPolicy } from "../../../shared/dynamicCompaction.ts";
import { LLMFlags, LLMFormat, type LLMModel, type LLMParameter } from "../../../shared/llm.ts";
import type { MessageGenerationCost, MessageTokenUsage } from "../../../shared/llm/usage.ts";
import { applyRequestInterceptions } from "../../../shared/llm/interception.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import {
    isBrowserOnlyFallbackModel,
    resolveFallbackProfile,
    resolveSlotProfile,
} from "../../../shared/llm/modelSlots.ts";
import { applyReverseProxyOverride } from "../../../shared/llm/reverseProxy.ts";
import { forwardProfileRoots, maxContextOverrideOf } from "../../../shared/sections.ts";
import { isFileAddress, type OpenAIChat } from "../../../shared/openai.ts";
import {
    withNoFallback,
    type BufferedResponse,
    type ModelModeExtended,
    type RequestArgs,
    type RequestSpecial,
    type StreamResponseChunk,
    type ToolDescriptor,
} from "../../../shared/llm/request.ts";
import { localModelRefusal } from "../prompt/transformers.ts";
import { applyChatTemplate } from "./chatTemplate.ts";
import type { RequestContext } from "./context.ts";
import { defaultCredentialKey, defaultKeyOf, resolveCredential } from "./credentials.ts";
import { messages as language } from "./messages.ts";
import { NovelAIBadWordIds, stringlizeNAIChat } from "./nai.ts";
import { requestClaude } from "./anthropic.ts";
import { requestGoogleCloudVertex } from "./google.ts";
import { requestOpenAI, requestOpenAILegacyInstruct, requestOpenAIResponseAPI } from "./openAI/requests.ts";
import {
    answerEnd,
    applyAdditionalParameters,
    applyParameters,
    getAdditionalParameters,
    snapshotEnd,
    withoutOtherKeys,
} from "./shared.ts";
import type { RequestDb } from "./settings.ts";
import { getStopStrings, stringlizeAINChat, unstringlizeAIN, unstringlizeChat } from "./stringlize.ts";
import { deferFirstByte, watchFirstByte } from "./transport.ts";
import { sleep } from "./util.ts";

/**
 * The server request layer: a port of `src/ts/process/request/request.ts`'s `requestChatDataMain`
 * and its per-format functions. The tab keeps its outer `requestChatData` loop (its retries and plugin replacers)
 * and the formats that run in the tab (`Plugin`, `WebLLM`); `POST /api/llm/request` runs this for every other format.
 * A job's request runs the character's request trigger through `server/src/llm/outer.ts`. The client's module reads
 * (`getDatabase`, `globalFetch`, the selected character, `getUserName`, `risuChatParser`, ...)
 * are the request context's (`arg.ctx`).
 * The provider adapters exist only on the server: this file's per-format functions, `server/src/llm/anthropic.ts`,
 * `server/src/llm/google.ts`, and `server/src/llm/openAI/` (with the helpers `server/src/llm/nai.ts` and
 * `server/src/llm/openrouter.ts`). An adapter reads nothing outside `arg.ctx` and its arguments, so a provider change
 * goes into them.
 *
 * A job's WebLLM request uses the server's `ctx.localGeneration`; its Plugin request uses `ctx.pluginProvider` in the
 * job's tab (`server/src/llm/context.ts`).
 * Adapters receive a request-local settings overlay and a cloned prompt/descriptor. Shared English refusal and
 * HTTP-prefix strings come from `server/src/llm/messages.ts`; provider-specific failures retain the adapter's text.
 * `server/src/llm/requests.ts` redacts failed results, previews, notices, and thrown errors before exposing them, while
 * generated answers pass through unchanged. Streams carry cumulative snapshots, which that layer converts to wire
 * patches (legacy Ooba's cumulative strings travel separately); an adapter's returned stream is still live work.
 */

/** The shared cumulative stream snapshot shape exposed by the server adapters. */
export type { StreamResponseChunk };

/** The client's `RequestDataArgumentExtended`, built from the request body and the context. */
export interface RequestDataArgumentExtended extends RequestArgs {
    ctx: RequestContext;
    tools?: ToolDescriptor[];
    aiModel: string;
    /** The caller can consume a stream even when the Response Streaming preference is off. */
    acceptsStream: boolean;
    multiGen?: boolean;
    abortSignal?: AbortSignal | null;
    modelInfo: LLMModel;
    customURL?: string;
    mode: ModelModeExtended;
    key?: string;
    vertexCredential?: { clientEmail: string; privateKey: string; projectId?: string };
    additionalOutput?: string;
    saveSignatures?: boolean;
}

/**
 * A job's admitted request (`runInJob`): its id in the request history and, for a failure, the
 * provider's error code. Plain data.
 */
export type JobRequestInfo = {
    id: string;
    providerCode: string | null;
    /** Aggregated provider token usage across all exchanges in this request, once available. */
    usage?: () => MessageTokenUsage | undefined;
    /** Computed USD cost for this request's aggregated usage, once available. */
    cost?: () => MessageGenerationCost | undefined;
};

/**
 * A buffered answer/failure or a live stream of cumulative snapshots, optionally carrying its admitted job request's
 * history identity. Server-local refusal details stay on buffered failures for the job's outer loop.
 */
export type requestDataResponse = (
    | (BufferedResponse & {
          /** A server-local failure, preserved through the job's request loop. */
          localModelRefusal?: Pick<NonNullable<ReturnType<typeof localModelRefusal>>, "status" | "reason">;
      })
    | {
          type: "streaming";
          result: ReadableStream<StreamResponseChunk>;
          special?: RequestSpecial;
          model?: string;
      }
) & { request?: JobRequestInfo };

/** `OobaParams` of `src/ts/process/prompt.ts`. */
const OobaParams = [
    "tokenizer",
    "min_p",
    "top_k",
    "repetition_penalty",
    "repetition_penalty_range",
    "typical_p",
    "tfs",
    "top_a",
    "epsilon_cutoff",
    "eta_cutoff",
    "guidance_scale",
    "negative_prompt",
    "penalty_alpha",
    "mirostat_mode",
    "mirostat_tau",
    "mirostat_eta",
    "temperature_last",
    "do_sample",
    "seed",
    "encoder_repetition_penalty",
    "no_repeat_ngram_size",
    "min_length",
    "num_beams",
    "length_penalty",
    "early_stopping",
    "truncation_length",
    "max_tokens_second",
    "custom_token_bans",
    "auto_max_new_tokens",
    "ban_eos_token",
    "add_bos_token",
    "skip_special_tokens",
    "grammar_string",
];

const invalidOutputTokenCap = withNoFallback({
    type: "fail",
    result: "maxTokens must be a positive safe integer",
    noRetry: true,
} as const);

export function isOutputTokenCap(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Additional parameters can lower the resolved cap. Restore it if they remove or invalidate it. */
export function enforceOutputTokenCap(
    body: Record<string, unknown>,
    field: string,
    cap: number,
    parent?: string,
): void {
    let params = body;
    if (parent) {
        const value = body[parent];
        params = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
        body[parent] = params;
    }
    const override = params[field];
    params[field] = isOutputTokenCap(override) ? Math.min(override, cap) : cap;
}

/** Parse stop strings in order with the job's CBS evaluator or the requesting tab's callback. */
async function parseStopStrings(arg: RequestDataArgumentExtended, stopStrings: string[]): Promise<string[]> {
    const parsed: string[] = [];
    for (const v of stopStrings) {
        parsed.push(await arg.ctx.parseCbs(v.replace(/\\n/g, "\n"), arg.chatRef ?? null));
    }
    return parsed;
}

/** Whether a Custom API connection has an address with another host than this one's: a shared header can be meant for it. */
function hasOtherCustomAPI(db: RequestDb, aiModel: string): boolean {
    const hostOf = (address: string) => {
        const url = address.trim().replace(/^risu::/, "");
        return URL.canParse(url) ? new URL(url).host : url;
    };
    const own = aiModel === "reverse_proxy" ? hostOf(db.forceReplaceUrl) : "";
    return db.modelProfiles.some(
        (profile) => profile.modelId === "reverse_proxy" && !["", own].includes(hostOf(profile.forceReplaceUrl)),
    );
}

/** The sliders Ollama has an option for. */
const OLLAMA_PARAMETERS: readonly LLMParameter[] = [
    "temperature",
    "top_p",
    "top_k",
    "min_p",
    "repetition_penalty",
    "frequency_penalty",
    "presence_penalty",
];

type OllamaThinkMode = boolean | "low" | "medium" | "high";

function getOllamaThinkMode(mode: string): OllamaThinkMode | undefined {
    switch (mode) {
        case "off":
            return false;
        case "on":
            return true;
        case "low":
        case "medium":
        case "high":
            return mode;
        default:
            return undefined;
    }
}

function formatThinkingOutput(thinking: string, content: string): string {
    return thinking ? `<Thoughts>\n${thinking}\n</Thoughts>\n\n${content}` : content;
}

function normalizeFetchHeaders(headers?: RequestInit["headers"]): { [key: string]: string } {
    if (!headers) {
        return {};
    }
    if (headers instanceof Headers) {
        return Object.fromEntries(headers.entries());
    }
    if (Array.isArray(headers)) {
        return Object.fromEntries(headers);
    }
    return headers as { [key: string]: string };
}

/** Routes Ollama SDK calls through the request transport, normalizing cloud JSON-line frames when enabled. */
const ollamaTransportFetch =
    (transport: RequestContext["transport"], { normalize }: { normalize: boolean }) =>
    async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
        const url = input instanceof Request ? input.url : input.toString();
        const method = (init.method ?? (input instanceof Request ? input.method : "GET")) as
            "POST" | "GET" | "PUT" | "DELETE";
        const headers = normalizeFetchHeaders(init.headers ?? (input instanceof Request ? input.headers : undefined));
        const body = init.body ?? (input instanceof Request ? await input.arrayBuffer() : undefined);

        const response = await transport.fetchStream(url, {
            body: body as string | Uint8Array | ArrayBuffer | undefined,
            headers,
            method,
            signal: init.signal as AbortSignal,
            interceptor: "ollama_sdk",
        });

        return normalize ? normalizeOllamaStreamResponse(response) : response;
    };

function normalizeOllamaStreamResponse(response: Response): Response {
    if (!response.body) {
        return response;
    }

    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let depth = 0;
    let inString = false;
    let escaped = false;

    const stream = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                let out = "";
                const text = decoder.decode(chunk, { stream: true });

                for (const char of text) {
                    // Each complete object already gets one separator, even when sent back-to-back.
                    if (depth === 0 && !inString && (char === "\n" || char === "\r")) continue;
                    out += char;

                    if (escaped) {
                        escaped = false;
                        continue;
                    }
                    if (char === "\\" && inString) {
                        escaped = true;
                        continue;
                    }
                    if (char === '"') {
                        inString = !inString;
                        continue;
                    }
                    if (inString) {
                        continue;
                    }
                    if (char === "{") {
                        depth++;
                        continue;
                    }
                    if (char === "}") {
                        depth = Math.max(0, depth - 1);
                        if (depth === 0) {
                            out += "\n";
                        }
                    }
                }

                if (out) {
                    controller.enqueue(encoder.encode(out));
                }
            },
        }),
    );

    return new Response(stream, {
        headers: response.headers,
        status: response.status,
        statusText: response.statusText,
    });
}

/**
 * Reshapes the prompt from the model flags. The leading system block kept with `hasFirstSystemPrompt` is left out of
 * the role alternation and the start-with-user handling, and is put back in front afterwards.
 * Message objects are mutated. Empty and all-system prompts still apply start-with-user handling and return with
 * any collected system block restored at the front.
 */
export function reformater(
    formated: OpenAIChat[],
    modelInfo: LLMModel | LLMFlags[],
    db: Pick<RequestContext["db"], "systemContentReplacement" | "systemRoleReplacement">,
    options: { preserveLeadingSystemMessages?: boolean } = {},
) {
    const flags = Array.isArray(modelInfo) ? modelInfo : modelInfo.flags;

    const systemPrompts: OpenAIChat[] = [];

    if (
        options.preserveLeadingSystemMessages ||
        (!flags.includes(LLMFlags.hasFullSystemPrompt) && flags.includes(LLMFlags.hasFirstSystemPrompt))
    ) {
        while (formated.length > 0 && formated[0].role === "system") {
            if (systemPrompts.length > 0 && !options.preserveLeadingSystemMessages) {
                systemPrompts[0].content += "\n\n" + formated[0].content;
            } else {
                systemPrompts.push(formated[0]);
            }
            formated = formated.slice(1);
        }
    }

    if (!flags.includes(LLMFlags.hasFullSystemPrompt)) {
        for (let i = 0; i < formated.length; i++) {
            if (formated[i].role === "system") {
                formated[i].content = db.systemContentReplacement
                    ? db.systemContentReplacement.replace("{{slot}}", () => formated[i].content)
                    : `system: ${formated[i].content}`;
                formated[i].role = db.systemRoleReplacement || "user";
            }
        }
    }

    // Claude merges serialized blocks itself, so text and images cannot cross an earlier cache boundary here.
    if (flags.includes(LLMFlags.requiresAlternateRole) && !options.preserveLeadingSystemMessages) {
        let newFormated: OpenAIChat[] = [];
        for (let i = 0; i < formated.length; i++) {
            const m = formated[i];
            if (newFormated.length === 0) {
                newFormated.push(m);
                continue;
            }

            if (newFormated[newFormated.length - 1].role === m.role) {
                newFormated[newFormated.length - 1].content += "\n" + m.content;

                if (m.multimodals) {
                    if (!newFormated[newFormated.length - 1].multimodals) {
                        newFormated[newFormated.length - 1].multimodals = [];
                    }
                    newFormated[newFormated.length - 1].multimodals!.push(...m.multimodals);
                }

                if (m.thoughts) {
                    if (!newFormated[newFormated.length - 1].thoughts) {
                        newFormated[newFormated.length - 1].thoughts = [];
                    }
                    newFormated[newFormated.length - 1].thoughts!.push(...m.thoughts);
                }

                if (m.cachePoint) {
                    if (!newFormated[newFormated.length - 1].cachePoint) {
                        newFormated[newFormated.length - 1].cachePoint = true;
                    }
                }

                continue;
            } else {
                newFormated.push(m);
            }
        }
        formated = newFormated;
    }

    if (flags.includes(LLMFlags.mustStartWithUserInput)) {
        if (formated.length === 0 || formated[0].role !== "user") {
            formated.unshift({
                role: "user",
                content: " ",
            });
        }
    }

    formated.unshift(...systemPrompts);

    return formated;
}

/** An `LLMFormat` value's name (`OpenAICompatible`), or null for a value outside the list. */
function formatName(format: LLMFormat): string | null {
    for (const [name, value] of Object.entries(LLMFormat)) {
        if (value === format) {
            return name;
        }
    }
    return null;
}

/**
 * A request context's descriptor lookup (`RequestContext.getModelInfo`): the catalogue with the
 * profile's custom flags, `db.customModels`, `extraModels(id)`, and `db.pluginModels` (returned as
 * registered: custom flags do not apply to them). A `pluginmodel:::` id is always classified as
 * `LLMFormat.Plugin` regardless of whether its plugin is loaded on this device, so missing or
 * unloaded plugin models fail closed on the server instead of falling back to an OpenAI host.
 */
export function requestModelLookup(
    db: RequestDb,
    extraModels: (modelId: string) => readonly LLMModel[],
): RequestContext["getModelInfo"] {
    return (modelId, profile = db) => {
        const model = resolveModelInfo(modelId, {
            enableCustomFlags: profile.enableCustomFlags,
            customFlags: profile.customFlags,
            customModels: db.customModels,
            extraModels: extraModels(modelId),
            pluginModels: db.pluginModels,
        });
        if (modelId.startsWith("pluginmodel:::")) {
            return { ...model, format: LLMFormat.Plugin };
        }
        return model;
    };
}

/**
 * The model a request resolves before dispatch: refused (a missing or required profile, with its
 * message), or the request's settings (`db`: the context's with the slot's model and profile roots,
 * and the main slot's context size override), its profile, model id, and descriptor (a copy, with the
 * reverse proxy's `customAPIFormat` and request model applied: the format dispatch calls).
 */
export type ResolvedRequestModel =
    | { kind: "refused"; result: string }
    | { kind: "resolved"; db: RequestDb; profile: ModelProfile | undefined; aiModel: string; modelInfo: LLMModel };

/**
 * Slot → profile → descriptor, as `requestChatDataMain` resolves them. Every mode, an auxiliary one included, gets a
 * request-local `db`: a copy of the context's with the resolved profile's roots forwarded as detached copies
 * (`shared/sections.ts` `forwardProfileRoots`; schema defaults without a profile). Every mode runs on that
 * request-local profile overlay (`ctx.db`); the resolved descriptor and custom URL go to the adapter on the request
 * argument. The job's frozen database and a captured profile are never mutated.
 */
export function resolveRequestModel(
    ctx: Pick<RequestContext, "db" | "getModelInfo">,
    model: ModelModeExtended,
    select: { staticModel?: string; profileId?: string } = {},
): ResolvedRequestModel {
    const resolved = resolveSlotProfile(
        ctx.db.modelPreset,
        ctx.db.modelProfiles,
        model,
        select.staticModel,
        select.profileId,
    );
    if (resolved.kind === "refused") {
        return {
            kind: "refused",
            result:
                resolved.reason === "missingProfile"
                    ? language.errors.modelProfileMissing(model)
                    : resolved.reason === "missingNamedProfile"
                      ? language.errors.modelProfileNamedMissing
                      : language.errors.modelProfileRequired(resolved.modelId!),
        };
    }
    const profile = resolved.kind === "profile" ? resolved.profile : undefined;
    const db = { ...ctx.db, aiModel: resolved.modelId };
    forwardProfileRoots(db, profile);
    // The prompt preset's context size override is the main slot's only: a named profile, the sub
    // and auxiliary slots (even on the main profile), and another static model keep their own.
    if (
        model === "model" &&
        select.profileId === undefined &&
        profile !== undefined &&
        profile.id === ctx.db.modelPreset.mainSlot.profileId
    ) {
        db.maxContext = maxContextOverrideOf(ctx.db as unknown as Record<string, unknown>) ?? db.maxContext;
    }
    const aiModel = resolved.modelId;
    // A copy: adapters change its format, internal id, or flags, including a captured plugin model's.
    const modelInfo = structuredClone(ctx.getModelInfo(aiModel, db));
    applyReverseProxyOverride(aiModel, modelInfo, db);
    return { kind: "resolved", db, profile, aiModel, modelInfo };
}

/**
 * The model a job's own request (`LlmRequests.runInJob`) would dispatch to for `model`, resolved
 * without a request: the job's request settings (`JobScope.request.db`) with the lookup `runInJob`
 * builds (no extra models, `pluginmodel:::` forced to Plugin). `modelInfo.format` tells whether the
 * request calls the job's tab (`LLMFormat.Plugin`) or runs on the server (`LLMFormat.WebLLM` too).
 */
export function resolveJobRequestModel(
    db: RequestDb,
    model: ModelModeExtended,
    select: { staticModel?: string; profileId?: string } = {},
): ResolvedRequestModel {
    return resolveRequestModel({ db, getModelInfo: requestModelLookup(db, () => []) }, model, select);
}

/** Whether a model profile resolves to a server-capable (non-Plugin, non-WebLLM) model for fallback use. */
export function isServerFallbackEligibleProfile(
    db: Pick<RequestDb, "customModels" | "pluginModels">,
    profile: ModelProfile,
): boolean {
    const info = structuredClone(
        resolveModelInfo(profile.modelId, {
            customModels: db.customModels,
            pluginModels: db.pluginModels,
            enableCustomFlags: profile.enableCustomFlags,
            customFlags: profile.customFlags,
        }),
    );
    applyReverseProxyOverride(profile.modelId, info, profile);
    return !isBrowserOnlyFallbackModel(profile.modelId, info.format);
}

/**
 * The server-capable fallback profile id for a request on `model`, or `undefined` when none applies
 * (`model` mode, `staticModel`, explicit `{ none: true }`, same profile as primary, deleted, or Plugin/WebLLM).
 */
export function resolveServerFallbackProfileId(
    db: Pick<RequestDb, "modelPreset" | "modelProfiles" | "customModels" | "pluginModels">,
    model: ModelModeExtended,
    select: { staticModel?: string; profileId?: string } = {},
): string | undefined {
    const resolved = resolveFallbackProfile(db.modelPreset, db.modelProfiles, model, {
        staticModel: select.staticModel,
        primaryProfileId: select.profileId,
        isEligible: (profile) => isServerFallbackEligibleProfile(db, profile),
    });
    return resolved.kind === "profile" ? resolved.profile.id : undefined;
}

/**
 * Whether a request with this resolved format and model id goes to the Claude Messages adapter
 * (`server/src/llm/anthropic.ts` `requestClaude`): the Anthropic, AnthropicLegacy, AWSBedrockClaude, and
 * NanoGPTMessages formats, and Ollama Cloud delegating to Claude Messages (`ollamaRequestFormat`).
 * `requestChatDataMain` keeps leading system messages for it, and `assumedCacheTtlMs` applies the 1-hour
 * cache switch to it.
 */
export function usesClaudeMessages(
    format: LLMFormat,
    aiModel: string,
    ollamaRequestFormat: LLMFormat | undefined,
): boolean {
    return (
        [LLMFormat.Anthropic, LLMFormat.AnthropicLegacy, LLMFormat.AWSBedrockClaude, LLMFormat.NanoGPTMessages].some(
            (claudeFormat) => claudeFormat === format,
        ) ||
        (format === LLMFormat.Ollama && aiModel === "ollama-cloud" && ollamaRequestFormat === LLMFormat.Anthropic)
    );
}

/** The assumed provider cache lifetime when the connection sets none: 5 minutes. */
const DEFAULT_ASSUMED_CACHE_MS = 5 * 60 * 1000;
/** The assumed lifetime for the Claude Messages adapter with `claude1HourCaching` on, which marks `ttl: "1h"`. */
const CLAUDE_HOUR_ASSUMED_CACHE_MS = 60 * 60 * 1000;

/**
 * How long the app assumes the provider keeps the main slot's prompt cache, in ms, counted from the start of a
 * request: the main connection's `assumedCacheMinutes` (above 0: those minutes; 0: 0 ms, meaning time never counts
 * as expiry). A missing, negative, or non-finite value means 5 minutes, or 60 minutes when the main model uses the
 * Claude Messages adapter (`usesClaudeMessages`) with `claude1HourCaching` on; a refused resolution means 5 minutes.
 * The app's own estimates read it (Structured Memory's cache expiry estimate); no provider request does.
 */
export function assumedCacheTtlMs(db: RequestDb): number {
    const resolved = resolveJobRequestModel(db, "model");
    if (resolved.kind === "refused") {
        return DEFAULT_ASSUMED_CACHE_MS;
    }
    const minutes = resolved.profile?.assumedCacheMinutes;
    if (typeof minutes === "number" && Number.isFinite(minutes) && minutes >= 0) {
        return minutes * 60 * 1000;
    }
    return resolved.db.claude1HourCaching &&
        usesClaudeMessages(resolved.modelInfo.format, resolved.aiModel, resolved.db.ollamaRequestFormat)
        ? CLAUDE_HOUR_ASSUMED_CACHE_MS
        : DEFAULT_ASSUMED_CACHE_MS;
}

/**
 * The compaction policy in effect for the job's `dynamic` section: `base`, the chat's own
 * (`chatDynamicCompactionPolicy`), under what the main slot's connection sets itself. It is read from the
 * connection on every send, so a chat whose main model changes follows the new connection at once. A
 * refused resolution leaves `base`. How long the cache is assumed to live stays `assumedCacheTtlMs`.
 */
export function mainDynamicCompactionPolicy(db: RequestDb, base: DynamicCompactionPolicy): DynamicCompactionPolicy {
    const resolved = resolveJobRequestModel(db, "model");
    return resolveDynamicCompactionPolicy(
        base,
        resolved.kind === "resolved" ? resolved.profile?.dynamicCompaction : undefined,
    );
}

/**
 * `requestChatDataMain` on the server: shared slot resolution, a request-local profile overlay,
 * argument defaults, reverse-proxy/custom-model overrides, `reformater`, then the format's function.
 * The prompt is cloned per attempt and the request interception rules of the request's mode
 * (`db.requestInterceptions`, `shared/llm/interception.ts`) are inserted into the clone, so
 * `reformater` and the adapters treat an inserted message as any other and a retry holds one copy.
 * Missing or required profiles refuse before dispatch; the job's captured settings stay unchanged.
 * `Plugin` (a plugin provider model) is called in the job's tab through `ctx.pluginProvider`, and
 * `WebLLM` (a local Transformers.js model) runs on the server (`ctx.localGeneration`): both for a
 * job's request only; a tab runs them itself and its transport never sends them. Dynamic provider
 * models resolve from their ids through the shared catalogue.
 *
 * The named key (`server/src/llm/credentials.ts` `resolveCredential`) is resolved before `reformater` and dispatch: a
 * refusal fails with `noRetry`, a bound Vertex account populates `vertexCredential`, and any other bound key replaces
 * `arg.key`, which the adapters prefer over the flat default.
 *
 * Dispatch is by the resolved `LLMFormat`: OpenAICompatible/Mistral/NanoGPT use `requestOpenAI`;
 * OpenAIResponseAPI/NanoGPTResponses use `requestOpenAIResponseAPI`; OpenAILegacyInstruct/NanoGPTLegacy use
 * `requestOpenAILegacyInstruct` (all in `server/src/llm/openAI/requests.ts`). Anthropic/AnthropicLegacy/AWSBedrockClaude/
 * NanoGPTMessages use `server/src/llm/anthropic.ts` `requestClaude`; GoogleCloud/VertexAIGemini use
 * `server/src/llm/google.ts` `requestGoogleCloudVertex`. NovelAI, OobaLegacy, Ooba, Kobold, NovelList, Ollama, Cohere,
 * Horde, Echo, WebLLM, and Plugin use this module's corresponding functions. An unhandled format returns the
 * `server/src/llm/messages.ts` unknown-model failure.
 */
export async function requestChatDataMain(
    arg: RequestArgs & { tools?: ToolDescriptor[] },
    model: ModelModeExtended,
    ctx: RequestContext,
): Promise<requestDataResponse> {
    const resolved = resolveRequestModel(ctx, model, arg);
    if (resolved.kind === "refused") {
        return withNoFallback({ type: "fail", result: resolved.result, noRetry: true });
    }
    const { db, profile, aiModel } = resolved;
    const tools = ctx.tools;
    const offeredNames = new Set(arg.tools?.map((tool) => tool.name));
    ctx = {
        ...ctx,
        db,
        tools: {
            ...tools,
            call: async (name, args) => {
                if (!offeredNames.has(name)) {
                    return [{ type: "text", text: `Tool ${name} not found on any MCP` }];
                }
                return tools.call(name, args);
            },
        },
    };
    const targ: RequestDataArgumentExtended = {
        ...arg,
        ctx,
        aiModel,
        acceptsStream: !!(arg.useStreaming || arg.forceStreaming),
        modelInfo: resolved.modelInfo,
        mode: model,
    };
    targ.saveSignatures = model === "model" && db.saveSignatures === true;

    // On the format dispatch calls (a reverse proxy's `customAPIFormat` included).
    if (
        (targ.modelInfo.format === LLMFormat.Plugin && !ctx.pluginProvider) ||
        (targ.modelInfo.format === LLMFormat.WebLLM && !ctx.localGeneration)
    ) {
        return withNoFallback({
            type: "fail",
            result: `${targ.modelInfo.name} runs in the browser, not on the server.`,
            noRetry: true,
        });
    }

    // Role merging appends media and thoughts. Isolate the mutable fields for this attempt while
    // sharing immutable strings, including the inlay payloads, with the outer retry loop.
    // A file that is an address, which a plugin's replacer can add, is left out (`isFileAddress`).
    const prompt = arg.formated.map((message) => {
        const copy = { ...message };
        if (Array.isArray(message.multimodals))
            copy.multimodals = message.multimodals
                .map((media) => ({ ...media }))
                .filter((media) => !isFileAddress(media));
        if (Array.isArray(message.thoughts)) copy.thoughts = message.thoughts.slice();
        if (Array.isArray(message.attr)) copy.attr = message.attr.slice();
        return copy;
    });
    const intercepted = applyRequestInterceptions(prompt, db.requestInterceptions, model);
    targ.formated = intercepted.formated;
    targ.maxTokens = arg.maxTokens ?? db.maxResponse;
    targ.bias = arg.bias;
    targ.useStreaming = arg.forceStreaming ? true : db.useStreaming && arg.useStreaming;
    targ.continue = arg.continue ?? false;
    targ.biasString = arg.biasString ?? [];
    targ.multiGen = db.genTime > 1 && targ.aiModel.startsWith("gpt") && !arg.continue && !arg.noMultiGen;
    targ.abortSignal = ctx.signal;
    targ.mode = model;
    targ.extractJson = arg.extractJson ?? db.extractJson;
    if (targ.aiModel === "reverse_proxy") {
        targ.customURL = db.forceReplaceUrl;
    }
    if (targ.aiModel.startsWith("xcustom:::")) {
        const found = db.customModels.find((m) => m.id === targ.aiModel);
        if (!found) {
            return withNoFallback({
                type: "fail",
                result: language.errors.unknownModel,
                noRetry: true,
            });
        }
        const trimmedUrl = typeof found.url === "string" ? found.url.trim() : "";
        const formatNeedsUrl =
            targ.modelInfo.format !== LLMFormat.Echo &&
            targ.modelInfo.format !== LLMFormat.WebLLM &&
            targ.modelInfo.format !== LLMFormat.Plugin;
        if (formatNeedsUrl && !trimmedUrl) {
            return withNoFallback({
                type: "fail",
                result: language.errors.customModelUrlMissing,
                noRetry: true,
            });
        }
        targ.customURL = trimmedUrl || undefined;
    }

    // The request history's model, with its final format.
    ctx.describe?.({
        modelId: aiModel,
        profileId: profile?.id ?? null,
        profileName: profile?.name ?? null,
        provider: formatName(targ.modelInfo.format),
        ...(intercepted.applied > 0 ? { interceptions: intercepted.applied } : {}),
    });

    const credential = resolveCredential(db, targ.aiModel, targ.modelInfo, profile);
    switch (credential.kind) {
        case "refused":
            return withNoFallback({ type: "fail", result: credential.message, noRetry: true });
        case "key":
            targ.key = credential.key;
            break;
        case "vertex":
            targ.vertexCredential = {
                clientEmail: credential.clientEmail,
                privateKey: credential.privateKey,
                ...(credential.projectId !== undefined ? { projectId: credential.projectId } : {}),
            };
            break;
        case "default":
            break;
    }
    const format = targ.modelInfo.format;
    const otherAddress = hasOtherCustomAPI(db, targ.aiModel);
    // A header that can be meant for no Custom API was typed to take the place of the provider's default key.
    const ownKey =
        credential.kind === "key"
            ? credential.key
            : credential.kind === "vertex"
              ? credential.privateKey
              : otherAddress && defaultKeyOf(db, targ.aiModel, targ.modelInfo);
    if (ownKey) {
        const onlyAddress = targ.aiModel === "reverse_proxy" && !otherAddress;
        const keyHeader = usesClaudeMessages(format, targ.aiModel, db.ollamaRequestFormat)
            ? "x-api-key"
            : format === LLMFormat.GoogleCloud
              ? "x-goog-api-key"
              : "authorization";
        db.additionalParams = withoutOtherKeys(db.additionalParams ?? [], ownKey, onlyAddress ? keyHeader : undefined);
    }

    // Cohere needs the original roles to find the actual user turn and build its preamble and history.
    if (format === LLMFormat.Cohere) {
        return requestCohere(targ);
    }

    const claudeMessages = usesClaudeMessages(format, targ.aiModel, db.ollamaRequestFormat);
    targ.formated = reformater(targ.formated, targ.modelInfo, db, { preserveLeadingSystemMessages: claudeMessages });

    // OpenAI adapters check the caller's turn before any end rule or role merge can hide a media-only send.
    switch (format) {
        case LLMFormat.OpenAICompatible:
        case LLMFormat.Mistral:
        case LLMFormat.NanoGPT:
            return requestOpenAI(targ, arg.formated);
        case LLMFormat.OpenAIResponseAPI:
        case LLMFormat.NanoGPTResponses:
            return requestOpenAIResponseAPI(targ, arg.formated);
        case LLMFormat.NanoGPTMessages:
            return requestClaude(targ);
        case LLMFormat.NanoGPTLegacy:
            return requestOpenAILegacyInstruct(targ);
        case LLMFormat.OpenAILegacyInstruct:
            return requestOpenAILegacyInstruct(targ);
        case LLMFormat.NovelAI:
            return requestNovelAI(targ);
        case LLMFormat.OobaLegacy:
            return requestOobaLegacy(targ);
        case LLMFormat.Ooba:
            return requestOoba(targ);
        case LLMFormat.VertexAIGemini:
        case LLMFormat.GoogleCloud:
            return requestGoogleCloudVertex(targ);
        case LLMFormat.Kobold:
            return requestKobold(targ);
        case LLMFormat.NovelList:
            return requestNovelList(targ);
        case LLMFormat.Ollama:
            return requestOllama(targ, arg.formated);
        case LLMFormat.Anthropic:
        case LLMFormat.AnthropicLegacy:
        case LLMFormat.AWSBedrockClaude:
            return requestClaude(targ);
        case LLMFormat.Horde:
            return requestHorde(targ);
        case LLMFormat.Echo:
            return requestEcho(targ);
        case LLMFormat.WebLLM:
            return requestWebLLM(targ);
        case LLMFormat.Plugin:
            return requestPlugin(targ);
    }

    return {
        type: "fail",
        result: language.errors.unknownModel,
    };
}

/**
 * The client's `requestPlugin`: a plugin provider (`pluginmodel:::<name>`, or the legacy `custom`
 * model with `currentPluginProvider`), called in the job's tab with the prompt and the seven
 * parameters applied from the job's settings. The provider's stream arrives as cumulative text.
 */
async function requestPlugin(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const db = arg.ctx.db;
    const isV3Model = arg.aiModel.startsWith("pluginmodel:::");
    const responseModel = isV3Model ? arg.aiModel : "custom";
    const model = isV3Model ? arg.aiModel.replace("pluginmodel:::", "") : db.currentPluginProvider;
    try {
        const formated = arg.formated;
        const maxTokens = arg.maxTokens;

        if (arg.previewBody) {
            return {
                type: "success",
                result: JSON.stringify({
                    error: "Plugin is not supported in preview mode",
                }),
            };
        }

        const d = await arg.ctx.pluginProvider!(
            model,
            applyParameters(
                {
                    // A provider gets the cache points as before; the hints for this server's own adapters stay here.
                    prompt_chat: formated.map(({ cacheBlock: _block, cacheYield: _yield, ...chat }) => chat),
                    mode: arg.mode,
                    bias: [],
                    max_tokens: maxTokens,
                },
                [
                    "frequency_penalty",
                    "min_p",
                    "presence_penalty",
                    "repetition_penalty",
                    "top_k",
                    "top_p",
                    "temperature",
                ],
                {},
                {
                    modelId: arg.aiModel,
                },
                db,
            ),
        );

        if ("none" in d) {
            return {
                type: "fail",
                result: language.errors.unknownModel,
                model: responseModel,
            };
        } else if ("stream" in d) {
            return {
                type: "streaming",
                result: d.stream,
                model: responseModel,
            };
        } else if (!d.success) {
            return {
                type: "fail",
                result: d.content,
                model: responseModel,
            };
        } else {
            return {
                type: "success",
                result: d.content ?? "",
                model: responseModel,
            };
        }
    } catch (error) {
        if (arg.ctx.signal.aborted) {
            throw error;
        }
        return {
            type: "fail",
            result: `Plugin Error from ${model}: ` + (error instanceof Error ? error.message : JSON.stringify(error)),
            model: responseModel,
        };
    }
}

/**
 * The client's `requestWebLLM`: a Transformers.js text-generation model (`hf:::<model>`), run by the
 * server's local model process. The generated text is the pipeline's (the prompt included), trimmed
 * by `unstringlizeChat` with the selected character's name, as on the client.
 */
async function requestWebLLM(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const formated = arg.formated;
    const db = arg.ctx.db;
    const aiModel = arg.aiModel;
    const maxTokens = arg.maxTokens;
    // Resolved internal ids carry proxy request models and custom internal ids; catalogue entries
    // default to hf::: ids. Fall back to the id suffix if unresolved, then strip a leading hf:::.
    const realModel = (arg.modelInfo.internalID || aiModel.split(":::")[1])?.replace(/^hf:::/, "");
    const prompt = applyChatTemplate(formated, arg.ctx);

    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                error: "Preview body is not supported for WebLLM",
            }),
        };
    }
    const transformersParams = {
        ...applyParameters({}, ["temperature"], {}, { modelId: aiModel, overrides: arg }, db),
        max_new_tokens: maxTokens,
        top_k: db.ooba.top_k,
        top_p: db.ooba.top_p,
        repetition_penalty: db.ooba.repetition_penalty,
        typical_p: db.ooba.typical_p,
    } as Record<string, unknown>;

    const finalParams = applyAdditionalParameters(transformersParams, {}, getAdditionalParameters(db, arg.aiModel));

    let generated: string;
    try {
        generated = await arg.ctx.localGeneration!(prompt, realModel, finalParams);
        arg.ctx.firstByte?.mark();
    } catch (error) {
        if (arg.ctx.signal.aborted) {
            throw error;
        }
        const refusal = localModelRefusal(error);
        if (refusal) {
            return {
                type: "fail",
                result: refusal.message,
                noRetry: true,
                localModelRefusal: { status: refusal.status, reason: refusal.reason },
            };
        }
        return {
            type: "fail",
            result: `${error}`,
        };
    }
    return {
        type: "success",
        result: unstringlizeChat(generated ?? "", formated, arg.ctx, arg.ctx.selectedCharacterName ?? ""),
    };
}

function parseUrl(raw: string): URL | null {
    try {
        return new URL(raw);
    } catch {
        return null;
    }
}

function resolveHordeUrls(customURL?: string): { submitUrl: string; statusBaseUrl: string } | null {
    if (!customURL) {
        return {
            submitUrl: "https://stablehorde.net/api/v2/generate/text/async",
            statusBaseUrl: "https://stablehorde.net/api/v2/generate/text/status/",
        };
    }
    const parsed = parseUrl(customURL);
    if (!parsed) {
        return null;
    }
    const trimmedPath = parsed.pathname.replace(/\/+$/, "");
    if (trimmedPath.endsWith("/async")) {
        return {
            submitUrl: parsed.toString(),
            statusBaseUrl: new URL(trimmedPath.slice(0, -"/async".length) + "/status/", parsed.origin).toString(),
        };
    }
    if (trimmedPath.endsWith("/generate/text")) {
        return {
            submitUrl: new URL(trimmedPath + "/async", parsed.origin).toString(),
            statusBaseUrl: new URL(trimmedPath + "/status/", parsed.origin).toString(),
        };
    }
    if (trimmedPath.endsWith("/api/v2")) {
        return {
            submitUrl: new URL(trimmedPath + "/generate/text/async", parsed.origin).toString(),
            statusBaseUrl: new URL(trimmedPath + "/generate/text/status/", parsed.origin).toString(),
        };
    }
    return {
        submitUrl: new URL(trimmedPath + "/api/v2/generate/text/async", parsed.origin).toString(),
        statusBaseUrl: new URL(trimmedPath + "/api/v2/generate/text/status/", parsed.origin).toString(),
    };
}

async function requestNovelAI(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const formated = arg.formated;
    const db = arg.ctx.db;
    const aiModel = arg.aiModel;
    const maxTokens = arg.maxTokens;
    const biasString = arg.biasString;
    const prompt = stringlizeNAIChat(formated, arg.ctx.selectedCharacterName ?? "", arg.continue ?? false, arg.ctx);
    const abortSignal = arg.abortSignal;
    let logit_bias_exp: {
        sequence: number[];
        bias: number;
        ensure_sequence_finish: false;
        generate_once: true;
    }[] = [];

    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                error: "This model is not supported in preview mode",
            }),
        };
    }

    for (let i = 0; i < biasString!.length; i++) {
        const bia = biasString![i];
        const tokens = Array.from(await arg.ctx.tokenizeNum(bia[0]));

        const tokensInNumberArray: number[] = [];

        for (const token of tokens) {
            tokensInNumberArray.push(token);
        }
        logit_bias_exp.push({
            sequence: tokensInNumberArray,
            bias: bia[1],
            ensure_sequence_finish: false,
            generate_once: true,
        });
    }

    let prefix = "vanilla";

    if (db.NAIadventure) {
        prefix = "theme_textadventure";
    }

    const gen = db.NAIsettings;
    const payload = {
        ...applyParameters({}, ["temperature"], {}, { modelId: aiModel, overrides: arg }, db),
        max_length: maxTokens,
        min_length: 1,
        top_k: gen.topK,
        top_p: gen.topP,
        top_a: gen.topA,
        tail_free_sampling: gen.tailFreeSampling,
        repetition_penalty: gen.repetitionPenalty,
        repetition_penalty_range: gen.repetitionPenaltyRange,
        repetition_penalty_slope: gen.repetitionPenaltySlope,
        repetition_penalty_frequency: gen.frequencyPenalty,
        repetition_penalty_presence: gen.presencePenalty,
        generate_until_sentence: true,
        use_cache: false,
        use_string: true,
        return_full_text: false,
        prefix: prefix,
        order: [6, 2, 3, 0, 4, 1, 5, 8],
        typical_p: gen.typicalp,
        repetition_penalty_whitelist: [
            49256, 49264, 49231, 49230, 49287, 85, 49255, 49399, 49262, 336, 333, 432, 363, 468, 492, 745, 401, 426,
            623, 794, 1096, 2919, 2072, 7379, 1259, 2110, 620, 526, 487, 16562, 603, 805, 761, 2681, 942, 8917, 653,
            3513, 506, 5301, 562, 5010, 614, 10942, 539, 2976, 462, 5189, 567, 2032, 123, 124, 125, 126, 127, 128, 129,
            130, 131, 132, 588, 803, 1040, 49209, 4, 5, 6, 7, 8, 9, 10, 11, 12,
        ],
        stop_sequences: [[49287], [49405]],
        bad_words_ids: NovelAIBadWordIds,
        logit_bias_exp: logit_bias_exp,
        mirostat_lr: gen.mirostat_lr ?? 1,
        mirostat_tau: gen.mirostat_tau ?? 0,
        cfg_scale: gen.cfg_scale ?? 1,
        cfg_uc: "",
    };

    let body = {
        input: prompt,
        model:
            aiModel.startsWith("xcustom:::") && arg.modelInfo.internalID
                ? arg.modelInfo.internalID
                : aiModel === "novelai_kayra"
                  ? "kayra-v1"
                  : "clio-v1",
        parameters: payload,
    };

    let headers = {
        Authorization: "Bearer " + (arg.key ?? defaultCredentialKey(aiModel, db.novelai.token)),
    };

    body = applyAdditionalParameters(body, headers, getAdditionalParameters(arg.ctx.db, aiModel));

    const requestURL =
        arg.customURL ||
        (aiModel === "novelai_kayra" ? "https://text.novelai.net/ai/generate" : "https://api.novelai.net/ai/generate");
    const da = await arg.ctx.transport.fetchBuffered(requestURL, {
        body: body,
        headers: headers,
        abortSignal,
        chatId: arg.chatId,
    });

    if (!da.ok || !da.data.output) {
        return {
            type: "fail",
            result: language.errors.httpError + `${JSON.stringify(da.data)}`,
        };
    }
    return {
        type: "success",
        result: unstringlizeChat(da.data.output, formated, arg.ctx, arg.ctx.selectedCharacterName ?? ""),
    };
}

async function requestOobaLegacy(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const formated = arg.formated;
    const db = arg.ctx.db;
    const aiModel = arg.aiModel;
    const maxTokens = arg.maxTokens;
    if (!isOutputTokenCap(maxTokens)) return invalidOutputTokenCap;
    const useStreaming = arg.useStreaming;
    const abortSignal = arg.abortSignal;
    let streamUrl = arg.customURL
        ? arg.customURL
              .replace(/^http:/i, "ws:")
              .replace(/^https:/i, "wss:")
              .replace(/\/api.*/, "/api/v1/stream")
        : db.textgenWebUIStreamURL.replace(/\/api.*/, "/api/v1/stream");
    let blockingUrl = arg.customURL || db.textgenWebUIBlockingURL.replace(/\/api.*/, "/api/v1/generate");
    let bodyTemplate: { [key: string]: any } = {};
    const prompt = applyChatTemplate(formated, arg.ctx);
    let stopStrings = getStopStrings(arg.ctx);
    if (db.localStopStrings) {
        stopStrings = await parseStopStrings(arg, db.localStopStrings);
    }

    bodyTemplate = {
        max_new_tokens: maxTokens,
        do_sample: db.ooba.do_sample,
        ...applyParameters({}, ["temperature", "top_p"], { top_p: "topP" }, { modelId: aiModel }, db),
        top_p: db.ooba.top_p,
        typical_p: db.ooba.typical_p,
        repetition_penalty: db.ooba.repetition_penalty,
        encoder_repetition_penalty: db.ooba.encoder_repetition_penalty,
        top_k: db.ooba.top_k,
        min_length: db.ooba.min_length,
        no_repeat_ngram_size: db.ooba.no_repeat_ngram_size,
        num_beams: db.ooba.num_beams,
        penalty_alpha: db.ooba.penalty_alpha,
        length_penalty: db.ooba.length_penalty,
        early_stopping: false,
        truncation_length: db.maxContext,
        ban_eos_token: db.ooba.ban_eos_token,
        stopping_strings: stopStrings,
        seed: -1,
        add_bos_token: db.ooba.add_bos_token,
        prompt: prompt,
    };

    let headers: Record<string, string> =
        aiModel === "textgen_webui"
            ? {}
            : {
                  "X-API-KEY": arg.key ?? defaultCredentialKey(aiModel, db.mancerHeader),
              };

    bodyTemplate = applyAdditionalParameters(bodyTemplate, headers, getAdditionalParameters(arg.ctx.db, aiModel));
    enforceOutputTokenCap(bodyTemplate, "max_new_tokens", maxTokens);

    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                url: blockingUrl,
                body: bodyTemplate,
                headers: headers,
            }),
        };
    }

    if (useStreaming) {
        if (abortSignal?.aborted) {
            return { type: "fail", result: "Aborted" };
        }
        const oobaboogaSocket = new WebSocket(streamUrl);
        const statusCode = await new Promise((resolve) => {
            oobaboogaSocket.onopen = () => resolve(0);
            oobaboogaSocket.onerror = () => resolve(1001);
            oobaboogaSocket.onclose = ({ code }) => resolve(code);
            // The client waits for the handshake whatever the signal does; here an ended request
            // stops waiting.
            abortSignal?.addEventListener("abort", () => resolve(1000), { once: true });
        });
        if (abortSignal?.aborted || statusCode !== 0) {
            oobaboogaSocket.close();
            return {
                type: "fail",
                result: abortSignal?.reason || `WebSocket connection failed to '${streamUrl}' failed!`,
            };
        }

        // One terminal for the socket and the stream. In the browser a bad frame or an
        // unexpected close only logged and left the stream open; here a throw in a socket handler
        // would end the server process, so a bad frame or a close before `stream_end` errors the
        // stream, and nothing is handled after the end.
        let ended = false;
        let streamController: ReadableStreamDefaultController<any> | null = null;
        const end = (error?: Error) => {
            if (ended) {
                return;
            }
            ended = true;
            const ignore = () => {};
            oobaboogaSocket.onmessage = ignore;
            oobaboogaSocket.onerror = ignore;
            oobaboogaSocket.onclose = ignore;
            try {
                oobaboogaSocket.close();
            } catch {}
            try {
                if (error) {
                    streamController?.error(error);
                } else {
                    streamController?.close();
                }
            } catch {}
        };
        const stream = new ReadableStream({
            start(controller) {
                streamController = controller;
                let readed = "";
                oobaboogaSocket.onmessage = (event) => {
                    if (ended) {
                        return;
                    }
                    try {
                        arg.ctx.firstByte?.mark();
                        const json = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
                        if (json.event === "stream_end") {
                            end();
                            return;
                        }
                        if (json.event !== "text_stream") return;
                        readed += json.text;
                        controller.enqueue(readed);
                    } catch (error) {
                        end(error instanceof Error ? error : new Error(String(error)));
                    }
                };
                try {
                    oobaboogaSocket.send(JSON.stringify(bodyTemplate));
                } catch (error) {
                    end(error instanceof Error ? error : new Error(String(error)));
                }
            },
            cancel() {
                end();
            },
        });
        oobaboogaSocket.onerror = () => end(new Error(`The WebSocket to '${streamUrl}' failed`));
        oobaboogaSocket.onclose = () =>
            end(new Error(`The WebSocket to '${streamUrl}' closed before the stream ended`));
        abortSignal?.addEventListener("abort", () => end(new Error("Aborted")), { once: true });

        return {
            type: "streaming",
            result: stream,
        };
    }

    const res = await arg.ctx.transport.fetchBuffered(blockingUrl, {
        body: bodyTemplate,
        headers: headers,
        abortSignal,
        chatId: arg.chatId,
    });

    const dat = res.data as any;
    if (res.ok) {
        try {
            let result: string = dat.results[0].text ?? "";

            return {
                type: "success",
                result: unstringlizeChat(result, formated, arg.ctx, arg.ctx.selectedCharacterName ?? ""),
            };
        } catch (error) {
            return {
                type: "fail",
                result: language.errors.httpError + `${error}`,
            };
        }
    } else {
        return {
            type: "fail",
            result: language.errors.httpError + `${JSON.stringify(res.data)}`,
        };
    }
}

async function requestOoba(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const formated = arg.formated;
    const db = arg.ctx.db;
    const aiModel = arg.aiModel;
    const maxTokens = arg.maxTokens;
    const prompt = applyChatTemplate(formated, arg.ctx);
    let stopStrings = getStopStrings(arg.ctx);
    if (db.localStopStrings) {
        stopStrings = await parseStopStrings(arg, db.localStopStrings);
    }
    let bodyTemplate: Record<string, any> = {
        prompt: prompt,
        ...applyParameters(
            {},
            ["temperature", "presence_penalty", "frequency_penalty", "top_p"],
            {},
            { modelId: aiModel, overrides: arg },
            db,
        ),
        logit_bias: {},
        max_tokens: maxTokens,
        stop: stopStrings,
    };

    let url: URL;
    if (arg.customURL) {
        const parsed = parseUrl(arg.customURL);
        if (!parsed) {
            return withNoFallback({
                type: "fail",
                result: language.errors.customModelUrlInvalid(arg.customURL),
                noRetry: true,
            });
        }
        url = parsed;
        if (url.pathname.length < 2) {
            url.pathname = "/v1/completions";
        }
    } else {
        url = new URL(db.textgenWebUIBlockingURL);
        url.pathname = "/v1/completions";
    }
    const urlStr = url.toString();

    const OobaBodyTemplate = db.reverseProxyOobaArgs as Record<string, any>;
    const keys = Object.keys(OobaBodyTemplate);
    for (const key of keys) {
        if (OobaBodyTemplate[key] !== undefined && OobaBodyTemplate[key] !== null && OobaParams.includes(key)) {
            bodyTemplate[key] = OobaBodyTemplate[key];
        } else if (bodyTemplate[key]) {
            delete bodyTemplate[key];
        }
    }

    let headers: Record<string, string> = {};
    bodyTemplate = applyAdditionalParameters(bodyTemplate, headers, getAdditionalParameters(arg.ctx.db, aiModel));

    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                url: urlStr,
                body: bodyTemplate,
                headers: headers,
            }),
        };
    }

    const response = await arg.ctx.transport.fetchBuffered(urlStr, {
        body: bodyTemplate,
        headers: headers,
        chatId: arg.chatId,
        abortSignal: arg.abortSignal,
    });

    if (!response.ok) {
        return {
            type: "fail",
            result: language.errors.httpError + `${JSON.stringify(response.data)}`,
        };
    }
    const text: string = response.data.choices[0].text ?? "";
    return {
        type: "success",
        result: text.replace(/##\n/g, ""),
        ...answerEnd(response.data.choices[0].finish_reason, response.data, bodyTemplate.max_tokens),
    };
}

async function requestEcho(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const db = arg.ctx.db;
    const delay = db.echoDelay ?? 0;
    const message = db.echoMessage ?? "Echo Message";

    if (delay > 0) {
        await sleep(delay * 1000, arg.abortSignal);
    }
    if (arg.abortSignal?.aborted) return withNoFallback({ type: "fail", result: "Aborted", noRetry: true });

    return {
        type: "success",
        result: message,
    };
}

async function requestKobold(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const formated = arg.formated;
    const db = arg.ctx.db;
    const maxTokens = arg.maxTokens;
    const abortSignal = arg.abortSignal;

    const prompt = applyChatTemplate(formated, arg.ctx);
    let url: URL;
    if (arg.customURL) {
        const parsed = parseUrl(arg.customURL);
        if (!parsed) {
            return withNoFallback({
                type: "fail",
                result: language.errors.customModelUrlInvalid(arg.customURL),
                noRetry: true,
            });
        }
        url = parsed;
    } else {
        url = new URL(db.koboldURL);
    }
    if (url.pathname.length < 3) {
        url.pathname = "api/v1/generate";
    }

    let body = applyParameters(
        {
            prompt: prompt,
            max_length: maxTokens,
            max_context_length: db.maxContext,
            n: 1,
        },
        ["temperature", "top_p", "repetition_penalty", "top_k", "top_a"],
        {
            repetition_penalty: "rep_pen",
        },
        {
            modelId: arg.aiModel,
        },
        arg.ctx.db,
    ) as KoboldGenerationInputSchema;

    let headers: Record<string, string> = {
        "content-type": "application/json",
    };

    body = applyAdditionalParameters(
        body,
        headers,
        getAdditionalParameters(arg.ctx.db, arg.aiModel),
    ) as KoboldGenerationInputSchema;

    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                url: url.toString(),
                body: body,
                headers: headers,
            }),
        };
    }

    const da = await arg.ctx.transport.fetchBuffered(url.toString(), {
        method: "POST",
        body: body,
        headers: headers,
        abortSignal,
        chatId: arg.chatId,
    });

    if (!da.ok) {
        return {
            type: "fail",
            result: typeof da.data === "string" ? da.data : JSON.stringify(da.data),
            noRetry: true,
        };
    }

    const data = da.data;
    return {
        type: "success",
        result: data.results[0].text,
        // KoboldCpp names it. KoboldAI does not.
        ...answerEnd(data.results[0].finish_reason),
    };
}

async function requestNovelList(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const formated = arg.formated;
    const db = arg.ctx.db;
    const maxTokens = arg.maxTokens;
    const biasString = arg.biasString;
    const aiModel = arg.aiModel;
    const auth_key = arg.key ?? defaultCredentialKey(aiModel, db.novellistAPI);
    const api_server_url = "https://api.tringpt.com/";
    const logit_bias: string[] = [];
    const logit_bias_values: string[] = [];
    for (let i = 0; i < biasString!.length; i++) {
        const bia = biasString![i];
        logit_bias.push(bia[0]);
        logit_bias_values.push(bia[1].toString());
    }

    let headers: Record<string, string> = {
        Authorization: `Bearer ${auth_key}`,
        "Content-Type": "application/json",
    };

    let send_body: Record<string, any> = {
        text: stringlizeAINChat(formated, arg.ctx.selectedCharacterName ?? "", arg.continue ?? false, arg.ctx),
        length: maxTokens,
        ...applyParameters({}, ["temperature"], {}, { modelId: aiModel, overrides: arg }, db),
        top_p: db.ainconfig.top_p,
        top_k: db.ainconfig.top_k,
        rep_pen: db.ainconfig.rep_pen,
        top_a: db.ainconfig.top_a,
        rep_pen_slope: db.ainconfig.rep_pen_slope,
        rep_pen_range: db.ainconfig.rep_pen_range,
        typical_p: db.ainconfig.typical_p,
        badwords: db.ainconfig.badwords,
        model: aiModel === "novellist_damsel" ? "damsel" : "supertrin",
        stoptokens: ["「"].join("<<|>>") + db.ainconfig.stoptokens,
        logit_bias: logit_bias.length > 0 ? logit_bias.join("<<|>>") : undefined,
        logit_bias_values: logit_bias_values.length > 0 ? logit_bias_values.join("|") : undefined,
    };

    send_body = applyAdditionalParameters(send_body, headers, getAdditionalParameters(arg.ctx.db, arg.aiModel));

    const requestURL = arg.customURL || api_server_url + "/api";
    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                url: requestURL,
                body: send_body,
                headers: headers,
            }),
        };
    }
    const response = await arg.ctx.transport.fetchBuffered(requestURL, {
        method: "POST",
        headers: headers,
        body: send_body,
        chatId: arg.chatId,
        abortSignal: arg.abortSignal,
    });

    if (!response.ok) {
        return {
            type: "fail",
            result: typeof response.data === "string" ? response.data : JSON.stringify(response.data),
        };
    }

    const error = response.data.error;
    if (error) {
        return {
            type: "fail",
            result: typeof error === "string" ? error.replace("token", "api key") : JSON.stringify(error),
        };
    }

    const result = response.data.data[0];
    const unstr = unstringlizeAIN(result, formated, arg.ctx, arg.ctx.selectedCharacterName ?? "");
    return {
        type: "multiline",
        result: unstr,
    };
}

async function requestOllama(
    arg: RequestDataArgumentExtended,
    sourcePrompt: OpenAIChat[],
): Promise<requestDataResponse> {
    const formated = arg.formated;
    const db = arg.ctx.db;
    const isCloud = arg.aiModel === "ollama-cloud";
    const requestFormat = isCloud ? db.ollamaRequestFormat : LLMFormat.Ollama;
    const ollamaModel = isCloud
        ? db.ollamaCloudModel
        : arg.aiModel.startsWith("xcustom:::") && arg.modelInfo.internalID
          ? arg.modelInfo.internalID
          : db.ollamaModel;
    const ollamaHost = isCloud
        ? "https://ollama.com"
        : arg.customURL
          ? arg.customURL.replace(/\/api\/chat\/?$/, "").replace(/\/+$/, "")
          : db.ollamaURL;
    const ollamaThinkMode = getOllamaThinkMode(db.ollamaThinkingMode);

    if (isCloud && requestFormat === LLMFormat.OpenAICompatible) {
        arg.customURL = "https://ollama.com/v1/chat/completions";
        arg.key ??= defaultCredentialKey(arg.aiModel, db.ollamaApiKey);
        arg.modelInfo.internalID = ollamaModel;
        return requestOpenAI(arg, sourcePrompt);
    }

    if (isCloud && requestFormat === LLMFormat.OpenAIResponseAPI) {
        arg.customURL = "https://ollama.com/v1/responses";
        arg.key ??= defaultCredentialKey(arg.aiModel, db.ollamaApiKey);
        arg.modelInfo.internalID = ollamaModel;
        return requestOpenAIResponseAPI(arg, sourcePrompt);
    }

    if (isCloud && requestFormat === LLMFormat.Anthropic) {
        arg.customURL = "https://ollama.com/v1/messages";
        arg.key ??= defaultCredentialKey(arg.aiModel, db.ollamaApiKey);
        arg.modelInfo = {
            ...arg.modelInfo,
            internalID: ollamaModel,
            parameters: ["temperature", "top_k", "top_p"],
        };
        return requestClaude(arg);
    }

    const maxTokens = arg.maxTokens;
    if (!isOutputTokenCap(maxTokens)) return invalidOutputTokenCap;

    const messages: any[] = [];
    for (const v of formated) {
        if (v.role === "assistant" || v.role === "user" || v.role === "system") {
            messages.push({
                role: v.role,
                content: v.content,
            });
        }
    }

    const apiKey = arg.key ?? defaultCredentialKey(arg.aiModel, db.ollamaApiKey);
    let customHeaders: Record<string, string> =
        (isCloud || Boolean(arg.customURL)) && apiKey ? { Authorization: "Bearer " + apiKey } : {};

    let requestBody: any = {
        model: ollamaModel,
        messages: messages,
        stream: arg.useStreaming,
        think: ollamaThinkMode,
        // No `num_ctx`: Ollama reserves memory for all of it, so only an additional parameter sets one.
        options: applyParameters(
            { num_predict: maxTokens },
            arg.modelInfo.parameters.filter((parameter) => OLLAMA_PARAMETERS.includes(parameter)),
            { repetition_penalty: "repeat_penalty" },
            { modelId: arg.aiModel },
            db,
        ),
    };

    requestBody = applyAdditionalParameters(
        requestBody,
        customHeaders,
        getAdditionalParameters(arg.ctx.db, arg.aiModel),
    );
    enforceOutputTokenCap(requestBody, "num_predict", maxTokens, "options");

    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                url: `${ollamaHost}/api/chat`,
                model: ollamaModel,
                source: db.ollamaModelSource,
                stream: arg.useStreaming,
                think: ollamaThinkMode,
                headers: Object.keys(customHeaders).length > 0 ? customHeaders : undefined,
                body: requestBody,
            }),
        };
    }

    const ollama = new Ollama({
        host: ollamaHost,
        headers: Object.keys(customHeaders).length > 0 ? customHeaders : undefined,
        fetch: ollamaTransportFetch(arg.ctx.transport, { normalize: isCloud }),
    });
    // The SDK takes no signal; `abort()` ends its open requests when the request ends.
    if (arg.ctx.signal.aborted) {
        return { type: "fail", result: "Aborted" };
    }
    arg.ctx.signal.addEventListener("abort", () => ollama.abort(), { once: true });

    if (!arg.useStreaming) {
        requestBody.stream = false;
        const response: any = await ollama.chat(requestBody);

        return {
            type: "success",
            result: formatThinkingOutput(response.message?.thinking ?? "", response.message?.content ?? ""),
            ...answerEnd(response.done_reason, response, requestBody.options.num_predict),
            model: arg.aiModel,
        };
    }

    requestBody.stream = true;
    const response: any = await ollama.chat(requestBody);

    const readableStream = new ReadableStream<StreamResponseChunk>({
        async start(controller) {
            let content = "";
            let thinking = "";
            for await (const chunk of response) {
                thinking += chunk.message?.thinking ?? "";
                content += chunk.message?.content ?? "";
                controller.enqueue({
                    "0": formatThinkingOutput(thinking, content),
                    ...snapshotEnd(chunk.done_reason, chunk, requestBody.options.num_predict),
                });
            }
            controller.close();
        },
    });

    return {
        type: "streaming",
        result: readableStream,
        model: arg.aiModel,
    };
}

async function requestCohere(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const formated = [...arg.formated];
    const db = arg.ctx.db;
    const aiModel = arg.aiModel;

    const leadingSystemMessages: string[] = [];
    while (formated[0]?.role === "system") {
        leadingSystemMessages.push(formated.shift()!.content);
    }

    const userIndex = formated.findLastIndex((chat) => chat.role === "user");
    if (userIndex === -1) {
        return {
            type: "fail",
            result: "Cohere requires a user message to generate a response",
            noRetry: true,
        };
    }
    const maxTokens = arg.maxTokens;
    if (!isOutputTokenCap(maxTokens)) return invalidOutputTokenCap;

    const preamble = leadingSystemMessages.filter(Boolean).join("\n\n");
    const message = formated[userIndex].content;
    const trailing = formated.slice(userIndex + 1);
    const lastChatPrompt = trailing.length
        ? "\n" + message + trailing.map((chat) => `${chat.role}: \n${chat.content}`).join("")
        : message;

    let body = applyParameters(
        {
            model: arg.modelInfo.internalID,
            message: lastChatPrompt,
            max_tokens: maxTokens,
            chat_history: formated
                .slice(0, userIndex)
                .map((v) => {
                    if (v.role === "assistant") {
                        return {
                            role: "CHATBOT",
                            message: v.content,
                        };
                    }
                    if (v.role === "system") {
                        return {
                            role: "SYSTEM",
                            message: v.content,
                        };
                    }
                    if (v.role === "user") {
                        return {
                            role: "USER",
                            message: v.content,
                        };
                    }
                    return null;
                })
                .filter((v) => v !== null)
                .filter((v) => {
                    return v.message;
                }),
        },
        ["temperature", "top_k", "top_p", "presence_penalty", "frequency_penalty"],
        {
            top_k: "k",
            top_p: "p",
        },
        {
            modelId: arg.aiModel,
        },
        arg.ctx.db,
    );

    if (aiModel !== "cohere-command-r-03-2024" && aiModel !== "cohere-command-r-plus-04-2024") {
        body.safety_mode = "NONE";
    }

    if (preamble) {
        body.preamble = preamble;
    }

    let headers: Record<string, string> = {
        Authorization: "Bearer " + (arg.key ?? defaultCredentialKey(aiModel, db.cohereAPIKey)),
        "Content-Type": "application/json",
    };

    body = applyAdditionalParameters(body, headers, getAdditionalParameters(arg.ctx.db, arg.aiModel));
    enforceOutputTokenCap(body, "max_tokens", maxTokens);

    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                url: arg.customURL ?? "https://api.cohere.com/v1/chat",
                body: body,
                headers: headers,
            }),
        };
    }

    const res = await arg.ctx.transport.fetchBuffered(arg.customURL ?? "https://api.cohere.com/v1/chat", {
        method: "POST",
        headers: headers,
        body: body,
        abortSignal: arg.abortSignal,
    });

    if (!res.ok) {
        return {
            type: "fail",
            result: JSON.stringify(res.data),
        };
    }

    const result = res?.data?.text;
    const end = answerEnd(res?.data?.finish_reason);
    if (!result) {
        return {
            type: "fail",
            result: JSON.stringify(res.data),
            ...end,
        };
    }

    return {
        type: "success",
        result: result,
        ...end,
    };
}

async function requestHorde(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const formated = arg.formated;
    const db = arg.ctx.db;
    const aiModel = arg.aiModel;
    const signal =
        arg.abortSignal && arg.abortSignal !== arg.ctx.signal
            ? AbortSignal.any([arg.abortSignal, arg.ctx.signal])
            : arg.ctx.signal;

    if (arg.previewBody) {
        return {
            type: "success",
            result: JSON.stringify({
                error: "Preview body is not supported for Horde",
            }),
        };
    }

    const maxTokens = arg.maxTokens;
    if (!isOutputTokenCap(maxTokens)) return invalidOutputTokenCap;

    const prompt = applyChatTemplate(formated, arg.ctx);

    const realModel = aiModel.startsWith("horde:::")
        ? aiModel.slice("horde:::".length)
        : arg.modelInfo.internalID || aiModel.split(":::")[1] || "auto";

    const argument = {
        prompt: prompt,
        params: {
            n: 1,
            max_context_length: db.maxContext + 100,
            max_length: maxTokens,
            singleline: false,
            ...applyParameters({}, ["temperature", "top_k", "top_p"], {}, { modelId: aiModel }, db),
        },
        trusted_workers: false,
        workerslow_workers: true,
        _blacklist: false,
        dry_run: false,
        models: [realModel, realModel.trim(), " " + realModel, realModel + " "],
    };

    if (realModel === "auto") {
        delete (argument as { models?: string[] }).models;
    }

    let apiKey = "0000000000";
    if (db.hordeConfig.apiKey.length > 2) {
        apiKey = db.hordeConfig.apiKey;
    }
    apiKey = arg.key ?? defaultCredentialKey(aiModel, apiKey);

    let headers: Record<string, string> = {
        "content-type": "application/json",
        apikey: apiKey,
    };

    const finalBody = applyAdditionalParameters(argument, headers, getAdditionalParameters(arg.ctx.db, arg.aiModel));
    enforceOutputTokenCap(finalBody, "max_length", maxTokens, "params");

    const hook = arg.ctx.firstByte;
    /**
     * The first byte of Horde's answer: Horde answers only in a response that ends the request (a
     * refused submit, an impossible or finished poll, or one whose body cannot be read as such), so
     * a response whose role its body decides keeps its first chunk's time (the layer's clock) and
     * reports it once that body ended the request. Nothing is reported for a body that failed
     * before its first chunk, nor after the request ended while it was being read (cancelled).
     */
    const watchHorde = (response: Response) => deferFirstByte(response, hook);

    const hordeUrls = resolveHordeUrls(arg.customURL || undefined);
    if (!hordeUrls) {
        return withNoFallback({
            type: "fail",
            result: language.errors.customModelUrlInvalid(arg.customURL!),
            noRetry: true,
        });
    }

    const submitResponse = await arg.ctx.transport.fetchStream(hordeUrls.submitUrl, {
        body: JSON.stringify(finalBody),
        method: "POST",
        headers: headers,
        signal,
        firstByte: false,
    });

    if (submitResponse.status !== 202) {
        // A refused submit is the answer from its first chunk on.
        const refused = hook ? watchFirstByte(submitResponse, () => hook.mark()) : submitResponse;
        return {
            type: "fail",
            result: await refused.text(),
        };
    }

    const submitted = watchHorde(submitResponse);
    let json: {
        id: string;
        kudos: number;
        message: string;
    };
    let warnMessage = "";
    try {
        json = (await submitted.response.json()) as any;
        if (typeof json?.id !== "string" || json.id === "") {
            throw new Error("Horde did not return a request id");
        }
        if (json.message) {
            warnMessage = "with " + json.message;
        }
    } catch (error) {
        // An accepted submit whose body cannot be read ends the request.
        submitted.answered();
        throw error;
    }

    const statusUrl = hordeUrls.statusBaseUrl + encodeURIComponent(json.id);
    const aborted = { type: "fail", result: "Aborted" } as const;
    let finished = false;
    let cancellationSent = false;
    const cancelJob = async () => {
        if (finished || cancellationSent) return;
        cancellationSent = true;
        try {
            const response = await arg.ctx.transport.fetchStream(statusUrl, {
                method: "DELETE",
                headers,
                cleanup: true,
            });
            await response.body?.cancel();
        } catch {
            // Best-effort cleanup uses its own signal and leaves the request's outcome intact.
        }
    };

    const pollJob = async (): Promise<requestDataResponse> => {
        while (!signal.aborted) {
            await sleep(2000, signal);
            if (signal.aborted) break;
            let response: Response;
            try {
                response = await arg.ctx.transport.fetchStream(statusUrl, {
                    method: "GET",
                    signal,
                    firstByte: false,
                    logFetch: false,
                });
            } catch (error) {
                if (signal.aborted) break;
                throw error;
            }
            if (signal.aborted) {
                void response.body?.cancel().catch(() => {});
                break;
            }
            const poll = watchHorde(response);
            let rawPoll = "";
            try {
                rawPoll = await poll.response.text();
                if (signal.aborted) break;
                const data: any = JSON.parse(rawPoll);
                if (data.done && Array.isArray(data.generations) && data.generations.length > 0) {
                    finished = true;
                    poll.answered();
                    arg.ctx.transport.addLog({
                        body: "",
                        headers,
                        response: data,
                        success: true,
                        url: statusUrl,
                        chatId: arg.chatId,
                        status: response.status,
                    });
                    return {
                        type: "success",
                        result: unstringlizeChat(
                            data.generations[0].text ?? "",
                            formated,
                            arg.ctx,
                            arg.ctx.selectedCharacterName ?? "",
                        ),
                    };
                }
                if (!data.is_possible) {
                    poll.answered();
                    arg.ctx.transport.addLog({
                        body: "",
                        headers,
                        response: data,
                        success: false,
                        url: statusUrl,
                        chatId: arg.chatId,
                        status: response.status,
                    });
                    void cancelJob();
                    return {
                        type: "fail",
                        result: "Response not possible" + warnMessage,
                        noRetry: true,
                    };
                }
            } catch (error) {
                if (signal.aborted) break;
                // A poll whose body cannot be read or interpreted ends the request.
                poll.answered();
                arg.ctx.transport.addLog({
                    body: "",
                    headers,
                    response: rawPoll || String(error),
                    success: false,
                    url: statusUrl,
                    chatId: arg.chatId,
                    status: response.status,
                });
                throw error;
            }
        }
        return aborted;
    };

    if (signal.aborted) {
        void cancelJob();
        return aborted;
    }

    let onAbort!: () => void;
    const stopped = new Promise<typeof aborted>((resolve) => {
        onAbort = () => {
            if (finished) return;
            void cancelJob();
            resolve(aborted);
        };
    });
    signal.addEventListener("abort", onAbort, { once: true });
    try {
        // Stop waiting even if the status fetch or body has yet to settle.
        return await Promise.race([stopped, pollJob()]);
    } finally {
        signal.removeEventListener("abort", onAbort);
    }
}

/** Optional sampler fields accepted by a Kobold generation body. */
export interface KoboldSamplerSettingsSchema {
    rep_pen?: number;
    rep_pen_range?: number;
    rep_pen_slope?: number;
    top_k?: number;
    top_a?: number;
    top_p?: number;
    tfs?: number;
    typical?: number;
    temperature?: number;
}

/** A Kobold generation body: prompt and generation count with optional context, formatting, and sampler settings. */
export interface KoboldGenerationInputSchema extends KoboldSamplerSettingsSchema {
    prompt: string;
    use_memory?: boolean;
    use_story?: boolean;
    use_authors_note?: boolean;
    use_world_info?: boolean;
    use_userscripts?: boolean;
    soft_prompt?: string;
    max_length?: number;
    max_context_length?: number;
    n: number;
    disable_output_formatting?: boolean;
    frmttriminc?: boolean;
    frmtrmblln?: boolean;
    frmtrmspch?: boolean;
    singleline?: boolean;
    disable_input_formatting?: boolean;
    frmtadsnsp?: boolean;
    quiet?: boolean;
    sampler_order?: number[];
    sampler_seed?: number;
    sampler_full_determinism?: boolean;
}
