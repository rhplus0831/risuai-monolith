import type { CbsUsage } from "../../../shared/cbs/limits.ts";
import type { GenerationErrorStage, MemoryGapChoice, MemoryTaskService, SkippedHook } from "../../../shared/jobs.ts";
import type { character, Chat } from "../../../shared/database.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { createScriptCache } from "../../../shared/scripts/regex.ts";
import type { triggerscript } from "../../../shared/triggers.ts";
import type { ResourceKindRegistry } from "../data/kinds.ts";
import type { ResourceStore } from "../data/resourceStore.ts";
import type { LlmRequests } from "../llm/requests.ts";
import { createLuaBindings, type LuaBindings, LuaJobFatalError, type LuaWorkingCopy } from "../lua/bindings.ts";
import { createCommandExecutor } from "../prompt/commands.ts";
import type { EmbeddingsService } from "../prompt/embeddings.ts";
import type { MemoryVectorWarmer } from "../prompt/memory/memoryTasks.ts";
import type { DynamicSectionStore } from "../prompt/dynamicSection.ts";
import type { LoreSnapshotStore } from "../prompt/lorePlacement.ts";
import type { StructuredMemoryPlacementStore } from "../prompt/memory/structured/placementState.ts";
import type { HypaV3SeparatorLimits } from "../prompt/memory/host.ts";
import type { DisplayReadTracker } from "../prompt/transformCache.ts";
import type { SharedScriptCache } from "../prompt/scripts.ts";
import type { InlayImageCache } from "../prompt/inlayImages.ts";
import type { TokenCounter } from "../prompt/tokens.ts";
import type { TransformersService } from "../prompt/transformers.ts";
import {
    createTriggerRuntime,
    hasRequestTriggers,
    MAX_TRIGGER_DEPTH,
    type TriggerArg,
    triggerChatCopy,
    TriggerEffectLimitError,
    type TriggerMode,
    type TriggerResult,
} from "../prompt/triggers.ts";
import type { RegexOp } from "../scripts/worker.ts";
import { createLuaBudget, type HostContext, type LuaBudget, type ScriptWorkerPool } from "../scripts/workerPool.ts";
import { jobModules, type ServerCbsTimeLimits } from "./cbsHost.ts";
import { applyTriggerChat, type OwnedGeneration } from "./chatResult.ts";
import { GenerationRunnerError, markFailure, type RunningJob } from "./generationJobs.ts";
import type { MessageGuard } from "./generationLock.ts";
import {
    cloneDetachedScope,
    loadJobScope,
    flushChatMetadata,
    type JobScope,
    refreshCharacter,
    refreshChat,
    scopeHistoryChat,
    scopeHistoryMessages,
} from "./jobScope.ts";
import { createJobToolState, type JobToolState } from "../mcp/jobTools.ts";
import type { DiagnosticsRecorder } from "../diagnostics/log.ts";
import type { McpRegistry } from "../mcp/registry.ts";
import type { PushService } from "../push/pushService.ts";
import type { CompletionHolds } from "../push/completionHolds.ts";
import type { TranslationRunner } from "../translation/runner.ts";

/**
 * Job-scoped script services shared by `server/src/jobs/commandRunner.ts` and
 * `server/src/prompt/runner.ts`. Lua and native triggers share the job's bindings, budget, fatal latch
 * and effect count. Pending metadata is flushed before snapshots, writes and callback barriers.
 */

