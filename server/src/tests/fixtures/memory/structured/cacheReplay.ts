// Multi-turn prompt-cache replay harness for Structured Memory (not a test file itself).
// Advances a deterministic story turn by turn through the real resource store, real structured
// memory writer task service, real `assemblePrompt`, and real tokenizers, recording per-turn
// item diffs and Anthropic/OpenAI wire-level prefix & cost diagnostics.

import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Chat, Message, character } from "../../../../../../shared/database.ts";
import type {
    GenerationContext,
    MemoryTaskBase,
    MemoryTaskStatus,
    StructuredMemoryTaskInput,
} from "../../../../../../shared/jobs.ts";
import { LLMFormat } from "../../../../../../shared/llm.ts";
import { resolveModelInfo } from "../../../../../../shared/llm/models.ts";
import type { OpenAIChat } from "../../../../../../shared/openai.ts";
import { insertDynamicSlotBeforeLastTurn, type PromptItem } from "../../../../../../shared/prompt.ts";
import { ChatTokenCounter } from "../../../../../../shared/prompt/chatTokens.ts";
import { normalizeStructuredMemorySettings } from "../../../../../../shared/structuredMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../../../../data/kinds.ts";
import { createResourceStore } from "../../../../data/resourceStore.ts";
import type { MaintenanceGate } from "../../../../data/snapshots.ts";
import { createVectorCache } from "../../../../data/vectorCache.ts";
import { createGenerationLock } from "../../../../jobs/generationLock.ts";
import {
    type JobScope,
    loadJobScope,
    memorySettingsFingerprint,
    memoryTokenPolicy,
    scopeChat,
} from "../../../../jobs/jobScope.ts";
import { createLlmRequests } from "../../../../llm/requests.ts";
import {
    assemblePrompt,
    getGenerationModelString,
    type AssemblyHost,
    type AssemblyMemoryJob,
} from "../../../../prompt/assemble.ts";
import { createEmbeddings } from "../../../../prompt/embeddings.ts";
import { createMemoryTaskHost, type MemoryTaskHostDeps } from "../../../../prompt/memory/memoryTaskHost.ts";
import { createMemoryTasks, type MemoryTaskEvent } from "../../../../prompt/memory/memoryTasks.ts";
import {
    createPlacementStore,
    type CoalescedMaintenanceReport,
    type PlacementPolicy,
    type PlacementScopeKey,
    type StructuredMemoryPlacementStore,
} from "../../../../prompt/memory/structured/placementState.ts";
import { reconcileMessageChanges } from "../../../../prompt/memory/structured/reconcile.ts";
import { readMemoryRecords } from "../../../../prompt/memory/structured/step.ts";
import { createTokenizers, type TokenizerFamily, type Tokenizers } from "../../../../prompt/tokenizers/index.ts";
import { createTokenCounter } from "../../../../prompt/tokens.ts";
import type { TransformersService } from "../../../../prompt/transformers.ts";
import type { RegexOp, RegexOpResult } from "../../../../scripts/worker.ts";
import { UNHURRIED_CBS, UNHURRIED_HYPAV3_SEPARATOR } from "../../../unhurriedLimits.ts";
import {
    type CacheProvider,
    classifyPromptEntries,
    compareMemoryItems,
    comparePromptRequests,
    extractTaggedMemoryItems,
    type MemoryItemChangeCategory,
    type MemoryItemComparison,
    type PromptBlockCategory,
    type PromptComparisonResult,
    type PromptSnapshot,
    type PromptTokenizer,
    type TrackedMemoryItem,
} from "./cacheDiagnostics.ts";
import { median } from "./evaluate.ts";
import { CHARACTER_ID, CHAT_ID, PINNED_PRESET, REPO_ROOT } from "./harness.ts";
import { createScriptedChat, createScriptedEmbeddings } from "./scriptedWriter.ts";
import { generateStory, type StoryLanguage } from "./story.ts";

const PROXY_KEY = "sk-proxy-SENTINEL-1111";
const MEMORY_KEY = "memory-SENTINEL-3333";
const TERMINAL = new Set<MemoryTaskStatus["state"]>(["done", "failed", "cancelled", "skipped"]);
export const PROVIDERS: readonly CacheProvider[] = ["anthropic", "openai"];

export interface CacheReplayOptions {
    language?: StoryLanguage;
    turns?: number;
    seed?: number;
    replayStartTurn?: number;
    replayEndTurn?: number;
    maxContext?: number;
    maxResponse?: number;
    memoryMaxTokens?: number;
    windowTurns?: number;
    useDynamicSlot?: boolean;
    automaticCachePoint?: boolean;
    models?: {
        anthropic?: string;
        openai?: string;
    };
    dir?: string;
    tokenizers?: Tokenizers;
    tokenizerFamily?: TokenizerFamily;
    placementPolicy?: Partial<PlacementPolicy>;
    /** Simulated wall-clock interval between consecutive turns in ms (default `30_000` = 30 s). */
    turnIntervalMs?: number;
}

