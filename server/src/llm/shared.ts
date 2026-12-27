// Server provider parameters come from the request's database (`db` parameters).
import { parseAdditionalParamJsonValue } from "./additionalParams.ts";
import type { RequestDb } from "./settings.ts";

import type { LLMParameter } from "../../../shared/llm.ts";
import { resolveReasoningEffort } from "../../../shared/llm/thinkingResolver.ts";
import { withNoFallback, type RequestArgs, type StreamResponseChunk } from "../../../shared/llm/request.ts";
import { OpenAIModels } from "../../../shared/llm/providers/openai.ts";
import type { StreamFetchArgs, Transport } from "./transport.ts";

/**
 * Applies request-local preset parameters and provider-specific additional parameters to adapter bodies/headers.
 * Capability markers guide reasoning effort without becoming body fields; `-1000` omits a numeric setting, and
 * renamed parameter keys may address nested objects. The same preset values serve every `ModelModeExtended`
 * mode (model, submodel, memory, ...); the provider paths differ in which parameters they apply.
 *
 * Additional parameters run in order and mutate their targets, so later entries override earlier ones; adapters
 * may still force fields afterwards. Only body values are parsed, via server/src/llm/additionalParams.ts for `json::`.
 * Dotted writes refuse `__proto__`, `constructor`, or `prototype` segments with a warning before any mutation.
 * They traverse own properties only, creating objects for missing, inherited, or falsy intermediates; traversal
 * through a truthy primitive can throw. Adapters share output-token cap validation/clamping, structured failure
 * classification, and GPT-5 sampling rules here; provider-specific wire parsing stays in the adapters, with
 * user-facing strings in server/src/llm/messages.ts.
 */

export type { LLMParameter };

/** Non-fallback refusal returned by adapters that require a positive safe integer `maxTokens`. */
export const invalidOutputTokenCap = withNoFallback({
    type: "fail",
    result: "maxTokens must be a positive safe integer",
    noRetry: true,
} as const);

/** Whether a value is a positive safe integer usable as a provider output-token cap. */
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

const permanentProviderStatuses = new Set([400, 401, 403, 404, 405, 413, 422]);
const permanentProviderCodes = new Set([
    "authentication_error",
    "authentication_failed",
    "invalid_api_key",
    "invalid_authentication",
    "unauthorized",
    "permission_error",
    "permission_denied",
    "access_denied",
    "forbidden",
    "invalid_request",
    "invalid_request_error",
    "bad_request",
    "model_not_found",
    "context_length_exceeded",
    "context_window_exceeded",
    "context_limit_exceeded",
    "max_context_length_exceeded",
    "unsupported_parameter",
    "unsupported_value",
    "unknown_parameter",
    "invalid_parameter",
    "insufficient_quota",
    "quota_exceeded",
    "quota_exhausted",
    "exceeded_quota",
    "insufficient_credits",
    "insufficient_credit",
    "credits_exhausted",
    "credit_balance_too_low",
    "insufficient_balance",
    "billing_hard_limit_reached",
    "billing_not_active",
    "usage_limit_reached",
]);

/** Only structured provider fields and HTTP status determine permanence; message prose is diagnostic only. */
export function providerFailureOptions(data: unknown, status?: number): { noRetry?: true } {
    if (typeof data === "string") {
        try {
            data = JSON.parse(data);
        } catch {
            data = undefined;
        }
    }
    const root = data && typeof data === "object" ? (data as Record<string, any>) : {};
    const errors = [root, root.error, root.response?.error].filter((value) => value && typeof value === "object");
    if (
        permanentProviderStatuses.has(status ?? 0) ||
        errors.some(
            (error) =>
                permanentProviderStatuses.has(Number(error.status ?? error.status_code)) ||
                [error.code, error.type].some(
                    (code) => typeof code === "string" && permanentProviderCodes.has(code.toLowerCase()),
                ),
        )
    ) {
        return { noRetry: true };
    }
    return {};
}

/** Internal stream errors keep the same retry decision as buffered provider failures. */
export class ProviderResponseError extends Error {
    readonly noRetry?: true;
    constructor(message: string, options: { noRetry?: true } = {}) {
        super(message);
        this.name = "ProviderResponseError";
        this.noRetry = options.noRetry;
    }
}

