import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { afterAll, afterEach, beforeAll, beforeEach, expect, onTestFinished, vi } from "vitest";
import {
    type GenerationTerminalEvent,
    type StructuredMemoryTaskInput,
    type MemoryTaskRecordAnswer,
    type MemoryChatRef,
    type MemoryTaskInput,
    type MemoryTaskService,
    type MemoryTaskStatus,
    NO_GENERATION_HOOKS,
} from "../../../shared/jobs.ts";
import { LLMFlags, LLMFormat, type LLMModel, LLMProvider, LLMTokenizer } from "../../../shared/llm.ts";
import { llmSecretSiblings, secretSpec } from "../../../shared/llmSecrets.ts";
import { SECTION_FIELDS } from "../../../shared/sections.ts";
import { allowListenerOrigin, createSigner, createTestServer, json } from "./testSupport.ts";
import type { Message } from "../../../shared/database.ts";
import * as localModels from "../prompt/transformers.ts";
import { UNHURRIED_CBS, UNHURRIED_HYPAV3_SEPARATOR, UNHURRIED_SCRIPT_WORKERS } from "./unhurriedLimits.ts";

// Memory on the server, end to end. A send (and a preview) as a server job on a real listening
// server with the default runner, the production memory services, the vector cache file, a mock chat
// provider (summaries answered to the non-streamed `memory` requests, the reply streamed) and a mock
// embedding server (`hypaModel: "custom"`); no local model.

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
export const SLOW = 60_000;
export const EMBED_KEY = 'emb-KEY"quoted&url=1 x';

