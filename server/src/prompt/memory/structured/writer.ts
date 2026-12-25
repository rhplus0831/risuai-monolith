import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { truncateCheckpointText as clampText } from "../../../../../shared/chatCheckpoints.ts";
import type { ChatGroup, ChatOp } from "../../../../../shared/chats.ts";
import type { Message } from "../../../../../shared/database.ts";
import { selectedHypaV3Preset } from "../../../../../shared/hypaV3Presets.ts";
import type { MemoryChatRef, MemoryTokenPolicy } from "../../../../../shared/jobs.ts";
import { LLMFormat } from "../../../../../shared/llm.ts";
import { BASE_LLM_MODELS } from "../../../../../shared/llm/models.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import { MAX_READ_RESPONSE_BYTES } from "../../../../../shared/resources.ts";
import {
    hypaV3DataHoldsSummaries,
    isSealedHypaV3Data,
    isWriterRun,
    type MemoryAnalysisResult,
    type MemoryEvent,
    type MemoryInputBreakdown,
    type MemoryPage,
    type MemoryPatch,
    type StructuredMemoryFlushResult,
    type MemoryReceipt,
    type MemoryRun,
    type MemoryRunTrigger,
    type MemoryStageUsage,
    type MemoryThread,
    greetingCited,
    storedMemoryGreeting,
    storedMemorySources,
    memoryThreadEnded,
    memoryWriterReads,
    normalizeStructuredMemorySettings,
    resolveRelationshipStandingHardCap,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    structuredMemoryEmbeddingLanes,
    structuredMemoryHighlightOverride,
    structuredMemoryInstructionsOverride,
    structuredMemoryWriterLanguage,
    writerPaused,
} from "../../../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../../../shared/valueKinds.ts";
import {
    messageSourceHash,
    type MemoryChanges,
    type MemoryContents,
    type MemoryEventWrite,
} from "../../../data/memoryStore.ts";
import { ResourceBatchConflictError, ResourceConflictError, type ResourceStore } from "../../../data/resourceStore.ts";
import type { ResourceKind } from "../../../data/kinds.ts";
import { jobModuleLorebooks } from "../../../jobs/cbsHost.ts";
import { readEffectiveCharacter } from "../../../jobs/effectiveCharacter.ts";
import { JobWriteConflictError } from "../../../jobs/generationJobs.ts";
import {
    type JobScope,
    memorySettingsFingerprint,
    resolveScopeMemoryFallbackModel,
    resolveScopeMemoryModel,
    scopeChat,
} from "../../../jobs/jobScope.ts";
import { HypaProcesser } from "../../embeddings.ts";
import type { MemoryHost } from "../host.ts";
import { MemoryHostFailure, type MemoryTaskHostDeps } from "../memoryTaskHost.ts";
import type { StructuredMemoryCommit, StructuredMemoryWriter, StructuredMemoryWriterResult } from "../memoryTasks.ts";
import { adoptedEvents } from "./adopt.ts";
import { admitAnalysis, type Admission, parseAnalysis } from "./analysis.ts";
import {
    applyCompactions,
    applyStandaloneCompactions,
    type Compaction,
    compactionChunks,
    type CompactionTarget,
    compactionTargets,
    readBatchCompaction,
    readCompaction,
    REBUILD_INLINE_COMPACT_CHARS,
    stagedCompactionTargets,
} from "./compact.ts";
import {
    type AliasSeed,
    aliasSeeds,
    castSlice,
    changedSectionTexts,
    type HighlightRule,
    type PagePlan,
    type PageChanges,
    type PageStamp,
    planPages,
    receiptPages,
    sectionWarning,
    storedText,
    updateHeldCandidates,
    type Warning,
    withoutFrozenTargets,
} from "./pages.ts";
import {
    actionablePatchPage,
    applyPatches,
    commitPages,
    mergePatchTargets,
    parsePatches,
    showTargets,
} from "./patches.ts";
import {
    analysisSlots,
    assembleAnalysisPrompt,
    assembleBatchCompactPrompt,
    assembleCompactPrompt,
    assemblePatchPrompt,
    batchCompactSlots,
    compactSlots,
    fillSlots,
    type FilledPrompt,
    greetingEntry,
    messageEntryLabel,
    parseCustomFrame,
    patchSlots,
    promptThreads,
    sceneTakenBackLines,
} from "./prompts.ts";
import {
    applyEventFacts,
    canTellFact,
    factVectorText,
    namesFact,
    promptFacts,
    readFacts,
    withLinkedEvents,
} from "./facts.ts";
import { quoteTags, type QuoteTags } from "./quoteTags.ts";
import { reconcileEvents } from "./reconcile.ts";
import { eventVectorTexts } from "./retrieve.ts";
import {
    auxiliaryRun,
    auxiliaryRunError,
    collectRunLabels,
    countStageInput,
    cutOffError,
    memoryModelName,
    mergeInputBreakdowns,
    requestMemoryStage,
    type StageInput,
    stageUsage,
} from "./usage.ts";
import { writerGreeting, windowStillConfirmed, type WriterCeiling, type WriterWindow } from "./window.ts";

/**
 * The Structured Memory writer: an analysis call per window unless a failed run supplies its parsed
 * analysis, a patch call when due and a writable target can be shown, and compaction calls for chunks
 * of sections a patch left past its budget. Windows and flushes have separate kinds of `memory_runs`
 * rows. The records are the writer's whole state: a restart loses nothing,
 * and pausing needs no table of its own. Analysis uses the chat's memory connection; patch and
 * compaction can name their own connections in the captured preset.
 *
 * - Hold: a chat with HypaV3 summaries and no records waits for a person to adopt or decline them in the
 *   memory panel (`adoptionHold`), which keeps one owner per chat. No run opens, a manual one included,
 *   with no call and no row (`awaitingAdoption`), and `commitWindow` refuses a run that met the hold
 *   later. Nothing is lost by waiting: the summaries stay stored, and so do the turns.
 * - Interrupted runs: one task runs per chat, so a `pending` row found at a start is abandoned (a
 *   cancel, a checkpoint load, maintenance, a restart, a deadline). The write that opens the new run
 *   closes it `skipped` (`interrupted`). It proves nothing about the model, so it is no failure.
 * - Pause: `consecutiveFailures` failed rows at the end of the runs, with skipped rows neither counting
 *   nor resetting and a recorded one resetting, stop an automatic run with no call and no row
 *   (`writerPaused`). A manual start runs past it.
 * - Replay: the newest row that did not record is the only one read. Its input is kept, exactly,
 *   when its window (message anchors and greeting citation) and settings are still this run's, its
 *   parsed text contains the greeting expanded once and tagged at this run's start, and it lists all a
 *   person took back of the scene since; otherwise, so that fixed instructions take effect, a regrouped
 *   window rebuilds, and a reverted scene stays reverted, the prompt is built anew. An accepted failed
 *   row with `analysis` supplies it as stored, without parsing, validation, or an analysis call; otherwise
 *   its input is sent again and parsed with the tag map built now from the same sources and settings.
 *   Reused analysis has no parser warnings, which are not stored, and is admitted against fresh records.
 *   A row keeps its `input` and `patchInput` only while a retry can use them:
 *   every commit that settles a run has the store strip both from every run but the newest failed or
 *   skipped one and any pending one (`commitWindow`), so a failed window still replays after a newer run
 *   opened and recorded, and a recorded run's prompts leave the checkpoint and snapshot bytes.
 * - Snapshot: the exact input is stored in a `pending` row before an analysis call or reuse. Reused
 *   analysis joins the in-memory run after that write, so the opening size check still reserves its
 *   space in the record margin. An input too large for a record fails the run with no call.
 * - Before the closing commit, a provider failure, an empty or unexpected answer, or an answer
 *   `parseAnalysis` refuses ends the run `failed`, with a redacted error and no event. During a model
 *   call a `MemoryHostFailure` attempts that failed write and propagates; other throws leave the row
 *   `pending` for the next start. `commit` throws once the task ended, discarding late output.
 * - Patch call: after admission, a live window with targets can defer under `patchBatchEvents`, keeping
 *   its resolved targets in the event's `pendingPatch`. The event, scene, threads, created pages and links
 *   still commit. The count, an important event or created page under `patchFlushImportant`, or the
 *   distinct-page limit makes a flush due, counting only actionable pending events and their writable
 *   live non-scene targets alongside this window. One call covers all eligible pending events and this window.
 *   Each patched or compacted page takes evidence only from the events that named it. A closing attempt
 *   refuses `windowChanged` if an included pending event changed or no longer takes part, or the window
 *   became a repeat; otherwise it settles shown or permanently deleted targets in the same write. Historical windows and dry
 *   runs patch only themselves, and a window without targets leaves pending events alone.
 *   It has no snapshot of its own: an eligible retry reuses the failed run's parsed
 *   analysis and builds new targets against fresh records, and the closing write keeps what it sent.
 *   A failed call ends the run `patchFailed` (`cutOff` at a token limit) and leaves pending events waiting. A
 *   page it may not touch is no such failure: that page is listed and the rest commit, keeping refused and
 *   trashed targets for retry.
 * - Flush without a window: `flushPendingPatches` makes one pass over eligible pending events and settles
 *   only shown or permanently deleted targets in the same write as the flush run. Its result reports attempted events, pages, refusals,
 *   warnings, model and tokens. With nothing shown or settled it succeeds without a run, retaining refusals.
 *   A failed call can report a run to its caller. It warms changed sections
 *   after commit and keeps the result if warming fails.
 * - Compaction: it comes before the commit, in the one run, so the event, its pages, and the recorded run
 *   stay one commit. A dry commit names the sections, grouped into calls by body length; only an
 *   unreadable batch answer retries each section singly. Every closing attempt recomputes the changes
 *   with stable new-page and scene ids. A compaction no longer allowed by fresh records is dropped.
 *   Returned call failures and unusable bodies warn; throws go as for the patch call. A dry run makes
 *   no compaction call. Prompts and answers stay out of the run, whose record margin does not cover them.
 * - Success: one commit writes the event, its threads, its pages, and the recorded run. A refusal for
 *   the revision admits the answer again against fresh records, with no call, and a new page keeps its
 *   id, which the patches name.
 * - Receipt: a recorded or failed run carries one, and that commit copies it onto the window's assistant
 *   messages (`commitWindow`), where a person reads it. The writer itself never touches the chat.
 * - Warming: the committed event's summary and key lines and the sections it changed are embedded into
 *   the shared vector cache after the recorded commit. Returned errors and throws both keep that row.
 * - Store: a run reads and writes through the `memory` it is given, the live records or a rebuild's staged
 *   set (`createStructuredWriter`). So a rebuild's writer stands on what the run wrote, and a chat's run is
 *   defended at the writer's one live write (`commitWindow`).
 * - A historical write (`historical`, a backfill or a live window before stored evidence) leaves current
 *   state alone: it merges into no later event, rewrites no scene, moves no thread, and neither patches
 *   nor adds outgoing links to pages in `frozenPages`. Relationship shifts remain event evidence. New
 *   pages outside the frozen set still take patches and links. Earlier evidence can add holders and
 *   sources to a live fact without rewriting its content or changing its recency.
 * - Custom prompts: under the preset's `fineTuning`, its own ChatML is each call's whole frame
 *   (`parseCustomFrame`), with the same slots and the same validation of the answer. The run and its
 *   receipts carry `customPrompt`, a stored input is replayed only under the same mode, and a frame that
 *   is blank, is not ChatML, or lacks a required slot fails the run `customPromptInvalid` with no call:
 *   the analysis frame in the opening write, the patch frame as a patch failure. A custom patch frame can
 *   be any length, so its prompt is checked against the record margin before the call, as is a batch
 *   with earlier events. Compaction keeps its default frame.
 * - Dry run (`dryRun`, the test run): the prompt is built anew, the answer is admitted as if the window
 *   were new, no compaction call is made and nothing is warmed, and every write still goes through the
 *   caller's `commit`, which keeps what a recording would have written and stores none of it.
 */

export { writerPaused };

const isRebuildTrigger = (trigger: MemoryRunTrigger) =>
    trigger === "rebuild" || trigger === "fresh" || trigger === "backfill";

