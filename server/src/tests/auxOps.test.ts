// @vitest-environment node
import http from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { encodeSecretPath, type SecretPath } from "../../../shared/llmSecrets.ts";
import { AUX_OPS, planAuxOp, type AuxOpName, type AuxRecords } from "../llm/auxOps.ts";
import { allowListenerOrigin, createResourceTestClient, type ResourceTestClient } from "./testSupport.ts";

// Auxiliary operations for model discovery, account, token counts, speech, images, embeddings,
// translation, and search, including endpoints resolved from the stored settings
// (`server/src/llm/auxOps.ts`, the `risu-aux-op` branch of `/proxy2` in
// `server/src/routes/proxy.ts`), table-driven against a local recording upstream: each row's origin,
// method, path, query allowlist, credential injection, a GET without a
// body, a missing key, no redirect followed; and the response policy: a successful JSON answer is
// checked as the tab would read it (text and decoded, values and property names) and refused with 502
// when it carries the stored credential (as stored or as injected, trimmed); a JSON error carrying it
// is refused as a whole; a non-JSON body passes; a body that fails mid-read or is not JSON is a 502,
// never an empty success. Stored endpoint queries and multipart/binary bytes survive forwarding.
// The six original rows are covered in `llmRoutes.test.ts`.

const SECRET = {
    openai: "sk-openai-SENTINEL-2222",
    claude: "sk-ant-SENTINEL-3333",
    openrouter: "sk-or-SENTINEL-4444",
    nanogpt: "ng-SENTINEL-5555",
    ollama: "ol-SENTINEL-6666",
    google: "AIza-google-SENTINEL-7777",
};
const ORIGINS = [
    "https://api.openai.com",
    "https://generativelanguage.googleapis.com",
    "https://api.anthropic.com",
    "https://openrouter.ai",
    "https://nano-gpt.com",
    "https://ollama.com",
];

type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: Buffer };
type Mode =
    | "json"
    | "echo-plain"
    | "echo-escaped"
    | "echo-key-name"
    | "echo-header"
    | "error-json-escaped"
    | "broken"
    | "not-json"
    | "audio"
    | "image"
    | "zip"
    | "vtt"
    | "redirect";
const upstreamRequests: Seen[] = [];
const forwardedUrls: string[] = [];
const BINARY = Buffer.from([0x50, 0x4b, 0x00, 0xff, 0x80, 0x0d, 0x0a, 0x7f]);
let upstreamMode: Mode = "json";
let upstream: { url: string; close(): void };
const realFetch = globalThis.fetch;

/** Extract the credential received by the recording provider so it can try to echo it back. */
function credentialOf(seen: Seen): string {
    const auth = seen.headers.authorization;
    for (const prefix of ["Bearer ", "Key ", "DeepL-Auth-Key "]) {
        if (typeof auth === "string" && auth.startsWith(prefix)) return auth.slice(prefix.length);
    }
    for (const header of ["x-api-key", "xi-api-key"]) {
        const key = seen.headers[header];
        if (typeof key === "string") return key;
    }
    return new URL(seen.url, "http://x").searchParams.get("key") ?? "";
}

/** Every character as a JSON `\uXXXX` escape: what a text match cannot see, and the tab decodes. */
const escaped = (text: string) =>
    [...text].map((ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");

async function startUpstream() {
    const server = http.createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
            chunks.push(chunk as Buffer);
        }
        const seen: Seen = {
            method: req.method ?? "",
            url: req.url ?? "",
            headers: req.headers,
            body: Buffer.concat(chunks),
        };
        upstreamRequests.push(seen);
        const credential = credentialOf(seen);
        const json = { "content-type": "application/json", "x-upstream": "aux" };
        switch (upstreamMode) {
            case "audio":
            case "image":
            case "zip":
                res.writeHead(200, {
                    "content-type": { audio: "audio/mpeg", image: "image/png", zip: "application/zip" }[upstreamMode],
                });
                res.write(BINARY.subarray(0, 3));
                res.end(BINARY.subarray(3));
                return;
            case "redirect":
                res.writeHead(302, { location: "/elsewhere" });
                res.end("moved");
                return;
            case "echo-plain":
                res.writeHead(200, json);
                res.end(JSON.stringify({ data: [{ id: "m" }], token: credential }));
                return;
            case "echo-escaped":
                res.writeHead(200, json);
                res.end(`{"data":[{"id":"m"}],"token":"${escaped(credential)}"}`);
                return;
            case "echo-key-name":
                res.writeHead(200, json);
                res.end(`{"data":[],"${escaped(credential)}":1}`);
                return;
            case "echo-header":
                res.writeHead(200, { ...json, "x-provider-debug": `key was ${credential}` });
                res.end(JSON.stringify({ data: [{ id: "m" }] }));
                return;
            case "error-json-escaped":
                res.writeHead(401, { ...json, "x-provider-debug": `key was ${credential}` });
                res.end(`{"error":{"message":"rejected ${escaped(credential)}"}}`);
                return;
            case "broken":
                // The headers and a first chunk arrive; the socket dies before the body ends.
                res.writeHead(200, json);
                res.flushHeaders();
                res.write('{"data":[{"id":"m"},', () => setTimeout(() => res.destroy(), 20));
                return;
            case "not-json":
                res.writeHead(200, json);
                res.end("not json at all");
                return;
            case "vtt":
                res.writeHead(200, { "content-type": "text/vtt", "x-upstream": "aux" });
                res.end("WEBVTT\n\n00:00.000 --> 00:01.000\nhello\n");
                return;
            default: {
                // The echoed path carries no `key` parameter (the query rows inject the credential there).
                const url = new URL(seen.url, "http://x");
                url.searchParams.delete("key");
                res.writeHead(200, json);
                res.end(JSON.stringify({ ok: true, path: url.pathname + url.search, method: seen.method }));
            }
        }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    allowListenerOrigin(server);
    const { port } = server.address() as { port: number };
    return {
        url: `http://127.0.0.1:${port}`,
        close() {
            server.closeAllConnections();
            server.close();
        },
    };
}

let client: ResourceTestClient;

async function openClient() {
    client = await createResourceTestClient();
    onTestFinished(client.close);
}

async function writeSecret(target: SecretPath, value: string) {
    const current = (await (await client.get("llmSecrets", "main")).json()) as { revision: string };
    const res = await client.json(
        `/api/llm-secrets/${encodeSecretPath(target)}`,
        { value, baseRevision: current.revision },
        { method: "PUT" },
    );
    expect(res.status).toBe(200);
}

async function seed(overrides: Partial<typeof SECRET> = {}) {
    await openClient();
    const values = { ...SECRET, ...overrides };
    await writeSecret({ kind: "flat", field: "openAIKey" }, values.openai);
    await writeSecret({ kind: "flat", field: "claudeAPIKey" }, values.claude);
    await writeSecret({ kind: "flat", field: "openrouterKey" }, values.openrouter);
    await writeSecret({ kind: "flat", field: "nanogptKey" }, values.nanogpt);
    await writeSecret({ kind: "flat", field: "ollamaApiKey" }, values.ollama);
    await writeSecret({ kind: "nested", field: "google" }, values.google);
}

const aux = (
    name: string,
    url: string,
    init: {
        method?: "GET" | "POST";
        headers?: Record<string, string>;
        body?: string | Uint8Array<ArrayBuffer>;
        profileId?: string;
        rawHeaders?: boolean;
    } = {},
) => {
    const method = init.method ?? AUX_OPS[name as AuxOpName]?.method ?? "GET";
    return client.request("/proxy2", {
        method,
        headers: {
            "risu-aux-op": name,
            "risu-url": encodeURIComponent(url),
            ...(init.rawHeaders
                ? init.headers
                : {
                      "risu-header": encodeURIComponent(
                          JSON.stringify(init.headers ?? { "content-type": "application/json" }),
                      ),
                  }),
            ...(init.profileId !== undefined ? { "risu-aux-profile": init.profileId } : {}),
        },
        ...(method === "GET" ? {} : { body: init.body ?? JSON.stringify({ input: name }) }),
    });
};

beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    upstream = await startUpstream();
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const parsed = new URL(url);
        if ([...ORIGINS, ...PROVIDER_ROWS.map((row) => new URL(row.url).origin)].includes(parsed.origin)) {
            forwardedUrls.push(url);
            return realFetch(upstream.url + parsed.pathname + parsed.search, init);
        }
        return realFetch(input, init);
    }) as typeof fetch;
});
afterAll(() => {
    globalThis.fetch = realFetch;
    upstream.close();
    vi.restoreAllMocks();
});
beforeEach(() => {
    upstreamRequests.length = 0;
    forwardedUrls.length = 0;
    upstreamMode = "json";
});

