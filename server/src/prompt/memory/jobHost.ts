import { randomUUID } from "node:crypto";
import { chatMemoryAlgorithm } from "../../../../shared/chatMemory.ts";
import type {
    MemoryBlockingReason,
    MemoryChatRef,
    MemoryTaskBase,
    SummaryWriterLease,
} from "../../../../shared/jobs.ts";
import { LLMFormat } from "../../../../shared/llm.ts";
import { ChatTokenCounter } from "../../../../shared/prompt/chatTokens.ts";
import { STRUCTURED_MEMORY_ALGORITHM, type StructuredMemoryStage } from "../../../../shared/structuredMemory.ts";
import type { RunningJob } from "../../jobs/generationJobs.ts";
import {
    type JobScope,
    memorySettingsFingerprint,
    memoryTokenPolicy,
    resolveScopeMemoryModel,
    scopeChat,
    structuredMemoryStagesUsePlugin,
} from "../../jobs/jobScope.ts";
import { type GenerationRunnerDeps, moduleTriggers, type RunSetup, untilAborted } from "../../jobs/runSetup.ts";
import { mainModelOf, mainModelTakesImages, tokenScopeFor } from "../../llm/settings.ts";
import type { AssemblyMemoryRun } from "../assemble.ts";
import type { EmbeddingEnv } from "../embeddings.ts";
import { hasRequestTriggers, parseChatML } from "../triggers.ts";
import type { MemoryHost } from "./host.ts";

/**
 * Job-side adapters between a running generation or memory command job and the server's memory
 * algorithms: task input bases, tab-dependency checks, `MemoryHost` bindings, prompt chat-token
 * counting, summary-writer lease acquisition, and `memoryProgress` run handles.
 */

/** What a memory task of either kind takes from a job on `scope`. */
export function jobMemoryTaskBase(arg: {
    job: RunningJob;
    scope: JobScope;
    sourceGeneration: number;
    speakerId: string | null;
    /** Whether the job's prompt preset is a `presetChain` pick. */
    fromChain: boolean;
    chatAdditionalTokens: number;
}): MemoryTaskBase {
    const { job, scope } = arg;
    return {
        chatRef: { chaId: job.context.characterId, chatId: job.context.chatId },
        epoch: job.epoch,
        admittedRevision: job.context.chatRevision,
        sourceGeneration: arg.sourceGeneration,
        speakerId: arg.speakerId,
        binding: {
            presetId: job.context.presetId ?? null,
            modelPresetId: job.context.modelPresetId ?? null,
            personaId: job.context.personaId ?? null,
        },
        effective: {
            presetId: scope.promptPreset.id,
            modelPresetId: scope.modelPreset.id,
            fromChain: arg.fromChain,
        },
        maxContext: scope.db.maxContext,
        maxResponse: scope.db.maxResponse,
        tokenPolicy: memoryTokenPolicy(scope, arg.chatAdditionalTokens),
        settingsFingerprint: memorySettingsFingerprint(scope),
    };
}

/** Why memory needs its tab: a Plugin base or requested Structured Memory stage model, a request trigger; or null. */
export function jobMemoryBlockingReason(
    scope: JobScope,
    stages?: readonly StructuredMemoryStage[],
): Exclude<MemoryBlockingReason, "gap"> | null {
    const resolved = resolveScopeMemoryModel(scope);
    if (resolved.kind === "resolved" && resolved.modelInfo.format === LLMFormat.Plugin) {
        return "pluginModel";
    }
    if (
        chatMemoryAlgorithm(scopeChat(scope)) === STRUCTURED_MEMORY_ALGORITHM &&
        structuredMemoryStagesUsePlugin(scope, stages)
    ) {
        return "pluginModel";
    }
    const stored = scope.db.characters.find((entry) => entry?.chaId === scope.characterId);
    return hasRequestTriggers(stored, moduleTriggers(scope)) ? "requestTrigger" : null;
}

/**
 * The memory algorithms' services of one run of a job (`memory-on-server`): the job's settings, its own
 * requests and embeddings, its chat's CBS, and its abort. `recoverLocalModelFailure` discards a refusal
 * the algorithm survived, and `onProgress` hears each `progress` notice.
 */