type WriterArg = Parameters<StructuredMemoryWriter>[0];
type WriterContext = Pick<WriterArg, "host" | "scope"> & {
    input: Pick<WriterArg["input"], "chatRef" | "rebuild">;
};
type FlushArg = WriterContext &
    Pick<WriterArg, "tokenizer" | "commit"> & {
        tokenPolicy?: MemoryTokenPolicy;
        trigger?: "manual" | "rebuild";
        recordFailure?(run: MemoryRun): void;
        /** The caller's abort, separate from a host failure that can end vector warming. */
        signal: AbortSignal;
    };

/** What a run reads and writes of a chat's memory: its live records or a rebuild's staged set. */
export type WriterMemory = Pick<ResourceStore["memory"], "readContents" | "readRecord" | "write">;

type WriterStore = { memory: WriterMemory } & Pick<ResourceStore, "chatMeta" | "readMessageEvidence">;

type PendingEvent = MemoryEvent & { pendingPatch: NonNullable<MemoryEvent["pendingPatch"]> };
type WriterStage = "analysis" | "patch" | "compact";
type WriterPrompt = Pick<FilledPrompt, "formated" | "cacheableSystemPrefix"> &
    Partial<Pick<FilledPrompt, "slotOccurrences">>;

// Anthropic prompt-caching minimums. Unmapped models are omitted on purpose; host.tokenize is a
// best-effort estimate using the main model's tokenizer, not a certification of the stage model's count.
const WRITER_CACHE_FLOORS = new Map<string, number>([
    ["claude-opus-4-6", 4096],
    ["claude-opus-4-5-20251101", 4096],
    ["claude-haiku-4-5-20251001", 4096],
    ["claude-3-5-haiku-latest", 2048],
    ["claude-3-5-haiku-20241022", 2048],
    ["claude-3-haiku-20240307", 2048],
    ["claude-sonnet-4-6", 1024],
    ["claude-sonnet-4-5-20250929", 1024],
    ["claude-sonnet-4-20250514", 1024],
    ["claude-3-7-sonnet-latest", 1024],
    ["claude-3-7-sonnet-20250219", 1024],
    ["claude-opus-4-1-20250805", 1024],
    ["claude-opus-4-20250514", 1024],
]);

/** Mark a request copy only; stored/replayed input and the prompt counted for usage stay unmarked. */
async function writerRequestMessages(
    host: Pick<MemoryHost, "tokenize">,
    prompt: WriterPrompt,
    stage: WriterStage,
    resolved: ReturnType<typeof resolveScopeMemoryModel>,
): Promise<OpenAIChat[]> {
    const { formated } = prompt;
    if (stage === "compact" || !prompt.cacheableSystemPrefix || resolved.kind !== "resolved") return formated;
    const { modelInfo, aiModel } = resolved;
    if (modelInfo.format !== LLMFormat.Anthropic) return formated;
    // Resolution clones catalogue entries. Match their catalogue id as well as wire identity: custom
    // Anthropic descriptors can borrow a built-in internalID without being that catalogue model.
    const catalog = BASE_LLM_MODELS.find((model) => model.id === aiModel);
    if (
        !catalog ||
        modelInfo.id !== catalog.id ||
        modelInfo.internalID !== catalog.internalID ||
        modelInfo.provider !== catalog.provider ||
        modelInfo.format !== catalog.format
    )
        return formated;
    const floor = WRITER_CACHE_FLOORS.get(catalog.id);
    const first = formated[0];
    if (floor === undefined || first?.role !== "system" || !((await host.tokenize(first.content)) >= floor))
        return formated;
    return formated.map((message, index) => (index === 0 ? { ...message, cachePoint: true } : { ...message }));
}

/** A run whose snapshot is stored: what the call and the later commits work from. */
type OpenedRun = {
    run: MemoryRun;
    formated: OpenAIChat[];
    cacheableSystemPrefix?: true;
    analysisInput: StageInput;
    revision: string;
    quoteTags: QuoteTags;
    analysis?: MemoryAnalysisResult;
};

/** What every admission of one run's answer works from. */
type Recording = {
    analysis: MemoryAnalysisResult;
    /** What bounding the answer cut. */
    warnings: readonly Warning[];
    seeds: readonly AliasSeed[];
    /** The threads the draft moves. */
    named: ReadonlySet<string>;
    /** A new page's id by its name key, the same on every attempt, because the patches name it. */
    newPageId(key: string): string;
};

/** A write's tries while the memory revision keeps moving. */
const WRITE_ATTEMPTS = 3;
/**
 * What a stored snapshot leaves of a record for the rest of its run. The analysis, the patches and what
 * their call sent, the receipt, and the error are bounded by `STRUCTURED_MEMORY_LIMITS`: about 3.5 MiB
 * with every text at its longest in escapes.
 */
const RUN_RECORD_MARGIN_BYTES = 4 * 1024 * 1024;

/**
 * A request's settings as the writer takes them: its own temperature and without the preset's structured
 * output, because `jsonSchemaEnabled` and `extractJson` shape the chat's replies, not the writer's
 * fixed format, and would keep its JSON from arriving. All three are root fields of the prompt preset
 * that a request reads from its db.
 */
export function writerRequestDb<T extends object>(db: T, temperature?: number) {
    const resolved =
        temperature ?? writerSettingsForDb(db as Parameters<typeof selectedHypaV3Preset>[0]).writerTemperature;
    return { ...db, temperature: Math.round(resolved * 100), jsonSchemaEnabled: false, extractJson: "" };
}

/**
 * A writer task's host dependencies: every request, including a named stage's, gets its own copy of
 * `writerRequestDb` without changing its profile selection. `MemoryHost` serves both task kinds.
 */
export function writerHostDeps(deps: MemoryTaskHostDeps, db: JobScope["db"]): MemoryTaskHostDeps {
    const { writerTemperature } = writerSettingsForDb(db);
    return {
        ...deps,
        llm: {
            runInJob: (spec) =>
                deps.llm.runInJob({
                    ...spec,
                    loaded: { ...spec.loaded, db: writerRequestDb(spec.loaded.db, writerTemperature) },
                }),
        },
    };
}

/** A run or a trashed page alone still leaves the chat open to adopting HypaV3 summaries. */
export function allowsAdoption({ adoptionDeclined, pages, events, threads, facts }: MemoryContents): boolean {
    return !adoptionDeclined && [pages, events, threads, facts].every(({ length }) => length === 0);
}

function adoptableCount(data: unknown): number {
    return adoptedEvents({ data, messages: [], hashOf: () => "", newId: () => "" }).length;
}

/** Recheck the live adoption choice at commit, when only the chat metadata is already in hand. */
export function commitAdoptionHold(
    memory: Pick<ResourceStore["memory"], "allowsAdoption">,
    { chaId, chatId }: MemoryChatRef,
    data: unknown,
): boolean {
    return (
        hypaV3DataHoldsSummaries(data) &&
        !isSealedHypaV3Data(data) &&
        memory.allowsAdoption(chaId, chatId) &&
        adoptableCount(data) > 0
    );
}

/**
 * Count the events a chat would adopt while it waits for a decision, using the adopt route's checks.
 * Only eligible chats read the summaries. Sealed or blank summaries produce no events and no hold.
 */
export function adoptionHold(contents: MemoryContents, hypaV3Data: () => unknown): number {
    if (!allowsAdoption(contents)) return 0;
    return adoptableCount(hypaV3Data());
}

/** `adoptionHold` of the chat `contents` lists, from its stored metadata. */
export function chatAdoptionHold(
    store: Pick<ResourceStore, "chatMeta">,
    chaId: string,
    chatId: string,
    contents: MemoryContents,
): number {
    return adoptionHold(contents, () => store.chatMeta(chaId, chatId)?.data.hypaV3Data);
}

export const writerSettingsForDb = (db: Parameters<typeof selectedHypaV3Preset>[0]) =>
    normalizeStructuredMemorySettings(selectedHypaV3Preset(db)?.settings?.structured);

export const writerSettings = (host: MemoryHost) => writerSettingsForDb(host.db);

/**
 * How a run highlights what it writes: the chat's mode, else the preset's. A rebuild or a backfill writes
 * a chat's past over again, so it asks nobody to look at each change.
 */
function highlightRule({ host, input, scope }: WriterContext): HighlightRule {
    const { highlightMode, highlightKinds, highlightChangeGrade } = writerSettings(host);
    return {
        mode: input.rebuild ? "none" : (structuredMemoryHighlightOverride(scopeChat(scope)) ?? highlightMode),
        kinds: highlightKinds,
        changeGrade: highlightChangeGrade,
    };
}

/** A saved run's window compared with fresh messages under each saved source's hash version. */
const sameWindow = (run: MemoryRun, window: WriterWindow) => {
    const source = storedMemoryGreeting(run.greeting);
    const current = window.greeting?.source ?? null;
    if (source || current) {
        if (!greetingCited(source, current)) return false;
    }
    const sources = run.window;
    return (
        sources.length === window.sources.length &&
        sources.every(
            ({ messageId, hash }, i) =>
                messageId === window.sources[i].messageId && messageSourceHash(window.messages[i], hash) === hash,
        )
    );
};

/** A stored input as messages; null for one a run could not have written. */
function parsedInput(text: string): OpenAIChat[] | null {
    try {
        const parsed: unknown = JSON.parse(text);
        return Array.isArray(parsed) ? (parsed as OpenAIChat[]) : null;
    } catch {
        return null;
    }
}

/** A message's speaker label: the persona, the attributed character when known, else the chat's owner. */
function speakerLabels(arg: WriterArg, ownerName: string) {
    return (message: Message): string => {
        if (message.role === "user") {
            return arg.host.userName();
        }
        const speaker = message.saying
            ? arg.scope.db.characters.find((entry) => entry?.chaId === message.saying)
            : undefined;
        return speaker?.name || ownerName;
    };
}

/** Every page `contents` lists, whole: the store has no bulk read. */
function readPages(
    store: Pick<WriterStore, "memory">,
    arg: Pick<WriterContext, "input">,
    contents: MemoryContents,
): MemoryPage[] {
    const { chaId, chatId } = arg.input.chatRef;
    return contents.pages.flatMap(({ id }) => store.memory.readRecord(chaId, chatId, "pages", id)?.data ?? []);
}

/**
 * Pending events that still take part against the chat as stored now, in contents order. A re-record
 * excludes its old event. Stored records are not shape-checked, so a malformed pending field waits.
 * With no candidates this reads no chat; callers leave historical windows and dry runs out.
 */
export function pendingBatch(
    store: Pick<WriterStore, "memory" | "readMessageEvidence">,
    { chaId, chatId }: MemoryChatRef,
    contents: MemoryContents,
    rerecords?: string,
): PendingEvent[] {
    const candidates: PendingEvent[] = [];
    for (const row of contents.events) {
        if (!row.pendingPatch || row.status !== "active" || row.id === rerecords) continue;
        const event = store.memory.readRecord(chaId, chatId, "events", row.id)?.data;
        if (!event || event.rerecord) continue;
        const pending: unknown = event.pendingPatch;
        if (
            !isPlainObject(pending) ||
            !Array.isArray(pending.targets) ||
            !pending.targets.every(
                (target) =>
                    isPlainObject(target) &&
                    typeof target.pageId === "string" &&
                    (target.reason === undefined || typeof target.reason === "string"),
            )
        ) {
            continue;
        }
        candidates.push(event as PendingEvent);
    }
    if (candidates.length === 0) return [];
    const ids = candidates.flatMap(({ sources }) => storedMemorySources(sources).map(({ messageId }) => messageId));
    const messages = store.readMessageEvidence(chaId, chatId, ids);
    if (!messages) return [];
    const reconciled = reconcileEvents(candidates, messages);
    return candidates.filter((_, index) => reconciled[index].status === "active");
}

/** Only pending events with a shown target belong in the prompt; all pending events still settle. */
function shownPendingEvents(events: readonly PendingEvent[], seen: ReadonlyMap<string, unknown>): PendingEvent[] {
    return events.filter((event) => event.pendingPatch.targets.some(({ pageId }) => seen.has(pageId)));
}