type Row = [AuxOpName, "GET" | "POST", string, string, "bearer" | "x-api-key" | "query", string];
const ROWS: Row[] = [
    [
        "google-models",
        "GET",
        "https://generativelanguage.googleapis.com/v1beta/models",
        "/v1beta/models",
        "query",
        SECRET.google,
    ],
    ["anthropic-models", "GET", "https://api.anthropic.com/v1/models", "/v1/models", "x-api-key", SECRET.claude],
    ["openai-models", "GET", "https://api.openai.com/v1/models", "/v1/models", "bearer", SECRET.openai],
    [
        "openrouter-providers",
        "GET",
        "https://openrouter.ai/api/v1/providers",
        "/api/v1/providers",
        "bearer",
        SECRET.openrouter,
    ],
    ["openrouter-models", "GET", "https://openrouter.ai/api/v1/models", "/api/v1/models", "bearer", SECRET.openrouter],
    [
        "nanogpt-balance",
        "POST",
        "https://nano-gpt.com/api/check-balance",
        "/api/check-balance",
        "x-api-key",
        SECRET.nanogpt,
    ],
    [
        "nanogpt-subscription",
        "GET",
        "https://nano-gpt.com/api/subscription/v1/usage",
        "/api/subscription/v1/usage",
        "bearer",
        SECRET.nanogpt,
    ],
    [
        "nanogpt-subscription-models",
        "GET",
        "https://nano-gpt.com/api/subscription/v1/models?detailed=true",
        "/api/subscription/v1/models?detailed=true",
        "bearer",
        SECRET.nanogpt,
    ],
    [
        "nanogpt-model-providers",
        "GET",
        "https://nano-gpt.com/api/models/vendor%2Fmodel-1/providers",
        "/api/models/vendor%2Fmodel-1/providers",
        "bearer",
        SECRET.nanogpt,
    ],
    [
        "nanogpt-models",
        "GET",
        "https://nano-gpt.com/api/personalized/v1/models?detailed=true",
        "/api/personalized/v1/models?detailed=true",
        "bearer",
        SECRET.nanogpt,
    ],
    ["ollama-cloud-tags", "GET", "https://ollama.com/api/tags", "/api/tags", "bearer", SECRET.ollama],
    [
        "google-count-tokens",
        "POST",
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:countTokens",
        "/v1beta/models/gemini-2.0-flash:countTokens",
        "query",
        SECRET.google,
    ],
];