export function createJobMemoryHost(arg: {
    deps: GenerationRunnerDeps;
    setup: RunSetup;
    chatRef: MemoryChatRef;
    embeddingEnv: EmbeddingEnv;
    recoverLocalModelFailure?: () => void;
    onProgress?: (open: boolean) => void;
}): MemoryHost {
    const { deps, setup, chatRef, embeddingEnv } = arg;
    const { scope, nativeCtx } = setup;
    const { services, evaluator } = setup.bindings;
    return {
        db: scope.db,
        tokenize: (text) => services.tokenize(text),
        request: async (memoryPrompt, options) => {
            setup.check();
            const profileId = options?.profileId || scope.memoryProfileId;
            const meta: { toolSet?: null; disableFallback?: boolean } = {
                ...(scope.detached ? { toolSet: null } : {}),
                ...(options?.disableFallback ? { disableFallback: true } : {}),
            };
            const response = await services.request(
                {
                    formated: memoryPrompt,
                    ...(profileId ? { profileId } : {}),
                    bias: {},
                    useStreaming: false,
                    noMultiGen: true,
                    chatRef,
                } as Parameters<typeof services.request>[0],
                "memory",
                nativeCtx,
                "memory",
                ...(Object.keys(meta).length > 0 ? ([meta] as const) : []),
            );
            setup.check();
            return response;
        },
        embeddings: embeddingEnv,
        recoverLocalModelFailure: arg.recoverLocalModelFailure,
        sharedScriptCache: deps.sharedScriptCache,
        regex: (op, opts) => untilAborted(deps.scriptWorkers.regex(op, opts), nativeCtx.signal),
        ...(deps.hypaV3SeparatorLimits ? { separatorLimits: deps.hypaV3SeparatorLimits } : {}),
        parse: (text) => evaluator.risuChatParser(text, { chatRef }),
        parseChatML: (text) => parseChatML(text, (part) => evaluator.risuChatParser(part, { chatRef })),
        userName: () => scope.effectivePersona.name,
        progress: (payload) => {
            arg.onProgress?.(payload.open);
            services.notice({ kind: "progress", payload });
        },
        random: deps.random ?? Math.random,
        redact: (text) => embeddingEnv.redact(text),
        fence: () => setup.check(),
        signal: nativeCtx.signal,
    };
}

/** Per-message token overhead for `scope`'s main model: 5 for GPT models, 3 otherwise. */
export function chatMessageOverhead(scope: JobScope): number {
    return scope.db.aiModel.startsWith("gpt") ? 5 : 3;
}

/** The token count of a job's prompt on `scope`, as `memoryTokenPolicy` describes it. */
export function jobChatTokenCounter(
    deps: Pick<GenerationRunnerDeps, "tokens">,
    scope: JobScope,
    chatAdditionalTokens = chatMessageOverhead(scope),
    signal?: AbortSignal,
): ChatTokenCounter {
    const { db } = scope;
    const requestDb = scope.request.db;
    const tokenScope = tokenScopeFor(requestDb);
    return new ChatTokenCounter(chatAdditionalTokens, db.aiModel.startsWith("gpt") ? "noName" : "name", {
        count: (text) => deps.tokens.count(text, tokenScope, signal),
        supportsInlayImage: () => mainModelTakesImages(requestDb),
        mainModel: () => mainModelOf(requestDb),
        requestModel: () => {
            if (requestDb.aiModel === "openrouter") return requestDb.openrouterRequestModel;
            if (requestDb.aiModel === "nanogpt") return requestDb.nanogptRequestModel;
            return undefined;
        },
        gptVisionQuality: () => db.gptVisionQuality,
    });
}

/** The chat's summary writer lease for a job (a no-op one without a service); the caller releases it. */
export async function acquireJobWriter(
    job: RunningJob,
    deps: GenerationRunnerDeps,
    setup: RunSetup,
): Promise<SummaryWriterLease> {
    const tasks = deps.memoryTasks;
    if (!tasks) {
        return { release: () => {} };
    }
    setup.check();
    const { characterId: chaId, chatId } = job.context;
    const pending = tasks.acquireSummaryWriter({ chaId, chatId }, job.id);
    let lease: SummaryWriterLease;
    try {
        lease = await untilAborted(pending, setup.nativeCtx.signal);
    } catch (error) {
        // A lease granted after the job stopped waiting is given back.
        pending.then(
            (late) => late.release(),
            () => {},
        );
        throw error;
    }
    try {
        setup.check();
    } catch (error) {
        lease.release();
        throw error;
    }
    return lease;
}

/** A new memory run of a job (a fresh `runId`): its `memoryProgress` notices and stop control. */
export function openJobMemoryRun(
    job: RunningJob,
    setup: RunSetup,
    phase: "blocking" | "initial" | "selection",
    reason: MemoryBlockingReason | null,
): AssemblyMemoryRun {
    const { services } = setup.bindings;
    const { characterId: chaId, chatId } = job.context;
    const chatRef = { chaId, chatId };
    const runId = randomUUID();
    let opened = false;
    let closed = false;
    return {
        update: (progress) => {
            if (closed) {
                return;
            }
            opened = true;
            services.notice({
                kind: "memoryProgress",
                payload: { chatRef, runId, open: true, phase, reason, ...progress },
            });
        },
        close: () => {
            if (closed) {
                return;
            }
            closed = true;
            if (opened) {
                services.notice({ kind: "memoryProgress", payload: { chatRef, runId, open: false } });
            }
        },
        registerStop: () => job.registerMemoryControl?.(runId) ?? null,
    };
}
