import { truncateCheckpointText } from "../../../../../shared/chatCheckpoints.ts";
import type { MemoryChatRef } from "../../../../../shared/jobs.ts";
import { isValidResourceId } from "../../../../../shared/resources.ts";
import {
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type MemoryRunSubject,
    type MemoryThread,
    type StructuredMemoryThreadReviewResult,
} from "../../../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../../../shared/valueKinds.ts";
import type { ResourceStore } from "../../../data/resourceStore.ts";
import { GenerationRunnerError, markFailure, type RunningJob } from "../../../jobs/generationJobs.ts";
import { resolveScopeMemoryFallbackModel, resolveScopeMemoryModel, scopeChat } from "../../../jobs/jobScope.ts";
import type { GenerationRunnerDeps } from "../../../jobs/runSetup.ts";
import { jobMemoryBlockingReason, jobMemoryTaskBase } from "../../runner.ts";
import { createMemoryTaskHost, MemoryHostFailure } from "../memoryTaskHost.ts";
import { answerJson } from "./analysis.ts";
import { placedEvents, readEvents } from "./chapters.ts";
import { assembleThreadReviewPrompt, threadReviewSlots } from "./prompts.ts";
import { admitRecord } from "./recordJob.ts";
import { detachedHostDeps } from "./testRun.ts";
import {
    appendAuxiliaryRun,
    auxiliaryRun,
    auxiliaryRunError,
    requestMemoryStageWithFallback,
    stageUsage,
} from "./usage.ts";
import { writerHostDeps, writerLanguage, writerSettings } from "./writer.ts";

const REVIEW_REFUSALS: Record<NonNullable<ReturnType<typeof jobMemoryBlockingReason>>, string> = {
    pluginModel: "The selected plugin model needs this tab and cannot run a thread review",
    requestTrigger: "A request trigger in this chat needs this tab, so the memory model cannot review threads",
};

/** Restored threads may have only a title and state. Resolve their available references in this chat. */
function threadRows(memory: ResourceStore["memory"], { chaId, chatId }: MemoryChatRef, threads: MemoryThread[]) {
    const pages = memory.readKinds(chaId, chatId, ["pages"])?.pages ?? [];
    const pageTitles = new Map(pages.map(({ id, title }) => [id, title]));
    return threads.map(({ id, title, state, who, openedBy }) => {
        const people: string[] = [];
        if (Array.isArray(who)) {
            for (const pageId of who) {
                const name = pageTitles.get(pageId);
                if (name !== undefined) people.push(name);
                if (people.length === LIMITS.pageRefsPerItem) break;
            }
        }
        const opened = isValidResourceId(openedBy)
            ? memory.readRecord(chaId, chatId, "events", openedBy)?.data.title
            : null;
        return { id, title, state, who: people, opened: opened ?? null };
    });
}

/** Only the first mention of a sent thread can supply its verdict. */
function tryReadReviews(text: string, remaining: Set<string>): StructuredMemoryThreadReviewResult | null {
    const json = answerJson(text);
    if (!json.ok || !isPlainObject(json.value) || !Array.isArray(json.value.reviews)) {
        return null;
    }
    const reviews: StructuredMemoryThreadReviewResult["reviews"] = [];
    for (const row of json.value.reviews) {
        if (!isPlainObject(row)) continue;
        const { threadId, verdict, reason } = row;
        if (typeof threadId !== "string" || !remaining.delete(threadId)) continue;
        if ((verdict === "done" || verdict === "cancelled" || verdict === "keep") && typeof reason === "string") {
            reviews.push({ threadId, verdict, reason: truncateCheckpointText(reason, LIMITS.threadReviewReasonChars) });
        }
    }
    return { reviews };
}