// The chat provider: a non-streamed request is a summary (the `memory` requests stream nothing),
// answered from `state.summaries` in order; a streamed one is the main request.
type Upstream = { body: any; summary: boolean; chatAtRequest?: any };
export const upstream: Upstream[] = [];
export const state = {
    summaries: [] as (string | { fail: string } | { content: string; reasoning_content: string })[],
    summaryIndex: 0,
    /** Awaited before a summary is answered (a delayed summary). */
    holdSummary: null as null | (() => Promise<void>),
    mainStatus: 0,
    /** Called when the main request arrives (reads the stored chat at that moment). */
    onMain: null as null | (() => Promise<unknown>),
    /** The main replies' texts, in order (`Main reply.` once they run out). */
    mainTexts: null as null | string[],
    embedMode: "ok" as "ok" | "leak",
    holdEmbedding: null as null | (() => Promise<void>),
};
const provider = http.createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const chunk of req) {
        parts.push(chunk as Buffer);
    }
    const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
    const summary = body.stream !== true;
    const entry: Upstream = { body, summary };
    upstream.push(entry);
    if (summary) {
        if (state.holdSummary) {
            await state.holdSummary();
        }
        const answer =
            state.summaries[state.summaryIndex++] ??
            `Summary ${state.summaryIndex}: events happened.\n\nPart two of ${state.summaryIndex}.`;
        if (typeof answer !== "string" && "fail" in answer) {
            // A failure stays: the request layer retries a failed request, and every retry must fail too.
            state.summaryIndex--;
            res.writeHead(500, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: answer.fail } }));
            return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        const message = typeof answer === "string" ? { content: answer } : answer;
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] }));
        return;
    }
    if (state.onMain) {
        entry.chatAtRequest = await state.onMain();
    }
    if (state.mainStatus) {
        res.writeHead(state.mainStatus, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "main provider broke" } }));
        return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const mainText = state.mainTexts?.shift() ?? "Main reply.";
    for (const chunk of [mainText.slice(0, 5), mainText.slice(5)]) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`);
    }
    res.write("data: [DONE]\n\n");
    res.end();
});

// The embedding server: a deterministic vector per text; a few named texts rank against `[1, 0]`.
export const embedCalls: { input: string[]; auth?: string; model?: string }[] = [];
// Every other text gets `[1, x, y]` normalized with `x, y < 1`, so against it the named texts rank
// near, mid, low, far whatever the query.
const NAMED: Record<string, number[]> = { near: [0.9, 0.1, 0], mid: [0.5, 0.5, 0], low: [0.2, 0.8, 0], far: [0, 1, 0] };
const vectorOf = (text: string): number[] => {
    if (NAMED[text]) {
        return NAMED[text];
    }
    let h = 11;
    for (let i = 0; i < text.length; i++) {
        h = (h * 31 + text.charCodeAt(i)) % 100003;
    }
    const v = [1, (h % 97) / 97, ((h >> 3) % 89) / 89];
    const norm = Math.hypot(...v);
    return v.map((x) => x / norm);
};
const embedder = http.createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const chunk of req) {
        parts.push(chunk as Buffer);
    }
    const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
    const input: string[] = Array.isArray(body.input) ? body.input : [body.input];
    embedCalls.push({ input, auth: req.headers.authorization, model: body.model });
    await state.holdEmbedding?.();
    if (state.embedMode === "leak") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(
            JSON.stringify({
                error: `bad key ${req.headers.authorization} / ${JSON.stringify(EMBED_KEY).slice(1, -1)} / ${encodeURIComponent(EMBED_KEY)}`,
            }),
        );
        return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: input.map((text) => ({ embedding: vectorOf(text) })) }));
});

/** A listening test server with its own save directory, settings, and login. */
export type Stack = {
    rootDir: string;
    server: ReturnType<typeof createTestServer>;
    node: http.Server;
    base: string;
    epoch: string;
    signer: Awaited<ReturnType<typeof createSigner>>;
    presetId: string;
    modelPresetId: string;
    profileId: string;
    personaId: string;
};
// The stack the helpers below talk to (`use`).
export let rootDir = "";
export let server: ReturnType<typeof createTestServer>;
let node: http.Server;
export let base = "";
export let epoch = "";
export let signer: Awaited<ReturnType<typeof createSigner>>;
export let presetId = "";
export let modelPresetId = "";
export let profileId = "";
export let personaId = "";
export let providerUrl = "";
let embedderUrl = "";
export const logged: string[] = [];

export function use(stack: Stack) {
    ({ rootDir, server, node, base, epoch, signer, presetId, modelPresetId, profileId, personaId } = stack);
}

export async function api(url: string, init: RequestInit = {}) {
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
export const single = async (kind: string) => (await api(`/api/resources/${kind}/main`)).body;
export const batch = (body: unknown) => api("/api/resources/batch", { method: "POST", body: JSON.stringify(body) });

/** The section homes of the settings used here. */
const SECTION_OF: Record<string, string> = {
    memoryAlgorithmType: "ui",
    hypaV3: "memoryTranslateMedia",
    hypav2: "memoryTranslateMedia",
    hanuraiEnable: "memoryTranslateMedia",
    hypaMemory: "memoryTranslateMedia",
    supaModelType: "memoryTranslateMedia",
    hypaModel: "memoryTranslateMedia",
    hypaAllocatedTokens: "memoryTranslateMedia",
    hypaChunkSize: "memoryTranslateMedia",
    hanuraiTokens: "memoryTranslateMedia",
    hanuraiSplit: "memoryTranslateMedia",
    hypaCustomSettings: "secrets",
    useStreaming: "providers",
    inlayErrorResponse: "providers",
    autoContinueChat: "providers",
    requestHistoryContent: "providers",
};
/**
 * Patches settings fields by section in one batch. `secrets` is write-only: the batch carries its
 * readable fields only, and each credential leaf in the patch is then written through
 * `/api/secrets/<path>`.
 */
export async function patchSettings(fields: Record<string, unknown>) {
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
    for (const [path, value] of credentials) {
        const current = await single("secrets");
        const put = await api(`/api/secrets/${path}`, {
            method: "PUT",
            body: JSON.stringify({ value, baseRevision: current.revision }),
        });
        expect(put.status, `${path}: ${JSON.stringify(put.body).slice(0, 300)}`).toBe(200);
    }
}
/** Patches the selected prompt preset (`presets`), model preset (`modelPresets`), or its profile. */
export async function patchPreset(kind: "presets" | "modelPresets" | "modelProfiles", patch: Record<string, unknown>) {
    const current = await single(kind);
    const target = kind === "presets" ? presetId : kind === "modelPresets" ? modelPresetId : profileId;
    const res = await batch({
        ops: [
            {
                kind,
                id: "main",
                baseRevision: current.revision,
                data: current.data.map((preset: any) => (preset.id === target ? { ...preset, ...patch } : preset)),
            },
        ],
    });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
}
/** Install a connection without changing either of the model preset's slots. */
export async function installChatMemoryConnection() {
    const current = await single("modelProfiles");
    const main = current.data.find((profile: { id: string }) => profile.id === profileId);
    const result = await batch({
        ops: [
            {
                kind: "modelProfiles",
                id: "main",
                baseRevision: current.revision,
                data: [
                    ...current.data.filter((profile: { id: string }) => profile.id !== "chat-memory"),
                    { ...main, id: "chat-memory", name: "Chat memory", customProxyRequestModel: "chat-memory-model" },
                ],
            },
        ],
    });
    expect(result.status).toBe(200);
}

/** Patches the selected HypaV3 preset's settings. */
export async function patchHypaV3(settings: Record<string, unknown>) {
    const current = await single("hypaV3Presets");
    const data = current.data as { items: { id: string; settings: Record<string, unknown> }[]; selectedId: string };
    const res = await batch({
        ops: [
            {
                kind: "hypaV3Presets",
                id: "main",
                baseRevision: current.revision,
                data: {
                    ...data,
                    items: data.items.map((item) =>
                        item.id === data.selectedId ? { ...item, settings: { ...item.settings, ...settings } } : item,
                    ),
                },
            },
        ],
    });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
}
export const defaultMemorySettings = {
    hypaV3: false,
    hypav2: false,
    hanuraiEnable: false,
    hypaMemory: false,
    supaModelType: "none",
    hypaModel: "custom",
    inlayErrorResponse: false,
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
    firstMessage: "Greetings.",
    desc: "Desc of {{char}}.",
    lowLevelAccess: false,
    supaMemory: true,
};
export const longText = (i: number) =>
    `Message number ${i}: ` +
    `the party walked through the ${["forest", "desert", "city", "cave"][i % 4]} and talked at length about item ${i}. `.repeat(
        3,
    );

export function candidateReply(): Message {
    return {
        chatId: "a2",
        role: "char",
        data: "Selected reply: the beacon shines blue.",
        candidates: [
            { id: "discarded", data: "Discarded reply: the beacon shines red." },
            { id: "selected", data: "Selected reply: the beacon shines blue." },
            { id: "unused", data: "Unused reply: the beacon shines green." },
        ],
        selected: 1,
        candidatesRevision: 4,
        scriptstateCheckpoint: { before: null, after: { beacon: "blue" } },
    };
}

let seeded = 0;
/** A character with memory on and a chat `k` of `count` long messages (`m0..`), or the given messages. */
export async function seedCharacter(
    options: { count?: number; messages?: Record<string, unknown>[]; extra?: Record<string, unknown> } = {},
) {
    const chaId = `mem-${++seeded}`;
    const messages =
        options.messages ??
        Array.from({ length: options.count ?? 24 }, (_, i) => ({
            role: i % 2 === 0 ? "user" : "char",
            data: longText(i),
            chatId: `m${i}`,
            ...(i % 2 === 1 ? { saying: chaId } : {}),
        }));
    const res = await batch({
        ops: [
            {
                kind: "characters",
                id: chaId,
                baseRevision: null,
                data: {
                    ...BLANK_CHARACTER,
                    chaId,
                    name: "Mira",
                    type: "character",
                    triggerscript: [],
                    customscript: [],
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
                        // Bound to the ids the jobs send: a job runs on its chat's binding.
                        chat: {
                            id: "k",
                            name: "K",
                            fmIndex: -1,
                            modelPresetId,
                            promptPresetId: presetId,
                            bindedPersona: personaId,
                            message: messages,
                        },
                    },
                ],
            },
        ],
    });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    return chaId;
}
export const readChat = async (chaId: string, chatId = "k") =>
    (
        await api("/api/resources/read", {
            method: "POST",
            body: JSON.stringify({ chats: [{ characterId: chaId, id: chatId }] }),
        })
    ).body.chats[0] as { revision: string; data: any };
export const readCharacter = async (chaId: string) =>
    (await api(`/api/resources/characters/${chaId}`)).body as { revision: string; data: any };
/** A plain client write of the owner record (another tab's toggle). */
export async function patchCharacter(chaId: string, patch: Record<string, unknown>) {
    const current = await readCharacter(chaId);
    const res = await batch({
        ops: [{ kind: "characters", id: chaId, baseRevision: current.revision, data: { ...current.data, ...patch } }],
    });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
}
export async function setChatMeta(chaId: string, set: Record<string, unknown>) {
    const chat = await readChat(chaId);
    const res = await batch({
        chats: [{ characterId: chaId, chatId: "k", baseRevision: chat.revision, ops: [{ op: "meta", set }] }],
    });
    expect(res.status).toBe(200);
}

let attach = 0;
export let currentJobId = "";
/** An `answer` that sends nothing back (the question stays open). */
export const NO_ANSWER = Symbol("no answer");
/**
 * Creates a job and follows its owner socket to the terminal. `extra.chatId` runs it on another
 * chat of the character; `answer` answers each `question` event with its value (`NO_ANSWER`: none);
 * `hooks` are the job's plugin hooks and `answerCallback` answers each `callback` event with the
 * answer message's fields.
 */
export async function job(
    kind: string,
    chaId: string,
    extra: Record<string, unknown> = {},
    options: {
        command?: Record<string, unknown>;
        observeStages?: boolean;
        onEvent?: (event: any) => void | Promise<void>;
        answer?: (event: any) => unknown | Promise<unknown>;
        hooks?: Record<string, unknown>;
        answerCallback?: (event: any) => Record<string, unknown> | Promise<Record<string, unknown>>;
    } = {},
): Promise<{ status: number; body: any; events: any[]; terminal: GenerationTerminalEvent | undefined }> {
    const chat = await readChat(chaId, (extra.chatId as string | undefined) ?? "k");
    let opened!: () => void;
    const ownerAttached = new Promise<void>((resolve) => {
        opened = resolve;
    });
    const { scriptWorkers: workers, generationJobs } = server.context;
    const runScripts = workers.runScripts.bind(workers);
    // When observing stages, the fixture's input regex reaches this worker while preparing, before
    // assembly can enter memory. Attach then replays preparing and sees later stages live.
    const workerHold = options.observeStages
        ? vi.spyOn(workers, "runScripts").mockImplementationOnce(async (...args) => {
              await ownerAttached;
              return runScripts(...args);
          })
        : undefined;
    if (workerHold) {
        onTestFinished(() => {
            opened();
            workerHold.mockRestore();
        });
    }
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let jobId: string | undefined;
    const events: any[] = [];
    try {
        const created = await api("/api/generations", {
            method: "POST",
            body: JSON.stringify({
                kind,
                clientId: "tab",
                ...(options.command ? { command: options.command } : {}),
                ...(options.hooks ? { hooks: options.hooks } : {}),
                context: {
                    characterId: chaId,
                    chatId: "k",
                    presetId,
                    modelPresetId,
                    personaId,
                    selectedPersonaId: personaId,
                    input: "",
                    chatRevision: chat.revision,
                    ...extra,
                },
            }),
        });
        if (created.status !== 200) {
            return { ...created, events: [], terminal: undefined };
        }
        jobId = created.body.jobId as string;
        currentJobId = jobId;
        const url =
            `${base.replace("http", "ws")}/api/generations/${jobId}/ws` +
            `?risu-auth=${encodeURIComponent(await signer.jwt())}&clientId=tab&attach=${++attach}`;
        const ws = new WebSocket(url);
        socket = ws;
        const terminal = await new Promise<GenerationTerminalEvent>((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Timed out waiting for the generation terminal")), 55_000);
            ws.onopen = opened;
            ws.onerror = () => reject(new Error("Generation owner socket failed"));
            ws.onclose = () => reject(new Error("Generation owner socket closed before the terminal"));
            // Process frames in order so a terminal cannot hide an earlier callback rejection.
            let received = Promise.resolve();
            ws.onmessage = (message) => {
                received = received.then(async () => {
                    const event = JSON.parse(String(message.data));
                    if (event.type === "ping") return;
                    events.push(event);
                    await options.onEvent?.(event);
                    if (event.type === "done" || event.type === "error") {
                        resolve(event);
                    } else if (event.type === "question" && options.answer) {
                        const value = await options.answer(event);
                        if (value !== NO_ANSWER) {
                            ws.send(JSON.stringify({ type: "answer", id: event.id, outcome: "answered", value }));
                        }
                    } else if (event.type === "callback" && options.answerCallback) {
                        const answer = await options.answerCallback(event);
                        ws.send(JSON.stringify({ type: "answer", id: event.id, ...answer }));
                    }
                });
                void received.catch(reject);
            };
        });
        return { ...created, events, terminal };
    } catch (error) {
        // Cancel unanswered requests and free the tab's callback lane even under a frozen clock.
        if (jobId) {
            generationJobs.abort(jobId, "tab");
            for (const event of events) {
                if (event.type === "callback") generationJobs.callbackDrained(jobId, "tab", event.id);
            }
        }
        throw error;
    } finally {
        clearTimeout(timer);
        opened();
        workerHold?.mockRestore();
        socket?.close();
    }
}
export const summaries = () => upstream.filter((entry) => entry.summary);
export const mains = () => upstream.filter((entry) => !entry.summary);
export const questions = (events: any[]) => events.filter((event) => event.type === "question");
export const memoryCard = (messages: any[]) =>
    messages.find((m) => typeof m.content === "string" && m.content.includes("<Past Events Summary>"));

/**
 * Starts a stack, makes it the helpers' target, and gives it the settings every test here starts
 * from: the main and sub slots on one reverse-proxy profile to the fake provider, a 900-token
 * context, the fake embedding server, memory off.
 */
export async function startStack(options: { memoryTasks?: "disabled" | MemoryTaskService } = {}): Promise<Stack> {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-memory-jobs-"));
    mkdirSync(path.join(dir, "dist"));
    writeFileSync(path.join(dir, "dist", "index.html"), "<!doctype html><html><head></head><body></body></html>");
    symlinkSync(path.join(REPO_ROOT, "public"), path.join(dir, "public"), "dir");
    cpSync(path.join(REPO_ROOT, "version.json"), path.join(dir, "version.json"));
    mkdirSync(path.join(dir, "save", "server"), { recursive: true });
    writeFileSync(path.join(dir, "save", "server", "password"), "pw");
    const started = createTestServer({
        rootDir: dir,
        generationRandom: () => 0.5,
        scriptWorkerOptions: UNHURRIED_SCRIPT_WORKERS,
        cbsTimeLimits: UNHURRIED_CBS,
        generationHypaV3SeparatorLimits: UNHURRIED_HYPAV3_SEPARATOR,
        ...(options.memoryTasks ? { memoryTasks: options.memoryTasks } : {}),
    });
    const listening = serve({ fetch: started.app.fetch, port: 0, hostname: "127.0.0.1" }) as http.Server;
    await new Promise<void>((resolve) => listening.once("listening", () => resolve()));
    allowListenerOrigin(listening);
    started.context.attachWebSocket(listening);
    const url = `http://127.0.0.1:${(listening.address() as { port: number }).port}`;
    const signing = await createSigner();
    await fetch(`${url}/api/login`, json({ password: "pw", publicKey: signing.publicJwk }));
    const stack: Stack = {
        rootDir: dir,
        server: started,
        node: listening,
        base: url,
        signer: signing,
        epoch: (
            (await (
                await fetch(`${url}/api/resources/ui`, { headers: { "risu-auth": await signing.jwt() } })
            ).json()) as any
        ).epoch,
        presetId: "",
        modelPresetId: "",
        profileId: "",
        personaId: "",
    };
    use(stack);
    stack.presetId = presetId = (await single("presets")).data[0].id;
    stack.modelPresetId = modelPresetId = (await single("modelPresets")).data[0].id;
    stack.profileId = profileId = (await single("modelProfiles")).data[0].id;
    stack.personaId = personaId = (await single("personas")).data[0].id;
    // The main and sub slots use one profile: a reverse proxy to the fake provider.
    await patchPreset("modelProfiles", {
        modelId: "reverse_proxy",
        maxContext: 900,
        forceReplaceUrl: providerUrl,
        customProxyRequestModel: "m",
        customTokenizer: "tik",
    });
    await patchPreset("modelPresets", { mainSlot: { profileId }, subSlot: { profileId } });
    await patchPreset("presets", {
        maxResponse: 100,
        mainPrompt: "Main prompt.",
        formatingOrder: ["main", "description", "chats", "lastChat"],
        jailbreakToggle: false,
    });
    await patchSettings({
        useStreaming: true,
        ...defaultMemorySettings,
        hypaCustomSettings: { url: embedderUrl, key: EMBED_KEY, model: "emb-model" },
    });
    // The chats here are sized for the ratio defaults (a fifth of the context for memory, background
    // summaries above 85% of it); the seeded preset is in token mode.
    await patchHypaV3({ budgetMode: "ratio" });
    return stack;
}

