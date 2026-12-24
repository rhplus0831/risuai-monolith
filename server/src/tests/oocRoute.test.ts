// @vitest-environment node
import { expect, it, onTestFinished, vi } from "vitest";
import type { Chat, Database, character } from "../../../shared/database.ts";
import { extractCardSnapshot } from "../../../shared/characterVersions.ts";
import { LLMFormat } from "../../../shared/llm.ts";
import type { LlmRequestEvent } from "../../../shared/llm/request.ts";
import { NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import type { GenerationRunner } from "../jobs/generationJobs.ts";
import type { Tokenizers } from "../prompt/tokenizers/index.ts";
import { readAll, sse as providerSse } from "./llmRequestsHarness.ts";
import {
    createResourceTestClient,
    type ResourceTestClient,
    setCharacterVersions,
    type TestServerOptions,
} from "./testSupport.ts";

vi.mock("../prompt/tokenizers/workerHost.ts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../prompt/tokenizers/workerHost.ts")>()),
    createWorkerTokenizers: () =>
        ({
            encode: async (_family, text) => Array.from(text, () => 0),
            count: async (_family, text) => text.length,
            dispose: async () => {},
        }) satisfies Tokenizers,
}));

const route = "/api/ooc/answer";
const question = "Why was the brass door locked?";
const atAnchor = "Private story at the anchor.";
const providerUrl = "https://ooc-provider.example.test/v1/chat/completions";
const responsesUrl = "https://ooc-provider.example.test/v1/responses";

async function setup(
    oocLog: Chat["oocLog"],
    options?: TestServerOptions & { responses?: boolean },
    providerSettings?: Partial<
        Pick<Database, "useStreaming" | "requestRetrys" | "minResponseLengthModel" | "requestHistoryContent">
    >,
    chatIds = ["chat"],
) {
    const { responses, ...serverOptions } = options ?? {};
    const client = await createResourceTestClient(serverOptions);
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
                        forceReplaceUrl: responses ? responsesUrl : providerUrl,
                        ...(responses ? { customAPIFormat: LLMFormat.OpenAIResponseAPI, modelTools: ["search"] } : {}),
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
        chats: chatIds.map((chatId) => ({
            characterId: "owner",
            chatId,
            baseRevision: null,
            ops: [
                {
                    op: "create",
                    chat: {
                        id: chatId,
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
        })),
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

it("answers OOC with the pinned greeting and refuses a missing snapshot", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    onTestFinished(() => {
        vi.useRealTimers();
    });
    const realFetch = globalThis.fetch;
    const prompts: unknown[] = [];
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        if (String(input) !== providerUrl) return realFetch(input, init);
        const body = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array);
        prompts.push(JSON.parse(body).messages);
        return Response.json({ choices: [{ message: { content: "The door protects the archive." } }] });
    });
    onTestFinished(() => upstream.mockRestore());
    const { client, post } = await setup(log(), undefined, { useStreaming: false });
    setCharacterVersions(client.savePath, "owner", [{ id: "v1", label: "v1", characterVersion: "1", createdAt: 1 }]);
    const head = (await (await client.get("characters", "owner")).json()) as { data: character; revision: string };
    const readChat = async () =>
        (
            (await (
                await client.json("/api/resources/read", { chats: [{ characterId: "owner", id: "chat" }] })
            ).json()) as any
        ).chats[0];
    const versionRevision = await client.create("characterVersions", "v1", {
        id: "v1",
        characterId: "owner",
        label: "v1",
        createdAt: 1,
        card: { ...extractCardSnapshot(head.data), name: "Name v1", firstMessage: "Greeting v1 from {{char}}" },
    });
    expect(
        (
            await client.put("characters", "owner", {
                baseRevision: head.revision,
                data: {
                    ...head.data,
                    name: "Name v2",
                    firstMessage: "Greeting v2",
                },
            })
        ).status,
    ).toBe(200);
    expect(
        (
            await client.json("/api/resources/batch", {
                chats: [
                    {
                        characterId: "owner",
                        chatId: "chat",
                        baseRevision: (await readChat()).revision,
                        ops: [{ op: "meta", set: { characterVersionId: "v1", fmIndex: -1 } }],
                    },
                ],
            })
        ).status,
    ).toBe(200);
    const response = await post();
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.text()).toContain("The door protects the archive.");
    expect(prompts).toHaveLength(1);
    expect(JSON.stringify(prompts[0])).toContain("Greeting v1 from Name v1");
    expect(JSON.stringify(prompts[0])).not.toContain("v2");
    expect((await client.remove("characterVersions", "v1", `?baseRevision=${versionRevision}`)).status).toBe(200);
    const missing = await post();
    expect(missing.status).toBe(409);
    expect(await missing.json()).toMatchObject({ error: "characterVersionGone", versionId: "v1" });
    expect(prompts).toHaveLength(1);
});

