import { randomUUID } from "node:crypto";
import { truncateCheckpointText } from "../../../../../shared/chatCheckpoints.ts";
import type { MemoryChatRef, MemoryTokenPolicy } from "../../../../../shared/jobs.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import {
    MEMORY_INPUT_BREAKDOWN_BUCKETS,
    type MemoryInputBreakdown,
    type MemoryInputBreakdownBucket,
    type MemoryPage,
    type MemoryRun,
    type MemoryRunSubject,
    type MemoryRunTrigger,
    type MemoryStageUsage,
    type StructuredMemoryContents,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
} from "../../../../../shared/structuredMemory.ts";
import { selectTokenizer } from "../../../../../shared/tokenizerChoice.ts";
import type { ResourceStore } from "../../../data/resourceStore.ts";
import { messages } from "../../../llm/messages.ts";
import type { requestDataResponse, ResolvedRequestModel } from "../../../llm/request.ts";
import type { MemoryHost, MemoryTokenizer } from "../host.ts";
import { NONE, type FilledPrompt, type SlotOccurrence } from "./prompts.ts";

type DataBucket = Exclude<MemoryInputBreakdownBucket, "system">;

const DATA_SLOTS = new Map<string, DataBucket>([
    ["cast", "cast"],
    ["scene", "scene"],
    ["threads", "threads"],
    ["facts", "facts"],
    ["previous", "previous"],
    ["messages", "messages"],
    ["page", "sections"],
    ["section", "sections"],
    ["sections", "sections"],
    ["events", "events"],
]);

export async function measureInputBreakdown({
    callInputTokens,
    formated,
    slotOccurrences,
    host,
    tokenPolicy,
}: {
    callInputTokens: number;
    formated: readonly OpenAIChat[];
    slotOccurrences: readonly SlotOccurrence[];
    host: Pick<MemoryHost, "tokenize">;
    tokenPolicy?: MemoryTokenPolicy;
}): Promise<MemoryInputBreakdown> {
    const slots = slotOccurrences.flatMap(({ name, text }) => {
        const bucket = DATA_SLOTS.get(name);
        return bucket && text !== "" && text !== NONE ? [{ bucket, text }] : [];
    });
    const policy = tokenPolicy?.tokenizer;
    const remote =
        policy && selectTokenizer({ ...policy, modelTokenizer: policy.model.tokenizer }).kind === "googleCloud";
    if (remote) {
        const weights = new Map<MemoryInputBreakdownBucket, number>([["system", 0]]);
        let dataBytes = 0;
        for (const { bucket, text } of slots) {
            const bytes = Buffer.byteLength(text, "utf8");
            weights.set(bucket, (weights.get(bucket) ?? 0) + bytes);
            dataBytes += bytes;
        }
        const promptBytes = formated.reduce((total, { content }) => total + Buffer.byteLength(content, "utf8"), 0);
        const systemBytes = Math.max(0, promptBytes - dataBytes);
        const totalBytes = systemBytes + dataBytes;
        if (totalBytes === 0) return { system: callInputTokens, estimated: true };
        weights.set("system", systemBytes);

        const breakdown: MemoryInputBreakdown = { estimated: true };
        let remaining = callInputTokens;
        const remainders = [];
        for (const [bucket, bytes] of weights) {
            const weighted = bytes * callInputTokens;
            const tokens = Math.floor(weighted / totalBytes);
            breakdown[bucket] = tokens;
            remaining -= tokens;
            remainders.push({ bucket, remainder: weighted % totalBytes });
        }
        remainders.sort((a, b) => b.remainder - a.remainder);
        for (const { bucket } of remainders.slice(0, remaining)) breakdown[bucket]!++;
        return breakdown;
    }

    const texts = [...new Set(slots.map(({ text }) => text))];
    const counts = await Promise.all(texts.map((text) => host.tokenize(text)));
    const byText = new Map(texts.map((text, index) => [text, counts[index]]));
    const breakdown: MemoryInputBreakdown = {};
    let dataTokens = 0;
    for (const { bucket, text } of slots) {
        const tokens = byText.get(text)!;
        breakdown[bucket] = (breakdown[bucket] ?? 0) + tokens;
        dataTokens += tokens;
    }
    breakdown.system = Math.max(0, callInputTokens - dataTokens);
    return breakdown;
}

