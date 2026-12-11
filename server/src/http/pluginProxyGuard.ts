import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isRestrictedNetworkHost } from "../../../shared/localNetwork.ts";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_REDIRECTS = 5;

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

/** Validates an HTTP(S) target URL and ensures both its hostname and every resolved IP are public. */
export async function validatePluginProxyTarget(
    rawUrl: string,
    lookup: (hostname: string) => Promise<string[]> = defaultLookup,
): Promise<URL> {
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

    const bareHost = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
    if (isIP(bareHost) === 0) {
        let addresses: string[];
        try {
            addresses = await lookup(bareHost);
        } catch {
            throw new PluginProxyBlockedError("Could not resolve plugin proxy target host");
        }
        if (addresses.length === 0) {
            throw new PluginProxyBlockedError("Could not resolve plugin proxy target host");
        }
        if (addresses.some((ip) => isRestrictedNetworkHost(ip))) {
            throw new PluginProxyBlockedError(
                "Plugin proxy target resolved to a local, private, or metadata network address",
            );
        }
    }

    return parsed;
}

/**
 * Dispatches a plugin `/proxy2` request with DNS validation and manual redirect handling so every
 * redirect hop is checked against the SSRF policy before connecting.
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

    let currentUrl = await validatePluginProxyTarget(rawUrl, lookup);
    let currentMethod = init.method;
    let currentHeaders = new Headers(init.headers);
    let currentBody: ArrayBuffer | undefined = init.readBody ? await init.readBody() : undefined;

    for (let redirectCount = 0; ; redirectCount++) {
        const response = await fetchImpl(currentUrl.href, {
            method: currentMethod,
            headers: currentHeaders,
            body: currentBody,
            signal: init.signal,
            redirect: "manual",
        });

        if (!REDIRECT_STATUSES.has(response.status)) {
            return response;
        }

        const location = response.headers.get("location");
        if (!location) {
            return response;
        }

        await response.body?.cancel().catch(() => {});

        if (redirectCount >= maxRedirects) {
            throw new PluginProxyBlockedError("Too many redirects for plugin proxy request");
        }

        let candidate: URL;
        try {
            candidate = new URL(location, currentUrl);
        } catch {
            throw new PluginProxyBlockedError("Invalid redirect target for plugin proxy request");
        }

        const nextUrl = await validatePluginProxyTarget(candidate.href, lookup);
        const nextHeaders = new Headers(currentHeaders);
        if (nextUrl.origin !== currentUrl.origin) {
            nextHeaders.delete("authorization");
            nextHeaders.delete("proxy-authorization");
            nextHeaders.delete("cookie");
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

        currentUrl = nextUrl;
        currentHeaders = nextHeaders;
    }
}