describe("the discovery, account, and count rows", () => {
    it("send each row with its method to its exact endpoint, inject the stored credential in the row's way, and send no body on a GET", async () => {
        await seed();
        for (const [name, method, url, path, inject, secret] of ROWS) {
            upstreamRequests.length = 0;
            const res = await aux(name, url, {
                method,
                headers: {
                    "content-type": "application/json",
                    "anthropic-version": "2023-06-01",
                    Authorization: "Bearer client-value",
                    "x-api-key": "client-value",
                    "risu-auth": "leak",
                },
            });
            expect(res.status, name).toBe(200);
            expect(res.headers.get("x-upstream"), name).toBe("aux");
            const body = (await res.json()) as { ok: boolean; path: string; method: string };
            expect(body.ok, name).toBe(true);
            expect(upstreamRequests, name).toHaveLength(1);
            const seen = upstreamRequests[0];
            expect(seen.method, name).toBe(method);
            expect(seen.headers["risu-auth"], name).toBeUndefined();
            expect(seen.headers["risu-aux-op"], name).toBeUndefined();
            expect(seen.headers["anthropic-version"], name).toBe("2023-06-01");
            if (inject === "bearer") {
                expect(seen.url, name).toBe(path);
                expect(seen.headers.authorization, name).toBe(`Bearer ${secret}`);
                expect(seen.headers["x-api-key"], name).toBeUndefined();
            } else if (inject === "x-api-key") {
                expect(seen.url, name).toBe(path);
                expect(seen.headers["x-api-key"], name).toBe(secret);
                expect(seen.headers.authorization, name).toBeUndefined();
            } else {
                expect(seen.url, name).toBe(`${path}?key=${encodeURIComponent(secret)}`);
                expect(seen.headers.authorization, name).toBeUndefined();
                expect(seen.headers["x-api-key"], name).toBeUndefined();
            }
            if (method === "GET") {
                expect(seen.body.length, name).toBe(0);
                expect(seen.headers["content-length"], name).toBeUndefined();
                expect(seen.headers["transfer-encoding"], name).toBeUndefined();
            } else {
                expect(seen.body.toString(), name).toBe(JSON.stringify({ input: name }));
            }
            // The answer carries no credential, and no client log would either: the row is the only key holder.
            expect(JSON.stringify(body), name).not.toContain(secret);
        }
    });

    it("refuse another method, origin, path, or query parameter, a redirect, and a missing key, sending nothing or following nothing", async () => {
        await seed({ ollama: "   " });
        const refused: [string, string, "GET" | "POST"][] = [
            ["google-models", "https://generativelanguage.googleapis.com/v1beta/models", "POST"],
            ["nanogpt-balance", "https://nano-gpt.com/api/check-balance", "GET"],
            ["openai-models", "https://evil.example/v1/models", "GET"],
            ["openai-models", "http://api.openai.com/v1/models", "GET"],
            ["openai-models", "https://api.openai.com/v1/models/gpt-4", "GET"],
            ["openai-models", "https://api.openai.com/v1/models?foo=1", "GET"],
            ["nanogpt-models", "https://nano-gpt.com/api/personalized/v1/models?detailed=true&x=1", "GET"],
            ["nanogpt-model-providers", "https://nano-gpt.com/api/models/a/b/providers", "GET"],
            ["anthropic-models", "https://api.anthropic.com/v1/models/", "GET"],
            ["google-count-tokens", "https://generativelanguage.googleapis.com/v1beta/models/../x:countTokens", "POST"],
            [
                "google-count-tokens",
                "https://generativelanguage.googleapis.com/v1beta/models/gemini:generateContent",
                "POST",
            ],
            ["ollama-cloud-tags", "https://ollama.com/api/tags", "GET"],
        ];
        for (const [name, url, method] of refused) {
            const res = await aux(name, url, { method });
            expect(res.status, `${name} ${method} ${url}`).toBe(400);
            const text = await res.text();
            for (const secret of Object.values(SECRET)) {
                expect(text).not.toContain(secret);
            }
        }
        expect((await (await aux("ollama-cloud-tags", "https://ollama.com/api/tags")).json()) as unknown).toEqual({
            error: "No credential is stored for ollama-cloud-tags",
        });
        expect(upstreamRequests).toHaveLength(0);
        // A client-sent `key`, `api_key`, or `token` parameter is dropped before the row's own goes in.
        const stripped = await aux(
            "google-models",
            "https://generativelanguage.googleapis.com/v1beta/models?key=client&api_key=client&token=client",
        );
        expect(stripped.status).toBe(200);
        expect(upstreamRequests[0].url).toBe(`/v1beta/models?key=${encodeURIComponent(SECRET.google)}`);
        upstreamMode = "redirect";
        const redirected = await aux("openrouter-models", "https://openrouter.ai/api/v1/models");
        expect(redirected.status).toBe(502);
        expect(((await redirected.json()) as { error: string }).error).toMatch(/redirect/);
        expect(upstreamRequests).toHaveLength(2);
    });
});

describe("the response policy", () => {
    const succeeded = async (name: AuxOpName, url: string) => {
        const res = await aux(name, url);
        expect(res.status, name).toBe(502);
        const text = await res.text();
        expect(JSON.parse(text)).toEqual({ error: `The ${name} answer carried the stored credential; it is not sent` });
        return text;
    };

    it("refuses a successful JSON answer that carries the credential as text, Unicode-escaped, or as a property name, and passes clean JSON with its headers", async () => {
        await seed();
        for (const mode of ["echo-plain", "echo-escaped", "echo-key-name"] as const) {
            upstreamMode = mode;
            for (const [name, url, secret] of [
                ["openai-models", "https://api.openai.com/v1/models", SECRET.openai],
                ["anthropic-models", "https://api.anthropic.com/v1/models", SECRET.claude],
                ["google-models", "https://generativelanguage.googleapis.com/v1beta/models", SECRET.google],
            ] as const) {
                const text = await succeeded(name, url);
                expect(text, `${mode} ${name}`).not.toContain(secret);
                expect(text, `${mode} ${name}`).not.toContain(escaped(secret));
            }
        }
        upstreamMode = "json";
        const clean = await aux("openai-models", "https://api.openai.com/v1/models");
        expect(clean.status).toBe(200);
        expect(clean.headers.get("content-type")).toContain("application/json");
        expect(clean.headers.get("x-upstream")).toBe("aux");
        expect(await clean.json()).toEqual({ ok: true, path: "/v1/models", method: "GET" });
    });

    it("knows the credential as injected: a padded stored key echoed trimmed is refused in a body and redacted in a header", async () => {
        const padded = "  sk-padded-SENTINEL-8888  ";
        await seed({ openai: padded, claude: "  sk-ant-padded-SENTINEL-9999 ", google: " AIza-padded-SENTINEL-0000 " });
        upstreamMode = "echo-plain";
        const res = await aux("openai-models", "https://api.openai.com/v1/models");
        expect(res.status).toBe(502);
        expect(upstreamRequests[0].headers.authorization).toBe(`Bearer ${padded.trim()}`);
        const text = await res.text();
        expect(text).not.toContain(padded.trim());
        upstreamMode = "echo-header";
        const header = await aux("openai-models", "https://api.openai.com/v1/models");
        expect(header.status).toBe(200);
        expect(header.headers.get("x-provider-debug")).toBe("key was [redacted]");
        expect(await header.json()).toEqual({ data: [{ id: "m" }] });
        // The same for a trimmed `x-api-key` and for the untrimmed query key.
        upstreamMode = "echo-escaped";
        expect((await aux("anthropic-models", "https://api.anthropic.com/v1/models")).status).toBe(502);
        expect(upstreamRequests.at(-1)!.headers["x-api-key"]).toBe("sk-ant-padded-SENTINEL-9999");
        expect((await aux("google-models", "https://generativelanguage.googleapis.com/v1beta/models")).status).toBe(
            502,
        );
    });

    it("refuses a JSON error carrying the credential, escaped or not, as a whole under its status, with its headers redacted", async () => {
        await seed();
        upstreamMode = "error-json-escaped";
        const res = await aux("nanogpt-subscription", "https://nano-gpt.com/api/subscription/v1/usage");
        expect(res.status).toBe(401);
        const text = await res.text();
        expect(JSON.parse(text)).toEqual({
            error: "The nanogpt-subscription endpoint answered 401 with the stored credential in it",
        });
        expect(text).not.toContain(SECRET.nanogpt);
        expect(text).not.toContain(escaped(SECRET.nanogpt));
        expect(res.headers.get("x-provider-debug")).toBeNull();
    });

    it("answers 502 for a body that fails mid-read or is not JSON, never an empty success, and passes a non-JSON body through", async () => {
        await seed();
        upstreamMode = "broken";
        const broken = await aux("openrouter-models", "https://openrouter.ai/api/v1/models");
        expect(broken.status).toBe(502);
        expect(await broken.json()).toEqual({ error: "The openrouter-models answer could not be read" });
        upstreamMode = "not-json";
        for (const [name, url] of [
            ["openrouter-models", "https://openrouter.ai/api/v1/models"],
            ["google-count-tokens", "https://generativelanguage.googleapis.com/v1beta/models/gemini:countTokens"],
        ] as const) {
            const notJson = await aux(name, url);
            expect(notJson.status, name).toBe(502);
            expect(await notJson.json()).toEqual({ error: `The ${name} answer is not valid JSON` });
        }
        upstreamMode = "vtt";
        const vtt = await aux("openai-whisper", "https://api.openai.com/v1/audio/transcriptions", {
            method: "POST",
            headers: { "content-type": "multipart/form-data; boundary=x" },
            body: "--x--",
        });
        expect(vtt.status).toBe(200);
        expect(vtt.headers.get("content-type")).toBe("text/vtt");
        expect(await vtt.text()).toBe("WEBVTT\n\n00:00.000 --> 00:01.000\nhello\n");
    });
});

