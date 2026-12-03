import {
    resolveCustomEmbeddingsTarget,
    resolveDeepLXTarget,
    resolveNovelAIImageTarget,
    resolveOpenAICompatImageTarget,
    normalizeOpenAITTSBaseURL,
    resolveOpenAITTSTarget,
} from "../../../shared/auxTargets.ts";
import type { Credential } from "../../../shared/database.ts";
import { CHARACTER_TTS_CREDENTIAL_TYPES, type CredentialSlotName } from "../../../shared/llm/credentialSlots.ts";
import type { ResolvedCredential } from "./credentials.ts";

/**
 * Allowlisted credential injection plans for auxiliary requests in server/src/routes/proxy.ts.
 * Each operation fixes a method and secret placement, with either an HTTPS origin/path/query
 * allowlist or an endpoint resolved from stored settings. Planning rejects URL credentials,
 * mismatched endpoints/methods, and missing keys. It strips caller credential headers and, on
 * fixed-host rows, credential query fields, refusing unlisted query parameters. Only rows
 * with a credential slot accept a profile resolved by server/src/app.ts. A successful plan also
 * returns stored/injected secret spellings for response redaction; this module performs no I/O.
 */

/** A profile's binding resolved by the app against stored records, never a caller-supplied key. */
export type AuxCredential = { slot: CredentialSlotName | null; credential: ResolvedCredential } | { error: string };

/**
 * The auxiliary operations of `/proxy2`: a `risu-aux-op` header names one row, and the server
 * sends the request with its stored credential. Rows cover speech synthesis and voice/model lists
 * (`tts.ts`, `CharConfig.svelte`), image generation (`stableDiff.ts`, `ImageGenerationSettings.svelte`),
 * translation (`translator.ts`), memory embeddings (`hypamemory.ts`, `contextualEmbedding.ts`), and
 * web search (`googlesearchclient.ts`), plus Whisper and model discovery, account, and token count
 * calls. The endpoint is fixed or resolved from stored settings; `src/ts/network/auxFetch.ts` is
 * the tab transport for credentialed auxiliary operations. The `openai-completions` row has no
 * tab caller: a job's memory completion posts to OpenAI directly with the stored key
 * (`server/src/prompt/runner.ts`). `google-count-tokens` also has no current tab caller;
 * token counts use the server token routes. Both rows retain their JSON response contract.
 */
export type AuxOpName =
    | "openai-tts-character"
    | "openai-tts"
    | "openai-dalle"
    | "openai-whisper"
    | "openai-embeddings"
    | "openai-completions"
    | "google-imagen"
    // The browser's model discovery, account, and count calls.
    | "google-models"
    | "anthropic-models"
    | "openai-models"
    | "openrouter-providers"
    | "openrouter-models"
    | "nanogpt-balance"
    | "nanogpt-subscription"
    | "nanogpt-subscription-models"
    | "nanogpt-model-providers"
    | "nanogpt-models"
    | "ollama-cloud-tags"
    | "google-count-tokens"
    | "elevenlabs-tts"
    | "elevenlabs-voices"
    | "novelai-tts"
    | "huggingface-tts"
    | "fishspeech-tts"
    | "fishspeech-models"
    | "stability-image"
    | "fal-image"
    | "wavespeed-models"
    | "wavespeed-submit"
    | "wavespeed-result"
    | "voyage-embeddings"
    | "voyage-contextual-embeddings"
    | "deepl-translate"
    | "deepl-free-translate"
    | "google-search"
    | "novelai-image"
    | "openai-compat-image"
    | "custom-embeddings"
    | "deeplx-translate";

/** Stored settings and optional character records, kept separate so provider fields cannot collide. */
export type AuxRecords = {
    llmSecrets: Record<string, unknown>;
    secrets: Record<string, unknown>;
    memoryTranslateMedia: Record<string, unknown>;
    character?: Record<string, unknown>;
    credentials?: readonly Credential[];
};

type AuxInjection = { header: string; prefix: string } | { query: "key" };

