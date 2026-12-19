// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import dns from "node:dns";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import * as localNetwork from "../../../shared/localNetwork.ts";
import { planAuxOp } from "../llm/auxOps.ts";
import { runNode } from "./plainNode.ts";
import {
    allowListenerOrigin,
    allowTestLoopbackOrigin,
    createSigner,
    createResourceTestClient,
    createTestServer,
    json,
    startUpstream,
    waitFor,
    type ResourceTestClient,
} from "./testSupport.ts";

let upstream: Awaited<ReturnType<typeof startUpstream>>;
let server: ReturnType<typeof createTestServer>;
const rh = (headers: unknown) => encodeURIComponent(JSON.stringify(headers));
const target = (p: string) => encodeURIComponent(upstream.url + p);

beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    upstream = await startUpstream();
});
afterAll(() => {
    upstream.close();
    vi.restoreAllMocks();
});
afterEach(async () => {
    await server?.close();
    upstream.requests.length = 0;
});

function upstreamPolicyHeaders() {
    const headers = new Headers({
        "Set-Cookie": "first=sample",
        "Report-To": "{}",
        NEL: "{}",
        "Reporting-Endpoints": "sample",
        "Clear-Site-Data": '"cache"',
        "X-Upstream": "preserved",
    });
    headers.append("set-cookie", "second=sample");
    return headers;
}

function expectFilteredPolicy(headers: Headers) {
    expect(headers.get("x-upstream")).toBe("preserved");
    expect.soft(headers.getSetCookie()).toEqual([]);
    for (const name of ["set-cookie", "report-to", "nel", "reporting-endpoints", "clear-site-data"]) {
        expect.soft(headers.get(name), name).toBeNull();
    }
}

it.each(["/proxy", "/proxy2", "/hub-proxy/card"])(
    "drops upstream cookies and reporting policy on %s",
    async (route) => {
        const auth = await serverWithJwt({ realm: { hubURL: "https://hub.invalid" } });
        const fetching = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValue(new Response("sample", { headers: upstreamPolicyHeaders() }));
        onTestFinished(() => fetching.mockRestore());
        const response = await server.app.request(route, {
            headers: { "risu-auth": auth, "risu-url": "https://upstream.invalid/" },
        });
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("sample");
        expectFilteredPolicy(response.headers);
    },
);

describe("/proxy and /proxy2", () => {
    it("rejects the stored password digest without contacting upstream and accepts a JWT registered with it on GET and POST", async () => {
        const passwordDigest = createHash("sha256").update("proxy-password").digest("hex");
        server = createTestServer({ password: passwordDigest });
        const routes = ["/proxy", "/proxy2"];
        const methods = ["GET", "POST"];

        for (const route of routes) {
            for (const method of methods) {
                const rejected = await server.app.request(route, {
                    method,
                    headers: { "risu-auth": passwordDigest, "risu-url": target("/echo") },
                    body: method === "POST" ? "proxy body" : undefined,
                });
                expect(rejected.status, `${method} ${route}`).toBe(400);
                expect(await rejected.json(), `${method} ${route}`).toEqual({ error: "Invalid Signature" });
                expect(upstream.requests, `${method} ${route}`).toHaveLength(0);
            }
        }

        const signer = await createSigner();
        const login = await server.app.request(
            "/api/login",
            json({ password: passwordDigest, publicKey: signer.publicJwk }),
        );
        expect(login.status).toBe(200);

        for (const route of routes) {
            for (const method of methods) {
                const forwarded = await server.app.request(route, {
                    method,
                    headers: { "risu-auth": await signer.jwt(), "risu-url": target("/echo") },
                    body: method === "POST" ? "proxy body" : undefined,
                });
                expect(forwarded.status, `${method} ${route}`).toBe(200);
                expect(await forwarded.json(), `${method} ${route}`).toMatchObject({
                    method,
                    url: "/echo",
                    body: method === "POST" ? "proxy body" : "",
                });
            }
        }
        expect(upstream.requests).toHaveLength(4);
    });

    it.each(["/proxy", "/proxy2"])(
        "streams large fixed-length POSTs through %s with the outer Content-Length",
        async (route) => {
            const auth = await serverWithJwt();
            const fetching = vi.spyOn(globalThis, "fetch");
            onTestFinished(() => fetching.mockRestore());
            const payload = "a".repeat(1_048_576) + "b";
            const response = await server.app.request(route, {
                method: "POST",
                headers: {
                    "risu-auth": auth,
                    "risu-url": target("/echo"),
                    "content-length": String(payload.length),
                    "risu-header": rh({ "Content-Length": "42" }),
                },
                body: payload,
            });
            expect(response.status).toBe(200);
            await response.body?.cancel();
            const init = fetching.mock.calls[0]?.[1] as UndiciRequestInit;
            expect(init.body).toBeInstanceOf(ReadableStream);
            expect(init.duplex).toBe("half");
            expect(upstream.requests[0].headers["content-length"]).toBe(String(payload.length));
            expect(upstream.requests[0].headers["transfer-encoding"]).toBeUndefined();
            expect(upstream.requests[0].body === payload).toBe(true);
        },
    );

    it("keeps the body cap on streams with both declared and actual overflow", async () => {
        const cap = 1_048_577;
        const auth = await serverWithJwt({ routeLimits: { bodyBytes: cap } });
        const fetching = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
            await new Response(init?.body).arrayBuffer();
            return new Response(null, { status: 204 });
        });
        onTestFinished(() => fetching.mockRestore());
        for (const [length, body] of [
            [cap + 1, "unused"],
            [cap, "a".repeat(cap + 1)],
        ] as const) {
            const response = await server.app.request("/proxy2", {
                method: "POST",
                headers: { "risu-auth": auth, "risu-url": target("/echo"), "content-length": String(length) },
                body,
            });
            expect(response.status).toBe(413);
            expect(await response.json()).toEqual({ error: "Request body too large" });
        }
        expect(fetching).toHaveBeenCalledOnce();
        expect(fetching.mock.calls[0]?.[1]?.body).toBeInstanceOf(ReadableStream);
    });

    it.each([
        ["at the threshold", { "content-length": "1048576" }, "a".repeat(1_048_576)],
        ["chunked", { "transfer-encoding": "chunked" }, "payload"],
        ["chunked with a length", { "content-length": "1048577", "transfer-encoding": "chunked" }, "payload"],
        ["with a fractional length", { "content-length": "1048577.5" }, "payload"],
    ] as const)("buffers a POST %s for redirect replay", async (_framing, framing, body) => {
        const auth = await serverWithJwt();
        const fetching = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
        onTestFinished(() => fetching.mockRestore());
        const response = await server.app.request("/proxy2", {
            method: "POST",
            headers: { "risu-auth": auth, "risu-url": target("/echo"), ...framing } as Record<string, string>,
            body,
        });
        expect(response.status).toBe(204);
        const init = fetching.mock.calls[0]?.[1];
        expect(init?.body).toBeInstanceOf(ArrayBuffer);
        expect(Buffer.from(init?.body as ArrayBuffer).toString() === body).toBe(true);
        expect(new Headers(init?.headers).has("content-length")).toBe(false);
    });
});

/** A test server with the password digest "pw" and a JWT registered through `/api/login`. */
async function serverWithJwt(options: Parameters<typeof createTestServer>[0] = {}): Promise<string> {
    server = createTestServer({ password: "pw", ...options });
    const signer = await createSigner();
    const login = await server.app.request("/api/login", json({ password: "pw", publicKey: signer.publicJwk }));
    expect(login.status).toBe(200);
    return await signer.jwt();
}

