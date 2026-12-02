import type { Options } from "html-to-image/es/types";

// Vite routes html-to-image resource reads here so captures share one bounded cache.
const MAX_RESOURCE_BYTES = 16 * 1024 * 1024;
const MAX_RESOURCES = 256;
const cache = new Map<string, { dataUrl: string; bytes: number }>();
let cacheBytes = 0;
let cacheGeneration = 0;

export function clearHtmlToImageResourceCache(): void {
    cacheGeneration++;
    cache.clear();
    cacheBytes = 0;
}

export function isDataUrl(url: string): boolean {
    return url.startsWith("data:");
}

export function makeDataUrl(content: string, mimeType: string): string {
    return `data:${mimeType};base64,${content}`;
}

export async function fetchAsDataURL<T>(
    url: string,
    init: RequestInit | undefined,
    process: (data: { res: Response; result: string }) => T,
): Promise<T> {
    const res = await fetch(url, init);
    if (res.status === 404) throw new Error(`Resource "${res.url}" not found`);
    const blob = await res.blob();
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = reject;
        reader.onloadend = () => {
            try {
                resolve(process({ res, result: reader.result as string }));
            } catch (error) {
                reject(error);
            }
        };
        reader.readAsDataURL(blob);
    });
}

function resourceKey(url: string, contentType: string | undefined, includeQueryParams?: boolean): string {
    let key = includeQueryParams ? url : url.replace(/\?.*/, "");
    if (/ttf|otf|eot|woff2?/i.test(key)) key = key.replace(/.*\//, "");
    return contentType ? `[${contentType}]${key}` : key;
}

export async function resourceToDataURL(
    resourceUrl: string,
    contentType: string | undefined,
    options: Options,
): Promise<string> {
    const key = resourceKey(resourceUrl, contentType, options.includeQueryParams);
    const cached = cache.get(key);
    if (cached) {
        cache.delete(key);
        cache.set(key, cached);
        return cached.dataUrl;
    }

    const generation = cacheGeneration;
    if (options.cacheBust) resourceUrl += (resourceUrl.includes("?") ? "&" : "?") + Date.now();
    let dataUrl: string;
    try {
        const content = await fetchAsDataURL(resourceUrl, options.fetchRequestInit, ({ res, result }) => {
            if (!contentType) contentType = res.headers.get("Content-Type") || "";
            return result.split(/,/)[1];
        });
        dataUrl = makeDataUrl(content, contentType ?? "");
    } catch (error) {
        dataUrl = options.imagePlaceholder || "";
        const message = error
            ? typeof error === "string"
                ? error
                : (error as Error).message
            : `Failed to fetch resource: ${resourceUrl}`;
        if (message) console.warn(message);
    }

    // Count UTF-16 storage conservatively, including the cache key.
    const bytes = 2 * (key.length + dataUrl.length);
    if (generation === cacheGeneration && bytes <= MAX_RESOURCE_BYTES) {
        cacheBytes -= cache.get(key)?.bytes ?? 0;
        cache.delete(key);
        cache.set(key, { dataUrl, bytes });
        cacheBytes += bytes;
        for (const [olderKey, entry] of cache) {
            if (cache.size <= MAX_RESOURCES && cacheBytes <= MAX_RESOURCE_BYTES) break;
            cache.delete(olderKey);
            cacheBytes -= entry.bytes;
        }
    }
    return dataUrl;
}