export interface ProviderTurnDiagnostics {
    vsPrevious: PromptComparisonResult;
    vsLastHit: { baselineTurn: number; diff: PromptComparisonResult } | null;
}

export interface CacheReplayTurnResult {
    turn: number;
    recordedEvents: number;
    recordedPages: number;
    recordedThreads: number;
    memoryItemCount: number;
    memoryCardTokens: number;
    rawHistoryTokens: number;
    promptEntryCount: number;
    trackedItems: TrackedMemoryItem[];
    itemsDiff: MemoryItemComparison | null;
    prefixRebuilt: boolean;
    compactionCount: number;
    rawBufferTrimmed: boolean;
    rawBufferTokens: number;
    coalescedReason: CoalescedMaintenanceReport["reason"] | null;
    estimatedTtlExpired: boolean;
    providers: Record<CacheProvider, ProviderTurnDiagnostics>;
}

export interface ProviderCostSummary {
    uncachedInputUsd: number;
    cacheReadUsd: number;
    cacheWriteUsd: number;
    totalUsd: number;
    savedUsd: number;
    perTurnTotalUsd: number;
}

export interface ProviderReplaySummary {
    provider: CacheProvider;
    modelId: string;
    pricingKnown: boolean;
    turnsReplayed: number;
    comparableTurns: number;
    cacheHits: number;
    cacheHitRate: number;
    avgMatchedPrefixTokens: number;
    medianMatchedPrefixTokens: number;
    avgEffectiveCacheReadTokens: number;
    medianEffectiveCacheReadTokens: number;
    avgScatteredMatchTokens: number;
    firstBreakCategories: Record<PromptBlockCategory | "none", number>;
    cost: ProviderCostSummary | undefined;
}

export interface TokenRangeStats {
    min: number;
    median: number;
    max: number;
}

export interface CacheReplayResult {
    conditions: {
        language: StoryLanguage;
        turns: number;
        seed: number;
        replayStartTurn: number;
        replayEndTurn: number;
        maxContext: number;
        maxResponse: number;
        memoryMaxTokens: number | null;
        windowTurns: number;
        useDynamicSlot: boolean;
        automaticCachePoint: boolean;
        models: Record<CacheProvider, string>;
        tokenizerFamily: TokenizerFamily;
        turnIntervalMs: number;
    };
    summary: {
        turnsReplayed: number;
        comparableTurns: number;
        prefixRebuilds: number;
        compactionCount: number;
        rawBufferTrims: number;
        coalescedTurns: number;
        estimatedTtlExpiries: number;
        providers: Record<CacheProvider, ProviderReplaySummary>;
        itemChangeCounts: Record<MemoryItemChangeCategory | "excluded", number>;
        itemChangeTokens: Record<MemoryItemChangeCategory | "excluded", number>;
        memoryCardTokens: TokenRangeStats;
        rawHistoryTokens: TokenRangeStats;
    };
    turns: CacheReplayTurnResult[];
}

export const average = (values: readonly number[]) =>
    values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

export const safeMedian = (values: readonly number[]) => (values.length === 0 ? 0 : median(values));

export const rangeStats = (values: readonly number[]): TokenRangeStats => {
    if (values.length === 0) return { min: 0, median: 0, max: 0 };
    let min = values[0];
    let max = values[0];
    for (const value of values) {
        if (value < min) min = value;
        if (value > max) max = value;
    }
    return { min, median: safeMedian(values), max };
};

const roundUsd = (usd: number) => Math.round(usd * 1e9) / 1e9;

export function makeProviderTokenizer(tokenizers: Tokenizers, family: TokenizerFamily): PromptTokenizer {
    return {
        encode: (text) => tokenizers.encode(family, text),
        count: (text) => tokenizers.count(family, text),
    };
}

export function emptyBreakCounts(): Record<PromptBlockCategory | "none", number> {
    return {
        static: 0,
        memory_prefix: 0,
        raw_history: 0,
        memory_volatile: 0,
        latest_user: 0,
        other: 0,
        none: 0,
    };
}

/**
 * One provider's summary over a replay's comparisons: `all` holds every replayed turn's (the cost sums
 * run over them), `comparable` the turns that had an earlier request to read from (the hit rate, the
 * prefix and read averages and the first-break counts run over those).
 */
