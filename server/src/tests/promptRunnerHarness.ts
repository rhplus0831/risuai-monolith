import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, expect, onTestFinished, vi } from "vitest";
import {
    type GenerationContext,
    type GenerationEvent,
    type GenerationTerminalEvent,
    NO_GENERATION_HOOKS,
} from "../../../shared/jobs.ts";
import type { ChangeFeed } from "../data/changeFeed.ts";
import * as tokenCounters from "../prompt/tokens.ts";
import * as resourceStores from "../data/resourceStore.ts";
import * as localModels from "../prompt/transformers.ts";
import { boundChatBatch } from "./promptResources.ts";
import { allowListenerOrigin, createSigner, createTestServer, json, sleep } from "./testSupport.ts";
import { UNHURRIED_CBS, UNHURRIED_SCRIPT_WORKERS } from "./unhurriedLimits.ts";

// Shared prompt runner setup on a real listening server with the default runner, real worker
// pool, production bindings, job channel, and a fake OpenAI-compatible provider (SSE and JSON).

export const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
export const SLOW = 60_000;

// Captured before any test fakes them: `JobOptions.realFallbackMs` must not follow a fake clock.
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

/** One request as the fake provider received it (`providerState.record`). `at` follows a faked `Date`. */
export type ProviderRecord = {
    seq: number;
    at: number;
    url: string;
    headers: http.IncomingHttpHeaders;
    body: any;
};
/**
 * A scripted answer: one JSON body, or whole SSE frames written at once (no timer, so no fake clock can hold it). An
 * `unfinished` stream sends no more and stays open until the job is stopped.
 */
export type ProviderAnswer = { status?: number; json?: unknown; sse?: readonly string[]; unfinished?: boolean };
/** A Claude Messages answer; without `usage` it reports a cache write and a cache read. */
export const claudeAnswer = (
    text: string,
    usage: Record<string, number> = {
        input_tokens: 5,
        output_tokens: 3,
        cache_creation_input_tokens: 128,
        cache_read_input_tokens: 64,
    },
): ProviderAnswer => ({
    json: { type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }], usage },
});

export function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

/**
 * Runs `cleanup` once: at the test's end even when it times out (its `finally` then never runs), or
 * earlier from that `finally`.
 */
export function cleanupOnce(cleanup: () => void): () => void {
    let done = false;
    const run = () => {
        if (done) return;
        done = true;
        cleanup();
    };
    onTestFinished(run);
    return run;
}

// The provider: `mode` picks the next answer; `onRequest` runs when a request arrives.
export const providerState: {
    mode: {
        chunks: string[];
        delayMs: number;
        status?: number;
        samples?: string[];
        /** The stream's socket is destroyed after this many chunks (a dropped connection). */
        breakAfterChunks?: number;
        /** Holds that break until the test releases it. */
        breakWhen?: Promise<void>;
        /** Holds this chunk and the stream end until the test releases them. */
        holdBeforeChunk?: { index: number; until: Promise<void> };
    };
    onRequest: (() => Promise<void>) | null;
    /** The text a non-streaming request (a translation's) gets instead of `mode.chunks` while set. */
    plainAnswer: ((body: any) => string) | null;
    /** Pushes every request to `requests` while true. */
    record: boolean;
    /** Answers a request in place of `mode`; undefined leaves it to `mode`. */
    respond: ((record: ProviderRecord) => ProviderAnswer | undefined) | null;
} = {
    mode: { chunks: ["Hel", "lo"], delayMs: 0 },
    onRequest: null,
    plainAnswer: null,
    record: false,
    respond: null,
};