/** Only shown targets and permanently deleted pages settle; refused and trashed targets wait. */
function settlePendingTargets(
    events: readonly PendingEvent[],
    fresh: MemoryContents,
    seen: ReadonlyMap<string, unknown>,
): MemoryEvent[] {
    const existing = new Set([...fresh.pages, ...fresh.trash].map(({ id }) => id));
    return events.map(({ pendingPatch, ...event }) => {
        const targets = pendingPatch.targets.filter(({ pageId }) => !seen.has(pageId) && existing.has(pageId));
        return targets.length > 0 ? { ...event, pendingPatch: { targets } } : event;
    });
}

/** The language a run writes in: the chat's override, its owner's, the preset's, then the app's. */
export function writerLanguage({
    scope,
    host,
    input,
}: Pick<WriterArg, "scope" | "host"> & {
    input: Pick<WriterArg["input"], "chatRef">;
}): string {
    const owner = scope.db.characters.find((entry) => entry?.chaId === input.chatRef.chaId);
    return structuredMemoryWriterLanguage(scopeChat(scope), owner, writerSettings(host).language, host.db.language);
}

/** The chat owner's own instructions for the analysis, patch, and compaction calls, when it has any. */
function writerOwnerInstructions({ scope, input }: Pick<WriterContext, "scope" | "input">): string | undefined {
    return structuredMemoryInstructionsOverride(
        scope.db.characters.find((entry) => entry?.chaId === input.chatRef.chaId),
    );
}

/**
 * The prompt for `arg.window`, from the records as `contents` lists them: the default frame with the
 * preset's `instructions`, or under `fineTuning` the preset's own analysis frame, which is checked
 * before any slot is written; `invalid` is why it cannot be the prompt.
 */
function buildPrompt(
    store: Pick<WriterStore, "memory">,
    arg: WriterArg,
    contents: MemoryContents,
    tags: QuoteTags,
): FilledPrompt | { invalid: string } {
    const { scope, host, input, window } = arg;
    const { chaId, chatId } = input.chatRef;
    const settings = writerSettings(host);
    const frame = settings.fineTuning ? parseCustomFrame(host, settings.analysisPrompt, "analysis") : null;
    if (frame && !frame.ok) {
        return { invalid: frame.error };
    }
    const chat = scopeChat(scope);
    const owner = scope.db.characters.find((entry) => entry?.chaId === chaId);
    const pages = readPages(store, arg, contents);
    const scene = pages.find(({ type }) => type === "scene") ?? null;
    // Every open thread, since which ones the prompt lists depends on who is on stage (`promptThreads`).
    const open: MemoryThread[] = contents.threads
        .filter(({ state }) => !memoryThreadEnded(state))
        .flatMap(({ id }) => store.memory.readRecord(chaId, chatId, "threads", id)?.data ?? []);
    const { listed: threads, more: moreThreads } = promptThreads(open, new Set(scene?.participants ?? []));
    const { facts: liveFacts } = readFacts(store.memory, input.chatRef, contents);
    const { listed: facts, more: moreFacts } = promptFacts(liveFacts, new Set(scene?.participants ?? []));
    const slots = analysisSlots({
        language: writerLanguage(arg),
        pageCandidatesLimit: settings.pageCandidates,
        keyLineGuidance: settings.keyLineGuidance,
        ownerInstructions: writerOwnerInstructions(arg),
        omitUserMessages: settings.omitUserMessages,
        cast: castSlice(pages, [
            ...(window.greeting ? [{ data: window.greeting.text }] : []),
            ...window.messages.filter((message) => memoryWriterReads(message, settings)),
        ]),
        scene,
        threads,
        moreThreads,
        facts,
        moreFacts,
        previousTitle: contents.events.findLast(({ status }) => status === "active")?.title,
        messages: chat?.message ?? [],
        window,
        tags,
        speaker: speakerLabels(arg, owner?.name ?? ""),
        greetingSpeaker: owner?.name ?? "",
    });
    return frame ? fillSlots(frame.messages, slots) : assembleAnalysisPrompt(host, settings.instructions, slots);
}

/** Only a failed run with parsed analysis can use the narrower digest. */
function matchesAnalysisSettings(run: MemoryRun, arg: WriterArg): boolean {
    if (run.settingsFingerprint === arg.input.settingsFingerprint) return true;
    return (
        run.result === "failed" &&
        !!run.analysis &&
        !!run.analysisFingerprint &&
        run.analysisFingerprint === memorySettingsFingerprint(arg.scope, "analysis")
    );
}

/**
 * The input to keep, from the newest run that did not record, when it is still this run's, with its
 * stored analysis only if it failed. That analysis replaces the call; otherwise the input is sent again.
 * An input must hold every line the scene now lists as taken back: compared with its parsed text, so that JSON's
 * escapes cannot hide one. Its scene slot quoting the same text as the scene does not count. A stored
 * input is also one of this run's prompt mode: a fingerprint that matches does not say which frame built
 * it, and a custom frame must not replay a default input or the other way round. A greeting's citation is
 * over its stored text, so the input must also list the greeting as it expands and gets tagged now:
 * its whole entry up to the label of the message entry after it, since the expansion alone can occur
 * in a message or begin a longer greeting. A greeting-only window has no next label, and a saved
 * greeting that only continues the new one still replays. The same sources, expanded greeting and
 * settings produce the same tag map, which parses a replay's answer too.
 */
function replayedInput(
    store: Pick<WriterStore, "memory">,
    arg: WriterArg,
    contents: MemoryContents,
    tags: QuoteTags,
): {
    text: string;
    formated: OpenAIChat[];
    analysis?: MemoryAnalysisResult;
    inputBreakdown?: MemoryInputBreakdown;
} | null {
    const { chaId, chatId } = arg.input.chatRef;
    const run = store.memory.readContents(chaId, chatId, { retryRun: true, kinds: [] })?.retryRun;
    if (
        !run?.input ||
        !matchesAnalysisSettings(run, arg) ||
        Boolean(run.customPrompt) !== writerSettings(arg.host).fineTuning ||
        !sameWindow(run, arg.window)
    ) {
        return null;
    }
    const formated = parsedInput(run.input);
    const sceneRow = contents.pages.find(({ type }) => type === "scene");
    const scene = sceneRow ? (store.memory.readRecord(chaId, chatId, "pages", sceneRow.id)?.data ?? null) : null;
    const lists = (line: string) => formated?.some(({ content }) => content.includes(line));
    const { messages, sources } = arg.window;
    const settings = writerSettings(arg.host);
    const next = messages.findIndex((message) => memoryWriterReads(message, settings));
    const owner = arg.scope.db.characters.find((entry) => entry?.chaId === chaId);
    return formated &&
        sceneTakenBackLines(scene).every(lists) &&
        (tags.greeting === undefined ||
            lists(
                greetingEntry(owner?.name ?? "", tags.greeting) +
                    (next < 0 ? "" : `\n\n${messageEntryLabel(sources[next].messageId)}`),
            ))
        ? {
              text: run.input,
              formated,
              analysis: run.result === "failed" ? run.analysis : undefined,
              inputBreakdown: run.usage?.stages.find(({ stage }) => stage === "analysis")?.inputBreakdown,
          }
        : null;
}

function recordStage(run: MemoryRun, entry: MemoryStageUsage): MemoryRun {
    const stages = [...(run.usage?.stages ?? [])];
    const index = stages.findIndex(({ stage }) => stage === entry.stage);
    if (index === -1) stages.push(entry);
    else stages[index] = entry;
    return {
        ...run,
        usage: { stages },
        inputTokens: stages.reduce((sum, stage) => sum + stage.inputTokens, 0),
        outputTokens: stages.reduce((sum, stage) => sum + stage.outputTokens, 0),
    };
}

/**
 * `run` as a failure, with the receipt a later reader shows; `reason` is a stored code. A run under a
 * custom prompt says so on its receipt and keeps the error there too, so a person tuning the prompt reads
 * the missing field or slot where the receipt is.
 */
function failedRun(run: MemoryRun, reason: string, error: string): MemoryRun & { receipt: MemoryReceipt } {
    const receipt: MemoryReceipt = {
        state: "failed",
        reason,
        runId: run.id,
        pages: [],
        refused: [],
        unverified: [],
        warnings: [],
        model: run.model,
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
        ...(run.customPrompt ? { customPrompt: true, error } : {}),
    };
    return { ...run, result: "failed", error, receipt };
}

/**
 * A writer's one write for `window`, read under `ceiling`, once its caller's fence has passed
 * (synchronous). `writeReceipt` applies a chat group on the caller's own write path.
 *
 * The source generation moves only on a whole-chat replace, a trash, a delete, or the owner's delete,
 * so an edit, a removal, a disabled flag, or a continue since the window was read shows only in the
 * chat as stored now, which is checked here under the ceiling the window was computed with. A greeting
 * is checked against the chat's effective character read synchronously from storage too: the owner
 * under the card the stored chat is pinned to, or its current card (a pin whose snapshot is gone has no
 * greeting to confirm and refuses the window). A continue takes its message's lock
 * before it changes the text, so a window holding a message a generation job owns is refused too: its
 * hash still matches, and its receipt could not land. A chat that waits for its adoption choice is
 * refused here as well: `openRun` looked before it awaited, and a metadata write can land after that. So
 * is a write of a chat that holds a rebuild's run, whichever job holds it: a job admitted under another
 * algorithm can reach this after a switch back, and the swap would lose what it wrote. `rebuild.status`
 * reads the chat's run, and the rebuild's own store answers that it has none.
 *
 * A commit that settles a run, one whose `changes.runs` hold no `pending` run (a failure, an unsent
 * run, a recording), has the store prune the chat's run prompts in the same write (`pruneRunPrompts`):
 * every run but the newest failed or skipped one and any pending one loses `input` and `patchInput`,
 * the runs written here included. The opening commit, which holds the new pending run, strips nothing,
 * so the prune never races the run it opens. `changes` itself is never changed: a dry run's commit
 * never reaches here and keeps every field it captured.
 *
 * A run in `changes` with a receipt puts that receipt on the window's assistant messages, each with
 * its other generation info as stored; with no assistant operations, only the run keeps it. A receipt moves the chat's revision and no source hash, so it
 * keeps every window valid. A receipt that conflicts all the same is logged and left to the run, which
 * keeps it: the memory commit stands and the window is neither failed nor run again.
 */