it("reads the latest tool markers after assembly", async () => {
    const marker = "lookup\uf100display";
    const record = { call: { id: "lookup", name: "lookup", arg: {} }, response: [] };
    const runner: GenerationRunner = async (job) => {
        const read = (await (
            await client.json("/api/resources/read", { chats: [{ characterId: "owner", id: "chat" }] })
        ).json()) as { chats: { revision: string }[] };
        const baseRevision = read.chats[0].revision;
        const saved = await client.json("/api/resources/batch", {
            chats: [
                {
                    characterId: "owner",
                    chatId: "chat",
                    baseRevision,
                    ops: [{ op: "meta", merge: { toolCalls: { lookup: record } } }],
                },
            ],
        });
        expect(saved.status, await saved.text()).toBe(200);
        job.emit({
            type: "done",
            revision: baseRevision,
            result: { ooc: true, messages: [{ role: "assistant", content: `<tool_call>${marker}</tool_call>` }] },
        });
    };
    const { client, post } = await setup(log(), { generationRunner: runner });
    const { start } = holdAnswerStreams(client);
    const response = await post();
    await response.body?.cancel();
    expect(response.status).toBe(200);
    expect(start.mock.calls[0][0].toolRecords).toEqual({ [marker]: record });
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
    const { client, post } = await setup(log(), undefined, { requestHistoryContent: true });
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
    const first = events[0];
    if (first.type !== "accepted") throw new Error("Missing request id");
    expect(client.context.requestHistory.get(first.id)).toMatchObject({ exchangeCount: 1 });
});

it("streams partial OOC text followed by a Responses error and leaves the exchange unanswered", async () => {
    const partial = "The lock was";
    const error = { message: "Provider interrupted the answer" };
    const realFetch = globalThis.fetch;
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        if (String(input) !== responsesUrl) return realFetch(input, init);
        const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
        expect(body.stream).toBe(true);
        expect(body).not.toHaveProperty("tools");
        return providerSse([
            JSON.stringify({ type: "response.output_text.delta", delta: partial }),
            JSON.stringify({ type: "response.failed", response: { error } }),
        ]);
    });
    onTestFinished(() => upstream.mockRestore());
    const { client, post } = await setup(log(), { responses: true });
    const response = await post();
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await readAll(response.body!)).toEqual([
        { type: "accepted", id: expect.any(String) },
        expect.objectContaining({ type: "streaming" }),
        { type: "chunk", set: { "0": partial } },
        { type: "error", message: JSON.stringify(error) },
    ]);
    const stored = await client.json("/api/resources/read", { chats: [{ characterId: "owner", id: "chat" }] });
    const { chats } = (await stored.json()) as { chats: { data: Chat }[] };
    expect(chats[0].data.oocLog).toEqual(log());
    expect(upstream.mock.calls.filter(([url]) => String(url) === responsesUrl)).toHaveLength(1);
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
    // Only the first request waits. A wrongly admitted second request must still be able to return.
    const runner = vi
        .fn<GenerationRunner>(async () => {})
        .mockImplementationOnce(async () => {
            entered();
            await released;
        });
    const { post } = await setup(log(), { generationRunner: runner });
    const first = post();
    try {
        const early = await Promise.race([assembling, first]);
        if (early !== undefined) throw new Error(`OOC answer returned HTTP ${early.status} before prompt assembly`);
        expect(runner.mock.calls[0][0].hooks).toEqual(NO_GENERATION_HOOKS);

        const busy = await post();
        expect(busy.status).toBe(409);
        expect(await busy.json()).toEqual({ error: "chatBusy", code: "chatBusy" });
        expect(runner).toHaveBeenCalledTimes(1);
    } finally {
        release();
        const response = await first;
        await response.body?.cancel();
    }
});