/** Reviews the requested unresolved threads in one detached memory call. Only the job result carries the suggestions. */
export async function runMemoryThreadReview(job: RunningJob, deps: GenerationRunnerDeps): Promise<void> {
    const { command } = job;
    if (command?.type !== "memoryThreadReview") {
        throw new GenerationRunnerError(400, "Expected a memoryThreadReview command", { stage: "setup" });
    }
    const { store } = deps;
    const { characterId, chatId } = job.context;
    const scope = admitRecord(job, deps, undefined);
    try {
        const blocking = jobMemoryBlockingReason(scope, ["review"]);
        if (blocking !== null) throw new GenerationRunnerError(409, REVIEW_REFUSALS[blocking]);
        const status = deps.memoryTasks?.status({ chaId: characterId, chatId });
        if (status?.state === "queued" || status?.state === "running") {
            throw new GenerationRunnerError(409, "The memory writer is working in this chat. Try again when it ends.");
        }
    } catch (error) {
        throw markFailure(error, { stage: "setup" });
    }
    job.emit({ type: "stage", stage: "memory" });
    const base = jobMemoryTaskBase({
        job,
        scope,
        sourceGeneration: scope.chatSourceGeneration!,
        speakerId: characterId,
        fromChain: false,
        chatAdditionalTokens: 0,
    });
    const guard = () => {
        if (job.signal.aborted) throw job.signal.reason ?? new Error("The thread review was aborted");
        job.assertWritable?.();
        if (store.epoch() !== base.epoch || store.chatSourceGeneration(characterId, chatId) !== base.sourceGeneration) {
            throw new GenerationRunnerError(409, "The chat changed during the thread review");
        }
    };
    const { host, tokenizer } = createMemoryTaskHost({
        scope,
        input: base,
        deps: writerHostDeps(detachedHostDeps(deps), scope.db),
        signal: job.signal,
        fence: guard,
    });
    try {
        guard();
        const threads = command.threadIds.flatMap((id) => {
            const thread = store.memory.readRecord(characterId, chatId, "threads", id)?.data;
            return thread && (thread.state === "open" || thread.state === "progress" || thread.state === "partial")
                ? [thread]
                : [];
        });
        let result: StructuredMemoryThreadReviewResult = { reviews: [] };
        if (threads.length) {
            const { chatRef } = base;
            const now = Date.now;
            const startedAt = now();
            const usage = stageUsage("threadReview", "failed");
            const verdicts = { done: 0, cancelled: 0, keep: 0 };
            const subject: MemoryRunSubject = { kind: "threadReview", threads: threads.length, verdicts };
            let error: string | undefined;
            try {
                const { instructions, stageProfiles } = writerSettings(host);
                const profileId = stageProfiles.review;
                const model = resolveScopeMemoryModel(scope, profileId);
                const fallback = resolveScopeMemoryFallbackModel(scope, profileId);
                const slots = threadReviewSlots({
                    language: writerLanguage({ scope, host, input: { chatRef } }),
                    threads: threadRows(store.memory, chatRef, threads),
                    events: placedEvents(readEvents(store, chatRef), scopeChat(scope)?.message ?? []),
                });
                const prompt = assembleThreadReviewPrompt(host, instructions, slots);
                const requestFailure = (reason: string) =>
                    new GenerationRunnerError(500, host.redact(reason), { stage: "request" });
                const answered = await requestMemoryStageWithFallback({
                    counter: { host, tokenizer, tokenPolicy: base.tokenPolicy },
                    prompt,
                    usage,
                    primary: { model, profileId },
                    fallback,
                    now,
                    guard,
                    parse: (response) => {
                        if (response.type === "fail") {
                            return { ok: false, retryWithFallback: !response.noFallback, error: response.result };
                        }
                        if (response.type !== "success") {
                            return {
                                ok: false,
                                retryWithFallback: true,
                                error: `Unexpected response type: ${response.type}`,
                            };
                        }
                        if (typeof response.result !== "string" || !response.result.trim()) {
                            return {
                                ok: false,
                                retryWithFallback: true,
                                error: "The thread review answer is empty",
                            };
                        }
                        const parsed = tryReadReviews(response.result, new Set(threads.map(({ id }) => id)));
                        if (!parsed) {
                            return {
                                ok: false,
                                retryWithFallback: true,
                                error: "The thread review answer needs a reviews list",
                            };
                        }
                        return { ok: true, value: parsed };
                    },
                });
                if (!answered.ok) throw requestFailure(answered.error);
                result = answered.value;
                for (const { verdict } of result.reviews) verdicts[verdict]++;
            } catch (reason) {
                usage.status = "failed";
                error = auxiliaryRunError(host, reason);
                throw reason;
            } finally {
                const run = auxiliaryRun({
                    subject,
                    trigger: "manual",
                    startedAt,
                    durationMs: now() - startedAt,
                    stages: [usage],
                    error,
                });
                appendAuxiliaryRun(store.memory, chatRef, base.epoch, run);
            }
        }
        job.emit({ type: "done", revision: store.chatRevision(characterId, chatId), result });
    } catch (error) {
        if (error instanceof MemoryHostFailure)
            throw new GenerationRunnerError(500, error.message, { stage: "request" });
        throw error;
    }
}
