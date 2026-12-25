import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { Chat, character, Message } from "../../../shared/database.ts";
import type {
    GenerationContext,
    StructuredMemoryTaskInput,
    MemoryChatRef,
    MemoryEntrySource,
    MemoryTaskInput,
} from "../../../shared/jobs.ts";
import { LLMFormat } from "../../../shared/llm.ts";
import type { SerializableHypaV3Data } from "../../../shared/memory.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import type { MemoryEventDraft, MemoryPage, StructuredMemorySettings } from "../../../shared/structuredMemory.ts";
import { readRecordSet, rebuildSeed } from "../prompt/memory/structured/rebuild.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import { MaintenanceError, type MaintenanceGate } from "../data/snapshots.ts";
import type { MemoryEventWrite, MemoryRebuildPlanEntry } from "../data/memoryStore.ts";
import { createVectorCache } from "../data/vectorCache.ts";
import {
    type JobScope,
    loadJobScope,
    memorySettingsFingerprint,
    memoryTokenPolicy,
    scopeChat,
} from "../jobs/jobScope.ts";
import { createLlmRequests } from "../llm/requests.ts";
import { createEmbeddings } from "../prompt/embeddings.ts";
import { emptyHypaV3Execution, hypaV3SourceHash, prepareHypaV3, selectHypaV3 } from "../prompt/memory/hypav3.ts";
import { createMemoryTaskHost, type MemoryTaskHostDeps } from "../prompt/memory/memoryTaskHost.ts";
import {
    createMemoryTasks,
    type MemoryTaskEvent,
    type MemoryTaskLimits,
    type StructuredMemoryWriter,
} from "../prompt/memory/memoryTasks.ts";
import type { Tokenizers } from "../prompt/tokenizers/index.ts";
import { createTokenCounter } from "../prompt/tokens.ts";
import type { TransformersService } from "../prompt/transformers.ts";
import type { RegexOp, RegexOpResult } from "../scripts/worker.ts";
import { writeMemory } from "./memoryFixtures.ts";
import { UNHURRIED_CBS, UNHURRIED_HYPAV3_SEPARATOR } from "./unhurriedLimits.ts";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const PROVIDER = "https://mock.test/v1/chat/completions";
const EMBEDDINGS = "https://api.openai.com/v1/embeddings";
export const PROXY_KEY = "sk-proxy-SENTINEL-1111";
export const MEMORY_KEY = "memory-SENTINEL-3333";
export const GREETING = "Hello there, traveler.";
const MAX_CONTEXT = 1000;
export const CHAT_ADDITIONAL = 3;
/** A `request` trigger with a write effect: the owner's summaries stay in the job. */
export const REQUEST_TRIGGER = {
    comment: "request",
    type: "request",
    conditions: [],
    effect: [{ type: "v2SetVar", indent: 0, var: "seen", operator: "=", value: "1", valueType: "value" }],
    lowLevelAccess: true,
};
/** Two scanned entries per window and one protected entry: `n` history entries plan `ceil((n − 1) / 2)` summaries. */
const PRESET_SETTINGS = {
    // The seeded preset is in token mode; these sizes are ratios.
    budgetMode: "ratio",
    memoryTokensRatio: 0.2,
    // The lookahead target is 0: every window up to the protected tail is planned.
    extraSummarizationRatio: 0.85,
    maxChatsPerSummary: 2,
    queryChatCount: 1,
};
export const TERMINAL = new Set(["done", "failed", "cancelled", "skipped"]);
export const CHATS = ["k1", "k2", "k3", "k4"];

export function deferred<T = void>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

