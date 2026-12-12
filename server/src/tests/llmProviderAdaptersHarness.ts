import { LLMFlags, LLMFormat } from "../../../shared/llm.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import type { ModelModeExtended, RequestArgs, ToolCallRecord, ToolDescriptor } from "../../../shared/llm/request.ts";
import { normalizePersonas } from "../../../shared/personas.ts";
import { normalizeModelPresets, normalizeModelProfiles, normalizePresets } from "../../../shared/presets.ts";
import { normalizeLlmSecrets } from "../data/normalize/llmSecrets.ts";
import { normalizeProviders } from "../data/normalize/providers.ts";
import type { RequestContext } from "../llm/context.ts";
import { requestChatDataMain } from "../llm/request.ts";
import { loadRequestDb } from "../llm/settings.ts";
import { createTransport } from "../llm/transport.ts";

// Shared provider adapter settings, recording upstream, and fixtures for the adapter tests.

type Upstream = { url: string; method: string; headers: Record<string, string>; body: unknown };
export type CannedResponse = { status: number; headers?: Record<string, string>; body: string };

const tokenize = (text: string) => Array.from(text).map((char) => char.codePointAt(0) ?? 0);

// ---------------------------------------------------------------------------------------------
// The settings: one store read.

export const SECRETS = {
    proxyKey: "sk-proxy-SENTINEL-1111",
    openAIKey: "sk-openai-SENTINEL-2222",
    claudeAPIKey: "sk-ant-SENTINEL-3333",
    google: "AIza-SENTINEL-4444",
    mistralKey: "mistral-SENTINEL-5555",
    bedrock: "AKIAEXAMPLE:bedrock-secret-SENTINEL-6666:us-east-1",
    vertexToken: "vertex-token-SENTINEL-7777",
};
export const PROVIDER = "https://mock.test/v1/chat/completions";
/**
 * A reverse proxy has no flat default key: the fixture's `reverse_proxy` profiles bind this
 * named key unless the scenario names its own `credentialId`.
 */
export const PROXY_CREDENTIAL = { id: "proxy", name: "Proxy key", type: "custom" };

type ProfileSlot = "main" | "sub" | "memory" | "translate" | "emotion" | "otherAx";

export type Settings = {
    /**
     * The prompt preset's fields and the model fields together. `aiModel`, `subModel`, and
     * `seperateModels` name the main, sub, and auxiliary profiles' model ids; every other model
     * field (connection, compatibility, `credentialId`) goes on each of those profiles, as one
     * model preset used to hold them for every slot.
     */
    preset?: Record<string, unknown>;
    /** Per-profile fields over the derived ones (for example two different `credentialId`s). */
    profiles?: Partial<Record<ProfileSlot, Record<string, unknown>>>;
    providers?: Record<string, unknown>;
    secrets?: Record<string, unknown>;
    customModels?: unknown[];
    /** The named credentials' readable records (their keys go in `secrets.credentials`). */
    credentials?: unknown[];
    selectedCharacterName?: string | null;
    /** The model preset `m` (its slots and toggle) and the profiles as given, over `preset`'s derived ones. */
    model?: { preset: Record<string, unknown>; profiles: Record<string, unknown>[] };
};

/** The model preset `m` and its profiles, from `Settings.preset` and `Settings.profiles`. */
function modelRecords(overrides: Settings) {
    const {
        aiModel = "reverse_proxy",
        subModel = "reverse_proxy",
        seperateModels = {},
        seperateModelsForAxModels = false,
        ...fields
    } = (overrides.preset ?? {}) as Record<string, any>;
    const profile = (slot: ProfileSlot, modelId: string) => ({
        id: slot,
        name: slot,
        forceReplaceUrl: PROVIDER,
        customProxyRequestModel: "mock-model",
        customAPIFormat: LLMFormat.OpenAICompatible,
        ...(modelId === "reverse_proxy" && !("credentialId" in fields) ? { credentialId: PROXY_CREDENTIAL.id } : {}),
        ...fields,
        modelId,
        ...overrides.profiles?.[slot],
    });
    const aux = Object.entries(seperateModels as Record<string, string>).filter(([, modelId]) => modelId);
    return {
        modelProfiles: normalizeModelProfiles([
            profile("main", aiModel),
            profile("sub", subModel),
            ...aux.map(([mode, modelId]) => profile(mode as ProfileSlot, modelId)),
        ]),
        modelPresets: normalizeModelPresets([
            {
                id: "m",
                name: "m",
                mainSlot: { profileId: "main" },
                subSlot: { profileId: "sub" },
                auxSlots: Object.fromEntries(aux.map(([mode]) => [mode, { profileId: mode }])),
                seperateModelsForAxModels,
            },
        ]),
    };
}

