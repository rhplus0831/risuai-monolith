import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { Database } from "../../../shared/database.ts";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import type { SerializableHypaV3Data, SerializableSummary } from "../../../shared/memory.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import type { CachedVector, VectorCache } from "../data/vectorCache.ts";
import type { requestDataResponse } from "../llm/request.ts";
import { createEmbeddings } from "../prompt/embeddings.ts";
import type { MemoryHost, MemoryTokenizer } from "../prompt/memory/host.ts";
import {
    executeHypaV3Plan,
    type HypaV3Checkpoint,
    type HypaV3ExecutionResult,
    type HypaV3Plan,
    type HypaV3Prepared,
    type HypaV3PrepareOptions,
    planHypaV3Summaries,
    prepareHypaV3,
} from "../prompt/memory/hypav3.ts";
import { createSharedScriptCache } from "../prompt/scripts.ts";
import { runRegexOp } from "../scripts/worker.ts";
import {
    countTokens,
    createWorld,
    defaultCurrentTokens,
    makeChats,
    type Outcome,
    type Scenario,
    scenarios,
    tokenizeChat,
    USER_NAME,
} from "./fixtures/memory/scenarios.ts";
import { UNHURRIED_HYPAV3_SEPARATOR } from "./unhurriedLimits.ts";

const FIXTURE = path.join(import.meta.dirname, "fixtures/memory/algorithms.json");
export const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as { cases: Record<string, Outcome> };

export type World = ReturnType<typeof createWorld>;

/** The world's vector store as the server's cache (vectors only, as the server stores them). */
function worldCache(world: World): VectorCache {
    return {
        get: (key) => world.cache.get(key) as CachedVector | null,
        getMany(keys) {
            return keys.map((key) => this.get(key));
        },
        hasMany: (keys) => keys.map((key) => world.cache.get(key) != null),
        set: (key, vector) => world.cache.set(key, vector),
        generation: () => 0,
        sync: () => {},
        clear: () => {},
        close: () => {},
        stats: () => ({ bytes: 0, rows: 0 }),
    };
}

type HostOptions = {
    /** Holds each summary answer (by request index) until the test releases it. */
    hold?: (index: number) => Promise<void>;
};

export function hostOf(scenario: Scenario, world: World, options: HostOptions = {}): MemoryHost {
    const before = (scenario.presetsBefore ?? []).map((settings, i) => createHypaV3Preset(`Before ${i}`, settings));
    const selected = createHypaV3Preset("Selected", scenario.preset ?? {});
    Object.assign(world.db, { hypaV3Presets: [...before, selected], hypaV3PresetId: selected.id });
    const signal = new AbortController().signal;
    const embeddings = createEmbeddings({
        cache: worldCache(world),
        transformers: {
            runEmbedding: (texts, model) => world.embed(texts, model),
            runSummarizer: async () => "",
            runImageCaption: async () => "",
            runTextGeneration: async () => "",
            dispose: async () => {},
        },
        fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
            const answer = await world.http(String(url), JSON.parse(String(init?.body ?? "null")));
            return new Response(JSON.stringify(answer.data), { status: answer.status });
        }) as typeof fetch,
    }).forJob({ db: world.db as never, supaMemoryKey: "memory-key", signal });
    let requests = 0;
    return {
        db: world.db as unknown as Database,
        tokenize: async (text) => countTokens(text),
        request: async (formated) => {
            const index = requests++;
            const answer = (await world.request(formated)) as requestDataResponse;
            await options.hold?.(index);
            return answer;
        },
        completions: (body) => world.completions(body),
        summarizer: (text) => world.summarizer(text),
        embeddings,
        sharedScriptCache: createSharedScriptCache(),
        regex: async (op) => runRegexOp(op),
        separatorLimits: UNHURRIED_HYPAV3_SEPARATOR,
        parse: (text) => text,
        parseChatML: () => null,
        userName: () => USER_NAME,
        progress: (payload) => world.progress(payload),
        random: () => world.random(),
        redact: (text) => text,
        fence: () => {},
        signal,
    };
}

type Run = {
    world: World;
    host: MemoryHost;
    chats: OpenAIChat[];
    prepared: HypaV3Prepared;
    plan: HypaV3Plan;
    execution: HypaV3ExecutionResult;
    /** The `memory` requests made while the plan ran. */
    executeRequests: number;
};