export function mergeInputBreakdowns(
    previous: MemoryInputBreakdown | undefined,
    next: MemoryInputBreakdown | undefined,
): MemoryInputBreakdown | undefined {
    if (!previous || !next) return next ?? previous;
    const total = { ...previous, ...next };
    for (const bucket of MEMORY_INPUT_BREAKDOWN_BUCKETS) {
        if (total[bucket] !== undefined) total[bucket] = (previous[bucket] ?? 0) + (next[bucket] ?? 0);
    }
    return total;
}

export function memoryModelName(model: ResolvedRequestModel): string | undefined {
    if (model.kind !== "resolved") return undefined;
    const name = model.modelInfo.name;
    return name.trim() && name !== model.aiModel ? name : undefined;
}

type StageCounter = { tokenizer: MemoryTokenizer; host: MemoryHost; tokenPolicy?: MemoryTokenPolicy };
export type StageInput = Pick<MemoryStageUsage, "inputTokens" | "inputBreakdown">;

export async function countStageInput(
    { tokenizer, host, tokenPolicy }: StageCounter,
    { formated, slotOccurrences }: Pick<FilledPrompt, "formated"> & Partial<Pick<FilledPrompt, "slotOccurrences">>,
    replayedBreakdown?: MemoryInputBreakdown,
): Promise<StageInput> {
    let inputTokens = 0;
    for (const message of formated) inputTokens += await tokenizer.tokenizeChat(message);
    const inputBreakdown =
        slotOccurrences === undefined
            ? replayedBreakdown
            : await measureInputBreakdown({
                  callInputTokens: inputTokens,
                  formated,
                  slotOccurrences,
                  host,
                  tokenPolicy,
              });
    return { inputTokens, inputBreakdown };
}

export function stageUsage(stage: MemoryStageUsage["stage"], status?: MemoryStageUsage["status"]): MemoryStageUsage {
    return { stage, calls: 0, inputTokens: 0, outputTokens: 0, durationMs: 0, status };
}

/** Accumulates usage across requests to the same stage, including when a request throws. */
export async function requestMemoryStage(
    counter: StageCounter,
    prompt: FilledPrompt,
    usage: MemoryStageUsage,
    model: ResolvedRequestModel,
    profileId: string | undefined,
    now: () => number,
    options?: { disableFallback?: boolean },
) {
    usage.model = model.kind === "resolved" ? model.aiModel : undefined;
    usage.modelName = memoryModelName(model);
    const { inputTokens, inputBreakdown } = await countStageInput(counter, prompt);
    usage.inputTokens += inputTokens;
    usage.inputBreakdown = mergeInputBreakdowns(usage.inputBreakdown, inputBreakdown);
    const startedAt = now();
    usage.calls++;
    usage.status ??= "failed";
    try {
        const response = await counter.host.request(prompt.formated, {
            profileId,
            ...(options?.disableFallback ? { disableFallback: true } : {}),
        });
        usage.model = response.model ?? usage.model;
        if (response.type === "success" && typeof response.result === "string" && response.result.trim()) {
            usage.outputTokens += await counter.host.tokenize(response.result);
            usage.status = "ok";
        }
        return response;
    } finally {
        usage.durationMs += now() - startedAt;
    }
}

/** The error of an answer that cannot be used because a token limit cut it off. A complete one parses whatever its end. */
export function cutOffError(response: requestDataResponse): string | undefined {
    return response.type !== "streaming" && response.endReason === "length"
        ? messages.cutOff.structuredMemory
        : undefined;
}

export type StageParseOutcome<T> = { ok: true; value: T } | { ok: false; retryWithFallback: boolean; error: string };

/**
 * Runs a Structured Memory auxiliary stage with one optional fallback attempt on eligible request
 * failure, empty answer, or JSON/schema parse failure. Disables outer-loop fallback on both calls so
 * the stage helper owns fallback ordering, usage accumulation, and final status.
 */
export async function requestMemoryStageWithFallback<T>(options: {
    counter: StageCounter;
    prompt: FilledPrompt;
    usage: MemoryStageUsage;
    primary: { model: ResolvedRequestModel; profileId?: string };
    fallback: { model: ResolvedRequestModel; profileId: string } | null;
    now: () => number;
    guard?: () => void;
    parse: (response: requestDataResponse) => StageParseOutcome<T>;
}): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
    const { counter, prompt, usage, primary, fallback, now, guard, parse } = options;
    guard?.();
    const first = await requestMemoryStage(counter, prompt, usage, primary.model, primary.profileId, now, {
        disableFallback: true,
    });
    guard?.();
    const parsedFirst = parse(first);
    if (parsedFirst.ok) {
        return { ok: true, value: parsedFirst.value };
    }
    usage.status = "failed";
    if (!parsedFirst.retryWithFallback || !fallback) {
        return { ok: false, error: cutOffError(first) ?? parsedFirst.error };
    }
    guard?.();
    const second = await requestMemoryStage(counter, prompt, usage, fallback.model, fallback.profileId, now, {
        disableFallback: true,
    });
    guard?.();
    const parsedSecond = parse(second);
    if (parsedSecond.ok) {
        return { ok: true, value: parsedSecond.value };
    }
    usage.status = "failed";
    return { ok: false, error: cutOffError(second) ?? parsedSecond.error };
}