function settings(overrides: Settings = {}) {
    const secrets = overrides.secrets ?? {};
    const records: Record<string, unknown> = {
        providers: normalizeProviders({ requestRetrys: 0, ...overrides.providers }),
        llmSecrets: normalizeLlmSecrets({
            openAIKey: SECRETS.openAIKey,
            claudeAPIKey: SECRETS.claudeAPIKey,
            mistralKey: SECRETS.mistralKey,
            google: { accessToken: SECRETS.google, projectId: "proj-1" },
            ...secrets,
            credentials: {
                [PROXY_CREDENTIAL.id]: { key: SECRETS.proxyKey },
                ...(secrets.credentials as Record<string, unknown> | undefined),
            },
        }),
        ui: { autoSuggestPrefix: "" },
        customModels: overrides.customModels ?? [],
        credentials: [PROXY_CREDENTIAL, ...(overrides.credentials ?? [])],
        // `overrides.preset` mixes the prompt preset's and the model fields: the prompt preset
        // normalizer keeps its own, `modelRecords` takes the rest.
        presets: normalizePresets([{ id: "p", name: "p", maxResponse: 300, temperature: 70, ...overrides.preset }]),
        ...(overrides.model
            ? {
                  modelProfiles: normalizeModelProfiles(overrides.model.profiles),
                  modelPresets: normalizeModelPresets([{ id: "m", name: "m", ...overrides.model.preset }]),
              }
            : modelRecords(overrides)),
        personas: normalizePersonas([{ id: "u", name: "Uma", personaPrompt: "Uma is curious." }]),
    };
    const characters: Record<string, unknown> = { c: { chaId: "c", name: overrides.selectedCharacterName ?? "Cara" } };
    const store = {
        readRefs: (refs: { kind: { name: string }; id: string }[]) => ({
            items: refs.map((ref) => ({
                kind: ref.kind.name,
                id: ref.id,
                revision: null,
                data: ref.kind.name === "characters" ? (characters[ref.id] ?? null) : (records[ref.kind.name] ?? null),
            })),
        }),
    } as never;
    const kinds = { get: (name: string) => ({ name }) } as never;
    return loadRequestDb(store, kinds, {
        presetId: "p",
        modelPresetId: "m",
        personaId: "u",
        selectedPersonaId: "u",
        selectedCharacterId: overrides.selectedCharacterName === null ? null : "c",
        speakerId: null,
    });
}

// ---------------------------------------------------------------------------------------------
// One run: the request over a recording context.

export type Recorded = {
    calls: Upstream[];
    result: unknown;
    chunks: unknown[];
    logs: string[];
    alerts: string[];
    parses: string[];
    toolCalls: unknown[];
    records: ToolCallRecord[];
    inlays: unknown[];
    observer: unknown[];
};

type Scenario = {
    settings: Settings;
    arg: RequestArgs;
    mode?: ModelModeExtended;
    tools?: ToolDescriptor[];
    /** The remembered tool calls the prompt's markers name. */
    known?: Record<string, ToolCallRecord>;
    toolAnswer?: { type: "text"; text: string }[];
    /** A format per model id, over the catalogue's (the `nanogpt` entry is Chat in the catalogue). */
    formats?: Record<string, LLMFormat>;
    /** The request's abort controller (Stop), when the case aborts it. */
    controller?: AbortController;
    reportRetry?: RequestContext["reportRetry"];
    localGeneration?: RequestContext["localGeneration"];
    upstream: (call: Upstream) => CannedResponse;
};