/** Prepares, plans, and executes a scenario through the parts; the scenario must pass the settings check. */
export async function runParts(scenario: Scenario, options: HostOptions = {}): Promise<Run> {
    const world = createWorld(scenario);
    const host = hostOf(scenario, world, options);
    const chats = structuredClone(scenario.chats);
    const currentTokens = scenario.currentTokens ?? (await defaultCurrentTokens(chats));
    const room = structuredClone(scenario.room) as never;
    const outcome = await prepareHypaV3(host, chats, currentTokens, scenario.maxContextTokens, room, {
        tokenizeChat,
    });
    if (!outcome.ok) {
        throw new Error(outcome.result.error);
    }
    const prepared = outcome.prepared;
    const plan = await planHypaV3Summaries(prepared);
    expect(world.log.requests).toHaveLength(0);
    const execution = await executeHypaV3Plan(host, prepared, plan);
    return { world, host, chats, prepared, plan, execution, executeRequests: world.log.requests.length };
}

export const scenarioNamed = (name: string): Scenario => {
    const scenario = scenarios.find((candidate) => candidate.name === name);
    if (!scenario) {
        throw new Error(`no scenario ${name}`);
    }
    return scenario;
};

export const EXPERIMENTAL_PRESET = {
    useExperimentalImpl: true,
    summarizationRequestsPerMinute: 1000,
    summarizationMaxConcurrent: 1,
    embeddingRequestsPerMinute: 1000,
    embeddingMaxConcurrent: 1,
};

export function registerHypaV3ConsoleHooks() {
    beforeEach(() => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "debug").mockImplementation(() => {});
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });
}

export const TOKENS = 10;
/** Every entry costs the same: the counts below read off the message counts. */
export const flat: MemoryTokenizer = { tokenizeChat: async () => TOKENS };
export const CONTEXT = 100;
/** The standard preset of these cases: two messages per window, a two-message tail, recent selection only. */
export const HOOKED_PRESET = {
    maxChatsPerSummary: 2,
    queryChatCount: 2,
    recentMemoryRatio: 1,
    similarMemoryRatio: 0,
    memoryTokensRatio: 0.4,
};
export const stored = (memos: string[], text: string): SerializableSummary => ({
    text,
    chatMemos: memos,
    isImportant: false,
    tags: [],
});

type Setup = {
    world: World;
    host: MemoryHost;
    controller: AbortController;
    chats: OpenAIChat[];
    prepared: HypaV3Prepared;
    plan: HypaV3Plan;
};

/**
 * A scenario prepared and planned on the flat tokenizer, with a host whose `fence` throws once its
 * signal is aborted (the job's fence) and whose summary answers `hold` can delay.
 */
export async function setUp(
    scenario: Scenario,
    options: { hold?: (index: number) => Promise<void>; prepare?: HypaV3PrepareOptions; lookahead?: boolean } = {},
): Promise<Setup> {
    const world = createWorld(scenario);
    const controller = new AbortController();
    const host: MemoryHost = {
        ...hostOf(scenario, world, { hold: options.hold }),
        signal: controller.signal,
        fence: () => {
            if (controller.signal.aborted) {
                throw new Error("aborted by the job");
            }
        },
    };
    const chats = structuredClone(scenario.chats);
    const outcome = await prepareHypaV3(
        host,
        chats,
        scenario.currentTokens!,
        scenario.maxContextTokens,
        structuredClone(scenario.room) as never,
        flat,
        options.prepare,
    );
    if (!outcome.ok) throw new Error(outcome.result.error);
    const plan = await planHypaV3Summaries(outcome.prepared, { lookahead: options.lookahead });
    expect(plan.error).toBeUndefined();
    return { world, host, controller, chats, prepared: outcome.prepared, plan };
}

/** A stored memory value and the checkpoint hook that writes to it through the checkpoint's merge. */
export function fakeStore(initial: SerializableHypaV3Data | null | undefined) {
    const store = {
        value: structuredClone(initial) as SerializableHypaV3Data | null | undefined,
        commits: 0,
        checkpoints: [] as HypaV3Checkpoint[],
    };
    const checkpoint = (write: HypaV3Checkpoint): "committed" | "skipped" => {
        store.checkpoints.push(write);
        const merged = write.merge(store.value);
        if (!merged) {
            return "skipped";
        }
        store.value = structuredClone(merged);
        store.commits++;
        return "committed";
    };
    return { store, checkpoint };
}

/** A summarizing scenario on the flat tokenizer: `n` messages, `currentTokens` incoming. */
export const flatScenario = (name: string, currentTokens: number, extra: Partial<Scenario> = {}): Scenario => ({
    name,
    algorithm: "v3",
    preset: HOOKED_PRESET,
    chats: makeChats(14),
    room: {},
    char: { type: "character", name: "Mira" },
    maxContextTokens: CONTEXT,
    currentTokens,
    ...extra,
});

export const EXPERIMENTAL_HOOKED = { ...HOOKED_PRESET, ...EXPERIMENTAL_PRESET };