export function commitWindow(
    store: Pick<ResourceStore, "chatMeta" | "readMessageEvidence" | "messagesLocked" | "get"> & {
        memory: Pick<ResourceStore["memory"], "allowsAdoption" | "write"> & {
            rebuild: Pick<ResourceStore["memory"]["rebuild"], "status">;
        };
    },
    arg: {
        charactersKind: ResourceKind;
        /** The `characterVersions` kind; without it a pinned chat's greeting cannot be confirmed. */
        characterVersionsKind?: ResourceKind;
        input: WriterArg["input"];
        window: WriterWindow;
        ceiling: WriterCeiling;
        baseRevision: string;
        changes: MemoryChanges;
        writeReceipt(group: ChatGroup): void;
    },
): StructuredMemoryCommit {
    const { input, window, ceiling, changes } = arg;
    const { chaId, chatId } = input.chatRef;
    const chat = store.chatMeta(chaId, chatId);
    if (!chat) return { outcome: "refused", reason: "windowChanged" };
    const sources = window.sources.map(({ messageId }) => messageId);
    const evidence = store.readMessageEvidence(
        chaId,
        chatId,
        [...sources, ceiling.id],
        window.greeting ? "start" : "first",
    );
    if (!evidence) return { outcome: "refused", reason: "windowChanged" };
    const messages = [...evidence.values()];
    const stored = chat.data;
    const owner = window.greeting
        ? readEffectiveCharacter(
              store,
              { characters: arg.charactersKind, versions: arg.characterVersionsKind },
              chaId,
              stored,
          )
        : null;
    const greeting = owner?.character ? writerGreeting(owner.character, stored) : null;
    if (
        owner?.missingVersionId !== undefined ||
        !windowStillConfirmed(window, messages, ceiling.id, {
            inclusive: ceiling.inclusive,
            greeting: greeting?.source ?? null,
        }) ||
        store.messagesLocked(chaId, chatId, sources) ||
        store.memory.rebuild.status(chaId, chatId)
    ) {
        return { outcome: "refused", reason: "windowChanged" };
    }
    if (commitAdoptionHold(store.memory, input.chatRef, stored.hypaV3Data)) {
        return { outcome: "refused", reason: "windowChanged" };
    }
    const runs = changes.runs ?? [];
    const settling = runs.length > 0 && runs.every(({ result }) => result !== "pending");
    let revision: string;
    try {
        revision = store.memory.write(
            chaId,
            chatId,
            {
                epoch: input.epoch,
                baseRevision: arg.baseRevision,
                automatic: true,
                ...(settling ? { pruneRunPrompts: true } : {}),
            },
            changes,
        );
    } catch (error) {
        if (error instanceof ResourceConflictError) {
            return { outcome: "refused", reason: "revisionConflict" };
        }
        throw error;
    }
    const receipt = changes.runs?.findLast((run) => run.receipt)?.receipt;
    if (receipt) {
        const inWindow = new Set(sources);
        const ops: ChatOp[] = messages
            .filter(({ role, chatId: id }) => role === "char" && id !== undefined && inWindow.has(id))
            .map((message) => ({
                op: "patchMessage",
                id: message.chatId!,
                set: { generationInfo: { ...message.generationInfo, memory: receipt } },
            }));
        try {
            if (ops.length > 0) {
                arg.writeReceipt({ characterId: chaId, chatId, baseRevision: chat.revision, ops });
            }
        } catch (error) {
            if (!(error instanceof ResourceBatchConflictError || error instanceof JobWriteConflictError)) {
                throw error;
            }
            console.warn("[memory] a receipt could not be written to the chat; its run keeps it");
        }
    }
    return { outcome: "committed", revision };
}

/**
 * Starts a run: from the records as stored, closes what an earlier run left `pending` and commits this
 * one with its snapshot, including the model resolved from the scope's captured memory connection, in
 * one write. Answers the run, or how the writer ended without a call. Nothing
 * awaited here costs a model call, so a moved revision just starts over. A run that cannot be sent, its
 * prompt too large to store or its custom frame unusable, is the same write with the failed row in place
 * of the pending one; a `MemoryHostFailure` while a custom frame is parsed (a CBS limit) is written so
 * too, then thrown on to end the task as a failed call's does.
 */
async function openRun(
    store: WriterStore,
    arg: WriterArg,
    startedAt: number,
    now: () => number,
    memoryModel: ReturnType<typeof resolveScopeMemoryModel>,
): Promise<OpenedRun | StructuredMemoryWriterResult> {
    const { input, commit } = arg;
    const { chaId, chatId } = input.chatRef;
    const id = randomUUID();
    let expanded = false;
    let tags: QuoteTags | undefined;
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
        const contents = store.memory.readContents(chaId, chatId);
        if (!contents) {
            return { outcome: "skipped", reason: "chatGone" };
        }
        if (chatAdoptionHold(store, chaId, chatId, contents) > 0) {
            return { outcome: "skipped", reason: "awaitingAdoption" };
        }
        if (!arg.manual && writerPaused(contents.runs)) {
            return { outcome: "skipped", reason: "writerPaused" };
        }
        const interrupted: MemoryRun[] = [];
        for (const row of contents.runs.filter((run) => isWriterRun(run) && run.result === "pending")) {
            const leftover = store.memory.readRecord(chaId, chatId, "runs", row.id)?.data;
            if (leftover) {
                interrupted.push({ ...leftover, result: "skipped", reason: "interrupted" });
            }
        }
        let run: MemoryRun = {
            id,
            startedAt,
            trigger: arg.trigger,
            window: arg.window.sources,
            ...(arg.window.greeting ? { greeting: arg.window.greeting.source } : {}),
            model: memoryModel.kind === "resolved" ? memoryModel.aiModel : "",
            modelName: memoryModelName(memoryModel),
            usage: { stages: [] },
            inputTokens: 0,
            outputTokens: 0,
            durationMs: 0,
            result: "pending",
            settingsFingerprint: input.settingsFingerprint,
            language: writerLanguage(arg),
            ...(writerSettings(arg.host).fineTuning ? { customPrompt: true } : {}),
        };
        /** The one write of a run that makes no call; null when a moved revision asks for another try. */
        const unsent = (reason: string, error: string): StructuredMemoryWriterResult | null => {
            const failed = failedRun(
                { ...run, durationMs: now() - startedAt },
                reason,
                clampText(error, LIMITS.runErrorChars),
            );
            const answer = commit(contents.revision, { runs: [...interrupted, failed] });
            if (answer.outcome === "committed") {
                return { outcome: "failed", error: failed.error! };
            }
            return answer.reason === "revisionConflict" ? null : { outcome: "skipped", reason: answer.reason };
        };
        let replayed: ReturnType<typeof replayedInput> = null;
        let built: WriterPrompt | { invalid: string };
        try {
            if (!expanded && arg.window.greeting) {
                arg.window.greeting = { ...arg.window.greeting, text: arg.host.parse(arg.window.greeting.text) };
                expanded = true;
            }
            // Compute once after expansion, shared by prompt construction, replay and answer parsing.
            tags ??= quoteTags(arg.window, writerSettings(arg.host));
            replayed = arg.dryRun ? null : replayedInput(store, arg, contents, tags);
            built = replayed ? { formated: replayed.formated } : buildPrompt(store, arg, contents, tags);
        } catch (error) {
            if (error instanceof MemoryHostFailure) {
                unsent("hostFailure", error.message);
            }
            throw error;
        }
        if ("invalid" in built) {
            const ended = unsent("customPromptInvalid", built.invalid);
            if (ended) {
                return ended;
            }
            continue;
        }
        const { formated } = built;
        run.input = replayed?.text ?? JSON.stringify(formated);
        const bytes = Buffer.byteLength(JSON.stringify(run), "utf8");
        if (bytes > MAX_READ_RESPONSE_BYTES - RUN_RECORD_MARGIN_BYTES) {
            delete run.input;
            const ended = unsent(
                "inputTooLarge",
                `The prompt of ${bytes} bytes is too large to store, so it was not sent`,
            );
            if (ended) {
                return ended;
            }
            continue;
        }
        const analysisUsage =
            replayed?.analysis === undefined
                ? {
                      ...stageUsage("analysis"),
                      ...(await countStageInput(
                          { ...arg, tokenPolicy: input.tokenPolicy },
                          built,
                          replayed?.inputBreakdown,
                      )),
                  }
                : stageUsage("analysis", "reused");
        run = recordStage(run, analysisUsage);
        const answer = commit(contents.revision, { runs: [...interrupted, run] });
        if (answer.outcome === "committed") {
            return {
                run,
                formated,
                cacheableSystemPrefix: built.cacheableSystemPrefix,
                analysisInput: analysisUsage,
                revision: answer.revision,
                quoteTags: tags,
                analysis: replayed?.analysis,
            };
        }
        if (answer.reason !== "revisionConflict") {
            return { outcome: "skipped", reason: answer.reason };
        }
    }
    return { outcome: "skipped", reason: "revisionConflict" };
}

type CommitChanges = MemoryChanges | { outcome: "skipped"; reason: string };

/**
 * Commits what `changes` makes of the records as stored: on `revision`, the one the last commit
 * returned, then after a refusal for the revision on a fresh read, at most `WRITE_ATTEMPTS` times.
 * A refusal or successful flush no-op from `changes` ends the attempt without writing or retrying.
 * The first attempt may use `initial` read in this synchronous step. Retries always read again.
 * Ordinary recording callbacks retain the committed-or-skipped contract.
 */
function commitFresh(
    store: Pick<WriterStore, "memory">,
    arg: Pick<FlushArg, "input" | "commit">,
    revision: string,
    changes: (contents: MemoryContents) => CommitChanges,
    initial?: MemoryContents,
): { outcome: "committed" } | { outcome: "skipped"; reason: string };
function commitFresh(
    store: Pick<WriterStore, "memory">,
    arg: Pick<FlushArg, "input" | "commit">,
    revision: string,
    changes: (contents: MemoryContents) => CommitChanges | FlushNoop,
): { outcome: "committed" } | { outcome: "skipped"; reason: string } | FlushNoop;
function commitFresh(
    store: Pick<WriterStore, "memory">,
    arg: Pick<FlushArg, "input" | "commit">,
    revision: string,
    changes: (contents: MemoryContents) => CommitChanges | FlushNoop,
    initial?: MemoryContents,
): { outcome: "committed" } | { outcome: "skipped"; reason: string } | FlushNoop {
    const { chaId, chatId } = arg.input.chatRef;
    let base: string | null = revision;
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
        const contents = attempt === 0 && initial ? initial : store.memory.readContents(chaId, chatId);
        if (!contents) {
            return { outcome: "skipped", reason: "chatGone" };
        }
        const changed = changes(contents);
        if ("outcome" in changed) return changed;
        const answer = arg.commit(base ?? contents.revision, changed);
        if (answer.outcome === "committed") {
            return { outcome: "committed" };
        }
        if (answer.reason !== "revisionConflict") {
            return { outcome: "skipped", reason: answer.reason };
        }
        base = null;
    }
    return { outcome: "skipped", reason: "revisionConflict" };
}

/**
 * What admission reads of the records `contents` lists: every page id, the threads `named`, the last event.
 * A historical write has none: the window lies before it, and a merge would append older sources after
 * newer ones, which reconciliation reads as moved. Neither has a dry run, whose window may be the one the
 * last event already records: merged into it, the answer would show no page target to test.
 */
function admissionState(
    store: Pick<WriterStore, "memory">,
    arg: WriterArg,
    contents: MemoryContents,
    named: ReadonlySet<string>,
) {
    const { chaId, chatId } = arg.input.chatRef;
    const threads = new Map<string, MemoryThread>();
    for (const id of named) {
        const thread = store.memory.readRecord(chaId, chatId, "threads", id)?.data;
        if (thread) {
            threads.set(id, thread);
        }
    }
    const last = arg.historical || arg.dryRun ? undefined : contents.events.at(-1);
    return {
        pages: new Set(contents.pages.map(({ id }) => id)),
        threads,
        lastEvent: (last && store.memory.readRecord(chaId, chatId, "events", last.id)?.data) ?? null,
    };
}

/** The alias seeds of the chat: the lore of its owner, of the chat, and of its modules. */
function chatSeeds(scope: JobScope, characterId: string): AliasSeed[] {
    const { characters } = scope.db;
    const owner = characters.find((entry) => entry?.chaId === characterId);
    const lore = [owner?.globalLore, scopeChat(scope)?.localLore, jobModuleLorebooks(scope)];
    return aliasSeeds(lore.flatMap((list) => (Array.isArray(list) ? list : [])));
}

/**
 * What `recording`'s answer comes to against the records as `contents` lists them, `pages` being the
 * chat's pages, whole. Admission tells a repeat, and it needs the plan to read the participants. A repeat
 * makes no page, so it is planned and admitted again: a thread it keeps must not name a page that never
 * came.
 */
function admitRecording(
    store: Pick<WriterStore, "memory">,
    arg: WriterArg,
    runId: string,
    recording: Recording,
    contents: MemoryContents,
    pages: readonly MemoryPage[],
): { plan: PagePlan; admission: Admission } {
    const { analysis, warnings, seeds, named, newPageId } = recording;
    const state = admissionState(store, arg, contents, named);
    const frozen = new Set(arg.historical?.frozenPages);
    const settings = writerSettings(arg.host);
    const planned = (repeated: boolean) =>
        withoutFrozenTargets(
            planPages({
                pages,
                candidates: analysis.pageCandidates,
                seeds,
                repeated,
                newPageId,
                createConfidence: settings.createConfidence,
                heldCandidates: contents.heldCandidates ?? [],
                heldAutoPromote: settings.heldAutoPromote,
            }),
            frozen,
        );
    const admitted = ({ plan, warnings: dropped }: ReturnType<typeof planned>) =>
        admitAnalysis({
            draft: analysis.event,
            warnings: [...warnings, ...(plan.warnings ?? []), ...dropped],
            window: arg.window,
            omitUserMessages: settings.omitUserMessages,
            runId,
            ...state,
            created: plan.names,
            scene: analysis.scene,
            sceneId: pages.find(({ type }) => type === "scene")?.id,
            messages: scopeChat(arg.scope)?.message ?? [],
            currentGreeting:
                writerGreeting(
                    arg.scope.db.characters.find((owner) => owner?.chaId === arg.input.chatRef.chaId),
                    scopeChat(arg.scope),
                )?.source ?? null,
            newId: randomUUID,
        });
    const first = planned(false);
    const admission = admitted(first);
    if (!admission.repeated) {
        return { plan: first.plan, admission };
    }
    const repeat = planned(true);
    return { plan: repeat.plan, admission: admitted(repeat) };
}

