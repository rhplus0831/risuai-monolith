// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLMFlags, LLMFormat } from "../../../shared/llm.ts";
import {
    chat,
    createAdapterRuns,
    json,
    prompt,
    PROVIDER,
    PROXY_CREDENTIAL,
    type Recorded,
    SECRETS,
    type Settings,
} from "./llmProviderAdaptersHarness.ts";

// OpenRouter free-model discovery, named credentials, and model profiles for the server adapters.

/** The deterministic ids: the adapters name inlays through `node:crypto`'s `randomUUID`. */
const ids = vi.hoisted(() => ({ next: 0 }));
const nextId = () => `id-${++ids.next}`;
vi.mock("node:crypto", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:crypto")>();
    const randomUUID = () => nextId();
    return { ...actual, default: { ...actual, randomUUID }, randomUUID };
});

const { run, vertexLogins } = createAdapterRuns(ids);

beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-10-01T12:00:00Z"), toFake: ["Date"] });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------
// Named credentials, bound on the profile: a profile's binding replaces the model's default key, a
// profile without one keeps it, and a binding that cannot be honored refuses the request.

const NAMED = {
    work: "sk-named-work-SENTINEL-8888",
    home: "sk-named-home-SENTINEL-9999",
    bedrock: "AKIANAMED:named-bedrock-SENTINEL-1212:us-west-2",
    vertexKey: "-----BEGIN PRIVATE KEY-----\nnamed\n-----END PRIVATE KEY-----",
};

/** The `credentials` records and their keys, as `Settings` fields. */
function named(entries: { id: string; type: string; key?: string; clientEmail?: string; projectId?: string }[]) {
    return {
        credentials: entries.map(({ key: _key, ...record }) => ({ name: `Key ${record.id}`, ...record })),
        credentialKeys: Object.fromEntries(
            entries.filter((entry) => entry.key !== undefined).map((entry) => [entry.id, { key: entry.key }]),
        ),
    };
}

/** Settings with named credentials merged in (the profiles bind them with `credentialId`). */
function withNamed(base: Settings, entries: Parameters<typeof named>[0]): Settings {
    const { credentials, credentialKeys } = named(entries);
    return { ...base, credentials, secrets: { ...base.secrets, credentials: credentialKeys } };
}

