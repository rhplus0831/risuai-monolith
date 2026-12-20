import { randomUUID } from "node:crypto";
import { truncateCheckpointText as clampText } from "../../../../../shared/chatCheckpoints.ts";
import type { Message } from "../../../../../shared/database.ts";
import type { MemoryChatRef, MemoryTaskBase } from "../../../../../shared/jobs.ts";
import {
    type MemoryChapter,
    type MemoryEvent,
    type MemoryRunSubject,
    type MemoryStoryDate,
    type StructuredMemoryChaptersResult,
    memoryChapterMark,
    memoryChapterUnits,
    storedStoryDate,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
} from "../../../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../../../shared/valueKinds.ts";
import { orderMemoryEvents } from "../../../data/memoryStore.ts";
import { ResourceValidationError, type ResourceStore } from "../../../data/resourceStore.ts";
import { GenerationRunnerError, markFailure, type RunningJob } from "../../../jobs/generationJobs.ts";
import { resolveScopeMemoryFallbackModel, resolveScopeMemoryModel, type JobScope } from "../../../jobs/jobScope.ts";
import type { GenerationRunnerDeps } from "../../../jobs/runSetup.ts";
import { jobMemoryBlockingReason, jobMemoryTaskBase } from "../../runner.ts";
import type { MemoryHost, MemoryTokenizer } from "../host.ts";
import { createMemoryTaskHost, MemoryHostFailure } from "../memoryTaskHost.ts";
import { answerJson } from "./analysis.ts";
import { storedText } from "./pages.ts";
import { assembleChapterPrompt, chapterSlots } from "./prompts.ts";
import { admitRecord } from "./recordJob.ts";
import { detachedHostDeps } from "./testRun.ts";
import { auxiliaryRun, auxiliaryRunError, requestMemoryStageWithFallback, stageUsage } from "./usage.ts";
import { writerHostDeps, writerLanguage, writerSettings } from "./writer.ts";

/**
 * Makes display chapters from older Timeline events, or remakes a chapter from its surviving
 * members. Each attempt reads one ordered set of events and logs its outcome and token usage,
 * unless the chat was trashed or deleted meanwhile: that attempt was cancelled and leaves no run.
 * The caller's guard checks cancellation, maintenance, epoch and chat source generation before
 * requests and writes. One process owns the database and its store calls are synchronous, so no
 * writer lease is needed: nothing can write between checking the current ids and marks and saving
 * the chapter. A chat conflict stops a batch and reports its progress if it already wrote changes.
 * Earlier chapters stay committed if a host failure ends the call. Stale chapters wait for explicit removal or remake.
 */

type ChapterStore = Pick<ResourceStore, "memory" | "readChatSource" | "chatRevision" | "chatTrashState">;
type ChapterCall = Pick<MemoryTaskBase, "chatRef" | "epoch" | "tokenPolicy"> & {
    store: ChapterStore;
    scope: JobScope;
    host: MemoryHost;
    tokenizer: MemoryTokenizer;
    trigger: "auto" | "manual";
    now?: () => number;
    guard: () => void;
    /** Shared with a caller that must retain usage failures even when a later chapter attempt throws. */
    usageLog?: { failures: number };
};

function usageWarning(failures: number): { usageLogFailures?: number; warning?: string } {
    return failures > 0
        ? {
              usageLogFailures: failures,
              warning: `${failures} chapter usage log ${failures === 1 ? "entry could" : "entries could"} not be saved. Chapter results are preserved, but the Memory log is incomplete.`,
          }
        : {};
}
type ChapterEvent = { id: string; mark: string; date?: MemoryStoryDate; title: string; summary: string };
type ChapterText = Pick<MemoryChapter, "title" | "synopsis">;

function listChapters(store: ChapterStore, { chaId, chatId }: MemoryChatRef): MemoryChapter[] {
    const listed = store.memory.chapters.list(chaId, chatId);
    if (listed === "tooLarge") throw new Error("Chapter list exceeded an unbounded read");
    return listed?.chapters ?? [];
}

/** Read event bodies in storage order, the tie breaker when several share a source. */
export function readEvents(store: ChapterStore, { chaId, chatId }: MemoryChatRef, members?: ReadonlySet<string>) {
    const listed = store.memory.readContents(chaId, chatId, { kinds: [], bodies: ["events"] });
    const events = (listed?.bodies?.events ?? []).filter((event) => !members || members.has(event.id));
    return events;
}