describe("planAuxOp", () => {
    it("answers both forms of the credential for the redactor, the injected one trimmed for a header and as stored for a query", () => {
        const secrets: AuxRecords = {
            llmSecrets: { openAIKey: " sk-1 ", google: { accessToken: " g-1 " }, claudeAPIKey: "\tc-1\n" },
            secrets: {},
            memoryTranslateMedia: {},
        };
        const bearer = planAuxOp("openai-models", "https://api.openai.com/v1/models", "GET", new Headers(), secrets);
        expect(bearer).toMatchObject({ ok: true, secrets: [" sk-1 ", "sk-1"] });
        expect((bearer as { headers: Headers }).headers.get("authorization")).toBe("Bearer sk-1");
        const apiKey = planAuxOp(
            "anthropic-models",
            "https://api.anthropic.com/v1/models",
            "GET",
            new Headers(),
            secrets,
        );
        expect(apiKey).toMatchObject({ ok: true, secrets: ["\tc-1\n", "c-1"] });
        expect((apiKey as { headers: Headers }).headers.get("x-api-key")).toBe("c-1");
        const query = planAuxOp(
            "google-models",
            "https://generativelanguage.googleapis.com/v1beta/models",
            "GET",
            new Headers(),
            secrets,
        );
        expect(query).toMatchObject({
            ok: true,
            secrets: [" g-1 ", " g-1 "],
            url: expect.stringContaining("key=+g-1+"),
        });
        // Every row names a fixed HTTPS origin or an endpoint resolved from stored settings, and a method.
        for (const [name, op] of Object.entries(AUX_OPS)) {
            if (!op.target) expect(op.origin, name).toMatch(/^https:\/\/[^/]+$/);
            expect(["GET", "POST"], name).toContain(op.method);
        }
    });
});

async function putCollection(kind: string, data: unknown) {
    const current = (await (await client.get(kind, "main")).json()) as { revision: string | null };
    expect((await client.put(kind, "main", { baseRevision: current.revision, data })).status).toBe(200);
}
const NAMED = "named-key-SENTINEL-9999";
async function profileRecords(
    modelId = "nanogpt",
    credentialId: string | undefined = "named",
    type = "custom",
    key = NAMED,
) {
    await putCollection("modelProfiles", [{ id: "edited", name: "Edited connection", modelId, credentialId }]);
    await putCollection("credentials", [{ id: "named", name: "Named key", type }]);
    if (key) await writeSecret({ kind: "entry", field: "credentials", id: "named" }, key);
}
const DISCOVERY_ROWS = [
    ["google-models", "gemini-4-argon", "https://generativelanguage.googleapis.com/v1beta/models", SECRET.google],
    ["anthropic-models", "claude-opus-5", "https://api.anthropic.com/v1/models", SECRET.claude],
    ["openai-models", "gpt-5.5", "https://api.openai.com/v1/models", SECRET.openai],
] as const;
const PROFILE_ROWS = [
    ["nanogpt-models", "nanogpt", "https://nano-gpt.com/api/personalized/v1/models?detailed=true", SECRET.nanogpt],
    [
        "nanogpt-subscription-models",
        "nanogpt",
        "https://nano-gpt.com/api/subscription/v1/models?detailed=true",
        SECRET.nanogpt,
    ],
    ["nanogpt-balance", "nanogpt", "https://nano-gpt.com/api/check-balance", SECRET.nanogpt],
    ["nanogpt-subscription", "nanogpt", "https://nano-gpt.com/api/subscription/v1/usage", SECRET.nanogpt],
    ["nanogpt-model-providers", "nanogpt", "https://nano-gpt.com/api/models/vendor%2Fmodel/providers", SECRET.nanogpt],
    ["ollama-cloud-tags", "ollama-cloud", "https://ollama.com/api/tags", SECRET.ollama],
    ["openrouter-models", "openrouter", "https://openrouter.ai/api/v1/models", SECRET.openrouter],
    ["openrouter-providers", "openrouter", "https://openrouter.ai/api/v1/providers", SECRET.openrouter],
    ...DISCOVERY_ROWS,
] as const;

