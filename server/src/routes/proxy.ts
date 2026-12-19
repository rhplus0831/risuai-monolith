import { isValidResourceId, RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import { isRecordId } from "../../../shared/ids.ts";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { UNTRUSTED_CONTENT_CSP } from "../http/securityHeaders.ts";
import {
    fetchWithPluginProxyGuard,
    PluginProxyBlockedError,
    type PluginProxyGuardOptions,
} from "../http/pluginProxyGuard.ts";
import { planAuxOp, type AuxCredential, type AuxRecords } from "../llm/auxOps.ts";
import { createRedactor, REDACTED } from "../llm/redact.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";

/**
 * Reverse-proxy routes on server/src/app.ts's authenticated limiter bucket. GET/POST /proxy and
 * /proxy2 authenticate with a registered ES256 JWT before reading raw POST
 * bytes. Plugin requests are guarded unless the server allows private networks. risu-url
 * (URI-decoded) precedes ?url=; risu-header is a
 * URI-encoded JSON header object, otherwise incoming headers are used. Hop-by-hop fields,
 * Connection-nominated fields, and risu-auth are stripped, and a missing x-forwarded-for is filled
 * from the trusted client IP. The app's default 100 MiB body cap runs before this module.
 *
 * risu-aux-op instead requires JWT authentication and server/src/llm/auxOps.ts endpoint planning
 * with stored credentials, optionally resolved from a stored profile by server/src/app.ts. No
 * redirects are followed; upstream 3xx becomes 502. After reading the body, synchronous admission
 * for shutdown, maintenance, and resource epoch precedes credential reads and dispatch. Only server
 * epoch refusals carry `risu-aux-refusal: epoch`; upstream copies and the outbound epoch header are stripped.
 * Response headers and non-JSON error text are redacted. JSON error bodies and successful JSON/text
 * rows are checked for raw and JSON-decoded credential echoes regardless of Content-Type, including
 * exact short credential echoes. Inspection caps decoded bytes at 16 MiB and preserves clean success
 * bytes. Binary successes stream unchecked with a media MIME type or a recognized binary signature.
 * A valid positive risu-timeout-ms covers the request-body read, fetch, and response body; downstream cancellation
 * also aborts fetch. Timeout/abort before headers answers 504; a later abort closes the body.
 * All proxy responses strip upstream cookies, Clear-Site-Data, reporting policy, and obsolete
 * encoding/framing. /proxy and /proxy2 also drop the upstream CSP and cache policy.
 *
 * GET /hub-proxy/* uses no auth and only the configured hub (default https://sv.risuai.xyz), forwarding
 * its suffix/query with the hub Origin and allowlisted content and x-risuai-info headers. The browser's
 * conditional validators (If-None-Match, If-Modified-Since) go to the hub on that first request, so the hub's
 * 304 reaches the browser with no body. It follows at most one same-origin redirect, passing external
 * redirects back to the browser; the followed request carries no validator, because they name the copy
 * cached under the first URL and a match on the new target would answer 304 for another resource. Its
 * responses replace the hub's CSP with the asset sandbox policy and set nosniff.
 * The sandbox and nosniff also cover the limiter's 429 and request failures' 502. Stream failures
 * close the body. Content-Type is passed through only when the hub sends it.
 */

const DEFAULT_HUB_URL = "https://sv.risuai.xyz";
const AUX_INSPECTION_LIMIT_BYTES = 16 * 1024 * 1024;
const MEDIA_SIGNATURE_BYTES = 12;
const BUFFERED_PROXY_REQUEST_BYTES = 1_048_576;
const hubRequestHeaders = [
    "accept",
    "accept-language",
    "content-type",
    "if-modified-since",
    "if-none-match",
    "range",
    "user-agent",
    "x-risuai-info",
];
// The browser's validators name the copy it cached under the proxy URL, so a followed redirect is
// requested without them.
const hubValidatorHeaders = ["if-modified-since", "if-none-match"];

const strippedResponseHeaders = [
    // fetch() already decoded the body.
    "content-encoding",
    "content-length",
    "transfer-encoding",
    // Browsers would apply these upstream directives to the app's own origin.
    "set-cookie",
    "clear-site-data",
    "nel",
    "report-to",
    "reporting-endpoints",
];
const strippedProxyResponseHeaders = [
    ...strippedResponseHeaders,
    "content-security-policy",
    "content-security-policy-report-only",
    "cache-control",
];
// Hop-by-hop or recomputed by fetch(); authentication and resource epochs stay on this server.
const strippedProxyRequestHeaders = [
    "host",
    "connection",
    "keep-alive",
    "proxy-connection",
    "transfer-encoding",
    "te",
    "trailer",
    "upgrade",
    "content-length",
    "risu-auth",
    "risu-plugin-fetch",
    RESOURCE_EPOCH_HEADER,
    "risu-aux-profile",
    "risu-aux-character",
];
const nullBodyStatuses = new Set([101, 204, 205, 304]);

/** Wrap hub answers, including limiter refusals, errors, and redirects, with the asset sandbox. */
const hubHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
    await next();
    c.header("Content-Security-Policy", UNTRUSTED_CONTENT_CSP);
    c.header("X-Content-Type-Options", "nosniff");
};

