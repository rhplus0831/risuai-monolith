import { expect } from "vitest";
import { LLMFormat } from "../../../shared/llm.ts";
import type { LlmRequestBody, LlmRequestEvent, RequestSource } from "../../../shared/llm/request.ts";
import { normalizePersonas } from "../../../shared/personas.ts";
import { normalizeModelPresets, normalizeModelProfiles, normalizePresets } from "../../../shared/presets.ts";
import type { ResourceKindRegistry } from "../data/kinds.ts";
import { normalizeLlmSecrets } from "../data/normalize/llmSecrets.ts";
import { normalizeProviders } from "../data/normalize/providers.ts";
import type { ResourceStore } from "../data/resourceStore.ts";
import type { CallbackResult } from "../../../shared/jobs.ts";
import { createLlmRequests, type JobRequestSpec, type LlmRequestsOptions } from "../llm/requests.ts";
import { loadRequestDb, tokenScopeFor } from "../llm/settings.ts";

// Shared request registry fixtures, including a fake store, recording upstream, and job request specs.

export const SECRET = "sk-proxy-SENTINEL-1111";
export const PROVIDER = "https://mock.test/v1/chat/completions";
/** A request id as the layer makes them (`randomUUID`). */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type Records = Record<string, unknown> & {
    characters?: Record<string, unknown>;
    /** The chats by `<characterId>/<chatId>`: their binding fields. */
    chats?: Record<string, Record<string, unknown>>;
};

type ModelOverrides = { preset?: Record<string, unknown>; secrets?: Record<string, unknown>; proxyKey?: string };

/**
 * The settings records. `overrides.preset` mixes the prompt preset's fields and the profile's
 * (`aiModel` is its `modelId`): each normalizer keeps its own, so the prompt preset `p` and the
 * profile `main` (both slots of the model preset `m`) split it. A reverse proxy has no flat default
 * key: the `reverse_proxy` profile binds the named key `proxy` (`overrides.proxyKey`, else `SECRET`)
 * unless the preset names its own `credentialId`.
 */
export function modelRecords(overrides: ModelOverrides) {
    const { aiModel = "reverse_proxy", ...fields } = overrides.preset ?? {};
    return {
        llmSecrets: normalizeLlmSecrets({
            credentials: { proxy: { key: overrides.proxyKey ?? SECRET } },
            ...overrides.secrets,
        }),
        customModels: [],
        credentials: [{ id: "proxy", name: "Proxy key", type: "custom" }],
        presets: normalizePresets([{ id: "p", name: "p", ...overrides.preset }]),
        modelProfiles: normalizeModelProfiles([
            {
                id: "main",
                name: "main",
                forceReplaceUrl: PROVIDER,
                customProxyRequestModel: "mock-model",
                customAPIFormat: LLMFormat.OpenAICompatible,
                ...(aiModel === "reverse_proxy" && !("credentialId" in fields) ? { credentialId: "proxy" } : {}),
                ...fields,
                modelId: aiModel,
            },
        ]),
        modelPresets: normalizeModelPresets([
            { id: "m", name: "m", mainSlot: { profileId: "main" }, subSlot: { profileId: "main" } },
        ]),
    };
}

export function makeRecords(overrides: ModelOverrides = {}): Records {
    return {
        providers: normalizeProviders({}),
        ...modelRecords(overrides),
        personas: normalizePersonas([
            { id: "u", name: "Uma" },
            { id: "b", name: "Bound" },
        ]),
        characters: { c: { chaId: "c", name: "Cara" }, s: { chaId: "s", name: "Speaker" } },
        // Chat `k` is bound to the ids `body()` sends; `loose` has no binding.
        chats: {
            "c/k": { modelPresetId: "m", promptPresetId: "p", bindedPersona: "u" },
            "c/loose": {},
        },
    };
}

export function fakeStore(records: Records): ResourceStore {
    return {
        readRefs: (refs: { kind: { name: string }; id: string }[]) => ({
            items: refs.map((ref) => ({
                kind: ref.kind.name,
                id: ref.id,
                revision: null,
                data:
                    ref.kind.name === "characters"
                        ? (records.characters?.[ref.id] ?? null)
                        : (records[ref.kind.name] ?? null),
            })),
        }),
        readCharacterName: (id: string) => {
            const character = records.characters?.[id] as { name: string } | undefined;
            return { name: character?.name ?? null };
        },
        chatSummary: (characterId: string, id: string) => {
            const chat = records.chats?.[`${characterId}/${id}`];
            return chat ? { characterId, id, revision: "r1", name: id, fmIndex: -1, ...chat } : null;
        },
        withdrawals: () => 0,
    } as unknown as ResourceStore;
}

