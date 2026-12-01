import type { SummaryWriterLease } from "../../../../../shared/jobs.ts";
import { STRUCTURED_MEMORY_ALGORITHM } from "../../../../../shared/structuredMemory.ts";
import { ResourceConflictError } from "../../../data/resourceStore.ts";
import { GenerationRunnerError, markFailure, type RunningJob } from "../../../jobs/generationJobs.ts";
import { createJobRunState, createRunSetup, type GenerationRunnerDeps } from "../../../jobs/runSetup.ts";
import { acquireJobWriter, jobMemoryBlockingReason, jobMemoryTaskBase } from "../../runner.ts";
import { createMemoryTaskHost, MemoryHostFailure } from "../memoryTaskHost.ts";
import { storedMemoryAlgorithm } from "../storedAlgorithm.ts";
import { admitRecord } from "./recordJob.ts";
import { detachedHostDeps } from "./testRun.ts";
import { appendAuxiliaryRun } from "./usage.ts";
import { chatAdoptionHold, flushPendingPatches, writerHostDeps } from "./writer.ts";

const FLUSH_REFUSALS: Readonly<Record<NonNullable<ReturnType<typeof jobMemoryBlockingReason>>, string>> = {
    pluginModel: "The memory model is a plugin model, which needs this tab, so it cannot apply pending page updates",
    requestTrigger:
        "A request trigger applies to this chat's requests, which needs this tab, so it cannot apply pending page updates",
};

/** Apply pending page updates on the job's writer lease, with a memory run for the outcome. */
export async function runMemoryFlush(job: RunningJob, deps: GenerationRunnerDeps): Promise<void> {
    if (job.command?.type !== "memoryFlush") {
        throw new GenerationRunnerError(400, "Expected a memoryFlush command", { stage: "setup" });
    }
    const { store } = deps;
    const { characterId, chatId } = job.context;
    const scope = admitRecord(job, deps, undefined);
    try {
        const blocking = jobMemoryBlockingReason(scope);
        if (blocking !== null) throw new GenerationRunnerError(409, FLUSH_REFUSALS[blocking]);
        const status = deps.memoryTasks?.status({ chaId: characterId, chatId });
        if (status?.state === "queued" || status?.state === "running") {
            throw new GenerationRunnerError(409, "The memory writer is working in this chat. Try again when it ends.");
        }
    } catch (error) {
        throw markFailure(error, { stage: "setup" });
    }
    job.emit({ type: "stage", stage: "memory" });
    const state = createJobRunState(job, deps.scriptWorkers.createBudget());
    const setup = createRunSetup(job, deps, state, scope, {
        runCharacterId: characterId,
        engineCharacterId: characterId,
    });
    const owner = scope.db.characters.find((entry) => entry?.chaId === characterId);
    const input = jobMemoryTaskBase({
        job,
        scope,
        sourceGeneration: scope.chatSourceGeneration!,
        speakerId: owner?.type === "group" ? null : characterId,
        fromChain: false,
        chatAdditionalTokens: 0,
    });
    const storedAlgorithm = storedMemoryAlgorithm(store, deps.kinds);
    const current = () =>
        store.epoch() === input.epoch && store.chatSourceGeneration(characterId, chatId) === input.sourceGeneration;
    const check = () => {
        if (job.signal.aborted) throw job.signal.reason ?? new Error("The page update command was aborted");
        setup.check();
        job.assertWritable?.();
    };
    const guard = () => {
        check();
        if (!current()) throw new GenerationRunnerError(409, "The chat changed while applying pending page updates");
    };
    const { host, tokenizer } = createMemoryTaskHost({
        scope,
        input,
        deps: writerHostDeps(detachedHostDeps(deps), scope.db),
        signal: job.signal,
        fence: guard,
    });
    let lease: SummaryWriterLease | undefined;
    const aborted = () => lease?.release();
    try {
        lease = await acquireJobWriter(job, deps, setup);
        job.signal.addEventListener("abort", aborted, { once: true });
        if (job.signal.aborted) aborted();
        guard();
        const answer = await flushPendingPatches(store, {
            scope,
            input,
            host,
            tokenizer,
            tokenPolicy: input.tokenPolicy,
            trigger: "manual",
            signal: job.signal,
            recordFailure: (run) => appendAuxiliaryRun(store.memory, input.chatRef, input.epoch, run),
            commit: (baseRevision, changes) => {
                check();
                if (!current()) return { outcome: "refused", reason: "staleInput" };
                if (storedAlgorithm(input) !== STRUCTURED_MEMORY_ALGORITHM) {
                    return { outcome: "refused", reason: "staleInput" };
                }
                const contents = store.memory.readContents(characterId, chatId);
                if (
                    !store.chatMeta(characterId, chatId) ||
                    store.memory.rebuild.status(characterId, chatId) ||
                    (contents && chatAdoptionHold(store, characterId, chatId, contents) > 0)
                ) {
                    return { outcome: "refused", reason: "windowChanged" };
                }
                try {
                    const revision = store.memory.write(
                        characterId,
                        chatId,
                        { epoch: input.epoch, baseRevision },
                        changes,
                    );
                    return { outcome: "committed", revision };
                } catch (error) {
                    if (error instanceof ResourceConflictError) {
                        return { outcome: "refused", reason: "revisionConflict" };
                    }
                    throw error;
                }
            },
        });
        if (answer.outcome === "failed") {
            throw new GenerationRunnerError(500, host.redact(answer.error), { stage: "request" });
        }
        if (answer.outcome === "skipped") {
            throw new GenerationRunnerError(
                409,
                "The chat or its memory changed while applying pending page updates; nothing was written, so please try again.",
                { stage: "persist" },
            );
        }
        guard();
        job.emit({ type: "done", revision: store.chatRevision(characterId, chatId), result: answer.result });
    } catch (error) {
        if (error instanceof MemoryHostFailure) {
            throw new GenerationRunnerError(500, error.message, { stage: "request" });
        }
        throw error;
    } finally {
        job.signal.removeEventListener("abort", aborted);
        lease?.release();
    }
}
