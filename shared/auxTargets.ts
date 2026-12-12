import { SECRET_QUERY_FIELDS } from "./logRedaction.ts";

/**
 * Pure endpoint builders for auxiliary providers with a stored URL. Keep the callers' string
 * operations, including their trailing-slash quirks; URL parsing and admission belong to the server.
 */

/** NovelAI image settings hold the complete endpoint, including any surrounding whitespace. */
export function resolveNovelAIImageTarget(url: string): string {
    return url;
}

/** OpenAI-compatible image settings hold the complete endpoint, used as stored. */
export function resolveOpenAICompatImageTarget(url: string): string {
    return url;
}

/** Keep query and fragment bytes intact when appending to the tab's custom embedding path. */
export function resolveCustomEmbeddingsTarget(url: string): string {
    url = url.trim();
    const [path] = url.split(/[?#]/, 1);
    return path.endsWith("/embeddings") ? url : path.replace(/\/$/, "") + "/embeddings" + url.slice(path.length);
}

/** Input to the custom vector cache digest. Preserve routing parameter order and duplicates, omitting credentials. */
export function customEmbeddingRoute(url: URL): string {
    return JSON.stringify([
        url.protocol,
        url.host,
        url.pathname,
        [...url.searchParams].filter(([name]) => !SECRET_QUERY_FIELDS.has(name.toLowerCase())),
    ]);
}

/** Matches translator.ts: remove one trailing slash before checking for the translate suffix. */
export function resolveDeepLXTarget(url: string): string {
    url = url.replace(/\/$/, "");
    return url.endsWith("/translate") ? url : url + "/translate";
}

/** Character speech uses the official endpoint when its base URL is blank. */
export function normalizeOpenAITTSBaseURL(url?: string): string {
    return (url?.trim() || "https://api.openai.com/v1").replace(/\/+$/, "");
}

export function resolveOpenAITTSTarget(url?: string): string {
    return normalizeOpenAITTSBaseURL(url) + "/audio/speech";
}