/** Yields `count` turns of the event loop (every microtask and immediate queued so far runs). */
export async function turns(count = 5): Promise<void> {
    for (let i = 0; i < count; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

/** Characters per token by family; the main profile counts with `claude` (one per character). */
const CHARS_PER_TOKEN: Record<string, number> = { claude: 1, cl100k_base: 2, o200k_base: 3, gemmaSentencePiece: 4 };

function stubTokens() {
    const count: Tokenizers["count"] = async (family, text) => {
        const per = CHARS_PER_TOKEN[family];
        if (per === undefined) {
            throw new Error(`Unexpected tokenizer: ${family}`);
        }
        return Math.ceil(text.length / per);
    };
    const tokenizers = {
        count,
        encode: async (family, text) => new Array<number>(await count(family, text)).fill(1),
        dispose: async () => {},
    } satisfies Tokenizers;
    return { tokenizers, tokens: createTokenCounter({ tokenizers }) };
}

const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const chatAnswer = (content: string, finish_reason?: string) =>
    json({ choices: [{ message: { role: "assistant", content }, finish_reason }] });

type UpstreamRequest = {
    index: number;
    body: any;
    rawBody: string;
    signal: AbortSignal;
    /** Answers the request with a summary text and, when given, the provider's reason for its end. */
    answer(text: string, finishReason?: string): void;
    /** Answers the request with a provider error. */
    fail(message: string): void;
};

/**
 * The summary provider: every request waits for the test's answer. Unless `ignoreAbort`, an aborted
 * request rejects as a socket would.
 */
function scriptedProvider(options: { ignoreAbort?: boolean } = {}) {
    const requests: UpstreamRequest[] = [];
    const arrivals: (() => void)[] = [];
    const pending = new Set<ReturnType<typeof deferred<Response>>>();
    const fetchImpl = (async (url: string | URL | Request, init: RequestInit = {}) => {
        const signal = init.signal as AbortSignal;
        const response = deferred<Response>();
        const request: UpstreamRequest = {
            index: requests.length,
            body: typeof init.body === "string" ? JSON.parse(init.body) : null,
            rawBody: String(init.body),
            signal,
            answer: (text, finishReason) => response.resolve(chatAnswer(text, finishReason)),
            fail: (message) => response.resolve(json({ error: { message } }, 400)),
        };
        if (String(url) !== PROVIDER) {
            throw new Error(`Unexpected upstream ${String(url)}`);
        }
        if (signal.aborted) {
            throw new DOMException("This operation was aborted", "AbortError");
        }
        if (!options.ignoreAbort) {
            signal.addEventListener("abort", () => response.reject(new DOMException("aborted", "AbortError")), {
                once: true,
            });
        }
        pending.add(response);
        void response.promise.then(
            () => pending.delete(response),
            () => pending.delete(response),
        );
        requests.push(request);
        for (const arrival of arrivals.splice(0)) {
            arrival();
        }
        return await response.promise;
    }) as typeof fetch;
    return {
        fetchImpl,
        requests,
        /** Resolves once the request with `index` (in arrival order) has reached the provider. */
        request(index: number): Promise<UpstreamRequest> {
            return new Promise((resolve) => {
                const check = () => {
                    const found = requests[index];
                    if (found) {
                        resolve(found);
                    } else {
                        arrivals.push(check);
                    }
                };
                check();
            });
        },
        /** Ends every unanswered request as an aborted socket would (the harness's cleanup). */
        abortAll() {
            for (const response of [...pending]) {
                response.reject(new DOMException("aborted", "AbortError"));
            }
        },
        /** The summary texts the provider was asked for (the window's messages joined). */
        asked: (request: UpstreamRequest): string => request.body.messages.map((m: any) => m.content).join("\n"),
    };
}

/** The embedding provider: a vector per input, or a thrown failure. Records every request body. */
function scriptedEmbeddings(options: { fail?: boolean } = {}) {
    const bodies: { input: string[] }[] = [];
    const fetchImpl = (async (url: string | URL | Request, init: RequestInit = {}) => {
        if (String(url) !== EMBEDDINGS) {
            throw new Error(`Unexpected embedding provider ${String(url)}`);
        }
        const body = JSON.parse(init.body as string);
        const input: string[] = Array.isArray(body.input) ? body.input : [body.input];
        bodies.push({ input });
        if (options.fail) {
            throw new Error("the embedding provider is down");
        }
        return json({
            data: input.map((text) => ({ embedding: [1, (text.length % 7) + 1, (text.charCodeAt(0) % 5) + 1] })),
        });
    }) as typeof fetch;
    return {
        fetchImpl,
        bodies,
        /** The requests whose input holds any of `texts`. */
        embedding: (texts: string[]) => bodies.filter((body) => body.input.some((text) => texts.includes(text))),
    };
}

type StoreOptions = {
    /** The `memory` aux slot's profile model (a second reverse-proxy profile). */
    memoryModelId?: string;
    hypaSettings?: Record<string, unknown>;
    memorySection?: Record<string, unknown>;
    /** The `secrets` section over its defaults (a custom embedding server's settings). */
    secrets?: Record<string, unknown>;
    /** The profiles' reverse-proxy URL (default `PROVIDER`; a listening loopback provider for a server context). */
    providerUrl?: string;
    /** The owner `c`'s record over its defaults. */
    owner?: Record<string, unknown>;
    memoryMode?: "hypaV3" | "structuredMemory" | null;
};

export const m = (id: string, data: string, role: "user" | "char"): Message => ({ chatId: id, role, data });
/** Seven messages: the plan scans the greeting and six of them, keeping the last one. */
const MESSAGES = (): Message[] =>
    [1, 2, 3, 4, 5, 6, 7].map((i) =>
        m(`m${i}`, `${i % 2 ? "User" : "Char"} line ${i} of the story.`, i % 2 ? "user" : "char"),
    );

/**
 * A store with the default records, the persona `Uma`, the prompt presets `p` and `p2`, a
 * reverse-proxy main profile counting with `claude`, HypaV3 selected with a two-message window, the
 * `ada` embedding model, the character `c` (memory on, a greeting) and the bound chats `k1`..`k4` of
 * seven messages each.
 */
export function openStore(options: StoreOptions = {}) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-memory-tasks-"));
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const lock = createGenerationLock();
    const store = createResourceStore({ file: path.join(dir, "resources.sqlite"), kinds, guard: lock });
    const kind = (name: string) => kinds.get(name)!;
    const replace = (name: string, update: (data: any) => unknown) => {
        const record = store.get(kind(name), "main")!;
        store.put(kind(name), "main", update(record.data), record.revision);
    };
    const presetId = (store.get(kind("presets"), "main")!.data as { id: string }[])[0].id;
    const modelPresetId = (store.get(kind("modelPresets"), "main")!.data as { id: string }[])[0].id;
    const personaId = (store.get(kind("personas"), "main")!.data as { id: string }[])[0].id;
    const proxyProfile = (profile: Record<string, unknown>, id: string, extra: Record<string, unknown> = {}) => ({
        ...profile,
        id,
        name: id,
        modelId: "reverse_proxy",
        forceReplaceUrl: options.providerUrl ?? PROVIDER,
        customProxyRequestModel: "mock-model",
        customAPIFormat: LLMFormat.OpenAICompatible,
        credentialId: "proxy",
        customTokenizer: "claude",
        ...extra,
    });
    replace("personas", (personas: Record<string, unknown>[]) => [{ ...personas[0], name: "Uma" }]);
    replace("presets", (presets: Record<string, unknown>[]) => [
        { ...presets[0], maxResponse: 500 },
        { id: "p2", name: "P2", maxResponse: 250 },
    ]);
    replace("modelProfiles", (profiles: Record<string, unknown>[]) => [
        proxyProfile(profiles[0], `${profiles[0].id}`),
        ...(options.memoryModelId ? [proxyProfile(profiles[0], "memory", { modelId: options.memoryModelId })] : []),
    ]);
    replace("modelPresets", (presets: Record<string, unknown>[]) => [
        {
            ...presets[0],
            ...(options.memoryModelId
                ? { seperateModelsForAxModels: true, auxSlots: { memory: { profileId: "memory" } } }
                : {}),
        },
    ]);
    replace("providers", (providers: Record<string, unknown>) => ({
        ...providers,
        requestRetrys: 0,
        useStreaming: false,
        banCharacterset: [],
    }));
    replace("llmSecrets", (secrets: Record<string, unknown>) => ({
        ...secrets,
        supaMemoryKey: MEMORY_KEY,
        credentials: { proxy: { key: PROXY_KEY } },
    }));
    replace("credentials", () => [{ id: "proxy", name: "Proxy key", type: "custom" }]);
    if (options.secrets) {
        replace("secrets", (section: Record<string, unknown>) => ({ ...section, ...options.secrets }));
    }
    replace("memoryTranslateMedia", (section: Record<string, unknown>) => ({
        ...section,
        hypaV3: true,
        hypav2: false,
        hanuraiEnable: false,
        hypaModel: "ada",
        ...options.memorySection,
    }));
    replace("hypaV3Presets", (data: { items: { settings: Record<string, unknown> }[]; selectedId: string }) => ({
        ...data,
        items: [
            { ...data.items[0], settings: { ...data.items[0].settings, ...PRESET_SETTINGS, ...options.hypaSettings } },
        ],
    }));
    const characters = kind("characters");
    store.put(
        characters,
        "c",
        {
            chaId: "c",
            type: "character",
            name: "Cara",
            firstMessage: GREETING,
            desc: "",
            globalLore: [],
            supaMemory: true,
            ...options.owner,
        },
        null,
    );
    const chatMemoryModeValue = options.memoryMode === undefined ? "hypaV3" : options.memoryMode;
    const binding = { modelPresetId, promptPresetId: presetId, bindedPersona: personaId };
    store.applyChanges({
        chats: CHATS.map((chatId) => ({
            characterId: "c",
            chatId,
            baseRevision: null,
            ops: [
                {
                    op: "create" as const,
                    chat: {
                        id: chatId,
                        name: chatId,
                        fmIndex: -1,
                        message: MESSAGES(),
                        ...binding,
                        ...(chatMemoryModeValue ? { memoryMode: chatMemoryModeValue } : {}),
                    },
                },
            ],
        })),
    });
    const context = (chatId: string, extra: Partial<GenerationContext> = {}): GenerationContext => ({
        characterId: "c",
        chatId,
        presetId,
        modelPresetId,
        personaId,
        input: "",
        chatRevision: store.chatRevision("c", chatId) ?? "",
        ...extra,
    });
    const revision = (chatId: string) => store.chatRevision("c", chatId);
    return {
        dir,
        store,
        lock,
        kinds,
        ids: { presetId, modelPresetId, personaId },
        replace,
        revision,
        jobScope: (chatId: string, extra: Partial<GenerationContext> = {}) =>
            loadJobScope(store, kinds, context(chatId, extra)),
        /** Applies `ops` to chat `chatId` on its current revision. */
        write: (chatId: string, ops: ChatOp[]) =>
            store.applyChanges({ chats: [{ characterId: "c", chatId, baseRevision: revision(chatId)!, ops }] }),
        updateOwner: (update: (owner: Record<string, unknown>) => Record<string, unknown>) => {
            const record = store.get(characters, "c")!;
            store.put(characters, "c", update(record.data as Record<string, unknown>), record.revision);
        },
        chat: (chatId: string) => store.readChatSource("c", chatId).data as Chat | null,
        memory: (chatId: string) =>
            (store.chatMeta("c", chatId)?.data as Chat | undefined)?.hypaV3Data as SerializableHypaV3Data | undefined,
        summaries: (chatId: string) =>
            (
                (store.chatMeta("c", chatId)?.data as Chat | undefined)?.hypaV3Data as
                    SerializableHypaV3Data | undefined
            )?.summaries.map((summary) => summary.text) ?? [],
        dispose() {
            store.close();
            rmSync(dir, { recursive: true, force: true });
        },
    };
}

type Store = ReturnType<typeof openStore>;

/**
 * The chat's prompt history as the job's memory step gets it, with the D15 sources: the greeting,
 * then the enabled messages after the last reset, cut to the first `entries` of them.
 */
function historyOf(h: Store, chatId: string, entries?: number): Pick<MemoryTaskInput, "history" | "sources"> {
    const chat = h.chat(chatId)!;
    const owner = h.store.get(h.kinds.get("characters")!, "c")!.data as character;
    const active: Message[] = [];
    for (let i = chat.message.length - 1; i >= 0; i--) {
        const message = chat.message[i];
        if (message.disabled === true) continue;
        if (message.disabled === "allBefore") break;
        active.push(message);
    }
    active.reverse();
    const greeting =
        chat.fmIndex === -1 ? owner.firstMessage : (owner.alternateGreetings?.[chat.fmIndex as number] ?? "");
    const history: OpenAIChat[] = [
        { role: "assistant", content: greeting },
        ...active.map((message): OpenAIChat => ({
            role: message.role === "user" ? "user" : "assistant",
            content: message.data,
            memo: message.chatId,
        })),
    ];
    const sources: MemoryEntrySource[] = [
        { kind: "greeting", fmIndex: chat.fmIndex, textHash: hypaV3SourceHash(greeting) },
        ...active.map((message): MemoryEntrySource => ({
            kind: "message",
            id: message.chatId,
            textHash: hypaV3SourceHash(message.data),
        })),
    ];
    const count = entries ?? history.length;
    return { history: history.slice(0, count), sources: sources.slice(0, count) };
}

/** The input a job of `scope` hands off: `entries` history entries, over the context so the plan summarizes. */
export function inputOf(
    h: Store,
    scope: JobScope,
    over: Partial<MemoryTaskInput> & { entries?: number } = {},
): MemoryTaskInput {
    const { entries, ...rest } = over;
    return {
        chatRef: { chaId: scope.characterId, chatId: scope.chatId },
        epoch: h.store.epoch(),
        admittedRevision: scope.chatRevision,
        sourceGeneration: scope.chatSourceGeneration ?? 0,
        speakerId: null,
        binding: {
            presetId: scope.promptPreset.id,
            modelPresetId: scope.modelPreset.id,
            personaId: scope.effectivePersona.id,
        },
        effective: { presetId: scope.promptPreset.id, modelPresetId: scope.modelPreset.id, fromChain: false },
        ...historyOf(h, scope.chatId, entries),
        historyStart: 0,
        currentTokens: 2000,
        maxContext: MAX_CONTEXT,
        maxResponse: 100,
        tokenPolicy: memoryTokenPolicy(scope, CHAT_ADDITIONAL),
        settingsFingerprint: memorySettingsFingerprint(scope),
        ...rest,
    };
}
export const ref = (chatId: string): MemoryChatRef => ({ chaId: "c", chatId });

export const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

export type HarnessOptions = StoreOptions & {
    structuredWriter?: StructuredMemoryWriter;
    limits?: Partial<MemoryTaskLimits>;
    /** Whether the store's invalidation notices reach the service (default yes, as the server wires them). */
    invalidations?: boolean;
    ignoreAbort?: boolean;
    embeddingFail?: boolean;
};

/** The service over a fresh store, the real request layer, real embeddings, and an injected clock. */
export function harness(options: HarnessOptions = {}) {
    const h = openStore(options);
    const provider = scriptedProvider({ ignoreAbort: options.ignoreAbort });
    const embeddings = scriptedEmbeddings({ fail: options.embeddingFail });
    const { tokenizers, tokens } = stubTokens();
    const registry = createLlmRequests({
        store: h.store,
        kinds: h.kinds,
        tokens,
        vertexTokens: { get: async () => "vertex-token", clear() {} } as never,
        claudeObserver: { register() {}, reset() {}, dispose() {} } as never,
        parentCallback: () => null,
        fetchImpl: provider.fetchImpl,
    });
    const cache = createVectorCache({ file: path.join(h.dir, "vectors.sqlite") });
    const hostDeps: MemoryTaskHostDeps = {
        llm: { runInJob: (spec) => registry.runInJob(spec) },
        embeddings: createEmbeddings({
            cache,
            transformers: {} as TransformersService,
            fetchImpl: embeddings.fetchImpl,
        }),
        scriptWorkers: {
            regex: async (op: RegexOp): Promise<RegexOpResult> => {
                if (op.op !== "split") {
                    throw new Error(`Unexpected regex op ${op.op}`);
                }
                return { value: op.input.split(new RegExp(op.pattern, op.flags)) };
            },
        },
        tokens,
        rootDir: REPO_ROOT,
        cbsTimeLimits: UNHURRIED_CBS,
        separatorLimits: UNHURRIED_HYPAV3_SEPARATOR,
    };
    const clock = { now: 1_000_000 };
    const gate: MaintenanceGate & { active: boolean } = {
        active: false,
        assertOpen() {
            if (gate.active) {
                throw new MaintenanceError();
            }
        },
        enter() {
            gate.assertOpen();
            return () => {};
        },
    };
    const service = createMemoryTasks({
        store: h.store,
        kinds: h.kinds,
        gate,
        hostDeps,
        now: () => clock.now,
        structuredWriter: options.structuredWriter,
        limits: { drainWaitMs: 1000, ...options.limits },
    });
    const events: MemoryTaskEvent[] = [];
    const waiters: { test: (event: MemoryTaskEvent) => boolean; resolve: (event: MemoryTaskEvent) => void }[] = [];
    service.onStatus((event) => {
        events.push(event);
        for (const waiter of [...waiters]) {
            if (waiter.test(event)) {
                waiters.splice(waiters.indexOf(waiter), 1);
                waiter.resolve(event);
            }
        }
    });
    if (options.invalidations !== false) {
        h.store.onChatInvalidated((notice) => service.invalidate(notice));
    }
    cleanups.push(async () => {
        service.beginShutdown();
        provider.abortAll();
        await service.drain();
        await registry.dispose();
        cache.close();
        h.dispose();
    });
    /** The next published event `test` accepts (registered before the action that publishes it). */
    const nextEvent = (test: (event: MemoryTaskEvent) => boolean) =>
        new Promise<MemoryTaskEvent>((resolve) => waiters.push({ test, resolve }));
    const nextTerminal = (chatId: string) =>
        nextEvent((event) => event.chatRef.chatId === chatId && TERMINAL.has(event.status.state));
    return {
        ...h,
        provider,
        embeddings,
        hostDeps,
        tokenizers,
        service,
        events,
        clock,
        gate,
        nextEvent,
        nextTerminal,
        /** The states published for `chatId`, in order. */
        states: (chatId: string) => events.filter((e) => e.chatRef.chatId === chatId).map((e) => e.status.state),
        input: (chatId: string, over: Partial<MemoryTaskInput> & { entries?: number } = {}) =>
            inputOf(h, h.jobScope(chatId), over),
        /**
         * A later job's selection over the chat with the same settings: prepared from the stored
         * memory, no summarization, similar summaries selected.
         */
        async selectAgain(chatId: string) {
            const scope = h.jobScope(chatId);
            const input = inputOf(h, scope, { currentTokens: 300 });
            const { host, tokenizer } = createMemoryTaskHost({
                scope,
                input,
                deps: hostDeps,
                signal: new AbortController().signal,
                fence: () => {},
            });
            const outcome = await prepareHypaV3(
                host,
                input.history,
                input.currentTokens,
                input.maxContext,
                structuredClone(scopeChat(scope)) as Chat,
                tokenizer,
            );
            if (!outcome.ok) {
                throw new Error(outcome.result.error);
            }
            return await selectHypaV3(host, outcome.prepared, emptyHypaV3Execution(outcome.prepared), {
                trimUncovered: { tooMuchToken: "too much" },
            });
        },
    };
}

export type Harness = ReturnType<typeof harness>;

/** Hands `chatId` off (its full history unless `entries`) and returns the input. */
export function handOff(t: Harness, chatId: string, over: Partial<MemoryTaskInput> & { entries?: number } = {}) {
    const input = t.input(chatId, over);
    t.service.handOff(input);
    return input;
}

/** A named connection independent of the model preset's main and memory slots. */
export function bindMemoryConnection(t: Harness, modelId = "reverse_proxy", extra: Record<string, unknown> = {}) {
    t.replace("modelProfiles", (profiles) => [
        ...profiles,
        {
            ...profiles[0],
            id: "chat-memory",
            name: "Chat memory",
            modelId,
            customProxyRequestModel: "chat-memory-model",
            ...extra,
        },
    ]);
    t.write("k1", [{ op: "meta", set: { memoryProfileId: "chat-memory" } }]);
}

type WriterCall = Parameters<StructuredMemoryWriter>[0];
const structuredHarness = (options: HarnessOptions = {}) => {
    return harness({
        ...options,
        memoryMode: options.memoryMode === undefined ? "structuredMemory" : options.memoryMode,
        hypaSettings: {
            ...options.hypaSettings,
            structured: {
                cadence: "everyTurn",
                patchBatchEvents: 1,
                ...(options.hypaSettings?.structured as Record<string, unknown> | undefined),
            },
        },
    });
};
const writerInput = (t: Harness, confirmedBefore = "m7"): StructuredMemoryTaskInput => {
    const { history, sources, historyStart, currentTokens, kind, ...base } = t.input("k1");
    return { ...base, kind: "structuredMemory", confirmedBefore };
};
const stageConnections = (
    t: Harness,
    stages: Partial<StructuredMemorySettings["stageProfiles"]> = {
        patch: "patch",
        compact: "compact",
    },
) => {
    t.replace("modelProfiles", (profiles: Record<string, unknown>[]) => [
        ...profiles,
        ...["chat", "patch", "compact", "chapter", "plugin"].map((id) => ({
            ...profiles[0],
            id,
            name: id,
            customProxyRequestModel: `${id}-model`,
            ...(id === "plugin" ? { customAPIFormat: LLMFormat.Plugin, currentPluginProvider: "prov" } : {}),
        })),
    ]);
    t.write("k1", [{ op: "meta", set: { memoryProfileId: "chat" } }]);
    t.replace("hypaV3Presets", (data) => {
        data.items[0].settings.structured.stageProfiles = stages;
        return data;
    });
    const request = t.hostDeps.llm.runInJob.bind(t.hostDeps.llm);
    vi.spyOn(t.hostDeps.llm, "runInJob").mockImplementation(async (spec) => {
        const response = await request(spec);
        return response.type === "success" ? { ...response, model: `reported-${spec.arg.profileId}` } : response;
    });
};
const event = (
    id: string,
    sources: MemoryEventWrite["sources"],
    status: MemoryEventWrite["status"] = "active",
): MemoryEventWrite => ({
    id,
    title: id,
    summary: `Recorded ${id}`,
    status,
    sources,
    participants: [],
    storyTime: { text: "" },
    keyLines: [],
    stateChanges: [],
    knowledge: [],
    relationshipShifts: [],
    openThreads: { add: [], close: [], transitions: [] },
    writerRun: id,
});
const contents = (t: Harness) => t.store.memory.readContents("c", "k1")!;
const arriveOrEnd = (arrival: ReturnType<typeof deferred<WriterCall>>, terminal: Promise<MemoryTaskEvent>) =>
    Promise.race([
        arrival.promise,
        terminal.then(({ status }) => {
            throw new Error(`Writer did not run: ${JSON.stringify(status)}`);
        }),
    ]);

const analysis = (overrides: Partial<MemoryEventDraft> = {}): MemoryEventDraft => ({
    title: "The promise",
    summary: "Cara promises to return.",
    participants: [],
    storyTime: { text: "" },
    keyLines: [],
    stateChanges: [],
    knowledge: [],
    relationshipShifts: [],
    openThreads: { add: [], close: [], transitions: [] },
    ...overrides,
});
const runRecord = (t: Harness, index = -1) =>
    t.store.memory.readRecord("c", "k1", "runs", contents(t).runs.at(index)!.id)!.data;
const eventRecord = (t: Harness, index = -1) =>
    t.store.memory.readRecord("c", "k1", "events", contents(t).events.at(index)!.id)!.data;
const beginAnalysis = async (t: Harness, input = writerInput(t, "m3"), manual = false) => {
    const index = t.provider.requests.length;
    const terminal = t.nextTerminal("k1");
    if (manual) expect(t.service.start(ref("k1")).outcome).toBe("queued");
    else t.service.handOff(input);
    const request = await Promise.race([
        t.provider.request(index),
        terminal.then(({ status }) => {
            throw new Error(`Analysis did not run: ${JSON.stringify(status)}`);
        }),
    ]);
    return { request, terminal };
};
const answerAnalysis = async (t: Harness, answer: MemoryEventDraft = analysis(), input = writerInput(t, "m3")) => {
    const { request, terminal } = await beginAnalysis(t, input);
    request.answer(JSON.stringify(answer));
    const ended = await terminal;
    await t.service.drain();
    return ended.status;
};

const pageRecords = (t: Harness) =>
    contents(t).pages.map(({ id }) => t.store.memory.readRecord("c", "k1", "pages", id)!.data);
const nextPatch = (t: Harness, index: number, terminal: Promise<MemoryTaskEvent>) =>
    Promise.race([
        t.provider.request(index),
        terminal.then(({ status }) => {
            throw new Error(`Model request ${index + 1} did not run: ${JSON.stringify(status)}`);
        }),
    ]);
const finishRecording = async (t: Harness, terminal: Promise<MemoryTaskEvent>, windows = 1) => {
    const ended = await Promise.race([
        terminal,
        t.provider.request(t.provider.requests.length).then(() => {
            throw new Error("Unexpected extra model call");
        }),
    ]);
    await t.service.drain();
    expect(ended.status).toMatchObject({ state: "done", done: windows, total: windows });
    return ended.status;
};
const recordOnly = async (t: Harness, answer: object, input = writerInput(t, "m3")) => {
    const { request, terminal } = await beginAnalysis(t, input);
    request.answer(JSON.stringify(answer));
    await finishRecording(t, terminal);
};

const beginPagePatch = async (t: Harness, pages: MemoryPage[], draft = analysis()) => {
    writeMemory(t.store, "c", "k1", { pages });
    const { request, terminal } = await beginAnalysis(t);
    const analysisAnswer = JSON.stringify({
        ...draft,
        pageCandidates: pages.map(({ id }) => ({ targetId: id, reason: "New facts", confidence: 1 })),
    });
    request.answer(analysisAnswer);
    const patchRequest = await nextPatch(t, request.index + 1, terminal);
    return { request, terminal, patchRequest, analysisAnswer };
};

const beginStagedRun = (
    t: Harness,
    mode: "rebuild" | "fresh" | "backfill" = "rebuild",
    plan: readonly MemoryRebuildPlanEntry[] = [
        ["m1", "m2"],
        ["m3", "m4"],
        ["m5", "m6"],
    ],
) => {
    const live = readRecordSet(t.store.memory, "c", "k1")!;
    t.store.memory.rebuild.begin("c", "k1", { epoch: t.store.epoch(), mode, plan }, rebuildSeed(mode, live));
    return { ...writerInput(t), rebuild: true as const };
};

export {
    type WriterCall,
    structuredHarness,
    writerInput,
    stageConnections,
    event,
    contents,
    arriveOrEnd,
    analysis,
    runRecord,
    eventRecord,
    beginAnalysis,
    answerAnalysis,
    pageRecords,
    nextPatch,
    finishRecording,
    recordOnly,
    beginPagePatch,
    beginStagedRun,
};