export async function closeStack(stack: Stack) {
    await stack.server.close();
    stack.node.closeAllConnections();
    await new Promise((resolve) => stack.node.close(resolve));
    rmSync(stack.rootDir, { recursive: true, force: true });
}

/** The stack without a memory task service: every HypaV3 step summarizes inside the job. */
export let blockingStack: Stack;

export function registerMemoryJobsHooks() {
    beforeAll(async () => {
        const record = (...args: unknown[]) =>
            logged.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
        vi.spyOn(console, "log").mockImplementation(record);
        vi.spyOn(console, "error").mockImplementation(record);
        vi.spyOn(console, "warn").mockImplementation(record);
        await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", () => resolve()));
        allowListenerOrigin(provider);
        await new Promise<void>((resolve) => embedder.listen(0, "127.0.0.1", () => resolve()));
        allowListenerOrigin(embedder);
        providerUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1/chat/completions`;
        embedderUrl = `http://127.0.0.1:${(embedder.address() as { port: number }).port}/v1`;
        blockingStack = await startStack({ memoryTasks: "disabled" });
    }, SLOW);

    afterAll(async () => {
        await closeStack(blockingStack);
        provider.closeAllConnections();
        provider.close();
        embedder.closeAllConnections();
        embedder.close();
        vi.restoreAllMocks();
    });

    afterEach(async () => {
        upstream.length = 0;
        embedCalls.length = 0;
        logged.length = 0;
        state.summaries = [];
        state.summaryIndex = 0;
        state.holdSummary = null;
        state.mainStatus = 0;
        state.onMain = null;
        state.mainTexts = null;
        state.embedMode = "ok";
        state.holdEmbedding = null;
        await patchSettings(defaultMemorySettings);
    });
}