/**
 * Embeds what a commit wrote into the vector cache: the event's texts and `sectionTexts`, unless the
 * preset turns their lane off with a manual target or an auto share of 0. Answers the text of a
 * failure, which keeps the records; an ended task or a host failure is thrown.
 */
async function warmRecords(host: MemoryHost, event: MemoryEventWrite | undefined, sectionTexts: readonly string[]) {
    const lanes = structuredMemoryEmbeddingLanes(writerSettings(host));
    const texts = [...(lanes.events && event ? eventVectorTexts(event) : []), ...(lanes.pages ? sectionTexts : [])];
    if (texts.length === 0) {
        return undefined;
    }
    try {
        await new HypaProcesser(host.embeddings, host.db.hypaModel).addText([...new Set(texts)]);
        host.fence();
        return undefined;
    } catch (error) {
        if (host.signal.aborted || error instanceof MemoryHostFailure) {
            throw error;
        }
        host.recoverLocalModelFailure?.();
        console.warn("[memory] warming the new records failed");
        return host.redact(error instanceof Error ? error.message : String(error));
    }
}

type StageCallOutcome = { text: string } | { reason: string; error: string; noFallback?: boolean };

/** Compacts changed sections, leaving request accounting and failure handling with the caller. */
async function compactChanges(
    arg: WriterContext,
    written: ReturnType<typeof compactionTargets>,
    call: (prompt: FilledPrompt, useFallback: boolean) => Promise<StageCallOutcome>,
    hasFallback: boolean,
): Promise<{ compactions: Compaction[]; warnings: Warning[] }> {
    const { host } = arg;
    const language = writerLanguage(arg);
    const compactions: Compaction[] = [];
    const compactionWarnings: Warning[] = [];
    const { targets, warnings: skipped } = written;
    compactionWarnings.push(...skipped);
    const compactSingle = async (target: CompactionTarget) => {
        const slots = compactSlots({ language, ownerInstructions: writerOwnerInstructions(arg), target });
        const prompt = assembleCompactPrompt(host, writerSettings(host).instructions, slots);
        const first = await call(prompt, false);
        if ("text" in first) {
            const read = readCompaction(target, first.text);
            if (read.ok) {
                compactions.push(read.compaction);
                return;
            }
            if (read.warning.kind === "compactionNotSmaller") {
                compactionWarnings.push(read.warning);
                return;
            }
        } else if (first.noFallback) {
            compactionWarnings.push(sectionWarning("compactionFailed", target.page, target.heading));
            return;
        }
        if (hasFallback) {
            const second = await call(prompt, true);
            if ("text" in second) {
                const read = readCompaction(target, second.text);
                if (read.ok) {
                    compactions.push(read.compaction);
                    return;
                }
                compactionWarnings.push(read.warning);
                return;
            }
        }
        compactionWarnings.push(sectionWarning("compactionFailed", target.page, target.heading));
    };
    for (const chunk of compactionChunks(targets)) {
        if (chunk.length === 1) {
            await compactSingle(chunk[0]);
            continue;
        }
        const slots = batchCompactSlots({
            language,
            ownerInstructions: writerOwnerInstructions(arg),
            targets: chunk,
        });
        const prompt = assembleBatchCompactPrompt(host, writerSettings(host).instructions, slots);
        const first = await call(prompt, false);
        let parseFailed = false;
        if ("text" in first) {
            const read = readBatchCompaction(chunk, first.text);
            if (read.ok) {
                for (const outcome of read.outcomes) {
                    if (outcome.ok) compactions.push(outcome.compaction);
                    else compactionWarnings.push(outcome.warning);
                }
                continue;
            }
            parseFailed = true;
        } else if (first.noFallback) {
            for (const target of chunk) {
                compactionWarnings.push(sectionWarning("compactionFailed", target.page, target.heading));
            }
            continue;
        }
        if (hasFallback) {
            const second = await call(prompt, true);
            if ("text" in second) {
                const read = readBatchCompaction(chunk, second.text);
                if (read.ok) {
                    for (const outcome of read.outcomes) {
                        if (outcome.ok) compactions.push(outcome.compaction);
                        else compactionWarnings.push(outcome.warning);
                    }
                    continue;
                }
                for (const target of chunk) {
                    await compactSingle(target);
                }
                continue;
            }
            for (const target of chunk) {
                compactionWarnings.push(sectionWarning("compactionFailed", target.page, target.heading));
            }
            continue;
        }
        if (parseFailed) {
            for (const target of chunk) {
                await compactSingle(target);
            }
            continue;
        }
        for (const target of chunk) {
            compactionWarnings.push(sectionWarning("compactionFailed", target.page, target.heading));
        }
    }
    return { compactions, warnings: compactionWarnings };
}

/** Per-page evidence from events in oldest-first order. */
function patchEvidence(
    batch: readonly {
        event: Pick<MemoryEventWrite, "id" | "grade">;
        targets: readonly string[];
        sources: PageStamp["sources"];
    }[],
): PageStamp["byPage"] {
    const byPage = new Map<string, Pick<PageStamp, "eventId" | "sources" | "provenance" | "grade">>();
    for (const { event, targets, sources } of batch) {
        for (const pageId of new Set(targets)) {
            const previous = byPage.get(pageId);
            byPage.set(pageId, {
                eventId: event.id,
                provenance: [...(previous?.provenance ?? []), event.id],
                sources: [...(previous?.sources ?? []), ...sources],
                grade: Math.max(previous?.grade ?? -1, event.grade ?? -1),
            });
        }
    }
    return byPage;
}

/** The patch frame and slots shared by a window and a flush with no window. */
function buildPatchPrompt(
    arg: WriterContext,
    patch: Pick<Parameters<typeof patchSlots>[0], "rows" | "event" | "earlier" | "threads">,
    customFrame: typeof parseCustomFrame = parseCustomFrame,
): FilledPrompt | { error: string } {
    const { host } = arg;
    const settings = writerSettings(host);
    const slots = patchSlots({
        language: writerLanguage(arg),
        ownerInstructions: writerOwnerInstructions(arg),
        relationshipStandingSoftChars: settings.relationshipStandingSoftChars,
        ...patch,
    });
    if (settings.fineTuning) {
        const frame = customFrame(host, settings.patchPrompt, "patch");
        return frame.ok ? fillSlots(frame.messages, slots) : { error: frame.error };
    }
    return assemblePatchPrompt(host, settings.instructions, slots);
}

/** What a historical write takes of a model's answer: nothing that moves a thread or the scene. */
function historicalAnalysis(analysis: MemoryAnalysisResult): MemoryAnalysisResult {
    return {
        ...analysis,
        event: { ...analysis.event, openThreads: { add: [], close: [], transitions: [] } },
        scene: null,
    };
}

/**
 * The production writer, over the live or staged records `store` holds. `now` times the runs.
 *
 * Replay compares message ids and hashes, the greeting citation and freshly expanded text,
 * analysis settings, prompt mode and the scene's current taken-back lines. An accepted failed run's
 * stored `analysis` skips the analysis call and its tokens, without parsing or validation. Other accepted
 * runs resend their input; a dry run always builds and sends a new prompt. Reused analysis has no parser
 * warnings, and both paths admit against fresh records. The opening write stores the exact input and
 * language, or an `inputTooLarge` failure without a call. Reused analysis joins the in-memory run only
 * after that write, keeping the opening size check's record margin available for it. Failures from the
 * patch stage onward keep `analysis` for another retry and any built `patchInput` that fits; oversized
 * custom or batched patch input is cleared before the `inputTooLarge` failure.
 *
 * Live windows with targets defer page patches until the actionable pending count, importance or
 * distinct writable live non-scene target limit calls for a flush. One patch call then covers all
 * pending events with shown targets oldest first and this window last, while all eligible events settle.
 * Patches and compactions carry the evidence of the events that named each page; the
 * scene and page creation keep this window's stamp. Historical windows and dry runs never join a batch.
 * A deferred closing attempt stores its own plan's targets and `patchDeferred`; a repeat keeps its
 * existing pending field. A flush rechecks included events against stored messages and records on
 * every closing attempt, refusing `windowChanged` without writing if one changed or the window repeats.
 * The closing write settles shown or permanently deleted targets; refused and trashed targets wait.
 *
 * Closing writes use the opening revision first, then fresh records on `revisionConflict`, at most
 * three attempts without more calls. Three conflicting closing attempts return `skipped revisionConflict`,
 * leaving the opening row pending for the next start, as do `staleInput` and `windowChanged`.
 * New page ids remain stable because the patches already name them.
 *
 * Compaction follows the dry commit when patches were returned and this is not a dry run, grouping
 * consecutive targets up to `LIMITS.sectionBodyChars` of combined body length (`compactionChunks`). An unreadable batch retries singly; returned call
 * failures and unusable bodies warn, and throws propagate. Prompts and answers are not stored.
 * Each call's input, including a fallback's, is counted before it is
 * sent; output tokens count nonempty successful answers, and duration ends before commit and warming.
 * Named patch or compaction connections keep the reported or configured models by stage; the run
 * and receipt keep the last reported model when available. A reused analysis makes no request.
 * Cross-module admission and compaction use `server/src/prompt/memory/structured/analysis.ts`,
 * `server/src/prompt/memory/structured/patches.ts` and `server/src/prompt/memory/structured/compact.ts`.
 */
