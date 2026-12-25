// The wire contract of `POST /api/llm/request`: the request body the client transport sends, the
// SSE events the server answers with, and the callback answers. Both runtimes compile this file;
// keep it free of DOM types and runes.

import type { LLMFormat, LLMTokenizer } from "../llm.ts";
import type { OpenAIChat } from "../openai.ts";

export type ModelModeExtended = "model" | "submodel" | "memory" | "emotion" | "otherAx" | "translate";

export const MODEL_MODES: readonly ModelModeExtended[] = [
    "model",
    "submodel",
    "memory",
    "emotion",
    "otherAx",
    "translate",
];

/**
 * What made a request: a job's reply (`send`), its memory, emotion, and IGP requests, a trigger's
 * `runLLM`, a Lua `LLM`/`axLLM`/`simpleLLM`, the `internal:aiaccess` MCP, a server translation, or
 * a tab's own `POST /api/llm/request`.
 */
export type RequestSource = "send" | "memory" | "emotion" | "igp" | "trigger" | "lua" | "mcp" | "translation" | "tab";

export const REQUEST_SOURCES: readonly RequestSource[] = [
    "send",
    "memory",
    "emotion",
    "igp",
    "trigger",
    "lua",
    "mcp",
    "translation",
    "tab",
];

/** An MCP tool as the adapters send it to a provider (`MCPTool` without its annotations). */
export type ToolDescriptor = { name: string; description: string; inputSchema: unknown };

export type RPCToolCallContent =
    | { type: "text"; text: string }
    | { type: "image" | "audio"; data: string; mimeType: string }
    | { type: "resource_link"; uri: string; name: string; mimeType?: string }
    | { type: "resource"; resource: { uri: string; mimeType: string; text: string } };

/** A remembered tool call (`src/ts/process/mcp/mcp.ts` `toolCallData`). */
export type ToolCallRecord = {
    call: { id: string; name: string; arg: any };
    response: RPCToolCallContent[];
};

/**
 * Cumulative text by choice index. A key that starts with `__` is metadata: `__endReason` carries the answer's
 * `endReason` (`BufferedResponse`).
 */
export interface StreamResponseChunk {
    [key: string]: string;
}

export type RequestSpecial = { emotion?: string };

/** `requestDataResponse` without the streaming variant's stream. */
export type BufferedResponse =
    | {
          type: "success" | "fail";
          result: string;
          /** Set only when a token limit cut the answer off. Without it an answer counts as complete. */
          endReason?: "length";
          noRetry?: boolean;
          /**
           * Non-enumerable marker set via `withNoFallback` on structural/lifecycle refusals (missing primary
           * profile/binding, abort, server shutdown, tool-after-dispatch) so callers skip fallback without
           * altering the serialized response shape.
           */
          noFallback?: boolean;
          special?: RequestSpecial;
          failByServerError?: boolean;
          model?: string;
      }
    | {
          type: "multiline";
          result: ["user" | "char", string][];
          /** The first choice's. */
          endReason?: "length";
          special?: RequestSpecial;
          model?: string;
      };

/** Marks a refusal response as non-fallback using a non-enumerable property so wire and equality shapes stay unchanged. */
export function withNoFallback<T extends object>(response: T): T {
    Object.defineProperty(response, "noFallback", { value: true, enumerable: false, configurable: true });
    return response;
}

/** Copies the non-enumerable `noFallback` flag from `source` onto `target` across object spreads. */
export function preserveNoFallback<T extends object>(source: object, target: T): T {
    return "noFallback" in source && (source as { noFallback?: boolean }).noFallback === true
        ? withNoFallback(target)
        : target;
}

/** Serializable request fields accepted by the server, including fields used only by server jobs. */
export type RequestArgs = {
    formated: OpenAIChat[];
    bias: { [key: number]: number };
    biasString?: [string, number][];
    temperature?: number;
    maxTokens?: number;
    PresensePenalty?: number;
    frequencyPenalty?: number;
    useStreaming?: boolean;
    forceStreaming?: boolean;
    isGroupChat?: boolean;
    continue?: boolean;
    chatId?: string;
    chatRef?: { chaId: string; chatId: string } | null;
    noMultiGen?: boolean;
    schema?: string;
    extractJson?: string;
    imageResponse?: boolean;
    previewBody?: boolean;
    staticModel?: string;
    /**
     * A model profile the request runs on instead of its mode's slot (a translator step's model). A
     * missing profile refuses; it never falls back to the slot.
     */
    profileId?: string;
    /**
     * Set by the requests whose answer a person reads as it is (the reply, Iris): what the model writes before a tool
     * call belongs to that answer. True also stores each call and leaves its marker in the text. Absent, the caller
     * wants the last answer alone.
     */
    rememberToolUsage?: boolean;
    /** An automatically listed empty MCP set still permits configured provider tools. */
    allowConfiguredTools?: boolean;
};

