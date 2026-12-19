import { lookup as dnsLookup } from "node:dns/promises";
import { isIP, type LookupFunction } from "node:net";
import { Agent } from "undici";
import { isRestrictedNetworkHost } from "../../../shared/localNetwork.ts";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_REDIRECTS = 5;
const CROSS_ORIGIN_CREDENTIAL_HEADERS = [
    "authorization",
    "proxy-authorization",
    "cookie",
    "x-api-key",
    "xi-api-key",
    "x-goog-api-key",
    "api-key",
    "x-auth-token",
];

/** Thrown when a plugin proxy target or redirect hop targets a disallowed scheme, host, or resolved IP. */
export class PluginProxyBlockedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PluginProxyBlockedError";
    }
}

export type PluginProxyGuardOptions = {
    lookup?: (hostname: string) => Promise<string[]>;
    fetch?: typeof globalThis.fetch;
    maxRedirects?: number;
};

async function defaultLookup(hostname: string): Promise<string[]> {
    const entries = await dnsLookup(hostname, { all: true });
    return entries.map((entry) => entry.address);
}

function bareHostname(hostname: string): string {
    return hostname
        .replace(/^\[|\]$/g, "")
        .replace(/\.+$/, "")
        .toLowerCase();
}

async function resolvePluginProxyTarget(
    rawUrl: string,
    lookup: NonNullable<PluginProxyGuardOptions["lookup"]>,
): Promise<{ url: URL; addresses: string[] }> {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new PluginProxyBlockedError("Invalid plugin proxy target URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new PluginProxyBlockedError(`Unsupported plugin proxy protocol: ${parsed.protocol}`);
    }
    if (isRestrictedNetworkHost(parsed.hostname)) {
        throw new PluginProxyBlockedError("Plugin proxy requests to local, private, or metadata addresses are blocked");
    }

    const bareHost = bareHostname(parsed.hostname);
    if (isIP(bareHost)) {
        return { url: parsed, addresses: [bareHost] };
    }

    let addresses: string[];
    try {
        addresses = await lookup(bareHost);
    } catch {
        throw new PluginProxyBlockedError("Could not resolve plugin proxy target host");
    }
    if (!addresses.length || addresses.some((ip) => !isIP(ip))) {
        throw new PluginProxyBlockedError("Could not resolve plugin proxy target host");
    }
    if (addresses.some((ip) => isRestrictedNetworkHost(ip))) {
        throw new PluginProxyBlockedError(
            "Plugin proxy target resolved to a local, private, or metadata network address",
        );
    }
    return { url: parsed, addresses: [...addresses] };
}

/** Validates an HTTP(S) target URL and ensures both its hostname and every resolved IP are public. */
export async function validatePluginProxyTarget(
    rawUrl: string,
    lookup: NonNullable<PluginProxyGuardOptions["lookup"]> = defaultLookup,
): Promise<URL> {
    return (await resolvePluginProxyTarget(rawUrl, lookup)).url;
}

function createPinnedDispatcher(url: URL, addresses: string[]): Agent {
    const host = bareHostname(url.hostname);
    const entries = addresses.map((address) => ({ address, family: isIP(address) }));
    const lookup: LookupFunction = (hostname, options, callback) => {
        if (bareHostname(hostname) !== host) {
            return callback(new Error("Unexpected hostname for plugin proxy connection"), "");
        }
        const requestedFamily = options?.family;
        const family = requestedFamily === "IPv4" ? 4 : requestedFamily === "IPv6" ? 6 : requestedFamily;
        const matches =
            family === undefined || family === 0 ? entries : entries.filter((entry) => entry.family === family);
        if (!matches.length) {
            return callback(new Error("No validated address for plugin proxy connection family"), "");
        }
        if (options?.all) {
            return callback(null, matches);
        }
        callback(null, matches[0].address, matches[0].family);
    };
    // Keep the URL hostname for HTTP Host and TLS while pinning the connection's addresses.
    return new Agent({ connect: { lookup } });
}

/**
 * Validates each plugin proxy hop and connects only to its validated addresses. Credentials
 * follow redirects only within the same origin.
 */
export async function fetchWithPluginProxyGuard(
    rawUrl: string,
    init: {
        method: string;
        headers: Headers;
        readBody?: () => Promise<ArrayBuffer>;
        signal: AbortSignal;
    },
    options: PluginProxyGuardOptions = {},
): Promise<Response> {
    const lookup = options.lookup ?? defaultLookup;
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;

    let target = await resolvePluginProxyTarget(rawUrl, lookup);
    let currentMethod = init.method;
    let currentHeaders = new Headers(init.headers);
    let currentBody: ArrayBuffer | undefined = init.readBody ? await init.readBody() : undefined;

    for (let redirectCount = 0; ; redirectCount++) {
        const dispatcher = createPinnedDispatcher(target.url, target.addresses);
        let response: Response;
        try {
            const request = {
                method: currentMethod,
                headers: currentHeaders,
                body: currentBody,
                signal: init.signal,
                redirect: "manual" as const,
                dispatcher,
            };
            response = await fetchImpl(target.url.href, request);
        } catch (error) {
            await dispatcher.close().catch(() => {});
            throw error;
        }

        const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get("location") : null;
        if (!location) {
            // Graceful close waits for the response body the caller is about to consume.
            void dispatcher.close().catch(() => {});
            return response;
        }

        await response.body?.cancel().catch(() => {});
        await dispatcher.close().catch(() => {});

        if (redirectCount >= maxRedirects) {
            throw new PluginProxyBlockedError("Too many redirects for plugin proxy request");
        }

        let candidate: URL;
        try {
            candidate = new URL(location, target.url);
        } catch {
            throw new PluginProxyBlockedError("Invalid redirect target for plugin proxy request");
        }

        const nextTarget = await resolvePluginProxyTarget(candidate.href, lookup);
        const nextHeaders = new Headers(currentHeaders);
        if (nextTarget.url.origin !== target.url.origin) {
            for (const name of CROSS_ORIGIN_CREDENTIAL_HEADERS) {
                nextHeaders.delete(name);
            }
        }

        const upperMethod = currentMethod.toUpperCase();
        if (
            response.status === 303 ||
            ((response.status === 301 || response.status === 302) && upperMethod === "POST")
        ) {
            currentMethod = "GET";
            currentBody = undefined;
            nextHeaders.delete("content-length");
            nextHeaders.delete("content-type");
        }

        target = nextTarget;
        currentHeaders = nextHeaders;
    }
}