export function placedEvents(events: readonly MemoryEvent[], messages: readonly Message[]): ChapterEvent[] {
    return orderMemoryEvents(events, messages).flatMap(({ event, position }) => {
        if (event.status === "retracted" || position === Infinity) return [];
        const date = storedStoryDate(event.storyTime?.date);
        const title = storedText(event.title);
        const summary = storedText(event.summary);
        return [{ id: event.id, mark: memoryChapterMark(title, summary, date), date, title, summary }];
    });
}

/** Currently eligible units, oldest first, or null for a missing chat. Covered events bound the loose runs. */
function chapterPlan(store: ChapterStore, chatRef: MemoryChatRef) {
    const chat = store.readChatSource(chatRef.chaId, chatRef.chatId).data;
    if (!chat) return null;
    return {
        claimed: store.memory.chapters.claimedEventIds(chatRef.chaId, chatRef.chatId),
        events: placedEvents(readEvents(store, chatRef), chat.message),
        memoryPresetId: chat.memoryPresetId,
        eventsPerGroup: store.memory.readWriterSettings(chat.memoryPresetId).eventsPerGroup,
    };
}
function plannedUnits(plan: ReturnType<typeof chapterPlan>): ChapterEvent[][] {
    return plan
        ? memoryChapterUnits(
              plan.events.map((event) => ({ ...event, chaptered: plan.claimed.has(event.id) })),
              plan.eventsPerGroup,
              LIMITS.chapterRecentEvents,
          )
        : [];
}
export function chapterUnits(store: ChapterStore, chatRef: MemoryChatRef): ChapterEvent[][] | null {
    const plan = chapterPlan(store, chatRef);
    return plan && plannedUnits(plan);
}

/** A usable title and synopsis from the model's answer, within their stored UTF-16 limits. */
export function readChapter(text: string): ChapterText | null {
    const json = answerJson(text);
    if (!json.ok || !isPlainObject(json.value)) return null;
    const title = clampText(storedText(json.value.title).trim(), LIMITS.eventTitleChars).trimEnd();
    const synopsis = clampText(storedText(json.value.synopsis).trim(), LIMITS.chapterSynopsisChars).trimEnd();
    return title && synopsis ? { title, synopsis } : null;
}

async function attemptChapter(
    arg: ChapterCall,
    events: ChapterEvent[],
    save: (text: ChapterText) => boolean,
    remakeTitle?: string,
): Promise<boolean> {
    const { store, host, scope, chatRef, epoch, guard, now = Date.now } = arg;
    const startedAt = now();
    const subject: Extract<MemoryRunSubject, { kind: "chapter" }> = { kind: "chapter", events: events.length };
    if (remakeTitle !== undefined) {
        subject.remake = true;
        subject.title = clampText(storedText(remakeTitle), LIMITS.eventTitleChars);
    }
    const usage = stageUsage("chapter", "failed");
    let error: string | undefined;
    const fail = (reason: unknown) => {
        error = auxiliaryRunError(host, reason);
        return false;
    };
    try {
        const { instructions, stageProfiles } = writerSettings(host);
        const profileId = stageProfiles.chapter;
        const model = resolveScopeMemoryModel(scope, profileId);
        const fallback = resolveScopeMemoryFallbackModel(scope, profileId);
        const slots = chapterSlots({ language: writerLanguage({ scope, host, input: { chatRef } }), events });
        const prompt = assembleChapterPrompt(host, instructions, slots);
        const answered = await requestMemoryStageWithFallback({
            counter: arg,
            prompt,
            usage,
            primary: { model, profileId },
            fallback,
            now,
            guard,
            parse: (response) => {
                const answer = chapterAnswer(response);
                if ("reason" in answer) {
                    return {
                        ok: false,
                        retryWithFallback: !(response.type === "fail" && response.noFallback),
                        error: answer.reason,
                    };
                }
                return { ok: true, value: answer };
            },
        });
        if (!answered.ok) {
            usage.status = "failed";
            return fail(answered.error);
        }
        const answer = answered.value;
        subject.title = answer.title;
        try {
            return save(answer) || fail("The chapter's events changed during the request");
        } catch (error) {
            if (!(error instanceof ResourceValidationError)) throw error;
            return fail(error);
        }
    } catch (error) {
        fail(error);
        throw error;
    } finally {
        const run = auxiliaryRun({
            subject,
            trigger: arg.trigger,
            startedAt,
            durationMs: now() - startedAt,
            stages: [usage],
            error,
        });
        try {
            // Trashing or deleting the chat cancels the attempt: no run to log, and no failed log entry.
            // Read inside this try: a closed store throws here, which must not replace the attempt's error.
            if (store.chatTrashState(chatRef.chaId, chatRef.chatId)?.trashedAt === null) {
                store.memory.appendRun(chatRef.chaId, chatRef.chatId, epoch, run);
            }
        } catch (error) {
            if (arg.usageLog) arg.usageLog.failures++;
            console.warn("Could not append chapter run", {
                chaId: chatRef.chaId,
                chatId: chatRef.chatId,
                error: auxiliaryRunError(host, error),
            });
        }
    }
}