export const REQUEST_ARG_KEYS = [
    "formated",
    "bias",
    "biasString",
    "temperature",
    "maxTokens",
    "PresensePenalty",
    "frequencyPenalty",
    "useStreaming",
    "forceStreaming",
    "isGroupChat",
    "continue",
    "chatId",
    "chatRef",
    "noMultiGen",
    "schema",
    "extractJson",
    "imageResponse",
    "previewBody",
    "staticModel",
    "profileId",
    "rememberToolUsage",
    "allowConfiguredTools",
] as const satisfies readonly (keyof RequestArgs)[];

export type LlmRequestBody = {
    clientId: string;
    mode: ModelModeExtended;
    /** The ids the request reads its settings by; the client resolved its selection fallback. */
    context: {
        /** The prompt preset. */
        presetId: string;
        /** The model preset. */
        modelPresetId: string;
        /** The effective persona (bound to the chat, else selected), whose name is `getUserName()`. */
        personaId: string;
        /** The tab's selected persona. */
        selectedPersonaId: string;
        /** The tab's selected character, whose name most adapters use. */
        selectedCharacterId: string | null;
        /** `arg.currentChar` (a group's replying member), whose name Ollama uses. */
        speakerId: string | null;
        /** Whether the tab's main model (`getModelInfo(db.aiModel)`) takes images (`supportsInlayImage`). */
        mainModel: { imageInput: boolean };
        /**
         * The tab's `tabTokenScope` captured when the request started (`src/ts/tokenizer.ts`): the
         * server tokenizes bias strings with that main model and its settings, whatever model and
         * preset the request uses.
         */
        tokenizer: {
            aiModel: string;
            currentPluginProvider: string;
            modelTokenizer: LLMTokenizer;
            modelInternalID?: string;
            /** The legacy plugin provider's declared tokenizer (`pluginHooks.providerOptions`), or `"none"`. */
            pluginTokenizer: string;
            customTokenizer: string;
            googleClaudeTokenizing: boolean;
            useTokenizerCaching: boolean;
        };
    };
    arg: RequestArgs;
    tools: ToolDescriptor[];
    /** OOC and older tabs supply remembered calls by the marker's inner text. */
    toolRecords: Record<string, ToolCallRecord>;
    /** Resolve prompt markers from the request chat's stored metadata after the tab has flushed saves. */
    readStoredToolRecords?: boolean;
    /**
     * The job callback this request runs inside, if any: the plugin call context's `channelCall`, set
     * only for a hook the job channel runs (never for a request the tab's UI starts).
     */
    channelCall?: { jobId: string; callbackId: string };
};

/** A Gemini thought signature stored as an inlay (`src/ts/process/files/inlays.ts`). */
export type InlaySignature = {
    signatures: { type: "function" | "text"; content: string }[];
    sourceFormat: LLMFormat;
    source: string;
};

export type LlmInlayEvent =
    | { kind: "signature"; id: string; signature: InlaySignature }
    | { kind: "image"; id: string; mimeType: string; data: string }
    | { kind: "audio"; id: string; name: string; ext: string; data: string };

export type LlmCallbackName = "mcpTool" | "cbs";

export type LlmCallbackPayloads = {
    mcpTool: { name: string; args: unknown };
    /** `risuChatParser(text, chatRef ? { chatRef } : undefined)` with the request's preset and persona. */
    cbs: { text: string; chatRef: { chaId: string; chatId: string } | null };
};

/** The server's events, one JSON object per SSE `data:` line, in order. */
export type LlmRequestEvent =
    | { type: "accepted"; id: string }
    | { type: "log"; entry: unknown }
    | { type: "notice"; kind: "alertError"; message: string }
    | { type: "inlay"; inlay: LlmInlayEvent }
    | { type: "toolRecord"; record: ToolCallRecord }
    | {
          [N in LlmCallbackName]: { type: "callback"; id: string; name: N; payload: LlmCallbackPayloads[N] };
      }[LlmCallbackName]
    | { type: "result"; response: BufferedResponse; noFallback?: true }
    | { type: "streaming"; special?: RequestSpecial; model?: string }
    | { type: "chunk"; set?: Record<string, string>; append?: Record<string, string>; remove?: string[] }
    /** OobaLegacy enqueues its cumulative text as a string, not a chunk map; it travels as it is. */
    | { type: "chunkText"; value: string }
    | { type: "end" }
    | { type: "error"; message: string };

export type LlmCallbackAnswer =
    | { callbackId: string; outcome: "answered"; value: unknown }
    | { callbackId: string; outcome: "failed"; error: string };

/** How long the server waits for one callback answer (absolute, from the event). */
export const LLM_CALLBACK_TIMEOUT_MS = 60_000;