describe("auxiliary profile credentials", () => {
    it.each(PROFILE_ROWS)(
        "uses the stored binding for %s and the flat key when unbound",
        async (name, modelId, url, defaultKey) => {
            await seed();
            await profileRecords(modelId);
            expect((await aux(name, url, { profileId: "edited" })).status).toBe(200);
            expect(credentialOf(upstreamRequests[0])).toBe(NAMED);
            await putCollection("modelProfiles", [{ id: "edited", name: "Edited", modelId }]);
            expect((await aux(name, url, { profileId: "edited" })).status).toBe(200);
            expect(credentialOf(upstreamRequests[1])).toBe(defaultKey);
        },
    );
    it.each(DISCOVERY_ROWS)(
        "strips profile headers and protects the named key in %s responses",
        async (name, modelId, url) => {
            await seed();
            await profileRecords(modelId);
            upstreamMode = "echo-header";
            const header = await aux(name, url, {
                profileId: "edited",
                headers: { "risu-aux-profile": "embedded-profile" },
            });
            expect(header.status).toBe(200);
            expect(credentialOf(upstreamRequests[0])).toBe(NAMED);
            expect(upstreamRequests[0].headers["risu-aux-profile"]).toBeUndefined();
            expect(header.headers.get("x-provider-debug")).toBe("key was [redacted]");
            expect(await header.json()).toEqual({ data: [{ id: "m" }] });

            upstreamMode = "echo-escaped";
            const body = await aux(name, url, { profileId: "edited", rawHeaders: true });
            expect(body.status).toBe(502);
            expect(upstreamRequests[1].headers["risu-aux-profile"]).toBeUndefined();
            const text = await body.text();
            expect(text).not.toContain(NAMED);
            expect(text).not.toContain(escaped(NAMED));
        },
    );
    it.each([
        [
            "missing",
            "openai-models",
            "gpt-5.5",
            "gone",
            "openai",
            NAMED,
            'Cannot request model "GPT 5.5 (gpt-5.5)": The bound credential no longer exists.',
        ],
        [
            "empty",
            "anthropic-models",
            "claude-opus-5",
            "named",
            "anthropic",
            "",
            'Cannot request model "Claude 5 Opus (claude-opus-5)" with credential "Named key": The bound credential has no key.',
        ],
        [
            "wrong-type",
            "google-models",
            "gemini-4-argon",
            "named",
            "openai",
            NAMED,
            'Cannot request model "Gemini 4 Argon (gemini-4-argon)" with credential "Named key": The bound credential\'s type is not accepted by this model.',
        ],
    ])(
        "refuses a %s discovery binding with the generation error instead of using defaults",
        async (_reason, name, modelId, credentialId, type, key, error) => {
            await seed();
            await profileRecords(modelId, credentialId, type, key);
            const response = await aux(
                name,
                AUX_OPS[name as AuxOpName].origin + (name === "google-models" ? "/v1beta/models" : "/v1/models"),
                { profileId: "edited" },
            );
            expect(response.status).toBe(400);
            expect(await response.json()).toEqual({ error });
            expect(upstreamRequests).toHaveLength(0);
        },
    );
    it("refuses a discovery profile from another credential slot without forwarding", async () => {
        await seed();
        await profileRecords("gpt-5.5", "named", "openai");
        const response = await aux("google-models", DISCOVERY_ROWS[0][2], { profileId: "edited" });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: "The model profile does not use the google credential slot" });
        expect(upstreamRequests).toHaveLength(0);
    });
    it("requires an API key for discovery even when a Google profile resolves to a Vertex account", () => {
        expect(
            planAuxOp(
                "google-models",
                DISCOVERY_ROWS[0][2],
                "GET",
                new Headers(),
                { llmSecrets: { google: { accessToken: SECRET.google } }, secrets: {}, memoryTranslateMedia: {} },
                {
                    slot: "google",
                    credential: { kind: "vertex", clientEmail: "service@example.test", privateKey: NAMED },
                },
            ),
        ).toEqual({ ok: false, status: 400, error: "google-models requires an API key" });
    });
    it.each(["echo-escaped", "echo-header", "error-json-escaped"] as const)(
        "redacts the named credential from %s",
        async (mode) => {
            await seed();
            await profileRecords();
            upstreamMode = mode;
            const response = await aux("nanogpt-models", PROFILE_ROWS[0][2], { profileId: "edited" });
            expect(credentialOf(upstreamRequests[0])).toBe(NAMED);
            expect(response.status).toBe(mode === "echo-header" ? 200 : mode === "error-json-escaped" ? 401 : 502);
            const text = await response.text();
            expect(text).not.toContain(NAMED);
            expect(text).not.toContain(escaped(NAMED));
            if (mode === "echo-header") expect(response.headers.get("x-provider-debug")).toBe("key was [redacted]");
        },
    );
    it.each([false, true])("strips the profile header with rawHeaders=%s", async (rawHeaders) => {
        await seed();
        await profileRecords();
        const response = await aux("nanogpt-models", PROFILE_ROWS[0][2], {
            profileId: "edited",
            rawHeaders,
            headers: { "risu-aux-profile": "embedded-profile" },
        });
        expect(response.status).toBe(200);
        expect(credentialOf(upstreamRequests[0])).toBe(NAMED);
        expect(upstreamRequests[0].headers["risu-aux-profile"]).toBeUndefined();
    });
    it.each(["", "deleted-profile"])(
        "rejects the invalid or missing profile %j before forwarding",
        async (profileId) => {
            await seed();
            const response = await aux("nanogpt-models", PROFILE_ROWS[0][2], { profileId });
            expect(response.status).toBe(400);
            expect(upstreamRequests).toHaveLength(0);
        },
    );
    it.each([
        [
            "missing",
            "nanogpt",
            "gone",
            "custom",
            NAMED,
            'Cannot request model "NanoGPT (nanogpt)": The bound credential no longer exists.',
        ],
        [
            "empty",
            "nanogpt",
            "named",
            "custom",
            "",
            'Cannot request model "NanoGPT (nanogpt)" with credential "Named key": The bound credential has no key.',
        ],
        [
            "whitespace",
            "nanogpt",
            "named",
            "custom",
            "   ",
            'Cannot request model "NanoGPT (nanogpt)" with credential "Named key": The bound credential has no key.',
        ],
        [
            "type mismatch",
            "nanogpt",
            "named",
            "openai",
            NAMED,
            'Cannot request model "NanoGPT (nanogpt)" with credential "Named key": The bound credential\'s type is not accepted by this model.',
        ],
        [
            "unsupported model",
            "echo_model",
            "named",
            "custom",
            NAMED,
            'Cannot request model "Echo (echo_model)" with credential "Named key": This model does not accept a credential binding.',
        ],
    ])(
        "refuses %s with the generation message and no default fallback",
        async (_reason, modelId, credentialId, type, key, error) => {
            await seed();
            await profileRecords(modelId, credentialId, type, key);
            const response = await aux("nanogpt-models", PROFILE_ROWS[0][2], { profileId: "edited" });
            expect(response.status).toBe(400);
            expect(await response.json()).toEqual({ error });
            expect(upstreamRequests).toHaveLength(0);
        },
    );
    it.each([true, false])("rejects a different profile slot even when bound=%s", async (bound) => {
        await seed();
        await profileRecords("openrouter");
        if (!bound) await putCollection("modelProfiles", [{ id: "edited", name: "Edited", modelId: "openrouter" }]);
        expect((await aux("nanogpt-models", PROFILE_ROWS[0][2], { profileId: "edited" })).status).toBe(400);
        expect(upstreamRequests).toHaveLength(0);
    });
    it.each([
        ["openai-tts", "https://api.openai.com/v1/audio/speech"],
        ["openai-embeddings", "https://api.openai.com/v1/embeddings"],
        ["google-count-tokens", "https://generativelanguage.googleapis.com/v1beta/models/gemini:countTokens"],
    ])("rejects a profile on the slotless %s row (a media, memory, or count row)", async (name, url) => {
        await seed();
        await profileRecords();
        expect((await aux(name, url, { profileId: "edited" })).status).toBe(400);
        expect(upstreamRequests).toHaveLength(0);
    });
    it("plans a bound key with both redaction forms and strips an embedded profile header", () => {
        const plan = planAuxOp(
            "nanogpt-models",
            PROFILE_ROWS[0][2],
            "GET",
            new Headers({ "risu-aux-profile": "embedded" }),
            { llmSecrets: { nanogptKey: SECRET.nanogpt }, secrets: {}, memoryTranslateMedia: {} },
            { slot: "nanogpt", credential: { kind: "key", key: `  ${NAMED}  ` } },
        );
        expect(plan).toMatchObject({ ok: true, secrets: [`  ${NAMED}  `, NAMED] });
        if (!plan.ok) throw new Error(plan.error);
        expect(plan.headers.get("authorization")).toBe(`Bearer ${NAMED}`);
        expect(plan.headers.has("risu-aux-profile")).toBe(false);
    });
});