describe("/proxy2", () => {
    it("requires a registered JWT and a target URL", async () => {
        const auth = await serverWithJwt();
        const { app } = server;
        const unauth = await app.request("/proxy2", {
            method: "POST",
            headers: { "risu-url": target("/echo") },
            body: "{}",
        });
        expect(unauth.status).toBe(400);
        expect(await unauth.json()).toEqual({ error: "No auth header" });

        const noUrl = await app.request("/proxy2", { method: "POST", headers: { "risu-auth": auth }, body: "{}" });
        expect(noUrl.status).toBe(400);
        expect(await noUrl.json()).toEqual({ error: "URL has no param" });

        const viaJwt = await app.request("/proxy2", {
            headers: { "risu-auth": auth, "risu-url": target("/echo") },
        });
        expect(viaJwt.status).toBe(200);
        const viaQuery = await app.request(`/proxy?url=${target("/echo?q=1")}`, { headers: { "risu-auth": auth } });
        expect(((await viaQuery.json()) as { url: string }).url).toBe("/echo?q=1");
    });

    it("forwards the raw body and filters request headers case-insensitively", async () => {
        const auth = await serverWithJwt();
        const res = await server.app.request("/proxy2", {
            method: "POST",
            headers: {
                "risu-auth": auth,
                "risu-url": target("/echo"),
                "content-type": "application/x-www-form-urlencoded",
                "risu-header": rh({
                    "Content-Type": "application/x-www-form-urlencoded",
                    Authorization: "Bearer key",
                    "x-api-key": "k",
                    "anthropic-version": "2023-06-01",
                    "Risu-Auth": "must-not-leak",
                    Host: "evil.example",
                    "Content-Length": "999",
                    "X-Forwarded-For": "9.9.9.9",
                    Connection: " X-Drop, , keep-alive ",
                    "X-Drop": "dropped",
                    "X-Keep": "kept",
                }),
            },
            body: "a=1&b=2",
        });
        expect(res.status).toBe(200);
        const seen = (await res.json()) as { body: string; headers: Record<string, string> };
        expect(seen.body).toBe("a=1&b=2");
        expect(seen.headers["content-type"]).toBe("application/x-www-form-urlencoded");
        expect(seen.headers["content-length"]).toBe("7");
        expect(seen.headers.authorization).toBe("Bearer key");
        expect(seen.headers["x-api-key"]).toBe("k");
        expect(seen.headers["anthropic-version"]).toBe("2023-06-01");
        expect(seen.headers["x-keep"]).toBe("kept");
        expect(seen.headers["x-forwarded-for"]).toBe("9.9.9.9");
        expect(seen.headers["risu-auth"]).toBeUndefined();
        expect(seen.headers["x-drop"]).toBeUndefined();
        expect(seen.headers.host).toBe(new URL(upstream.url).host);

        // Response side: the upstream's caching (`max-age=100`) and CSP headers are stripped and the
        // proxy answer is `no-store`; the upstream status and body pass through.
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.get("content-security-policy")).toBeNull();
        expect(res.headers.get("x-upstream")).toBe("echo");
    });

    it("never forwards risu-auth when risu-header is absent and rejects a non-object risu-header", async () => {
        const auth = await serverWithJwt();
        const res = await server.app.request("/proxy2", {
            headers: { "risu-auth": auth, "risu-url": target("/echo"), "x-custom": "c" },
        });
        const seen = (await res.json()) as { headers: Record<string, string> };
        expect(seen.headers["risu-auth"]).toBeUndefined();
        expect(seen.headers["x-custom"]).toBe("c");

        const bad = await server.app.request("/proxy2", {
            headers: { "risu-auth": auth, "risu-url": target("/echo"), "risu-header": rh([["X-A", "1"]]) },
        });
        expect(bad.status).toBe(500);
        expect(upstream.requests).toHaveLength(1);
    });

    it("keeps an unrelated handler error as 500 with an intact POST body", async () => {
        const auth = await serverWithJwt({ routeLimits: { bodyBytes: 8 } });
        const response = await server.app.request("/proxy2", {
            method: "POST",
            headers: {
                "risu-auth": auth,
                "risu-url": target("/echo"),
                "risu-header": rh([["invalid", "header object"]]),
            },
            body: "{}",
        });
        expect(response.status).toBe(500);
        expect(await response.text()).toBe("Internal Server Error");
        expect(upstream.requests).toHaveLength(0);
    });

    it.each(["ordinary", "auxiliary"])(
        "answers 400 for malformed headers before dispatching an %s request",
        async (mode) => {
            const auth = await serverWithJwt();
            const fetching = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
            onTestFinished(() => fetching.mockRestore());
            for (const [name, value, error] of [
                ["risu-url", "https%3A%2F%2Fexample.com%ZZ", "Invalid risu-url header"],
                ["risu-header", "%ZZ", "Invalid risu-header"],
                ["risu-header", "%7B", "Invalid risu-header"],
            ]) {
                const headers = new Headers({ "risu-auth": auth, "risu-url": target("/echo"), [name]: value });
                if (mode === "auxiliary") headers.set("risu-aux-op", "openai-models");
                const response = await server.app.request("/proxy2", { headers });
                expect(response.status).toBe(400);
                expect(await response.json()).toEqual({ error });
            }
            expect(fetching).not.toHaveBeenCalled();
        },
    );

    it.each(["2002:7f00:1::", "64:ff9b:1::a9fe:a9fe", "2001:db8::1"])(
        "blocks plugin IPv6 address %s both as a literal and a DNS answer",
        async (address) => {
            const guardFetch = vi.fn<typeof fetch>();
            const lookup = vi.fn().mockResolvedValue([address]);
            const auth = await serverWithJwt({ pluginProxyGuard: { lookup, fetch: guardFetch } });
            for (const host of [`[${address}]`, "plugin.example"]) {
                const response = await server.app.request("/proxy2", {
                    headers: { "risu-auth": auth, "risu-url": `https://${host}/`, "risu-plugin-fetch": "1" },
                });
                expect(response.status).toBe(403);
            }
            expect(lookup).toHaveBeenCalledExactlyOnceWith("plugin.example");
            expect(guardFetch).not.toHaveBeenCalled();
        },
    );

    it("blocks loopback and cloud metadata targets on /proxy2 when risu-plugin-fetch is 1", async () => {
        const auth = await serverWithJwt();
        for (const blockedUrl of [upstream.url + "/echo", "http://169.254.169.254/latest/meta-data/"]) {
            const res = await server.app.request("/proxy2", {
                method: "POST",
                headers: {
                    "risu-auth": auth,
                    "risu-url": encodeURIComponent(blockedUrl),
                    "risu-plugin-fetch": "1",
                    "risu-header": rh({}),
                },
                body: "{}",
            });
            expect(res.status, blockedUrl).toBe(403);
        }
        expect(upstream.requests).toHaveLength(0);
    });

    it("blocks DNS answers resolving to restricted IPs, unresolvable hosts, private redirects, and redirect loops for plugin fetches", async () => {
        const guardFetch = vi.fn<typeof fetch>();
        let dnsAnswers: Record<string, string[]> = {
            "rebind.example.com": ["93.184.216.34", "169.254.169.254"],
            "loopback.example.com": ["127.0.0.1"],
            "public.example.com": ["93.184.216.34"],
            "other.example.org": ["93.184.216.35"],
        };
        const lookup = vi.fn(async (hostname: string) => {
            if (!Object.hasOwn(dnsAnswers, hostname)) {
                throw new Error(`ENOTFOUND ${hostname}`);
            }
            return dnsAnswers[hostname];
        });
        const auth = await serverWithJwt({
            pluginProxyGuard: {
                lookup,
                fetch: guardFetch,
                maxRedirects: 2,
            },
        });

        // DNS returning any restricted IP or unresolvable/empty host answers 403 without connecting.
        for (const host of ["rebind.example.com", "loopback.example.com", "missing.example.com"]) {
            const res = await server.app.request("/proxy2", {
                method: "POST",
                headers: {
                    "risu-auth": auth,
                    "risu-url": encodeURIComponent(`https://${host}/hook`),
                    "risu-plugin-fetch": "1",
                    "risu-header": rh({ Authorization: "Bearer secret", Cookie: "c=1" }),
                },
                body: "{}",
            });
            expect(res.status, host).toBe(403);
        }
        expect(guardFetch).not.toHaveBeenCalled();

        // Empty DNS answer also fails closed.
        dnsAnswers["empty.example.com"] = [];
        const emptyRes = await server.app.request("/proxy2", {
            headers: {
                "risu-auth": auth,
                "risu-url": encodeURIComponent("https://empty.example.com/hook"),
                "risu-plugin-fetch": "1",
                "risu-header": rh({}),
            },
        });
        expect(emptyRes.status).toBe(403);
        expect(guardFetch).not.toHaveBeenCalled();

        // A 302 redirect to a private IP is blocked on hop validation before a second fetch.
        guardFetch.mockResolvedValueOnce(
            new Response(null, { status: 302, headers: { Location: "http://10.0.0.5/secret" } }),
        );
        const privateRedirect = await server.app.request("/proxy2", {
            headers: {
                "risu-auth": auth,
                "risu-url": encodeURIComponent("https://public.example.com/start"),
                "risu-plugin-fetch": "1",
                "risu-header": rh({}),
            },
        });
        expect(privateRedirect.status).toBe(403);
        expect(guardFetch).toHaveBeenCalledTimes(1);

        // Redirect loops past maxRedirects are blocked with 403.
        guardFetch.mockReset();
        guardFetch.mockImplementation(
            async () => new Response(null, { status: 302, headers: { Location: "https://public.example.com/hop" } }),
        );
        const looped = await server.app.request("/proxy2", {
            headers: {
                "risu-auth": auth,
                "risu-url": encodeURIComponent("https://public.example.com/hop"),
                "risu-plugin-fetch": "1",
                "risu-header": rh({}),
            },
        });
        expect(looped.status).toBe(403);
        expect(guardFetch).toHaveBeenCalledTimes(3);

        // Same-origin hops keep credentials. A hop to another origin drops them.
        guardFetch.mockReset();
        guardFetch
            .mockResolvedValueOnce(new Response("moved", { status: 307, headers: { Location: "/next" } }))
            .mockResolvedValueOnce(
                new Response(null, { status: 302, headers: { Location: "https://other.example.org/final" } }),
            )
            .mockResolvedValueOnce(Response.json({ ok: true }));
        const credentials = {
            Authorization: "Bearer sample",
            "Proxy-Authorization": "proxy sample",
            Cookie: "sid=1",
            "X-Api-Key": "sample",
            "Xi-Api-Key": "sample",
            "X-Goog-Api-Key": "sample",
            "Api-Key": "sample",
            "X-Auth-Token": "sample",
        };
        const forwarded = await server.app.request("/proxy2", {
            method: "POST",
            headers: {
                "risu-auth": auth,
                "risu-url": encodeURIComponent("https://public.example.com/start"),
                "risu-plugin-fetch": "1",
                "risu-header": rh({ ...credentials, "X-Custom": "kept" }),
            },
            body: JSON.stringify({ hello: 1 }),
        });
        expect(forwarded.status).toBe(200);
        expect(await forwarded.json()).toEqual({ ok: true });
        expect(guardFetch).toHaveBeenCalledTimes(3);
        const dispatchers = guardFetch.mock.calls.map(([, init]) => (init as UndiciRequestInit).dispatcher as Agent);
        expect(dispatchers).toEqual([expect.any(Agent), expect.any(Agent), expect.any(Agent)]);
        expect(new Set(dispatchers).size).toBe(3);
        expect(dispatchers.every((dispatcher) => dispatcher.closed)).toBe(true);
        const sameOrigin = guardFetch.mock.calls[1][1]!;
        const crossOrigin = guardFetch.mock.calls[2][1]!;
        expect(sameOrigin.method).toBe("POST");
        expect(crossOrigin.method).toBe("GET");
        for (const [name, value] of Object.entries(credentials)) {
            expect(new Headers(sameOrigin.headers).get(name), name).toBe(value);
            expect(new Headers(crossOrigin.headers).get(name), name).toBeNull();
        }
        for (const init of [sameOrigin, crossOrigin]) {
            expect(new Headers(init.headers).get("x-custom")).toBe("kept");
            expect(new Headers(init.headers).get("risu-plugin-fetch")).toBeNull();
        }
    });

    it("connects to the validated DNS answer and finishes streaming after closing the dispatcher", async () => {
        const loopback = new URL(upstream.url);
        const publicHost = "pinned.example";
        const originalIsRestricted = localNetwork.isRestrictedNetworkHost;
        // Only the test-owned listener is eligible for this real connection.
        const classify = vi
            .spyOn(localNetwork, "isRestrictedNetworkHost")
            .mockImplementation((host) => host !== loopback.hostname && originalIsRestricted(host));
        const systemLookup = vi.spyOn(dns, "lookup").mockImplementation(() => {
            throw new Error("The dispatcher must use the validated DNS answer");
        });
        onTestFinished(() => {
            classify.mockRestore();
            systemLookup.mockRestore();
            upstream.finishSse();
        });
        const lookup = vi.fn().mockResolvedValueOnce([loopback.hostname]).mockResolvedValue(["127.0.0.2"]);
        const guardFetch = vi.fn<typeof fetch>(async (input, init) => {
            const options = init as UndiciRequestInit;
            expect(options.dispatcher).toBeInstanceOf(Agent);
            return (await undiciFetch(String(input), options)) as unknown as Response;
        });
        const auth = await serverWithJwt({ pluginProxyGuard: { lookup, fetch: guardFetch } });
        const host = `${publicHost}:${loopback.port}`;
        const response = await server.app.request("/proxy2", {
            headers: { "risu-auth": auth, "risu-url": `http://${host}/sse`, "risu-plugin-fetch": "1" },
        });
        expect(response.status).toBe(200);
        expect(lookup).toHaveBeenCalledExactlyOnceWith(publicHost);
        expect(systemLookup).not.toHaveBeenCalled();
        expect(upstream.requests[0].headers.host).toBe(host);
        const dispatcher = (guardFetch.mock.calls[0][1] as UndiciRequestInit).dispatcher as Agent;
        expect(dispatcher.closed).toBe(true);
        expect(dispatcher.destroyed).toBe(false);
        let text = "";
        let firstEvent: string | undefined;
        for await (const chunk of response.body!) {
            text += Buffer.from(chunk).toString();
            if (firstEvent === undefined && text.includes("\n\n")) {
                firstEvent = text;
                upstream.finishSse();
            }
        }
        expect(firstEvent).toBe("data: 0\n\n");
        expect(text).toBe("data: 0\n\ndata: 1\n\ndata: 2\n\n");
    });

    it("preserves TLS SNI and certificate hostname verification across pinned HTTPS hops", async (context) => {
        const repoRoot = path.resolve(import.meta.dirname, "../../..");
        const certDir = mkdtempSync(path.join(os.tmpdir(), "risu-proxy-tls-"));
        onTestFinished(() => {
            rmSync(certDir, { recursive: true, force: true });
        });
        execFileSync(
            "openssl",
            [
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-keyout",
                path.join(certDir, "key.pem"),
                "-out",
                path.join(certDir, "cert.pem"),
                "-days",
                "1",
                "-subj",
                "/CN=first.example",
                "-addext",
                "subjectAltName=DNS:first.example,DNS:second.example",
            ],
            { stdio: "ignore" },
        );
        const script = path.join(certDir, "tlsGuard.mjs");
        writeFileSync(
            script,
            `import https from "node:https";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
const localNetworkUrl = ${JSON.stringify(`file://${path.join(repoRoot, "shared/localNetwork.ts")}`)};
registerHooks({
    load(url, ctx, nextLoad) {
        if (url === localNetworkUrl) {
            const loaded = nextLoad(url, ctx);
            const source = typeof loaded.source === "string" ? loaded.source : Buffer.from(loaded.source).toString("utf8");
            return {
                ...loaded,
                source: source.replace(
                    "export function isRestrictedNetworkHost(hostname: string): boolean {",
                    'export function isRestrictedNetworkHost(hostname: string): boolean { if (hostname === "127.0.0.1") return false;',
                ),
            };
        }
        return nextLoad(url, ctx);
    },
});
const { fetchWithPluginProxyGuard } = await import(${JSON.stringify(path.join(repoRoot, "server/src/http/pluginProxyGuard.ts"))});
const dir = ${JSON.stringify(certDir)};
const sniSeen = [];
const hostsSeen = [];
const authSeen = [];
let port = 0;
const server = https.createServer(
    {
        key: readFileSync(dir + "/key.pem"),
        cert: readFileSync(dir + "/cert.pem"),
        SNICallback(servername, cb) {
            sniSeen.push(servername);
            cb(null, null);
        },
    },
    (req, res) => {
        hostsSeen.push(req.headers.host);
        authSeen.push(req.headers["x-api-key"] ?? null);
        if (req.url === "/hop") {
            res.writeHead(302, { location: "https://second.example:" + port + "/ok" });
            res.end();
            return;
        }
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("tls-pinned-ok");
    },
);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
port = server.address().port;
let lookupCalls = 0;
const lookup = async () => {
    lookupCalls++;
    return lookupCalls <= 2 ? ["127.0.0.1"] : ["169.254.169.254"];
};
const ok = await fetchWithPluginProxyGuard(
    "https://first.example:" + port + "/hop",
    { method: "GET", headers: { "x-api-key": "secret-key" } },
    { lookup },
);
const okText = await ok.text();
let mismatchCode = null;
try {
    await fetchWithPluginProxyGuard(
        "https://untrusted.example:" + port + "/ok",
        { method: "GET", headers: {} },
        { lookup: async () => ["127.0.0.1"] },
    );
} catch (error) {
    mismatchCode = error?.cause?.code ?? error?.code ?? error?.message;
}
server.closeAllConnections();
server.close();
console.log(JSON.stringify({ status: ok.status, okText, sniSeen, hostsSeen, authSeen, lookupCalls, mismatchCode }));
`,
        );
        const result = await runNode([script], repoRoot, context, {
            extraEnv: { NODE_EXTRA_CA_CERTS: path.join(certDir, "cert.pem") },
        });
        expect(result.code, result.stderr).toBe(0);
        const parsed = JSON.parse(result.stdout.trim()) as {
            status: number;
            okText: string;
            sniSeen: string[];
            hostsSeen: string[];
            authSeen: (string | null)[];
            lookupCalls: number;
            mismatchCode: string | null;
        };
        expect(parsed).toEqual({
            status: 200,
            okText: "tls-pinned-ok",
            sniSeen: ["first.example", "second.example", "untrusted.example"],
            hostsSeen: [expect.stringMatching(/^first\.example:\d+$/), expect.stringMatching(/^second\.example:\d+$/)],
            authSeen: ["secret-key", null],
            lookupCalls: 2,
            mismatchCode: "ERR_TLS_CERT_ALTNAME_INVALID",
        });
    });

    it("keeps non-plugin /proxy2 unrestricted, strips risu-plugin-fetch upstream, and honors pluginPermissions.allowPrivateNetwork", async () => {
        const client = await createResourceTestClient();
        server = client;
        await client.readEpoch();

        // Owner /proxy2 request without risu-plugin-fetch still reaches loopback upstream, and any
        // risu-header copy of risu-plugin-fetch is stripped before leaving the server.
        const ownerRes = await client.request("/proxy2", {
            method: "POST",
            headers: {
                "risu-url": target("/echo"),
                "risu-header": rh({ "Risu-Plugin-Fetch": "1", "X-Keep": "ok" }),
            },
            body: "owner",
        });
        expect(ownerRes.status).toBe(200);
        const ownerSeen = (await ownerRes.json()) as { headers: Record<string, string>; body: string };
        expect(ownerSeen.headers["risu-plugin-fetch"]).toBeUndefined();
        expect(ownerSeen.headers["x-keep"]).toBe("ok");

        // Plugin fetch to loopback is blocked while allowPrivateNetwork is off.
        const blocked = await client.request("/proxy2", {
            method: "POST",
            headers: { "risu-url": target("/echo"), "risu-plugin-fetch": "1", "risu-header": rh({}) },
            body: "blocked",
        });
        expect(blocked.status).toBe(403);

        // Enabling allowPrivateNetwork in server-owned pluginPermissions allows plugin fetches through.
        const saved = await client.put("pluginPermissions", "main", {
            baseRevision: null,
            data: {
                grants: {},
                lastGrantTime: {},
                allowPrivateNetwork: true,
            },
        });
        expect(saved.status).toBe(200);

        const allowed = await client.request("/proxy2", {
            method: "POST",
            headers: {
                "risu-url": target("/echo"),
                "risu-plugin-fetch": "1",
                "risu-header": rh({ "X-Plugin": "yes" }),
            },
            body: "allowed",
        });
        expect(allowed.status).toBe(200);
        const allowedSeen = (await allowed.json()) as { headers: Record<string, string>; body: string };
        expect(allowedSeen.body).toBe("allowed");
        expect(allowedSeen.headers["risu-plugin-fetch"]).toBeUndefined();
        expect(allowedSeen.headers["x-plugin"]).toBe("yes");
    });

    it("streams SSE events before the upstream closes", async () => {
        const auth = await serverWithJwt();
        onTestFinished(upstream.finishSse);
        const sse = await server.app.request("/proxy2", {
            method: "POST",
            headers: { "risu-auth": auth, "risu-url": target("/sse"), "risu-header": rh({}) },
            body: "{}",
        });
        expect(sse.status).toBe(200);
        expect(sse.headers.get("content-type")).toBe("text/event-stream");
        expect(sse.headers.get("content-security-policy")).toBeNull();
        let text = "";
        let firstEvent: string | undefined;
        for await (const chunk of sse.body!) {
            text += Buffer.from(chunk).toString();
            if (firstEvent === undefined && text.includes("\n\n")) {
                firstEvent = text;
                upstream.finishSse();
            }
        }
        expect(firstEvent).toBe("data: 0\n\n");
        expect(text).toBe("data: 0\n\ndata: 1\n\ndata: 2\n\n");
    });

    it("answers 504 on timeout before upstream headers", async () => {
        const auth = await serverWithJwt();
        // The proxy's timeout timer is held: it fires only once the upstream has the request. Every
        // other timer passes through.
        const timeoutMs = 999_999;
        const realSetTimeout = globalThis.setTimeout;
        let fireTimeout: (() => void) | undefined;
        const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
            callback: (...args: unknown[]) => void,
            ms?: number,
            ...args: unknown[]
        ) => {
            if (ms !== timeoutMs) {
                return realSetTimeout(callback, ms, ...args);
            }
            fireTimeout = () => callback(...args);
            return realSetTimeout(() => {}, 0);
        }) as typeof setTimeout);
        const controller = new AbortController();
        // Also when the test times out with the request still pending (its `finally` then never runs).
        let cleaned = false;
        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            timers.mockRestore();
            controller.abort();
        };
        onTestFinished(cleanup);
        try {
            const pending = server.app.request("/proxy2", {
                method: "POST",
                headers: {
                    "risu-auth": auth,
                    "risu-url": target("/hang"),
                    "risu-header": rh({}),
                    "risu-timeout-ms": String(timeoutMs),
                },
                body: "{}",
                signal: controller.signal,
            });
            expect((await upstream.received(1)).url).toBe("/hang");
            expect(fireTimeout).toBeDefined();
            fireTimeout!();
            const timeout = await pending;
            expect(timeout.status).toBe(504);
            expect(await timeout.json()).toEqual({ error: `Proxy request timed out after ${timeoutMs}ms` });
            await waitFor(() => upstream.requests[0].closed);
        } finally {
            cleanup();
        }
    });

    it("answers HEAD with headers only and closes the upstream body", async () => {
        const auth = await serverWithJwt();
        const res = await server.app.request("/proxy2", {
            method: "HEAD",
            headers: { "risu-auth": auth, "risu-url": target("/stall"), "risu-header": rh({}) },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toBe("text/event-stream");
        expect((await res.arrayBuffer()).byteLength).toBe(0);
        const record = await upstream.received(1);
        expect(record.method).toBe("GET");
        await waitFor(() => record.closed);
    });
});

describe("/hub-proxy", () => {
    it("returns a hub 304 with a null body and its ETag", async () => {
        const etag = '"hub-version"';
        const fetching = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValue(new Response(null, { status: 304, headers: { ETag: etag } }));
        onTestFinished(() => fetching.mockRestore());
        server = createTestServer({ password: "pw", realm: { hubURL: "https://hub.invalid" } });
        const response = await server.app.request("/hub-proxy/card", { headers: { "If-None-Match": etag } });
        expect(response.status).toBe(304);
        expect(response.body).toBeNull();
        expect(response.headers.get("etag")).toBe(etag);
        expect(await response.text()).toBe("");
    });

    async function expectSandboxHeaders(response: Response) {
        const asset = await server.app.request("/api/asset/" + Buffer.from("assets/policy.txt").toString("hex"));
        const policy = asset.headers.get("content-security-policy");
        expect(policy?.split(";").map((directive) => directive.trim())).toContain("sandbox");
        expect.soft(response.headers.get("content-security-policy")).toBe(policy);
        expect.soft(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect.soft(response.headers.get("set-cookie")).toBeNull();
        expect.soft(response.headers.getSetCookie()).toEqual([]);
    }

    it("sandboxes hub HTML on success and error, replaces the hub CSP, and strips every cookie", async () => {
        const html = "<!doctype html><script>document.cookie = 'hub=ran'</script>";
        const hub = createServer((request, response) => {
            response.writeHead(request.url === "/error" ? 503 : 200, {
                "content-type": "text/html; charset=iso-8859-1",
                "content-security-policy": "default-src * 'unsafe-inline'",
                "set-cookie": ["session=hub; Path=/; HttpOnly", "preferences=hub; Path=/"],
            });
            response.end(html);
        });
        onTestFinished(() => {
            hub.closeAllConnections();
            hub.close();
        });
        await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
        server = createTestServer({ password: "pw", realm: { hubURL: allowListenerOrigin(hub) } });

        for (const [url, status] of [
            ["/hub-proxy/html", 200],
            ["/hub-proxy/error", 503],
        ] as const) {
            const response = await server.app.request(url);
            expect(response.status, url).toBe(status);
            expect(response.headers.get("content-type"), url).toBe("text/html; charset=iso-8859-1");
            expect(await response.text(), url).toBe(html);
            await expectSandboxHeaders(response);
        }
    });

    it("strips Clear-Site-Data from success, errors, and returned or followed redirects", async () => {
        const hubURL = "https://hub.invalid";
        const fetching = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
            const url = new URL(String(input));
            const headers = new Headers({
                "Clear-Site-Data": '"storage", "cache", "cookies"',
                "set-cookie": "session=hub; Path=/",
                "content-security-policy": "default-src * 'unsafe-inline'",
                "content-type": "text/html",
            });
            let status = url.pathname === "/error" ? 503 : 200;
            if (url.pathname === "/external" || url.pathname.startsWith("/follow-")) {
                status = 302;
                headers.set(
                    "location",
                    url.pathname === "/external" ? "https://docs.example/guide" : url.pathname.replace("/follow-", "/"),
                );
            }
            return new Response(`hub ${url.pathname}`, { status, headers });
        });
        onTestFinished(() => fetching.mockRestore());
        server = createTestServer({ password: "pw", realm: { hubURL } });

        for (const [path, status, finalPath, location] of [
            ["/success", 200, "/success", null],
            ["/error", 503, "/error", null],
            ["/external", 302, "/external", "https://docs.example/guide"],
            ["/follow-success", 200, "/success", null],
            ["/follow-error", 503, "/error", null],
        ] as const) {
            const response = await server.app.request(`/hub-proxy${path}`);
            expect(response.status, path).toBe(status);
            expect.soft(response.headers.get("clear-site-data"), path).toBeNull();
            expect(response.headers.get("location"), path).toBe(location);
            expect(await response.text(), path).toBe(`hub ${finalPath}`);
            await expectSandboxHeaders(response);
        }
        expect(fetching.mock.calls.map(([url]) => String(url))).toEqual([
            `${hubURL}/success`,
            `${hubURL}/error`,
            `${hubURL}/external`,
            `${hubURL}/follow-success`,
            `${hubURL}/success`,
            `${hubURL}/follow-error`,
            `${hubURL}/error`,
        ]);
    });

    it("reaches only the hub (never x-risu-node-path), strips risu-auth, and follows one redirect within the hub's origin", async () => {
        server = createTestServer({ password: "pw", realm: { hubURL: upstream.url } });
        const res = await server.app.request("/hub-proxy/echo?viahub=1", {
            headers: {
                "x-risu-node-path": encodeURIComponent("http://127.0.0.1:1/elsewhere"),
                "risu-auth": "pw",
                "x-custom": "hub",
            },
        });
        expect(res.status).toBe(200);
        const seen = (await res.json()) as { url: string; headers: Record<string, string> };
        expect(seen.url).toBe("/echo?viahub=1");
        expect(seen.headers.origin).toBe(upstream.url);
        expect(seen.headers["x-custom"]).toBeUndefined();
        expect(seen.headers["risu-auth"]).toBeUndefined();
        expect(seen.headers["x-risu-node-path"]).toBeUndefined();
        expect(upstream.requests).toHaveLength(1);

        const redirected = await server.app.request("/hub-proxy/redirect");
        expect(redirected.status).toBe(200);
        expect(redirected.headers.get("x-final")).toBe("yes");
        expect(redirected.headers.get("x-first")).toBeNull();
        expect(await redirected.text()).toBe("final body");
        expect(upstream.requests.map((r) => r.url)).toEqual(["/echo?viahub=1", "/redirect", "/final?from=redirect"]);
    });

    it("allows content and hub listing headers case-insensitively while dropping credentials and forwarding metadata", async () => {
        server = createTestServer({ password: "pw", realm: { hubURL: upstream.url } });
        const allowed = {
            Accept: "application/json",
            "aCcEpT-LaNgUaGe": "ko-KR",
            "Content-TYPE": "application/json",
            RANGE: "bytes=0-99",
            "User-Agent": "hub-browser",
            "X-RisuAI-Info": "client-version",
            "If-None-Match": '"hub-version"',
            "If-Modified-Since": "Wed, 21 Oct 2015 07:28:00 GMT",
        };
        const blocked = {
            Authorization: "Bearer private",
            Cookie: "session=private",
            "Proxy-Authorization": "Basic private",
            Forwarded: "for=private",
            "X-Forwarded-For": "192.0.2.1",
            "X-Forwarded-Host": "private.example",
            "X-Forwarded-Proto": "https",
            "X-Arbitrary": "private",
            "Risu-Auth": "pw",
            "X-Risu-Node-Path": "https://elsewhere.example",
        };
        const response = await server.app.request("/hub-proxy/echo", {
            headers: { ...allowed, ...blocked, Origin: "https://private.example" },
        });
        expect(response.status).toBe(200);
        const seen = (await response.json()) as { headers: Record<string, string> };
        for (const [name, value] of Object.entries(allowed)) expect(seen.headers[name.toLowerCase()], name).toBe(value);
        for (const name of Object.keys(blocked)) expect(seen.headers[name.toLowerCase()], name).toBeUndefined();
        expect(seen.headers.origin).toBe(upstream.url);
        const redirect = await server.app.request("/hub-proxy/redirect", { headers: { ...allowed, ...blocked } });
        expect(await redirect.text()).toBe("final body");
        expect(upstream.requests.map((request) => request.url)).toEqual(["/echo", "/redirect", "/final?from=redirect"]);
        for (const request of upstream.requests) {
            expect(request.headers.range).toBe("bytes=0-99");
            const followed = request.url === "/final?from=redirect";
            expect(request.headers["if-none-match"]).toBe(followed ? undefined : allowed["If-None-Match"]);
            expect(request.headers["if-modified-since"]).toBe(followed ? undefined : allowed["If-Modified-Since"]);
            expect(request.headers["x-risuai-info"]).toBe("client-version");
            expect(request.headers.authorization).toBeUndefined();
        }
    });

    it("sandboxes a redirect to another origin while passing its Location to the browser without fetching it", async () => {
        server = createTestServer({ password: "pw", realm: { hubURL: upstream.url } });
        const res = await server.app.request("/hub-proxy/redirect-off/docs/lua");
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe("https://docs.example/lua");
        expect(res.headers.get("x-first")).toBe("yes");
        expect(await res.text()).toBe("moved");
        expect(upstream.requests.map((r) => r.url)).toEqual(["/redirect-off/docs/lua"]);
        await expectSandboxHeaders(res);
    });

    it("sandboxes its own 502 when the hub cannot be reached", async () => {
        // Nothing listens on port 1: the test wants the refused connection.
        onTestFinished(allowTestLoopbackOrigin("http://127.0.0.1:1"));
        server = createTestServer({ password: "pw", realm: { hubURL: "http://127.0.0.1:1" } });
        const failed = await server.app.request("/hub-proxy/r");
        expect(failed.status).toBe(502);
        expect(((await failed.json()) as { error: string }).error).toMatch(/^Proxy request failed: /);
        expect(upstream.requests).toHaveLength(0);
        await expectSandboxHeaders(failed);
    });
});

describe("credentialed auxiliary proxy boundaries", () => {
    const secret = "sk-aux-SENTINEL-1234";
    const escaped = '"\\u0073k-aux-SENTINEL-1234"';
    const routes = ["/proxy2", "/proxy"];

    async function fixture() {
        const client = await createResourceTestClient();
        server = client;
        const fetching = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [] }));
        onTestFinished(() => fetching.mockRestore());
        const setKey = async (value: string) => {
            const { revision } = (await (await client.get("llmSecrets", "main")).json()) as { revision: string };
            const saved = await client.json(
                "/api/llm-secrets/openAIKey",
                { value, baseRevision: revision },
                { method: "PUT" },
            );
            expect(saved.status).toBe(200);
        };
        await setKey(secret);
        return { client, fetching, setKey };
    }

    function request(
        client: ResourceTestClient,
        route: string,
        op = "openai-models",
        path = "/v1/models",
        init: RequestInit = {},
        epoch?: string,
    ) {
        return client.request(
            route,
            {
                ...init,
                headers: {
                    "risu-aux-op": op,
                    "risu-url": encodeURIComponent(`https://api.openai.com${path}`),
                    ...init.headers,
                },
            },
            epoch,
        );
    }

    it("drops upstream cookies and reporting policy on auxiliary responses", async () => {
        const { client, fetching } = await fixture();
        fetching.mockResolvedValueOnce(Response.json({ data: [] }, { headers: upstreamPolicyHeaders() }));
        const response = await request(client, "/proxy2");
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ data: [] });
        expectFilteredPolicy(response.headers);
    });

    it("cancels an inspected auxiliary response above the 16 MiB decoded byte cap", async () => {
        const { client, fetching } = await fixture();
        const chunk = new Uint8Array(1024 * 1024).fill(0x20);
        const cancel = vi.fn();
        let pulls = 0;
        const stream = new ReadableStream<Uint8Array>(
            {
                pull(controller) {
                    pulls++;
                    if (pulls <= 16) controller.enqueue(chunk);
                    else if (pulls === 17) controller.enqueue(Uint8Array.of(0x20));
                    else controller.close();
                },
                cancel,
            },
            { highWaterMark: 0 },
        );
        fetching.mockResolvedValueOnce(
            new Response(stream, {
                headers: {
                    "content-type": "application/octet-stream",
                    "content-encoding": "gzip",
                    "content-length": "1024",
                },
            }),
        );

        const response = await request(client, "/proxy2");
        expect.soft(response.status).toBe(502);
        expect.soft(cancel).toHaveBeenCalledOnce();
        expect(pulls).toBe(17);
        expect(await response.json()).toEqual({
            error: "The openai-models answer exceeds the 16 MiB inspection limit",
        });
    });

    it.each(["deadline", "client abort"])("ends a stalled auxiliary upload on %s", async (stop) => {
        const { client, fetching } = await fixture();
        const abort = new AbortController();
        let startRead!: () => void;
        const reading = new Promise<void>((resolve) => (startRead = resolve));
        let upload!: ReadableStreamDefaultController<Uint8Array>;
        const cancel = vi.fn();
        const body = new ReadableStream<Uint8Array>(
            {
                start(controller) {
                    upload = controller;
                },
                pull() {
                    startRead();
                },
                cancel,
            },
            { highWaterMark: 0 },
        );
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const pending = request(client, "/proxy2", "openai-tts", "/v1/audio/speech", {
            method: "POST",
            body,
            duplex: "half",
            signal: abort.signal,
            headers: { "risu-timeout-ms": "50" },
        } as RequestInit);
        try {
            await reading;
            if (stop === "deadline") await vi.advanceTimersByTimeAsync(50);
            else abort.abort();
            const response = await Promise.race([pending, new Promise<null>((resolve) => setImmediate(resolve, null))]);
            expect(response?.status, "the route must answer while the upload is still open").toBe(504);
            expect(await response!.json()).toEqual({
                error: stop === "deadline" ? "Proxy request timed out" : "Proxy request aborted",
            });
            expect(cancel).toHaveBeenCalledOnce();
            expect(fetching).not.toHaveBeenCalled();
        } finally {
            if (cancel.mock.calls.length === 0) upload.close();
            await pending;
            vi.useRealTimers();
        }
    });

    it("blocks exact short credential echoes and preserves ordinary text containing the same substring", async () => {
        const { client, fetching, setKey } = await fixture();
        await setKey("note");
        const clean = { data: [{ id: "notebook" }] };
        fetching.mockResolvedValueOnce(Response.json(clean));
        const ordinary = await request(client, "/proxy2");
        expect(ordinary.status).toBe(200);
        expect(await ordinary.json()).toEqual(clean);

        for (const status of [200, 401]) {
            fetching.mockResolvedValueOnce(
                new Response('{"nested":["\\u006eote"]}', { status, headers: { "content-type": "application/json" } }),
            );
            const echo = await request(client, "/proxy2");
            expect.soft(echo.status).toBe(status === 200 ? 502 : 401);
            expect.soft(await echo.json()).toEqual({ error: expect.stringContaining("stored credential") });
        }

        fetching.mockResolvedValueOnce(
            new Response("Invalid API key: note", {
                status: 403,
                headers: { "x-debug-auth": "Authorization: Bearer note" },
            }),
        );
        const textError = await request(client, "/proxy2");
        expect(textError.status).toBe(403);
        expect(textError.headers.get("x-debug-auth")).toBe("Authorization: Bearer [redacted]");
        expect(await textError.text()).toBe("Invalid API key: [redacted]");
    });

    it("inspects unrecognized binary replies and streams signature-matched media with generic MIME", async () => {
        const { client, fetching } = await fixture();
        const audio = () => request(client, "/proxy2", "openai-tts", "/v1/audio/speech", { method: "POST" });
        const echo = new TextEncoder().encode(`{"voice":${escaped}}`);
        for (const contentType of [undefined, "application/octet-stream", "text/plain"]) {
            fetching.mockResolvedValueOnce(
                new Response(echo, { headers: contentType ? { "content-type": contentType } : {} }),
            );
            const refused = await audio();
            expect.soft(refused.status, contentType ?? "missing MIME").toBe(502);
            expect.soft(await refused.json()).toEqual({ error: expect.stringContaining("stored credential") });
        }

        const prefix = new TextEncoder().encode("OggS");
        const suffix = Uint8Array.of(0, 255);
        let media!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                media = controller;
                media.enqueue(prefix.subarray(0, 2));
                media.enqueue(prefix.subarray(2));
            },
        });
        let ended = false;
        const end = () => {
            if (ended) return;
            ended = true;
            media.enqueue(suffix);
            media.close();
        };
        onTestFinished(end);
        fetching.mockResolvedValueOnce(
            new Response(stream, { headers: { "content-type": "application/octet-stream" } }),
        );
        const response = await audio();
        expect(response.status).toBe(200);
        const reader = response.body!.getReader();
        expect(await reader.read()).toEqual({ done: false, value: prefix.subarray(0, 2) });
        expect(await reader.read()).toEqual({ done: false, value: prefix.subarray(2) });
        end();
        expect(await reader.read()).toEqual({ done: false, value: suffix });
        expect(await reader.read()).toEqual({ done: true, value: undefined });
    });

    it("refuses invalid stored header credentials with a fixed operation-only error and no secret in console.error, while trimming trailing newlines", async () => {
        const { client, fetching, setKey } = await fixture();
        const errors = vi.mocked(console.error);
        errors.mockClear();
        let fixed: unknown;
        for (const invalid of ["\r", "\n", "\0", "\u0100"]) {
            await setKey(`sk-invalid-SENTINEL${invalid}tail`);
            for (const route of routes) {
                const response = await request(client, route);
                expect(response.status).toBe(400);
                const body = await response.json();
                expect(body).toEqual({ error: expect.stringContaining("openai-models") });
                expect(JSON.stringify(body)).not.toMatch(/sk-invalid-SENTINEL|tail/);
                if (fixed === undefined) fixed = body;
                else expect(body).toEqual(fixed);
            }
        }
        expect(fetching).not.toHaveBeenCalled();
        expect(inspect(errors.mock.calls)).not.toContain("sk-invalid-SENTINEL");

        await setKey(`${secret}\n`);
        fetching.mockImplementation(async (_url, init) => {
            expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${secret}`);
            return Response.json({ data: [] });
        });
        for (const route of routes) {
            const response = await request(client, route);
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ data: [] });
        }
        expect(fetching).toHaveBeenCalledTimes(2);
    });

    it("preserves whitespace and newlines in query-injected credentials", () => {
        const key = " \nquery-secret\r\n ";
        const plan = planAuxOp(
            "google-models",
            "https://generativelanguage.googleapis.com/v1beta/models",
            "GET",
            new Headers(),
            {
                llmSecrets: { google: { accessToken: key } },
                secrets: {},
                memoryTranslateMedia: {},
            },
        );
        expect(plan.ok).toBe(true);
        if (!plan.ok) throw new Error("The query credential must be admitted");
        expect(new URL(plan.url).searchParams.get("key")).toBe(key);
    });

    it("refuses raw and JSON-decoded credential echoes on json and text rows regardless of Content-Type", async () => {
        const { client, fetching } = await fixture();
        for (const route of routes) {
            for (const [op, path, method] of [
                ["openai-models", "/v1/models", "GET"],
                ["openai-whisper", "/v1/audio/transcriptions", "POST"],
            ]) {
                let fixed: unknown;
                for (const contentType of ["text/plain", "application/octet-stream"]) {
                    for (const body of [`echo ${secret}`, `{"nested":[{"value":${escaped}}]}`, `{${escaped}:true}`]) {
                        fetching.mockImplementation(
                            async () => new Response(body, { headers: { "content-type": contentType } }),
                        );
                        const response = await request(client, route, op, path, { method });
                        expect(response.status, `${op} ${contentType} ${body}`).toBe(502);
                        const error = await response.json();
                        expect(error).toEqual({ error: expect.stringContaining(op) });
                        expect(JSON.stringify(error)).not.toContain("SENTINEL");
                        if (fixed === undefined) fixed = error;
                        else expect(error).toEqual(fixed);
                    }
                }
            }
        }
    });

    it("preserves five-character coincidences in proxy2 JSON and refuses six-character credential echoes", async () => {
        const { client, fetching, setKey } = await fixture();
        const json = { data: [{ id: "model-abcde" }] };
        await setKey("abcde");
        fetching.mockImplementation(async () => Response.json(json));
        const short = await request(client, "/proxy2");
        expect.soft(short.status).toBe(200);
        expect.soft(await short.json()).toEqual(json);

        await setKey("abcdef");
        fetching.mockImplementation(
            async () =>
                new Response('{"data":[{"id":"model-abcde\\u0066"}]}', {
                    headers: { "content-type": "application/json" },
                }),
        );
        const long = await request(client, "/proxy2");
        expect(long.status).toBe(502);
        expect(await long.json()).toEqual({ error: expect.stringContaining("openai-models") });
    });

    it("preserves clean inspected response bytes and bodyless statuses", async () => {
        const { client, fetching } = await fixture();
        for (const route of routes) {
            for (const [op, path, method] of [
                ["openai-models", "/v1/models", "GET"],
                ["openai-whisper", "/v1/audio/transcriptions", "POST"],
            ]) {
                for (const [contentType, bytes] of [
                    ["application/json", new TextEncoder().encode(' { "data" : [1, 2] }\n')],
                    ["application/octet-stream", new Uint8Array([0x00, 0xff, 0x80, 0x0a])],
                ] as const) {
                    fetching.mockImplementation(
                        async () =>
                            new Response(
                                new ReadableStream({
                                    start(controller) {
                                        controller.enqueue(bytes.subarray(0, 1));
                                        controller.enqueue(bytes.subarray(1, 3));
                                        controller.enqueue(bytes.subarray(3));
                                        controller.close();
                                    },
                                }),
                                { headers: { "content-type": contentType } },
                            ),
                    );
                    const response = await request(client, route, op, path, { method });
                    expect(response.status).toBe(200);
                    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
                }
                for (const status of [204, 205]) {
                    fetching.mockImplementation(
                        async () => new Response(null, { status, headers: { "content-type": "application/json" } }),
                    );
                    const response = await request(client, route, op, path, { method });
                    expect(response.status).toBe(status);
                    expect(response.body).toBeNull();
                    expect(await response.text()).toBe("");
                }
            }
        }
    });

    it("replaces credential-bearing JSON errors regardless of Content-Type and redacts non-JSON errors inline", async () => {
        const { client, fetching } = await fixture();
        for (const route of routes) {
            // Error inspection also applies to a binary row.
            for (const [op, path, method] of [
                ["openai-models", "/v1/models", "GET"],
                ["openai-tts", "/v1/audio/speech", "POST"],
            ]) {
                let fixed: unknown;
                for (const contentType of ["application/json", "text/plain", "application/octet-stream"]) {
                    for (const body of [`{"error":"${secret}"}`, `{"error":{"nested":[${escaped}]}}`]) {
                        fetching.mockImplementation(
                            async () => new Response(body, { status: 401, headers: { "content-type": contentType } }),
                        );
                        const response = await request(client, route, op, path, { method });
                        expect(response.status).toBe(401);
                        expect(response.headers.get("content-type")).toContain("application/json");
                        const error = await response.json();
                        expect(error).toEqual({ error: expect.stringContaining(op) });
                        expect(JSON.stringify(error)).not.toContain("SENTINEL");
                        if (fixed === undefined) fixed = error;
                        else expect(error).toEqual(fixed);
                    }
                    fetching.mockImplementation(
                        async () =>
                            new Response(`denied ${secret}; retry later`, {
                                status: 401,
                                headers: { "content-type": contentType },
                            }),
                    );
                    const response = await request(client, route, op, path, { method });
                    expect(response.status).toBe(401);
                    expect(await response.text()).toBe("denied [redacted]; retry later");
                }
            }
        }
    });

    it("refuses a credential hidden beyond the decoded traversal limit on success and error", async () => {
        const { client, fetching } = await fixture();
        const body = "[".repeat(12_000) + escaped + "]".repeat(12_000);
        for (const route of routes) {
            for (const status of [200, 401]) {
                fetching.mockImplementation(
                    async () => new Response(body, { status, headers: { "content-type": "application/octet-stream" } }),
                );
                const response = await request(client, route);
                expect(response.status).toBe(status === 200 ? 502 : 401);
                expect(await response.json()).toEqual({ error: expect.stringContaining("openai-models") });
            }
        }
    });

    it("passes opaque binary media unchecked but refuses credential echoes in JSON, text and XML media answers", async () => {
        const { client, fetching } = await fixture();
        const bytes = new TextEncoder().encode(`\0${secret}\0`);
        for (const route of routes) {
            fetching.mockImplementation(async () => new Response(bytes, { headers: { "content-type": "audio/mpeg" } }));
            const media = await request(client, route, "openai-tts", "/v1/audio/speech", { method: "POST" });
            expect(media.status).toBe(200);
            expect(new Uint8Array(await media.arrayBuffer())).toEqual(bytes);
            for (const [contentType, body] of [
                ["application/json", `{"voice":${escaped}}`],
                ["text/plain", `{"voice":${escaped}}`],
                ["application/xml", `<error>${secret}</error>`],
            ]) {
                fetching.mockImplementation(
                    async () => new Response(body, { headers: { "content-type": contentType } }),
                );
                const refused = await request(client, route, "openai-tts", "/v1/audio/speech", { method: "POST" });
                expect(refused.status, contentType).toBe(502);
                expect(await refused.json()).toEqual({ error: expect.stringContaining("openai-tts") });
            }
        }
    });

    it("checks maintenance and epoch after the request body and before resolving a stored profile", async () => {
        const { client, fetching } = await fixture();
        for (const route of routes) {
            for (const maintenance of [false, true]) {
                let releaseMaintenance!: () => void;
                const held = new Promise<void>((resolve) => {
                    releaseMaintenance = resolve;
                });
                let entered!: () => void;
                const closed = new Promise<void>((resolve) => {
                    entered = resolve;
                });
                const maintaining = maintenance
                    ? client.context.snapshots.withMaintenance(async () => {
                          entered();
                          await held;
                      })
                    : Promise.resolve();
                if (maintenance) await closed;
                let read!: () => void;
                const reading = new Promise<void>((resolve) => {
                    read = resolve;
                });
                let releaseBody!: () => void;
                const bodyReady = new Promise<void>((resolve) => {
                    releaseBody = resolve;
                });
                const body = new ReadableStream<Uint8Array>(
                    {
                        async pull(controller) {
                            read();
                            await bodyReady;
                            controller.enqueue(new TextEncoder().encode("{}"));
                            controller.close();
                        },
                    },
                    { highWaterMark: 0 },
                );
                const pending = client.request(
                    route,
                    {
                        method: "POST",
                        body,
                        duplex: "half",
                        headers: {
                            "risu-aux-op": "nanogpt-balance",
                            "risu-url": encodeURIComponent("https://nano-gpt.com/api/check-balance"),
                            "risu-aux-profile": "deleted-profile",
                        },
                    } as RequestInit,
                    "stale-tab-epoch",
                );
                try {
                    await Promise.race([
                        reading,
                        pending.then(() => {
                            throw new Error("Admission answered before reading the body");
                        }),
                    ]);
                    expect(fetching).not.toHaveBeenCalled();
                    releaseBody();
                    const response = await pending;
                    expect(response.status).toBe(maintenance ? 503 : 412);
                    if (!maintenance) {
                        expect(response.headers.get("risu-aux-refusal")).toBe("epoch");
                        expect(await response.json()).toEqual({ error: "EpochMismatch", epoch: client.epoch });
                    }
                    expect(fetching).not.toHaveBeenCalled();
                } finally {
                    releaseBody();
                    releaseMaintenance();
                    await Promise.allSettled([pending, maintaining]);
                }
            }
        }
    });

    it("keeps request epochs private and strips upstream refusal markers while preserving provider 412 bodies", async () => {
        const { client, fetching } = await fixture();
        const body = '{ "error": "EpochMismatch", "epoch": "provider-epoch" }\n';
        fetching.mockImplementation(async (_url, init) => {
            expect(new Headers(init?.headers).has("x-resource-epoch")).toBe(false);
            return new Response(body, {
                status: 412,
                headers: { "risu-aux-refusal": "epoch", "content-type": "application/json" },
            });
        });
        for (const route of routes) {
            for (const headers of [{}, { "risu-header": rh({ "X-Resource-Epoch": "inner-epoch" }) }]) {
                const response = await request(client, route, "openai-models", "/v1/models", { headers });
                expect(response.status).toBe(412);
                expect(response.headers.get("risu-aux-refusal")).toBeNull();
                expect(await response.text()).toBe(body);
            }
        }
        expect(fetching).toHaveBeenCalledTimes(4);
    });
});