export function summarizeProviderComparisons(
    provider: CacheProvider,
    modelId: string,
    all: readonly PromptComparisonResult[],
    comparable: readonly PromptComparisonResult[],
): ProviderReplaySummary {
    const matchedPrefixes = comparable.map((d) => d.tokenMetrics.matchedPrefixTokens);
    const cacheReads = comparable.map((d) => d.tokenMetrics.cacheReadTokens);
    const scattered = comparable.map((d) => d.tokenMetrics.scatteredMatchTokens);
    const cacheHits = comparable.filter((d) => d.tokenMetrics.cacheHit).length;
    const firstBreakCategories = emptyBreakCounts();
    for (const diff of comparable) {
        firstBreakCategories[diff.tokenMetrics.firstBreakCategory]++;
    }

    const pricingKnown = all.length > 0 && all.every((d) => d.pricingKnown && d.cost !== undefined);
    let cost: ProviderCostSummary | undefined;
    if (pricingKnown) {
        let uncachedInputUsd = 0;
        let cacheReadUsd = 0;
        let cacheWriteUsd = 0;
        let totalUsd = 0;
        let savedUsd = 0;
        for (const diff of all) {
            const c = diff.cost!;
            uncachedInputUsd += c.inputUsd;
            cacheReadUsd += c.cacheReadUsd;
            cacheWriteUsd += c.cacheWriteUsd ?? 0;
            totalUsd += c.totalUsd;
            savedUsd += c.savedUsd ?? 0;
        }
        cost = {
            uncachedInputUsd: roundUsd(uncachedInputUsd),
            cacheReadUsd: roundUsd(cacheReadUsd),
            cacheWriteUsd: roundUsd(cacheWriteUsd),
            totalUsd: roundUsd(totalUsd),
            savedUsd: roundUsd(savedUsd),
            perTurnTotalUsd: roundUsd(all.length > 0 ? totalUsd / all.length : 0),
        };
    }

    return {
        provider,
        modelId,
        pricingKnown,
        turnsReplayed: all.length,
        comparableTurns: comparable.length,
        cacheHits,
        cacheHitRate: comparable.length > 0 ? cacheHits / comparable.length : 0,
        avgMatchedPrefixTokens: average(matchedPrefixes),
        medianMatchedPrefixTokens: safeMedian(matchedPrefixes),
        avgEffectiveCacheReadTokens: average(cacheReads),
        medianEffectiveCacheReadTokens: safeMedian(cacheReads),
        avgScatteredMatchTokens: average(scattered),
        firstBreakCategories,
        cost,
    };
}

/** What a replay's store, writer and story are built from. */
export interface ReplayWorldOptions {
    language: StoryLanguage;
    turns: number;
    seed: number;
    maxContext: number;
    maxResponse: number;
    automaticCachePoint: boolean;
    tokenizerFamily: TokenizerFamily;
    memoryMaxTokens?: number;
    windowTurns?: number;
    useDynamicSlot?: boolean;
    dir?: string;
    /** Left to the caller to dispose when given. */
    tokenizers?: Tokenizers;
}

/**
 * A replay's world: the story, a real resource store on a temp dir seeded with an empty chat, and the
 * real Structured Memory writer task service over a scripted model. The caller advances the chat with
 * `appendMessage` and `recordBefore`, and calls `dispose` when done.
 */
