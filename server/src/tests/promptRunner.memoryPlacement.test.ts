// @vitest-environment node
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Message } from "../../../shared/database.ts";
import type { GenerationContext, GenerationTerminalEvent } from "../../../shared/jobs.ts";
import { LLMFormat } from "../../../shared/llm.ts";
import * as changeFeeds from "../data/changeFeed.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import * as resourceStores from "../data/resourceStore.ts";
import * as placementState from "../prompt/memory/structured/placementState.ts";
import * as localModels from "../prompt/transformers.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import { boundChatBatch } from "./promptResources.ts";
import { allowListenerOrigin, createSigner, createTestServer, json } from "./testSupport.ts";
import { UNHURRIED_CBS, UNHURRIED_SCRIPT_WORKERS } from "./unhurriedLimits.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

type ProviderReply = {
    status?: number;
    chunks: string[];
    usage?: {
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
        prompt_tokens_details?: { cached_tokens?: number };
    };
    holdBeforeChunk?: { index: number; until: Promise<void>; arrived?: () => void };
};

describe("prompt runner and app memory placement commit timing", () => {
    const requests: any[] = [];
    let replyQueue: ProviderReply[] = [];
    let defaultReply: ProviderReply = {
        chunks: ["Reply complete."],
        usage: {
            prompt_tokens: 420,
            completion_tokens: 18,
            total_tokens: 438,
            prompt_tokens_details: { cached_tokens: 300 },
        },
    };

    const provider = http.createServer(async (req, res) => {
        const parts: Buffer[] = [];
        for await (const chunk of req) parts.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
        requests.push(body);
        const spec = replyQueue.shift() ?? defaultReply;

        if (spec.status) {
            res.writeHead(spec.status, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "provider failed", code: "provider_failed" } }));
            return;
        }
        if (!body.stream) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
                JSON.stringify({
                    choices: [{ message: { role: "assistant", content: spec.chunks.join("") } }],
                    ...(spec.usage ? { usage: spec.usage } : {}),
                }),
            );
            return;
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (let i = 0; i < spec.chunks.length; i++) {
            if (spec.holdBeforeChunk?.index === i) {
                spec.holdBeforeChunk.arrived?.();
                await spec.holdBeforeChunk.until;
            }
            if (res.destroyed) return;
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: spec.chunks[i] } }] })}\n\n`);
        }
        if (spec.usage) {
            res.write(`data: ${JSON.stringify({ choices: [], usage: spec.usage })}\n\n`);
        }
        res.write("data: [DONE]\n\n");
        res.end();
    });

    let rootDir = "";
    let server: ReturnType<typeof createTestServer>;
    let node: http.Server;
    let base = "";
    let epoch = "";
    let signer: Awaited<ReturnType<typeof createSigner>>;
    let presetId = "";
    let modelPresetId = "";
    let profileId = "";
    let personaId = "";
    let store: resourceStores.ResourceStore;
    let feed: changeFeeds.ChangeFeed;
    let placementStore: placementState.StructuredMemoryPlacementStore;
    let getSpy: ReturnType<typeof vi.spyOn>;
    let commitSpy: ReturnType<typeof vi.spyOn>;
    let invalidateSpy: ReturnType<typeof vi.spyOn>;
    let clearSpy: ReturnType<typeof vi.spyOn>;
    let seeded = 0;

    async function api(url: string, init: RequestInit = {}) {
        const res = await fetch(`${base}${url}`, {
            ...init,
            headers: {
                "risu-auth": await signer.jwt(),
                "x-resource-epoch": epoch,
                "content-type": "application/json",
                ...((init.headers as Record<string, string>) ?? {}),
            },
        });
        let body: any = null;
        try {
            body = await res.json();
        } catch {}
        return { status: res.status, body };
    }
    const single = async (kind: string) => (await api(`/api/resources/${kind}/main`)).body;
    const batch = (body: unknown) => api("/api/resources/batch", { method: "POST", body: JSON.stringify(body) });

    async function patchSection(kind: string, patch: Record<string, unknown>) {
        const current = await single(kind);
        const res = await batch({
            ops: [{ kind, id: "main", baseRevision: current.revision, data: { ...current.data, ...patch } }],
        });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
    }

    async function patchAssumedCacheMinutes(assumedCacheMinutes: number | undefined) {
        const profiles = await single("modelProfiles");
        const res = await batch({
            ops: [
                {
                    kind: "modelProfiles",
                    id: "main",
                    baseRevision: profiles.revision,
                    data: profiles.data.map((profile: { id: string }) =>
                        profile.id === profileId ? { ...profile, assumedCacheMinutes } : profile,
                    ),
                },
            ],
        });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
    }

    async function runJob(
        kind: "send" | "continue" | "reroll" | "preview" | "previewPrompt",
        characterId: string,
        extra: Partial<GenerationContext> = {},
        options: { chatId?: string } = {},
    ): Promise<GenerationTerminalEvent | undefined> {
        const chatId = options.chatId ?? "k";
        const jobs = server.context.generationJobs;
        const admission = jobs.create(
            {
                kind,
                clientId: "tab",
                context: {
                    characterId,
                    chatId,
                    presetId,
                    modelPresetId,
                    personaId,
                    input: "",
                    chatRevision: store.chatRevision(characterId, chatId)!,
                    ...extra,
                },
            },
            store.epoch(),
        );
        if (!admission.ok) throw new Error(JSON.stringify(admission));
        await jobs.drain();
        return jobs.status(admission.jobId, "tab")?.terminal;
    }

    async function seedStructuredChat(options: { chatId?: string; oocLog?: Record<string, unknown> } = {}) {
        const chaId = `place-${++seeded}`;
        const chatId = options.chatId ?? "k";
        const messages: Message[] = [
            { chatId: "u1", role: "user", data: "Met the ferryman at the north harbor." },
            { chatId: "a1", role: "char", data: "We boarded the iron skiff together." },
            { chatId: "u2", role: "user", data: "Crossed the dark strait." },
            { chatId: "a2", role: "char", data: "Landed beneath the lighthouse." },
            { chatId: "u3", role: "user", data: "Climbed the wet steps." },
            { chatId: "a3", role: "char", data: "Reached the lantern room." },
            { chatId: "u4", role: "user", data: "What do we see from the steps?" },
        ];
        const res = await batch(
            boundChatBatch({
                chaId,
                binding: { presetId, modelPresetId, personaId },
                character: {
                    chaId,
                    type: "character",
                    name: "Ada",
                    firstMessage: "Welcome to the harbor.",
                    desc: "Keeper of the gate.",
                    supaMemory: true,
                    globalLore: [],
                    customscript: [],
                    triggerscript: [],
                },
                messages: messages as unknown as Record<string, unknown>[],
                chat: { memoryMode: "structuredMemory", ...(options.oocLog ? { oocLog: options.oocLog } : {}) },
            }),
        );
        expect(res.status, JSON.stringify(res.body)).toBe(200);

        const baseRecs = memoryRecords(["e1", "e2"], "Saved");
        const src = (id: string) => {
            const index = messages.findIndex((m) => m.chatId === id);
            return { messageId: id, index, hash: messageSourceHash(messages[index]) };
        };
        writeMemory(store, chaId, chatId, {
            pages: [
                {
                    ...baseRecs.pages[0],
                    id: "charter",
                    title: "Harbor Charter",
                    contextMode: "always",
                    sections: [
                        {
                            heading: "overview",
                            body: "Every vessel pays one silver lantern at dusk.",
                            provenance: [],
                            sources: [],
                            locked: false,
                            updatedAt: 1,
                        },
                    ],
                },
            ],
            events: [
                {
                    ...baseRecs.events[0],
                    id: "e1",
                    title: "Harbor Boarding",
                    summary: "Boarded the iron skiff at the north harbor.",
                    sources: [src("u1"), src("a1")],
                },
                {
                    ...baseRecs.events[1],
                    id: "e2",
                    title: "Lighthouse Landing",
                    summary: "Landed beneath the stone lighthouse.",
                    sources: [src("u2"), src("a2")],
                },
            ],
        });
        return { chaId, chatId };
    }

    beforeAll(async () => {
        await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
        const providerPort = (provider.address() as { port: number }).port;
        allowListenerOrigin(provider);

        rootDir = mkdtempSync(path.join(os.tmpdir(), "risu-runner-placement-"));
        mkdirSync(path.join(rootDir, "dist"));
        writeFileSync(path.join(rootDir, "dist", "index.html"), "<!doctype html><html></html>");
        symlinkSync(path.join(REPO_ROOT, "public"), path.join(rootDir, "public"), "dir");
        mkdirSync(path.join(rootDir, "save", "server"), { recursive: true });
        writeFileSync(path.join(rootDir, "save", "server", "password"), "pw");
        mkdirSync(path.join(rootDir, "server", "assets"), { recursive: true });
        symlinkSync(path.join(REPO_ROOT, "server", "assets", "token"), path.join(rootDir, "server", "assets", "token"));
        cpSync(path.join(REPO_ROOT, "package.json"), path.join(rootDir, "package.json"));

        const realCreateStore = resourceStores.createResourceStore;
        const realCreateFeed = changeFeeds.createChangeFeed;
        const realCreatePlacement = placementState.createPlacementStore;
        const storeSpy = vi.spyOn(resourceStores, "createResourceStore").mockImplementation((...args) => {
            store = realCreateStore(...args);
            return store;
        });
        const feedSpy = vi.spyOn(changeFeeds, "createChangeFeed").mockImplementation((...args) => {
            feed = realCreateFeed(...args);
            return feed;
        });
        const placementFactorySpy = vi.spyOn(placementState, "createPlacementStore").mockImplementation((...args) => {
            placementStore = realCreatePlacement(...args);
            getSpy = vi.spyOn(placementStore, "get");
            commitSpy = vi.spyOn(placementStore, "commit");
            invalidateSpy = vi.spyOn(placementStore, "invalidateChat");
            clearSpy = vi.spyOn(placementStore, "clear");
            return placementStore;
        });
        vi.spyOn(localModels, "createTransformers").mockImplementation(
            () =>
                ({
                    embed: async () => {
                        throw new Error("Unexpected local embed");
                    },
                    summarize: async () => "",
                    captionImage: async () => "",
                    dispose: async () => {},
                    evictModelCache: async () => ({ bytes: 0, evicted: [] }),
                }) as unknown as ReturnType<typeof localModels.createTransformers>,
        );

        server = createTestServer({
            rootDir,
            password: "pw",
            memoryTasks: "disabled",
            scriptWorkerOptions: UNHURRIED_SCRIPT_WORKERS,
            cbsTimeLimits: UNHURRIED_CBS,
        });
        storeSpy.mockRestore();
        feedSpy.mockRestore();
        placementFactorySpy.mockRestore();

        node = serve({ fetch: server.context.app.fetch, port: 0, hostname: "127.0.0.1" }) as http.Server;
        await new Promise<void>((resolve) => node.once("listening", resolve));
        const port = (node.address() as { port: number }).port;
        base = `http://127.0.0.1:${port}`;
        allowListenerOrigin(node);
        server.context.attachWebSocket(node);

        signer = await createSigner();
        const login = await fetch(`${base}/api/login`, json({ password: "pw", publicKey: signer.publicJwk }));
        expect(login.status).toBe(200);
        epoch = store.epoch();

        const presets = await single("presets");
        presetId = presets.data[0].id;
        const modelPresets = await single("modelPresets");
        modelPresetId = modelPresets.data[0].id;
        const profiles = await single("modelProfiles");
        profileId = profiles.data[0].id;
        const personas = await single("personas");
        personaId = personas.data[0].id;

        const providers = await single("providers");
        const ui = await single("ui");
        const hypa = await single("hypaV3Presets");

        const setupBatch = await batch({
            ops: [
                {
                    kind: "presets",
                    id: "main",
                    baseRevision: presets.revision,
                    data: presets.data.map((p: any) =>
                        p.id === presetId
                            ? {
                                  ...p,
                                  promptTemplate: [
                                      { type: "plain", text: "", role: "system", type2: "main" },
                                      { type: "description" },
                                      { type: "memory" },
                                      { type: "chat", rangeStart: 0, rangeEnd: -1 },
                                      { type: "dynamic" },
                                      { type: "chat", rangeStart: -1, rangeEnd: "end" },
                                      { type: "postEverything" },
                                  ],
                              }
                            : p,
                    ),
                },
                {
                    kind: "modelProfiles",
                    id: "main",
                    baseRevision: profiles.revision,
                    data: profiles.data.map((p: any) =>
                        p.id === profileId
                            ? {
                                  ...p,
                                  modelId: "reverse_proxy",
                                  customProxyRequestModel: "test-cache-model",
                                  customAPIFormat: LLMFormat.OpenAICompatible,
                                  customTokenizer: "tik",
                                  forceReplaceUrl: `http://127.0.0.1:${providerPort}/v1/chat/completions`,
                                  maxContext: 8000,
                              }
                            : p,
                    ),
                },
                {
                    kind: "modelPresets",
                    id: "main",
                    baseRevision: modelPresets.revision,
                    data: [{ ...modelPresets.data[0], mainSlot: { profileId }, subSlot: { profileId } }],
                },
                {
                    kind: "providers",
                    id: "main",
                    baseRevision: providers.revision,
                    data: {
                        ...providers.data,
                        useStreaming: false,
                        halfStreaming: false,
                        requestRetrys: 0,
                        inlayErrorResponse: false,
                        autoContinueChat: false,
                        autoContinueMinTokens: 0,
                        banCharacterset: [],
                    },
                },
                {
                    kind: "ui",
                    id: "main",
                    baseRevision: ui.revision,
                    data: { ...ui.data, memoryAlgorithmType: "structuredMemory" },
                },
                {
                    kind: "hypaV3Presets",
                    id: "main",
                    baseRevision: hypa.revision,
                    data: {
                        ...hypa.data,
                        items: hypa.data.items.map((item: any, idx: number) =>
                            idx === 0
                                ? {
                                      ...item,
                                      settings: {
                                          ...item.settings,
                                          budgetMode: "tokens",
                                          memoryBudgetTokens: 2000,
                                          structured: {
                                              ...item.settings.structured,
                                              windowTurns: 1,
                                              flowKeyLineEvents: 1,
                                              flowEvents: 5,
                                              laneSplit: "manual",
                                              laneTargets: {
                                                  flow: 1000,
                                                  pages: 0,
                                                  events: 0,
                                                  evidence: 0,
                                                  threads: 0,
                                              },
                                          },
                                      },
                                  }
                                : item,
                        ),
                    },
                },
            ],
        });
        expect(setupBatch.status, JSON.stringify(setupBatch.body)).toBe(200);
    }, 60_000);

    afterAll(async () => {
        await server?.context.dispose();
        await new Promise<void>((resolve) => node?.close(() => resolve()));
        await new Promise<void>((resolve) => provider.close(() => resolve()));
        if (rootDir) rmSync(rootDir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    beforeEach(async () => {
        requests.length = 0;
        replyQueue = [];
        placementStore.clear();
        getSpy.mockClear();
        commitSpy.mockClear();
        invalidateSpy.mockClear();
        clearSpy.mockClear();
        await patchSection("providers", {
            useStreaming: false,
            halfStreaming: false,
            requestRetrys: 0,
            inlayErrorResponse: false,
            autoContinueChat: false,
            autoContinueMinTokens: 0,
            banCharacterset: [],
        });
    });

    afterEach(() => {
        replyQueue = [];
    });

    it("commits placement with provider usage on a successful send and reuses the stable prefix on the next send", async () => {
        const { chaId } = await seedStructuredChat();

        const first = await runJob("send", chaId);
        expect(first, JSON.stringify(first)).toMatchObject({ type: "done" });
        expect(commitSpy).toHaveBeenCalledTimes(1);
        expect(placementStore.size()).toBe(1);

        const [committedScope, committedSnap] = commitSpy.mock.calls[0] as [
            placementState.PlacementScopeKey,
            placementState.PlacementSnapshot,
        ];
        expect(committedScope).toMatchObject({
            chaId,
            chatId: "k",
            epoch: store.epoch(),
            modelKey: "custom-test-cache-model",
            useDynamicSlot: true,
        });
        expect(committedSnap.prefixItems.map((i) => i.id)).toEqual(["charter", "e1"]);
        expect(committedSnap.rebuilt).toBe(true);
        expect(committedSnap.lastUsage).toEqual({
            inputTokens: 420,
            cacheReadTokens: 300,
        });

        // Second send reads the committed snapshot and keeps the stable memory prefix byte-identical.
        const second = await runJob("send", chaId, { input: "Check the harbor wall." });
        expect(second, JSON.stringify(second)).toMatchObject({ type: "done" });
        expect(commitSpy).toHaveBeenCalledTimes(2);
        const [, secondSnap] = commitSpy.mock.calls[1] as [
            placementState.PlacementScopeKey,
            placementState.PlacementSnapshot,
        ];
        expect(secondSnap.rebuilt).toBe(false);
        expect(secondSnap.prefixItems).toEqual(committedSnap.prefixItems);

        const memoryMsg = (reqIndex: number) =>
            requests[reqIndex].messages.find((m: any) => m.role === "system" && m.content.includes("Harbor Charter"))
                ?.content;
        expect(memoryMsg(0)).toBeDefined();
        expect(memoryMsg(1)).toBe(memoryMsg(0));
    });

    it("does not read or commit placement on preview, previewPrompt, or OOC preview", async () => {
        const { chaId } = await seedStructuredChat({
            oocLog: {
                target: {
                    id: "target",
                    segment: "discussion",
                    anchorMessageId: "u2",
                    question: "Summarize the harbor charter.",
                    time: 1000,
                },
            },
        });

        // Establish a committed baseline first.
        const baseline = await runJob("send", chaId);
        expect(baseline).toMatchObject({ type: "done" });
        expect(commitSpy).toHaveBeenCalledTimes(1);
        const [baselineScope, baselineSnap] = commitSpy.mock.calls[0] as [
            placementState.PlacementScopeKey,
            placementState.PlacementSnapshot,
        ];
        getSpy.mockClear();
        commitSpy.mockClear();

        const preview = await runJob("preview", chaId);
        expect(preview).toMatchObject({ type: "done" });

        const previewPrompt = await runJob("previewPrompt", chaId);
        expect(previewPrompt).toMatchObject({ type: "done" });

        const ooc = await runJob("preview", chaId, { oocExchangeId: "target" });
        expect(ooc).toMatchObject({ type: "done" });

        // None of preview, previewPrompt, or OOC may read or overwrite the placement store.
        expect(getSpy).not.toHaveBeenCalled();
        expect(commitSpy).not.toHaveBeenCalled();
        expect(placementStore.get(baselineScope)?.prefixItems).toEqual(baselineSnap.prefixItems);
    });

    it("does not commit or overwrite placement on failed LLM requests (with inlayErrorResponse off or on)", async () => {
        const { chaId } = await seedStructuredChat();

        // Failing initial send (inlayErrorResponse: false) must leave the store empty.
        replyQueue.push({ status: 500, chunks: [] });
        const failed = await runJob("send", chaId);
        expect(failed).toMatchObject({ type: "error" });
        expect(commitSpy).not.toHaveBeenCalled();
        expect(placementStore.size()).toBe(0);

        // Failing send with inlayErrorResponse: true writes risuerror into chat and stops, still MUST NOT commit.
        await patchSection("providers", { inlayErrorResponse: true });
        replyQueue.push({ status: 500, chunks: [] });
        const inlaid = await runJob("send", chaId);
        expect(inlaid).toMatchObject({ type: "done", stopped: true });
        expect(commitSpy).not.toHaveBeenCalled();
        expect(placementStore.size()).toBe(0);
    });

    it("does not commit or overwrite placement on aborted streaming generation", async () => {
        await patchSection("providers", { useStreaming: true });
        const { chaId } = await seedStructuredChat();

        const arrived = deferred<void>();
        const release = deferred<void>();
        replyQueue.push({
            chunks: ["First ", "second."],
            holdBeforeChunk: { index: 1, until: release.promise, arrived: () => arrived.resolve() },
        });

        const jobs = server.context.generationJobs;
        const admission = jobs.create(
            {
                kind: "send",
                clientId: "tab",
                context: {
                    characterId: chaId,
                    chatId: "k",
                    presetId,
                    modelPresetId,
                    personaId,
                    input: "",
                    chatRevision: store.chatRevision(chaId, "k")!,
                },
            },
            store.epoch(),
        );
        if (!admission.ok) throw new Error(JSON.stringify(admission));

        await arrived.promise;
        expect(jobs.abort(admission.jobId, "tab")).toBe(true);
        release.resolve();
        await jobs.drain();

        expect(jobs.status(admission.jobId, "tab")?.terminal).toMatchObject({ type: "error", reason: "aborted" });
        expect(commitSpy).not.toHaveBeenCalled();
        expect(placementStore.size()).toBe(0);
    });

    it("does not commit placement on response-check failures (buffered and streaming)", async () => {
        const { chaId } = await seedStructuredChat();
        await patchSection("providers", { banCharacterset: ["Hang"], useStreaming: false });

        // Buffered response rejected by banned characterset.
        replyQueue.push({ chunks: ["This contains 한글 text."] });
        const bufferedFail = await runJob("send", chaId);
        expect(bufferedFail).toMatchObject({ type: "error" });
        expect(commitSpy).not.toHaveBeenCalled();
        expect(placementStore.size()).toBe(0);

        // Streaming response rejected by banned characterset.
        await patchSection("providers", { banCharacterset: ["Hang"], useStreaming: true });
        replyQueue.push({ chunks: ["Streamed ", "한글 reply."] });
        const streamFail = await runJob("send", chaId);
        expect(streamFail).toMatchObject({ type: "error" });
        expect(commitSpy).not.toHaveBeenCalled();
        expect(placementStore.size()).toBe(0);
    });

    it("commits round 1 and preserves it if an auto-continue round 2 fails", async () => {
        const { chaId } = await seedStructuredChat();
        // Trigger autoContinueChat when Round 1 does not end with punctuation.
        await patchSection("providers", { autoContinueChat: true, useStreaming: false });

        // Round 1 succeeds without trailing punctuation (triggers Round 2); Round 2 fails with 500.
        replyQueue.push(
            {
                chunks: ["The lighthouse door creaked open without ending"],
                usage: {
                    prompt_tokens: 410,
                    completion_tokens: 12,
                    total_tokens: 422,
                    prompt_tokens_details: { cached_tokens: 0 },
                },
            },
            { status: 500, chunks: [] },
        );

        const terminal = await runJob("send", chaId);
        expect(terminal).toMatchObject({ type: "error" });
        // Round 1 succeeded and committed once; Round 2 read Round 1's state, failed, and did NOT commit.
        expect(commitSpy).toHaveBeenCalledTimes(1);
        expect(getSpy).toHaveBeenCalledTimes(2);
        expect(placementStore.size()).toBe(1);
        const [, committedSnap] = commitSpy.mock.calls[0] as [
            placementState.PlacementScopeKey,
            placementState.PlacementSnapshot,
        ];
        expect(committedSnap.lastUsage).toEqual({ inputTokens: 410, cacheReadTokens: 0 });
    });

    it("invalidates affected chat placement on chat invalidation and clears all entries on epoch change in app", async () => {
        const chat1 = await seedStructuredChat();
        const chat2 = await seedStructuredChat();

        expect(await runJob("send", chat1.chaId)).toMatchObject({ type: "done" });
        expect(await runJob("send", chat2.chaId)).toMatchObject({ type: "done" });
        expect(placementStore.size()).toBe(2);
        const [scope1] = commitSpy.mock.calls[0] as [placementState.PlacementScopeKey];
        const [scope2] = commitSpy.mock.calls[1] as [placementState.PlacementScopeKey];

        // Replace chat1 wholesale -> triggers `resources.onChatInvalidated` -> clears ONLY chat1.
        const currentChat1 = (
            await api("/api/resources/read", {
                method: "POST",
                body: JSON.stringify({ chats: [{ characterId: chat1.chaId, id: "k" }] }),
            })
        ).body.chats[0];
        store.applyChanges({
            chats: [
                {
                    characterId: chat1.chaId,
                    chatId: "k",
                    baseRevision: currentChat1.revision,
                    ops: [{ op: "replace", chat: { ...currentChat1.data, message: [] } }],
                },
            ],
        });

        expect(invalidateSpy).toHaveBeenCalledWith(chat1.chaId, "k");
        expect(placementStore.get(scope1)).toBeUndefined();
        expect(placementStore.get(scope2)).toBeDefined();
        expect(placementStore.size()).toBe(1);

        // Publishing an epoch event matching `resources.epoch()` clears the entire store.
        feed.publish({ type: "epoch", epoch: store.epoch() });
        expect(clearSpy).toHaveBeenCalledTimes(1);
        expect(placementStore.size()).toBe(0);
    });

    it("commits the retried quiet stream's request start after the cache lifetime elapses during the reply", async () => {
        await patchSection("providers", { halfStreaming: true, minResponseLengthModel: 6, requestRetrys: 1 });
        const { chaId } = await seedStructuredChat();
        const firstStartedAt = Date.now();
        const retryStartedAt = firstStartedAt + 10_000;
        const replyFinishedAt = retryStartedAt + 6 * 60_000;
        const clock = vi.spyOn(Date, "now").mockReturnValue(firstStartedAt);
        onTestFinished(() => clock.mockRestore());

        const retryArrived = deferred<void>();
        const release = deferred<void>();
        replyQueue.push(
            {
                chunks: ["No."],
                holdBeforeChunk: {
                    index: 0,
                    until: Promise.resolve(),
                    arrived: () => clock.mockReturnValue(retryStartedAt),
                },
            },
            {
                chunks: ["The lantern ", "is still burning."],
                holdBeforeChunk: { index: 1, until: release.promise, arrived: () => retryArrived.resolve() },
            },
        );

        const send = runJob("send", chaId);
        try {
            await Promise.race([retryArrived.promise, send]);
            clock.mockReturnValue(replyFinishedAt);
        } finally {
            release.resolve();
        }
        expect(await send).toMatchObject({ type: "done" });
        expect(requests.map((request) => request.stream)).toEqual([true, true]);
        expect(commitSpy).toHaveBeenCalledTimes(1);
        const [scope] = commitSpy.mock.calls[0] as [placementState.PlacementScopeKey];
        expect(placementStore.get(scope)?.committedAt).toBe(retryStartedAt);
    });

    it("uses the main connection's assumed cache lifetime and reports provider cache telemetry independently", async () => {
        const { chaId } = await seedStructuredChat();
        await patchAssumedCacheMinutes(2);
        const ttlMs = 120_000;
        const startedAt = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(startedAt);
        onTestFinished(async () => {
            clock.mockRestore();
            await patchAssumedCacheMinutes(undefined);
        });

        // Send 1: provider reports cached_tokens > 0 -> observedCache records hit: true with source: "observed".
        replyQueue.push({
            chunks: ["First reply."],
            usage: {
                prompt_tokens: 420,
                completion_tokens: 18,
                total_tokens: 438,
                prompt_tokens_details: { cached_tokens: 300 },
            },
        });
        expect(await runJob("send", chaId)).toMatchObject({ type: "done" });
        const [, snap1] = commitSpy.mock.calls[0] as [
            placementState.PlacementScopeKey,
            placementState.PlacementSnapshot,
        ];
        expect(snap1.cacheExpiryEstimate).toBeUndefined();
        expect(snap1.observedCache).toEqual({
            hit: true,
            cacheReadTokens: 300,
            cacheWriteTokens: 0,
            inputTokens: 420,
            source: "observed",
        });

        // Send 2 immediately after (estimated NOT expired), while provider reports cached_tokens: 0 (observed MISS!).
        replyQueue.push({
            chunks: ["Second reply."],
            usage: {
                prompt_tokens: 460,
                completion_tokens: 15,
                total_tokens: 475,
                prompt_tokens_details: { cached_tokens: 0 },
            },
        });
        expect(await runJob("send", chaId, { input: "Check the harbor gate." })).toMatchObject({ type: "done" });
        const [, snap2] = commitSpy.mock.calls[1] as [
            placementState.PlacementScopeKey,
            placementState.PlacementSnapshot,
        ];
        expect(snap2.cacheExpiryEstimate).toMatchObject({
            expired: false,
            elapsedMs: 0,
            ttlMs,
            source: "estimated",
        });
        expect(snap2.observedCache).toEqual({
            hit: false,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            inputTokens: 460,
            source: "observed",
        });

        // Send 3: the connection lifetime has elapsed, while the provider still reports cached tokens.
        clock.mockReturnValue(startedAt + ttlMs + 1);
        commitSpy.mockClear();

        replyQueue.push({
            chunks: ["Third reply."],
            usage: {
                prompt_tokens: 500,
                completion_tokens: 14,
                total_tokens: 514,
                prompt_tokens_details: { cached_tokens: 350 },
            },
        });
        expect(await runJob("send", chaId, { input: "Check the lantern oil." })).toMatchObject({ type: "done" });
        const [, snap3] = commitSpy.mock.calls[0] as [
            placementState.PlacementScopeKey,
            placementState.PlacementSnapshot,
        ];
        expect(snap3.cacheExpiryEstimate).toMatchObject({
            expired: true,
            elapsedMs: ttlMs + 1,
            ttlMs,
            source: "estimated",
        });
        expect(snap3.coalescedMaintenance?.reason).toBe("estimated_ttl_expired");
        expect(snap3.observedCache).toEqual({
            hit: true,
            cacheReadTokens: 350,
            cacheWriteTokens: 0,
            inputTokens: 500,
            source: "observed",
        });

        // Send 4: provider omits usage completely -> observedCache MUST be absent (never stale from Send 3).
        commitSpy.mockClear();
        replyQueue.push({ chunks: ["Fourth reply without usage."] });
        expect(await runJob("send", chaId, { input: "Look out over the strait." })).toMatchObject({ type: "done" });
        const [, snap4] = commitSpy.mock.calls[0] as [
            placementState.PlacementScopeKey,
            placementState.PlacementSnapshot,
        ];
        expect(snap4.observedCache).toBeUndefined();
        expect(snap4.lastUsage).toBeUndefined();

        // Privacy hygiene: serialized snapshots contain no raw prompt text or secrets.
        for (const snap of [snap1, snap2, snap3, snap4]) {
            const serialized = JSON.stringify(snap);
            expect(serialized).not.toContain("Harbor Charter");
            expect(serialized).not.toContain("silver lantern");
            expect(serialized).not.toContain("ferryman");
        }
    });

    it("refuses dynamicSlotPreferenceMismatch before mutating chat history and names the effective preset", async () => {
        const { chaId, chatId } = await seedStructuredChat();
        const readChat = async () =>
            (
                await api("/api/resources/read", {
                    method: "POST",
                    body: JSON.stringify({ chats: [{ characterId: chaId, id: chatId }] }),
                })
            ).body.chats[0];
        const beforeChat = await readChat();
        const presetsRec = await single("presets");
        const currentPresets = presetsRec.data as Record<string, any>[];
        const noDynamicPreset = {
            ...currentPresets[0],
            id: "preset-no-dynamic",
            name: "Legacy No-Dynamic",
            promptTemplate: [{ type: "lorebook" }, { type: "chat", rangeStart: 0, rangeEnd: "end" }],
            promptSettings: {
                ...(currentPresets[0]?.promptSettings ?? {}),
                ignoreDynamicSlotPreference: false,
            },
        };
        const writeRes = await batch({
            ops: [
                {
                    kind: "presets",
                    id: "main",
                    baseRevision: presetsRec.revision,
                    data: [...currentPresets, noDynamicPreset],
                },
            ],
            chats: [
                {
                    characterId: chaId,
                    chatId,
                    baseRevision: beforeChat.revision,
                    ops: [{ op: "meta", set: { promptPresetId: "preset-no-dynamic" } }],
                },
            ],
        });
        expect(writeRes.status, JSON.stringify(writeRes.body)).toBe(200);

        const terminal = await runJob("send", chaId, {
            input: "Should not be appended.",
            presetId: "preset-no-dynamic",
        });
        expect(terminal).toMatchObject({
            type: "error",
            code: "dynamicSlotPreferenceMismatch",
            message: expect.stringContaining("Legacy No-Dynamic"),
        });
        // Chat history must remain untouched: no user message appended on refusal.
        const afterChat = await readChat();
        expect(afterChat.data.message).toEqual(beforeChat.data.message);
    });

    it("persists per-reply placement diagnostics, requestId, and usage across sends, reroll candidates, restart, and post-reply memory receipt updates", async () => {
        const { chaId, chatId } = await seedStructuredChat();
        const readChat = async () =>
            (
                await api("/api/resources/read", {
                    method: "POST",
                    body: JSON.stringify({ chats: [{ characterId: chaId, id: chatId }] }),
                })
            ).body.chats[0];

        // Send 1: initial build.
        replyQueue.push({
            chunks: ["First reply."],
            usage: {
                prompt_tokens: 400,
                completion_tokens: 20,
                total_tokens: 420,
                prompt_tokens_details: { cached_tokens: 0 },
            },
        });
        expect(await runJob("send", chaId, { input: "Check the harbor charter." })).toMatchObject({ type: "done" });
        const afterSend1 = await readChat();
        const reply1 = afterSend1.data.message.at(-1);
        expect(reply1.generationInfo.context.memory.placement).toEqual({
            action: "initial",
            midTermIncluded: false,
        });
        expect(typeof reply1.generationInfo.requestId).toBe("string");
        expect(reply1.generationInfo.usage.cacheReadTokens).toBe(0);

        // Send 2: reuses long-term prefix while Send 1's stored diagnostics remain "initial".
        replyQueue.push({
            chunks: ["Second reply."],
            usage: {
                prompt_tokens: 450,
                completion_tokens: 22,
                total_tokens: 472,
                prompt_tokens_details: { cached_tokens: 310 },
            },
        });
        expect(await runJob("send", chaId, { input: "Check the beacon light." })).toMatchObject({ type: "done" });
        const afterSend2 = await readChat();
        const storedReply1 = afterSend2.data.message.find((m: Message) => m.chatId === reply1.chatId)!;
        const reply2 = afterSend2.data.message.at(-1);
        expect(storedReply1.generationInfo.context.memory.placement.action).toBe("initial");
        expect(reply2.generationInfo.context.memory.placement).toEqual({
            action: "reused",
            midTermIncluded: false,
        });
        expect(reply2.generationInfo.requestId).not.toBe(storedReply1.generationInfo.requestId);
        expect(reply2.generationInfo.usage.cacheReadTokens).toBe(310);

        // Edit long-term charter page and reroll Send 2's reply -> Candidate 0 retains "reused" + original requestId,
        // while active Candidate 1 records "rebuilt" ("longTerm_changed") + new requestId!
        const currentContents = store.memory.readContents(chaId, chatId, {
            kinds: [],
            bodies: ["pages", "events", "threads", "facts"],
        })!;
        writeMemory(store, chaId, chatId, {
            pages: currentContents.bodies!.pages!.map((p) =>
                p.id === "charter"
                    ? { ...p, sections: p.sections.map((s) => ({ ...s, body: "Two gold lanterns at dusk." })) }
                    : p,
            ),
            events: currentContents.bodies!.events!,
            threads: currentContents.bodies!.threads ?? [],
            facts: currentContents.bodies!.facts ?? [],
        });

        replyQueue.push({
            chunks: ["Rerolled second reply."],
            usage: {
                prompt_tokens: 460,
                completion_tokens: 24,
                total_tokens: 484,
                prompt_tokens_details: { cached_tokens: 80 },
            },
        });
        expect(await runJob("reroll", chaId, { rerollMessageId: reply2.chatId })).toMatchObject({ type: "done" });
        const afterReroll = await readChat();
        const rerolledReply2 = afterReroll.data.message.find((m: Message) => m.chatId === reply2.chatId)!;
        expect(rerolledReply2.candidates).toHaveLength(2);
        expect(rerolledReply2.candidates[0].generationInfo.context.memory.placement).toEqual({
            action: "reused",
            midTermIncluded: false,
        });
        expect(rerolledReply2.candidates[0].generationInfo.requestId).toBe(reply2.generationInfo.requestId);
        expect(rerolledReply2.generationInfo.context.memory.placement).toEqual({
            action: "rebuilt",
            reason: "longTerm_changed",
            midTermIncluded: false,
        });
        expect(rerolledReply2.generationInfo.requestId).not.toBe(reply2.generationInfo.requestId);

        // Simulated server restart (clearing in-memory placementStore) and post-reply writer receipt patch
        // preserve per-reply placement diagnostics, requestId, usage, AND the writer receipt together.
        placementStore.clear();
        const patchRes = await batch({
            chats: [
                {
                    characterId: chaId,
                    chatId,
                    baseRevision: afterReroll.revision,
                    ops: [
                        {
                            op: "setMessage",
                            message: {
                                ...rerolledReply2,
                                generationInfo: {
                                    ...rerolledReply2.generationInfo,
                                    memory: { state: "recorded", events: 1 },
                                },
                            },
                        },
                    ],
                },
            ],
        });
        expect(patchRes.status, JSON.stringify(patchRes.body)).toBe(200);
        const afterReceipt = await readChat();
        const patchedReply2 = afterReceipt.data.message.find((m: Message) => m.chatId === reply2.chatId)!;
        expect(patchedReply2.generationInfo.memory).toEqual({ state: "recorded", events: 1 });
        expect(patchedReply2.generationInfo.context.memory.placement).toEqual({
            action: "rebuilt",
            reason: "longTerm_changed",
            midTermIncluded: false,
        });
        expect(patchedReply2.generationInfo.usage.cacheReadTokens).toBe(80);
    });
});