/** `method`, `url`, the headers lowercased without the JSON default, and the body parsed when it is JSON. */
function normalize(call: Upstream) {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(call.headers ?? {})) {
        headers[name.toLowerCase()] = value;
    }
    if (headers["content-type"] === "application/json") {
        delete headers["content-type"];
    }
    let body: unknown = call.body;
    if (typeof body === "string") {
        try {
            body = JSON.parse(body);
        } catch {}
    }
    return { method: call.method, url: call.url, headers, body };
}

async function drain(response: any): Promise<{ result: unknown; chunks: unknown[] }> {
    if (response.type !== "streaming") {
        return { result: response, chunks: [] };
    }
    const reader = (response.result as ReadableStream<unknown>).getReader();
    const chunks: unknown[] = [];
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        chunks.push(JSON.parse(JSON.stringify(value)));
    }
    const { result, ...rest } = response;
    return { result: rest, chunks };
}

export function createAdapterRuns(ids: { next: number }) {
    const nextId = () => `id-${++ids.next}`;

    /** The service accounts the Vertex token cache was asked for, in order. */
    const vertexLogins: [string, string][] = [];

    async function run(scenario: Scenario): Promise<Recorded> {
        const loaded = settings(scenario.settings);
        const db = JSON.parse(JSON.stringify(loaded.db)) as Record<string, any>;
        const calls: Upstream[] = [];
        const logs: string[] = [];
        const alerts: string[] = [];
        const parses: string[] = [];
        const toolCalls: unknown[] = [];
        const records: ToolCallRecord[] = [];
        const inlays: unknown[] = [];
        const observer: unknown[] = [];
        const known = new Map(Object.entries(scenario.known ?? {}));
        ids.next = 0;
        vertexLogins.length = 0;
        const controller = scenario.controller ?? new AbortController();
        const transport = createTransport({
            signal: controller.signal,
            log: (entry) => logs.push(entry.url),
            fetchImpl: (async (input: string | URL | Request, init: RequestInit = {}) => {
                const call: Upstream = {
                    url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
                    method: init.method ?? "GET",
                    headers: { ...(init.headers as Record<string, string>) },
                    body:
                        typeof init.body === "string"
                            ? init.body
                            : init.body
                              ? new TextDecoder().decode(init.body as Uint8Array)
                              : undefined,
                };
                calls.push(JSON.parse(JSON.stringify(call)));
                // The scenario sees the parsed body.
                let parsed: unknown = call.body;
                try {
                    parsed = typeof call.body === "string" ? JSON.parse(call.body) : call.body;
                } catch {}
                const canned = scenario.upstream({ ...JSON.parse(JSON.stringify(call)), body: parsed });
                // Bytes preserve an absent Content-Type; a string body would synthesize text/plain.
                return new Response(new TextEncoder().encode(canned.body), {
                    status: canned.status,
                    headers: canned.headers ?? {},
                });
            }) as typeof fetch,
        });
        // As `buildContext`: the main profile's flags (the roots), or the request-local profile's.
        const getModelInfo: RequestContext["getModelInfo"] = (id, profile = db as never) => {
            const info = resolveModelInfo(id, {
                enableCustomFlags: profile.enableCustomFlags,
                customFlags: profile.customFlags,
                customModels: db.customModels,
            });
            const format = scenario.formats?.[id];
            return format === undefined ? info : { ...info, format };
        };
        const ctx: RequestContext = {
            db: db as never,
            selectedCharacterName: loaded.selectedCharacterName,
            speakerName: loaded.speakerName,
            userName: loaded.userName,
            signal: controller.signal,
            transport,
            reportRetry: scenario.reportRetry,
            localGeneration: scenario.localGeneration,
            alertError: (message) => alerts.push(String(message)),
            redactText: (text) => text,
            tokenizeNum: async (text) => tokenize(text),
            strongBan: async (text, bias) => ({ ...bias, [tokenize(text)[0]]: -100 }),
            parseCbs: async (text) => {
                parses.push(text);
                return text;
            },
            tools: {
                call: async (name, args) => {
                    toolCalls.push({ name, args: JSON.parse(JSON.stringify(args ?? null)) });
                    return scenario.toolAnswer ?? [];
                },
                encode: async (record) => {
                    record.call.id = record.call.id || nextId();
                    records.push(JSON.parse(JSON.stringify(record)));
                    return `<tool_call>${record.call.id}${record.call.name}</tool_call>\n\n`;
                },
                decode: async (text) => known.get(text),
            },
            inlays: {
                saveSignature: async (id, signature) => {
                    inlays.push({ kind: "signature", id, signature });
                    return id;
                },
                writeImage: async (image) => {
                    inlays.push({ kind: "image", id: image.id, mimeType: image.mimeType, data: image.data });
                    return image.id;
                },
                setAsset: async (asset) => {
                    inlays.push({ kind: "audio", id: asset.id, name: asset.name, ext: asset.ext, data: asset.data });
                },
            },
            intercept: async (body) => body,
            supportsInlayImage: () => getModelInfo(db.aiModel).flags.includes(LLMFlags.hasImageInput),
            getModelInfo,
            vertexAccessToken: async (clientEmail, privateKey) => {
                vertexLogins.push([clientEmail, privateKey]);
                return SECRETS.vertexToken;
            },
            registerClaudeObserver: (arg) => observer.push(JSON.parse(JSON.stringify(arg))),
        };
        const response = await requestChatDataMain(
            { ...(JSON.parse(JSON.stringify(scenario.arg)) as RequestArgs), tools: scenario.tools ?? [] },
            scenario.mode ?? "model",
            ctx,
        );
        const { result, chunks } = await drain(response);
        return {
            calls: calls.map(normalize),
            result: JSON.parse(JSON.stringify(result)),
            chunks,
            logs,
            alerts,
            parses,
            toolCalls,
            records,
            inlays,
            observer,
        };
    }

    return { run, vertexLogins };
}