type ProviderRow = {
    name: AuxOpName;
    method: "GET" | "POST";
    url: string;
    keyPath: string[];
    header: "authorization" | "xi-api-key" | "query";
    prefix: string;
    stored?: { record: "secrets" | "memoryTranslateMedia"; path: string[]; url: string };
};
// Endpoints, fields and prefixes from the provider contract, independent of AUX_OPS/resolvers.
const PROVIDER_ROWS: ProviderRow[] = [
    {
        name: "elevenlabs-tts",
        method: "POST",
        url: "https://api.elevenlabs.io/v1/text-to-speech/voice-1",
        keyPath: ["elevenLabKey"],
        header: "xi-api-key",
        prefix: "",
    },
    {
        name: "elevenlabs-voices",
        method: "GET",
        url: "https://api.elevenlabs.io/v1/voices",
        keyPath: ["elevenLabKey"],
        header: "xi-api-key",
        prefix: "",
    },
    {
        name: "novelai-tts",
        method: "GET",
        url: "https://api.novelai.net/ai/generate-voice?text=hello+world&voice=seedmix&seed=42&opus=true&version=v2",
        keyPath: ["NAIApiKey"],
        header: "authorization",
        prefix: "Bearer ",
    },
    {
        name: "huggingface-tts",
        method: "POST",
        url: "https://router.huggingface.co/hf-inference/models/namespace/model-1",
        keyPath: ["huggingfaceKey"],
        header: "authorization",
        prefix: "Bearer ",
    },
    {
        name: "fishspeech-tts",
        method: "POST",
        url: "https://api.fish.audio/v1/tts",
        keyPath: ["fishSpeechKey"],
        header: "authorization",
        prefix: "Bearer ",
    },
    {
        name: "fishspeech-models",
        method: "GET",
        url: "https://api.fish.audio/model?self=true",
        keyPath: ["fishSpeechKey"],
        header: "authorization",
        prefix: "Bearer ",
    },
    {
        name: "stability-image",
        method: "POST",
        url: "https://api.stability.ai/v2beta/stable-image/generate/core",
        keyPath: ["stabilityKey"],
        header: "authorization",
        prefix: "Bearer ",
    },
    {
        name: "fal-image",
        method: "POST",
        url: "https://fal.run/fal-ai/flux/dev/image-to-image",
        keyPath: ["falToken"],
        header: "authorization",
        prefix: "Key ",
    },
    {
        name: "wavespeed-models",
        method: "GET",
        url: "https://api.wavespeed.ai/api/v3/models",
        keyPath: ["wavespeedImage", "key"],
        header: "authorization",
        prefix: "Bearer ",
    },
    {
        name: "wavespeed-submit",
        method: "POST",
        url: "https://api.wavespeed.ai/api/v3/vendor/model/edit",
        keyPath: ["wavespeedImage", "key"],
        header: "authorization",
        prefix: "Bearer ",
    },
    {
        name: "wavespeed-result",
        method: "GET",
        url: "https://api.wavespeed.ai/api/v3/predictions/job-1/result",
        keyPath: ["wavespeedImage", "key"],
        header: "authorization",
        prefix: "Bearer ",
    },
    {
        name: "voyage-embeddings",
        method: "POST",
        url: "https://api.voyageai.com/v1/embeddings",
        keyPath: ["voyageApiKey"],
        header: "authorization",
        prefix: "Bearer ",
    },
    {
        name: "voyage-contextual-embeddings",
        method: "POST",
        url: "https://api.voyageai.com/v1/contextualizedembeddings",
        keyPath: ["voyageApiKey"],
        header: "authorization",
        prefix: "Bearer ",
    },
    {
        name: "deepl-translate",
        method: "POST",
        url: "https://api.deepl.com/v2/translate",
        keyPath: ["deeplOptions", "key"],
        header: "authorization",
        prefix: "DeepL-Auth-Key ",
    },
    {
        name: "deepl-free-translate",
        method: "POST",
        url: "https://api-free.deepl.com/v2/translate",
        keyPath: ["deeplOptions", "key"],
        header: "authorization",
        prefix: "DeepL-Auth-Key ",
    },
    {
        name: "google-search",
        method: "GET",
        url: "https://customsearch.googleapis.com/customsearch/v1?cx=engine&q=hello+world&num=3&start=2&safe=active&dateRestrict=d7&siteSearch=example.com&fileType=pdf&hl=en&searchType=image&imgSize=large&imgType=photo&imgColorType=color",
        keyPath: ["googleSearchCredentials", "apiKey"],
        header: "query",
        prefix: "",
    },
    {
        name: "novelai-image",
        method: "POST",
        url: "https://image.example/ai/generate-image?signature=a%20b~%2f&key=route&api_key=tenant&token=job",
        keyPath: ["NAIApiKey"],
        header: "authorization",
        prefix: "Bearer ",
        stored: {
            record: "memoryTranslateMedia",
            path: ["NAIImgUrl"],
            url: "https://IMAGE.EXAMPLE:443/ai/generate-image?signature=a%20b~%2f&key=route&api_key=tenant&token=job",
        },
    },
    {
        name: "openai-compat-image",
        method: "POST",
        url: "https://compat.example/generate?signature=a%20b~%2f&key=route",
        keyPath: ["openaiCompatImage", "key"],
        header: "authorization",
        prefix: "Bearer ",
        stored: {
            record: "secrets",
            path: ["openaiCompatImage", "url"],
            url: "https://COMPAT.EXAMPLE:443/generate?signature=a%20b~%2f&key=route",
        },
    },
    {
        name: "custom-embeddings",
        method: "POST",
        url: "https://embeddings.example/v1/embeddings",
        keyPath: ["hypaCustomSettings", "key"],
        header: "authorization",
        prefix: "Bearer ",
        stored: { record: "secrets", path: ["hypaCustomSettings", "url"], url: "  https://embeddings.example/v1/  " },
    },
    {
        name: "deeplx-translate",
        method: "POST",
        url: "http://localhost:1188/gateway/translate",
        keyPath: ["deeplXOptions", "token"],
        header: "authorization",
        prefix: "Bearer ",
        stored: { record: "secrets", path: ["deeplXOptions", "url"], url: "http://localhost:1188/gateway/translate/" },
    },
];
const callerCredentials = {
    Authorization: "Bearer caller-authorization",
    "x-api-key": "caller-x-api-key",
    "xi-api-key": "caller-xi-api-key",
    "x-goog-api-key": "caller-x-goog-api-key",
    "api-key": "caller-api-key",
};
const providerKey = (row: ProviderRow) => `SENTINEL-${row.name}-987654321`;