// The service is a fake: hand-offs and leases recorded, the status and `pendingManual` set by the test.
export function createFakeMemoryTasks() {
    const records: { input: StructuredMemoryTaskInput; options: { through?: string } }[] = [];
    let recordAnswer: MemoryTaskRecordAnswer = { outcome: "refused", reason: "shuttingDown" };
    const handOffs: MemoryTaskInput[] = [];
    const leases: { chatRef: MemoryChatRef; ownerId: string; released: boolean }[] = [];
    let status: MemoryTaskStatus | null = null;
    let manual = false;
    const service = {
        handOff(input: MemoryTaskInput) {
            handOffs.push(input);
        },
        status() {
            return status;
        },
        acquireSummaryWriter(chatRef: MemoryChatRef, ownerId: string) {
            const lease = { chatRef, ownerId, released: false };
            leases.push(lease);
            return Promise.resolve({
                release: () => {
                    lease.released = true;
                },
            });
        },
        pendingManual() {
            return manual;
        },
        record(input: StructuredMemoryTaskInput, options: { through?: string } = {}) {
            records.push({ input, options });
            return recordAnswer;
        },
        rebuild: () => recordAnswer,
    } satisfies MemoryTaskService;
    return {
        service,
        handOffs,
        leases,
        records,
        set recordAnswer(value: MemoryTaskRecordAnswer) {
            recordAnswer = value;
        },
        setStatus(value: MemoryTaskStatus | null) {
            status = value;
        },
        setPendingManual(value: boolean) {
            manual = value;
        },
        reset() {
            records.length = 0;
            recordAnswer = { outcome: "refused", reason: "shuttingDown" };
            handOffs.length = 0;
            leases.length = 0;
            status = null;
            manual = false;
        },
    };
}