export function createStructuredWriter(
    store: WriterStore,
    options: { now?: () => number } = {},
): StructuredMemoryWriter {
    const now = options.now ?? Date.now;
    return async (arg) => {
        const startedAt = now();
        // Keep the planner's stored text intact; this run owns its expanded evidence.
        arg = { ...arg, window: { ...arg.window } };
        const { host, input, window } = arg;
        const isRebuildRewrite = arg.trigger === "rebuild" || arg.trigger === "fresh";
        const { chaId, chatId } = input.chatRef;
        const frozenPages = new Set(arg.historical?.frozenPages);
        const analysisModel = resolveScopeMemoryModel(arg.scope);
        const ownerInstructions = writerOwnerInstructions(arg);
        const opened = await openRun(store, arg, startedAt, now, analysisModel);
        if ("outcome" in opened) {
            return opened;
        }
        let run: MemoryRun = { ...opened.run, analysis: opened.analysis };
        const { stageProfiles } = writerSettings(host);
        let keepStageModels = !!(stageProfiles.patch || stageProfiles.compact);
        /** Why the last call's answer cannot be read, if a token limit cut it off. */
        let cutOff: string | undefined;
        const stageFallback = (stage: WriterStage) =>
            resolveScopeMemoryFallbackModel(arg.scope, stage === "analysis" ? undefined : stageProfiles[stage]);
        /** Ends the run `failed`; `answer` is the model's answer when reading it is what failed. */
        const fail = (
            reason: string,
            text: string,
            answer?: string,
            stage?: WriterStage,
        ): StructuredMemoryWriterResult => {
            const cut = stage && cutOff;
            const error = clampText(host.redact(cut ?? text), LIMITS.runErrorChars);
            const kept = answer === undefined ? {} : { answer: clampText(host.redact(answer), LIMITS.runAnswerChars) };
            const entry = run.usage?.stages.find((entry) => entry.stage === stage);
            if (entry) run = recordStage(run, { ...entry, status: "failed" });
            const failed = failedRun(
                { ...run, durationMs: now() - startedAt, ...kept },
                cut ? "cutOff" : reason,
                error,
            );
            // A tab callback can refresh the live overrides during a request. Keep only the original
            // task digest if the current overrides no longer describe the analysis we sent.
            if (
                failed.analysis &&
                failed.language === writerLanguage(arg) &&
                ownerInstructions === writerOwnerInstructions(arg)
            ) {
                failed.analysisFingerprint = memorySettingsFingerprint(arg.scope, "analysis");
            }
            const committed = commitFresh(store, arg, opened.revision, (fresh) => {
                const labels = collectRunLabels({ analysis: failed.analysis, receipt: failed.receipt }, fresh);
                return { runs: [{ ...failed, labels }] };
            });
            return committed.outcome === "committed" ? { outcome: "failed", error } : committed;
        };
        const hostFailed = (error: unknown): never => {
            if (error instanceof MemoryHostFailure) fail("hostFailure", error.message);
            throw error;
        };
        /** One model call: its text, or why it gave none, as a stored code and the unredacted error. */
        const call = async (
            prompt: WriterPrompt,
            stage: WriterStage,
            useFallback = false,
        ): Promise<StageCallOutcome> => {
            const fallback = useFallback ? stageFallback(stage) : null;
            if (useFallback && !fallback) {
                return { reason: "requestFailed", error: "No fallback model is configured", noFallback: true };
            }
            if (useFallback) keepStageModels = true;
            const resolved = fallback
                ? fallback.model
                : stage === "analysis"
                  ? analysisModel
                  : resolveScopeMemoryModel(arg.scope, stageProfiles[stage]);
            const requestProfileId = fallback
                ? fallback.profileId
                : stage === "analysis"
                  ? undefined
                  : stageProfiles[stage];
            let model = resolved.kind === "resolved" ? resolved.aiModel : undefined;
            const modelName = memoryModelName(resolved);
            const { inputTokens, inputBreakdown } =
                stage === "analysis"
                    ? opened.analysisInput
                    : await countStageInput({ ...arg, tokenPolicy: input.tokenPolicy }, prompt);
            const stageStartedAt = now();
            let outputTokens = 0;
            let status: MemoryStageUsage["status"] = "failed";
            try {
                const formated = await writerRequestMessages(host, prompt, stage, resolved);
                const response = await host.request(formated, {
                    ...(requestProfileId ? { profileId: requestProfileId } : {}),
                    disableFallback: true,
                });
                cutOff = cutOffError(response);
                model = response.model ?? model;
                if (response.model != null) run = { ...run, model: response.model, modelName };
                if (response.type === "fail") {
                    return {
                        reason: "requestFailed",
                        error: response.result,
                        ...(response.noFallback ? { noFallback: true } : {}),
                    };
                }
                if (response.type !== "success") {
                    return { reason: "unexpectedResponse", error: `Unexpected response type: ${response.type}` };
                }
                if (response.result.trim() === "") {
                    return { reason: "emptyResponse", error: "The model's answer is empty" };
                }
                outputTokens = await host.tokenize(response.result);
                status = "ok";
                return { text: response.result };
            } finally {
                if (keepStageModels && model !== undefined) {
                    run = { ...run, stageModels: { ...run.stageModels, [stage]: model } };
                }
                const existing = run.usage?.stages.find((entry) => entry.stage === stage);
                const prior = existing && existing.calls > 0 ? existing : undefined;
                run = recordStage(run, {
                    stage,
                    calls: (prior?.calls ?? 0) + 1,
                    inputTokens: (prior?.inputTokens ?? 0) + inputTokens,
                    outputTokens: (prior?.outputTokens ?? 0) + outputTokens,
                    durationMs: (prior?.durationMs ?? 0) + (now() - stageStartedAt),
                    inputBreakdown: mergeInputBreakdowns(prior?.inputBreakdown, inputBreakdown),
                    model,
                    modelName,
                    status: stage === "compact" && prior?.status === "ok" ? "ok" : status,
                });
            }
        };

        let contents: MemoryContents | null;
        let pages: MemoryPage[];
        let parsed:
            | { ok: true; analysis: MemoryAnalysisResult; warnings: Warning[] }
            | { ok: false; reason: "invalidJson" | "invalidField"; error: string };
        if (opened.analysis !== undefined) {
            contents = store.memory.readContents(chaId, chatId);
            if (!contents) {
                return { outcome: "skipped", reason: "chatGone" };
            }
            pages = readPages(store, arg, contents);
            parsed = { ok: true, analysis: opened.analysis, warnings: [] };
        } else {
            const parseWithFreshPages = (text: string) => {
                const fresh = store.memory.readContents(chaId, chatId);
                if (!fresh) return null;
                const freshPages = readPages(store, arg, fresh);
                return {
                    contents: fresh,
                    pages: freshPages,
                    parsed: parseAnalysis(text, freshPages.find(({ type }) => type === "scene") ?? null, {
                        pageCandidatesLimit: writerSettings(host).pageCandidates,
                        quoteTags: opened.quoteTags.values,
                    }),
                };
            };
            const first = await call(opened, "analysis", false).catch(hostFailed);
            let firstParsed: ReturnType<typeof parseWithFreshPages> | undefined;
            if ("text" in first) {
                firstParsed = parseWithFreshPages(first.text);
                if (!firstParsed) return { outcome: "skipped", reason: "chatGone" };
            }
            if (firstParsed?.parsed.ok) {
                contents = firstParsed.contents;
                pages = firstParsed.pages;
                parsed = firstParsed.parsed;
            } else if (!("reason" in first && first.noFallback) && stageFallback("analysis")) {
                const second = await call(opened, "analysis", true).catch(hostFailed);
                if ("reason" in second) {
                    return fail(second.reason, second.error, undefined, "analysis");
                }
                const secondParsed = parseWithFreshPages(second.text);
                if (!secondParsed) return { outcome: "skipped", reason: "chatGone" };
                if (!secondParsed.parsed.ok) {
                    return fail(secondParsed.parsed.reason, secondParsed.parsed.error, second.text, "analysis");
                }
                contents = secondParsed.contents;
                pages = secondParsed.pages;
                parsed = secondParsed.parsed;
            } else if ("reason" in first) {
                return fail(first.reason, first.error, undefined, "analysis");
            } else {
                const failedParse = firstParsed!.parsed as Extract<typeof parsed, { ok: false }>;
                return fail(failedParse.reason, failedParse.error, first.text, "analysis");
            }
        }
        const { warnings } = parsed;
        run = { ...run, analysis: parsed.analysis };
        const analysis = arg.historical ? historicalAnalysis(parsed.analysis) : parsed.analysis;

        const newPageIds = new Map<string, string>();
        const recording: Recording = {
            analysis,
            warnings,
            seeds: chatSeeds(arg.scope, chaId),
            named: new Set([
                ...analysis.event.openThreads.close,
                ...analysis.event.openThreads.transitions.map(({ threadId }) => threadId),
            ]),
            newPageId(key) {
                const id = newPageIds.get(key) ?? randomUUID();
                newPageIds.set(key, id);
                return id;
            },
        };
        const sceneId = randomUUID();
        const first = admitRecording(store, arg, run.id, recording, contents, pages);
        const settings = writerSettings(host);
        const canDefer = !arg.historical && !arg.dryRun && first.plan.targets.length > 0;
        const pending = canDefer ? pendingBatch(store, input.chatRef, contents, window.rerecords) : [];
        const actionablePages = new Set(pages.filter(actionablePatchPage).map(({ id }) => id));
        const actionable = pending.filter((event) =>
            event.pendingPatch.targets.some(({ pageId }) => actionablePages.has(pageId)),
        );
        const namedPages = new Set([
            ...actionable.flatMap((event) =>
                event.pendingPatch.targets.flatMap(({ pageId }) => (actionablePages.has(pageId) ? [pageId] : [])),
            ),
            ...first.plan.targets.map(({ page }) => page.id),
        ]);
        const deferred =
            canDefer &&
            actionable.length + 1 < settings.patchBatchEvents &&
            !(
                !isRebuildRewrite &&
                settings.patchFlushImportant &&
                ((first.admission.event.grade ?? -1) >= LIMITS.importantEventGrade || first.plan.created.length > 0)
            ) &&
            namedPages.size <= LIMITS.pendingPatchPages;
        const earlier = deferred ? [] : pending;
        const shown = showTargets(
            deferred
                ? []
                : mergePatchTargets(
                      earlier.map((event) => event.pendingPatch),
                      pages,
                      first.plan.targets,
                  ),
            {
                pages: [...pages, ...first.plan.created],
                events: [...earlier, first.admission.event],
                texts: [
                    ...(opened.quoteTags.greeting !== undefined ? [opened.quoteTags.greeting] : []),
                    ...opened.quoteTags.messages.filter((text): text is string => text !== undefined),
                ],
            },
        );
        let patchWarnings: Warning[] = [];
        if (shown.rows.length > 0) {
            const promptEarlier = shownPendingEvents(earlier, shown.seen);
            const prompt = buildPatchPrompt(
                arg,
                { rows: shown.rows, event: first.admission.event, earlier: promptEarlier, threads: contents.threads },
                (...args) => {
                    try {
                        return parseCustomFrame(...args);
                    } catch (error) {
                        return hostFailed(error);
                    }
                },
            );
            if ("error" in prompt) {
                return fail("customPromptInvalid", prompt.error);
            }
            const { formated } = prompt;
            run = { ...run, patchInput: JSON.stringify(formated) };
            // The margin covers one event in a default frame, not a custom frame or a pending batch.
            const bytes =
                settings.fineTuning || promptEarlier.length > 0 ? Buffer.byteLength(JSON.stringify(run), "utf8") : 0;
            if (bytes > MAX_READ_RESPONSE_BYTES - RUN_RECORD_MARGIN_BYTES) {
                run = { ...run, patchInput: undefined };
                return fail(
                    "inputTooLarge",
                    `The patch prompt of ${bytes} bytes is too large to store, so it was not sent`,
                );
            }
            const firstPatch = await call(prompt, "patch", false).catch(hostFailed);
            const firstPatched = "text" in firstPatch ? parsePatches(firstPatch.text) : undefined;
            if (firstPatched?.ok) {
                run = { ...run, patches: firstPatched.patches };
                patchWarnings = firstPatched.warnings;
            } else if (!("reason" in firstPatch && firstPatch.noFallback) && stageFallback("patch")) {
                const secondPatch = await call(prompt, "patch", true).catch(hostFailed);
                if ("reason" in secondPatch) {
                    return fail("patchFailed", secondPatch.error, undefined, "patch");
                }
                const secondPatched = parsePatches(secondPatch.text);
                if (!secondPatched.ok) {
                    return fail("patchFailed", secondPatched.error, secondPatch.text, "patch");
                }
                run = { ...run, patches: secondPatched.patches };
                patchWarnings = secondPatched.warnings;
            } else if ("reason" in firstPatch) {
                return fail("patchFailed", firstPatch.error, undefined, "patch");
            } else {
                const failedPatch = firstPatched as Extract<ReturnType<typeof parsePatches>, { ok: false }>;
                return fail("patchFailed", failedPatch.error, firstPatch.text, "patch");
            }
        }

        // Even an empty patch answer followed an await. Only an unpatched window can close on
        // the synchronous admission above. Compaction also requires a patch answer.
        const initial = run.patches === undefined ? contents : undefined;
        /** What one attempt at the commit makes of the records `fresh` lists, with nothing written yet. */
        const attempt = (fresh: MemoryContents, compactions: readonly Compaction[]) => {
            const currentPages = fresh === initial ? pages : readPages(store, arg, fresh);
            const { plan, admission } =
                fresh === initial ? first : admitRecording(store, arg, run.id, recording, fresh, currentPages);
            const stamp: PageStamp = {
                eventId: admission.event.id,
                sources: window.sources,
                at: now(),
                newId: randomUUID,
                highlight: highlightRule(arg),
                grade: admission.event.grade,
            };
            if (earlier.length > 0) {
                stamp.byPage = patchEvidence([
                    ...earlier.map((event) => ({
                        event,
                        targets: event.pendingPatch.targets.map(({ pageId }) => pageId),
                        sources: storedMemorySources(event.sources),
                    })),
                    {
                        event: admission.event,
                        targets: plan.targets.map(({ page }) => page.id),
                        sources: window.sources,
                    },
                ]);
            }
            const relationshipStandingHardChars = resolveRelationshipStandingHardCap(
                settings.relationshipStandingSoftChars,
                settings.relationshipStandingHardChars,
            );
            const written = commitPages({
                pages: currentPages,
                frozenPages,
                plan,
                admission,
                patches: run.patches ?? [],
                seen: shown.seen,
                seenRelationships: shown.seenRelationships,
                seenEntries: shown.seenEntries,
                threads: fresh.threads,
                relationshipStandingHardChars,
                compactions,
                sceneId,
                stamp,
            });
            return { plan, admission, written, pages: currentPages };
        };

        const compactions: Compaction[] = [];
        const compactionWarnings: Warning[] = [];
        if (run.patches?.length && !arg.dryRun) {
            const fresh = store.memory.readContents(chaId, chatId);
            if (!fresh) {
                return { outcome: "skipped", reason: "chatGone" };
            }
            const { written } = attempt(fresh, []);
            const compacted = await compactChanges(
                arg,
                compactionTargets(
                    written.changes,
                    isRebuildRewrite ? { minChars: REBUILD_INLINE_COMPACT_CHARS } : undefined,
                ),
                (prompt, useFallback) => call(prompt, "compact", useFallback).catch(hostFailed),
                stageFallback("compact") !== null,
            );
            compactions.push(...compacted.compactions);
            compactionWarnings.push(...compacted.warnings);
        }

        const durationMs = now() - startedAt;
        let event: MemoryEventWrite | undefined;
        let sectionTexts: string[] = [];
        const close = (fresh: MemoryContents): CommitChanges => {
            if (earlier.length > 0) {
                const current = new Map(
                    pendingBatch(store, input.chatRef, fresh, window.rerecords).map((event) => [event.id, event]),
                );
                if (earlier.some((event) => !isDeepStrictEqual(event, current.get(event.id)))) {
                    return { outcome: "skipped", reason: "windowChanged" };
                }
            }
            const { plan, admission, written, pages } = attempt(fresh, compactions);
            if (earlier.length > 0 && admission.repeated) {
                return { outcome: "skipped", reason: "windowChanged" };
            }
            const patchDeferred = deferred && !admission.repeated && plan.targets.length > 0;
            if (patchDeferred) {
                admission.event.pendingPatch = {
                    targets: plan.targets.slice(0, LIMITS.pendingPatchTargets).map(({ page, candidate }) => ({
                        pageId: page.id,
                        ...(candidate.reason.trim() ? { reason: candidate.reason } : {}),
                    })),
                };
            }
            ({ event } = admission);
            const known =
                !admission.repeated && admission.event.knowledge.length > 0
                    ? readFacts(store.memory, input.chatRef, fresh)
                    : null;
            const factChanges = known
                ? applyEventFacts({
                      facts: known.facts,
                      preserveCurrent: arg.historical !== undefined && !isRebuildTrigger(arg.trigger),
                      event: admission.event,
                      livePages: new Set(
                          [...pages, ...plan.created].filter(({ type }) => type !== "scene").map(({ id }) => id),
                      ),
                      now: now(),
                      newId: randomUUID,
                  })
                : { facts: [], changed: [], warnings: [], knowledge: admission.event.knowledge };
            // Once an event names a fact, old events are no longer read for theirs, so those are stored with it.
            const linked = known && factChanges.knowledge.some(namesFact) ? known.events : [];
            const facts = linked.length > 0 ? factChanges.facts : factChanges.changed;
            const live = new Map([...pages, ...plan.created].map((page) => [page.id, page]));
            const titles = new Map(
                [...live.values()]
                    .filter(({ contextMode }) => contextMode !== "never")
                    .map(({ id, title }) => [id, title]),
            );
            sectionTexts = [
                ...written.vectorTexts,
                ...factChanges.changed
                    .filter((fact) => canTellFact(fact, live))
                    .map((fact) => factVectorText(fact, titles)),
            ];
            const receipt: MemoryReceipt = {
                state: "recorded",
                runId: run.id,
                eventId: admission.event.id,
                pages: written.receipts,
                refused: [...plan.refused, ...shown.refused],
                unverified: admission.unverified,
                warnings: [
                    ...admission.warnings,
                    ...patchWarnings,
                    ...compactionWarnings,
                    ...written.warnings,
                    ...factChanges.warnings,
                ],
                model: run.model,
                inputTokens: run.inputTokens,
                outputTokens: run.outputTokens,
                ...(run.customPrompt ? { customPrompt: true } : {}),
                ...(patchDeferred ? { patchDeferred: true } : {}),
            };
            const settled = patchDeferred ? recordStage(run, stageUsage("patch", "deferred")) : run;
            const recorded: MemoryRun = {
                ...settled,
                result: "recorded",
                durationMs,
                eventId: admission.event.id,
                receipt,
                labels: collectRunLabels({ analysis: run.analysis, receipt }, fresh, plan.created),
            };
            const current = fresh.heldCandidates ?? [];
            const heldCandidates = updateHeldCandidates({
                current,
                pages,
                created: plan.created,
                refused: admission.repeated ? [] : plan.refused,
                eventId: admission.event.id,
                at: now(),
                newId: randomUUID,
            });
            return {
                events: [
                    { ...admission.event, knowledge: factChanges.knowledge },
                    ...withLinkedEvents(
                        settlePendingTargets(earlier, fresh, shown.seen),
                        linked.filter(({ id }) => id !== window.rerecords),
                    ),
                ],
                threads: admission.threads,
                ...(facts.length > 0 ? { facts } : {}),
                pages: written.pages,
                runs: [recorded],
                ...(heldCandidates !== current ? { heldCandidates } : {}),
            };
        };
        const answer = commitFresh(store, arg, opened.revision, close, initial);
        if (answer.outcome !== "committed") {
            return answer;
        }
        if (arg.dryRun) {
            return { outcome: "recorded" };
        }
        const warmingError = await warmRecords(host, event!, isRebuildTrigger(arg.trigger) ? [] : sectionTexts);
        return warmingError === undefined ? { outcome: "recorded" } : { outcome: "recorded", warmingError };
    };
}