function setField(record: Record<string, unknown>, path: string[], value: string) {
    const [parent, leaf] = path;
    if (leaf) record[parent] = { ...(record[parent] as Record<string, unknown>), [leaf]: value };
    else record[parent] = value;
}
function providerRecords(row: ProviderRow, key = providerKey(row), storedUrl = row.stored?.url): AuxRecords {
    const records: AuxRecords = { llmSecrets: {}, secrets: {}, memoryTranslateMedia: {} };
    setField(records.secrets, row.keyPath, key);
    if (row.stored) setField(records[row.stored.record], row.stored.path, storedUrl!);
    return records;
}
/** Stores the row's readable settings by plain writes and its key through `/api/secrets/<path>` (write-only). */
async function storeProvider(row: ProviderRow, key = providerKey(row), storedUrl = row.stored?.url) {
    const records = providerRecords(row, key, storedUrl);
    const readable: Record<string, unknown> = {};
    if (row.stored?.record === "secrets") setField(readable, row.stored.path, storedUrl!);
    await putCollection("secrets", readable);
    await putCollection("memoryTranslateMedia", records.memoryTranslateMedia);
    const current = (await (await client.get("secrets", "main")).json()) as { revision: string };
    const res = await client.json(
        `/api/secrets/${row.keyPath.map(encodeURIComponent).join("/")}`,
        { value: key, baseRevision: current.revision },
        { method: "PUT" },
    );
    expect(res.status, await res.clone().text()).toBe(200);
}

// Only the test's contract table supplies methods, URLs, credential placements and expected values.
describe("auxiliary provider secrets", () => {
    it.each(PROVIDER_ROWS)("injects and protects the stored key for $name", async (row) => {
        await openClient();
        await storeProvider(row);
        const secret = providerKey(row);
        const target = new URL(row.url);
        const expected = new URL(row.url);
        if (!row.stored) {
            for (const field of ["key", "api_key", "token"]) {
                target.searchParams.append(field, `caller-${field}`);
                target.searchParams.append(field, `duplicate-${field}`);
            }
        }
        if (row.header === "query") expected.searchParams.set("key", secret);
        for (const [mode, status] of [
            ["json", 200],
            ["echo-escaped", 502],
            ["error-json-escaped", 401],
            ["echo-header", 200],
        ] as const) {
            upstreamMode = mode;
            const response = await aux(row.name, target.href, {
                method: row.method,
                headers: { ...callerCredentials, "content-type": "application/json", "x-request-label": "kept" },
            });
            expect(response.status, `${row.name} ${mode}`).toBe(status);
            expect(forwardedUrls.at(-1)).toBe(expected.href);
            const seen = upstreamRequests.at(-1)!;
            expect(seen.method).toBe(row.method);
            expect(seen.url).toBe(expected.pathname + expected.search);
            for (const header of Object.keys(callerCredentials).map((header) => header.toLowerCase())) {
                expect(seen.headers[header], header).toBe(header === row.header ? row.prefix + secret : undefined);
            }
            if (row.header === "query")
                expect(new URL(seen.url, "http://x").searchParams.getAll("key")).toEqual([secret]);
            expect(seen.headers["x-request-label"]).toBe("kept");
            expect(seen.body.toString()).toBe(row.method === "GET" ? "" : JSON.stringify({ input: row.name }));
            const text = await response.text();
            expect(text).not.toContain(secret);
            expect(text).not.toContain(escaped(secret));
            expect(JSON.stringify([...response.headers])).not.toContain(secret);
            if (mode === "echo-escaped" || mode === "error-json-escaped") {
                expect(JSON.parse(text)).toHaveProperty("error");
            }
            if (mode === "echo-header") expect(response.headers.get("x-provider-debug")).toBe("key was [redacted]");
        }
        expect(upstreamRequests).toHaveLength(4);
    });

    it("refuses wrong origins, methods, paths, queries, and empty keys before forwarding", async () => {
        await openClient();
        for (const row of PROVIDER_ROWS) {
            await storeProvider(row);
            const wrongOrigin = new URL(row.url);
            wrongOrigin.host = "api.openai.com";
            const wrongPath = new URL(row.url);
            wrongPath.pathname =
                row.name === "fal-image"
                    ? "/"
                    : row.name === "wavespeed-submit"
                      ? "/api/v2/vendor/model"
                      : `${wrongPath.pathname}/extra`;
            const extraQuery = new URL(row.url);
            extraQuery.searchParams.append("unexpected", "1");
            const localhost = new URL(row.url);
            localhost.host = "localhost:1188";
            const attempts: [string, string, "GET" | "POST"][] = [
                ["origin", wrongOrigin.href, row.method],
                ["path", wrongPath.href, row.method],
                ["query", extraQuery.href, row.method],
                ["method", row.url, row.method === "GET" ? "POST" : "GET"],
                ...(!row.stored ? [["localhost", localhost.href, row.method] as [string, string, "GET" | "POST"]] : []),
            ];
            for (const [reason, url, method] of attempts) {
                const response = await aux(row.name, url, { method });
                expect(response.status, `${row.name}: ${reason}`).toBe(400);
                expect(upstreamRequests, `${row.name}: ${reason}`).toHaveLength(0);
            }
            await storeProvider(row, "");
            expect((await aux(row.name, row.url, { method: row.method })).status, `${row.name}: empty key`).toBe(400);
            if (row.stored) {
                await storeProvider(row, providerKey(row), "");
                expect((await aux(row.name, row.url, { method: row.method })).status, `${row.name}: empty URL`).toBe(
                    400,
                );
            }
            expect(upstreamRequests, row.name).toHaveLength(0);
        }
    });

    it("admits the remaining Hugging Face and Stability path variants and rejects the retired HF host", async () => {
        await openClient();
        for (const [name, url] of [
            ["huggingface-tts", "https://router.huggingface.co/hf-inference/models/model-1"],
            ["stability-image", "https://api.stability.ai/v2beta/stable-image/generate/ultra"],
            ["stability-image", "https://api.stability.ai/v2beta/stable-image/generate/sd3"],
        ]) {
            const row = PROVIDER_ROWS.find((row) => row.name === name)!;
            await storeProvider(row);
            const response = await aux(name, url, { method: "POST" });
            expect(response.status, url).toBe(200);
            expect(forwardedUrls.at(-1)).toBe(url);
            expect(upstreamRequests.at(-1)!.headers.authorization).toBe(`Bearer ${providerKey(row)}`);
            await response.text();
        }
        const before = upstreamRequests.length;
        const retired = await aux("huggingface-tts", "https://api-inference.huggingface.co/models/model-1", {
            method: "POST",
        });
        expect(retired.status).toBe(400);
        expect(upstreamRequests).toHaveLength(before);
    });

    it("refuses WaveSpeed media and predictions namespaces for submission", async () => {
        await openClient();
        const row = PROVIDER_ROWS.find((row) => row.name === "wavespeed-submit")!;
        await storeProvider(row);
        for (const path of ["media/uploads", "predictions/scroll", "media", "predictions", "vendor/../media/uploads"]) {
            const response = await aux(row.name, `https://api.wavespeed.ai/api/v3/${path}`, { method: "POST" });
            expect(response.status, path).toBe(400);
            expect(upstreamRequests, path).toHaveLength(0);
        }
    });

    it("forwards Stability multipart bytes and streams audio, image, and zip answers unchanged", async () => {
        await openClient();
        const multipart = Buffer.concat([
            Buffer.from(
                '--aux-boundary\r\nContent-Disposition: form-data; name="prompt"\r\n\r\n눈\r\n--aux-boundary\r\nContent-Disposition: form-data; name="image"; filename="input.png"\r\nContent-Type: image/png\r\n\r\n',
            ),
            BINARY,
            Buffer.from("\r\n--aux-boundary--\r\n"),
        ]);
        for (const [name, mode, contentType] of [
            ["elevenlabs-tts", "audio", "audio/mpeg"],
            ["stability-image", "image", "image/png"],
            ["novelai-image", "zip", "application/zip"],
        ] as const) {
            const row = PROVIDER_ROWS.find((row) => row.name === name)!;
            await storeProvider(row);
            upstreamMode = mode;
            const response = await aux(name, row.url, {
                method: "POST",
                ...(name === "stability-image"
                    ? {
                          headers: { "content-type": "multipart/form-data; boundary=aux-boundary" },
                          body: multipart,
                      }
                    : {}),
            });
            expect(response.status, name).toBe(200);
            expect(response.headers.get("content-type"), name).toBe(contentType);
            expect(Buffer.from(await response.arrayBuffer()), name).toEqual(BINARY);
            if (name === "stability-image") {
                expect(upstreamRequests.at(-1)!.headers["content-type"]).toBe(
                    "multipart/form-data; boundary=aux-boundary",
                );
                expect(upstreamRequests.at(-1)!.body).toEqual(multipart);
            }
        }
    });
});