/** Process services injected into each job; credentials stay in the request projection, never the tab's mirror. */
export type GenerationRunnerDeps = {
    store: ResourceStore;
    kinds: ResourceKindRegistry;
    rootDir: string;
    savePath: string;
    scriptWorkers: ScriptWorkerPool;
    sharedScriptCache?: SharedScriptCache;
    inlayImages?: InlayImageCache;
    llm: LlmRequests;
    tokens: TokenCounter;
    /** The embeddings of the memory algorithms and the similarity searches. */
    embeddings: EmbeddingsService;
    /** The local models: the summarizer and the image captioner of prompt assembly. */
    transformers: TransformersService;
    /** The remote MCP clients of the process; without them a job's requests offer no tools. */
    mcp?: McpRegistry;
    /** The generation lock: a trigger's reorder replaces the chat only while no message of it is generated. */
    lock: MessageGuard;
    /** The random source of `presetChain`, emotion shuffling, and HypaV3 summary shuffling (default `Math.random`). */
    random?: () => number;
    /** The translation runner a send hands its messages to. */
    translations?: Pick<TranslationRunner, "handOff">;
    /**
     * The detached memory task service a send hands its chat's HypaV3 summary or Structured Memory
     * writer input to when work is due or a manual start waits. Without it, HypaV3 summarizes inside
     * every job (blocking); a send's Structured Memory step selects stored records with no hand-off or
     * gap question (Record now runs the writer inside its job).
     */
    memoryTasks?: MemoryTaskService & Partial<MemoryVectorWarmer>;
    /** Process-local Structured Memory placement state for prefix reuse and output order stability. */
    memoryPlacement?: StructuredMemoryPlacementStore;
    /** Process-local lore snapshots for `promptSettings.loreCacheMode: "snapshot"`; without it every send starts one. */
    lorePlacement?: LoreSnapshotStore;
    /** Process-local sections of the `dynamic` card, which a send continues; without it every send composes one. */
    dynamicSections?: DynamicSectionStore;
    /** Web Push for chat completions; without it only the tab is notified. */
    push?: Pick<PushService, "send">;
    /** Holds requested Web Push completions until release or the deadline after the job ends. */
    completionHolds?: Pick<CompletionHolds, "hold">;
    /** The diagnostics journal (its caught faults). */
    diagnostics?: DiagnosticsRecorder;
    /** The trigger effect loop's monotonic clock for its yield (default `performance.now`; tests freeze or step it). */
    effectClock?: () => number;
    /** HypaV3's summary separator limits (MemoryHost.separatorLimits); tests lengthen the production defaults. */
    hypaV3SeparatorLimits?: HypaV3SeparatorLimits;
    /** The CBS wall times of every job, render and run (serverCbsLimits); tests lengthen the production defaults. */
    cbsTimeLimits?: ServerCbsTimeLimits;
};

/** Rejects with the signal's reason when it aborts first. */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
        promise.catch(() => {});
        return Promise.reject(signal.reason ?? new Error("request aborted"));
    }
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new Error("request aborted"));
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then(
            (value) => {
                signal.removeEventListener("abort", onAbort);
                resolve(value);
            },
            (error) => {
                signal.removeEventListener("abort", onAbort);
                reject(error);
            },
        );
    });
}

/**
 * What one send or command shares across its speakers and scripts: one aggregate Lua budget, its CBS
 * evaluation time, the effect count of its native triggers, the fatal abort (the first fatal host
 * failure stops the run in progress at once: the Lua hook raises, so a script that catches it cannot
 * go on writing), and the regex
 * scripts' cache.
 */
export type JobRunState = {
    budget: LuaBudget;
    /**
     * The no-memory trim question's outcome for the job (`AssemblyHost.memoryTrim`): the user's answer
     * (asked at most once a job), serving every later speaker and round, or "memory" once the owner's
     * memory was found or turned on. A chat's stored "don't ask again" is not kept here.
     */
    memoryTrim?: "memory" | "trim";
    /**
     * The memory gap question's outcome for the job (asked at most once a job): the user's choice
     * (a dismissed, timed-out, or disconnected question is `continue`), serving every later speaker
     * and round, or `stopped` once the owner stopped an initial summarization run (later speakers
     * and rounds select only).
     */
    memoryGap?: MemoryGapChoice | "stopped";
    /**
     * Structured Memory's writer already ran for an approved gap: a `generate` answer serves every
     * later speaker and round, but only the first of them records.
     */
    memoryGapRecorded?: boolean;
    /** The CBS evaluation time of the job, across its runs (`serverCbsLimits`). */
    cbsUsage: CbsUsage;
    effects: { count: number };
    fatalAbort: AbortController;
    runSignal: AbortSignal;
    /** The regex scripts' result cache of the job (the client keeps one per tab). */
    scriptCache: ReturnType<typeof createScriptCache>;
    /** The dynamic-asset matches of the job (the client's former `bestMatchCache`, one per tab). */
    assetMatches: Map<string, string>;
    /**
     * The emotions shown last per character (the tab's `CharEmotion` names when the job was created,
     * `context.client.emotions`, plus every emotion the job showed since), oldest first.
     */
    emotions: Map<string, string[]>;
    /** The auto-continue and resend rounds the job has run (at most `MAX_SEND_ROUNDS`). */
    rounds: { count: number; noticed?: boolean };
    /** The job's MCP tool sets and the tool calls its models asked for. */
    tools: JobToolState;
    /**
     * Where the send runner is: the stage a failure that names none gets (`runPromptSend`).
     */
    stage: GenerationErrorStage;
    /** The reply hooks skipped for want of an owner tab, in order (`done.skipped`). */
    skippedHooks: SkippedHook[];
    /** Delivered reply listeners that disconnected and cannot be replayed. */
    missedHooks: Extract<SkippedHook, { name: "chatOutput" }>[];
};