type FlushNoop = { outcome: "flushed"; result: StructuredMemoryFlushResult };

/**
 * Applies pending page updates and logs the flush without recording a window. Every closing attempt verifies
 * the participating events against fresh records and messages; revision retries reuse the answers.
 * The run, changed pages and settled events enter the one write. Nothing shown and nothing settled
 * succeeds without a write or run, retaining any refusals. Call failures can be logged separately
 * without changing pages or events. Host failures propagate to the caller. Warming cannot discard the result, except
 * when the caller aborts. The caller owns admission, the writer lease, and the synchronous write fence.
 */
export async function flushPendingPatches(
    store: WriterStore,
    arg: FlushArg,
    options: { now?: () => number; compactAllStaged?: boolean } = {},
): Promise<
    | { outcome: "flushed"; result: StructuredMemoryFlushResult }
    | { outcome: "failed"; error: string }
    | { outcome: "skipped"; reason: string }
> {
    const { host, input, signal } = arg;
    const { chaId, chatId } = input.chatRef;
    const now = options.now ?? Date.now;
    const startedAt = now();
    host.fence();
    const contents = store.memory.readContents(chaId, chatId);
    if (!contents) return { outcome: "skipped", reason: "chatGone" };
    const events = pendingBatch(store, input.chatRef, contents);
    const result: StructuredMemoryFlushResult = {
        kind: "memoryFlush",
        events: [],
        pages: [],
        refused: [],
        warnings: [],
        inputTokens: 0,
        outputTokens: 0,
    };
    const newest = events.at(-1);
    if (!newest) return { outcome: "flushed", result };
    const livePages = readPages(store, arg, contents);
    const shown = showTargets(
        mergePatchTargets(
            events.map((event) => event.pendingPatch),
            livePages,
        ),
        { pages: livePages, events },
    );
    result.refused = shown.refused;
    const noOp: FlushNoop = { outcome: "flushed", result: { ...result } };
    const noChange = (fresh: MemoryContents) =>
        shown.rows.length === 0 && isDeepStrictEqual(settlePendingTargets(events, fresh, shown.seen), events);
    if (noChange(contents)) return noOp;
    const settings = writerSettings(host);
    const { stageProfiles, fineTuning } = settings;
    const relationshipStandingHardChars = resolveRelationshipStandingHardCap(
        settings.relationshipStandingSoftChars,
        settings.relationshipStandingHardChars,
    );
    const patchUsage = stageUsage("patch");
    const compactUsage = stageUsage("compact");
    const eventTitles = events.slice(0, 8).map(({ title }) => clampText(storedText(title), LIMITS.eventTitleChars));
    const settledRun = (pages: number) => ({
        ...auxiliaryRun({
            subject: { kind: "flush", events: events.length, pages, eventTitles },
            trigger: arg.trigger ?? "manual",
            startedAt,
            durationMs: now() - startedAt,
            stages: compactUsage.calls > 0 ? [patchUsage, compactUsage] : [patchUsage],
        }),
        ...(fineTuning ? { customPrompt: true } : {}),
    });
    const recordFailure = (reason: string, error: unknown, usage: MemoryStageUsage) => {
        if (usage.stage === "patch" || usage.status !== "ok") usage.status = "failed";
        if (!arg.recordFailure) return;
        const run = failedRun(settledRun(0), reason, auxiliaryRunError(host, error));
        run.receipt.refused = shown.refused;
        arg.recordFailure({ ...run, labels: collectRunLabels(run, contents) });
    };
    const patchFallback = resolveScopeMemoryFallbackModel(arg.scope, stageProfiles.patch);
    const compactFallback = resolveScopeMemoryFallbackModel(arg.scope, stageProfiles.compact);
    /** Why the last call's answer cannot be read, if a token limit cut it off. */
    let cutOff: string | undefined;
    const call = async (
        prompt: FilledPrompt,
        stage: "patch" | "compact",
        useFallback = false,
    ): Promise<StageCallOutcome> => {
        const usage = stage === "patch" ? patchUsage : compactUsage;
        const fallback = stage === "patch" ? patchFallback : compactFallback;
        if (useFallback && !fallback) {
            return { reason: "requestFailed", error: "No fallback model is configured", noFallback: true };
        }
        const profileId = useFallback ? fallback!.profileId : stageProfiles[stage];
        const resolved = useFallback ? fallback!.model : resolveScopeMemoryModel(arg.scope, profileId);
        // requestMemoryStage counts the original prompt, then this request-only host marks its copy.
        const response = await requestMemoryStage(
            {
                ...arg,
                host: {
                    ...host,
                    request: async (_messages, options) =>
                        host.request(await writerRequestMessages(host, prompt, stage, resolved), options),
                },
            },
            prompt,
            usage,
            resolved,
            profileId,
            now,
            { disableFallback: true },
        );
        cutOff = cutOffError(response);
        if (response.type === "fail") {
            return {
                reason: cutOff ? "cutOff" : "requestFailed",
                error: cutOff ?? response.result,
                ...(response.noFallback ? { noFallback: true } : {}),
            };
        }
        if (response.type !== "success") {
            return { reason: "unexpectedResponse", error: `Unexpected response type: ${response.type}` };
        }
        if (typeof response.result !== "string" || response.result.trim() === "") {
            return { reason: cutOff ? "cutOff" : "emptyResponse", error: cutOff ?? "The model's answer is empty" };
        }
        return { text: response.result };
    };
    let patches: MemoryPatch[] = [];
    let patchWarnings: Warning[] = [];
    if (shown.rows.length > 0) {
        let prompt: ReturnType<typeof buildPatchPrompt>;
        let firstAnswer: StageCallOutcome;
        try {
            const promptEvents = shownPendingEvents(events, shown.seen);
            prompt = buildPatchPrompt(arg, {
                rows: shown.rows,
                event: promptEvents.at(-1)!,
                earlier: promptEvents.slice(0, -1),
                threads: contents.threads,
            });
            firstAnswer =
                "error" in prompt
                    ? { reason: "customPromptInvalid", error: prompt.error, noFallback: true }
                    : await call(prompt, "patch", false);
        } catch (error) {
            recordFailure("hostFailure", error, patchUsage);
            throw error;
        }
        const firstParsed = "text" in firstAnswer ? parsePatches(firstAnswer.text) : undefined;
        if (firstParsed?.ok) {
            patches = firstParsed.patches;
            patchWarnings = firstParsed.warnings;
        } else if (!("error" in prompt) && !("reason" in firstAnswer && firstAnswer.noFallback) && patchFallback) {
            patchUsage.status = "failed";
            let secondAnswer: StageCallOutcome;
            try {
                secondAnswer = await call(prompt, "patch", true);
            } catch (error) {
                recordFailure("hostFailure", error, patchUsage);
                throw error;
            }
            if ("error" in secondAnswer) {
                recordFailure(secondAnswer.reason, secondAnswer.error, patchUsage);
                return { outcome: "failed", error: secondAnswer.error };
            }
            const secondParsed = parsePatches(secondAnswer.text);
            if (!secondParsed.ok) {
                const error = cutOff ?? secondParsed.error;
                recordFailure(cutOff ? "cutOff" : "patchFailed", error, patchUsage);
                return { outcome: "failed", error };
            }
            patches = secondParsed.patches;
            patchWarnings = secondParsed.warnings;
        } else if ("error" in firstAnswer) {
            recordFailure(firstAnswer.reason, firstAnswer.error, patchUsage);
            return { outcome: "failed", error: firstAnswer.error };
        } else {
            const failedParse = firstParsed as Extract<ReturnType<typeof parsePatches>, { ok: false }>;
            const error = cutOff ?? failedParse.error;
            recordFailure(cutOff ? "cutOff" : "patchFailed", error, patchUsage);
            return { outcome: "failed", error };
        }
    }
    const byPage = patchEvidence(
        events.map((event) => ({
            event,
            targets: event.pendingPatch.targets.map(({ pageId }) => pageId),
            sources: storedMemorySources(event.sources),
        })),
    );
    const attempt = (fresh: MemoryContents, compactions: readonly Compaction[]) => {
        const pages = new Map(readPages(store, arg, fresh).map((page) => [page.id, page]));
        const changes: PageChanges = new Map();
        const stamp: PageStamp = {
            eventId: newest.id,
            sources: storedMemorySources(newest.sources),
            grade: newest.grade,
            byPage,
            at: now(),
            newId: randomUUID,
            highlight: highlightRule(arg),
        };
        const warnings = applyPatches({
            changes,
            pages,
            patches,
            seen: shown.seen,
            seenRelationships: shown.seenRelationships,
            seenEntries: shown.seenEntries,
            threads: fresh.threads,
            relationshipStandingHardChars,
            stamp,
        });
        const patched: Compaction[] = [];
        const standalone: Compaction[] = [];
        for (const compaction of compactions) {
            const hasPatch = changes
                .get(compaction.pageId)
                ?.sections.some(
                    (row) =>
                        row.relationshipId === undefined &&
                        row.entryId === undefined &&
                        row.heading === compaction.heading,
                );
            (options.compactAllStaged && !hasPatch ? standalone : patched).push(compaction);
        }
        warnings.push(...applyCompactions({ changes, pages, compactions: patched, stamp }));
        warnings.push(
            ...applyStandaloneCompactions({
                changes,
                pages,
                compactions: standalone,
                // Untouched sections gain no evidence from this batch's events.
                stamp: { ...stamp, eventId: "", sources: [], provenance: [], byPage: undefined },
            }),
        );
        const titles = new Map(
            [...pages.values(), ...[...changes.values()].map(({ page }) => page)]
                .filter((page) => page.contextMode !== "never")
                .map(({ id, title }) => [id, title]),
        );
        return {
            changes,
            pages: [...changes.values()].map(({ page }) => page),
            receipts: receiptPages(changes),
            warnings,
            vectorTexts: changedSectionTexts(changes, titles),
        };
    };
    let compactions: Compaction[] = [];
    let compactionWarnings: Warning[] = [];
    if (patches.length > 0 || options.compactAllStaged) {
        const fresh = store.memory.readContents(chaId, chatId);
        if (!fresh) return { outcome: "skipped", reason: "chatGone" };
        const attempted = attempt(fresh, []);
        const selection = compactionTargets(attempted.changes);
        if (options.compactAllStaged) {
            const updated = new Map(attempted.pages.map((page) => [page.id, page]));
            const staged = stagedCompactionTargets(
                readPages(store, arg, fresh).map((page) => updated.get(page.id) ?? page),
            );
            const targetKey = ({ page, heading }: CompactionTarget) => JSON.stringify([page.id, heading]);
            const seen = new Set(selection.targets.map(targetKey));
            selection.targets.push(...staged.targets.filter((target) => !seen.has(targetKey(target))));
            const warned = new Set(selection.warnings.map(({ pageId, heading }) => JSON.stringify([pageId, heading])));
            selection.warnings.push(
                ...staged.warnings.filter(({ pageId, heading }) => !warned.has(JSON.stringify([pageId, heading]))),
            );
        }
        const compacted = await compactChanges(
            arg,
            selection,
            (prompt, useFallback) => call(prompt, "compact", useFallback),
            compactFallback !== null,
        ).catch((error) => {
            recordFailure("hostFailure", error, compactUsage);
            throw error;
        });
        compactions = compacted.compactions;
        compactionWarnings = compacted.warnings;
    }
    let sectionTexts: string[] = [];
    const answer = commitFresh(store, arg, contents.revision, (fresh) => {
        const current = new Map(pendingBatch(store, input.chatRef, fresh).map((event) => [event.id, event]));
        if (events.some((event) => !isDeepStrictEqual(event, current.get(event.id)))) {
            return { outcome: "skipped", reason: "windowChanged" };
        }
        if (noChange(fresh)) return noOp;
        const written = attempt(fresh, compactions);
        result.events = events.map(({ id }) => id);
        result.pages = written.receipts;
        result.refused = shown.refused;
        result.warnings = [...patchWarnings, ...compactionWarnings, ...written.warnings];
        sectionTexts = written.vectorTexts;
        const run = settledRun(written.pages.length);
        const { model, inputTokens, outputTokens } = run;
        if (model) result.model = model;
        result.inputTokens = inputTokens;
        result.outputTokens = outputTokens;
        const receipt: MemoryReceipt = {
            state: "recorded",
            runId: run.id,
            pages: result.pages,
            refused: result.refused,
            warnings: result.warnings,
            unverified: [],
            model,
            inputTokens,
            outputTokens,
            ...(run.customPrompt ? { customPrompt: true } : {}),
        };
        return {
            events: settlePendingTargets(events, fresh, shown.seen),
            ...(written.pages.length > 0 ? { pages: written.pages } : {}),
            runs: [{ ...run, patches, receipt, labels: collectRunLabels({ patches, receipt }, fresh) }],
        };
    });
    if (answer.outcome !== "committed") return answer;
    try {
        await warmRecords(host, undefined, sectionTexts);
    } catch (error) {
        if (signal.aborted) throw signal.reason ?? error;
        if (!host.signal.aborted && !(error instanceof MemoryHostFailure)) throw error;
    }
    if (signal.aborted) throw signal.reason;
    return { outcome: "flushed", result };
}