export function hasNoRetry(error: unknown): error is { noRetry: true } {
    return !!error && typeof error === "object" && "noRetry" in error && error.noRetry === true;
}

/**
 * The end reasons of an answer that a token limit cut off, in each provider's words. Every other value counts as
 * complete, a missing one included: compatible servers write what they like, and a finished answer must stay one.
 */
const cutOffReasons: ReadonlySet<unknown> = new Set([
    "length", // OpenAI Chat, Mistral, Ollama and most compatible servers
    "max_output_tokens", // OpenAI Responses
    "model_length", // Mistral, the model's own limit
    "max_tokens", // Anthropic
    "model_context_window_exceeded", // Anthropic, the model's own limit
    "MAX_TOKENS", // Google and Cohere
    "CONTINUATION", // Google, the limit of one request
    "ERROR_LIMIT", // Cohere, the model's own limit
]);

/**
 * KoboldCpp names the limit for every end but the model's end token, so after a stop string too, and its first versions
 * for every answer. Each version names itself in `model`, and there only a count that reached the limit shows a cut.
 * Of any other server the count proves nothing: it may use another tokenizer than the model's.
 */
function isCutOff(reason: unknown, answer: any, limit: unknown): boolean {
    if (!cutOffReasons.has(reason)) return false;
    if (!String(answer?.model).startsWith("koboldcpp")) return true;
    return (answer.usage?.completion_tokens ?? answer.usage?.output_tokens ?? answer.eval_count) >= Number(limit);
}

/**
 * The `endReason` field for a provider's end reason, empty for a complete answer. A format that KoboldCpp speaks also
 * gives the `answer` with its `model` and count, and the `limit` that was sent.
 */
export function answerEnd(reason: unknown, answer?: any, limit?: unknown): { endReason?: "length" } {
    return isCutOff(reason, answer, limit) ? { endReason: "length" } : {};
}

/** `answerEnd` for a stream, as metadata of the snapshots from the end reason on. */
export function snapshotEnd(reason: unknown, answer?: any, limit?: unknown): StreamResponseChunk {
    return isCutOff(reason, answer, limit) ? { __endReason: "length" } : {};
}

/**
 * Whether what the model writes before a tool call belongs to the answer. Only a request whose answer a person reads
 * sets `rememberToolUsage`, on or off (see `RequestArgs`): the reply sends the stored setting, which is never missing
 * (`normalizeProviders`). A summary, a script's question or a translation would take that text for a part of its
 * answer: it gets the last answer alone, and fails when the request after the tool does. `noRetry` on a buffered
 * failure keeps the outer loop from running the tool again.
 */
export function keepsToolRounds(arg: Pick<RequestArgs, "rememberToolUsage">): boolean {
    return arg.rememberToolUsage !== undefined;
}

/** A handshake failure has the same retry contract whether fetch throws or returns a provider error body. */
export async function requestProviderStream(
    transport: Transport,
    url: string,
    arg: StreamFetchArgs,
): Promise<{ ok: true; response: Response } | { ok: false; error: ProviderResponseError; status?: number }> {
    let status: number | undefined;
    try {
        const response = await transport.fetchStream(url, arg);
        status = response.status;
        if (status === 200 && response.headers.get("Content-Type")?.includes("text/event-stream")) {
            return { ok: true, response };
        }
        const text = await response.text();
        return { ok: false, error: new ProviderResponseError(text, providerFailureOptions(text, status)), status };
    } catch (error) {
        return {
            ok: false,
            error: new ProviderResponseError(
                error instanceof Error ? error.message : String(error),
                hasNoRetry(error) ? { noRetry: true } : providerFailureOptions(error, status),
            ),
            status,
        };
    }
}

