// @vitest-environment node
import { expect, it, onTestFinished, vi } from "vitest";
import type { Chat, Database } from "../../../shared/database.ts";
import type { LlmRequestEvent } from "../../../shared/llm/request.ts";
import { NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import type { GenerationRunner } from "../jobs/generationJobs.ts";
import type { Tokenizers } from "../prompt/tokenizers/index.ts";
import { createResourceTestClient, type TestServerOptions } from "./testSupport.ts";

vi.mock("../prompt/tokenizers/workerHost.ts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../prompt/tokenizers/workerHost.ts")>()),
    createWorkerTokenizers: () =>
        ({
            load: async () => {},
            encode: async (_family, text) => Array.from(text, () => 0),
            count: async (_family, text) => text.length,
            dispose: async () => {},
        }) satisfies Tokenizers,
}));

const route = "/api/ooc/answer";
const question = "Why was the brass door locked?";
const atAnchor = "Private story at the anchor.";
const providerUrl = "https://ooc-provider.example.test/v1/chat/completions";

async function setup(
    oocLog: Chat["oocLog"],
    options?: TestServerOptions,
    providerSettings?: Partial<Pick<Database, "useStreaming" | "requestRetrys" | "minResponseLengthModel">>,
) {
    const client = await createResourceTestClient(options);
    onTestFinished(() => client.close());
    const read = async <T>(kind: string) =>
        (await (await client.get(kind, "main")).json()) as { data: T; revision: string };
    const profiles = await read<{ id: string }[]>("modelProfiles");
    const presets = await read<{ id: string }[]>("presets");
    const providers = await read<object>("providers");
    const modelPresets = await read<{ id: string }[]>("modelPresets");
    const personas = await read<{ id: string }[]>("personas");
    const ids = {
        presetId: presets.data[0].id,
        modelPresetId: modelPresets.data[0].id,
        personaId: personas.data[0].id,
    };
    const seeded = await client.json("/api/resources/batch", {
        ops: [
            {
                kind: "modelProfiles",
                id: "main",
                baseRevision: profiles.revision,
                data: [
                    {
                        ...profiles.data[0],
                        modelId: "reverse_proxy",
                        customProxyRequestModel: "test",
                        forceReplaceUrl: providerUrl,
                    },
                ],
            },
            {
                kind: "presets",
                id: "main",
                baseRevision: presets.revision,
                data: [{ ...presets.data[0], promptTemplate: [{ type: "chat", rangeStart: 0, rangeEnd: "end" }] }],
            },
            {
                kind: "providers",
                id: "main",
                baseRevision: providers.revision,
                data: { ...providers.data, useStreaming: true, requestRetrys: 0, ...providerSettings },
            },
            {
                kind: "characters",
                id: "owner",
                baseRevision: null,
                data: { chaId: "owner", name: "Mira", type: "character", firstMessage: "" },
            },
        ],
        chats: [
            {
                characterId: "owner",
                chatId: "chat",
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            id: "chat",
                            name: "Story",
                            promptPresetId: ids.presetId,
                            modelPresetId: ids.modelPresetId,
                            bindedPersona: ids.personaId,
                            oocLog,
                            message: [
                                { chatId: "anchor", role: "user", data: atAnchor },
                                { chatId: "later", role: "char", data: "Story after the anchor." },
                            ],
                        },
                    },
                ],
            },
        ],
    });
    expect(seeded.status, await seeded.text()).toBe(200);

    const body = {
        characterId: "owner",
        chatId: "chat",
        oocExchangeId: "exchange",
        clientId: "tab",
        mode: "model",
        context: {
            ...ids,
            selectedPersonaId: ids.personaId,
            selectedCharacterId: "owner",
            speakerId: null,
            mainModel: { imageInput: false },
            tokenizer: {
                aiModel: "reverse_proxy",
                currentPluginProvider: "",
                modelTokenizer: 1,
                pluginTokenizer: "none",
                customTokenizer: "",
                googleClaudeTokenizing: false,
                useTokenizerCaching: false,
            },
        },
    };
    return { client, post: (patch = {}, epoch?: string) => client.json(route, { ...body, ...patch }, {}, epoch) };
}

const log = (anchorMessageId = "anchor"): Chat["oocLog"] => ({
    exchange: { id: "exchange", segment: "segment", anchorMessageId, question, time: 1 },
});

