import { withoutHiddenCalls } from "../../../shared/cbs/comments.ts";
import { secretValues } from "../../../shared/llmSecrets.ts";
import { randomUUID } from "node:crypto";
import { createCbsEvaluator } from "../../../shared/cbs/evaluator.ts";
import type { ChatBindingProblem } from "../../../shared/chatBinding.ts";
import type { Message, MessageTranslation } from "../../../shared/database.ts";
import type { EventFeedFrame, TranslationProgressEntry, TranslationRunOutcome } from "../../../shared/events.ts";
import type { GenerationContext } from "../../../shared/jobs.ts";
import type { RequestArgs } from "../../../shared/llm/request.ts";
import { isChatConflict, SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import { SECTION_KIND } from "../../../shared/sections.ts";
import type { TranslatorPreset } from "../../../shared/settings.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { storedTranslation, translationTextHash } from "../../../shared/translation/messageTranslation.ts";
import { buildTranslatorHistory, type TranslatorHistory } from "../../../shared/translation/historySlots.ts";
import {
    EmptyTranslationError,
    runTranslatorPipeline,
    stripTranslatorReasoning,
    translateProtectingLines,
    translatorHistorySlotCounts,
    translatorStepsToRun,
} from "../../../shared/translation/pipeline.ts";
import { readChatTranslationSettings, resolveTranslatorPreset } from "../../../shared/translation/chatSettings.ts";
import type { ResourceKindRegistry } from "../data/kinds.ts";
import { ResourceBatchConflictError, ResourceEpochError, type ResourceStore } from "../data/resourceStore.ts";
import { MaintenanceError, type MaintenanceGate } from "../data/snapshots.ts";
import { createJobCbsHost, serverCbsLimits, type ServerCbsTimeLimits } from "../jobs/cbsHost.ts";
import type { JobChannel } from "../jobs/channel.ts";
import { checkChatBinding, readChatBindingLookup, readChatBindingState } from "../jobs/chatBinding.ts";
import { GenerationRunnerError } from "../jobs/generationJobs.ts";
import type { MessageGuard } from "../jobs/generationLock.ts";
import { characterVersionGoneBody } from "../jobs/effectiveCharacter.ts";
import {
    CharacterVersionGoneError,
    ChatBindingError,
    type JobScope,
    loadJobScope,
    scopeChat,
} from "../jobs/jobScope.ts";
import { messages as llmMessages } from "../llm/messages.ts";
import { requestChatDataOuter } from "../llm/outer.ts";
import { collectSecrets, createRedactor } from "../llm/redact.ts";
import { type requestDataResponse, resolveServerFallbackProfileId } from "../llm/request.ts";
import type { JobRequestSpec, LlmRequests } from "../llm/requests.ts";
import { mainModelTakesImages, RequestTargetGoneError, tokenScopeFor } from "../llm/settings.ts";
import type { TokenCounter } from "../prompt/tokens.ts";

/**
 * Stored-message translation, admitted through `server/src/routes/translate.ts` or a send hand-off.
 * Send Text As-Is runs the whole source once; otherwise `shared/translation/pipeline.ts` protects
 * empty/asset lines and the source's own reasoning, and runs batches sequentially. Multi-chunk
 * batches frame up to 6000 characters of chunk text in one request, with per-chunk fallback if
 * framing fails. Larger chunks run alone.
 * Every part shares one deadline, CBS budget and final write. As-Is still uses the pipeline's output reasoning
 * strip. Unlike the tab adapter in `src/ts/translator/translator.ts`, this runner never protects `<risu-style>`
 * with placeholders.
 * A profile step keeps profileId (a deleted profile fails with 502); every step uses the run scope's
 * modelPresetId, including steps with an explicit profile.
 * Exclude Chain-of-Thought strips the whole source once before either mode, and history text after
 * freshness is checked by `shared/translation/historySlots.ts`. Blank stripped source stores ""
 * without a request; sourceHash always belongs to the original stored text, never the stripped text.
 */

/** How long one translation may run, from its start; past it the run ends (504) and writes nothing. */
export const TRANSLATION_DEADLINE_MS = 10 * 60_000;
/** Translations running at once; one more is refused (429). */
export const MAX_RUNNING_TRANSLATIONS = 16;
/** Ends of cut off runs kept for a late follow, the oldest dropped first. */
const MAX_CUT_OFF_ENDS = 100;
/** How long `drain` waits for work that is still settling after its run ended. */
const DRAIN_WAIT_MS = 5000;

/**
 * `POST /api/translate/message`. The ids are the chat's display ids, as the tab sends them for a
 * transform (`chatDisplayIds`): each bound id that exists, else the tab's selection.
 */
export type TranslateMessageRequest = {
    characterId: string;
    chatId: string;
    messageId: string;
    presetId: string;
    modelPresetId: string;
    personaId: string;
    /** Retranslate: run even when the message holds a fresh stored translation. */
    force: boolean;
    /** With `force`: the translation the user agreed to replace (`TranslateMessageBody.replaces`). */
    replaces?: string | null;
    /** The tab follows a run that a hand-off started (`TranslateMessageBody.follow`). */
    follow?: boolean;
};

/** Runner failures returned to the route; resource epoch admission (412) belongs to the HTTP boundary. */
export type TranslateFailureStatus = 404 | 409 | 429 | 500 | 502 | 503 | 504;

/**
 * - `applied`: the translation is stored (`translation`);
 * - `ignored`: the message's text or stored translation changed during the run, nothing is stored;
 * - `fresh`: not forced, and the message already holds a fresh stored translation (`translation`),
 *   returned without a request.
 */
export type TranslateMessageResult =
    | { ok: true; outcome: "applied" | "ignored" | "fresh"; translation: MessageTranslation | null }
    | {
          ok: false;
          status: TranslateFailureStatus;
          error: string;
          problems?: ChatBindingProblem[];
          /** With `characterVersionGone`: the snapshot the chat names. */
          versionId?: string;
          /** With `staleEditedTranslation` and `editedTranslation`: the hand edit's `translationTextHash`. */
          edit?: string;
      };

/** How a run ends early: the abort reason of its controller, and a failure thrown inside it. */
class TranslationEnd extends Error {
    readonly status: TranslateFailureStatus;
    constructor(status: TranslateFailureStatus, message: string) {
        super(message);
        this.name = "TranslationEnd";
        this.status = status;
    }
}

/** A token limit cut the translation of a single text off. */
class TranslationCutOff extends TranslationEnd {}

class TranslationSuperseded extends Error {}

/** The error a cancelled run's callers get (409). */
const CANCELLED = "cancelled";

const failure = (status: TranslateFailureStatus, error: string): TranslateMessageResult => ({
    ok: false,
    status,
    error,
});

/**
 * The channel of a detached request: no tab is attached, so every callback is `unregistered` (no
 * `bodyIntercepter` runs, and a plugin provider model fails as one that is not registered).
 */
const DETACHED_CHANNEL: JobChannel = {
    notice() {},
    ask: async () => ({ outcome: "aborted", error: "A translation asks nothing" }),
    callback: async () => ({
        outcome: "refused",
        refusal: "unregistered",
        error: "A translation runs without a tab",
    }),
};

/** A run's end: its controller, and the absolute deadline every check reads from the clock. */
type RunLife = { controller: AbortController; deadlineAt: number };

/** A translation run's progress or end on the live-update feed. */
export type TranslationFrame = Extract<EventFeedFrame, { type: "translation" }>;

/**
 * What the feed shows of a run. Changes before `started` ride on the start frame; nothing is
 * published after `ended`.
 */
type RunProgress = {
    readonly runId: string;
    readonly epoch: string;
    readonly characterId: string;
    readonly chatId: string;
    readonly messageId: string;
    readonly startedAt: number;
    part: { index: number; total: number } | null;
    retry: number;
    started: boolean;
    ended: boolean;
};

/** How the work reports where it is: the batch it starts, the step it sends, and each re-sent attempt. */
type ProgressSink = {
    batch: (index: number, total: number) => void;
    step: (index: number, total: number) => void;
    retry: () => void;
};

type Run = {
    controller: AbortController;
    /** The hash of the committed text this run translates. */
    sourceHash: string;
    /** What every caller of the run gets: the work's result, or the end the controller was aborted with. */
    result: Promise<TranslateMessageResult>;
    progress: RunProgress;
    /** Set when `cancel` ended the run: its end is `cancelled` on the feed. */
    cancelled: boolean;
};

/** Lifecycle shared by HTTP translation, detached send hand-offs, maintenance and server shutdown. */
export type TranslationRunner = ReturnType<typeof createTranslationRunner>;

/**
 * The server translation runner: translates one stored message with the translator pipeline
 * (`shared/translation/pipeline.ts`) and stores the result with a `setTranslation` chat op, whose
 * commit reaches the tabs as their `chats` resource event.
 *
 * - One joinable run per message: a request joins after its ids pass the chat's display binding
 *   and the current text matches the run's source. A newer source ends the old run as ignored.
 *   Once that result settles, the new request enters admission again, including the trash and
 *   capacity checks. A request for a fresh stored translation returns it without a run unless forced.
 *   A `follow` of a run that a token limit cut off gets that end while the text is the same.
 * - A run is not tied to the HTTP request: it runs to its end when the tab goes away, bounded by
 *   `TRANSLATION_DEADLINE_MS`. Maintenance (`pause`) and shutdown (`beginShutdown`) end every run at
 *   once (503) and refuse new ones. An ended run settles its callers at once and never writes: the
 *   write checks the run's signal, the maintenance gate, and the epoch in the same synchronous call.
 * - The requests run through the request layer in-process (`runInJob`) as a detached job without a
 *   tab: no plugin interceptor, plugin provider, `request` trigger, tool, or inlay. CBS (stop strings,
 *   JSON schema settings) is evaluated over the chat with a run-wide budget and cannot write.
 * - The history slots are built from the run's committed chat copy, once, when the first
 *   pipeline run starts, with the main model's tokenizer (`tokens`).
 * - Every run reports its progress through `publishTranslation` (content-free, in the run's epoch):
 *   `running` at its start and whenever the part or the retry count it shows changes, and `ended`
 *   once, when its result settles (after the `change` frame of its write). A joiner publishes
 *   nothing. `snapshot` lists the runs in flight for `hello`. A publisher that throws is logged and
 *   never affects the run.
 * - `cancel` ends a message's run: its callers get 409 `cancelled`, nothing is written, and its work
 *   keeps counting against capacity until it settles, as for any ended run.
 */
export function createTranslationRunner(deps: {
    store: ResourceStore;
    kinds: ResourceKindRegistry;
    gate: MaintenanceGate;
    lock: Pick<MessageGuard, "holder">;
    llm: Pick<LlmRequests, "runInJob">;
    /** The history slots' token counts (the app's counter). */
    tokens: Pick<TokenCounter, "count">;
    rootDir: string;
    now?: () => number;
    /** The CBS wall times of a run (`serverCbsLimits`; default the production ones, tests lengthen them). */
    cbsTimeLimits?: ServerCbsTimeLimits;
    /** Where the runs' progress and ends go (the app's change feed). */
    publishTranslation?: (frame: TranslationFrame) => void;
}) {
    const { store, kinds, gate, lock, llm } = deps;
    const now = deps.now ?? Date.now;
    const runs = new Map<string, Run>();
    /** The work of every run that has not settled yet, also after its run ended. */
    const working = new Set<Promise<unknown>>();
    /** By message, how its last run ended when a token limit cut it off, for a follow that arrives after it. */
    const cutOffEnds = new Map<string, { sourceHash: string; result: TranslateMessageResult }>();
    let paused = false;
    let closed = false;

    const keyOf = (request: Pick<TranslateMessageRequest, "characterId" | "chatId" | "messageId">) =>
        `${request.characterId}\u0000${request.chatId}\u0000${request.messageId}`;

    const entryOf = (progress: RunProgress): TranslationProgressEntry => ({
        runId: progress.runId,
        characterId: progress.characterId,
        chatId: progress.chatId,
        messageId: progress.messageId,
        startedAt: progress.startedAt,
        at: now(),
        ...(progress.part && progress.part.total > 1 ? { part: { ...progress.part } } : {}),
        ...(progress.retry > 0 ? { retry: progress.retry } : {}),
    });

    /** What a frame of the run shows besides the time. */
    const shown = (progress: RunProgress) =>
        `${progress.part && progress.part.total > 1 ? `${progress.part.index}/${progress.part.total}` : ""}:${progress.retry}`;

    /** Only in the run's epoch; a publisher that throws is logged and never reaches the run. */
    const publish = (progress: RunProgress, frame: () => TranslationFrame) => {
        try {
            if (!deps.publishTranslation || progress.epoch !== store.epoch()) return;
            deps.publishTranslation(frame());
        } catch (error) {
            console.error("[translate] progress publish failed:", error instanceof Error ? error.name : typeof error);
        }
    };

    const publishRunning = (progress: RunProgress) =>
        publish(progress, () => ({
            type: "translation",
            epoch: progress.epoch,
            state: "running",
            ...entryOf(progress),
        }));

    /** Applies a change to a live run's progress and publishes it once started, when what it shows changed. */
    const advance = (progress: RunProgress, change: () => void) => {
        if (progress.ended) return;
        const before = shown(progress);
        change();
        if (progress.started && shown(progress) !== before) publishRunning(progress);
    };

    /**
     * The work's progress sink: a part counts provider requests over batches times steps, and the
     * retry count belongs to the request it was sent for.
     */
    const sinkOf = (progress: RunProgress, steps: number): ProgressSink => {
        let batch = { index: 1, total: 1 };
        return {
            batch: (index, total) =>
                advance(progress, () => {
                    batch = { index, total };
                    progress.part = { index: (index - 1) * steps + 1, total: total * steps };
                    progress.retry = 0;
                }),
            step: (index, total) =>
                advance(progress, () => {
                    progress.part = { index: (batch.index - 1) * total + index, total: batch.total * total };
                    progress.retry = 0;
                }),
            retry: () => advance(progress, () => (progress.retry += 1)),
        };
    };

    /** A settled result as the feed tells it: a 404 or 409 end leaves the stored message as it was. */
    const outcomeOf = (run: Run, result: TranslateMessageResult): TranslationRunOutcome => {
        if (result.ok) return result.outcome === "applied" ? "applied" : "ignored";
        if (run.cancelled) return "cancelled";
        return result.status === 429 || result.status >= 500 ? "failed" : "ignored";
    };

    const admission = ({
        characterId,
        chatId,
    }: Pick<TranslateMessageRequest, "characterId" | "chatId">): TranslateMessageResult | null => {
        if (closed) {
            return failure(503, "The server is shutting down");
        }
        if (paused) {
            return failure(503, "The server data is being replaced");
        }
        if (store.chatTrashState(characterId, chatId)?.trashedAt != null) {
            return failure(409, "chatTrashed");
        }
        return null;
    };

    /** The chat's translator preset, else the global selection. */
    const selectedPreset = (scope: JobScope): TranslatorPreset =>
        resolveTranslatorPreset(scopeChat(scope), scope.db.translatorPresets, scope.db.translatorPresetId).preset;

    /** The character's translator note, as the tab reads it: a group has none. */
    const translatorNoteOf = (scope: JobScope): string => {
        const owner = scope.db.characters.find((entry) => entry?.chaId === scope.characterId);
        return owner?.type === "character" && typeof owner.translatorNote === "string" ? owner.translatorNote : "";
    };

    /**
     * Throws the run's end: an abort, or its deadline read from the clock (work that never yields to
     * the timer, such as an immediate retry loop, still ends there).
     */
    const assertLive = (life: RunLife) => {
        const signal = life.controller.signal;
        if (!signal.aborted && Date.now() >= life.deadlineAt) {
            life.controller.abort(new TranslationEnd(504, "The translation took too long"));
        }
        if (signal.aborted) {
            throw signal.reason;
        }
    };

    /** Reads only the target row at the chat revision observed in the same turn. */
    const sourceHashAt = (request: TranslateMessageRequest, revision: string): string | null => {
        const { characterId, chatId, messageId } = request;
        const read = store.readRefs([], {
            chatRows: [{ characterId, id: chatId, revision, messageIds: [messageId], meta: [] }],
        }).chatRows?.[0];
        const data = read && "rows" in read ? read.rows[0]?.message.data : undefined;
        return typeof data === "string" ? translationSourceHash(data) : null;
    };

    /** The pipeline run, then the write. Throws only what `settle` maps. */
    async function work(
        request: TranslateMessageRequest,
        scope: JobScope,
        message: Message,
        life: RunLife,
        epoch: string,
        runId: string,
        progress: RunProgress,
    ): Promise<TranslateMessageResult> {
        const { controller } = life;
        const signal = controller.signal;
        const db = scope.request.db;
        const redactor = createRedactor([...collectSecrets(db), ...secretValues(scope.db, "secrets")]);
        const preset = selectedPreset(scope);
        const sink = sinkOf(progress, translatorStepsToRun(preset.steps).length);
        const to = scope.db.translator || "en";
        const from = scope.db.translatorInputLanguage ?? "";
        const sourceHash = translationSourceHash(message.data);
        const expectTranslation = structuredClone(message.translation ?? null);
        let checkedRevision = scope.chatRevision;
        const assertCurrentSource = () => {
            assertLive(life);
            if (closed) throw new TranslationEnd(503, "The server is shutting down");
            gate.assertOpen();
            if (store.epoch() !== epoch) throw new TranslationEnd(503, "The server data is being replaced");

            const state = store.chatTrashState(request.characterId, request.chatId);
            if (!state) throw new TranslationEnd(404, "The chat no longer exists");
            if (state.trashedAt !== null) throw new TranslationEnd(409, "chatTrashed");
            if (state.revision === checkedRevision) return;

            const current = sourceHashAt(request, state.revision);
            if (current === null) throw new TranslationEnd(404, "The message no longer exists");
            if (current !== sourceHash) {
                const end = new TranslationSuperseded();
                controller.abort(end);
                throw end;
            }
            checkedRevision = state.revision;
        };
        // One CBS budget for the whole run (every step and retry); a chat variable is never written.
        const evaluator = createCbsEvaluator(
            createJobCbsHost(scope, {
                rootDir: deps.rootDir,
                setChatVar: () => false,
                limits: serverCbsLimits({ usedMs: 0 }, deps.cbsTimeLimits),
            }),
        );
        const spec = (arg: RequestArgs): JobRequestSpec => ({
            jobId: runId,
            reportRetry: sink.retry,
            loaded: scope.request,
            mode: "translate",
            arg,
            source: "translation",
            chatRef: { chaId: request.characterId, chatId: request.chatId },
            messageId: request.messageId,
            tokenScope: tokenScopeFor(db),
            mainModelImageInput: mainModelTakesImages(db),
            channel: DETACHED_CHANNEL,
            parseCbs: (text, chatRef) => {
                assertLive(life);
                return evaluator.risuChatParser(text, chatRef ? { chatRef } : undefined);
            },
            inlays: {
                saveSignature: async () => {
                    throw new Error("A translation stores no inlay");
                },
                writeImage: async () => {
                    throw new Error("A translation stores no inlay");
                },
                setAsset: async () => {
                    throw new Error("A translation stores no inlay");
                },
            },
            alertError: () => {},
            endJob: (text) => controller.abort(new TranslationEnd(502, redactor.text(text))),
            tools: {
                descriptors: [],
                charge: () => false,
                limit: 0,
                call: async () => {
                    throw new Error("A translation calls no tools");
                },
            },
            toolCalls: { read: () => undefined, write: () => {} },
            signal,
        });

        const translatorNote = translatorNoteOf(scope);
        // Exclude Chain-of-Thought: the reasoning blocks leave the source (once, the whole
        // text, before the line protection cuts it) and every history entry.
        const excludeThoughts = preset.excludeThoughts === true;
        const visibleText = withoutHiddenCalls(message.data);
        const sourceText = excludeThoughts ? stripTranslatorReasoning(visibleText) : visibleText;
        // The history slots of the message, from the scope's chat copy (the one `message`
        // comes from), built once for every part and step, when the first pipeline run starts: a text
        // that sends nothing counts nothing. Each count yields a turn and checks the run before and
        // after it (a Google count cannot be aborted; one in flight may outlive an ended run, which
        // still counts against capacity until it settles).
        const historyCounts = translatorHistorySlotCounts(preset.steps);
        const tokenScope = tokenScopeFor(db);
        let history: Promise<TranslatorHistory> | undefined;
        const historyOf = (): Promise<TranslatorHistory> | undefined => {
            if (!history && historyCounts.length > 0) {
                const messages = scopeChat(scope)?.message ?? [];
                history = buildTranslatorHistory({
                    messages,
                    messageIndex: messages.indexOf(message),
                    counts: historyCounts,
                    maxTokens: scope.db.translatorHistoryMaxTokens,
                    ...(excludeThoughts ? { transformText: stripTranslatorReasoning } : {}),
                    countTokens: async (text) => {
                        await new Promise<void>((resolve) => setImmediate(resolve));
                        assertCurrentSource();
                        try {
                            return await deps.tokens.count(text, tokenScope);
                        } finally {
                            assertCurrentSource();
                        }
                    },
                });
            }
            return history;
        };
        // One pipeline run over `sourceText`. Every run of this message shares the controller, the
        // deadline, the job id, the CBS budget, the history, and the single write below.
        const translateText = async (sourceText: string, groupTag?: string) => {
            assertCurrentSource();
            const history = await historyOf();
            assertCurrentSource();
            return runTranslatorPipeline(
                {
                    steps: preset.steps,
                    sourceText,
                    to,
                    from,
                    translatorNote,
                    history,
                    groupTag,
                },
                async ({ messages, maxResponse, model, step }) => {
                    assertCurrentSource();
                    sink.step(step.index, step.total);
                    // A step on a profile runs on that profile (a missing one fails the run), an
                    // inheriting step on the `translate` slot of the run's model preset.
                    const response: requestDataResponse = await requestChatDataOuter(
                        {
                            formated: messages,
                            bias: {},
                            useStreaming: false,
                            noMultiGen: true,
                            maxTokens: maxResponse,
                            ...(model.mode === "profile" ? { profileId: model.profileId } : {}),
                        },
                        "translate",
                        {
                            db,
                            signal,
                            reportRetry: sink.retry,
                            fallbackProfileId: resolveServerFallbackProfileId(
                                db,
                                "translate",
                                model.mode === "profile" ? { profileId: model.profileId } : {},
                            ),
                            attempt: async (arg) => {
                                // The outer loop yields a turn before each attempt; check the run
                                // after that turn.
                                assertCurrentSource();
                                let answer: requestDataResponse | undefined;
                                try {
                                    answer = await llm.runInJob(spec(arg));
                                    return answer;
                                } finally {
                                    try {
                                        assertCurrentSource();
                                    } finally {
                                        if (answer?.type === "streaming") {
                                            await answer.result.cancel().catch(() => {});
                                        }
                                    }
                                }
                            },
                        },
                    );
                    assertCurrentSource();
                    // Before a failure's own text: an answer without any room for text fails by itself.
                    if (response.type !== "streaming" && response.endReason === "length") {
                        const { name } = translatorStepsToRun(preset.steps)[step.index - 1];
                        return {
                            text: response.type === "success" ? response.result : "",
                            error: new TranslationCutOff(502, llmMessages.cutOff.translation(name)),
                        };
                    }
                    if (response.type === "fail") {
                        throw new TranslationEnd(
                            response.localModelRefusal?.status ?? 502,
                            redactor.text(response.result),
                        );
                    }
                    if (response.type !== "success") {
                        throw new TranslationEnd(502, "The translation model answered in an unexpected form");
                    }
                    return response.result;
                },
            );
        };
        // Send Text As-Is passes the whole source to the pipeline in one run (one batch). Otherwise the
        // pipeline batches chunks around protected lines. A source that a strip left blank needs no request.
        let text = "";
        if (sourceText.trim() !== "" || (!excludeThoughts && sourceText === message.data)) {
            if (preset.sendTextAsIs === true) {
                sink.batch(1, 1);
                text = await translateText(sourceText);
            } else {
                const maxResponse = translatorStepsToRun(preset.steps).at(-1)?.maxResponse;
                text = await translateProtectingLines(
                    sourceText,
                    translateText,
                    sink.batch,
                    excludeThoughts,
                    maxResponse,
                );
            }
        }

        const translation: MessageTranslation = {
            text,
            sourceHash,
            presetId: preset.id,
            targetLanguage: to,
            translatedAt: now(),
        };
        // Check the committed source in the same synchronous turn as the guarded write.
        assertCurrentSource();
        const applied = store.applyChanges(
            {
                chats: [
                    {
                        characterId: request.characterId,
                        chatId: request.chatId,
                        baseRevision: scope.chatRevision,
                        ops: [{ op: "setTranslation", id: request.messageId, translation, expectTranslation }],
                    },
                ],
            },
            { epoch },
        );
        if (applied.chats[0]?.targets?.[0] === "missing") {
            // Removed while it was translated: the write changed nothing.
            return failure(404, "The message no longer exists");
        }
        const outcome = applied.chats[0]?.translations?.[0] ?? "ignored";
        return { ok: true, outcome, translation: outcome === "applied" ? translation : null };
    }

    /** What a run that threw ends with. */
    function settle(request: TranslateMessageRequest, error: unknown): TranslateMessageResult {
        if (error instanceof TranslationSuperseded) {
            return { ok: true, outcome: "ignored", translation: null };
        }
        if (error instanceof EmptyTranslationError) {
            return failure(502, "The translation model answered in an unexpected form");
        }
        if (error instanceof TranslationEnd) {
            return failure(error.status, error.message);
        }
        if (error instanceof MaintenanceError || error instanceof ResourceEpochError) {
            return failure(503, "The server data is being replaced");
        }
        if (error instanceof ResourceBatchConflictError) {
            const chatConflicts = error.conflicts.filter(isChatConflict);
            if (chatConflicts.some((conflict) => conflict.reason === "generating")) {
                return failure(409, "generating");
            }
            // The write conflicts when its chat is gone or was replaced by another of the same id (a
            // gone message is a `missing` target instead): tell them apart by reading again.
            if (store.chatRevision(request.characterId, request.chatId) === null) {
                return failure(404, "The chat no longer exists");
            }
            const read = store.readRefs([], { chats: [{ characterId: request.characterId, id: request.chatId }] });
            const chat = read.chats[0]?.data;
            if (!chat?.message.some((entry) => entry.chatId === request.messageId)) {
                return failure(404, "The message no longer exists");
            }
            return failure(409, "The chat changed while it was translated; translate again");
        }
        console.error("[translate] unexpected failure:", error instanceof Error ? error.name : typeof error);
        return failure(500, "The translation failed");
    }

    /**
     * Translates the message: joins its run in flight, returns a fresh stored translation when not
     * forced, or starts a run. Settles when the run ends; the caller's own abort does not end it.
     * A caller with a newer source ends the old run and enters admission again as soon as its
     * public result settles. Any outstanding provider work stays counted against capacity.
     */
    function translate(
        request: TranslateMessageRequest,
        batch?: Pick<ReturnType<typeof readChatBindingState>, "chat" | "lookup" | "records"> & {
            scope?: JobScope;
            multiple: boolean;
        },
    ): Promise<TranslateMessageResult> {
        const refused = admission(request);
        if (refused) {
            return Promise.resolve(refused);
        }
        const key = keyOf(request);
        const sent = {
            presetId: request.presetId,
            modelPresetId: request.modelPresetId,
            personaId: request.personaId,
        };
        const inFlight = runs.get(key);
        if (inFlight) {
            // A joining caller's ids pass the chat's display binding too.
            const state = batch ?? readChatBindingState(store, kinds, request);
            if (!state.chat) {
                return Promise.resolve(failure(404, "The chat no longer exists"));
            }
            const refusal = checkChatBinding(state.chat, state.lookup, sent, "display");
            if (refusal) {
                return Promise.resolve({ ok: false, status: 409, error: refusal.error });
            }
            // The ids a start would load must exist for a joiner too (an unbound field takes the sent one).
            if (
                !state.lookup.promptPreset(request.presetId) ||
                !state.lookup.modelPreset(request.modelPresetId) ||
                !state.lookup.persona(request.personaId)
            ) {
                return Promise.resolve(failure(404, "The request's preset, model preset, or persona no longer exists"));
            }
            const revision = store.chatRevision(request.characterId, request.chatId);
            const current = revision === null ? null : sourceHashAt(request, revision);
            if (current === null) {
                const end = new TranslationEnd(404, "The message no longer exists");
                inFlight.controller.abort(end);
                return Promise.resolve(settle(request, end));
            }
            if (current !== inFlight.sourceHash) {
                inFlight.controller.abort(new TranslationSuperseded());
                return inFlight.result.then(() => translate(request));
            }
            return inFlight.result;
        }

        // Capacity counts the work still running, also of a run that ended and has not stopped yet,
        // and is checked before the scope load (a fresh stored translation is not served at capacity).
        if (working.size >= MAX_RUNNING_TRANSLATIONS) {
            return Promise.resolve(failure(429, "Too many translations are running"));
        }
        // Everything up to the run's start is synchronous: one committed state, no other caller between.
        const epoch = store.epoch();
        const context: GenerationContext = {
            characterId: request.characterId,
            chatId: request.chatId,
            ...sent,
            input: "",
            chatRevision: "",
        };
        let scope: JobScope;
        try {
            // A hand-off shares one read-only chat and settings snapshot. Stripping a blank
            // source can commit synchronously, so recheck the revision before reusing it.
            if (batch?.scope && batch.scope.chatRevision === store.chatRevision(request.characterId, request.chatId)) {
                scope = batch.scope;
            } else {
                scope = loadJobScope(store, kinds, context, {
                    binding: "display",
                    bindingRecords: batch?.scope ? undefined : batch?.records,
                });
                if (batch) batch.scope = scope;
            }
        } catch (error) {
            if (error instanceof ChatBindingError) {
                return Promise.resolve({
                    ok: false,
                    status: 409,
                    error: error.refusal.error,
                    ...(error.refusal.error === "chatBindingIncomplete" ? { problems: error.refusal.problems } : {}),
                });
            }
            // The chat is pinned to a character version snapshot that is gone: no translation with another card.
            if (error instanceof CharacterVersionGoneError) {
                return Promise.resolve({
                    ok: false,
                    status: 409,
                    ...characterVersionGoneBody(error.versionId),
                });
            }
            if (error instanceof GenerationRunnerError && error.status === 404) {
                return Promise.resolve(failure(404, error.message));
            }
            if (error instanceof RequestTargetGoneError) {
                return Promise.resolve(failure(404, error.message));
            }
            throw error;
        }
        const message = scopeChat(scope)?.message.find((entry) => entry.chatId === request.messageId);
        if (!message) {
            return Promise.resolve(failure(404, "The message no longer exists"));
        }
        if (lock.holder(request.characterId, request.chatId, request.messageId) !== null) {
            return Promise.resolve(failure(409, "generating"));
        }
        if (!request.force && storedTranslation(message) !== null) {
            return Promise.resolve({
                ok: true,
                outcome: "fresh",
                translation: structuredClone(message.translation!),
            });
        }
        const sourceHash = translationSourceHash(message.data);
        const cutOffEnd = cutOffEnds.get(key);
        if (request.follow && cutOffEnd?.sourceHash === sourceHash) {
            return Promise.resolve(cutOffEnd.result);
        }
        if (message.translation?.edited === true) {
            // Only a hand edit the user agreed to replace may go. The tab asks about the one named here.
            const edit = translationTextHash(message)!;
            const error = !request.force
                ? "staleEditedTranslation"
                : request.replaces !== undefined && request.replaces !== edit
                  ? "editedTranslation"
                  : null;
            if (error) return Promise.resolve({ ok: false, status: 409, error, edit });
        }
        // Providers receive independent request settings even when runs share the chat.
        if (batch?.multiple) scope = { ...scope, request: structuredClone(scope.request) };
        const runId = `translate-${randomUUID()}`;
        // The work reports its first batch before its first await, so its progress exists first.
        const progress: RunProgress = {
            runId,
            epoch,
            characterId: request.characterId,
            chatId: request.chatId,
            messageId: request.messageId,
            startedAt: now(),
            part: null,
            retry: 0,
            started: false,
            ended: false,
        };
        const controller = new AbortController();
        const life: RunLife = { controller, deadlineAt: Date.now() + TRANSLATION_DEADLINE_MS };
        const deadline = setTimeout(
            () => controller.abort(new TranslationEnd(504, "The translation took too long")),
            TRANSLATION_DEADLINE_MS,
        );
        deadline.unref?.();
        // The public result can settle while a provider still has outstanding work.
        const ended = new Promise<TranslateMessageResult>((resolve) => {
            controller.signal.addEventListener("abort", () => resolve(settle(request, controller.signal.reason)), {
                once: true,
            });
        });
        cutOffEnds.delete(key);
        const done = work(request, scope, message, life, epoch, runId, progress).then(
            (result) => result,
            (error) => {
                const end = controller.signal.aborted ? controller.signal.reason : error;
                const result = settle(request, end);
                if (end instanceof TranslationCutOff) {
                    cutOffEnds.set(key, { sourceHash, result });
                    const [oldest] = cutOffEnds.keys();
                    if (cutOffEnds.size > MAX_CUT_OFF_ENDS) cutOffEnds.delete(oldest);
                }
                return result;
            },
        );
        working.add(done);
        void done.finally(() => working.delete(done));
        const run: Run = {
            controller,
            sourceHash,
            result: Promise.race([done, ended]),
            progress,
            cancelled: false,
        };
        runs.set(key, run);
        progress.started = true;
        publishRunning(progress);
        const finish = (outcome: TranslationRunOutcome) => {
            clearTimeout(deadline);
            if (runs.get(key) === run) {
                runs.delete(key);
            }
            progress.ended = true;
            publish(progress, () => ({
                type: "translation",
                epoch,
                state: "ended",
                runId,
                characterId: request.characterId,
                chatId: request.chatId,
                messageId: request.messageId,
                outcome,
            }));
        };
        void run.result.then(
            (result) => finish(outcomeOf(run, result)),
            () => finish("failed"),
        );
        return run.result;
    }

    /**
     * Hands a finished send's messages to the runner, when the chat auto-translates: its
     * `autoTranslate` is on, a target language is set, the translator is the LLM one, and
     * `llmTranslationTarget` is `"message"`. With `translateBotOnly`, user messages are skipped. Each
     * candidate gets an unforced `translate` unless a fresh or hand-edited translation can be kept
     * without joining a run. The send does not wait for any translation. Returns the
     * ids with a run started or in flight (the ids are checked against the chat's display binding
     * first); a refusal (a lock, the binding, capacity) or a fresh stored translation is not
     * returned. Best effort: a run that cannot start is not retried.
     */
    function handOff(
        target: Pick<TranslateMessageRequest, "characterId" | "chatId" | "presetId" | "modelPresetId" | "personaId">,
        messageIds: readonly string[],
    ): string[] {
        if (messageIds.length === 0 || admission(target)) {
            return [];
        }
        const section = kinds.get(SECTION_KIND.memoryTranslateMedia);
        if (!section) {
            return [];
        }
        const read = store.readRefs([{ kind: section, id: SINGLETON_RESOURCE_ID }]);
        const media = read.items[0]?.data as
            { translator?: unknown; translatorType?: unknown; llmTranslationTarget?: unknown } | undefined;
        if (
            typeof media?.translator !== "string" ||
            media.translator === "" ||
            media.translatorType !== "llm" ||
            media.llmTranslationTarget !== "message"
        ) {
            return [];
        }
        const chat = store.chatSummary(target.characterId, target.chatId);
        const settings = readChatTranslationSettings(chat);
        if (!chat || !settings.autoTranslate) {
            return [];
        }
        // The ids pass the display binding and name existing records, as a joiner's must: a refused
        // hand-off is not reported as handed over because another caller's run is in flight.
        const lookup = readChatBindingLookup(store, kinds);
        if (
            checkChatBinding(chat, lookup, target, "display") ||
            !lookup.promptPreset(target.presetId) ||
            !lookup.modelPreset(target.modelPresetId) ||
            !lookup.persona(target.personaId)
        ) {
            return [];
        }
        const messages = store.readMessagesById(target.characterId, target.chatId, messageIds);
        const requests: TranslateMessageRequest[] = [];
        for (const messageId of new Set(messageIds)) {
            const message = messages.get(messageId);
            if (!message || (settings.translateBotOnly && message.role === "user")) {
                continue;
            }
            const request: TranslateMessageRequest = { ...target, messageId, force: false };
            // A forced run remains joinable even if the stored translation is fresh.
            if (
                !runs.has(keyOf(request)) &&
                (message.translation?.edited === true ||
                    (typeof message.data === "string" && storedTranslation(message) !== null))
            ) {
                continue;
            }
            requests.push(request);
        }
        const batch = { chat, lookup, records: lookup.records, multiple: requests.length > 1 };
        const handed: string[] = [];
        for (const request of requests) {
            try {
                void translate(request, batch).catch(() => {});
            } catch (error) {
                console.error("[translate] hand-off failed:", error instanceof Error ? error.name : typeof error);
                continue;
            }
            if (runs.has(keyOf(request))) {
                handed.push(request.messageId);
            }
        }
        return handed;
    }

    return {
        translate: (request: TranslateMessageRequest) => translate(request),
        handOff,

        /**
         * Ends the message's run in flight: its callers get 409 `cancelled` and it writes nothing. A
         * request after it starts a new run. Returns whether there was a run.
         */
        cancel(target: Pick<TranslateMessageRequest, "characterId" | "chatId" | "messageId">): boolean {
            const key = keyOf(target);
            const run = runs.get(key);
            if (!run || run.controller.signal.aborted) {
                return false;
            }
            run.cancelled = true;
            run.controller.abort(new TranslationEnd(409, CANCELLED));
            runs.delete(key);
            return true;
        },

        /** The runs in flight in the current epoch, for the feed's `hello`. */
        snapshot(): TranslationProgressEntry[] {
            const epoch = store.epoch();
            return [...runs.values()]
                .filter((run) => run.progress.epoch === epoch && !run.progress.ended)
                .map((run) => entryOf(run.progress));
        },

        /** Maintenance began: every run ends (503) and new ones are refused until `resume`. */
        pause(reason: string) {
            paused = true;
            for (const run of runs.values()) {
                run.controller.abort(new TranslationEnd(503, reason));
            }
        },

        /** Maintenance ended (a runner that is shutting down stays closed). */
        resume() {
            paused = false;
        },

        /** Refuses new runs and ends every running one (503). */
        beginShutdown() {
            closed = true;
            for (const run of runs.values()) {
                run.controller.abort(new TranslationEnd(503, "The server is shutting down"));
            }
        },

        /** Resolves once the work of every run has settled, or after `DRAIN_WAIT_MS`. */
        async drain() {
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
                Promise.all([...working]),
                new Promise<void>((resolve) => {
                    timer = setTimeout(resolve, DRAIN_WAIT_MS);
                }),
            ]);
            clearTimeout(timer);
        },

        /** For tests: how many runs are in flight, and how much work has not settled (the capacity count). */
        runningCount: () => runs.size,
        workingCount: () => working.size,
    };
}