/** Resolve capabilities from the wire model, since a proxy/profile may name a different catalogue model. */
export function openAIWireParameters(model: unknown, fallback: LLMParameter[]): LLMParameter[] {
    const id = typeof model === "string" ? model.replace(/^openai\//, "") : "";
    return OpenAIModels.find((entry) => entry.internalID === id || entry.id === id)?.parameters ?? fallback;
}

/** Minimal effort still reasons. Only models advertising `none` may sample with reasoning disabled. */
export function normalizeGPT5Sampling(
    body: Record<string, any>,
    fallback: LLMParameter[],
    format: "chat" | "responses" = "chat",
): void {
    if (typeof body.model !== "string" || !/^(?:openai\/)?gpt-5(?:[.-]|$)/.test(body.model)) return;
    const parameters = openAIWireParameters(body.model, fallback);
    if (!parameters.includes("reasoning_effort")) return;
    const effort = format === "responses" ? body.reasoning?.effort : body.reasoning_effort;
    if (parameters.includes("reasoning_effort_none") && effort === "none") return;
    delete body.temperature;
    delete body.top_p;
    delete body.logprobs;
    delete body.top_logprobs;
}

const reasoningCapabilityParameters: LLMParameter[] = [
    "reasoning_effort_min_medium",
    "reasoning_effort_none",
    "reasoning_effort_xhigh",
    "reasoning_effort_max",
];

/** Identifies the four reasoning-effort capability markers that are not emitted as request fields. */
export function isReasoningCapabilityParameter(parameter: LLMParameter): boolean {
    return reasoningCapabilityParameters.includes(parameter);
}

/**
 * Mutates and returns `obj` at a dot-separated path, traversing own properties only and replacing missing, inherited,
 * or falsy intermediates with objects. A `__proto__`, `constructor`, or `prototype` segment refuses the entire key
 * with a warning before any mutation. Traversal through a truthy primitive can throw.
 */
export function setObjectValue<T>(obj: T, key: string, value: any): T {
    const splitKey = key.split(".");
    if (splitKey.some((segment) => segment === "__proto__" || segment === "constructor" || segment === "prototype")) {
        console.warn(`Skipping parameter "${key}": forbidden path segment.`);
        return obj;
    }

    let target = obj as any;
    for (let i = 0; i < splitKey.length - 1; i++) {
        const segment = splitKey[i];
        if (!Object.hasOwn(target, segment)) {
            Object.defineProperty(target, segment, {
                value: {},
                writable: true,
                enumerable: true,
                configurable: true,
            });
        } else if (!target[segment]) {
            target[segment] = {};
        }
        target = target[segment];
    }

    target[splitKey[splitKey.length - 1]] = value;
    return obj;
}

/**
 * Returns preset pairs for reverse proxies or other non-custom models with `applyAdditionalParamsToAll` enabled.
 * Custom models use only their definition's newline-separated `key=value` pairs, splitting on the first `=` without
 * trimming. A missing model id, custom definition, or custom parameter text returns an empty list.
 */
export function getAdditionalParameters(db: RequestDb, aiModel?: string): [string, string][] {
    if (!aiModel) {
        return [];
    }

    if (aiModel === "reverse_proxy") {
        return [...(db.additionalParams ?? [])];
    }

    if (!aiModel.startsWith("xcustom:::")) {
        return db.applyAdditionalParamsToAll ? [...(db.additionalParams ?? [])] : [];
    }

    const found = db.customModels.find((model) => model.id === aiModel);
    const params = found?.params;
    if (!params) {
        return [];
    }

    const additionalParams: [string, string][] = [];
    for (const line of params.split("\n")) {
        const split = line.split("=");
        if (split.length >= 2) {
            additionalParams.push([split[0], split.slice(1).join("=")]);
        }
    }

    return additionalParams;
}

/** The headers in which a provider reads the key. */
const KEY_HEADERS: ReadonlySet<string> = new Set(["authorization", "x-api-key", "x-goog-api-key", "apikey"]);

/**
 * The shared pairs for a connection with a `key` of its own: without the headers that carry another key, which was
 * typed for another connection's address and would take the place of this one's. A header with the same key stays (a
 * service can want it without `Bearer` or under another name), and so does a pair that only removes a header.
 * `keyHeader` is the header that holds the connection's own key, given when no other address can be meant. Only that
 * one is left out then: another header can be the password of what stands before the service.
 */
export function withoutOtherKeys(
    additionalParams: [string, string][],
    key: string,
    keyHeader?: string,
): [string, string][] {
    return additionalParams.filter(([name, value]) => {
        if (!name?.startsWith("header::") || !value || value === "{{none}}") return true;
        const header = name.replace("header::", "").toLowerCase();
        if (keyHeader !== undefined && header !== keyHeader) return true;
        return !KEY_HEADERS.has(header) || value.split(" ").includes(key);
    });
}

/**
 * The same rule as `src/ts/process/request/shared.ts` `applyAdditionalParameters`: it can override or delete body
 * fields and headers, an adapter may still set fields after it, and value parsing applies to body fields only.
 */
export function applyAdditionalParameters<T extends Record<string, any>>(
    body: T,
    headers: Record<string, string>,
    additionalParams: [string, string][],
): T {
    for (const [rawKey, rawValue] of additionalParams) {
        let key = rawKey;
        let value = rawValue;

        if (!key || !value) {
            continue;
        }

        if (value === "{{none}}") {
            if (key.startsWith("header::")) {
                delete headers[key.replace("header::", "")];
            } else {
                delete body[key];
            }
            continue;
        }

        if (key.startsWith("header::")) {
            headers[key.replace("header::", "")] = value;
            continue;
        }

        if (value.startsWith("json::")) {
            const parsedValue = parseAdditionalParamJsonValue(value.replace("json::", ""));
            if (parsedValue !== undefined) {
                body = setObjectValue(body, key, parsedValue);
            }
            continue;
        }

        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            body = setObjectValue(body, key, value.slice(1, -1));
            continue;
        }

        if (value === "true" || value === "false") {
            body = setObjectValue(body, key, value === "true");
            continue;
        }

        if (value === "null") {
            body = setObjectValue(body, key, null);
            continue;
        }

        const num = Number(value);
        body = setObjectValue(body, key, isNaN(num) ? value : num);
    }

    return body;
}