function chapterAnswer(response: Awaited<ReturnType<MemoryHost["request"]>>): ChapterText | { reason: string } {
    if (response.type === "fail") return { reason: response.result };
    if (response.type !== "success") return { reason: `Unexpected response type: ${response.type}` };
    if (typeof response.result !== "string" || !response.result.trim()) {
        return { reason: "The model's answer is empty" };
    }
    return readChapter(response.result) ?? { reason: "The answer needs a chapter title and synopsis" };
}

function sameMembers(current: ChapterEvent[], sent: ChapterEvent[]): boolean {
    return (
        current.length === sent.length && current.every(({ id, mark }, i) => id === sent[i].id && mark === sent[i].mark)
    );
}

function newChapter(text: ChapterText, events: ChapterEvent[]): MemoryChapter {
    return { id: randomUUID(), ...text, events: events.map(({ id, mark }) => ({ id, mark })) };
}

/** Keep existing chapters, including stale ones, and attempt each ordered unit at most once. */
export async function makeChapters(arg: ChapterCall & { limit: number }) {
    const { store, chatRef, epoch, guard, limit } = arg;
    const { chaId, chatId } = chatRef;
    guard();
    const usageLog = arg.usageLog ?? { failures: 0 };

    const attempted = new Set<string>();
    let made = 0;
    let failed = 0;
    const unitKey = (unit: ChapterEvent[]) => JSON.stringify(unit.map(({ id }) => id));
    let plannedRevision: string | undefined;
    let inputs: ReturnType<typeof chapterPlan> = null;
    let planned: ChapterEvent[][] = [];
    const plan = () => {
        const revision = `${store.chatRevision(chaId, chatId)}|${store.memory.readRevision(chaId, chatId, { chapters: true })}`;
        if (
            revision !== plannedRevision ||
            (inputs && store.memory.readWriterSettings(inputs.memoryPresetId).eventsPerGroup !== inputs.eventsPerGroup)
        ) {
            inputs = chapterPlan(store, chatRef);
            planned = plannedUnits(inputs);
            plannedRevision = revision;
        }
        return planned;
    };
    for (;;) {
        const units = plan();
        const unit = attempted.size < limit && units.find((events) => !attempted.has(unitKey(events)));
        if (!unit) return { made, failed, left: units.length, ...usageWarning(usageLog.failures) };
        attempted.add(unitKey(unit));
        try {
            const saved = await attemptChapter({ ...arg, usageLog }, unit, (answer) => {
                if (!plan().some((events) => sameMembers(events, unit))) return false;
                store.memory.chapters.add(chaId, chatId, epoch, newChapter(answer, unit));
                for (const event of unit) inputs?.claimed.add(event.id);
                // Dates and group balancing can change adjacent units when a chapter claims events.
                planned = plannedUnits(inputs);
                plannedRevision = `${store.chatRevision(chaId, chatId)}|${store.memory.readRevision(chaId, chatId, { chapters: true })}`;
                return true;
            });
            if (saved) made++;
            else failed++;
        } catch (error) {
            if (made > 0 && error instanceof GenerationRunnerError && error.status === 409) {
                return { made, failed, left: units.length, ...usageWarning(usageLog.failures) };
            }
            throw error;
        }
    }
}