export const json = (data: unknown, status = 200): CannedResponse => ({
    status,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
});
export const sse = (frames: unknown[]): CannedResponse => ({
    status: 200,
    headers: { "content-type": "text/event-stream" },
    body: frames.map((frame) => `data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`).join(""),
});
export const chat = (content: string, extra: Record<string, unknown> = {}) =>
    json({ choices: [{ message: { role: "assistant", content, ...extra } }] });
export const prompt = (): RequestArgs => ({
    formated: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Hello {{char}}" },
        { role: "assistant", content: "Hi {{user}}" },
        { role: "user", content: "Tell me more" },
    ],
    bias: {},
    useStreaming: false,
});

// ---------------------------------------------------------------------------------------------
// The shared expected values (the browser oracle's recorded output; see the header of `llmProviderAdapters.test.ts`).

/** `prompt()` as the Anthropic adapter sends it (the system message is `system`). */
export const ANTHROPIC_MESSAGES = [
    { role: "user", content: [{ type: "text", text: "Hello {{char}}" }] },
    { role: "assistant", content: [{ type: "text", text: "Hi {{user}}" }] },
    { role: "user", content: [{ type: "text", text: "Tell me more" }] },
];
/** `prompt()` as the Google adapter sends it (the system message is `systemInstruction`). */
export const GOOGLE_CONTENTS = [
    { role: "user", parts: [{ text: "Hello {{char}}" }] },
    { role: "model", parts: [{ text: "Hi {{user}}" }] },
    { role: "user", parts: [{ text: "Tell me more" }] },
];
export const GOOGLE_GENERATION = {
    maxOutputTokens: 300,
    temperature: 0.7,
    topP: 1,
    presencePenalty: 0.7,
    frequencyPenalty: 0.7,
    thinkingConfig: { thinkingBudget: null, includeThoughts: true },
};
const GOOGLE_SAFETY = [
    { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
    { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
    { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
    { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
    { category: "HARM_CATEGORY_CIVIC_INTEGRITY", threshold: "BLOCK_NONE" },
];
const GOOGLE_SYSTEM = { parts: [{ text: "Be brief." }] };
export const GOOGLE_BODY = {
    contents: GOOGLE_CONTENTS,
    generation_config: GOOGLE_GENERATION,
    safetySettings: GOOGLE_SAFETY,
    systemInstruction: GOOGLE_SYSTEM,
};
export const ROLL_DICE: ToolDescriptor = {
    name: "rollDice",
    description: "roll",
    inputSchema: { type: "object", properties: { sides: { type: "number" } } },
};