export function auxiliaryRun({
    subject,
    kind,
    trigger,
    stages,
    startedAt,
    durationMs,
    error,
}: {
    trigger: MemoryRunTrigger;
    stages: MemoryStageUsage[];
    startedAt: number;
    durationMs: number;
    error?: string;
} & ({ subject: MemoryRunSubject; kind?: never } | { kind: "compact"; subject?: undefined })): MemoryRun {
    const last = stages.findLast(({ model }) => model !== undefined);
    return {
        id: randomUUID(),
        kind: subject?.kind ?? kind,
        trigger,
        subject,
        startedAt,
        window: [],
        inputTokens: stages.reduce((sum, stage) => sum + stage.inputTokens, 0),
        outputTokens: stages.reduce((sum, stage) => sum + stage.outputTokens, 0),
        durationMs,
        model: last?.model ?? "",
        modelName: last?.modelName,
        usage: { stages },
        result: error === undefined ? "recorded" : "failed",
        error,
    };
}

export function auxiliaryRunError(host: MemoryHost, error: unknown): string {
    return truncateCheckpointText(
        host.redact(error instanceof Error ? error.message : String(error)),
        LIMITS.runErrorChars,
    );
}

export function appendAuxiliaryRun(
    memory: Pick<ResourceStore["memory"], "appendRun">,
    { chaId, chatId }: MemoryChatRef,
    epoch: string,
    run: MemoryRun,
) {
    try {
        memory.appendRun(chaId, chatId, epoch, run);
    } catch {
        console.warn(`[memory] could not append the ${run.kind} run`);
    }
}

/** Snapshots titles for the references a run leaves in its analysis, patches and receipt. */
export function collectRunLabels(
    { analysis, patches, receipt }: Pick<MemoryRun, "analysis" | "patches" | "receipt">,
    contents: Pick<StructuredMemoryContents, "pages" | "trash" | "threads">,
    created: readonly Pick<MemoryPage, "id" | "title">[] = [],
): Record<string, string> | undefined {
    const pageIds = new Set<string>();
    const threadIds = new Set<string>();
    const addPage = (id: string | undefined) => {
        if (id) pageIds.add(id);
    };
    if (analysis) {
        const { event, pageCandidates } = analysis;
        event.participants.forEach(addPage);
        for (const { pageId } of event.stateChanges) addPage(pageId);
        for (const { pageId, knowers } of event.knowledge) {
            addPage(pageId);
            knowers?.forEach(addPage);
        }
        for (const { from, to } of event.relationshipShifts) {
            addPage(from);
            addPage(to);
        }
        for (const { who } of event.openThreads.add) who.forEach(addPage);
        for (const id of event.openThreads.close) threadIds.add(id);
        for (const { threadId } of event.openThreads.transitions) threadIds.add(threadId);
        for (const { targetId } of pageCandidates) addPage(targetId);
    }
    for (const { pageId, targetPageId } of patches ?? []) {
        addPage(pageId);
        addPage(targetPageId);
    }
    for (const { candidate } of receipt?.refused ?? []) addPage(candidate.targetId);
    for (const { pageId, detail, kind } of receipt?.warnings ?? []) {
        addPage(pageId);
        if (detail && (kind === "endedThread" || kind === "unknownThread")) threadIds.add(detail);
    }
    for (const { id } of created) addPage(id);

    const labels = new Map<string, string>();
    const addLabels = (rows: readonly { id: string; title: string }[], ids: ReadonlySet<string>) => {
        if (ids.size === 0) return;
        for (const { id, title } of rows) {
            if (labels.size >= 32) break;
            if (ids.has(id) && title && !labels.has(id)) {
                labels.set(id, truncateCheckpointText(title, LIMITS.labelChars));
            }
        }
    };
    addLabels(created, pageIds);
    addLabels(contents.threads, threadIds);
    addLabels(contents.pages, pageIds);
    addLabels(contents.trash, pageIds);
    return labels.size ? Object.fromEntries(labels) : undefined;
}