export function createReplayWorld(options: ReplayWorldOptions) {
    const { language, turns, seed, maxContext, maxResponse, automaticCachePoint, tokenizerFamily } = options;
    const story = generateStory({ language, turns, seed });

    const ownTokenizers = options.tokenizers === undefined;
    const tokenizers = options.tokenizers ?? createTokenizers({ rootDir: REPO_ROOT });
    const dir = mkdtempSync(path.join(options.dir ?? os.tmpdir(), "risu-cache-replay-"));
    const clock = { now: 1_000_000 };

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

    replace("personas", (personas: Record<string, unknown>[]) => [{ ...personas[0], name: story.names.persona }]);
    replace("presets", (presets: Record<string, unknown>[]) => [{ ...presets[0], maxResponse }]);
    replace("modelProfiles", (profiles: Record<string, unknown>[]) => [
        {
            ...profiles[0],
            modelId: "reverse_proxy",
            forceReplaceUrl: "https://mock.test/v1/chat/completions",
            customProxyRequestModel: "scripted-model",
            customAPIFormat: LLMFormat.OpenAICompatible,
            credentialId: "proxy",
            customTokenizer: tokenizerFamily,
            maxContext,
        },
    ]);
    replace("providers", (providers: Record<string, unknown>) => ({
        ...providers,
        requestRetrys: 0,
        useStreaming: false,
        banCharacterset: [],
        automaticCachePoint,
    }));
    replace("llmSecrets", (secrets: Record<string, unknown>) => ({
        ...secrets,
        supaMemoryKey: MEMORY_KEY,
        credentials: { proxy: { key: PROXY_KEY } },
    }));
    replace("credentials", () => [{ id: "proxy", name: "Proxy key", type: "custom" }]);
    const useDynamicSlot = options.useDynamicSlot ?? true;
    replace("memoryTranslateMedia", (section: Record<string, unknown>) => ({
        ...section,
        preferDynamicSlot: useDynamicSlot,
        hypaV3: false,
        hypav2: false,
        hanuraiEnable: false,
        hypaModel: "ada",
    }));
    replace("presets", (presets: Record<string, unknown>[]) => {
        const existing: PromptItem[] = Array.isArray(presets[0].promptTemplate)
            ? (presets[0].promptTemplate as PromptItem[])
            : [
                  { type: "plain", text: "", role: "system", type2: "main" },
                  { type: "description" },
                  { type: "lorebook" },
                  { type: "memory" },
                  { type: "chat", rangeStart: 0, rangeEnd: "end" },
                  { type: "postEverything" },
              ];
        const promptTemplate = useDynamicSlot
            ? insertDynamicSlotBeforeLastTurn(existing)
            : existing.filter((item) => item.type !== "dynamic");
        return [{ ...presets[0], promptTemplate }, ...presets.slice(1)];
    });

    const structuredOverrides = {
        ...PINNED_PRESET.structured,
        ...(options.windowTurns !== undefined ? { windowTurns: options.windowTurns } : {}),
    };
    const budgetOverrides =
        options.memoryMaxTokens !== undefined
            ? {
                  budgetMode: "tokens" as const,
                  memoryBudgetTokens: options.memoryMaxTokens,
                  lookaheadHeadroomTokens: 0,
                  extraSummarizationTokens: 0,
              }
            : {};
    replace("hypaV3Presets", (data: { items: { settings: Record<string, unknown> }[] }) => ({
        ...data,
        items: [
            {
                ...data.items[0],
                settings: {
                    ...data.items[0].settings,
                    ...PINNED_PRESET,
                    ...budgetOverrides,
                    structured: {
                        ...((data.items[0].settings.structured as Record<string, unknown> | undefined) ?? {}),
                        ...structuredOverrides,
                    },
                },
            },
        ],
    }));
    replace("ui", (data: Record<string, unknown>) => ({ ...data, memoryAlgorithmType: "structuredMemory" }));

    store.put(
        kind("characters"),
        CHARACTER_ID,
        {
            chaId: CHARACTER_ID,
            type: "character",
            name: story.names.character,
            firstMessage: story.names.greeting,
            desc: "",
            globalLore: [],
            supaMemory: true,
        },
        null,
    );
    // Start with an empty chat (greeting only), then advance turn by turn.
    store.applyChanges({
        chats: [
            {
                characterId: CHARACTER_ID,
                chatId: CHAT_ID,
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            id: CHAT_ID,
                            name: story.language,
                            fmIndex: -1,
                            memoryMode: "structuredMemory",
                            message: [],
                            modelPresetId,
                            promptPresetId: presetId,
                            bindedPersona: personaId,
                        } as unknown as Chat,
                    },
                ],
            },
        ],
    });

    const chatUpstream = createScriptedChat({ story, clock });
    const embeddingsUpstream = createScriptedEmbeddings();
    const tokens = createTokenCounter({ tokenizers });
    const registry = createLlmRequests({
        store,
        kinds,
        tokens,
        vertexTokens: { get: async () => "vertex-token", clear() {} } as never,
        claudeObserver: { register() {}, reset() {}, dispose() {} } as never,
        parentCallback: () => null,
        fetchImpl: chatUpstream.fetchImpl,
    });
    const cache = createVectorCache({ file: path.join(dir, "vectors.sqlite"), now: () => clock.now });
    const hostDeps: MemoryTaskHostDeps = {
        llm: { runInJob: (spec) => registry.runInJob(spec) },
        embeddings: createEmbeddings({
            cache,
            transformers: {} as TransformersService,
            fetchImpl: embeddingsUpstream.fetchImpl,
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
    const gate: MaintenanceGate = {
        active: false,
        assertOpen() {},
        enter() {
            return () => {};
        },
    };
    const service = createMemoryTasks({
        store,
        kinds,
        gate,
        hostDeps,
        now: () => clock.now,
        limits: { drainWaitMs: 1000 },
    });
    const waiters: { test: (event: MemoryTaskEvent) => boolean; resolve: (event: MemoryTaskEvent) => void }[] = [];
    service.onStatus((event) => {
        for (const waiter of [...waiters]) {
            if (waiter.test(event)) {
                waiters.splice(waiters.indexOf(waiter), 1);
                waiter.resolve(event);
            }
        }
    });
    const placementStore = createPlacementStore({ now: () => clock.now });
    store.onChatInvalidated((notice) => {
        service.invalidate(notice);
        placementStore.invalidateChat(notice.characterId, notice.id);
    });
    store.onMessagesChanged((notice) => reconcileMessageChanges(store, notice));

    const nextTerminal = () =>
        new Promise<MemoryTaskEvent>((resolve) =>
            waiters.push({ test: (event) => TERMINAL.has(event.status.state), resolve }),
        );

    const chatRef = { chaId: CHARACTER_ID, chatId: CHAT_ID };
    const loadScope = (): JobScope =>
        loadJobScope(store, kinds, {
            characterId: CHARACTER_ID,
            chatId: CHAT_ID,
            presetId,
            modelPresetId,
            personaId,
            input: "",
            chatRevision: store.chatRevision(CHARACTER_ID, CHAT_ID) ?? "",
        } satisfies GenerationContext);

    const taskBase = (scope: JobScope): MemoryTaskBase => ({
        chatRef,
        epoch: store.epoch(),
        admittedRevision: scope.chatRevision,
        sourceGeneration: scope.chatSourceGeneration ?? 0,
        speakerId: null,
        binding: {
            presetId: scope.promptPreset.id,
            modelPresetId: scope.modelPreset.id,
            personaId: scope.effectivePersona.id,
        },
        effective: { presetId: scope.promptPreset.id, modelPresetId: scope.modelPreset.id, fromChain: false },
        maxContext,
        maxResponse,
        tokenPolicy: memoryTokenPolicy(scope, 0),
        settingsFingerprint: memorySettingsFingerprint(scope),
    });

    const appendMessage = (message: Message) => {
        store.applyChanges({
            chats: [
                {
                    characterId: CHARACTER_ID,
                    chatId: CHAT_ID,
                    baseRevision: store.chatRevision(CHARACTER_ID, CHAT_ID)!,
                    ops: [{ op: "append", messages: [message], anchor: { end: true } }],
                },
            ],
        });
    };

    const recordBefore = async (confirmedBefore: string) => {
        const scope = loadScope();
        const input: StructuredMemoryTaskInput = { ...taskBase(scope), kind: "structuredMemory", confirmedBefore };
        const terminal = nextTerminal();
        service.handOff(input);
        const event = await terminal;
        if (event.status.state !== "done") {
            throw new Error(`Structured memory task ended ${event.status.state}: ${JSON.stringify(event.status)}`);
        }
        await service.drain();
    };

    const effectiveStructured = normalizeStructuredMemorySettings(structuredOverrides);

    const dispose = async () => {
        service.beginShutdown();
        await service.drain();
        await registry.dispose();
        cache.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
        if (ownTokenizers) {
            await tokenizers.dispose();
        }
    };

    return {
        story,
        tokenizers,
        tokenizerFamily,
        maxContext,
        clock,
        kinds,
        store,
        kind,
        replace,
        hostDeps,
        service,
        placementStore,
        chatRef,
        loadScope,
        taskBase,
        appendMessage,
        recordBefore,
        effectiveStructured,
        dispose,
    };
}

export type ReplayWorld = ReturnType<typeof createReplayWorld>;

/** What `assembleReplayTurn` hands a caller that changes the assembly host. */
export interface ReplayTurnContext {
    scope: JobScope;
    chat: Chat;
    owner: character;
}

/**
 * One send's real `assemblePrompt` over the chat as `scope` holds it (default: as stored now). The
 * memory job is read-only (no task service, no task input), so assembling writes nothing to the
 * store, and the same turn can be assembled any number of times. The Structured Memory placement is
 * read from `placementStore` and left to the caller to commit. `adaptHost` may replace host services.
 */
export async function assembleReplayTurn(
    world: ReplayWorld,
    arg: {
        turn: number;
        /** The send's simulated time (ms). */
        replayNow: number;
        scope?: JobScope;
        placementStore: StructuredMemoryPlacementStore;
        placementPolicy?: Partial<PlacementPolicy>;
        adaptHost?: (host: AssemblyHost, context: ReplayTurnContext) => AssemblyHost;
    },
) {
    const { store, tokenizers, tokenizerFamily, maxContext, hostDeps, chatRef, taskBase, effectiveStructured } = world;
    const { turn, replayNow, placementStore } = arg;
    const scope = arg.scope ?? world.loadScope();
    if (scope.db.maxContext !== maxContext) {
        throw new Error(`Expected scope.db.maxContext=${maxContext}, got ${scope.db.maxContext}`);
    }
    const chat = scopeChat(scope)!;
    const owner = scope.db.characters.find((entry) => entry?.chaId === scope.characterId);
    if (!owner || owner.type !== "character") {
        throw new Error(`Missing character ${scope.characterId} in replay scope`);
    }
    const { host: memoryHost } = createMemoryTaskHost({
        scope,
        input: taskBase(scope),
        deps: hostDeps,
        signal: new AbortController().signal,
        fence: () => {},
    });
    const promptTokenizer = new ChatTokenCounter(3, "noName", {
        count: (text) => tokenizers.count(tokenizerFamily, text),
        supportsInlayImage: () => true,
        mainModel: () => resolveModelInfo(scope.db.aiModel),
        gptVisionQuality: () => "high",
    });

    const placementScope: PlacementScopeKey = {
        chaId: CHARACTER_ID,
        chatId: CHAT_ID,
        epoch: store.epoch(),
        settingsFingerprint: memorySettingsFingerprint(scope),
        modelKey: getGenerationModelString(scope.db),
        useDynamicSlot:
            Array.isArray(scope.db.promptTemplate) && scope.db.promptTemplate.some((item) => item.type === "dynamic"),
    };
    let preStripFormated: OpenAIChat[] = [];
    const memoryJob: AssemblyMemoryJob = {
        preview: false,
        input: true,
        tasks: false,
        sourceGeneration: () => scope.chatSourceGeneration,
        vectorInput: () => taskBase(scope),
        readSource: () => ({
            messages: chat.message,
            fmIndex: chat.fmIndex,
            greeting: chat.firstMessageDisabled ? undefined : owner.firstMessage,
        }),
        blockingReason: () => null,
        confirmGap: async () => "continue",
        markStopped() {},
        acquireWriter: async () => ({ release() {} }),
        openRun: () => ({ update() {}, close() {}, registerStop: () => null }),
        taskInput: () => null,
        structuredMemory: {
            records: () => readMemoryRecords(store, CHARACTER_ID, CHAT_ID),
            taskInput: () => null,
            recordGap: async () => null,
            placement: {
                previous: placementStore.get(placementScope),
                now: replayNow,
                ...(arg.placementPolicy ? { policy: arg.placementPolicy } : {}),
            },
        },
    };

    const baseHost: AssemblyHost = {
        db: scope.db,
        owner,
        speaker: owner,
        chatRef,
        parse: (text) => text,
        chat: () => chat,
        findCharacter: () => owner,
        userName: () => scope.effectivePersona.name,
        personaPrompt: () => scope.effectivePersona.personaPrompt,
        activateLore: async () => ({
            actives: [],
            matchLog: [],
            budget: { used: 0, limit: 0, rejectedCount: 0, rejectedTokens: 0, rejected: [] },
            scanned: [],
        }),
        scripts: {
            process: async (_char, data) => ({ data, emoChanged: false }),
            editRequest: async (_char, messages) => messages,
        },
        runStartTrigger: async () => null,
        runEditRequest: async (messages) => {
            preStripFormated = messages.map((entry) => ({ ...entry }));
            return messages;
        },
        readInlay: async () => null,
        readAsset: async () => null,
        moduleAssets: () => [],
        moduleToggles: () => "",
        runCurrentChatFunction() {},
        setLastMemory() {},
        memoryTrim: { enabled: () => false, confirm: async () => "trim" },
        memory: memoryHost,
        writeMemory() {},
        endMemoryProgress() {},
        stage() {},
        captionImage: async () => {
            throw new Error("Unexpected image caption during cache replay");
        },
        tokenizer: promptTokenizer,
        tokenScope: tokenizerFamily,
        getModelInfo: (id) => resolveModelInfo(id),
        fence() {},
        memoryJob,
    };

    const assemblyHost = arg.adaptHost ? arg.adaptHost(baseHost, { scope, chat, owner }) : baseHost;

    // No `stopOverLoreBudget`: production passes it unless the chat turned the lore budget warning off
    // (`ui.loreBudgetStop`), and a send it stops is not a request. The replay is a chat with the warning
    // off, where entries over the budget are left out and the send goes on.
    const assembled = await assemblePrompt(assemblyHost, {
        chatAdditonalTokens: 3,
        continue: false,
        generationId: `cache-replay-t${turn}`,
        stageTimings: { stage1Duration: 0, stage2Duration: 0 },
    });
    if (assembled.type !== "prompt") {
        throw new Error(`assemblePrompt failed on turn ${turn}: ${JSON.stringify(assembled)}`);
    }
    return { assembled, preStripFormated, placementScope, scope };
}

/**
 * Replays a deterministic story turn by turn through real Structured Memory prompt assembly and
 * writer commits, collecting per-turn and aggregate prompt-cache diagnostics for Anthropic and OpenAI.
 */
export async function runCacheReplay(options: CacheReplayOptions = {}): Promise<CacheReplayResult> {
    const language: StoryLanguage = options.language ?? "ko";
    const turns = options.turns ?? 30;
    const seed = options.seed ?? 1;
    const replayStartTurn = Math.max(1, options.replayStartTurn ?? 1);
    const replayEndTurn = Math.min(turns, options.replayEndTurn ?? turns);
    if (replayStartTurn > replayEndTurn) {
        throw new Error(`Invalid replay range: start ${replayStartTurn} > end ${replayEndTurn}`);
    }
    const maxContext = options.maxContext ?? 131072;
    const maxResponse = options.maxResponse ?? 400;
    const automaticCachePoint = options.automaticCachePoint ?? true;
    const models: Record<CacheProvider, string> = {
        anthropic: options.models?.anthropic ?? "claude-sonnet-4-5",
        openai: options.models?.openai ?? "gpt-4.1",
    };
    const tokenizerFamily: TokenizerFamily = options.tokenizerFamily ?? "claude";
    const turnIntervalMs = Math.max(0, Math.floor(options.turnIntervalMs ?? 30_000));
    const world = createReplayWorld({
        language,
        turns,
        seed,
        maxContext,
        maxResponse,
        automaticCachePoint,
        tokenizerFamily,
        memoryMaxTokens: options.memoryMaxTokens,
        windowTurns: options.windowTurns,
        useDynamicSlot: options.useDynamicSlot,
        dir: options.dir,
        tokenizers: options.tokenizers,
    });
    const { story, tokenizers, clock, store, placementStore, appendMessage, recordBefore, effectiveStructured } = world;

    const providerTokenizers: Record<CacheProvider, PromptTokenizer> = {
        anthropic: makeProviderTokenizer(tokenizers, "claude"),
        openai: makeProviderTokenizer(tokenizers, "o200k_base"),
    };

    const turnResults: CacheReplayTurnResult[] = [];
    let prevTrackedItems: TrackedMemoryItem[] | null = null;
    const prevSnapshot: Record<CacheProvider, PromptSnapshot | null> = { anthropic: null, openai: null };
    const prevTurnNumber: Record<CacheProvider, number | null> = { anthropic: null, openai: null };
    const lastHit: Record<CacheProvider, { turn: number; snapshot: PromptSnapshot } | null> = {
        anthropic: null,
        openai: null,
    };

    try {
        for (let t = 1; t <= replayEndTurn; t++) {
            const turn = story.turns[t - 1];
            const replayNow = 1_000_000 + (t - 1) * turnIntervalMs;
            clock.now = Math.max(clock.now, replayNow);
            appendMessage({ chatId: turn.userId, role: "user", data: turn.user });

            if (t >= replayStartTurn) {
                const { assembled, preStripFormated, placementScope } = await assembleReplayTurn(world, {
                    turn: t,
                    replayNow,
                    placementStore,
                    placementPolicy: options.placementPolicy,
                });
                if (assembled.memoryPlacement) {
                    placementStore.commit(placementScope, assembled.memoryPlacement);
                }

                const manifestItems = assembled.generationInfo.context?.memory?.items ?? [];
                const trackedItems = extractTaggedMemoryItems(preStripFormated, manifestItems);
                const itemsDiff = prevTrackedItems ? compareMemoryItems(prevTrackedItems, trackedItems) : null;
                prevTrackedItems = trackedItems;

                const entryCategories = classifyPromptEntries(assembled.formated);
                const snapshot: PromptSnapshot = {
                    formated: assembled.formated.map((entry) => ({ ...entry })),
                    entryCategories,
                };

                // Count memory card tokens and raw history tokens separately for replay summary stats.
                let memoryCardTokens = 0;
                let rawHistoryTokens = 0;
                for (let i = 0; i < assembled.formated.length; i++) {
                    const entry = assembled.formated[i];
                    const cat = entryCategories[i];
                    if (cat === "memory_prefix" || cat === "memory_volatile") {
                        memoryCardTokens += await tokenizers.count(tokenizerFamily, entry.content);
                    } else if (cat === "raw_history" || cat === "latest_user") {
                        rawHistoryTokens += await tokenizers.count(tokenizerFamily, entry.content);
                    }
                }

                const providerResults = {} as Record<CacheProvider, ProviderTurnDiagnostics>;
                for (const provider of PROVIDERS) {
                    const modelId = models[provider];
                    const providerTokenizer = providerTokenizers[provider];
                    const vsPrevious = await comparePromptRequests({
                        baseline: prevSnapshot[provider],
                        target: snapshot,
                        provider,
                        modelId,
                        tokenizer: providerTokenizer,
                    });

                    let vsLastHit: ProviderTurnDiagnostics["vsLastHit"] = null;
                    const hitAnchor = lastHit[provider];
                    if (hitAnchor) {
                        const diff =
                            hitAnchor.turn === prevTurnNumber[provider]
                                ? vsPrevious
                                : await comparePromptRequests({
                                      baseline: hitAnchor.snapshot,
                                      target: snapshot,
                                      provider,
                                      modelId,
                                      tokenizer: providerTokenizer,
                                  });
                        vsLastHit = { baselineTurn: hitAnchor.turn, diff };
                    }

                    providerResults[provider] = { vsPrevious, vsLastHit };
                    if (vsPrevious.tokenMetrics.cacheHit || (vsLastHit?.diff.tokenMetrics.cacheHit ?? false)) {
                        lastHit[provider] = { turn: t, snapshot };
                    }
                    prevSnapshot[provider] = snapshot;
                    prevTurnNumber[provider] = t;
                }

                const records = readMemoryRecords(store, CHARACTER_ID, CHAT_ID);
                turnResults.push({
                    turn: t,
                    recordedEvents: records.events.length,
                    recordedPages: records.pages.length,
                    recordedThreads: records.threads.length,
                    memoryItemCount: trackedItems.length,
                    memoryCardTokens,
                    rawHistoryTokens,
                    promptEntryCount: assembled.formated.length,
                    trackedItems,
                    itemsDiff,
                    prefixRebuilt: assembled.memoryPlacement?.rebuilt ?? false,
                    compactionCount: assembled.memoryPlacement?.compactionCount ?? 0,
                    rawBufferTrimmed: assembled.memoryPlacement?.rawBufferTrimmed ?? false,
                    rawBufferTokens: assembled.memoryPlacement?.rawBufferTokens ?? 0,
                    coalescedReason: assembled.memoryPlacement?.coalescedMaintenance?.reason ?? null,
                    estimatedTtlExpired: assembled.memoryPlacement?.cacheExpiryEstimate?.expired ?? false,
                    providers: providerResults,
                });
            }

            appendMessage({ chatId: turn.charId, role: "char", data: turn.char });
            // Live play confirms turns prior to the latest user message after the turn's reply finishes.
            if (t >= 2) {
                await recordBefore(turn.userId);
            }
        }
    } finally {
        await world.dispose();
    }

    const comparable = turnResults.slice(1);
    const itemChangeCounts: Record<MemoryItemChangeCategory | "excluded", number> = {
        unchanged: 0,
        order_only: 0,
        relative_time_only: 0,
        content_changed: 0,
        added: 0,
        excluded: 0,
    };
    const itemChangeTokens: Record<MemoryItemChangeCategory | "excluded", number> = {
        unchanged: 0,
        order_only: 0,
        relative_time_only: 0,
        content_changed: 0,
        added: 0,
        excluded: 0,
    };
    for (const row of comparable) {
        if (!row.itemsDiff) continue;
        for (const key of Object.keys(itemChangeCounts) as (MemoryItemChangeCategory | "excluded")[]) {
            itemChangeCounts[key] += row.itemsDiff.counts[key];
            itemChangeTokens[key] += row.itemsDiff.tokens[key];
        }
    }

    const providerSummaries = {} as Record<CacheProvider, ProviderReplaySummary>;
    for (const provider of PROVIDERS) {
        providerSummaries[provider] = summarizeProviderComparisons(
            provider,
            models[provider],
            turnResults.map((row) => row.providers[provider].vsPrevious),
            comparable.map((row) => row.providers[provider].vsPrevious),
        );
    }

    return {
        conditions: {
            language,
            turns,
            seed,
            replayStartTurn,
            replayEndTurn,
            maxContext,
            maxResponse,
            memoryMaxTokens: options.memoryMaxTokens ?? null,
            windowTurns: effectiveStructured.windowTurns,
            useDynamicSlot: options.useDynamicSlot ?? true,
            automaticCachePoint,
            models,
            tokenizerFamily,
            turnIntervalMs,
        },
        summary: {
            turnsReplayed: turnResults.length,
            comparableTurns: comparable.length,
            prefixRebuilds: comparable.filter((row) => row.prefixRebuilt).length,
            compactionCount: turnResults.at(-1)?.compactionCount ?? 0,
            rawBufferTrims: comparable.filter((row) => row.rawBufferTrimmed).length,
            coalescedTurns: comparable.filter((row) => row.coalescedReason !== null).length,
            estimatedTtlExpiries: comparable.filter((row) => row.estimatedTtlExpired).length,
            providers: providerSummaries,
            itemChangeCounts,
            itemChangeTokens,
            memoryCardTokens: rangeStats(turnResults.map((row) => row.memoryCardTokens)),
            rawHistoryTokens: rangeStats(turnResults.map((row) => row.rawHistoryTokens)),
        },
        turns: turnResults,
    };
}