it("assembles the stored exchange on the server and streams only the answer to the tab", async () => {
    const realFetch = globalThis.fetch;
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        if (String(input) !== providerUrl) return realFetch(input, init);
        const frames = ["It was ", "jammed."].map(
            (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
        );
        return new Response(frames.join("") + "data: [DONE]\n\n", {
            headers: { "content-type": "text/event-stream" },
        });
    });
    onTestFinished(() => {
        upstream.mockRestore();
    });
    const { post } = await setup(log());
    const response = await post({ arg: { formated: [{ role: "user", content: "Client-supplied prompt" }] } });
    const sse = await response.text();
    expect(response.status, sse).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const providerCalls = upstream.mock.calls.filter(([url]) => String(url) === providerUrl);
    expect(providerCalls).toHaveLength(1);
    const body = JSON.parse(new TextDecoder().decode(providerCalls[0][1]?.body as Uint8Array));
    expect(body.stream).toBe(true);
    expect(body.messages).toEqual(
        expect.arrayContaining([
            expect.objectContaining({ role: "user", content: expect.stringContaining(atAnchor) }),
            expect.objectContaining({ role: "user", content: expect.stringContaining(question) }),
        ]),
    );
    expect(JSON.stringify(body.messages)).not.toContain("Story after the anchor.");
    expect(JSON.stringify(body.messages)).not.toContain("Client-supplied prompt");

    const events = sse
        .split("\n\n")
        .filter((frame) => frame.startsWith("data: "))
        .map((frame): LlmRequestEvent => JSON.parse(frame.slice("data: ".length)));
    expect(sse.includes(question) || sse.includes(atAnchor), "SSE disclosed the stored prompt").toBe(false);
    expect(events.map(({ type }) => type)).toEqual(["accepted", "streaming", "chunk", "end"]);
    expect(sse).toContain("It was jammed.");
});

it.each([
    { first: "HTTP error", reply: () => Response.json({ error: { message: "Try again" } }, { status: 429 }) },
    { first: "short answer", reply: () => Response.json({ choices: [{ message: { content: "Yes." } }] }) },
])("retries a buffered OOC $first within the configured budget", async ({ reply }) => {
    const accepted = "The brass door was locked to protect the archive.";
    const upstream = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(async () => reply())
        .mockImplementation(async () => Response.json({ choices: [{ message: { content: accepted } }] }));
    const realFetch = globalThis.fetch;
    const fetching = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation((input, init) =>
            String(input) === providerUrl ? upstream(input, init) : realFetch(input, init),
        );
    onTestFinished(() => {
        fetching.mockRestore();
    });
    const { post } = await setup(log(), undefined, {
        useStreaming: false,
        requestRetrys: 1,
        minResponseLengthModel: 20,
    });
    const response = await post();
    expect(response.status).toBe(200);
    const results = (await response.text())
        .split("\n\n")
        .filter((frame) => frame.startsWith("data: "))
        .map((frame): LlmRequestEvent => JSON.parse(frame.slice("data: ".length)))
        .filter(({ type }) => type === "result");
    expect(results).toEqual([{ type: "result", response: { type: "success", result: accepted } }]);
    expect(upstream).toHaveBeenCalledTimes(2);
});

it.each([
    { code: "oocExchangeGone", oocLog: {} },
    { code: "oocAnchorGone", oocLog: log("missing") },
])("returns $code from server-side assembly", async ({ code, oocLog }) => {
    const { post } = await setup(oocLog);
    const response = await post();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: expect.any(String), code });
});

it("returns structured errors for invalid IDs and stale epochs", async () => {
    const { client, post } = await setup(log());
    for (const patch of [{ characterId: "" }, { chatId: ".." }, { oocExchangeId: ".." }]) {
        const invalid = await post(patch);
        expect(invalid.status).toBe(400);
        expect(await invalid.json()).toEqual({ error: expect.stringContaining("valid ids") });
    }
    const stale = await post({}, "stale");
    expect(stale.status).toBe(412);
    expect(await stale.json()).toEqual({ error: "EpochMismatch", epoch: client.epoch });
});

it("rejects another answer while the chat's prompt assembly is held", async () => {
    let entered!: () => void;
    const assembling = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const runner = vi.fn<GenerationRunner>(async (job) => {
        expect(job.hooks).toEqual(NO_GENERATION_HOOKS);
        entered();
        await released;
    });
    const { post } = await setup(log(), { generationRunner: runner });
    const first = post();
    try {
        await assembling;
        const busy = await post();
        expect(busy.status).toBe(409);
        expect(await busy.json()).toEqual({ error: "chatBusy", code: "chatBusy" });
        expect(runner).toHaveBeenCalledTimes(1);
    } finally {
        release();
        await first;
    }
});