/**
 * Applies the adapter's selected parameters from the request's preset for every mode. As in the tab's
 * sampling subset (`src/ts/process/request/shared.ts`), stored `seperateParameters` fields are ignored.
 */
export function applyParameters(
    data: Record<string, any>,
    parameters: LLMParameter[],
    rename: Partial<Record<LLMParameter, string>>,
    arg: {
        ignoreTopKIfZero?: boolean;
        modelId: string;
        /** Only adapters that accept caller overrides pass them. Their values are already in provider units. */
        overrides?: Pick<RequestArgs, "temperature" | "PresensePenalty" | "frequencyPenalty">;
    },
    db: RequestDb,
): Record<string, any> {
    function getVerbosity(verbosity: number) {
        return ["low", "medium", "high"][verbosity] ?? "medium";
    }

    for (const parameter of parameters) {
        let value: number | string = 0;
        if (isReasoningCapabilityParameter(parameter)) {
            continue;
        }
        if (parameter === "top_k" && arg.ignoreTopKIfZero && db.top_k === 0) {
            continue;
        }
        switch (parameter) {
            case "temperature": {
                value = arg.overrides?.temperature ?? (db.temperature === -1000 ? -1000 : db.temperature / 100);
                break;
            }
            case "top_k": {
                value = db.top_k;
                break;
            }
            case "repetition_penalty": {
                value = db.repetition_penalty;
                break;
            }
            case "min_p": {
                value = db.min_p;
                break;
            }
            case "top_a": {
                value = db.top_a;
                break;
            }
            case "top_p": {
                value = db.top_p;
                break;
            }
            case "reasoning_effort": {
                value = resolveReasoningEffort(parameters, db.reasoningEffort);
                break;
            }
            case "verbosity": {
                value = getVerbosity(db.verbosity);
                break;
            }
            case "frequency_penalty": {
                value =
                    arg.overrides?.frequencyPenalty ??
                    (db.frequencyPenalty === -1000 ? -1000 : db.frequencyPenalty / 100);
                break;
            }
            case "presence_penalty": {
                value =
                    arg.overrides?.PresensePenalty ?? (db.PresensePenalty === -1000 ? -1000 : db.PresensePenalty / 100);
                break;
            }
            case "thinking_tokens": {
                value = db.thinkingTokens;
                break;
            }
        }

        if (value === -1000) {
            continue;
        }

        data = setObjectValue(data, rename[parameter] ?? parameter, value);
    }
    return data;
}