/** Unretracted listed events may keep the chapter alive even when no message places them. */
function remakeMembers(store: ChapterStore, chatRef: MemoryChatRef, chapterId: string) {
    const chapter = listChapters(store, chatRef).find(({ id }) => id === chapterId);
    if (!chapter) return null;
    const chat = store.readChatSource(chatRef.chaId, chatRef.chatId).data;
    if (!chat) return null;
    const members = new Set(chapter.events.map(({ id }) => id));
    const live = readEvents(store, chatRef, members).filter(({ status }) => status !== "retracted");
    return { live: live.length, placed: placedEvents(live, chat.message), title: chapter.title };
}

/** A repeat after removal answers "removed" without a write. A failed or outdated remake keeps the old chapter. */
export async function remakeChapter(
    arg: ChapterCall & { chapterId: string },
): Promise<"replaced" | "removed" | "kept" | ({ remade: "replaced" | "kept" } & ReturnType<typeof usageWarning>)> {
    const { store, chatRef, epoch, chapterId, guard } = arg;
    const { chaId, chatId } = chatRef;
    guard();
    const members = remakeMembers(store, chatRef, chapterId);
    if (!members) return "removed";
    if (!members.live) {
        store.memory.chapters.remove(chaId, chatId, epoch, [chapterId]);
        return "removed";
    }
    if (!members.placed.length) return "kept";
    const usageLog = arg.usageLog ?? { failures: 0 };
    const saved = await attemptChapter(
        { ...arg, usageLog },
        members.placed,
        (answer) => {
            const current = remakeMembers(store, chatRef, chapterId);
            if (!current || !sameMembers(current.placed, members.placed)) return false;
            store.memory.chapters.replace(chaId, chatId, epoch, chapterId, newChapter(answer, members.placed));
            return true;
        },
        members.title,
    );
    const remade = saved ? "replaced" : "kept";
    return usageLog.failures > 0 ? { remade, ...usageWarning(usageLog.failures) } : remade;
}

const CHAPTER_REFUSALS: Readonly<Record<NonNullable<ReturnType<typeof jobMemoryBlockingReason>>, string>> = {
    pluginModel: "The memory model is a plugin model, which needs this tab, so it cannot make chapters",
    requestTrigger:
        "A request trigger applies to this chat's requests, which needs this tab, so it cannot make chapters",
};

/** Run a chapter command under record admission and the detached writer's model request policy. */
export async function runMemoryChapters(job: RunningJob, deps: GenerationRunnerDeps): Promise<void> {
    const { command } = job;
    if (command?.type !== "memoryChapters") {
        throw new GenerationRunnerError(400, "Expected a memoryChapters command", { stage: "setup" });
    }
    const { store } = deps;
    const { characterId, chatId } = job.context;
    const scope = admitRecord(job, deps, undefined);
    try {
        const blocking = jobMemoryBlockingReason(scope, ["chapter"]);
        if (blocking !== null) throw new GenerationRunnerError(409, CHAPTER_REFUSALS[blocking]);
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
        if (job.signal.aborted) throw job.signal.reason ?? new Error("The chapter command was aborted");
        job.assertWritable?.();
        if (store.epoch() !== base.epoch || store.chatSourceGeneration(characterId, chatId) !== base.sourceGeneration) {
            throw new GenerationRunnerError(409, "The chat changed while making chapters");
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
        const arg: ChapterCall = {
            store,
            scope,
            host,
            tokenizer,
            tokenPolicy: base.tokenPolicy,
            trigger: "manual",
            chatRef: base.chatRef,
            epoch: base.epoch,
            guard,
        };
        let result: StructuredMemoryChaptersResult & ReturnType<typeof usageWarning>;
        if ("limit" in command) {
            result = { kind: "memoryChapters", ...(await makeChapters({ ...arg, limit: command.limit })) };
        } else {
            const remade = await remakeChapter({ ...arg, chapterId: command.remake });
            result = { kind: "memoryChapters", ...(typeof remade === "string" ? { remade } : remade) };
        }
        job.emit({ type: "done", revision: store.chatRevision(characterId, chatId), result });
    } catch (error) {
        if (error instanceof MemoryHostFailure) {
            throw new GenerationRunnerError(500, error.message, { stage: "request" });
        }
        throw error;
    }
}