/** Resolves once the current job's owner socket is open (set per job by `job()`). */
export let socketOpen: Promise<void> = Promise.resolve();
export const bodies: any[] = [];
/** Url, headers, body, time and sequence number of every request, while `providerState.record` is on. */
export const requests: ProviderRecord[] = [];
let requestSeq = 0;
const provider = http.createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const chunk of req) {
        parts.push(chunk as Buffer);
    }
    const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
    bodies.push(body);
    const record: ProviderRecord = {
        seq: ++requestSeq,
        at: Date.now(),
        url: req.url ?? "",
        headers: req.headers,
        body,
    };
    if (providerState.record) requests.push(record);
    // The owner socket of the job attaches after the create answered: wait for it, so every chunk is
    // observed as a `chunk` event (a chunk sent to no socket is folded into the attach's `accepted`).
    await socketOpen;
    if (providerState.onRequest) {
        await providerState.onRequest();
    }
    const scripted = providerState.respond?.(record);
    if (scripted) {
        res.writeHead(scripted.status ?? 200, {
            "content-type": scripted.sse ? "text/event-stream" : "application/json",
        });
        res.write(scripted.sse ? scripted.sse.join("") : JSON.stringify(scripted.json ?? {}));
        if (!scripted.unfinished) res.end();
        return;
    }
    // onRequest may choose this response; keep that choice fixed across subsequent chunk waits.
    const requestMode = providerState.mode;
    if (requestMode.status) {
        res.writeHead(requestMode.status, { "content-type": "application/json" });
        // An OpenAI error envelope: the message (never stored on the event) and the code.
        res.end(JSON.stringify({ error: { message: "upstream broke", code: "upstream_broke" } }));
        return;
    }
    if (!body.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        const content = providerState.plainAnswer ? providerState.plainAnswer(body) : requestMode.chunks.join("");
        res.end(
            JSON.stringify({
                choices: [content, ...(requestMode.samples ?? [])].map((text) => ({
                    message: { role: "assistant", content: text },
                })),
            }),
        );
        return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    let sent = 0;
    for (const [index, chunk] of requestMode.chunks.entries()) {
        if (requestMode.holdBeforeChunk?.index === index) {
            await requestMode.holdBeforeChunk.until;
        }
        if (res.destroyed) {
            return;
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`);
        await sleep(requestMode.delayMs);
        if (++sent === requestMode.breakAfterChunks) {
            await requestMode.breakWhen;
            res.destroy();
            return;
        }
    }
    res.write("data: [DONE]\n\n");
    res.end();
});

export let runnerStore: resourceStores.ResourceStore;
export let runnerTokens: tokenCounters.TokenCounter;
export let runnerFeed: ChangeFeed;
export let runnerStoreOptions: Parameters<typeof resourceStores.createResourceStore>[0];
export let rootDir = "";
export let server: ReturnType<typeof createTestServer>;
export let transformers: localModels.TransformersService;
let node: http.Server;
/** The fake provider's chat completions URL, which the seeded connection calls. */
export let providerUrl = "";
export let base = "";
export let epoch = "";
export let signer: Awaited<ReturnType<typeof createSigner>>;
export let presetId = "";
export let modelPresetId = "";
export let profileId = "";
export let personaId = "";

export async function api(
    url: string,
    init: RequestInit = {},
    request: (url: string, init: RequestInit) => Response | Promise<Response> = fetch,
) {
    const res = await request(`${base}${url}`, {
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
export const single = async (kind: string) => (await api(`/api/resources/${kind}/main`)).body;
export const batch = (body: unknown) => api("/api/resources/batch", { method: "POST", body: JSON.stringify(body) });

/** Run a prompt job directly through the registry without a tab attached, with job deadlines frozen. */
export async function runPromptJob(
    kind: "send" | "continue" | "reroll" | "preview",
    characterId: string,
    extra: Partial<GenerationContext> = {},
) {
    const jobs = server.context.generationJobs;
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
        const admission = jobs.create(
            {
                kind,
                clientId: "tab",
                context: {
                    characterId,
                    chatId: "k",
                    presetId,
                    modelPresetId,
                    personaId,
                    input: "",
                    chatRevision: runnerStore.chatRevision(characterId, "k")!,
                    ...extra,
                },
            },
            runnerStore.epoch(),
        );
        if (!admission.ok) throw new Error(JSON.stringify(admission));
        await vi.advanceTimersByTimeAsync(1);
        await jobs.drain();
        return jobs.status(admission.jobId, "tab")?.terminal;
    } finally {
        vi.useRealTimers();
    }
}

/** Patches a settings section (`providers`: streaming, `inlayErrorResponse`, `presetChain`; `memoryTranslateMedia`). */
export async function patchSection(kind: string, patch: Record<string, unknown>) {
    const current = await single(kind);
    const res = await batch({
        ops: [{ kind, id: "main", baseRevision: current.revision, data: { ...current.data, ...patch } }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
}
export const patchProviders = (patch: Record<string, unknown>) => patchSection("providers", patch);
/** Patches one prompt preset (`presets`), model preset (`modelPresets`), or model profile by id. */
export async function patchPreset(
    kind: "presets" | "modelPresets" | "modelProfiles",
    id: string,
    patch: Record<string, unknown>,
) {
    const current = await single(kind);
    const res = await batch({
        ops: [
            {
                kind,
                id: "main",
                baseRevision: current.revision,
                data: current.data.map((preset: any) => (preset.id === id ? { ...preset, ...patch } : preset)),
            },
        ],
    });
    expect(res.status).toBe(200);
}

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
};
export const v = (value: string) => ({ value, valueType: "value" });
export const ef = (type: string, fields: Record<string, unknown> = {}, indent = 0) => ({ type, indent, ...fields });
export const trig = (type: string, effect: unknown[]) => ({ comment: type, type, conditions: [], effect });
const editinputScript = (comment: string) => ({
    comment,
    in: "hi",
    out: "hello",
    type: "editinput",
    flag: "g",
    ableFlag: true,
});
/** A callback-free `editprocess` script for prompt assembly. */
const editprocessScript = {
    comment: "preset-process",
    in: "never-matches-a-message",
    out: "@@emo none",
    type: "editprocess",
    flag: "g",
    ableFlag: true,
};

let seeded = 0;
/** Single-token contents under the fixture's tik tokenizer; both exceed a zero lore budget. */
export const overBudgetLore = (key?: string) => ({
    loreSettings: { tokenBudget: 0 },
    globalLore: [
        { id: "keep", comment: "Keep", content: "@@keep_activate_after_match\nA", insertorder: 200 },
        { id: "dont", comment: "Dont", content: "@@dont_activate_after_match\nB", insertorder: 100 },
    ].map((entry) => ({
        ...entry,
        key: key ?? "",
        secondkey: "",
        mode: "normal",
        alwaysActive: key === undefined,
        selective: false,
    })),
});
export const rejectedLore = {
    budgetUsed: 0,
    budget: 0,
    rejectedCount: 2,
    rejectedTokens: 2,
    rejected: [
        { name: "Keep", tokens: 1 },
        { name: "Dont", tokens: 1 },
    ],
};

/** Freeze job deadlines; a non-streaming provider needs no timer to deliver its answer. */
export async function prepareLoreBudgetJob() {
    const providers = (await single("providers")).data;
    const previousMode = providerState.mode;
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    onTestFinished(async () => {
        await patchProviders(providers);
        providerState.mode = previousMode;
        vi.useRealTimers();
    });
    await patchProviders({ useStreaming: false, autoContinueChat: false, inlayErrorResponse: false, presetChain: "" });
    providerState.mode = { chunks: ["Reply."], delayMs: 0 };
}

/** A character (or a group of `members`) with one chat `k` holding `messages`. */
export async function seedCharacter(
    options: {
        name: string;
        type?: "character" | "group";
        members?: string[];
        messages?: Record<string, unknown>[];
        triggerscript?: unknown[];
        customscript?: unknown[];
        /** More fields of the chat (its translation settings). */
        chat?: Record<string, unknown>;
        /** More fields of the character or group (`customNotificationMessage`). */
        extra?: Record<string, unknown>;
    },
    write = batch,
) {
    const chaId = `send-${++seeded}`;
    const res = await write(
        boundChatBatch({
            chaId,
            binding: { presetId, modelPresetId, personaId },
            character: {
                ...BLANK_CHARACTER,
                chaId,
                name: options.name,
                type: options.type ?? "character",
                triggerscript: options.triggerscript ?? [],
                customscript: options.customscript ?? [],
                ...(options.type === "group"
                    ? {
                          characters: options.members,
                          characterTalks: options.members!.map(() => 1),
                          characterActive: options.members!.map(() => true),
                          orderByOrder: true,
                          firstMessage: "",
                          desc: "",
                      }
                    : {}),
                ...(options.extra ?? {}),
            },
            messages: options.messages ?? [],
            chat: options.chat,
        }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return chaId;
}
export const readChat = async (chaId: string) =>
    (
        await api("/api/resources/read", {
            method: "POST",
            body: JSON.stringify({ chats: [{ characterId: chaId, id: "k" }] }),
        })
    ).body.chats[0] as { revision: string; data: any };
export const texts = (chat: { data: any }) => chat.data.message.map((m: any) => `${m.role}:${m.data}`);
/** A plain client write of the message: 200 once the job's lock is released, 409 while it holds it. */
export async function clientSetText(chaId: string, messageId: string, text: string) {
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
export type JobOptions = {
    command?: import("../../../shared/jobs.ts").GenerationCommand;
    /** Hold the first prompt token count until attach can replay preparing. */
    observeStages?: boolean;
    streamedRows?: boolean;
    onEvent?: (event: GenerationEvent) => void;
    abortAfterChunks?: number;
    /** Runs at every `chunk` event the owner socket gets. */
    onChunk?: () => void;
    /** Answers a `callback` event (an edit hook): the answer message's fields. */
    answerCallback?: (event: any) => Record<string, unknown> | Promise<Record<string, unknown>>;
    /** Answers a `question` event (a confirmation) with the returned value. */
    answerQuestion?: (event: any) => unknown;
    hooks?: typeof NO_GENERATION_HOOKS;
    presetId?: string;
    /** Names this chat revision instead of reading the chat first (a chat in the trash). */
    chatRevision?: string;
    /** The fallback that ends the wait for a terminal runs on the real clock, after this long. */
    realFallbackMs?: number;
};
/** Creates a job and follows its owner socket to the terminal. */
export async function job(
    kind: string,
    chaId: string,
    extra: Record<string, unknown> = {},
    options: JobOptions = {},
): Promise<{ status: number; body: any; events: any[]; terminal: GenerationTerminalEvent | undefined }> {
    const chatRevision = options.chatRevision ?? (await readChat(chaId)).revision;
    // The provider waits for this job's owner socket: the gate is set before the job is admitted,
    // whose runner may reach the provider before the create's answer arrives here.
    let opened!: () => void;
    socketOpen = new Promise<void>((resolve) => {
        opened = resolve;
    });
    const ownerAttached = socketOpen;
    const count = runnerTokens.count.bind(runnerTokens);
    const countHold = options.observeStages
        ? vi.spyOn(runnerTokens, "count").mockImplementationOnce(async (...args) => {
              await ownerAttached;
              return count(...args);
          })
        : undefined;
    if (countHold) {
        onTestFinished(() => {
            opened();
            countHold.mockRestore();
        });
    }
    let socket: WebSocket | undefined;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    try {
        const create = (chatRevision: string) =>
            api("/api/generations", {
                method: "POST",
                body: JSON.stringify({
                    kind,
                    clientId: "tab",
                    ...(options.command ? { command: options.command } : {}),
                    ...(options.hooks ? { hooks: options.hooks } : {}),
                    context: {
                        characterId: chaId,
                        chatId: "k",
                        presetId: options.presetId ?? presetId,
                        modelPresetId,
                        personaId,
                        selectedPersonaId: personaId,
                        input: "",
                        chatRevision,
                        ...extra,
                    },
                }),
            });
        let created = await create(chatRevision);
        // Structured Memory can write the chat after the last reply, between the read and the create.
        if (created.body?.error === "stale" && options.chatRevision === undefined && !("chatRevision" in extra)) {
            created = await create((await readChat(chaId)).revision);
        }
        if (created.status !== 200) {
            return { ...created, events: [], terminal: undefined };
        }
        const jobId = created.body.jobId as string;
        const url =
            `${base.replace("http", "ws")}/api/generations/${jobId}/ws` +
            `?risu-auth=${encodeURIComponent(await signer.jwt())}&clientId=tab&attach=${++attach}` +
            (options.streamedRows ? "&rows=streamed&hydration=patch&proto=1" : "");
        const ws = new WebSocket(url);
        socket = ws;
        const events: any[] = [];
        let chunks = 0;
        // Every frame is observed from the open on: the handler is set before the provider is released.
        const ended = new Promise<void>((resolve, reject) => {
            fallback =
                options.realFallbackMs === undefined
                    ? setTimeout(resolve, 45_000)
                    : realSetTimeout(resolve, options.realFallbackMs);
            ws.onmessage = async (message) => {
                try {
                    const event = JSON.parse(String(message.data));
                    if (event.type === "ping") {
                        return;
                    }
                    events.push(event);
                    options.onEvent?.(event);
                    if (event.type === "chunk") {
                        options.onChunk?.();
                    }
                    if (event.type === "chunk" && ++chunks === options.abortAfterChunks) {
                        await api(`/api/generations/${jobId}?clientId=tab`, { method: "DELETE" });
                    }
                    if (event.type === "callback" && options.answerCallback) {
                        ws.send(
                            JSON.stringify({ type: "answer", id: event.id, ...(await options.answerCallback(event)) }),
                        );
                    }
                    if (event.type === "question" && options.answerQuestion) {
                        const value = options.answerQuestion(event);
                        ws.send(JSON.stringify({ type: "answer", id: event.id, outcome: "answered", value }));
                    }
                    if (event.type === "done" || event.type === "error") {
                        resolve();
                    }
                } catch (error) {
                    reject(error);
                }
            };
        });
        await new Promise<void>((resolve) => {
            ws.onopen = () => {
                opened();
                resolve();
            };
            ws.onerror = () => {
                opened();
                resolve();
            };
        });
        await ended;
        return {
            ...created,
            events,
            terminal: events.find((event) => event.type === "done" || event.type === "error"),
        };
    } finally {
        // Also on a failed create or a throw: the provider never waits on this job's gate forever.
        opened();
        (options.realFallbackMs === undefined ? clearTimeout : realClearTimeout)(fallback);
        socket?.close();
        countHold?.mockRestore();
    }
}
/**
 * The chunks' whole texts, rebuilt from the wire deltas: each chunk keeps `keep` units of the text its
 * generation held at `base` (the reply's `accepted` text at its seq, 0 by default, then the previous
 * chunk) and appends `text`. Each chunk's base must be the seq held before it.
 */
export function streamedTexts(events: any[]): { seq: number; text: string; messageId: string; generationId: string }[] {
    const held = new Map<string, { seq: number; text: string }>();
    const out: { seq: number; text: string; messageId: string; generationId: string }[] = [];
    for (const event of events) {
        if (event.type === "accepted" && event.messageId && event.generationId) {
            held.set(event.generationId, { seq: event.seq ?? 0, text: event.text });
        } else if (event.type === "chunk") {
            const before = held.get(event.generationId);
            expect(before, `chunk ${event.seq} without a held base`).toBeDefined();
            expect(event.base).toBe(before!.seq);
            expect(event.keep).toBeLessThanOrEqual(before!.text.length);
            const text = before!.text.slice(0, event.keep) + event.text;
            held.set(event.generationId, { seq: event.seq, text });
            out.push({ seq: event.seq, text, messageId: event.messageId, generationId: event.generationId });
        }
    }
    return out;
}
export const notices = (events: any[], kind: string) => events.filter((e) => e.type === "notice" && e.kind === kind);

beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", () => resolve()));
    allowListenerOrigin(provider);
    providerUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1/chat/completions`;
    rootDir = mkdtempSync(path.join(os.tmpdir(), "risu-prompt-runner-"));
    mkdirSync(path.join(rootDir, "dist"));
    writeFileSync(path.join(rootDir, "dist", "index.html"), "<!doctype html><html><head></head><body></body></html>");
    symlinkSync(path.join(REPO_ROOT, "public"), path.join(rootDir, "public"), "dir");
    cpSync(path.join(REPO_ROOT, "version.json"), path.join(rootDir, "version.json"));
    mkdirSync(path.join(rootDir, "save", "server"), { recursive: true });
    writeFileSync(path.join(rootDir, "save", "server", "password"), "pw");
    // An aborted job gets a ten-minute grace: no 5 s deadline races the runner's last write.
    // Capture the real service so a test can refuse local inference at the process boundary.
    const createdModels = vi.spyOn(localModels, "createTransformers");
    const createdStore = vi.spyOn(resourceStores, "createResourceStore");
    const createdCounter = vi.spyOn(tokenCounters, "createTokenCounter");
    try {
        server = createTestServer({
            rootDir,
            generationRandom: () => 0,
            generationAbortGraceMs: 10 * 60_000,
            scriptWorkerOptions: UNHURRIED_SCRIPT_WORKERS,
            cbsTimeLimits: UNHURRIED_CBS,
        });
        transformers = createdModels.mock.results[0].value;
        runnerStore = createdStore.mock.results[0].value;
        runnerStoreOptions = createdStore.mock.calls[0][0];
        runnerFeed = createdStore.mock.calls[0][0].feed!;
        runnerTokens = createdCounter.mock.results[0].value;
    } finally {
        createdModels.mockRestore();
        createdStore.mockRestore();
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
    const presets = await single("presets");
    const modelPresets = await single("modelPresets");
    const modelProfiles = await single("modelProfiles");
    const personas = await single("personas");
    presetId = presets.data[0].id;
    modelPresetId = modelPresets.data[0].id;
    profileId = modelProfiles.data[0].id;
    personaId = personas.data[0].id;
    // The selected model preset's main and sub slots use one profile: a reverse proxy to the fake
    // provider. The prompt presets: the selected one and `Alpha`, the presetChain pick.
    const common = {
        maxResponse: 100,
        jailbreakToggle: false,
    };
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
                        ...common,
                        mainPrompt: "Main {{char}}",
                        formatingOrder: ["main", "description", "chats", "lastChat"],
                        regex: [editinputScript("preset"), editprocessScript],
                    },
                    {
                        ...presets.data[0],
                        ...common,
                        id: "preset-alpha",
                        name: "Alpha",
                        mainPrompt: "Alpha {{char}}",
                        formatingOrder: ["main", "chats", "lastChat"],
                        regex: [],
                    },
                ],
            },
        ],
    });
    expect(seededPresets.status, JSON.stringify(seededPresets.body)).toBe(200);
    await patchProviders({ useStreaming: true });
}, SLOW);