describe("OpenRouter risu/free discovery", () => {
    const routerSettings = withNamed(
        {
            preset: { aiModel: "openrouter", openrouterRequestModel: "risu/free", credentialId: "router" },
            secrets: { openrouterKey: "sk-openrouter-default-SENTINEL" },
        },
        [{ id: "router", type: "openrouter", key: NAMED.work }],
    );

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("discovers with the bound named key and sends the discovered free model to chat", async () => {
        const discovery = vi.fn<typeof fetch>().mockResolvedValue(
            Response.json({
                data: [
                    {
                        id: "test/discovered-free",
                        name: "Discovered model",
                        context_length: 8192,
                        pricing: { prompt: "0", completion: "0" },
                    },
                ],
            }),
        );
        vi.stubGlobal("fetch", discovery);

        const recorded = await run({
            settings: routerSettings,
            arg: prompt(),
            upstream: () => chat("from free model"),
        });

        expect(discovery).toHaveBeenCalledOnce();
        const [url, init] = discovery.mock.calls[0];
        expect(url).toBe("https://openrouter.ai/api/v1/models");
        expect(init?.method ?? "GET").toBe("GET");
        expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${NAMED.work}`);
        expect(recorded.calls).toHaveLength(1);
        expect(recorded.calls[0]).toMatchObject({
            method: "POST",
            url: "https://openrouter.ai/api/v1/chat/completions",
            headers: { authorization: `Bearer ${NAMED.work}` },
            body: { model: "test/discovered-free" },
        });
        expect(recorded.result).toMatchObject({ type: "success", result: "from free model" });
    });

    it.each([
        { name: "empty", data: [] },
        {
            name: "all-paid",
            data: [
                {
                    id: "test/paid",
                    name: "Paid model",
                    context_length: 8192,
                    pricing: { prompt: "0.001", completion: "0.002" },
                },
            ],
        },
    ])("returns a no-free-model failure without chat for an $name model list", async ({ data }) => {
        const discovery = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data }));
        vi.stubGlobal("fetch", discovery);

        const recorded = await run({
            settings: routerSettings,
            arg: prompt(),
            upstream: () => chat("must not run"),
        });

        expect(discovery).toHaveBeenCalledOnce();
        expect(recorded.result).toMatchObject({ type: "fail", result: expect.stringMatching(/free model/i) });
        expect(recorded.calls).toEqual([]);
    });

    it("returns the discovery HTTP error cause without sending chat", async () => {
        const discovery = vi
            .fn<typeof fetch>()
            .mockResolvedValue(
                Response.json({ error: { message: "Model catalogue temporarily offline" } }, { status: 503 }),
            );
        vi.stubGlobal("fetch", discovery);

        const recorded = await run({
            settings: routerSettings,
            arg: prompt(),
            upstream: () => chat("must not run"),
        });

        expect(discovery).toHaveBeenCalledOnce();
        expect(recorded.result).toMatchObject({
            type: "fail",
            result: expect.stringContaining("Model catalogue temporarily offline"),
        });
        expect(recorded.calls).toEqual([]);
    });
});

const headersOf = (recorded: Recorded) => recorded.calls.map((call) => call.headers);
const wireOf = (recorded: Recorded) => JSON.stringify([recorded.calls, recorded.observer]);
const claudeAnswer = () => json({ content: [{ type: "text", text: "from claude" }] });

describe("named credentials", () => {
    it("a catalogue model's profile binding replaces its default key, and an unbound profile keeps the default", async () => {
        const bound = await run({
            settings: withNamed({ preset: { aiModel: "gpt-5.5", credentialId: "work" } }, [
                { id: "work", type: "openai", key: NAMED.work },
            ]),
            arg: prompt(),
            upstream: () => chat("bound"),
        });
        expect(bound.calls.map((call) => [call.url, call.headers.authorization])).toEqual([
            ["https://api.openai.com/v1/chat/completions", `Bearer ${NAMED.work}`],
        ]);
        expect(wireOf(bound)).not.toContain(SECRETS.openAIKey);
        expect(bound.result).toMatchObject({ type: "success", result: "bound" });

        // A profile without a binding stays on its default key, though a named key exists.
        const unbound = await run({
            settings: withNamed({ preset: { aiModel: "gpt-5.5" } }, [{ id: "work", type: "openai", key: NAMED.work }]),
            arg: prompt(),
            upstream: () => chat("default"),
        });
        expect(headersOf(unbound).map((headers) => headers.authorization)).toEqual([`Bearer ${SECRETS.openAIKey}`]);
        expect(wireOf(unbound)).not.toContain(NAMED.work);
    });

    it("two Anthropic models on one model preset send two different keys", async () => {
        const settings = withNamed(
            {
                preset: { aiModel: "claude-sonnet-4-5-20250929", subModel: "claude-opus-4-6" },
                profiles: { main: { credentialId: "work" }, sub: { credentialId: "home" } },
            },
            [
                { id: "work", type: "anthropic", key: NAMED.work },
                { id: "home", type: "custom", key: NAMED.home },
            ],
        );
        const main = await run({ settings, arg: prompt(), upstream: claudeAnswer });
        const sub = await run({ settings, arg: prompt(), mode: "submodel", upstream: claudeAnswer });
        expect(headersOf(main).map((headers) => headers["x-api-key"])).toEqual([NAMED.work]);
        expect(headersOf(sub).map((headers) => headers["x-api-key"])).toEqual([NAMED.home]);
        expect((main.calls[0].body as { model: string }).model).toBe("claude-sonnet-4-5-20250929");
        expect((sub.calls[0].body as { model: string }).model).toBe("claude-opus-4-6");
        for (const recorded of [main, sub]) {
            expect(wireOf(recorded)).not.toContain(SECRETS.claudeAPIKey);
        }
    });

    it("two custom models share one key on their profiles; an unbound custom model sends no key", async () => {
        const customModel = (id: string) => ({
            id,
            name: id,
            internalId: `${id}-internal`,
            url: "https://custom.test/v1/chat/completions",
            format: LLMFormat.OpenAICompatible,
            flags: [LLMFlags.hasFullSystemPrompt],
            tokenizer: 0,
            params: "",
        });
        const base = (aiModel: string, credentialId?: string): Settings => ({
            preset: { aiModel, ...(credentialId ? { credentialId } : {}) },
            customModels: [customModel("xcustom:::a"), customModel("xcustom:::b"), customModel("xcustom:::c")],
        });
        const entries = [
            { id: "shared", type: "custom", key: NAMED.work },
            { id: "other", type: "custom", key: NAMED.home },
        ];
        const runs = await Promise.all(
            (
                [
                    ["xcustom:::a", "shared"],
                    ["xcustom:::b", "shared"],
                    ["xcustom:::c", undefined],
                ] as const
            ).map(([aiModel, credentialId]) =>
                run({
                    settings: withNamed(base(aiModel, credentialId), entries),
                    arg: prompt(),
                    upstream: () => chat("custom"),
                }),
            ),
        );
        expect(runs.map((recorded) => headersOf(recorded)[0].authorization)).toEqual([
            `Bearer ${NAMED.work}`,
            `Bearer ${NAMED.work}`,
            // `c`'s profile binds nothing, and a custom model has no flat default key.
            "Bearer ",
        ]);
        expect(wireOf(runs[2])).not.toContain(SECRETS.openAIKey);
        expect(runs.map((recorded) => recorded.calls[0].url)).toEqual(
            Array(3).fill("https://custom.test/v1/chat/completions"),
        );
    });

    it("a reverse proxy binds on its profile; an unbound reverse proxy sends no key", async () => {
        const entries = [
            { id: "work", type: "custom", key: NAMED.work },
            { id: "home", type: "custom", key: NAMED.home },
        ];
        const bound = await run({
            settings: withNamed({ preset: { credentialId: "work" } }, entries),
            arg: prompt(),
            upstream: () => chat("proxied"),
        });
        expect(bound.calls.map((call) => [call.url, call.headers.authorization])).toEqual([
            [PROVIDER, `Bearer ${NAMED.work}`],
        ]);
        expect(wireOf(bound)).not.toContain(SECRETS.proxyKey);

        // A reverse proxy has no flat default key.
        const unbound = await run({
            settings: withNamed({ preset: { credentialId: undefined } }, entries),
            arg: prompt(),
            upstream: () => chat("proxied"),
        });
        expect(headersOf(unbound).map((headers) => headers.authorization)).toEqual(["Bearer "]);
        for (const secret of [SECRETS.proxyKey, SECRETS.openAIKey, NAMED.work, NAMED.home]) {
            expect(wireOf(unbound)).not.toContain(secret);
        }
    });

    // One list of additional parameters serves every reverse proxy, whatever its address.
    describe("a key typed as a header into the shared additional parameters", () => {
        const TYPED = "sk-typed-SENTINEL-1313";
        const answer = json({
            choices: [{ message: { role: "assistant", content: "ok" } }],
            output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
            content: [{ type: "text", text: "ok" }],
            candidates: [{ content: { parts: [{ text: "ok" }] } }],
        });
        /** The key headers that reach the connection: `own` has the key `NAMED.work`, `none` has no key. */
        async function send(
            id: "own" | "none",
            customAPIFormat: LLMFormat,
            headers: Record<string, string>,
            addressOfNone = "https://none.test/v1/chat/completions",
        ) {
            const profile = (id: string, forceReplaceUrl: string, credentialId?: string) => ({
                id,
                modelId: "reverse_proxy",
                forceReplaceUrl,
                customProxyRequestModel: "mock-model",
                customAPIFormat,
                credentialId,
            });
            const slot = { profileId: "none" };
            const profiles = [
                profile("none", addressOfNone),
                profile("own", "https://own.test/v1/chat/completions", "work"),
            ];
            const additionalParams = Object.entries({ ...headers, "X-Trace": "on" }).map(([name, value]) => [
                `header::${name}`,
                value,
            ]);
            const recorded = await run({
                settings: withNamed(
                    {
                        model: { preset: { mainSlot: slot, subSlot: slot }, profiles },
                        providers: { additionalParams },
                    },
                    [{ id: "work", type: "custom", key: NAMED.work }],
                ),
                arg: { ...prompt(), profileId: id },
                upstream: () => answer,
            });
            expect(recorded.result).toMatchObject({ type: "success", result: "ok" });
            expect(new URL(recorded.calls[0].url).host).toBe(`${id}.test`);
            expect(headersOf(recorded)[0]["x-trace"]).toBe("on");
            const keyHeaders = Object.entries(headersOf(recorded)[0]).filter(([, value]) => value.includes("SENTINEL"));
            return { recorded, keyHeaders: Object.fromEntries(keyHeaders) };
        }

        it.each<{ format: LLMFormat; typed: Record<string, string>; sent: Record<string, string> }>([
            {
                format: LLMFormat.OpenAICompatible,
                typed: { Authorization: `Bearer ${TYPED}` },
                sent: { authorization: `Bearer ${NAMED.work}` },
            },
            {
                format: LLMFormat.OpenAIResponseAPI,
                typed: { authorization: TYPED },
                sent: { authorization: `Bearer ${NAMED.work}` },
            },
            {
                format: LLMFormat.Anthropic,
                typed: { "X-API-Key": TYPED, Authorization: `Bearer ${TYPED}` },
                sent: { "x-api-key": NAMED.work },
            },
            // The key is in the URL.
            {
                format: LLMFormat.GoogleCloud,
                typed: { "x-goog-api-key": TYPED, Authorization: `Bearer ${TYPED}` },
                sent: {},
            },
        ])("never replaces the key of another connection (format $format)", async ({ format, typed, sent }) => {
            const { recorded, keyHeaders } = await send("own", format, typed);
            expect(keyHeaders).toEqual(sent);
            expect(wireOf(recorded)).toContain(NAMED.work);
            expect(wireOf(recorded)).not.toContain(TYPED);
        });

        // `Authorization` can be the password of what stands before the service: a proxy, a private Space, a tunnel.
        it.each([
            { other: "without an address", address: "" },
            { other: "at the same address", address: "https://own.test/v1/messages" },
        ])("goes out beside the key when the only other Custom API is $other", async ({ address }) => {
            const gateway = { Authorization: `Basic ${TYPED}` };
            const beside = async (format: LLMFormat, typed: Record<string, string>) =>
                (await send("own", format, typed, address)).keyHeaders;
            expect(await beside(LLMFormat.Anthropic, gateway)).toEqual({
                "x-api-key": NAMED.work,
                authorization: `Basic ${TYPED}`,
            });
            // The key is in the URL.
            expect(await beside(LLMFormat.GoogleCloud, gateway)).toEqual({ authorization: `Basic ${TYPED}` });
            expect(await beside(LLMFormat.OpenAICompatible, { "X-API-Key": TYPED })).toEqual({
                "x-api-key": TYPED,
                authorization: `Bearer ${NAMED.work}`,
            });
            // The header that holds the key itself is not replaced.
            expect(await beside(LLMFormat.Anthropic, { "X-API-Key": TYPED })).toEqual({ "x-api-key": NAMED.work });
            expect(await beside(LLMFormat.GoogleCloud, { "x-goog-api-key": TYPED })).toEqual({});
            expect(await beside(LLMFormat.OpenAICompatible, gateway)).toEqual({
                authorization: `Bearer ${NAMED.work}`,
            });
        });

        it("still goes to a connection without a key of its own", async () => {
            const typed = { Authorization: `Bearer ${TYPED}`, "X-API-Key": TYPED };
            const { keyHeaders } = await send("none", LLMFormat.OpenAICompatible, typed);
            expect(keyHeaders).toEqual({ authorization: `Bearer ${TYPED}`, "x-api-key": TYPED });
        });

        /** The key headers of a provider's model, when the pairs apply to all models and a Custom API has `address`. */
        async function sendToProvider(aiModel: string, address: string, secrets: Settings["secrets"] = {}) {
            const recorded = await run({
                settings: {
                    preset: { aiModel, subModel: "reverse_proxy" },
                    profiles: { sub: { forceReplaceUrl: address } },
                    providers: {
                        applyAdditionalParamsToAll: true,
                        additionalParams: [
                            ["header::Authorization", `Bearer ${TYPED}`],
                            ["header::X-API-Key", TYPED],
                        ],
                    },
                    secrets: { OaiCompAPIKeys: { deepseek: "ds-SENTINEL-1414" }, ...secrets },
                },
                arg: prompt(),
                upstream: () => answer,
            });
            const keyHeaders = Object.entries(headersOf(recorded)[0]).filter(([, value]) => value.includes("SENTINEL"));
            return { recorded, keyHeaders: Object.fromEntries(keyHeaders) };
        }

        it.each<{ aiModel: string; sent: Record<string, string>; secrets?: Settings["secrets"] }>([
            { aiModel: "gpt-5", sent: { authorization: `Bearer ${SECRETS.openAIKey}` } },
            { aiModel: "claude-sonnet-4-5-20250929", sent: { "x-api-key": SECRETS.claudeAPIKey } },
            { aiModel: "deepseek-v4-flash", sent: { authorization: "Bearer ds-SENTINEL-1414" } },
            // The key is in the URL.
            { aiModel: "gemini-3.5-flash", sent: {} },
            // The signature holds no key.
            {
                aiModel: "anthropic.claude-sonnet-4-5-20250929-v1:0",
                sent: {},
                secrets: { claudeAPIKey: SECRETS.bedrock },
            },
        ])(
            "does not go to a provider that has a default key while a Custom API has an address ($aiModel)",
            async ({ aiModel, sent, secrets }) => {
                const { recorded, keyHeaders } = await sendToProvider(aiModel, "https://none.test/v1", secrets);
                expect(keyHeaders).toEqual(sent);
                expect(wireOf(recorded)).not.toContain(TYPED);
            },
        );

        it("still replaces a provider's default key when it can be meant for nothing else", async () => {
            const typed = { authorization: `Bearer ${TYPED}`, "x-api-key": TYPED };
            expect((await sendToProvider("gpt-5", "")).keyHeaders).toEqual(typed);
            const noKey = { openAIKey: "" };
            expect((await sendToProvider("gpt-5", "https://none.test/v1", noKey)).keyHeaders).toEqual(typed);
        });

        it("still moves the connection's own key to the header its service reads", async () => {
            const typed = { Authorization: `Bearer ${NAMED.work}`, "x-api-key": "{{none}}" };
            const { keyHeaders } = await send("own", LLMFormat.Anthropic, typed);
            expect(keyHeaders).toEqual({ authorization: `Bearer ${NAMED.work}` });
        });
    });

    it("a keyIdentifier model takes a bound key, else its OaiCompAPIKeys entry, and never falls back to the OpenAI key", async () => {
        const deepseek = (settings: Settings) =>
            run({
                settings: { ...settings, preset: { ...settings.preset, aiModel: "deepseek-v4-flash" } },
                arg: prompt(),
                upstream: () => chat("deep"),
            });
        const bound = await deepseek(
            withNamed({ preset: { credentialId: "work" }, secrets: { OaiCompAPIKeys: { deepseek: "ds-stored" } } }, [
                { id: "work", type: "custom", key: NAMED.work },
            ]),
        );
        const stored = await deepseek({ secrets: { OaiCompAPIKeys: { deepseek: "ds-stored" } } });
        const missing = await deepseek({});
        expect([bound, stored, missing].map((recorded) => headersOf(recorded)[0].authorization)).toEqual([
            `Bearer ${NAMED.work}`,
            "Bearer ds-stored",
            // No entry: an empty key, never another provider's.
            "Bearer ",
        ]);
        for (const recorded of [bound, stored, missing]) {
            expect(recorded.calls[0].url).toBe("https://api.deepseek.com/beta/chat/completions");
            expect(wireOf(recorded)).not.toContain(SECRETS.openAIKey);
        }
    });

    it("Ollama cloud sends a bound key to ollama.com instead of the stored Ollama key", async () => {
        const recorded = await run({
            settings: withNamed(
                {
                    // The Ollama fields are profile fields.
                    preset: {
                        aiModel: "ollama-cloud",
                        credentialId: "work",
                        ollamaRequestFormat: LLMFormat.OpenAICompatible,
                        ollamaCloudModel: "gpt-oss:120b",
                    },
                    secrets: { ollamaApiKey: "ollama-stored" },
                },
                [{ id: "work", type: "ollama", key: NAMED.work }],
            ),
            arg: prompt(),
            upstream: () => chat("cloud"),
        });
        expect(recorded.calls.map((call) => [call.url, call.headers.authorization])).toEqual([
            ["https://ollama.com/v1/chat/completions", `Bearer ${NAMED.work}`],
        ]);
        expect(wireOf(recorded)).not.toContain("ollama-stored");
    });

    it("Bedrock signs with a bound composite key and takes its region", async () => {
        const recorded = await run({
            settings: withNamed(
                {
                    preset: { aiModel: "anthropic.claude-opus-4-6-v1", credentialId: "aws" },
                    secrets: { claudeAPIKey: SECRETS.bedrock },
                },
                [{ id: "aws", type: "bedrock", key: NAMED.bedrock }],
            ),
            arg: { ...prompt(), useStreaming: false },
            upstream: () => json({ content: [{ type: "text", text: "from bedrock" }] }),
        });
        expect(recorded.calls).toHaveLength(1);
        expect(recorded.calls[0].url).toBe(
            "https://bedrock-runtime.us-west-2.amazonaws.com/model/global.anthropic.claude-opus-4-6-v1/invoke",
        );
        expect(recorded.calls[0].headers.authorization).toMatch(
            /^AWS4-HMAC-SHA256 Credential=AKIANAMED\/20261001\/us-west-2\//,
        );
        expect(wireOf(recorded)).not.toContain("AKIAEXAMPLE");
        expect(wireOf(recorded)).not.toContain("named-bedrock-SENTINEL");
    });

    it("Vertex logs in with a bound service account and sends to its project, else to the global project", async () => {
        const vertex = (projectId?: string) =>
            run({
                settings: withNamed(
                    {
                        preset: { aiModel: "gemini-2.5-flash-vertex", credentialId: "sa" },
                        providers: { vertexRegion: "us-central1" },
                        secrets: {
                            vertexClientEmail: "svc@proj.iam.gserviceaccount.com",
                            vertexPrivateKey: "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----",
                        },
                    },
                    [
                        {
                            id: "sa",
                            type: "vertex",
                            key: NAMED.vertexKey,
                            clientEmail: "named@proj-2.iam.gserviceaccount.com",
                            ...(projectId ? { projectId } : {}),
                        },
                    ],
                ),
                arg: { ...prompt(), useStreaming: false },
                upstream: () => json({ candidates: [{ content: { parts: [{ text: "vertex says" }] } }] }),
            });
        const own = await vertex("proj-2");
        expect(vertexLogins).toEqual([["named@proj-2.iam.gserviceaccount.com", NAMED.vertexKey]]);
        expect(own.calls.map((call) => [call.url, call.headers.authorization])).toEqual([
            [
                "https://us-central1-aiplatform.googleapis.com/v1/projects/proj-2/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent",
                `Bearer ${SECRETS.vertexToken}`,
            ],
        ]);
        const global = await vertex();
        expect(vertexLogins).toEqual([["named@proj-2.iam.gserviceaccount.com", NAMED.vertexKey]]);
        expect(global.calls[0].url).toContain("/projects/proj-1/");
    });

    it("refuses a binding it cannot honor, without an upstream call, a retry, or the default key", async () => {
        const refusal = async (settings: Settings) => {
            const recorded = await run({ settings, arg: prompt(), upstream: () => chat("must not run") });
            expect(recorded.calls).toEqual([]);
            const result = recorded.result as { type: string; noRetry?: boolean; result: string };
            expect(result).toMatchObject({ type: "fail", noRetry: true });
            for (const secret of [...Object.values(NAMED), SECRETS.openAIKey, SECRETS.claudeAPIKey]) {
                expect(result.result).not.toContain(secret);
            }
            return result.result;
        };
        const gpt = (credentialId: string) => ({ preset: { aiModel: "gpt-5.5", credentialId } });
        expect(await refusal(withNamed(gpt("gone"), []))).toContain("no longer exists");
        expect(await refusal(withNamed(gpt("work"), [{ id: "work", type: "openai" }]))).toContain("has no key");
        expect(await refusal(withNamed(gpt("work"), [{ id: "work", type: "anthropic", key: NAMED.work }]))).toContain(
            "not accepted",
        );
        expect(
            await refusal(
                withNamed({ preset: { aiModel: "gemini-2.5-flash-vertex", credentialId: "sa" } }, [
                    { id: "sa", type: "vertex", key: NAMED.vertexKey },
                ]),
            ),
        ).toContain("no client email");
        expect(
            await refusal(
                withNamed({ preset: { aiModel: "mancer", credentialId: "work" } }, [
                    { id: "work", type: "custom", key: NAMED.work },
                ]),
            ),
        ).toContain("does not accept");
        // The message names the model and the credential, never its key.
        expect(await refusal(withNamed(gpt("work"), [{ id: "work", type: "anthropic", key: NAMED.work }]))).toMatch(
            /gpt-5\.5.*Key work/,
        );
        // A reverse proxy and a custom model refuse the same way.
        await refusal(withNamed({ preset: { credentialId: "gone" } }, []));
    });
});

// Each slot's profile chooses the model, the key, the endpoint, and the compatibility options of its
// own request.
describe("model profiles", () => {
    const OPENAI = "https://api.openai.com/v1/chat/completions";
    const failure = (recorded: Recorded) => {
        expect(recorded.calls).toEqual([]);
        expect(recorded.result).toMatchObject({ type: "fail", noRetry: true });
        return (recorded.result as { result: string }).result;
    };
    const summaryOf = (recorded: Recorded) =>
        recorded.calls.map((call) => [call.url, call.headers.authorization, (call.body as { model: string }).model]);

    it("sends one model id from two profiles with two keys: the main request and the memory request", async () => {
        const settings = withNamed(
            {
                model: {
                    preset: {
                        mainSlot: { profileId: "chat" },
                        subSlot: { profileId: "chat" },
                        seperateModelsForAxModels: true,
                        auxSlots: { memory: { profileId: "summary" } },
                    },
                    profiles: [
                        { id: "chat", modelId: "gpt-5.5", credentialId: "work" },
                        { id: "summary", modelId: "gpt-5.5", credentialId: "home" },
                    ],
                },
            },
            [
                { id: "work", type: "openai", key: NAMED.work },
                { id: "home", type: "custom", key: NAMED.home },
            ],
        );
        const main = await run({ settings, arg: prompt(), upstream: () => chat("main") });
        const memory = await run({ settings, arg: prompt(), mode: "memory", upstream: () => chat("memory") });
        const emotion = await run({ settings, arg: prompt(), mode: "emotion", upstream: () => chat("emotion") });
        expect(summaryOf(main)).toEqual([[OPENAI, `Bearer ${NAMED.work}`, "gpt-5.5"]]);
        expect(summaryOf(memory)).toEqual([[OPENAI, `Bearer ${NAMED.home}`, "gpt-5.5"]]);
        // An unset auxiliary slot uses the sub slot.
        expect(summaryOf(emotion)).toEqual([[OPENAI, `Bearer ${NAMED.work}`, "gpt-5.5"]]);
    });

    it("sends an auxiliary reverse proxy to its own URL with its own key, beside a main proxy on another URL", async () => {
        const proxy = (id: string, url: string, requestModel: string, credentialId: string) => ({
            id,
            modelId: "reverse_proxy",
            forceReplaceUrl: url,
            customProxyRequestModel: requestModel,
            customAPIFormat: LLMFormat.OpenAICompatible,
            credentialId,
        });
        const settings = withNamed(
            {
                model: {
                    preset: {
                        mainSlot: { profileId: "main" },
                        subSlot: { profileId: "main" },
                        seperateModelsForAxModels: true,
                        auxSlots: { translate: { profileId: "aux" } },
                    },
                    profiles: [
                        proxy("main", "https://main.test/v1/chat/completions", "main-model", "work"),
                        proxy("aux", "https://aux.test/v1/chat/completions", "aux-model", "home"),
                    ],
                },
            },
            [
                { id: "work", type: "custom", key: NAMED.work },
                { id: "home", type: "custom", key: NAMED.home },
            ],
        );
        const main = await run({ settings, arg: prompt(), upstream: () => chat("main") });
        const translate = await run({ settings, arg: prompt(), mode: "translate", upstream: () => chat("aux") });
        expect(summaryOf(main)).toEqual([
            ["https://main.test/v1/chat/completions", `Bearer ${NAMED.work}`, "main-model"],
        ]);
        expect(summaryOf(translate)).toEqual([
            ["https://aux.test/v1/chat/completions", `Bearer ${NAMED.home}`, "aux-model"],
        ]);
        expect(wireOf(translate)).not.toContain("main.test");
    });

    it("applies an auxiliary profile's custom flags and system replacement to its request only", async () => {
        const settings: Settings = {
            model: {
                preset: {
                    mainSlot: { profileId: "main" },
                    subSlot: { profileId: "main" },
                    seperateModelsForAxModels: true,
                    auxSlots: { emotion: { profileId: "plain" } },
                },
                profiles: [
                    { id: "main", modelId: "gpt-5.5" },
                    // No flags: the model loses its full system prompt support for this profile.
                    {
                        id: "plain",
                        modelId: "gpt-5.5",
                        enableCustomFlags: true,
                        customFlags: [],
                        systemContentReplacement: "[{{slot}}]",
                    },
                ],
            },
        };
        const firstMessage = (recorded: Recorded) => (recorded.calls[0].body as { messages: unknown[] }).messages[0];
        const main = await run({ settings, arg: prompt(), upstream: () => chat("main") });
        const emotion = await run({ settings, arg: prompt(), mode: "emotion", upstream: () => chat("emotion") });
        // GPT-5.5 sends its full system prompt as the developer turn.
        expect(firstMessage(main)).toEqual({ role: "developer", content: "Be brief." });
        expect(firstMessage(emotion)).toEqual({ role: "user", content: "[Be brief.]" });
    });

    it("refuses a missing profile and a missing key, each without an upstream call", async () => {
        const settings = withNamed(
            {
                model: {
                    preset: {
                        mainSlot: { profileId: "gone" },
                        subSlot: { profileId: "keyless" },
                        seperateModelsForAxModels: true,
                        auxSlots: { otherAx: { profileId: "gone-too" } },
                    },
                    profiles: [{ id: "keyless", modelId: "gpt-5.5", credentialId: "deleted-key" }],
                },
            },
            [],
        );
        const upstream = () => chat("must not run");
        expect(failure(await run({ settings, arg: prompt(), upstream }))).toContain("connection no longer exists");
        expect(failure(await run({ settings, arg: prompt(), mode: "otherAx", upstream }))).toContain(
            "connection no longer exists",
        );
        const keyless = failure(await run({ settings, arg: prompt(), mode: "submodel", upstream }));
        expect(keyless).toContain("credential no longer exists");
        expect(keyless).not.toContain(SECRETS.openAIKey);
    });

    it("uses the main profile for a matching static model, and no profile otherwise", async () => {
        const settings = withNamed(
            {
                model: {
                    preset: { mainSlot: { profileId: "main" }, subSlot: { profileId: "main" } },
                    profiles: [{ id: "main", modelId: "gpt-5.5", credentialId: "work" }],
                },
            },
            [{ id: "work", type: "openai", key: NAMED.work }],
        );
        const matching = await run({
            settings,
            arg: { ...prompt(), staticModel: "gpt-5.5" },
            upstream: () => chat("a"),
        });
        expect(summaryOf(matching)).toEqual([[OPENAI, `Bearer ${NAMED.work}`, "gpt-5.5"]]);

        // A main proxy profile lends neither its URL nor its key to another static model.
        const proxied = withNamed(
            {
                model: {
                    preset: { mainSlot: { profileId: "main" }, subSlot: { profileId: "main" } },
                    profiles: [
                        {
                            id: "main",
                            modelId: "reverse_proxy",
                            forceReplaceUrl: "https://main.test/v1/chat/completions",
                            customAPIFormat: LLMFormat.OpenAICompatible,
                            credentialId: "work",
                        },
                    ],
                },
            },
            [{ id: "work", type: "custom", key: NAMED.work }],
        );
        const other = await run({
            settings: proxied,
            arg: { ...prompt(), staticModel: "gpt-5.4" },
            upstream: () => chat("b"),
        });
        expect(summaryOf(other)).toEqual([[OPENAI, `Bearer ${SECRETS.openAIKey}`, "gpt-5.4"]]);
        // A definition that needs a profile refuses as a static model.
        const custom = await run({
            settings: proxied,
            arg: { ...prompt(), staticModel: "xcustom:::m1" },
            upstream: () => chat("c"),
        });
        expect(failure(custom)).toContain("without a connection");
    });

    it("sends a bare auxiliary slot with the flat default key and default options, and refuses one that needs a profile", async () => {
        const settings: Settings = {
            model: {
                preset: {
                    mainSlot: { profileId: "main" },
                    subSlot: { profileId: "main" },
                    seperateModelsForAxModels: true,
                    auxSlots: { memory: { modelId: "gpt-5.5" }, translate: { modelId: "openrouter" } },
                },
                profiles: [
                    {
                        id: "main",
                        modelId: "reverse_proxy",
                        forceReplaceUrl: PROVIDER,
                        customAPIFormat: LLMFormat.OpenAICompatible,
                        credentialId: PROXY_CREDENTIAL.id,
                        enableCustomFlags: true,
                        customFlags: [],
                    },
                ],
            },
        };
        const memory = await run({ settings, arg: prompt(), mode: "memory", upstream: () => chat("bare") });
        expect(summaryOf(memory)).toEqual([[OPENAI, `Bearer ${SECRETS.openAIKey}`, "gpt-5.5"]]);
        // The main profile's empty custom flags do not reach the bare slot.
        expect((memory.calls[0].body as { messages: unknown[] }).messages[0]).toEqual({
            role: "developer",
            content: "Be brief.",
        });
        expect(wireOf(memory)).not.toContain(SECRETS.proxyKey);
        const translate = await run({ settings, arg: prompt(), mode: "translate", upstream: () => chat("x") });
        expect(failure(translate)).toContain('"openrouter" without a connection');
    });

    // A request may name its profile (`RequestArgs.profileId`, a translator step's model), which
    // replaces the mode's slot entirely.
    it("runs a request that names a profile on that profile's URL, key, and request model, not the mode's slot, also over a static model", async () => {
        const STEP_KEY = "sk-named-step-SENTINEL-7777";
        const proxy = (id: string, host: string, requestModel: string, credentialId: string) => ({
            id,
            modelId: "reverse_proxy",
            forceReplaceUrl: `https://${host}/v1/chat/completions`,
            customProxyRequestModel: requestModel,
            customAPIFormat: LLMFormat.OpenAICompatible,
            credentialId,
        });
        const settings = withNamed(
            {
                model: {
                    preset: {
                        mainSlot: { profileId: "main" },
                        subSlot: { profileId: "main" },
                        seperateModelsForAxModels: true,
                        auxSlots: { translate: { profileId: "aux" } },
                    },
                    profiles: [
                        proxy("main", "main.test", "main-model", "work"),
                        proxy("aux", "aux.test", "aux-model", "home"),
                        // No slot names this profile: only a request's `profileId` reaches it.
                        proxy("step", "step.test", "step-model", "step"),
                    ],
                },
            },
            [
                { id: "work", type: "custom", key: NAMED.work },
                { id: "home", type: "custom", key: NAMED.home },
                { id: "step", type: "custom", key: STEP_KEY },
            ],
        );
        const STEP_CALL = ["https://step.test/v1/chat/completions", `Bearer ${STEP_KEY}`, "step-model"];
        const named = await run({
            settings,
            arg: { ...prompt(), profileId: "step" },
            mode: "translate",
            upstream: () => chat("from step"),
        });
        expect(summaryOf(named)).toEqual([STEP_CALL]);
        expect(named.result).toMatchObject({ type: "success", result: "from step" });
        for (const foreign of ["main.test", "aux.test", NAMED.work, NAMED.home]) {
            expect(wireOf(named)).not.toContain(foreign);
        }
        // The slot still serves a request that names no profile.
        const slot = await run({ settings, arg: prompt(), mode: "translate", upstream: () => chat("aux") });
        expect(summaryOf(slot)).toEqual([
            ["https://aux.test/v1/chat/completions", `Bearer ${NAMED.home}`, "aux-model"],
        ]);
        // The named profile wins whatever the mode, and over `staticModel`.
        const main = await run({ settings, arg: { ...prompt(), profileId: "step" }, upstream: () => chat("m") });
        expect(summaryOf(main)).toEqual([STEP_CALL]);
        const over = await run({
            settings,
            arg: { ...prompt(), profileId: "step", staticModel: "gpt-5.5" },
            mode: "memory",
            upstream: () => chat("s"),
        });
        expect(summaryOf(over)).toEqual([STEP_CALL]);
    });

    it("applies a named profile's custom flags, system replacement, and key to its request, and refuses a missing named profile without an upstream call", async () => {
        const settings = withNamed(
            {
                model: {
                    preset: {
                        mainSlot: { profileId: "main" },
                        subSlot: { profileId: "main" },
                        seperateModelsForAxModels: true,
                        auxSlots: { translate: { profileId: "main" } },
                    },
                    profiles: [
                        { id: "main", modelId: "gpt-5.5", credentialId: "work" },
                        {
                            id: "plain",
                            modelId: "gpt-5.5",
                            credentialId: "home",
                            enableCustomFlags: true,
                            customFlags: [],
                            systemContentReplacement: "[{{slot}}]",
                        },
                    ],
                },
            },
            [
                { id: "work", type: "openai", key: NAMED.work },
                { id: "home", type: "custom", key: NAMED.home },
            ],
        );
        const firstMessage = (recorded: Recorded) => (recorded.calls[0].body as { messages: unknown[] }).messages[0];
        const named = await run({
            settings,
            arg: { ...prompt(), profileId: "plain" },
            mode: "translate",
            upstream: () => chat("plain"),
        });
        expect(summaryOf(named)).toEqual([[OPENAI, `Bearer ${NAMED.home}`, "gpt-5.5"]]);
        expect(firstMessage(named)).toEqual({ role: "user", content: "[Be brief.]" });
        const slot = await run({ settings, arg: prompt(), mode: "translate", upstream: () => chat("slot") });
        expect(summaryOf(slot)).toEqual([[OPENAI, `Bearer ${NAMED.work}`, "gpt-5.5"]]);
        expect(firstMessage(slot)).toEqual({ role: "developer", content: "Be brief." });

        // A deleted profile refuses the request as a whole: no fallback to the slot, no retry.
        const upstream = () => chat("must not run");
        for (const mode of ["translate", "model"] as const) {
            const missing = failure(
                await run({ settings, arg: { ...prompt(), profileId: "deleted" }, mode, upstream }),
            );
            expect(missing).toBe("Cannot send the request: the connection it names no longer exists.");
            expect(missing).not.toContain(NAMED.work);
        }
        expect(
            failure(
                await run({ settings, arg: { ...prompt(), profileId: "deleted", staticModel: "gpt-5.5" }, upstream }),
            ),
        ).toContain("connection it names no longer exists");
    });
});