/**
 * Runs a script (Lua, a trigger, a plugin hook): a failure that names no stage yet is the script's.
 * A failure inside it that already names one (a write, a request) keeps it.
 */
export async function asScript<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (error) {
        throw markFailure(error, { stage: "script" });
    }
}

/** The auto-continue and resend rounds one job may run beyond its speakers' own turns. */
export const MAX_SEND_ROUNDS = 8;

/**
 * Shows an emotion of `chaId` (the client's `CharEmotion` update): the job's history gets the name
 * as the tab's store does (the oldest dropped when there are five), and the tab gets the notice.
 */
export function showEmotion(job: RunningJob, state: JobRunState, chaId: string, name: string, image: string): void {
    const list = emotionHistory(state, chaId);
    if (list.length > 4) {
        list.splice(0, 1);
    }
    list.push(name);
    job.channel.notice({ kind: "emotion", payload: { chaId, name, image } });
}

/** The job's list of the emotions shown last for `chaId` (the list itself: trimmed and extended in place). */
export function emotionHistory(state: JobRunState, chaId: string): string[] {
    let list = state.emotions.get(chaId);
    if (!list) {
        list = [];
        state.emotions.set(chaId, list);
    }
    return list;
}

/** `budget`: the job's aggregate Lua budget (the runners pass their pool's `createBudget()`). */
export function createJobRunState(job: RunningJob, budget: LuaBudget = createLuaBudget()): JobRunState {
    const fatalAbort = new AbortController();
    return {
        budget,
        cbsUsage: { usedMs: 0 },
        effects: { count: 0 },
        fatalAbort,
        runSignal: AbortSignal.any([job.signal, fatalAbort.signal]),
        scriptCache: createScriptCache(),
        assetMatches: new Map(),
        emotions: new Map(Object.entries(job.context.client?.emotions ?? {}).map(([id, names]) => [id, [...names]])),
        rounds: { count: 0 },
        tools: createJobToolState(),
        stage: "setup",
        skippedHooks: [],
        missedHooks: [],
    };
}

/** What a Lua run returned that its caller decides on (a fatal failure or an abort has already thrown). */
export type LuaOutcome = {
    res: unknown;
    stopSending: boolean;
    /** The script's own failure: where it failed (`undefined`: the pool, a crash, or no worker). */
    error?: { message: string; failedAt?: "load" | "dispatch"; timedOut?: boolean };
};

/**
 * One run's services: the bindings for its character (`runCharacterId`)
 * on the job's chat (`engineCharacterId`, the chat's owner), the native context, the Lua runner, the
 * trigger runtime with its command executor, and the native `request` trigger every request of the
 * bindings runs.
 */
