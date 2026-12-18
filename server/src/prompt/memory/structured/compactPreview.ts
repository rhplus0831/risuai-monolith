import {
    structuredMemoryInstructionsOverride,
    type MemoryRunSubject,
    type StructuredMemoryCompactPreviewResult,
} from "../../../../../shared/structuredMemory.ts";
import { GenerationRunnerError, markFailure, type RunningJob } from "../../../jobs/generationJobs.ts";
import { resolveScopeMemoryFallbackModel, resolveScopeMemoryModel } from "../../../jobs/jobScope.ts";
import type { GenerationRunnerDeps } from "../../../jobs/runSetup.ts";
import { jobMemoryBlockingReason, jobMemoryTaskBase } from "../../runner.ts";
import { createMemoryTaskHost, MemoryHostFailure } from "../memoryTaskHost.ts";
import { readCompaction } from "./compact.ts";
import { bodyHash } from "./pages.ts";
import { assembleCompactPrompt, compactSlots } from "./prompts.ts";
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

const COMPACT_REFUSALS: Record<NonNullable<ReturnType<typeof jobMemoryBlockingReason>>, string> = {
    pluginModel: "The selected plugin model needs this tab and cannot preview section compaction",
    requestTrigger:
        "A request trigger in this chat needs this tab, so the memory model cannot preview section compaction",
};

/** Previews one eligible section without writing pages. The result names the memory revision and body it read. */
export async function runMemoryCompactPreview(job: RunningJob, deps: GenerationRunnerDeps): Promise<void> {
    const { command } = job;
    if (command?.type !== "memoryCompactPreview") {
        throw new GenerationRunnerError(400, "Expected a memoryCompactPreview command", { stage: "setup" });
    }
    const { store } = deps;
    const { characterId, chatId } = job.context;
    const scope = admitRecord(job, deps, undefined);
    try {
        const blocking = jobMemoryBlockingReason(scope, ["compact"]);
        if (blocking !== null) throw new GenerationRunnerError(409, COMPACT_REFUSALS[blocking]);
        const status = deps.memoryTasks?.status({ chaId: characterId, chatId });
        if (status?.state === "queued" || status?.state === "running") {
            throw new GenerationRunnerError(409, "The memory writer is working in this chat. Try again when it ends.");
        }
    } catch (error) {
        throw markFailure(error, { stage: "setup" });
    }
    job.emit({ type: "stage", stage: "memory" });
    const owner = scope.db.characters.find((entry) => entry?.chaId === characterId);
    const base = jobMemoryTaskBase({
        job,
        scope,
        sourceGeneration: scope.chatSourceGeneration!,
        speakerId: characterId,
        fromChain: false,
        chatAdditionalTokens: 0,
    });
    const guard = () => {
        if (job.signal.aborted) throw job.signal.reason ?? new Error("The compaction preview was aborted");
        job.assertWritable?.();
        if (store.epoch() !== base.epoch || store.chatSourceGeneration(characterId, chatId) !== base.sourceGeneration) {
            throw new GenerationRunnerError(409, "The chat changed during the compaction preview");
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
        const stored = store.memory.readRecord(characterId, chatId, "pages", command.pageId);
        const refuse = (reason: string): never => {
            throw new GenerationRunnerError(409, reason, { stage: "setup" });
        };
        if (!stored) return refuse("The page no longer exists");
        const { data: page, revision } = stored;
        if (page.trashedAt !== undefined) refuse("Restore the page before previewing compaction");
        if (page.type === "scene") refuse("The scene page cannot be compacted");
        const section = page.sections.find(({ heading }) => heading === command.heading);
        if (!section) return refuse("The page has no such section");
        if (!section.body.trim()) refuse("The section has no text to compact");
        if (section.locked) refuse("Unlock the section before previewing compaction");
        if (section.disputed) refuse("Review the disputed section before previewing compaction");
        if (section.userCorrected && !command.allowUserCorrected) {
            refuse("Confirm that the model may rewrite your text before previewing compaction");
        }
        const target = { page, heading: section.heading, body: section.body };
        const resultBase = {
            kind: "memoryCompactPreview" as const,
            pageId: page.id,
            heading: section.heading,
            revision,
            fromHash: bodyHash(section.body),
            fromChars: section.body.length,
        };
        const { chatRef } = base;
        const now = Date.now;
        const startedAt = now();
        const usage = stageUsage("compact", "failed");
        const subject: MemoryRunSubject = {
            kind: "compact",
            pageId: page.id,
            title: page.title,
            heading: section.heading,
            fromChars: section.body.length,
        };
        let result: StructuredMemoryCompactPreviewResult;
        let error: string | undefined;
        try {
            const { instructions, stageProfiles } = writerSettings(host);
            const profileId = stageProfiles.compact;
            const model = resolveScopeMemoryModel(scope, profileId);
            const fallback = resolveScopeMemoryFallbackModel(scope, profileId);
            const slots = compactSlots({
                language: writerLanguage({ scope, host, input: { chatRef } }),
                ownerInstructions: structuredMemoryInstructionsOverride(owner),
                target,
            });
            const prompt = assembleCompactPrompt(host, instructions, slots);
            const requestFailure = (reason: string) =>
                new GenerationRunnerError(500, host.redact(reason), { stage: "request" });
            const answered = await requestMemoryStageWithFallback<
                { kind: "compacted"; body: string } | { kind: "notSmaller" }
            >({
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
                    const parsed = readCompaction(target, typeof response.result === "string" ? response.result : "");
                    if (parsed.ok) {
                        return { ok: true, value: { kind: "compacted", body: parsed.compaction.body } };
                    }
                    if (parsed.warning.kind === "compactionNotSmaller") {
                        return { ok: true, value: { kind: "notSmaller" } };
                    }
                    return {
                        ok: false,
                        retryWithFallback: true,
                        error: "The compaction preview answer is empty or unreadable",
                    };
                },
            });
            if (!answered.ok) throw requestFailure(answered.error);
            if (answered.value.kind === "compacted") {
                const { body } = answered.value;
                subject.bodyChars = body.length;
                result = { ...resultBase, body, bodyChars: body.length };
            } else {
                result = { ...resultBase, outcome: "notSmaller" };
            }
        } catch (reason) {
            usage.status = "failed";
            error = auxiliaryRunError(host, reason);
            throw reason;
        } finally {
            appendAuxiliaryRun(
                store.memory,
                chatRef,
                base.epoch,
                auxiliaryRun({
                    subject,
                    trigger: "manual",
                    startedAt,
                    durationMs: now() - startedAt,
                    stages: [usage],
                    error,
                }),
            );
        }
        job.emit({ type: "done", revision: store.chatRevision(characterId, chatId), result });
    } catch (error) {
        if (error instanceof MemoryHostFailure)
            throw new GenerationRunnerError(500, error.message, { stage: "request" });
        throw error;
    }
}