/**
 * Upstream request headers for `/proxy*`: the decoded `risu-header` object (or the incoming
 * headers), minus hop-by-hop fields, fields nominated by `Connection`, and `risu-auth`. All
 * matching is case-insensitive. A `risu-header` that is not a plain object throws (500).
 */
function buildUpstreamHeaders(source: unknown): Headers {
    if (!source || typeof source !== "object" || Array.isArray(source)) {
        throw new TypeError("risu-header must be a JSON object");
    }
    const headers = new Headers(source as Record<string, string>);
    const nominated = (headers.get("connection") ?? "")
        .split(",")
        .map((token) => token.trim())
        .filter((token) => token !== "");
    for (const name of [...nominated, ...strippedProxyRequestHeaders]) {
        headers.delete(name);
    }
    return headers;
}

function readProxyHeaders(c: Context<AppEnv>): Response | { urlParam: string; header: Headers } {
    const risuUrl = c.req.header("risu-url");
    let urlParam: string | undefined;
    try {
        urlParam = risuUrl ? decodeURIComponent(risuUrl) : c.req.query("url");
    } catch (error) {
        if (!(error instanceof URIError)) throw error;
        return c.json({ error: "Invalid risu-url header" }, 400);
    }
    if (!urlParam) {
        return c.json({ error: "URL has no param" }, 400);
    }

    const risuHeader = c.req.header("risu-header");
    let source: unknown;
    try {
        source = risuHeader ? JSON.parse(decodeURIComponent(risuHeader)) : c.req.raw.headers;
    } catch (error) {
        if (!(error instanceof URIError || error instanceof SyntaxError)) throw error;
        return c.json({ error: "Invalid risu-header" }, 400);
    }
    return { urlParam, header: buildUpstreamHeaders(source) };
}

function getRequestTimeoutMs(raw: string | undefined): number | null {
    if (!raw) {
        return null;
    }
    const timeoutMs = Number.parseInt(raw, 10);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return null;
    }
    return timeoutMs;
}

function createTimeoutController(timeoutMs: number | null) {
    const controller = new AbortController();
    const timer = timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
    return {
        signal: controller.signal,
        cleanup: () => clearTimeout(timer),
    };
}

function cancelReaderOnAbort(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal): () => void {
    // Cancel settles a pending read even if the source takes time to finish its own cleanup.
    const cancel = () => void reader.cancel(signal.reason).catch(() => {});
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    return () => signal.removeEventListener("abort", cancel);
}

class AuxResponseTooLargeError extends Error {}

/** Collects decoded bytes from a reader, including chunks already consumed while sniffing. */
async function collectBytes(
    reader: ReadableStreamDefaultReader<Uint8Array> | null,
    signal: AbortSignal,
    cap = Infinity,
    prefix: readonly Uint8Array[] = [],
): Promise<Uint8Array<ArrayBuffer>> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let index = 0;
    while (true) {
        const chunk = index < prefix.length ? prefix[index++] : (await reader?.read())?.value;
        signal.throwIfAborted();
        if (chunk === undefined) break;

        size += chunk.byteLength;
        if (size > cap) {
            void reader?.cancel().catch(() => {});
            throw new AuxResponseTooLargeError();
        }
        if (chunk.byteLength) chunks.push(chunk);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}