export type RunSetup = {
    tracker?: DisplayReadTracker;
    scope: JobScope;
    bindings: LuaBindings;
    nativeCtx: HostContext;
    /** A Lua run on the job's chat (on `working` when given); throws a latched fatal failure or an abort. */
    runLua(
        code: string,
        options: { mode: string; lowLevelAccess: boolean; working?: LuaWorkingCopy; data?: unknown; meta?: unknown },
    ): Promise<LuaOutcome>;
    /** `runTrigger` of the trigger runtime. */
    runTrigger(char: character, mode: TriggerMode, arg: TriggerArg): Promise<TriggerResult | null | undefined>;
    /**
     * Run triggers on the chat as stored now (the history view during assembly) and apply edits.
     * A removed reroll carrier returns noReply. No registered triggers returns null. An unmatched
     * stage keeps the result without diffing and copies its fallback chat only on read.
     * Returns undefined when the chat is gone or the trigger returned nothing.
     */
    runOnCopy(
        char: character,
        mode: TriggerMode,
        arg?: Omit<TriggerArg, "chat">,
        options?: { generation?: OwnedGeneration },
    ): Promise<(TriggerResult & { noReply?: true }) | null | undefined>;
    /** Raises a latched fatal failure and fences the run. */
    check(): void;
};

/** The job's modules' triggers, each with its module's `lowLevelAccess`; callers add the character's own. */
export function moduleTriggers(scope: JobScope): triggerscript[] {
    return jobModules(scope).flatMap((module) =>
        (module?.trigger ?? []).map((trigger) => ({ ...trigger, lowLevelAccess: module.lowLevelAccess })),
    );
}

/** An alternative can transform text and its own state, but cannot publish effects or ask the tab to act. */
export function createDetachedRunSetup(
    liveJob: RunningJob,
    deps: GenerationRunnerDeps,
    liveState: JobRunState,
    baseline: JobScope,
    ids: { runCharacterId: string; engineCharacterId: string },
) {
    const notices: Parameters<RunningJob["channel"]["notice"]>[0][] = [];
    const refuseWrite = (): never => {
        throw new Error("A detached evaluation cannot write resources");
    };
    const job: RunningJob = {
        ...liveJob,
        context: structuredClone(liveJob.context),
        hooks: { ...structuredClone(liveJob.hooks), scripts: [] },
        channel: {
            notice: (notice) => {
                notices.push(notice);
            },
            ask: async () => ({ outcome: "answered", value: null }),
            callback: async () => ({ outcome: "refused", refusal: "unregistered" }),
        },
        write: refuseWrite,
        emit: () => {},
        emitRecords: () => [],
        setPendingFlush: () => {},
        setCallbackPreset: () => {},
    };
    const state = createJobRunState(job, liveState.budget);
    // Computational budgets remain job-wide; caches, variables, effects and notices are private.
    state.cbsUsage = liveState.cbsUsage;
    const scope = cloneDetachedScope(baseline);
    const setup = createRunSetup(job, deps, state, scope, ids);
    return { job, state, setup };
}

