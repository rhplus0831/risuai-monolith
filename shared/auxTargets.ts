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

/** Matches hypamemory.ts: trim first, then append after removing just one trailing slash. */
export function resolveCustomEmbeddingsTarget(url: string): string {
    url = url.trim();
    return url.endsWith("/embeddings") ? url : url.replace(/\/$/, "") + "/embeddings";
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