type AuxOp = {
    method: "GET" | "POST";
    /** How the tab reads a successful answer, independent of the upstream Content-Type. */
    response: "json" | "text" | "binary";
    slot?: CredentialSlotName;
    secret: (records: AuxRecords) => unknown;
    inject: AuxInjection;
} & (
    | {
          origin: string;
          path: RegExp;
          /** Query parameters admitted after stripping caller `key`, `api_key`, and `token`. */
          query?: readonly string[];
          target?: never;
      }
    | {
          target: { url: (records: AuxRecords) => unknown; resolve: (url: string) => string };
          origin?: never;
          path?: never;
          query?: never;
      }
);

const field = (record: unknown, name: string): unknown =>
    record && typeof record === "object" ? (record as Record<string, unknown>)[name] : undefined;
const googleKey = (s: AuxRecords) => field(s.llmSecrets?.google, "accessToken");

const OPENAI = "https://api.openai.com";
const GOOGLE = "https://generativelanguage.googleapis.com";
const NANOGPT = "https://nano-gpt.com";
const OPENROUTER = "https://openrouter.ai";

/**
 * Endpoint, credential-slot, injection, and response-reading rules used by `planAuxOp`.
 * JSON/text rows are inspected regardless of Content-Type; binary successes are inspected only
 * when labeled as JSON, text, or XML. Other binary bodies stream without credential inspection.
 * Request-body notes identify the largest caller payload shape, not a provider limit. All bodies
 * share /proxy2's configurable cap (100 MiB by default, app.ts MAX_BODY_BYTES and limitedBody).
 */
