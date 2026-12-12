import { randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import webPush from "web-push";
import { afterAll, beforeAll, expect, vi } from "vitest";
import { type GenerationTerminalEvent, NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import { llmSecretSiblings, secretSpec } from "../../../shared/llmSecrets.ts";
import { SECTION_FIELDS } from "../../../shared/sections.ts";
import * as tokenCounters from "../prompt/tokens.ts";
import type { PushTransport } from "../push/pushService.ts";
import { allowListenerOrigin, createSigner, createTestServer, json, sleep, waitFor } from "./testSupport.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
export const SLOW = 60_000;

/** `paced`: each chunk is written once the owner holds the text so far, so no two chunks reach the server together. */
type Answer = { chunks: string[]; status?: number; paced?: boolean };
export const CHUNK_DELAY_MS = 20;

// The embedding server: the emotion documents get fixed vectors, every other text (the reply, the
// query) `[1, 0, 0]`, so the ranking is the dot product with the document's first component.
const EMBED_VECTORS: Record<string, number[]> = {
    "emotion:near": [1, 0, 0],
    "emotion:mid": [0.927, 0, 0],
    "emotion:far": [0, 0, 1],
};
export const PUSH_ENDPOINT = "https://fcm.googleapis.com/fcm/send/tail-browser";

/** The section homes of the settings used here (`shared/sections.ts`). */
const SECTION_OF: Record<string, string> = {
    useStreaming: "providers",
    autoContinueChat: "providers",
    autoContinueMinTokens: "providers",
    removeIncompleteResponse: "providers",
    igpPrompt: "providers",
    inlayErrorResponse: "providers",
    ttsAutoSpeech: "memoryTranslateMedia",
    emotionPrompt2: "memoryTranslateMedia",
    emotionProcesser: "memoryTranslateMedia",
    hypaModel: "memoryTranslateMedia",
    hypaCustomSettings: "secrets",
    notification: "ui",
};

/** The defaults restored after a settings override. */
export const DEFAULT_SETTINGS = {
    useStreaming: true,
    autoContinueChat: false,
    autoContinueMinTokens: 0,
    igpPrompt: "",
    inlayErrorResponse: false,
    ttsAutoSpeech: false,
    emotionProcesser: "submodel",
    notification: false,
};

const BLANK_CHARACTER = {
    exampleMessage: "",
    personality: "",
    scenario: "",
    bias: [],
    emotionImages: [],
    alternateGreetings: [],
    globalLore: [],
    systemPrompt: "",
    replaceGlobalNote: "",
    utilityBot: false,
    additionalAssets: [],
    viewScreen: "none",
    firstMessage: "Hi from {{char}}",
    desc: "Desc of {{char}}",
    lowLevelAccess: true,
    newGenData: { prompt: "", negative: "", instructions: "", emotionInstructions: "" },
};

export const regex = (comment: string, inText: string, out: string) => ({
    comment,
    in: inText,
    out,
    type: "editoutput",
    flag: "g",
    ableFlag: true,
});

type JobOptions = {
    /** Answers a `callback` event: the answer message's fields. */
    answerCallback?: (event: any) => Record<string, unknown> | Promise<Record<string, unknown>>;
    requestId?: string;
    /**
     * Closes the owner socket at the first event this matches (the tab went away): the job runs on
     * with no owner, and its end is read from its status instead. The provider answers only after
     * the close completed (`providerGate`) unless `answerBeforeClose` (a close the reply's own tail
     * brings about).
     */
    closeOn?: (event: any) => boolean;
    answerBeforeClose?: true;
    hooks?: typeof NO_GENERATION_HOOKS;
    /** `context.client.emotions`: the emotions the tab showed last, by character. */
    emotions?: Record<string, string[]>;
};

export const texts = (chat: { data: any }) => chat.data.message.map((m: any) => `${m.role}:${m.data}`);
export const notices = (events: any[], kind: string) => events.filter((e) => e.type === "notice" && e.kind === kind);
export const callbacks = (events: any[], name?: string) =>
    events.filter((e) => e.type === "callback" && (name === undefined || e.name === name));

/**
 * The chunks' whole texts, rebuilt from the wire deltas: a chunk keeps `keep` units of the text its
 * generation held at `base` (the reply's `accepted` text at its seq, 0 by default, then the previous
 * chunk's) and appends `text`; each chunk's base must be the seq held before it.
 */
export function streamedTexts(events: any[]): string[] {
    const held = new Map<string, { seq: number; text: string }>();
    const out: string[] = [];
    for (const event of events) {
        if (event.type === "accepted" && event.messageId && event.generationId) {
            held.set(event.generationId, { seq: event.seq ?? 0, text: event.text });
        } else if (event.type === "chunk") {
            const before = held.get(event.generationId);
            expect(before, `chunk ${event.seq} without a held base`).toBeDefined();
            expect(event.base).toBe(before!.seq);
            const text = before!.text.slice(0, event.keep) + event.text;
            held.set(event.generationId, { seq: event.seq, text });
            out.push(text);
        }
    }
    return out;
}

// Run the default reply runner and script workers against per-file HTTP and WebSocket fixtures.
export function createPromptTailHarness() {
    /** The provider serves one scripted answer per request, then uses the fallback when the queue is empty. */
    const providerState: { answers: Answer[]; fallback: Answer } = {
        answers: [],
        fallback: { chunks: ["Done."] },
    };
    /** Resolves once the current job's owner socket is open (set per job by `job()`). */
    let socketOpen: Promise<void> = Promise.resolve();
    /**
     * Resolves once the provider may answer: at once, or for a job whose owner leaves (`closeOn`) once
     * the socket's close handshake completed, so the server's end is no longer open (a callback sent
     * into it would count as delivered and hold the client's lane) when the tail's callbacks come.
     */
    let providerGate: Promise<void> = Promise.resolve();
    /** The current job's owner events (`job()`), and the waiters for a text the owner's chunks rebuild. */
    let ownerEvents: any[] = [];
    let ownerWaiters: { text: string; resolve: () => void }[] = [];
    const ownerHolds = (text: string) => streamedTexts(ownerEvents).includes(text);
    function ownerEventAdded() {
        ownerWaiters = ownerWaiters.filter((waiter) => !(ownerHolds(waiter.text) && (waiter.resolve(), true)));
    }
    const untilOwnerHolds = (text: string) =>
        ownerHolds(text) ? Promise.resolve() : new Promise<void>((resolve) => ownerWaiters.push({ text, resolve }));
    const bodies: any[] = [];
    const provider = http.createServer(async (req, res) => {
        const parts: Buffer[] = [];
        for await (const chunk of req) {
            parts.push(chunk as Buffer);
        }
        const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
        bodies.push(body);
        const answer = providerState.answers.shift() ?? providerState.fallback;
        // The owner socket attaches after the create answered: wait for it, so every chunk is a `chunk` event.
        await socketOpen;
        await providerGate;
        if (answer.status) {
            res.writeHead(answer.status, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "upstream broke" } }));
            return;
        }
        if (!body.stream) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: answer.chunks.join("") } }] }));
            return;
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        let sent = "";
        for (const chunk of answer.chunks) {
            if (res.destroyed) {
                return;
            }
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`);
            sent += chunk;
            if (answer.paced) {
                await untilOwnerHolds(sent);
            }
            await sleep(CHUNK_DELAY_MS);
        }
        res.write("data: [DONE]\n\n");
        res.end();
    });

    const embedder = http.createServer(async (req, res) => {
        const parts: Buffer[] = [];
        for await (const chunk of req) {
            parts.push(chunk as Buffer);
        }
        const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
        const input: string[] = Array.isArray(body.input) ? body.input : [body.input];
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: input.map((text) => ({ embedding: EMBED_VECTORS[text] ?? [1, 0, 0] })) }));
    });

    /** The Web Push deliveries: the fake transport records them instead of posting. */
    const pushes: { endpoint: string; payload: string }[] = [];
    const pushTransport: PushTransport = {
        sendNotification: (async (subscription: { endpoint: string }, payload: unknown) => {
            pushes.push({ endpoint: subscription.endpoint, payload: String(payload) });
            return { statusCode: 201, body: "", headers: {} };
        }) as unknown as PushTransport["sendNotification"],
    };

    let rootDir = "";
    let server: ReturnType<typeof createTestServer>;
    let node: http.Server;
    let base = "";
    let epoch = "";
    let signer: Awaited<ReturnType<typeof createSigner>>;
    let presetId = "";
    let modelPresetId = "";
    let personaId = "";
    let embedderUrl = "";
    let runnerTokens: tokenCounters.TokenCounter;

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

    /**
     * Patches settings fields by section in one batch. `secrets` is write-only: the batch carries
     * its readable fields only, and each credential leaf in the patch is then written through
     * `/api/secrets/<path>`.
     */
    async function patchSettings(fields: Record<string, unknown>) {
        const bySection = new Map<string, Record<string, unknown>>();
        for (const [key, value] of Object.entries(fields)) {
            const section = SECTION_OF[key];
            expect(section, `the setting ${key} has a known section`).toBeDefined();
            bySection.set(section, { ...(bySection.get(section) ?? {}), [key]: value });
        }
        const spec = secretSpec("secrets");
        const credentials: [string, unknown][] = [];
        const ops: unknown[] = [];
        for (const [section, patch] of bySection) {
            const current = await single(section);
            let data = { ...current.data, ...patch };
            if (section === "secrets") {
                for (const [field, value] of Object.entries(patch)) {
                    const leaf = spec.nested[field];
                    if (spec.flat.includes(field)) credentials.push([field, value]);
                    else if (leaf && value && typeof value === "object" && leaf in value) {
                        credentials.push([`${field}/${leaf}`, (value as Record<string, unknown>)[leaf]]);
                    }
                }
                data = llmSecretSiblings(data, SECTION_FIELDS.secrets, "secrets");
            }
            ops.push({ kind: section, id: "main", baseRevision: current.revision, data });
        }
        const res = await batch({ ops });
        expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
        for (const [secretPath, value] of credentials) {
            const current = await single("secrets");
            const put = await api(`/api/secrets/${secretPath}`, {
                method: "PUT",
                body: JSON.stringify({ value, baseRevision: current.revision }),
            });
            expect(put.status, `${secretPath}: ${JSON.stringify(put.body).slice(0, 300)}`).toBe(200);
        }
    }

    let seeded = 0;
    /** A character with one chat `k` holding `messages`. */
    async function seedCharacter(options: {
        name: string;
        messages?: Record<string, unknown>[];
        triggerscript?: unknown[];
        customscript?: unknown[];
        extra?: Record<string, unknown>;
    }) {
        const chaId = `tail-${++seeded}`;
        const res = await batch({
            ops: [
                {
                    kind: "characters",
                    id: chaId,
                    baseRevision: null,
                    data: {
                        ...BLANK_CHARACTER,
                        chaId,
                        name: options.name,
                        type: "character",
                        triggerscript: options.triggerscript ?? [],
                        customscript: options.customscript ?? [],
                        ...(options.extra ?? {}),
                    },
                },
            ],
            chats: [
                {
                    characterId: chaId,
                    chatId: "k",
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                id: "k",
                                name: "K",
                                fmIndex: -1,
                                // Bound to the ids the jobs send: a job runs on its chat's binding.
                                modelPresetId,
                                promptPresetId: presetId,
                                bindedPersona: personaId,
                                message: options.messages ?? [{ role: "user", data: "q", chatId: "u1" }],
                            },
                        },
                    ],
                },
            ],
        });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        return chaId;
    }
    const readChat = async (chaId: string) =>
        (
            await api("/api/resources/read", {
                method: "POST",
                body: JSON.stringify({ chats: [{ characterId: chaId, id: "k" }] }),
            })
        ).body.chats[0] as { revision: string; data: any };
    /** A plain client write of the message: 200 once the job's lock is released, 409 while it holds it. */
    async function clientSetText(chaId: string, messageId: string, text: string) {
        const chat = await readChat(chaId);
        const res = await batch({
            chats: [
                {
                    characterId: chaId,
                    chatId: "k",
                    baseRevision: chat.revision,
                    ops: [{ op: "setText", id: messageId, text }],
                },
            ],
        });
        return res.status;
    }

    let attach = 0;

    async function jobSocketUrl(jobId: string) {
        return `${base.replace("http", "ws")}/api/generations/${jobId}/ws?risu-auth=${encodeURIComponent(await signer.jwt())}`;
    }

    /** Creates a job and follows its owner socket to the terminal. */
    async function job(
        kind: string,
        chaId: string,
        extra: Record<string, unknown> = {},
        options: JobOptions = {},
    ): Promise<{ status: number; body: any; events: any[]; terminal: GenerationTerminalEvent | undefined }> {
        const chat = await readChat(chaId);
        // The gate and the event list are this job's before it is created: its provider request may come
        // before the create answers.
        let opened!: () => void;
        socketOpen = new Promise<void>((resolve) => {
            opened = resolve;
        });
        let releaseProvider = () => {};
        providerGate =
            options.closeOn && !options.answerBeforeClose
                ? new Promise<void>((resolve) => {
                      releaseProvider = resolve;
                  })
                : Promise.resolve();
        const events: any[] = [];
        ownerEvents = events;
        ownerWaiters = [];
        const created = await api("/api/generations", {
            method: "POST",
            body: JSON.stringify({
                kind,
                clientId: "tab",
                ...(options.requestId ? { requestId: options.requestId } : {}),
                hooks: options.hooks ?? NO_GENERATION_HOOKS,
                context: {
                    characterId: chaId,
                    chatId: "k",
                    presetId,
                    modelPresetId,
                    personaId,
                    selectedPersonaId: personaId,
                    input: "",
                    chatRevision: chat.revision,
                    client: {
                        viewport: { width: 800, height: 600 },
                        browserLanguage: "en",
                        ...(options.emotions ? { emotions: options.emotions } : {}),
                    },
                    ...extra,
                },
            }),
        });
        if (created.status !== 200) {
            opened();
            return { ...created, events: [], terminal: undefined };
        }
        const jobId = created.body.jobId as string;
        const url = `${await jobSocketUrl(jobId)}&clientId=tab&attach=${++attach}`;
        const ws = new WebSocket(url);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let closedEarly = false;
        const closed = new Promise<void>((resolve) => {
            ws.onclose = () => resolve();
        });
        const ended = new Promise<void>((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Timed out waiting for the job terminal")), 45_000);
            ws.onopen = opened;
            ws.onerror = () => reject(new Error("Job owner socket failed"));
            ws.onmessage = async (message) => {
                try {
                    const event = JSON.parse(String(message.data));
                    if (event.type === "ping") return;
                    events.push(event);
                    ownerEventAdded();
                    if (options.closeOn?.(event)) {
                        closedEarly = true;
                        resolve();
                        return;
                    }
                    if (event.type === "callback") {
                        const fields = (await options.answerCallback?.(event)) ?? { outcome: "answered", value: true };
                        if (ws.readyState === WebSocket.OPEN) {
                            ws.send(JSON.stringify({ type: "answer", id: event.id, ...fields }));
                        }
                    }
                    if (event.type === "done" || event.type === "error") resolve();
                } catch (error) {
                    reject(error);
                }
            };
        });
        try {
            await ended;
        } catch (error) {
            // A failed callback fixture must leave the shared tab free for the next test.
            const jobs = server.context.generationJobs;
            jobs.abort(jobId, "tab");
            for (const event of callbacks(events)) jobs.callbackDrained(jobId, "tab", event.id);
            await jobs.drain();
            throw error;
        } finally {
            clearTimeout(timer);
            opened();
            ws.close();
            await closed;
            releaseProvider();
        }
        if (closedEarly) {
            // No owner to receive the terminal: the status carries it once the job ended.
            let status: any = null;
            // Polled gently: the status route counts against the HTTP rate limit of the whole file.
            await waitFor(
                async () => {
                    status = (await api(`/api/generations/${jobId}?clientId=tab`)).body;
                    return status?.state === "ended";
                },
                45_000,
                250,
            );
            return { ...created, events, terminal: status?.terminal };
        }
        return {
            ...created,
            events,
            terminal: events.find((event) => event.type === "done" || event.type === "error"),
        };
    }

    async function startServer() {
        // The owner absence wait is short so a tail with no owner tab (`closeOn`) settles within a test;
        // every other job attaches its socket right after the create, long before the wait.
        const createdCounter = vi.spyOn(tokenCounters, "createTokenCounter");
        try {
            server = createTestServer({
                rootDir,
                generationRandom: () => 0,
                pushTransport,
                generationOwnerAbsentMs: 2_500,
            });
            runnerTokens = createdCounter.mock.results[0].value;
        } finally {
            createdCounter.mockRestore();
        }
        node = serve({ fetch: server.app.fetch, port: 0, hostname: "127.0.0.1" }) as http.Server;
        await new Promise<void>((resolve) => node.once("listening", () => resolve()));
        allowListenerOrigin(node);
        server.context.attachWebSocket(node);
        base = `http://127.0.0.1:${(node.address() as { port: number }).port}`;
        signer = await createSigner();
        await fetch(`${base}/api/login`, json({ password: "pw", publicKey: signer.publicJwk }));
        epoch = (
            (await (
                await fetch(`${base}/api/resources/ui`, { headers: { "risu-auth": await signer.jwt() } })
            ).json()) as any
        ).epoch;
    }

    async function stopServer() {
        await server.context.dispose();
        node.closeAllConnections();
        await new Promise<void>((resolve) => node.close(() => resolve()));
    }

    /** Gates the provider for a test that admits and follows a job through its own sockets. */
    function gateProvider(gate: Promise<void>) {
        socketOpen = Promise.resolve();
        providerGate = gate;
    }

    beforeAll(async () => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
        await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", () => resolve()));
        allowListenerOrigin(provider);
        await new Promise<void>((resolve) => embedder.listen(0, "127.0.0.1", () => resolve()));
        allowListenerOrigin(embedder);
        const providerUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1/chat/completions`;
        embedderUrl = `http://127.0.0.1:${(embedder.address() as { port: number }).port}/v1/embeddings`;
        rootDir = mkdtempSync(path.join(os.tmpdir(), "risu-prompt-tail-"));
        mkdirSync(path.join(rootDir, "dist"));
        writeFileSync(
            path.join(rootDir, "dist", "index.html"),
            "<!doctype html><html><head></head><body></body></html>",
        );
        symlinkSync(path.join(REPO_ROOT, "public"), path.join(rootDir, "public"), "dir");
        cpSync(path.join(REPO_ROOT, "version.json"), path.join(rootDir, "version.json"));
        mkdirSync(path.join(rootDir, "save", "server"), { recursive: true });
        writeFileSync(path.join(rootDir, "save", "server", "password"), "pw");
        // A stored image inlay the `generateImage` callback can answer with.
        mkdirSync(path.join(rootDir, "save", "assets"), { recursive: true });
        writeFileSync(path.join(rootDir, "save", "assets", "inlay_cat.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await startServer();
        const presets = await single("presets");
        const modelPresets = await single("modelPresets");
        const modelProfiles = await single("modelProfiles");
        const personas = await single("personas");
        presetId = presets.data[0].id;
        modelPresetId = modelPresets.data[0].id;
        personaId = personas.data[0].id;
        // The selected model preset's main and sub slots use one profile: a reverse proxy to the fake
        // provider; the selected prompt preset holds the prompt.
        const profileId = modelProfiles.data[0].id;
        const seededPresets = await batch({
            ops: [
                {
                    kind: "modelProfiles",
                    id: "main",
                    baseRevision: modelProfiles.revision,
                    data: [
                        {
                            ...modelProfiles.data[0],
                            modelId: "reverse_proxy",
                            maxContext: 4000,
                            forceReplaceUrl: providerUrl,
                            customProxyRequestModel: "m",
                            customTokenizer: "tik",
                        },
                    ],
                },
                {
                    kind: "modelPresets",
                    id: "main",
                    baseRevision: modelPresets.revision,
                    data: [{ ...modelPresets.data[0], mainSlot: { profileId }, subSlot: { profileId } }],
                },
                {
                    kind: "presets",
                    id: "main",
                    baseRevision: presets.revision,
                    data: [
                        {
                            ...presets.data[0],
                            maxResponse: 100,
                            jailbreakToggle: false,
                            mainPrompt: "Main {{char}}",
                            formatingOrder: ["main", "description", "chats", "lastChat"],
                            regex: [],
                        },
                    ],
                },
            ],
        });
        expect(seededPresets.status, JSON.stringify(seededPresets.body)).toBe(200);
        const inlay = await batch({
            ops: [
                {
                    kind: "inlays",
                    id: "inlay-cat",
                    baseRevision: null,
                    data: { name: "cat", ext: "png", type: "image", asset: "assets/inlay_cat.png" },
                },
            ],
        });
        expect(inlay.status, JSON.stringify(inlay.body)).toBe(200);
        await patchSettings({
            ...DEFAULT_SETTINGS,
            hypaModel: "custom",
            hypaCustomSettings: { url: embedderUrl, key: "embed-key", model: "emb" },
        });
    }, SLOW);

    afterAll(async () => {
        await server?.close();
        node?.closeAllConnections();
        await new Promise((resolve) => node?.close(resolve));
        provider.closeAllConnections();
        provider.close();
        embedder.closeAllConnections();
        embedder.close();
        rmSync(rootDir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    /** Runs `body` with the settings on, then restores the defaults and the provider queue. */
    async function withSettings(fields: Record<string, unknown>, body: () => Promise<void>) {
        await patchSettings(fields);
        try {
            await body();
        } finally {
            const reset: Record<string, unknown> = {};
            for (const key of Object.keys(fields)) {
                reset[key] = DEFAULT_SETTINGS[key as keyof typeof DEFAULT_SETTINGS];
            }
            await patchSettings(reset);
            providerState.answers = [];
            providerState.fallback = { chunks: ["Done."] };
        }
    }

    async function subscribePush() {
        const registered = await api("/api/push/subscription", {
            method: "PUT",
            body: JSON.stringify({
                subscription: {
                    endpoint: PUSH_ENDPOINT,
                    expirationTime: null,
                    keys: {
                        p256dh: webPush.generateVAPIDKeys().publicKey,
                        auth: randomBytes(16).toString("base64url"),
                    },
                },
            }),
        });
        expect(registered.status).toBe(204);
    }

    return {
        api,
        batch,
        bodies,
        clientSetText,
        gateProvider,
        job,
        jobSocketUrl,
        patchSettings,
        providerState,
        pushes,
        readChat,
        seedCharacter,
        single,
        startServer,
        stopServer,
        subscribePush,
        withSettings,
        get bindings() {
            return { presetId, modelPresetId, personaId };
        },
        get generationJobs() {
            return server.context.generationJobs;
        },
        get ownerEvents() {
            return ownerEvents;
        },
        get runnerTokens() {
            return runnerTokens;
        },
    };
}