describe("character speech stored targets", () => {
    const endpoint = "https://speech.example.test/v1/audio/speech";
    const records = (): AuxRecords => ({
        llmSecrets: {
            openAIKey: "global-must-not-be-used",
            credentials: { speech: { key: "character-speech-secret" } },
        },
        secrets: {},
        memoryTranslateMedia: {},
        character: {
            chaId: "speaker",
            oaiTTSConfig: { enabled: true, baseURL: " https://speech.example.test/v1/// ", credentialId: "speech" },
        },
        credentials: [{ id: "speech", name: "Speech", type: "custom" }],
    });
    const plan = (
        stored: AuxRecords,
        id: string | undefined = "speaker",
        url = endpoint,
        op = "openai-tts-character",
    ) =>
        planAuxOp(
            op,
            url,
            "POST",
            new Headers({ Authorization: "Bearer tab-value", "risu-aux-character": "speaker" }),
            stored,
            undefined,
            id,
        );

    it("injects only the bound speech key at the normalized stored endpoint, with blank base URL defaulting to OpenAI", () => {
        const custom = plan(records());
        expect(custom.ok).toBe(true);
        if (!custom.ok) throw new Error(custom.error);
        expect(custom.url).toBe(endpoint);
        expect(custom.headers.get("authorization")).toBe("Bearer character-speech-secret");
        expect(custom.headers.has("risu-aux-character")).toBe(false);
        const stored = records();
        stored.character!.oaiTTSConfig = { enabled: true, baseURL: "   ", credentialId: "speech" };
        stored.credentials = [{ id: "speech", name: "Speech", type: "openai" }];
        const official = plan(stored, "speaker", "https://api.openai.com/v1/audio/speech");
        expect(official.ok).toBe(true);
        if (!official.ok) throw new Error(official.error);
        expect(official.url).toBe("https://api.openai.com/v1/audio/speech");
        expect(official.headers.get("authorization")).toBe("Bearer character-speech-secret");
    });

    it("refuses a wrong or missing character, a stale endpoint, and a character header on another operation", () => {
        const missing = records();
        delete missing.character;
        const cases = [
            plan(records(), "other"),
            plan(missing),
            planAuxOp("openai-tts-character", endpoint, "POST", new Headers(), records()),
            plan(records(), "speaker", "https://api.openai.com/v1/audio/speech"),
            plan(records(), "speaker", "https://speech.example.test/v1/models"),
            plan(records(), "speaker", "https://api.openai.com/v1/audio/speech", "openai-tts"),
        ];
        for (const result of cases) expect(result).toMatchObject({ ok: false, status: 400 });
    });

    it("refuses disabled speech, unbound, missing, empty, and incompatible named credentials without using the global key", () => {
        const cases = [
            { config: { enabled: false, credentialId: "speech" } },
            { config: { enabled: true } },
            { config: { enabled: true, credentialId: "gone" } },
            { key: "" },
            { key: "   " },
            { metadata: [] },
            { metadata: [{ id: "speech", name: "Wrong type", type: "anthropic" as const }] },
        ];
        for (const test of cases) {
            const stored = records();
            if (test.config)
                stored.character!.oaiTTSConfig = { baseURL: "https://speech.example.test/v1", ...test.config };
            if (test.key !== undefined) stored.llmSecrets.credentials = { speech: { key: test.key } };
            if (test.metadata) stored.credentials = test.metadata;
            expect(plan(stored), JSON.stringify(test)).toMatchObject({ ok: false, status: 400 });
        }
    });
});