export const AUX_OPS: Record<AuxOpName, AuxOp> = {
    "openai-tts-character": {
        response: "binary",
        method: "POST",
        target: {
            url: (s) => {
                const url = field(s.character?.oaiTTSConfig, "baseURL");
                return typeof url === "string" || url == null ? normalizeOpenAITTSBaseURL(url ?? undefined) : url;
            },
            resolve: resolveOpenAITTSTarget,
        },
        secret: (s) => {
            const config = s.character?.oaiTTSConfig;
            const id = field(config, "credentialId");
            if (field(config, "enabled") !== true || typeof id !== "string" || !id) return undefined;
            const credential = s.credentials?.find((entry) => entry.id === id);
            if (!credential || !CHARACTER_TTS_CREDENTIAL_TYPES.includes(credential.type)) return undefined;
            return field(field(s.llmSecrets.credentials, id), "key");
        },
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "openai-tts": {
        response: "binary",
        origin: OPENAI,
        method: "POST",
        path: /^\/v1\/audio\/speech$/,
        secret: (s) => s.llmSecrets?.openAIKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "openai-dalle": {
        response: "json",
        origin: OPENAI,
        method: "POST",
        path: /^\/v1\/images\/generations$/,
        secret: (s) => s.llmSecrets?.openAIKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "openai-whisper": {
        response: "text",
        origin: OPENAI,
        method: "POST",
        path: /^\/v1\/audio\/transcriptions$/,
        secret: (s) => s.llmSecrets?.openAIKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "openai-embeddings": {
        response: "json",
        origin: OPENAI,
        method: "POST",
        path: /^\/v1\/embeddings$/,
        secret: (s) => s.llmSecrets?.supaMemoryKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "openai-completions": {
        response: "json",
        origin: OPENAI,
        method: "POST",
        path: /^\/v1\/completions$/,
        secret: (s) => s.llmSecrets?.supaMemoryKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "google-imagen": {
        response: "json",
        origin: GOOGLE,
        method: "POST",
        path: /^\/v1beta\/models\/[A-Za-z0-9._-]+:predict$/,
        secret: googleKey,
        inject: { query: "key" },
    },
    "google-models": {
        response: "json",
        slot: "google",
        origin: GOOGLE,
        method: "GET",
        path: /^\/v1beta\/models$/,
        secret: googleKey,
        inject: { query: "key" },
    },
    "anthropic-models": {
        response: "json",
        slot: "anthropic",
        origin: "https://api.anthropic.com",
        method: "GET",
        path: /^\/v1\/models$/,
        secret: (s) => s.llmSecrets?.claudeAPIKey,
        inject: { header: "x-api-key", prefix: "" },
    },
    "openai-models": {
        response: "json",
        slot: "openai",
        origin: OPENAI,
        method: "GET",
        path: /^\/v1\/models$/,
        secret: (s) => s.llmSecrets?.openAIKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "openrouter-providers": {
        response: "json",
        slot: "openrouter",
        origin: OPENROUTER,
        method: "GET",
        path: /^\/api\/v1\/providers$/,
        secret: (s) => s.llmSecrets?.openrouterKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "openrouter-models": {
        response: "json",
        slot: "openrouter",
        origin: OPENROUTER,
        method: "GET",
        path: /^\/api\/v1\/models$/,
        secret: (s) => s.llmSecrets?.openrouterKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "nanogpt-balance": {
        response: "json",
        slot: "nanogpt",
        origin: NANOGPT,
        method: "POST",
        path: /^\/api\/check-balance$/,
        secret: (s) => s.llmSecrets?.nanogptKey,
        inject: { header: "x-api-key", prefix: "" },
    },
    "nanogpt-subscription": {
        response: "json",
        slot: "nanogpt",
        origin: NANOGPT,
        method: "GET",
        path: /^\/api\/subscription\/v1\/usage$/,
        secret: (s) => s.llmSecrets?.nanogptKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "nanogpt-subscription-models": {
        response: "json",
        slot: "nanogpt",
        origin: NANOGPT,
        method: "GET",
        path: /^\/api\/subscription\/v1\/models$/,
        query: ["detailed"],
        secret: (s) => s.llmSecrets?.nanogptKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "nanogpt-model-providers": {
        response: "json",
        slot: "nanogpt",
        origin: NANOGPT,
        method: "GET",
        path: /^\/api\/models\/[^/]+\/providers$/,
        secret: (s) => s.llmSecrets?.nanogptKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "nanogpt-models": {
        response: "json",
        slot: "nanogpt",
        origin: NANOGPT,
        method: "GET",
        path: /^\/api\/personalized\/v1\/models$/,
        query: ["detailed"],
        secret: (s) => s.llmSecrets?.nanogptKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "ollama-cloud-tags": {
        response: "json",
        slot: "ollama",
        origin: "https://ollama.com",
        method: "GET",
        path: /^\/api\/tags$/,
        secret: (s) => s.llmSecrets?.ollamaApiKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    "google-count-tokens": {
        response: "json",
        origin: GOOGLE,
        method: "POST",
        path: /^\/v1beta\/models\/[A-Za-z0-9._-]+:countTokens$/,
        secret: googleKey,
        inject: { query: "key" },
    },
    // Body: synthesis text and model JSON (src/ts/process/tts.ts, elevenlab branch).
    "elevenlabs-tts": {
        response: "binary",
        origin: "https://api.elevenlabs.io",
        method: "POST",
        path: /^\/v1\/text-to-speech\/[^/]+$/,
        secret: (s) => s.secrets.elevenLabKey,
        inject: { header: "xi-api-key", prefix: "" },
    },
    // No body: GET voice list (src/ts/process/tts.ts, getElevenTTSVoices).
    "elevenlabs-voices": {
        response: "json",
        origin: "https://api.elevenlabs.io",
        method: "GET",
        path: /^\/v1\/voices$/,
        secret: (s) => s.secrets.elevenLabKey,
        inject: { header: "xi-api-key", prefix: "" },
    },
    // No body: synthesis text is in the query (src/ts/process/tts.ts, novelai branch).
    "novelai-tts": {
        response: "binary",
        origin: "https://api.novelai.net",
        method: "GET",
        path: /^\/ai\/generate-voice$/,
        query: ["text", "voice", "seed", "opus", "version"],
        secret: (s) => s.secrets.NAIApiKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // Body: synthesis text JSON (src/ts/process/tts.ts, huggingface branch).
    "huggingface-tts": {
        response: "binary",
        origin: "https://api-inference.huggingface.co",
        method: "POST",
        path: /^\/models\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?$/,
        secret: (s) => s.secrets.huggingfaceKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // Body: text, reference id, and synthesis options JSON (src/ts/process/tts.ts, fishspeech branch).
    "fishspeech-tts": {
        response: "binary",
        origin: "https://api.fish.audio",
        method: "POST",
        path: /^\/v1\/tts$/,
        secret: (s) => s.secrets.fishSpeechKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // No body: GET model list (src/lib/SideBars/CharConfig.svelte, getFishSpeechModels).
    "fishspeech-models": {
        response: "json",
        origin: "https://api.fish.audio",
        method: "GET",
        path: /^\/model$/,
        query: ["self"],
        secret: (s) => s.secrets.fishSpeechKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // Body: multipart prompt/options, potentially an init image; bytes pass unchanged (stableDiff.ts, stability).
    "stability-image": {
        response: "binary",
        origin: "https://api.stability.ai",
        method: "POST",
        path: /^\/v2beta\/stable-image\/generate\/(core|ultra|sd3)$/,
        secret: (s) => s.secrets.stabilityKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // Body: prompt/options and optional LoRA URLs JSON (src/ts/process/stableDiff.ts, fal branch).
    "fal-image": {
        response: "json",
        origin: "https://fal.run",
        method: "POST",
        path: /^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/,
        secret: (s) => s.secrets.falToken,
        inject: { header: "authorization", prefix: "Key " },
    },
    // No body: GET model list (src/lib/Setting/Pages/ImageGenerationSettings.svelte, fetchWavespeedModels).
    "wavespeed-models": {
        response: "json",
        origin: "https://api.wavespeed.ai",
        method: "GET",
        path: /^\/api\/v3\/models$/,
        secret: (s) => field(s.secrets.wavespeedImage, "key"),
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // Body: JSON with a base64 reference image, no recorded maximum (stableDiff.ts:961, wavespeed).
    // Match the parsed pathname: dot segments cannot bypass the media/predictions namespace exclusion.
    "wavespeed-submit": {
        response: "json",
        origin: "https://api.wavespeed.ai",
        method: "POST",
        path: /^\/api\/v3\/(?!(?:media|predictions)(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/,
        secret: (s) => field(s.secrets.wavespeedImage, "key"),
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // No body: GET prediction poll (stableDiff.ts, wavespeed); output URLs are downloaded without a key.
    "wavespeed-result": {
        response: "json",
        origin: "https://api.wavespeed.ai",
        method: "GET",
        path: /^\/api\/v3\/predictions\/[^/]+\/result$/,
        secret: (s) => field(s.secrets.wavespeedImage, "key"),
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // Body: input text batch and model JSON (src/ts/process/memory/hypamemory.ts, voyageEmbeds).
    "voyage-embeddings": {
        response: "json",
        origin: "https://api.voyageai.com",
        method: "POST",
        path: /^\/v1\/embeddings$/,
        secret: (s) => s.secrets.voyageApiKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // Body: grouped text JSON, normally <=1,000 groups/16,000 chunks; an oversized group stays whole
    // (src/ts/process/memory/contextualEmbedding.ts, batchGroups). No byte maximum recorded by the caller.
    "voyage-contextual-embeddings": {
        response: "json",
        origin: "https://api.voyageai.com",
        method: "POST",
        path: /^\/v1\/contextualizedembeddings$/,
        secret: (s) => s.secrets.voyageApiKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // Body: translation text array and language JSON (src/ts/translator/translator.ts, deepl branch).
    "deepl-translate": {
        response: "json",
        origin: "https://api.deepl.com",
        method: "POST",
        path: /^\/v2\/translate$/,
        secret: (s) => field(s.secrets.deeplOptions, "key"),
        inject: { header: "authorization", prefix: "DeepL-Auth-Key " },
    },
    // Body: translation text array and language JSON (src/ts/translator/translator.ts, deepl freeApi).
    "deepl-free-translate": {
        response: "json",
        origin: "https://api-free.deepl.com",
        method: "POST",
        path: /^\/v2\/translate$/,
        secret: (s) => field(s.secrets.deeplOptions, "key"),
        inject: { header: "authorization", prefix: "DeepL-Auth-Key " },
    },
    // No body: web/image GET search parameters (src/ts/process/mcp/googlesearchclient.ts, buildSearchUrl).
    "google-search": {
        response: "json",
        origin: "https://customsearch.googleapis.com",
        method: "GET",
        path: /^\/customsearch\/v1$/,
        query: [
            "cx",
            "q",
            "num",
            "start",
            "safe",
            "dateRestrict",
            "siteSearch",
            "fileType",
            "hl",
            "searchType",
            "imgSize",
            "imgType",
            "imgColorType",
        ],
        secret: (s) => field(s.secrets.googleSearchCredentials, "apiKey"),
        inject: { query: "key" },
    },
    // Body: prompt/options JSON with base64 init/reference images (src/ts/process/stableDiff.ts, novelai).
    "novelai-image": {
        response: "binary",
        method: "POST",
        target: { url: (s) => s.memoryTranslateMedia.NAIImgUrl, resolve: resolveNovelAIImageTarget },
        secret: (s) => s.secrets.NAIApiKey,
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // Body: prompt, model, size, and quality JSON (src/ts/process/stableDiff.ts, openai-compat branch).
    "openai-compat-image": {
        response: "json",
        method: "POST",
        target: { url: (s) => field(s.secrets.openaiCompatImage, "url"), resolve: resolveOpenAICompatImageTarget },
        secret: (s) => field(s.secrets.openaiCompatImage, "key"),
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // Body: input text batch and optional model JSON (src/ts/process/memory/hypamemory.ts, custom branch).
    "custom-embeddings": {
        response: "json",
        method: "POST",
        target: { url: (s) => field(s.secrets.hypaCustomSettings, "url"), resolve: resolveCustomEmbeddingsTarget },
        secret: (s) => field(s.secrets.hypaCustomSettings, "key"),
        inject: { header: "authorization", prefix: "Bearer " },
    },
    // Body: text and source/target language JSON (src/ts/translator/translator.ts, deeplX branch).
    "deeplx-translate": {
        response: "json",
        method: "POST",
        target: { url: (s) => field(s.secrets.deeplXOptions, "url"), resolve: resolveDeepLXTarget },
        secret: (s) => field(s.secrets.deeplXOptions, "token"),
        inject: { header: "authorization", prefix: "Bearer " },
    },
};

/** A credential-injected URL/headers and redaction secrets, or a refusal returned to the caller as HTTP 400. */
export type AuxOpPlan =
    | {
          ok: true;
          url: string;
          headers: Headers;
          response: AuxOp["response"];
          /** Every form of the credential the response must not carry: as stored and as injected. */
          secrets: string[];
      }
    | { ok: false; status: 400; error: string };

/**
 * Checks a request against its row and returns the upstream URL and headers with the credential
 * set: the method must match, and the URL must have no userinfo. Fixed-host rows check the parsed
 * origin/path and query allowlist, removing caller `key`, `api_key`, and `token` parameters.
 * Stored-target rows resolve the current records' URL and compare canonical URL hrefs; only
 * HTTP(S) endpoints are admitted, and their stored queries are preserved without re-encoding.
 * Caller credential headers are stripped on every row. Keys come from the separate `llmSecrets`
 * and `secrets` records; the NovelAI image URL comes from `memoryTranslateMedia`. Header keys
 * are trimmed, then validated as header values; invalid values and header insertion failures
 * return a fixed refusal without exposing the credential. Query keys retain their whitespace.
 *
 * `profile` is the stored profile's credential decision, when the request names one (`risu-aux-profile`), resolved by
 * `server/src/app.ts` `auxCredential` with `resolveCredential` over the stored records. Only the rows with a `slot`
 * accept a profile: the five NanoGPT rows (`nanogpt`), `ollama-cloud-tags` (`ollama`), and the OpenRouter models and
 * providers rows (`openrouter`), and Google, Anthropic, and OpenAI model discovery (`google`, `anthropic`, `openai`).
 * A profile on any other row, a profile whose slot differs, or a binding other than a key or default refuses (400).
 * Only `openai-tts-character` accepts `characterId`, decoded and validated by the route. It requires that stored
 * character's enabled config and OpenAI/custom named key, and uses its stored base URL (blank means official).
 * An invalid binding refuses with generation's refusal message, never a default key. An unbound profile keeps the
 * row's default; a bound key replaces the row's secret and so joins the plan's redaction `secrets`.
 */
export function planAuxOp(
    name: string,
    target: string,
    method: string,
    headers: Headers,
    records: AuxRecords,
    profile?: AuxCredential,
    characterId?: string,
): AuxOpPlan {
    const op = Object.hasOwn(AUX_OPS, name) ? AUX_OPS[name as AuxOpName] : undefined;
    if (!op) {
        return { ok: false, status: 400, error: `Unknown auxiliary operation ${name}` };
    }
    if (characterId !== undefined && name !== "openai-tts-character") {
        return { ok: false, status: 400, error: `${name} does not take a character` };
    }
    if (name === "openai-tts-character" && (characterId === undefined || records.character?.chaId !== characterId)) {
        return { ok: false, status: 400, error: "The character no longer exists" };
    }
    let url: URL;
    try {
        url = new URL(target);
    } catch {
        return { ok: false, status: 400, error: "The auxiliary operation's URL is invalid" };
    }
    if (url.username || url.password) {
        return { ok: false, status: 400, error: `The URL is not the ${name} endpoint` };
    }
    if (op.target) {
        const stored = op.target.url(records);
        if (typeof stored !== "string" || stored.trim() === "") {
            return { ok: false, status: 400, error: `No URL is stored for ${name}` };
        }
        let endpoint: URL;
        try {
            endpoint = new URL(op.target.resolve(stored));
        } catch {
            return { ok: false, status: 400, error: `The stored URL for ${name} is invalid` };
        }
        if (
            !["http:", "https:"].includes(endpoint.protocol) ||
            endpoint.username ||
            endpoint.password ||
            url.href !== endpoint.href
        ) {
            return { ok: false, status: 400, error: `The URL is not the ${name} endpoint` };
        }
        // Dispatch the resolved stored endpoint. Its query must not pass through URLSearchParams,
        // whose serialization would rewrite encodings even when deleting an absent parameter.
        url = endpoint;
    } else if (url.origin !== op.origin || !op.path.test(url.pathname)) {
        return { ok: false, status: 400, error: `The URL is not the ${name} endpoint` };
    }
    if (method.toUpperCase() !== op.method) {
        return { ok: false, status: 400, error: `${name} takes ${op.method}` };
    }
    let secret = op.secret(records);
    if (profile) {
        if (!op.slot) {
            return { ok: false, status: 400, error: `${name} does not take a model profile` };
        }
        if ("error" in profile) {
            return { ok: false, status: 400, error: profile.error };
        }
        if (profile.credential.kind === "refused") {
            return { ok: false, status: 400, error: profile.credential.message };
        }
        if (profile.slot !== op.slot) {
            return { ok: false, status: 400, error: `The model profile does not use the ${op.slot} credential slot` };
        }
        if (profile.credential.kind === "key") {
            secret = profile.credential.key;
        } else if (profile.credential.kind !== "default") {
            return { ok: false, status: 400, error: `${name} requires an API key` };
        }
    }
    if (typeof secret !== "string" || secret.trim() === "") {
        return { ok: false, status: 400, error: `No credential is stored for ${name}` };
    }
    const out = new Headers(headers);
    for (const header of [
        "authorization",
        "x-api-key",
        "xi-api-key",
        "x-goog-api-key",
        "api-key",
        "risu-aux-op",
        "risu-aux-profile",
        "risu-aux-character",
    ]) {
        out.delete(header);
    }
    if (!op.target) {
        for (const param of ["key", "api_key", "token"]) {
            url.searchParams.delete(param);
        }
        for (const param of url.searchParams.keys()) {
            if (!(op.query ?? []).includes(param)) {
                return { ok: false, status: 400, error: `${name} takes no ${param} parameter` };
            }
        }
    }
    const injected = "query" in op.inject ? secret : secret.trim();
    if ("header" in op.inject) {
        const value = op.inject.prefix + injected;
        const refusal = {
            ok: false,
            status: 400,
            error: `The stored credential for ${name} cannot be sent as a header`,
        } as const;
        if (/[\x00\r\n\u0100-\uFFFF]/.test(value)) {
            return refusal;
        }
        try {
            out.set(op.inject.header, value);
        } catch {
            // Headers implementations may include the raw value in their exception message.
            return refusal;
        }
    } else {
        url.searchParams.set(op.inject.query, injected);
    }
    return { ok: true, url: url.toString(), headers: out, response: op.response, secrets: [secret, injected] };
}
