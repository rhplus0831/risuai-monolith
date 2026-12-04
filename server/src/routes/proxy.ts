import { isValidResourceId, RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import { isRecordId } from "../../../shared/ids.ts";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { UNTRUSTED_CONTENT_CSP } from "../http/securityHeaders.ts";
import { planAuxOp, type AuxCredential, type AuxRecords } from "../llm/auxOps.ts";
import { createRedactor } from "../llm/redact.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";

/**
 * Reverse-proxy routes on server/src/app.ts's authenticated limiter bucket. GET/POST /proxy and
 * /proxy2 authenticate with a registered ES256 JWT before reading raw POST
 * bytes; their targets are unrestricted. risu-url (URI-decoded) precedes ?url=; risu-header is a
 * URI-encoded JSON header object, otherwise incoming headers are used. Hop-by-hop fields,
 * Connection-nominated fields, and risu-auth are stripped, and a missing x-forwarded-for is filled
 * from the trusted client IP. The app's default 100 MiB body cap runs before this module.
 *
 * risu-aux-op instead requires JWT authentication and server/src/llm/auxOps.ts endpoint planning
 * with stored credentials, optionally resolved from a stored profile by server/src/app.ts. No
 * redirects are followed; upstream 3xx becomes 502. After reading the body, synchronous maintenance
 * and resource-epoch admission precedes credential reads and dispatch. Only server epoch refusals
 * carry `risu-aux-refusal: epoch`; upstream copies are stripped, as is the outbound epoch header.
 * Response headers and non-JSON error text are redacted. JSON error bodies and successful JSON/text
 * rows are checked for raw and JSON-decoded credential echoes regardless of Content-Type, refusing
 * traversal failures. Checked successes preserve the original bytes. Binary successes get the same
 * check only for JSON/text/XML content types; other media bodies stream unchecked.
 * A valid positive risu-timeout-ms covers the request-body read, fetch, and response body; downstream cancellation
 * also aborts fetch. Timeout/abort before headers answers 504; a later abort closes the body.
 * Reverse-proxy responses drop CSP, Clear-Site-Data, cache policy, and obsolete encoding/framing.
 *
 * GET /hub-proxy/* uses no auth and only the configured hub (default https://sv.risuai.xyz), forwarding
 * its suffix/query with the hub Origin and allowlisted content and x-risuai-info headers. It follows at most one same-origin
 * redirect, passing external redirects back to the browser. Its responses strip obsolete
 * encoding/framing headers, Clear-Site-Data and all Set-Cookie fields, replace the hub's CSP with the asset sandbox
 * policy, and set nosniff. The sandbox and nosniff also cover the limiter's 429 and request failures'
 * 502; stream failures close the body. Content-Type is passed through only when the hub sends it.
 */

const DEFAULT_HUB_URL = "https://sv.risuai.xyz";
const hubRequestHeaders = ["accept", "accept-language", "content-type", "range", "user-agent", "x-risuai-info"];

// fetch() already decoded the body, so the upstream length/encoding/framing no longer apply.
const strippedProxyResponseHeaders = [
    "content-security-policy",
    "content-security-policy-report-only",
    "clear-site-data",
    "cache-control",
    "content-encoding",
    "content-length",
    "transfer-encoding",
];
const strippedHubResponseHeaders = [
    "content-encoding",
    "content-length",
    "transfer-encoding",
    "set-cookie",
    "clear-site-data",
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

/**
 * Re-streams an upstream body while keeping ownership of its lifetime: `onFinish` runs exactly
 * once at EOF, on error, or when the downstream client cancels. When `closeOnError` says so, a
 * failure ends the response cleanly (like Express's `res.end()`) instead of erroring it.
 */
function ownBody(
    body: ReadableStream<Uint8Array> | null,
    arg: { onFinish: () => void; closeOnError: (error: unknown) => boolean },
): ReadableStream<Uint8Array> | null {
    if (!body) {
        arg.onFinish();
        return null;
    }
    const reader = body.getReader();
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
                    const { done, value } = await reader.read();
                    if (done) {
                        finish();
                        controller.close();
                        return;
                    }
                    controller.enqueue(value);
                } catch (error) {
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
 * reach any target the tab names, with no address or local-network restriction; `/hub-proxy/*` (GET,
 * no auth) reaches only `hubURL`. Auxiliary rows require synchronous `auxAdmission` after the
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
        const risuUrl = c.req.header("risu-url");
        const urlParam = risuUrl ? decodeURIComponent(risuUrl) : c.req.query("url");
        if (!urlParam) {
            return c.json({ error: "URL has no param" }, 400);
        }
        const risuHeader = c.req.header("risu-header");
        const header = buildUpstreamHeaders(
            risuHeader ? JSON.parse(decodeURIComponent(risuHeader)) : c.req.raw.headers,
        );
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
        const aborted = () => timeout.signal.aborted || downstreamSignal.aborted;
        const abortResponse = () =>
            c.json({ error: timeout.signal.aborted ? "Proxy request timed out" : "Proxy request aborted" }, 504);
        let streaming = false;
        try {
            const method = c.req.method.toUpperCase();
            let requestBody: ArrayBuffer | undefined;
            try {
                // GET rows (discovery, account, speech, search, and prediction polls) send no body.
                requestBody = method === "GET" || method === "HEAD" ? undefined : await c.req.arrayBuffer();
            } catch {
                return aborted()
                    ? abortResponse()
                    : c.json({ error: "The auxiliary request body could not be read" }, 502);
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
            const redactor = createRedactor(plan.secrets);
            let upstream: Response;
            try {
                upstream = await fetch(plan.url, {
                    method,
                    headers: plan.headers,
                    body: requestBody,
                    redirect: "manual",
                    signal: AbortSignal.any([timeout.signal, downstreamSignal]),
                });
            } catch (error) {
                if (aborted()) return abortResponse();
                return c.json({ error: redactor.text(`${error}`) }, 502);
            }
            if (upstream.status >= 300 && upstream.status < 400) {
                await upstream.body?.cancel().catch(() => {});
                return c.json({ error: `The ${name} endpoint answered a redirect, which is not followed` }, 502);
            }
            const headers = filterHeaders(upstream.headers, [...strippedProxyResponseHeaders, "risu-aux-refusal"]);
            // No response header carries the credential back (an upstream may echo it in a debug header).
            for (const [name, value] of [...headers]) {
                const redacted = redactor.text(value);
                if (redacted !== value) {
                    headers.set(name, redacted);
                }
            }
            if (nullBodyStatuses.has(upstream.status)) {
                return new Response(null, { status: upstream.status, headers });
            }
            // JSON escapes can hide a credential from a text match. Parse failures mean non-JSON;
            // traversal failures mean the inspection could not establish safety, so refuse.
            // carries ignores stored values shorter than six characters in both raw and decoded data.
            const inspectText = (text: string) => {
                let parsed: unknown;
                let json = false;
                try {
                    parsed = JSON.parse(text);
                    json = true;
                } catch {
                    // A non-JSON answer still needs the raw text check.
                }
                try {
                    return { json, carries: redactor.carries(text) || (json && redactor.carries(parsed)) };
                } catch {
                    return { json, carries: true };
                }
            };
            if (upstream.status >= 400) {
                const text = await upstream.text().catch(() => "");
                const inspected = inspectText(text);
                if (inspected.json && inspected.carries) {
                    return new Response(
                        JSON.stringify({
                            error: `The ${name} endpoint answered ${upstream.status} with the stored credential in it`,
                        }),
                        { status: upstream.status, headers: { "content-type": "application/json" } },
                    );
                }
                return new Response(redactor.text(text), { status: upstream.status, headers });
            }
            const contentType = (upstream.headers.get("content-type") ?? "").toLowerCase();
            const isJson = contentType.includes("json");
            const isTextual = isJson || contentType.startsWith("text/") || contentType.includes("xml");
            if (plan.response !== "binary" || isTextual) {
                let bytes: ArrayBuffer;
                try {
                    bytes = await upstream.arrayBuffer();
                } catch {
                    return aborted() ? abortResponse() : c.json({ error: `The ${name} answer could not be read` }, 502);
                }
                // Decode only for inspection; malformed UTF-8 must not rewrite the successful response.
                const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
                const inspected = inspectText(text);
                if (inspected.carries) {
                    return c.json({ error: `The ${name} answer carried the stored credential; it is not sent` }, 502);
                }
                if (plan.response === "json" && isJson && !inspected.json) {
                    return c.json({ error: `The ${name} answer is not valid JSON` }, 502);
                }
                return new Response(bytes, { status: upstream.status, headers });
            }
            const body = ownBody(upstream.body, {
                onFinish: timeout.cleanup,
                closeOnError: aborted,
            });
            const response = new Response(body, { status: upstream.status, headers });
            streaming = true;
            return response;
        } finally {
            // Stream ownership takes over cleanup only after a response has been constructed.
            if (!streaming) timeout.cleanup();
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

        const risuUrl = c.req.header("risu-url");
        const urlParam = risuUrl ? decodeURIComponent(risuUrl) : c.req.query("url");
        if (!urlParam) {
            return c.json({ error: "URL has no param" }, 400);
        }
        const risuHeader = c.req.header("risu-header");
        const header = buildUpstreamHeaders(
            risuHeader ? JSON.parse(decodeURIComponent(risuHeader)) : c.req.raw.headers,
        );
        const ip = clientIp(c);
        if (!header.has("x-forwarded-for") && ip) {
            header.set("x-forwarded-for", ip);
        }

        const timeoutMs = getRequestTimeoutMs(c.req.header("risu-timeout-ms"));
        const timeout = createTimeoutController(timeoutMs);
        const aborted = () => timeout.signal.aborted || downstreamSignal.aborted;
        let upstream: Response;
        try {
            upstream = await fetch(urlParam, {
                method: method === "GET" ? "GET" : c.req.method,
                headers: header,
                body: method === "GET" ? undefined : await c.req.arrayBuffer(),
                signal: AbortSignal.any([timeout.signal, downstreamSignal]),
            });
        } catch (error) {
            timeout.cleanup();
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
        const body = ownBody(nullBodyStatuses.has(upstream.status) ? null : upstream.body, {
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

            const request = (target: string) =>
                fetch(target, {
                    method: c.req.method,
                    headers: headersToSend,
                    redirect: "manual",
                    // A client abort cancels the upstream request, including before headers arrive.
                    signal: c.req.raw.signal,
                });

            let response = await request(externalURL);
            const location = response.headers.get("location");
            if (response.status >= 300 && response.status < 400 && location) {
                // Follow exactly one redirect, and only within the hub's origin; relative locations
                // resolve against the first URL.
                const next = new URL(location, externalURL);
                if (next.origin === new URL(hubURL).origin) {
                    await response.body?.cancel().catch(() => {});
                    response = await request(next.toString());
                }
            }

            const body = ownBody(nullBodyStatuses.has(response.status) ? null : response.body, {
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
                headers: filterHeaders(response.headers, strippedHubResponseHeaders),
            });
        } catch (error) {
            console.error("[Hub Proxy] Error:", error);
            return c.json({ error: "Proxy request failed: " + (error as Error)?.message }, 502);
        }
    });
}