function hasMediaSignature(bytes: Uint8Array): boolean {
    const ascii = (signature: string, offset = 0) =>
        [...signature].every((char, i) => bytes[offset + i] === char.charCodeAt(0));
    const mp3Frame =
        bytes.length >= 4 &&
        bytes[0] === 0xff &&
        (bytes[1] & 0xe0) === 0xe0 &&
        (bytes[1] & 0x18) !== 0x08 &&
        (bytes[1] & 0x06) !== 0 &&
        (bytes[2] & 0xf0) !== 0xf0 &&
        (bytes[2] & 0x0c) !== 0x0c;
    return (
        ascii("\x89PNG\r\n\x1a\n") ||
        ascii("\xff\xd8\xff") ||
        ascii("GIF87a") ||
        ascii("GIF89a") ||
        (ascii("RIFF") && (ascii("WEBP", 8) || ascii("WAVE", 8))) ||
        ascii("ID3") ||
        mp3Frame ||
        ascii("OggS") ||
        ascii("fLaC") ||
        (bytes.length >= MEDIA_SIGNATURE_BYTES && bytes[0] === 0 && ascii("ftyp", 4)) ||
        ascii("PK\x03\x04") ||
        ascii("PK\x05\x06") ||
        ascii("PK\x07\x08")
    );
}

async function sniffMedia(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal) {
    const prefix: Uint8Array[] = [];
    const signature = new Uint8Array(MEDIA_SIGNATURE_BYTES);
    let length = 0;
    while (length < signature.length) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        if (value.byteLength === 0) continue;
        prefix.push(value);
        const initial = value.subarray(0, signature.length - length);
        signature.set(initial, length);
        length += initial.byteLength;
        if (hasMediaSignature(signature.subarray(0, length))) return { media: true, prefix };
    }
    return { media: false, prefix };
}

function hasExactStringLeaf(value: unknown, echoes: ReadonlySet<string>): boolean {
    if (typeof value === "string") return echoes.has(value);
    return (
        value !== null &&
        typeof value === "object" &&
        Object.values(value).some((entry) => hasExactStringLeaf(entry, echoes))
    );
}

/**
 * Re-streams an upstream body while keeping ownership of its lifetime: `onFinish` runs exactly
 * once at EOF, on error, or when the downstream client cancels. When `closeOnError` says so, a
 * failure ends the response cleanly (like Express's `res.end()`) instead of erroring it.
 */
function ownBody(
    reader: ReadableStreamDefaultReader<Uint8Array> | null,
    arg: { onFinish: () => void; closeOnError: (error: unknown) => boolean; signal?: AbortSignal },
    prefix: readonly Uint8Array[] = [],
): ReadableStream<Uint8Array> | null {
    if (!reader) {
        arg.onFinish();
        return null;
    }
    let index = 0;
    let finished = false;
    const finish = () => {
        if (!finished) {
            finished = true;
            arg.onFinish();
        }
    };
    return new ReadableStream<Uint8Array>(
        {
            async pull(controller) {
                try {
                    arg.signal?.throwIfAborted();
                    if (index < prefix.length) {
                        controller.enqueue(prefix[index++]);
                        return;
                    }
                    const { done, value } = await reader.read();
                    if (finished) return;
                    if (done) {
                        finish();
                        controller.close();
                        return;
                    }
                    controller.enqueue(value);
                } catch (error) {
                    if (finished) return;
                    finish();
                    if (arg.closeOnError(error)) {
                        controller.close();
                    } else {
                        controller.error(error);
                    }
                }
            },
            async cancel(reason) {
                finish();
                await reader.cancel(reason).catch(() => {});
            },
        },
        { highWaterMark: 0 },
    );
}

function filterHeaders(source: Headers, stripped: string[]): Headers {
    const headers = new Headers(source);
    for (const name of stripped) {
        headers.delete(name);
    }
    return headers;
}