export const kinds = { get: (name: string) => ({ name }) } as unknown as ResourceKindRegistry;

/** The targets of the job a `channelCall` names: chat `k` with the ids `body()` sends. */
export const JOB_TARGETS = { chatRef: { chaId: "c", chatId: "k" }, presetId: "p", modelPresetId: "m", personaId: "u" };

/** A job's tool set that offers nothing: no descriptors, so a call is never legitimate. */
export function noTools(): JobRequestSpec["tools"] {
    return {
        descriptors: [],
        charge: () => true,
        limit: 64,
        call: async (name) => {
            throw new Error(`no tool is offered: ${name}`);
        },
    };
}

export function body(arg: Record<string, unknown> = {}, extra: Partial<LlmRequestBody> = {}): LlmRequestBody {
    return {
        clientId: "client-a",
        mode: "model",
        context: {
            presetId: "p",
            modelPresetId: "m",
            personaId: "u",
            selectedPersonaId: "u",
            selectedCharacterId: "c",
            speakerId: null,
            mainModel: { imageInput: false },
            tokenizer: {
                aiModel: "reverse_proxy",
                currentPluginProvider: "",
                modelTokenizer: 1,
                pluginTokenizer: "none",
                customTokenizer: "",
                googleClaudeTokenizing: false,
                useTokenizerCaching: false,
            },
        },
        arg: { formated: [{ role: "user", content: "hi" }], bias: {}, useStreaming: false, ...arg },
        tools: [],
        toolRecords: {},
        ...extra,
    };
}

type Upstream = { url: string; method: string; headers: Record<string, string>; body: string; signal: AbortSignal };
export type { Upstream };

/** A registry over `records` whose upstream is `respond` (recorded in `calls`). */
export function harness(
    records: Records,
    respond: (call: Upstream, index: number) => Response | Promise<Response>,
    options: Partial<LlmRequestsOptions> = {},
) {
    return recordingHarness(records, (call) => call, respond, options);
}

/** Capture can timestamp the upstream call before even an already-aborted fetch is rejected. */
export function recordingHarness<Call extends Upstream>(
    records: Records,
    record: (call: Upstream) => Call,
    respond: (call: Call, index: number) => Response | Promise<Response>,
    options: Partial<LlmRequestsOptions>,
) {
    const calls: Call[] = [];
    const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
        const call = record({
            url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
            method: init.method ?? "GET",
            headers: Object.fromEntries(new Headers(init.headers as Record<string, string>)),
            body:
                typeof init.body === "string"
                    ? init.body
                    : init.body
                      ? new TextDecoder().decode(init.body as Uint8Array)
                      : "",
            signal: init.signal as AbortSignal,
        });
        calls.push(call);
        if (call.signal?.aborted) {
            // As `fetch` does with an already-aborted signal.
            throw new DOMException("This operation was aborted", "AbortError");
        }
        return await respond(call, calls.length - 1);
    }) as typeof fetch;
    const registry = createLlmRequests({
        store: fakeStore(records),
        kinds,
        tokens: { encode: async () => [7], count: async () => 1 } as never,
        vertexTokens: { get: async () => "vertex-token", clear() {} },
        claudeObserver: { register() {}, reset() {}, dispose() {} } as never,
        parentCallback: () => null,
        fetchImpl,
        ...options,
    });
    return { registry, calls };
}

/** Runs one request to its end; `onEvent` can answer callbacks through the registry. */
export async function run(
    registry: ReturnType<typeof createLlmRequests>,
    request: LlmRequestBody,
    onEvent?: (event: LlmRequestEvent, requestId: string) => void | Promise<void>,
    signal = new AbortController().signal,
) {
    const started = registry.start(request, signal);
    if (!started.ok) {
        throw new Error(`start refused: ${started.status} ${started.error}`);
    }
    const events = await readAll(started.stream, (event) => onEvent?.(event, started.id));
    return { id: started.id, events, raw: JSON.stringify(events) };
}

export async function readAll(
    stream: ReadableStream<Uint8Array>,
    onEvent?: (event: LlmRequestEvent) => void | Promise<void>,
): Promise<LlmRequestEvent[]> {
    const events: LlmRequestEvent[] = [];
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        buffer += decoder.decode(value, { stream: true });
        let index: number;
        while ((index = buffer.indexOf("\n\n")) !== -1) {
            const frame = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            if (frame.startsWith(":")) {
                // An idle comment (`IDLE_COMMENT_MS`), which carries no event.
                continue;
            }
            expect(frame.startsWith("data: ")).toBe(true);
            const event = JSON.parse(frame.slice("data: ".length)) as LlmRequestEvent;
            events.push(event);
            await onEvent?.(event);
        }
    }
    return events;
}