/** Finishes staged section compaction without a pending event batch; the caller owns the rebuild fence. */
export async function compactStagedPages(
    store: WriterStore,
    arg: FlushArg,
    options: { now?: () => number } = {},
): Promise<
    | { outcome: "compacted" }
    | { outcome: "noop" }
    | { outcome: "failed"; error: string }
    | { outcome: "skipped"; reason: string }
> {
    const { host, input, signal } = arg;
    const { chaId, chatId } = input.chatRef;
    const now = options.now ?? Date.now;
    const startedAt = now();
    host.fence();
    const contents = store.memory.readContents(chaId, chatId);
    if (!contents) return { outcome: "skipped", reason: "chatGone" };
    const selection = stagedCompactionTargets(readPages(store, arg, contents));
    const { targets } = selection;
    if (targets.length === 0) return { outcome: "noop" };
    const compactUsage = stageUsage("compact");
    const profileId = writerSettings(host).stageProfiles.compact;
    const resolved = resolveScopeMemoryModel(arg.scope, profileId);
    const fallback = resolveScopeMemoryFallbackModel(arg.scope, profileId);
    let requestError: string | undefined;
    const compacted = await compactChanges(
        arg,
        selection,
        async (prompt, useFallback) => {
            if (requestError !== undefined) return { reason: "requestFailed", error: requestError, noFallback: true };
            const activeProfileId = useFallback ? fallback!.profileId : profileId;
            const activeModel = useFallback ? fallback!.model : resolved;
            const response = await requestMemoryStage(
                {
                    ...arg,
                    host: {
                        ...host,
                        request: async (_messages, options) =>
                            host.request(await writerRequestMessages(host, prompt, "compact", activeModel), options),
                    },
                },
                prompt,
                compactUsage,
                activeModel,
                activeProfileId,
                now,
                { disableFallback: true },
            );
            if (response.type === "success" && typeof response.result === "string" && response.result.trim()) {
                return { text: response.result };
            }
            const noFallback = response.type === "fail" && response.noFallback === true;
            const errorText = auxiliaryRunError(
                host,
                cutOffError(response) ??
                    (response.type === "fail"
                        ? response.result
                        : response.type === "success"
                          ? "The model's answer is empty"
                          : `Unexpected response type: ${response.type}`),
            );
            if (useFallback || !fallback || noFallback) {
                requestError = errorText;
            }
            return { reason: "requestFailed", error: errorText, ...(noFallback ? { noFallback: true } : {}) };
        },
        fallback !== null,
    );
    if (requestError !== undefined) return { outcome: "failed", error: requestError };
    let sectionTexts: string[] = [];
    const answer = commitFresh(store, arg, contents.revision, (fresh) => {
        const pages = new Map(readPages(store, arg, fresh).map((page) => [page.id, page]));
        const changes: PageChanges = new Map();
        const warnings = applyStandaloneCompactions({
            changes,
            pages,
            compactions: compacted.compactions,
            stamp: {
                eventId: "",
                sources: [],
                provenance: [],
                at: now(),
                newId: randomUUID,
                highlight: highlightRule(arg),
            },
        });
        const target = targets.length === 1 ? targets[0] : undefined;
        const applied =
            target && changes.get(target.page.id)?.page.sections.find(({ heading }) => heading === target.heading);
        const run = auxiliaryRun({
            ...(target
                ? {
                      subject: {
                          kind: "compact",
                          pageId: target.page.id,
                          title: target.page.title,
                          heading: target.heading,
                          fromChars: target.body.length,
                          bodyChars: applied?.body.length,
                      } as const,
                  }
                : { kind: "compact" as const }),
            trigger: arg.trigger ?? "rebuild",
            startedAt,
            durationMs: now() - startedAt,
            stages: [compactUsage],
        });
        const receipt: MemoryReceipt = {
            state: "recorded",
            runId: run.id,
            pages: receiptPages(changes),
            refused: [],
            warnings: [...compacted.warnings, ...warnings],
            unverified: [],
            model: run.model,
            inputTokens: run.inputTokens,
            outputTokens: run.outputTokens,
        };
        const titles = new Map(
            [...pages.values()]
                .filter(({ contextMode }) => contextMode !== "never")
                .map(({ id, title }) => [id, title]),
        );
        sectionTexts = changedSectionTexts(changes, titles);
        return {
            pages: [...changes.values()].map(({ page }) => page),
            runs: [{ ...run, receipt, labels: collectRunLabels({ receipt }, fresh) }],
        };
    });
    if (answer.outcome !== "committed") return answer;
    try {
        await warmRecords(host, undefined, sectionTexts);
    } catch (error) {
        if (signal.aborted) throw signal.reason ?? error;
        if (!host.signal.aborted && !(error instanceof MemoryHostFailure)) throw error;
    }
    if (signal.aborted) throw signal.reason;
    return { outcome: "compacted" };
}