/**
 * A restart: disposes the context (`server.close()` would delete the root), closes its listener, and boots a new
 * server over the same root. Reassigns `server`, `node`, `base`, the runner's stores and `epoch`; the signer, the
 * ids and the fake provider stay. A spy on a store factory must be installed again by the test before the call.
 */
export async function restartServer() {
    await server.context.dispose();
    node.closeAllConnections();
    await node[Symbol.asyncDispose]();
    const createdModels = vi.spyOn(localModels, "createTransformers");
    const createdStore = vi.spyOn(resourceStores, "createResourceStore");
    const createdCounter = vi.spyOn(tokenCounters, "createTokenCounter");
    try {
        server = createTestServer({
            rootDir,
            generationRandom: () => 0,
            generationAbortGraceMs: 10 * 60_000,
            scriptWorkerOptions: UNHURRIED_SCRIPT_WORKERS,
            cbsTimeLimits: UNHURRIED_CBS,
        });
        transformers = createdModels.mock.results[0].value;
        runnerStore = createdStore.mock.results[0].value;
        runnerStoreOptions = createdStore.mock.calls[0][0];
        runnerFeed = createdStore.mock.calls[0][0].feed!;
        runnerTokens = createdCounter.mock.results[0].value;
    } finally {
        createdModels.mockRestore();
        createdStore.mockRestore();
        createdCounter.mockRestore();
    }
    node = serve({ fetch: server.app.fetch, port: 0, hostname: "127.0.0.1" }) as http.Server;
    await new Promise<void>((resolve) => node.once("listening", () => resolve()));
    allowListenerOrigin(node);
    server.context.attachWebSocket(node);
    base = `http://127.0.0.1:${(node.address() as { port: number }).port}`;
    epoch = runnerStore.epoch();
}

afterAll(async () => {
    // Dispose the app first, then release every acquired resource even if setup or disposal failed.
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => {
        vi.restoreAllMocks();
    });
    if (rootDir) cleanup.defer(() => rmSync(rootDir, { recursive: true, force: true }));
    for (const listener of [provider, node]) {
        if (!listener?.listening) continue;
        cleanup.defer(() => {
            listener.closeAllConnections();
            return listener[Symbol.asyncDispose]();
        });
    }
    await server?.close();
});