/** Binds Lua, native triggers and commands to the job's chat. */
export function createRunSetup(
    job: RunningJob,
    deps: GenerationRunnerDeps,
    state: JobRunState,
    scope: JobScope,
    ids: { runCharacterId: string; engineCharacterId: string },
    /** `frozen`: a render's snapshot (the script transform; `LuaBindingDeps.frozen`). */
    options: { frozen?: boolean; tracker?: DisplayReadTracker } = {},
): RunSetup {
    const { store, kinds } = deps;
    const tracker = options.tracker;
    const { characterId, chatId } = job.context;
    const flushMetadata = () => {
        if (!scope.detached) flushChatMetadata(job);
    };
    const bindings = createLuaBindings({
        tracker,
        job,
        scope,
        store,
        kinds,
        rootDir: deps.rootDir,
        savePath: deps.savePath,
        llm: deps.llm,
        tokens: deps.tokens,
        runCharacterId: ids.runCharacterId,
        engineCharacterId: ids.engineCharacterId,
        triggerId: job.context.triggerId ?? null,
        cbsUsage: state.cbsUsage,
        embeddings: deps.embeddings,
        ...(deps.mcp ? { mcp: { registry: deps.mcp, state: state.tools } } : {}),
        lock: deps.lock,
        onFatal: (error) => state.fatalAbort.abort(error),
        skipped: state.skippedHooks,
        ...(options.frozen ? { frozen: true } : {}),
        ...(deps.cbsTimeLimits ? { cbsTimeLimits: deps.cbsTimeLimits } : {}),
    });
    const { services } = bindings;
    const nativeCtx: HostContext = {
        access: "lowLevel",
        signal: state.runSignal,
        regex: (op: RegexOp) => untilAborted(deps.scriptWorkers.regex(op), state.runSignal),
    };
    const check = () => {
        const fatal = bindings.fatal();
        if (fatal) {
            throw fatal;
        }
        services.fence(nativeCtx);
    };

    const runLua: RunSetup["runLua"] = async (code, options) => {
        const run = async (): Promise<LuaOutcome> => {
            const result = await deps.scriptWorkers.runLua(
                {
                    code,
                    mode: options.mode,
                    lowLevelAccess: options.lowLevelAccess,
                    ...(options.data !== undefined ? { data: options.data } : {}),
                    ...(options.meta !== undefined ? { meta: options.meta } : {}),
                },
                { host: bindings.host, signal: state.runSignal, budget: state.budget },
            );
            if (result.volatile && tracker) tracker.volatile = true;
            flushMetadata();
            check();
            if (result.aborted) {
                throw services.latch(new LuaJobFatalError("request aborted"));
            }
            return {
                res: result.res,
                stopSending: result.stopSending,
                ...(result.error !== undefined
                    ? {
                          error: {
                              message: result.error,
                              ...(result.failedAt ? { failedAt: result.failedAt } : {}),
                              ...(result.timedOut ? { timedOut: true } : {}),
                          },
                      }
                    : {}),
            };
        };
        return asScript(() =>
            options.working ? bindings.withWorking(options.working, run) : bindings.withChatReadView(run),
        );
    };

    const storedCharacter = () => {
        if (!options.frozen && !scope.detached) {
            refreshCharacter(store, kinds, scope, characterId);
        }
        return scope.db.characters.find((entry) => entry?.chaId === characterId);
    };

    const runOnCopy: RunSetup["runOnCopy"] = async (char, mode, arg = {}, options = {}) => {
        flushMetadata();
        services.fence(nativeCtx);
        if (!refreshChat(store, scope)) {
            return undefined;
        }
        if (!runtime.hasTriggers(char)) {
            return null;
        }
        // Keep the metadata as of entry across the runtime's yield. Job writes replace message lists
        // and nested metadata, so only a selected run needs the detached baseline for reconciliation.
        const history = { ...scopeHistoryChat(scope)! };
        const baseline = { chat: history, revision: scope.chatRevision };
        const captureBaseline = () => {
            baseline.chat = structuredClone(history);
            return baseline.chat;
        };
        let noReply = false;
        const syncChat = (chat: Chat): Chat => {
            const outcome = applyTriggerChat({ job, store, scope, lock: deps.lock }, baseline, chat, options);
            noReply ||= !!outcome?.noReply;
            if (refreshChat(store, scope)) {
                // Later reconciliation starts here, so edits already committed cannot replay over a command.
                baseline.chat = structuredClone(scopeHistoryChat(scope)!) as Chat;
                baseline.revision = scope.chatRevision;
            }
            return triggerChatCopy(baseline.chat);
        };
        let result: TriggerResult | null | undefined;
        let threw = false;
        try {
            result = await asScript(() =>
                runtime.runTrigger(char, mode, { ...arg, chat: history, syncChat }, captureBaseline),
            );
        } catch (error) {
            threw = true;
            throw error;
        } finally {
            if (threw) {
                try {
                    flushMetadata();
                } catch {
                    // The flush has latched its failure; preserve the trigger's original error.
                }
            } else {
                flushMetadata();
            }
        }
        services.fence(nativeCtx);
        if (result && baseline.chat === history) {
            // No baseline was needed. Keep the refresh that reconciliation does after the yield.
            refreshChat(store, scope);
        } else if (result) {
            const outcome = applyTriggerChat({ job, store, scope, lock: deps.lock }, baseline, result.chat, options);
            if (noReply || outcome?.noReply) return { ...result, noReply: true };
        }
        return result;
    };

    /** `/trigger`: a manual run of the chat's character, as stored now (none in a group chat). */
    const runManual = async (triggerName: string, parentDepth: number) => {
        if (parentDepth >= MAX_TRIGGER_DEPTH) return;
        const owner = storedCharacter();
        if (!owner || owner.type === "group") {
            services.fence(nativeCtx);
            return;
        }
        await runOnCopy(owner, "manual", { manualName: triggerName, recursiveCount: parentDepth + 1 });
    };

    const executor = createCommandExecutor({
        services,
        ctx: nativeCtx,
        character: storedCharacter,
        historyMessages: (chat) => scopeHistoryMessages(scope, chat),
        runManualTrigger: runManual,
    });
    const runtime = createTriggerRuntime({
        tracker,
        services,
        chatRef: { chaId: characterId, chatId },
        ctx: nativeCtx,
        observeCharacterPatches: (listener) => bindings.observeCharacterPatches(listener),
        runLua: async (code, options) => {
            const outcome = await runLua(code, options);
            if (outcome.error) {
                // A failure inside the handler is the script's own (logged, as the client's former
                // `runScripted` caught it); a load failure, a spent budget, or a pool failure ends the job.
                if (outcome.error.failedAt !== "dispatch" || outcome.error.timedOut) {
                    throw new GenerationRunnerError(500, `Lua: ${outcome.error.message}`, { stage: "script" });
                }
                console.error("[Lua]", outcome.error.message);
            }
            return { stopSending: outcome.stopSending };
        },
        moduleTriggers: () => moduleTriggers(scope),
        templateDefaultVariables: scope.db.templateDefaultVariables,
        selectedPersonaPrompt: scope.db.personaPrompt ?? "",
        effectivePersonaId: scope.effectivePersona.id ?? null,
        runCommand: executor.processMultiCommand,
        effects: state.effects,
        ...(deps.effectClock ? { now: deps.effectClock } : {}),
    });

    // `requestChatData`'s `request` trigger: the chat owner's (none for a group), in display mode on
    // the chat as it is now, before every attempt; absent display data keeps the messages unchanged.
    bindings.setRequestTrigger(async (formated: OpenAIChat[]) => {
        const owner = scope.db.characters.find((entry) => entry?.chaId === characterId);
        if (!owner || owner.type === "group" || !services.chatExists()) {
            return formated;
        }
        let result: TriggerResult | null | undefined;
        try {
            if (!hasRequestTriggers(owner, moduleTriggers(scope))) {
                // Keep the runtime's cancellation turn before dispatch, including on a retry.
                await new Promise<void>((resolve) => setImmediate(resolve));
                services.fence(nativeCtx);
                return formated;
            }
            result = await runtime.runTrigger(owner, "request", {
                chat: services.liveChat(),
                displayMode: true,
                displayData: JSON.stringify(formated),
            });
        } catch (error) {
            markFailure(error, { stage: "script" });
            // The effect limit is the job's, not the script's: it ends the job (latched, so the request
            // and everything after it stop).
            if (error instanceof TriggerEffectLimitError) {
                throw services.latch(error);
            }
            throw error;
        }
        services.fence(nativeCtx);
        if (result?.displayData === undefined) {
            return formated;
        }
        const got = JSON.parse(result.displayData);
        if (!got || !Array.isArray(got)) {
            throw new Error("Invalid return");
        }
        return got as OpenAIChat[];
    });

    return {
        tracker,
        scope,
        bindings,
        nativeCtx,
        runLua,
        runTrigger: (char, mode, arg) => asScript(() => runtime.runTrigger(char, mode, arg)),
        runOnCopy,
        check,
    };
}

/** Admission snapshots are consumed once and revalidated synchronously by the scope loader. */
export function loadRunScope(job: RunningJob, deps: Pick<GenerationRunnerDeps, "store" | "kinds">): JobScope {
    return loadJobScope(deps.store, deps.kinds, job.context, { admission: job.takeAdmissionSnapshot?.() });
}