function holdAnswerStreams(client: ResourceTestClient) {
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const start = vi.spyOn(client.context.llmRequests, "start").mockImplementation(() => {
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                streams.push(controller);
                controller.enqueue(new TextEncoder().encode('data: {"type":"accepted"}\n\n'));
            },
        });
        return { ok: true, id: `answer-${streams.length}`, stream };
    });
    onTestFinished(() => start.mockRestore());
    return { streams, start };
}

it.each(["EOF", "cancellation"])("holds the chat's OOC slot until SSE %s", async (finish) => {
    const { client, post } = await setup(log());
    const { streams, start } = holdAnswerStreams(client);
    const first = await post();
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("text/event-stream");
    try {
        const second = await post();
        if (second.status === 200) await second.body?.cancel();
        expect(second.status).toBe(409);
        expect(await second.json()).toEqual({ error: "chatBusy", code: "chatBusy" });
        expect(start).toHaveBeenCalledTimes(1);
    } finally {
        if (finish === "EOF") {
            streams[0].close();
            expect(await first.text()).toContain('"type":"accepted"');
        } else {
            await first.body?.cancel();
        }
    }
    const next = await post();
    expect(next.status).toBe(200);
    await next.body?.cancel();
});

it("limits concurrent OOC streams across server contexts and admits another chat after cancellation", async () => {
    const chatIds = Array.from({ length: 8 }, (_, i) => `chat-${i}`);
    const first = await setup(log(), undefined, undefined, chatIds);
    const other = await setup(log());
    holdAnswerStreams(first.client);
    const { start } = holdAnswerStreams(other.client);
    const answers: Response[] = [];
    try {
        for (const chatId of chatIds) {
            const response = await first.post({ chatId });
            answers.push(response);
            expect(response.status).toBe(200);
        }
        const overflow = await other.post();
        if (overflow.status === 200) await overflow.body?.cancel();
        expect(overflow.status).toBe(429);
        expect(await overflow.json()).toEqual({ error: "Too many OOC answers are in progress" });
        expect(start).not.toHaveBeenCalled();

        await answers.pop()!.body?.cancel();
        const accepted = await other.post();
        answers.push(accepted);
        expect(accepted.status).toBe(200);
    } finally {
        await Promise.all(answers.map((response) => response.body?.cancel()));
    }
});

it("refuses OOC with 409 chatBindingIncomplete when memory is enabled without memoryMode and admits once configured", async () => {
    const { client, post } = await setup(log());
    const { start } = holdAnswerStreams(client);
    const readChatRevision = async () =>
        (
            (await (
                await client.json("/api/resources/read", { chats: [{ characterId: "owner", id: "chat" }] })
            ).json()) as { chats: { revision: string }[] }
        ).chats[0].revision;
    const patchChatMeta = async (set: Record<string, unknown>) => {
        const res = await client.json("/api/resources/batch", {
            chats: [
                {
                    characterId: "owner",
                    chatId: "chat",
                    baseRevision: await readChatRevision(),
                    ops: [{ op: "meta", set }],
                },
            ],
        });
        expect(res.status, await res.text()).toBe(200);
    };

    await patchChatMeta({ memoryEnabled: true });
    const refused = await post();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
        error: "chatBindingIncomplete",
        code: "chatBindingIncomplete",
        problems: [{ field: "memoryMode", reason: "unset" }],
    });
    expect(start).not.toHaveBeenCalled();

    await patchChatMeta({ memoryMode: "hypaV3" });
    const allowedWithMode = await post();
    expect(allowedWithMode.status).toBe(200);
    await allowedWithMode.body?.cancel();

    await patchChatMeta({ memoryEnabled: false, memoryMode: undefined });
    const allowedWithMemoryOff = await post();
    expect(allowedWithMemoryOff.status).toBe(200);
    await allowedWithMemoryOff.body?.cancel();
    expect(start).toHaveBeenCalledTimes(2);
});