/**
 * The proxies, all on the authenticated limiter: `/proxy` and `/proxy2` (GET and POST,
 * `checkAuth`: a registered ES256 JWT, including with `risu-aux-op`)
 * reach the target the tab names under the plugin proxy policy. `/hub-proxy/*` (GET, no auth)
 * reaches only `hubURL`. Auxiliary rows require synchronous `auxAdmission` after the
 * request-body read and immediately before stored credential resolution, planning, and fetch.
 * Admission owns maintenance/epoch refusals; it must not defer its decision across an await.
 */
export function registerProxyRoutes(
    app: Hono<AppEnv>,
    arg: {
        auth: AuthStore;
        limiter: MiddlewareHandler<AppEnv>;
        clientIp: (c: Context<AppEnv>) => string | undefined;
        /** Synchronous maintenance/epoch fence; throws maintenance errors through to app.onError. */
        auxAdmission: (c: Context<AppEnv>) => Response | undefined;
        /** Stored auxiliary settings and, when named, the character and credential metadata. */
        auxRecords: (characterId?: string) => AuxRecords;
        /** Resolve a stored profile's credential binding; no store reads belong in this route. */
        auxCredential?: (profileId: string) => AuxCredential;
        /** The `/hub-proxy` target (tests replace it); default `https://sv.risuai.xyz`. */
        hubURL?: string;
        /** Whether private/local/metadata destinations are enabled for plugin fetches. */
        allowPluginPrivateNetwork?: () => boolean;
        /** Injected lookup/fetch hooks for testing the plugin proxy SSRF guard. */
        pluginProxyGuard?: PluginProxyGuardOptions;
    },
) {
    const { auth, limiter, clientIp, auxRecords } = arg;
    const hubURL = arg.hubURL ?? DEFAULT_HUB_URL;

    /**
     * A `risu-aux-op` request (`server/src/llm/auxOps.ts`): JWT only, the row's exact endpoint, the
     * server's credential, no redirect followed (a 3xx is a 502), and an error body without the
     * credential in it.
     */
    const auxOp = async (c: Context<AppEnv>, name: string) => {
        const denied = await auth.checkAuth(c);
        if (denied) {
            return denied;
        }
        const downstreamSignal = c.req.raw.signal;
        const decoded = readProxyHeaders(c);
        if (decoded instanceof Response) return decoded;
        const { urlParam, header } = decoded;
        const profileId = c.req.header("risu-aux-profile");
        if (profileId !== undefined && !isRecordId(profileId)) {
            return c.json({ error: "Invalid auxiliary model profile id" }, 400);
        }
        let characterId: string | undefined;
        const encodedCharacter = c.req.header("risu-aux-character");
        if (encodedCharacter !== undefined) {
            if (name !== "openai-tts-character") return c.json({ error: `${name} does not take a character` }, 400);
            try {
                characterId = decodeURIComponent(encodedCharacter);
            } catch {
                return c.json({ error: "Invalid auxiliary character id" }, 400);
            }
            if (!isValidResourceId(characterId)) return c.json({ error: "Invalid auxiliary character id" }, 400);
        }
        const timeoutMs = getRequestTimeoutMs(c.req.header("risu-timeout-ms"));
        const timeout = createTimeoutController(timeoutMs);
        const signal = AbortSignal.any([timeout.signal, downstreamSignal]);
        const aborted = () => signal.aborted;
        const abortResponse = () =>
            c.json({ error: timeout.signal.aborted ? "Proxy request timed out" : "Proxy request aborted" }, 504);
        let streaming = false;
        let unwatchResponse: (() => void) | undefined;
        const finish = () => {
            unwatchResponse?.();
            timeout.cleanup();
        };
        try {
            const method = c.req.method.toUpperCase();
            let requestBody: Uint8Array<ArrayBuffer> | undefined;
            // GET rows (discovery, account, speech, search, and prediction polls) send no body.
            const requestReader = method === "GET" || method === "HEAD" ? null : (c.req.raw.body?.getReader() ?? null);
            const unwatchRequest = requestReader && cancelReaderOnAbort(requestReader, signal);
            try {
                if (requestReader) requestBody = await collectBytes(requestReader, signal);
            } catch {
                return aborted()
                    ? abortResponse()
                    : c.json({ error: "The auxiliary request body could not be read" }, 502);
            } finally {
                unwatchRequest?.();
            }
            if (aborted()) return abortResponse();

            // No await from admission through stored reads and dispatch: restore cannot interleave.
            // MaintenanceError deliberately stays outside the fetch-failure catch.
            const refusal = arg.auxAdmission(c);
            if (refusal) return refusal;
            const profile =
                profileId === undefined
                    ? undefined
                    : (arg.auxCredential?.(profileId) ?? { error: "The model profile no longer exists" });
            const plan = planAuxOp(name, urlParam, c.req.method, header, auxRecords(characterId), profile, characterId);
            if (!plan.ok) {
                return c.json({ error: plan.error }, plan.status);
            }
            const ip = clientIp(c);
            if (!plan.headers.has("x-forwarded-for") && ip) {
                plan.headers.set("x-forwarded-for", ip);
            }
            // URLSearchParams converts lone surrogates in stored query keys to U+FFFD.
            const credentials = plan.secrets.map((secret) => Buffer.from(secret).toString());
            const redactor = createRedactor(credentials);
            const echoes = new Set([...plan.secrets, ...credentials, ...credentials.map(encodeURIComponent)]);
            const authorization = plan.headers.get("authorization");
            if (authorization) echoes.add(authorization);
            let upstream: Response;
            try {
                upstream = await fetch(plan.url, {
                    method,
                    headers: plan.headers,
                    body: requestBody,
                    redirect: "manual",
                    signal,
                });
            } catch (error) {
                if (aborted()) return abortResponse();
                return c.json({ error: redactor.text(`${error}`) }, 502);
            }
            if (aborted()) {
                void upstream.body?.cancel().catch(() => {});
                return abortResponse();
            }
            if (upstream.status >= 300 && upstream.status < 400) {
                void upstream.body?.cancel().catch(() => {});
                return c.json({ error: `The ${name} endpoint answered a redirect, which is not followed` }, 502);
            }
            const headers = filterHeaders(upstream.headers, [...strippedProxyResponseHeaders, "risu-aux-refusal"]);
            // Debug headers can echo the credential, so redact every stored credential form.
            for (const [name, value] of [...headers]) {
                const redacted = echoes.has(value.trim()) ? REDACTED : redactor.text(value);
                if (redacted !== value) {
                    headers.set(name, redacted);
                }
            }
            if (nullBodyStatuses.has(upstream.status)) {
                return new Response(null, { status: upstream.status, headers });
            }
            const reader = upstream.body?.getReader() ?? null;
            if (reader) unwatchResponse = cancelReaderOnAbort(reader, signal);
            const contentType = (upstream.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
            const isJson = contentType.includes("json");
            const isTextual = isJson || contentType.startsWith("text/") || contentType.includes("xml");
            const isError = upstream.status >= 400;
            let bytes: Uint8Array<ArrayBuffer>;
            try {
                let prefix: readonly Uint8Array[] = [];
                if (!isError && plan.response === "binary" && !isTextual && reader) {
                    const sniffed = /^(?:image|audio|video)\/[\w!#$&^.+-]+$/.test(contentType)
                        ? { media: true, prefix: [] }
                        : await sniffMedia(reader, signal);
                    if (sniffed.media) {
                        const body = ownBody(
                            reader,
                            { onFinish: finish, closeOnError: aborted, signal },
                            sniffed.prefix,
                        );
                        const response = new Response(body, { status: upstream.status, headers });
                        streaming = true;
                        return response;
                    }
                    prefix = sniffed.prefix;
                }
                bytes = await collectBytes(reader, signal, AUX_INSPECTION_LIMIT_BYTES, prefix);
            } catch (error) {
                if (aborted()) return abortResponse();
                if (error instanceof AuxResponseTooLargeError) {
                    return c.json({ error: `The ${name} answer exceeds the 16 MiB inspection limit` }, 502);
                }
                return c.json({ error: `The ${name} answer could not be read` }, 502);
            }

            // Decode only for inspection; malformed UTF-8 must not rewrite a successful response.
            const text = new TextDecoder().decode(bytes);
            // JSON escapes can hide a credential from a text match. Parse failures mean non-JSON;
            // traversal failures mean inspection could not establish safety, so refuse.
            let parsed: unknown;
            try {
                parsed = JSON.parse(text);
            } catch {
                // A non-JSON answer still needs the raw text check.
            }
            const exactEcho = echoes.has(text) || echoes.has(text.trim());
            let carries = exactEcho || redactor.carries(text);
            if (!carries && parsed !== undefined) {
                try {
                    carries = redactor.carries(parsed) || hasExactStringLeaf(parsed, echoes);
                } catch {
                    carries = true;
                }
            }
            if (isError) {
                if (parsed !== undefined && carries) {
                    return Response.json(
                        { error: `The ${name} endpoint answered ${upstream.status} with the stored credential in it` },
                        { status: upstream.status },
                    );
                }
                const redacted = redactor.text(text);
                return new Response(exactEcho && redacted === text ? REDACTED : redacted, {
                    status: upstream.status,
                    headers,
                });
            }
            if (carries) {
                return c.json({ error: `The ${name} answer carried the stored credential; it is not sent` }, 502);
            }
            if (plan.response === "json" && isJson && parsed === undefined) {
                return c.json({ error: `The ${name} answer is not valid JSON` }, 502);
            }
            return new Response(upstream.body ? bytes : null, { status: upstream.status, headers });
        } finally {
            // Stream ownership takes over cleanup only after a response has been constructed.
            if (!streaming) finish();
        }
    };

    /**
     * Arbitrary reverse proxy. Target from `risu-url` (or `?url=`), headers from the encoded JSON
     * `risu-header` (or the incoming headers). POST forwards the raw request bytes.
     */
    const reverseProxy = (method: "GET" | "POST") => async (c: Context<AppEnv>) => {
        const auxOpName = c.req.header("risu-aux-op");
        if (auxOpName !== undefined) {
            return await auxOp(c, auxOpName);
        }
        const denied = await auth.checkAuth(c);
        if (denied) {
            return denied;
        }
        // Capture before any await on the body: aborts when the client disconnects.
        const downstreamSignal = c.req.raw.signal;

        const decoded = readProxyHeaders(c);
        if (decoded instanceof Response) return decoded;
        const { urlParam, header } = decoded;
        const ip = clientIp(c);
        if (!header.has("x-forwarded-for") && ip) {
            header.set("x-forwarded-for", ip);
        }

        const timeoutMs = getRequestTimeoutMs(c.req.header("risu-timeout-ms"));
        const timeout = createTimeoutController(timeoutMs);
        const aborted = () => timeout.signal.aborted || downstreamSignal.aborted;
        const isPluginFetch = c.req.header("risu-plugin-fetch") === "1";
        const guardPluginFetch = isPluginFetch && !(arg.allowPluginPrivateNetwork?.() ?? false);
        let upstream: Response;
        try {
            const upstreamMethod = method === "GET" ? "GET" : c.req.method;
            const upstreamSignal = AbortSignal.any([timeout.signal, downstreamSignal]);
            if (guardPluginFetch) {
                upstream = await fetchWithPluginProxyGuard(
                    urlParam,
                    {
                        method: upstreamMethod,
                        headers: header,
                        readBody: method === "GET" ? undefined : () => c.req.arrayBuffer(),
                        signal: upstreamSignal,
                    },
                    arg.pluginProxyGuard,
                );
            } else {
                // limitedBody checks the declared length and counts the bytes on this wrapped stream.
                const request = c.req.raw;
                const declaredLength = request.headers.get("content-length") ?? "";
                const length = Number(declaredLength);
                const streamBody =
                    method === "POST" &&
                    !isPluginFetch &&
                    request.body !== null &&
                    !request.headers.has("transfer-encoding") &&
                    /^\d+$/.test(declaredLength) &&
                    Number.isSafeInteger(length) &&
                    length > BUFFERED_PROXY_REQUEST_BYTES;
                if (streamBody) header.set("content-length", String(length));
                // Buffered bodies can be replayed by fetch on 307 and 308 responses.
                const requestInit = {
                    method: upstreamMethod,
                    headers: header,
                    body: streamBody ? request.body : method === "POST" ? await c.req.arrayBuffer() : undefined,
                    ...(streamBody ? { duplex: "half" as const } : {}),
                    signal: upstreamSignal,
                };
                upstream = await fetch(urlParam, requestInit);
            }
        } catch (error) {
            timeout.cleanup();
            if (error instanceof PluginProxyBlockedError) {
                return c.json({ error: error.message }, 403);
            }
            if (aborted()) {
                return c.json(
                    {
                        error: timeout.signal.aborted
                            ? `Proxy request timed out after ${timeoutMs}ms`
                            : "Proxy request aborted",
                    },
                    504,
                );
            }
            throw error;
        }

        const headers = filterHeaders(upstream.headers, strippedProxyResponseHeaders);
        // Hono runs GET handlers for HEAD and drops the body without cancelling it.
        if (c.req.method === "HEAD") {
            timeout.cleanup();
            await upstream.body?.cancel().catch(() => {});
            return new Response(null, { status: upstream.status, headers });
        }

        // The timeout keeps covering the body until it finishes streaming.
        const body = ownBody(nullBodyStatuses.has(upstream.status) ? null : (upstream.body?.getReader() ?? null), {
            onFinish: timeout.cleanup,
            closeOnError: aborted,
        });
        if (nullBodyStatuses.has(upstream.status)) {
            await upstream.body?.cancel().catch(() => {});
        }
        return new Response(body, { status: upstream.status, headers });
    };

    app.get("/proxy", limiter, reverseProxy("GET"));
    app.get("/proxy2", limiter, reverseProxy("GET"));
    app.post("/proxy", limiter, reverseProxy("POST"));
    app.post("/proxy2", limiter, reverseProxy("POST"));

    /**
     * Realm hub proxy (GET only, no auth): only ever the hub. The path and query after `/hub-proxy`
     * go to `hubURL`; one redirect within the hub's origin is followed, and a redirect elsewhere (the
     * hub's documentation links) is answered to the browser as it is, never fetched by this server.
     * Every answer, including 429 and 502, gets the asset sandbox CSP and nosniff; hub cookies are
     * stripped and its Content-Type (or absence) is preserved.
     */
    app.get("/hub-proxy/*", hubHeaders, limiter, async (c) => {
        try {
            const url = new URL(c.req.url);
            const externalURL = hubURL + url.pathname.replace(/^\/hub-proxy/, "") + url.search;

            const headersToSend = new Headers();
            for (const name of hubRequestHeaders) {
                const value = c.req.raw.headers.get(name);
                if (value !== null) {
                    headersToSend.set(name, value);
                }
            }
            headersToSend.set("origin", new URL(hubURL).origin);

            const request = (target: string, headers: Headers) =>
                fetch(target, {
                    method: c.req.method,
                    headers,
                    redirect: "manual",
                    // A client abort cancels the upstream request, including before headers arrive.
                    signal: c.req.raw.signal,
                });

            let response = await request(externalURL, headersToSend);
            const location = response.headers.get("location");
            if (response.status >= 300 && response.status < 400 && location) {
                // Follow exactly one redirect, and only within the hub's origin; relative locations
                // resolve against the first URL.
                const next = new URL(location, externalURL);
                if (next.origin === new URL(hubURL).origin) {
                    await response.body?.cancel().catch(() => {});
                    const followedHeaders = new Headers(headersToSend);
                    for (const name of hubValidatorHeaders) {
                        followedHeaders.delete(name);
                    }
                    response = await request(next.toString(), followedHeaders);
                }
            }

            const body = ownBody(nullBodyStatuses.has(response.status) ? null : (response.body?.getReader() ?? null), {
                onFinish: () => {},
                closeOnError: (error) => {
                    console.error("[Hub Proxy] Error:", error);
                    return true;
                },
            });
            if (nullBodyStatuses.has(response.status)) {
                await response.body?.cancel().catch(() => {});
            }
            return new Response(body, {
                status: response.status,
                headers: filterHeaders(response.headers, strippedResponseHeaders),
            });
        } catch (error) {
            console.error("[Hub Proxy] Error:", error);
            return c.json({ error: "Proxy request failed: " + (error as Error)?.message }, 502);
        }
    });
}