export const requestTrigger = {
    comment: "Record request",
    type: "request",
    conditions: [],
    lowLevelAccess: true,
    effect: [
        {
            type: "v2SetRequestState",
            indent: 0,
            index: "0",
            indexType: "value",
            value: "Request trigger reached the memory writer",
            valueType: "value",
        },
    ],
};
export const analysis = (index: number) =>
    JSON.stringify({
        title: index === 0 ? "The promise" : "The storm",
        summary: index === 0 ? "Cara promises to return." : "Lightning destroys the harbor.",
        participants: [],
        storyTime: { text: "" },
        keyLines: [],
        stateChanges: [],
        knowledge: [],
        relationshipShifts: [],
        openThreads: { add: [], close: [], transitions: [] },
    });
export const pluginHooks = {
    ...NO_GENERATION_HOOKS,
    providers: [
        {
            name: "receipt-provider",
            model: {
                id: "pluginmodel:::receipt-provider",
                name: "receipt-provider",
                shortName: "receipt-provider",
                fullName: "receipt-provider",
                internalID: "pluginmodel:::receipt-provider",
                provider: LLMProvider.AsIs,
                format: LLMFormat.Plugin,
                flags: [LLMFlags.hasFullSystemPrompt],
                parameters: ["temperature"],
                tokenizer: LLMTokenizer.Unknown,
            } satisfies LLMModel,
        },
    ],
};