export const types = (events: LlmRequestEvent[]) => events.map((event) => event.type);
export const terminal = (events: LlmRequestEvent[]) =>
    events.filter((event) => event.type === "result" || event.type === "end" || event.type === "error");
export const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
export const chat = (content: string, extra: Record<string, unknown> = {}) =>
    json({ choices: [{ message: { role: "assistant", content, ...extra } }] });
const encodeFrame = (frame: string) => new TextEncoder().encode(`data: ${frame}\n\n`);
const eventStream = (body: ReadableStream<Uint8Array>) =>
    new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });

/** Enqueue one chunk per frame and close immediately. */
export const sse = (frames: string[]) =>
    eventStream(
        new ReadableStream<Uint8Array>({
            start(controller) {
                for (const frame of frames) controller.enqueue(encodeFrame(frame));
                controller.close();
            },
        }),
    );

/** A provider that sends one chunk and stays open until a failure, abort or reader cancellation. */
export function heldSse(frame: string) {
    type FirstChunk = { signal: AbortSignal; fail: (error: Error) => void };
    let sent!: (chunk: FirstChunk) => void;
    const firstChunk = new Promise<FirstChunk>((resolve) => {
        sent = resolve;
    });
    function respond({ signal }: Pick<Upstream, "signal">) {
        let detach!: () => void;
        return eventStream(
            new ReadableStream<Uint8Array>({
                start(controller) {
                    const fail = (error: Error) => {
                        detach();
                        controller.error(error);
                    };
                    const abort = () => fail(new DOMException("aborted", "AbortError"));
                    detach = () => signal.removeEventListener("abort", abort);
                    signal.addEventListener("abort", abort, { once: true });
                    controller.enqueue(encodeFrame(frame));
                    sent({ signal, fail });
                },
                cancel() {
                    detach();
                },
            }),
        );
    }
    return { respond, firstChunk };
}

/** Whether the upstream request is the follow-up after a tool result (the tool tests answer it differently). */
export const afterTool = (call: Upstream) =>
    (JSON.parse(call.body).messages as { role: string }[]).some((message) => message.role === "tool");

/** The ids of the job targets a job's request runs on (`JOB_TARGETS`). */
const ids = {
    presetId: "p",
    modelPresetId: "m",
    personaId: "u",
    selectedPersonaId: "u",
    selectedCharacterId: "c",
    speakerId: null,
};
/** A spec over `records` with recording sinks; `channel.callback` answers `intercept`. */
export function jobSpec(
    records: Records,
    options: {
        intercept?: CallbackResult;
        streaming?: boolean;
        signal?: AbortSignal;
        /** The job's MCP tools; none by default. */
        tools?: JobRequestSpec["tools"];
        /** What the request is recorded as; a Lua request of no chat by default. */
        source?: RequestSource;
        chatRef?: { chaId: string; chatId: string } | null;
        messageId?: string | null;
    } = {},
) {
    const loaded = loadRequestDb(fakeStore(records), kinds, ids);
    const alerts: string[] = [];
    const ended: string[] = [];
    const spec: JobRequestSpec = {
        jobId: "job",
        loaded,
        mode: "model",
        arg: { formated: [{ role: "user", content: "hi" }], bias: {}, useStreaming: options.streaming === true },
        source: options.source ?? "lua",
        chatRef: options.chatRef ?? null,
        ...(options.messageId !== undefined ? { messageId: options.messageId } : {}),
        tokenScope: tokenScopeFor(loaded.db),
        mainModelImageInput: false,
        channel: {
            notice() {},
            ask: async () => ({ outcome: "aborted" }),
            callback: async () => options.intercept ?? { outcome: "refused", refusal: "unregistered", error: "none" },
        },
        parseCbs: (text) => text,
        inlays: {
            saveSignature: async (id) => id,
            writeImage: async (image) => image.id,
            setAsset: async () => {},
        },
        alertError: (text) => alerts.push(text),
        endJob: (message) => ended.push(message),
        tools: options.tools ?? noTools(),
        toolCalls: { read: () => undefined, write: () => {} },
        signal: options.signal ?? new AbortController().signal,
    };
    return { spec, alerts, ended };
}
