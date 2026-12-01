import { truncateCheckpointText } from "../../../../../shared/chatCheckpoints.ts";
import type { MemoryTokenPolicy } from "../../../../../shared/jobs.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import {
    MEMORY_INPUT_BREAKDOWN_BUCKETS,
    type MemoryInputBreakdown,
    type MemoryInputBreakdownBucket,
    type MemoryPage,
    type MemoryRun,
    type StructuredMemoryContents,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
} from "../../../../../shared/structuredMemory.ts";
import { selectTokenizer } from "../../../../../shared/tokenizerChoice.ts";
import type { ResolvedRequestModel } from "../../../llm/request.ts";
import type { MemoryHost } from "../host.ts";
import { NONE, type SlotOccurrence } from "./prompts.ts";

type DataBucket = Exclude<MemoryInputBreakdownBucket, "system">;

const DATA_SLOTS = new Map<string, DataBucket>([
    ["cast", "cast"],
    ["scene", "scene"],
    ["threads", "threads"],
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

/** Snapshots titles for the references a run leaves in its analysis and receipt. */
export function collectRunLabels(
    { analysis, receipt }: Pick<MemoryRun, "analysis" | "receipt">,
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