export async function installReceiptPlugin() {
    const profiles = await single("modelProfiles");
    expect(
        (
            await batch({
                ops: [
                    {
                        kind: "modelProfiles",
                        id: "main",
                        baseRevision: profiles.revision,
                        data: [
                            ...profiles.data,
                            {
                                ...profiles.data[0],
                                id: "receipt-plugin",
                                name: "Receipt Plugin",
                                customAPIFormat: LLMFormat.Plugin,
                                currentPluginProvider: "receipt-provider",
                            },
                        ],
                    },
                ],
            })
        ).status,
    ).toBe(200);
}

export let stack: Stack;
export let transformers: localModels.TransformersService;

export function setupStructuredMemoryJobs() {
    const fake = createFakeMemoryTasks();
    const messages = [
        { chatId: "u1", role: "user", data: "First user" },
        { chatId: "a1", role: "char", data: "First reply" },
        { chatId: "u2", role: "user", data: "Second user" },
        { chatId: "a2", role: "char", data: "Second reply" },
    ];
    beforeAll(async () => {
        // Capture the real service so refusals can be injected at the local-model process boundary.
        const createdModels = vi.spyOn(localModels, "createTransformers");
        try {
            stack = await startStack({ memoryTasks: fake.service });
            transformers = createdModels.mock.results[0].value;
        } finally {
            createdModels.mockRestore();
        }
        await patchPreset("modelProfiles", { maxContext: 5000 });
    });
    beforeEach(async () => {
        use(stack);
        fake.reset();
        await patchSettings({ ...defaultMemorySettings, memoryAlgorithmType: "structuredMemory" });
        await patchHypaV3({ structured: { cadence: "everyTurn" } });
    });
    afterAll(async () => {
        use(blockingStack);
        await closeStack(stack);
    });

    return { fake, messages };
}
