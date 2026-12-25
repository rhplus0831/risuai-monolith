import { chatDynamicCompactionPolicy, chatMemoryAlgorithm, chatMemoryEnabled } from "../../../shared/chatMemory.ts";
import { continueTurn } from "../../../shared/eligibleHistory.ts";
import { selectedHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import {
    normalizeStructuredMemorySettings,
    STRUCTURED_MEMORY_ALGORITHM,
    type StructuredMemoryStage,
} from "../../../shared/structuredMemory.ts";
import type { RerollAttemptWrite } from "../data/chatStore.ts";
import {
    addDiscarded,
    candidateOf,
    isLatestReply,
    isRerollCarrier,
    isScriptstateSnapshot,
    messageFigures,
    scriptstateRestorePatch,
    rerollTurnStart,
    trimCandidates,
    withCandidate,
    withoutCandidateCheckpoints,
    type CandidateNoticeCode,
} from "../../../shared/rerollCandidates.ts";
import { randomUUID } from "node:crypto";
import type { ChatOp, CheckpointOutcome, MessageGeneration } from "../../../shared/chats.ts";
import type {
    Chat,
    character,
    groupChat,
    Message,
    MessageCandidate,
    ScriptstateSnapshot,
    MessageGenerationInfo,
} from "../../../shared/database.ts";
import { withoutHiddenCalls } from "../../../shared/cbs/comments.ts";
import { greetingText } from "../../../shared/greetings.ts";
import { supaMemoryOnCount } from "../../../shared/characters.ts";
import {
    completionNotification,
    type CompletionNotification,
    stampCompletionRevision,
} from "../../../shared/notifications.ts";
import {
    type CallbackPayloads,
    type CallbackResult,
    type GenerationPreviewResult,
    type GenerationStage,
    MEMORY_GAP_CHOICES,
    MEMORY_TRIM_CHOICES,
    type MemoryBlockingReason,
    type MemoryChatRef,
    type MemoryGapChoice,
    type MemoryTaskBase,
    type MemoryTrimChoice,
    type SkippedHook,
    type SummaryWriterLease,
} from "../../../shared/jobs.ts";
import { LLMFormat } from "../../../shared/llm.ts";
import { interceptionMessages } from "../../../shared/llm/interception.ts";
import type { StreamResponseChunk } from "../../../shared/llm/request.ts";
import { responseRejection } from "../../../shared/llm/responseChecks.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import { oocTail, oocToggleValues } from "../../../shared/ooc.ts";
import { ChatTokenCounter } from "../../../shared/prompt/chatTokens.ts";
import { RESOURCE_KIND } from "../../../shared/resources.ts";
import { tokenizerIdentityKey } from "../../../shared/tokenizerChoice.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { jobModules } from "../jobs/cbsHost.ts";
import type { OwnedGeneration } from "../jobs/chatResult.ts";
import {
    failureOf,
    type GenerationFailure,
    GenerationJobEndedError,
    GenerationRunnerError,
    JobWriteConflictError,
    markFailure,
    type RunningJob,
} from "../jobs/generationJobs.ts";
import { logEvent } from "../diagnostics/log.ts";
import { createOutputMeter } from "./outputMeter.ts";
import { isTokenizerTextRefusal } from "./tokens.ts";
import {
    admitProviderModels,
    bindChatMetadata,
    cloneDetachedScope,
    flushChatMetadata,
    type JobScope,
    scopeWithPreset,
    memorySettingsFingerprint,
    resolveScopeMemoryModel,
    structuredMemoryStagesUsePlugin,
    memoryTokenPolicy,
    refreshCharacter,
    refreshChatAfterWrite,
    refreshChat,
    replaceScopeChat,
    scopeChat,
    scopeHistoryChat,
} from "../jobs/jobScope.ts";
import { resolveEffectiveCharacter } from "../jobs/effectiveCharacter.ts";
import {
    createJobRunState,
    createDetachedRunSetup,
    createRunSetup,
    emotionHistory,
    type GenerationRunnerDeps,
    type JobRunState,
    MAX_SEND_ROUNDS,
    moduleTriggers,
    type RunSetup,
    showEmotion,
    untilAborted,
    loadRunScope,
} from "../jobs/runSetup.ts";
import { messages } from "../llm/messages.ts";
import { type GenerationFigures, reportsCacheRead, sumFigures } from "../../../shared/llm/usage.ts";
import {
    assumedCacheTtlMs,
    type JobRequestInfo,
    mainDynamicCompactionPolicy,
    resolveJobRequestModel,
} from "../llm/request.ts";
import { JobRequestError } from "../llm/requests.ts";
import { mainModelOf, mainModelTakesImages, tokenScopeFor } from "../llm/settings.ts";
import { serializeToolSchemas } from "../llm/toolSchemas.ts";
import { IMAGE_CALLBACK_TIMEOUT_MS, LuaJobFatalError } from "../lua/bindings.ts";
import type { JobToolSet } from "../mcp/jobTools.ts";
import {
    type AssembledPrompt,
    type AssemblyMemoryJob,
    type AssemblyMemoryRun,
    type MemoryTaskHandOff,
    assemblePrompt,
    checkServerDynamicSlotMismatch,
    effectiveTemplateHasDynamicSlot,
    getGenerationModelString,
} from "./assemble.ts";
import type { EmbeddingEnv } from "./embeddings.ts";
import { createInlayImageCache } from "./inlayImages.ts";
import type { LoreSnapshotScope } from "./lorePlacement.ts";
import { loreSourcesFingerprint } from "./dynamicSources.ts";
import type { MemoryHost } from "./memory/host.ts";
import { recordGapInJob } from "./memory/structured/recordJob.ts";
import { shareRecordEmbeddingAllowance } from "./memory/structured/retrieve.ts";
import { readMemoryRecords } from "./memory/structured/step.ts";
import type { PlacementScopeKey } from "./memory/structured/placementState.ts";
import { runEmotionMode, runInlayScreen } from "./postProcess.ts";
import { createScriptProcessor } from "./scripts.ts";
import { localModelRefusal } from "./transformers.ts";
import { hasRequestTriggers, parseChatML } from "./triggers.ts";

// Limit repeated candidate and checkpoint notices to one of each code per job.
const candidateNotices = new WeakMap<RunningJob["signal"], Set<CandidateNoticeCode>>();
/** Coded notices keep an English fallback for older tabs; current tabs use their locale catalog. */
function candidateNotice(job: RunningJob, code: CandidateNoticeCode): void {
    if (code === "rerollCandidateDropped" || code === "scriptstateCheckpointSkipped") {
        let noticed = candidateNotices.get(job.signal);
        if (noticed?.has(code)) return;
        if (!noticed) candidateNotices.set(job.signal, (noticed = new Set()));
        noticed.add(code);
    }
    const messages: Record<CandidateNoticeCode, string> = {
        rerollCandidateDropped: "Older reply candidates were dropped to keep this message within its limit.",
        rerollCandidateTooLarge: "This reply is too large to keep as a candidate.",
        scriptstateCheckpointSkipped:
            "The chat variables are too large to checkpoint; this reroll will not restore them.",
    };
    job.channel.notice({ kind: "alertToast", payload: { code, message: messages[code] } });
}

/** How often a streaming reply's raw text is checkpointed (the client's `CHECKPOINT_INTERVAL_MS`). */
export const CHECKPOINT_INTERVAL_MS = 3000;

const replyPunctuation = new Set([
    ".",
    "!",
    "?",
    "。",
    "！",
    "？",
    "…",
    "@",
    "#",
    "$",
    "%",
    "^",
    "&",
    "*",
    "(",
    ")",
    "-",
    "_",
    "+",
    "=",
    "{",
    "}",
    "[",
    "]",
    "|",
    "\\",
    ":",
    ";",
    "<",
    ">",
    ",",
    "/",
    "~",
    "`",
    "¡",
    "¿",
    "‽",
    "⁉",
    "'",
    '"',
]);

function isReplyPunctuation(unit: string): boolean {
    const code = unit.charCodeAt(0);
    return (
        replyPunctuation.has(unit) ||
        (code >= 0x02b0 && code <= 0x02ff) || // Spacing modifier letters
        (code >= 0x0300 && code <= 0x036f) || // Combining diacritical marks
        (code >= 0x0590 && code <= 0x05cf) || // Hebrew punctuation
        (code >= 0x3000 && code <= 0x303f) // CJK symbols and punctuation
    );
}

/** Empty and whitespace-only replies count as terminated. */
export function isLastCharPunctuation(s: string): boolean {
    const last = s.trimEnd().at(-1);
    return last === undefined || isReplyPunctuation(last);
}

/** Keep the whitespace after the last punctuation, including leading whitespace if no sentence ends. */
export function trimUntilPunctuation(s: string): string {
    let end = s.length;
    // Walk each streamed snapshot backwards once. Only dropping a non-space moves the cut.
    for (let i = s.length - 1; i >= 0; i--) {
        const unit = s.charAt(i);
        if (!unit.trim()) continue;
        if (isReplyPunctuation(unit)) break;
        end = i;
    }
    return s.slice(0, end);
}

/** A non-archived character by id. */
function findCharacter(scope: JobScope, id: string | undefined): character | undefined {
    for (const char of scope.db.characters) {
        if (char.type !== "group" && char.chaId === id) {
            return char;
        }
    }
    return undefined;
}

/**
 * The kinds that write a reply: they run the input stage (a send's `userMessageId`), and only they
 * honor `context.stopOverLoreBudget`, so a preview is never stopped.
 */
const INPUT_KINDS = new Set(["send", "continue", "reroll"]);

/** The error a send's `throwError` shows when `inlayErrorResponse` is off. */
class SendError extends GenerationRunnerError {
    constructor(message: string, failure?: GenerationFailure, status = 500) {
        super(status, message, failure);
        this.name = "SendError";
    }
}

/** Reports a presentation stage, ignoring a report after the job ended. */
function reportStage(job: RunningJob, stage: GenerationStage): void {
    try {
        job.emit({ type: "stage", stage });
    } catch (error) {
        if (!(error instanceof GenerationJobEndedError)) {
            throw error;
        }
    }
}

/**
 * A send, continue, reroll, or preview: `sendMain`'s input stage and `sendChat` up to the
 * provider call and the raw reply, on the server. The sequence:
 *
 * 1. `accepted` (no message) with the chat's revision.
 * 2. The input stage (a send with a nonempty `input`, unless the chat already holds the user message
 *    `userMessageId`): for a character, the `input` trigger on a copy of the chat as stored, then
 *    `editinput`, then the user message appended under that id.
 *    The append stores `inputOriginal`, when present, as the message's translation.
 *    `accepted { userMessageId }` follows. It runs on the admitted preset, before applying
 *    `presetChain`, as the tab runs it before `sendChat`.
 * 3. `presetChain` (picked by name with `deps.random` before input): the scope now becomes the picked
 *    preset's (the keep rules of `setPreset`), and later callbacks name it.
 *    A preview naming `oocExchangeId` then owns a detached chat: history through the exchange's
 *    anchor, its OOC tail, and the chat's or picked preset's forced toggles. Groups are refused.
 * 4. A continue's message is locked first (`begin`, `accepted`); the prompt is assembled
 *    (`assemblePrompt`); `preview` ends with the messages and their context report, `previewPrompt`
 *    with the provider body. An OOC preview skips the start trigger, makes memory requests without
 *    tools, and applies assembly and editRequest chat edits only to its copy; character writes fail.
 *    Otherwise the request runs, and the reply is appended (or the continued message extended).
 *    A streamed reply emits `chunk` per provider chunk and detached local `output` counts for registry
 *    progress, with a raw checkpoint every 3 s and the final raw write at the end, after an abort
 *    (inside the grace), or after a read failure. With Response Streaming off, Half Streaming asks
 *    only this reply request to stream (except OobaLegacy). A stream received this way keeps the same
 *    counts, final writes, and tail, but emits no chunks or checkpoints and claims chunk sequence 0.
 *    A new reply streamed this way gets its row (and `begin` lock) only when the read ends, without `accepted`,
 *    as a buffered reply does: no client shows an empty reply while it streams.
 *    A buffered answer keeps the buffered path.
 *    A stream read to its end passes the response checks the request layer applies to a buffered answer
 *    (`responseRejection`: a banned script, the reply kind's minimum length). A rejected stream that was
 *    shown fails the send with its text stored and is not requested again. A rejected Half Streaming
 *    stream showed nothing: its text is dropped unwritten and the reply is requested again, at most
 *    `requestRetrys` times per round, with the job's retry count and a cleared output count; past that
 *    the send fails with the last text stored. The tail runs once, on the answer that is kept.
 * 5. The tail of a completed reply, in the tab's order on each path: `editoutput` once on
 *    the completed text, the output trigger, inlays, the `chatOutput` listeners, TTS; the
 *    auto-continue decision, `igp`, a trigger's resend, the notification, the emotion modes or the
 *    image view; the generation info with its timings; the final write. An auto-continue or a resend
 *    is another round of the same speaker (`MAX_SEND_ROUNDS` for the job).
 * 6. The final write stores extra samples as candidates; `done` names the persisted reply.
 * An in-place reroll locks its carrier before assembly, reads history without it until dispatch,
 * and restores the previous candidate on failure, abort or no reply. An assembly or request
 * error inlaid by `throwError` counts as a reply and becomes the selected candidate.
 *
 * With `context.stopOverLoreBudget`, the job's first assembly ends
 * the job when the lore budget pass leaves out an entry without `@@ignore_on_max_context`: an `error`
 * with stage `assembly`, code `loreOverBudget`, and the pass's result as `lore`. It ends right after
 * lore activation, which then wrote no keep or don't-activate-after-match flag: no history, memory,
 * tool listing, or request ran, and what steps 1 to 3 and assembly before activation stored stays
 * (the user message included). Later rounds and previews never stop this way.
 *
 * `throwError` with `inlayErrorResponse` writes the error into the chat as the client does; without
 * it, and always in a preview, which writes no message, the job ends with the error.
 *
 * A failure names its stage: the site nearest it names one where it knows it (a script, a write, a
 * request, with the request's id and provider code), else the stage the run was in
 * (`JobRunState.stage`: setup, input, assembly, request, tail).
 */
export async function runPromptJob(job: RunningJob, deps: GenerationRunnerDeps): Promise<void> {
    const result = await runPromptSend(job, deps);
    if (result.type === "preview") {
        const { characterId, chatId } = job.context;
        job.emit({ type: "done", revision: deps.store.chatRevision(characterId, chatId), result: result.result });
    } else {
        const { type, ...reply } = result;
        job.emit({ type: "done", ...reply });
    }
}

export type PromptSendResult =
    | { type: "preview"; result: unknown }
    | {
          type: "reply";
          revision: string | null;
          messageId?: string;
          stopped?: true;
          /** The reply hooks skipped for want of an owner tab (`done.skipped`), when any was. */
          skipped?: SkippedHook[];
          missed?: Extract<SkippedHook, { name: "chatOutput" }>[];
      };

/**
 * Runs one send, including failure metadata, without ending the registry job. After final chat
 * writes and before returning, hands translations and due memory input to their detached services;
 * failures of those services' hand-offs cannot fail the send. `runPromptJob` emits done only after
 * this returns.
 */
export async function runPromptSend(job: RunningJob, deps: GenerationRunnerDeps): Promise<PromptSendResult> {
    const state = createJobRunState(job, deps.scriptWorkers.createBudget());
    let setup: RunSetup | null = null;
    try {
        return await runSend(job, deps, state, (next) => {
            setup = next;
        });
    } catch (error) {
        const stage = { stage: state.stage };
        const fatal = (setup as RunSetup | null)?.bindings.fatal();
        if (fatal) {
            throw markFailure(fatal, stage);
        }
        if (job.signal.aborted || error instanceof GenerationRunnerError || error instanceof LuaJobFatalError) {
            throw markFailure(error, stage);
        }
        const refusal = localModelRefusal(error);
        throw markFailure(
            new GenerationRunnerError(
                refusal?.status ?? 500,
                refusal?.message ?? (error instanceof Error ? error.message : String(error)),
                failureOf(error),
            ),
            stage,
        );
    }
}

/** A message the job generates: its generation id and the checkpoint counter of its writes. */
type Generation = { messageId: string; generationId: string; seq: number; final: boolean };

async function runSend(
    job: RunningJob,
    deps: GenerationRunnerDeps,
    state: JobRunState,
    onSetup: (setup: RunSetup) => void,
): Promise<PromptSendResult> {
    const { store, kinds } = deps;
    const { characterId, chatId } = job.context;
    const random = deps.random ?? Math.random;
    let scope = loadRunScope(job, deps);
    function requireSendOwner() {
        const owner = scope.db.characters.find((entry) => entry?.chaId === characterId);
        if (!owner) {
            throw new GenerationRunnerError(404, "The job's character no longer exists");
        }
        if (owner.type === "group") {
            throw new GenerationRunnerError(409, "This group is archived", { code: "groupArchived" });
        }
        return owner;
    }
    const owner = requireSendOwner();
    admitProviderModels(scope, job.hooks.providers);
    job.emit({ type: "accepted", jobId: job.id, revision: scope.chatRevision, text: "" });
    reportStage(job, "preparing");
    const preview = job.kind === "preview" || job.kind === "previewPrompt";
    const oocExchangeId = job.kind === "preview" ? job.context.oocExchangeId : undefined;

    // `presetChain` (the tab's top-level send picks one prompt preset for the whole send): picked and
    // read with the admitted configuration, applied after the input stage, where the tab's `sendChat`
    // picks it. The model preset stays the job's.
    let chain: { scope: JobScope; presetId: string } | { missing: string } | null = null;
    if (scope.db.presetChain) {
        const names = scope.db.presetChain.split(",").map((v) => v.trim());
        const ele = names[Math.floor(random() * names.length)];
        const found = scope.db.botPresets.find((preset) => preset.name === ele);
        if (!found) {
            chain = { missing: ele };
        } else {
            // The pick is this job's own prompt preset: the chat's binding is checked but its prompt
            // preset is not compared.
            const picked = scopeWithPreset(scope, found);
            admitProviderModels(picked, job.hooks.providers);
            chain = { scope: picked, presetId: found.id };
        }
    }

    // Refuse dynamic-slot preference mismatches before destructive reroll removal, input triggers, or
    // appending a user message. `assemblePrompt` rechecks later for runtime changes (such as trim-
    // activated memory).
    if (!preview && (!chain || "scope" in chain)) {
        const effectiveScope = chain && "scope" in chain ? chain.scope : scope;
        const effectivePresetId = chain && "scope" in chain ? chain.presetId : job.context.presetId;
        const effectivePresetName = effectivePresetId
            ? effectiveScope.db.botPresets.find((preset) => preset.id === effectivePresetId)?.name
            : undefined;
        const effectiveChat = scopeChat(effectiveScope);
        const effectiveChar = resolveEffectiveCharacter(store, kinds, characterId, effectiveChat)?.character ?? owner;
        const earlyMismatch = checkServerDynamicSlotMismatch({
            db: effectiveScope.db,
            char: effectiveChar,
            chat: effectiveChat,
            presetName: effectivePresetName,
        });
        if (earlyMismatch) {
            throw new SendError(earlyMismatch.error, { stage: "assembly", code: earlyMismatch.code });
        }
    }

    /** What the replies a reroll removed had cost, until the first reply in their place takes it over. */
    let replaced: GenerationFigures[] = [];
    /** Writes the job's chat as the job itself (no Lua fence: the abort grace may still persist text). */
    const writeOwn = (
        ops: ChatOp[],
        covers?: { messageId: string; generationId: string; seq: number; raw?: true }[],
        options?: { rerollAttempt?: RerollAttemptWrite; metadataFlushed?: boolean },
    ) => {
        if (!options?.metadataFlushed) flushChatMetadata(job);
        refreshChat(store, scope);
        // The sending tab may close before it sees the result. Clear the previous turn's
        // suggestions in the same commit as the new input or reply.
        if (ops.some((op) => op.op === "append") && scopeChat(scope)?.suggestMessages?.length) {
            ops.push({ op: "meta", set: { suggestMessages: [] } });
        }
        const reply = ops.flatMap((op) => (op.op === "append" ? op.messages : [])).find(({ role }) => role === "char");
        if (reply) addDiscarded(reply, replaced);
        const applied = job.write(
            () => ({
                chats: [{ characterId, chatId, baseRevision: scope.chatRevision, ops }],
            }),
            { covers, rerollAttempt: options?.rerollAttempt },
        );
        if (reply) replaced = [];
        refreshChatAfterWrite(store, scope, applied.chats[0], applied.written?.chats[0]);
        job.emitRecords({ chats: [{ characterId, id: chatId }] });
        return applied.chats[0]?.checkpoints ?? [];
    };

    // A reroll without an in-place target replaces a reply bundle. Its job has already
    // passed admission; no browser-side deletion can escape a refused job creation.
    if (job.kind === "reroll" && !job.context.rerollMessageId) {
        job.signal.throwIfAborted();
        const chat = scopeChat(scope);
        if (!chat || scope.chatRevision !== job.context.chatRevision)
            throw new GenerationRunnerError(409, "The chat changed before the reroll was admitted");
        const removed = chat.message.slice(rerollTurnStart(chat.message));
        const checkpoint = removed.findLast((message) => !message.isComment)?.scriptstateCheckpoint;
        const ops: ChatOp[] = [];
        if (checkpoint?.after !== undefined) {
            const patch = scriptstateRestorePatch(checkpoint.before, checkpoint.after, chat.scriptstate);
            if (Object.keys(patch.merge).length || patch.mergeUnset.length)
                ops.push({
                    op: "meta",
                    merge: { scriptstate: patch.merge },
                    mergeUnset: { scriptstate: patch.mergeUnset },
                });
        }
        if (removed.length) ops.push({ op: "remove", ids: removed.map((message) => message.chatId!) });
        if (ops.length) writeOwn(ops);
        replaced = removed.flatMap(messageFigures);
    }

    // The user message of this send (appended here, or already in the chat): auto-translated with the replies.
    let sentUserMessageId: string | null = null;
    // The input stage, on the admitted preset.
    if (
        INPUT_KINDS.has(job.kind) &&
        job.context.input !== "" &&
        !(job.kind === "reroll" && job.context.rerollMessageId)
    ) {
        state.stage = "input";
        const userMessageId = job.context.userMessageId ?? randomUUID();
        const existing = scopeChat(scope)?.message.find((message) => message.chatId === userMessageId);
        if (!existing || existing.role !== "user") {
            if (existing) {
                throw new GenerationRunnerError(409, "The user message id belongs to another message");
            }
            const setup = createRunSetup(job, deps, state, scope, {
                runCharacterId: characterId,
                engineCharacterId: characterId,
            });
            onSetup(setup);
            let data = job.context.input;
            await setup.runOnCopy(owner, "input");
            if (!setup.bindings.services.refresh()) {
                throw new GenerationRunnerError(404, "The job's chat no longer exists");
            }
            const processor = createScriptProcessor({
                job,
                setup,
                scriptWorkers: deps.scriptWorkers,
                sharedCache: deps.sharedScriptCache,
                lock: deps.lock,
                cache: state.scriptCache,
                assetMatches: state.assetMatches,
                showEmotion: (chaId, name, image) => showEmotion(job, state, chaId, name, image),
                skipped: state.skippedHooks,
            });
            data = (await processor.process(owner, data, "editinput")).data;
            if (!setup.bindings.services.refresh()) {
                throw new GenerationRunnerError(404, "The job's chat no longer exists");
            }
            setup.check();
            refreshCharacter(store, kinds, scope, characterId);
            requireSendOwner();
            const time = Date.now();
            writeOwn([
                {
                    op: "append",
                    messages: [
                        {
                            role: "user",
                            data,
                            time,
                            chatId: userMessageId,
                            ...(job.context.inputOriginal !== undefined
                                ? {
                                      translation: {
                                          text: job.context.inputOriginal,
                                          sourceHash: translationSourceHash(data),
                                          targetLanguage: "original",
                                          translatedAt: time,
                                      },
                                  }
                                : {}),
                        },
                    ],
                    anchor: { end: true },
                },
            ]);
            job.emit({ type: "accepted", jobId: job.id, userMessageId, revision: scope.chatRevision, text: "" });
        }
        sentUserMessageId = userMessageId;
        state.stage = "setup";
    }

    if (chain && "missing" in chain) {
        job.channel.notice({ kind: "alertToast", payload: { message: `Cannot find preset: ${chain.missing}` } });
    } else if (chain) {
        // The working state as the input stage left it, on the picked preset's configuration.
        bindChatMetadata(job, chain.scope);
        scope = chain.scope;
        refreshChat(store, scope);
        job.setCallbackPreset?.(chain.presetId);
    }

    // The owner as the input stage and the preset pick left the projection.
    refreshCharacter(store, kinds, scope, characterId);
    const sendOwner = requireSendOwner();
    const caculatedChatTokens = chatMessageOverhead(scope);

    if (oocExchangeId !== undefined) {
        refreshChat(store, scope);
        const chat = scopeChat(scope);
        if (!chat?.oocLog || !Object.hasOwn(chat.oocLog, oocExchangeId)) {
            throw new GenerationRunnerError(404, "The OOC exchange no longer exists", { code: "oocExchangeGone" });
        }
        const exchange = chat.oocLog[oocExchangeId];
        const anchor = exchange.anchorMessageId;
        const anchorIndex = anchor === null ? -1 : chat.message.findIndex((message) => message.chatId === anchor);
        if (anchor !== null && anchorIndex === -1) {
            throw new GenerationRunnerError(404, "The OOC anchor message no longer exists", { code: "oocAnchorGone" });
        }
        const copy = structuredClone(chat);
        const messageIds = new Set(chat.message.map((message) => message.chatId));
        copy.message = copy.message.slice(0, anchorIndex + 1);
        for (const row of oocTail(chat.oocLog, oocExchangeId)) {
            let chatId: string;
            do {
                chatId = randomUUID();
            } while (messageIds.has(chatId));
            messageIds.add(chatId);
            copy.message.push({ chatId, role: row.role, data: row.data, time: exchange.time });
        }
        copy.GLGlobalVariables = {
            ...copy.GLGlobalVariables,
            ...oocToggleValues(chat.oocToggles, scope.db.oocToggles),
        };
        replaceScopeChat(scope, copy);
        scope.detached = true;
    }

    const rerollMessageId = job.kind === "reroll" ? job.context.rerollMessageId : undefined;
    let firstRound = true;
    // Whether a `presetChain` pick is the job's prompt preset (the memory task input says so).
    const fromChain = !!chain && "scope" in chain;
    let last: { messageId: string } | null = null;
    /** The memory task of the last completed round (its memory step's input), or none. */
    let memoryTask: MemoryTaskHandOff | undefined;
    let memoryVectorWarm: MemoryTaskBase | undefined;
    /** Every reply the job wrote (an auto-continue extends one; a resend adds one). */
    const replyIds = new Set<string>();
    // Appending the next reply prunes older stored checkpoints; keep their baselines for this job's tail.
    const replyBaselines = new Map<string, ScriptstateSnapshot | undefined>();
    let stopped = false;
    // The initial send and each auto-continue or trigger resend use the job's picked preset.
    let round: { continueSend: boolean; continueMessageId?: string; usedContinueTokens: number } = {
        continueSend: job.kind === "continue",
        usedContinueTokens: 0,
    };
    for (;;) {
        const result = await runSpeaker({
            job,
            deps,
            state,
            scope,
            owner: sendOwner,
            chatAdditonalTokens: caculatedChatTokens,
            continueSend: round.continueSend,
            sentUserMessageId,
            rerollMessageId: firstRound ? rerollMessageId : undefined,
            // Only the job's first assembly: a later round follows a reply that exists.
            stopOverLoreBudget: firstRound && INPUT_KINDS.has(job.kind) && job.context.stopOverLoreBudget === true,
            ...(round.continueMessageId ? { continueMessageId: round.continueMessageId } : {}),
            usedContinueTokens: round.usedContinueTokens,
            fromChain,
            onSetup,
            writeOwn,
            replyBaselines,
        });
        firstRound = false;
        if (result.type === "preview") {
            flushChatMetadata(job);
            return { type: "preview", result: result.result };
        }
        if (result.type === "stop") {
            if (result.messageId) {
                last = { messageId: result.messageId };
                replyIds.add(result.messageId);
            }
            stopped = true;
            break;
        }
        if (result.type === "removed") {
            // The reply is gone: nothing of this turn to continue. Its round completed: its memory
            // input stands.
            memoryTask = result.memoryTask;
            memoryVectorWarm = result.memoryVectorWarm ?? memoryVectorWarm;
            break;
        }
        replyIds.add(result.messageId);
        memoryTask = result.memoryTask;
        memoryVectorWarm = result.memoryVectorWarm ?? memoryVectorWarm;
        // The reply of the last round is the one the job reports.
        last = {
            messageId: result.messageId,
        };
        if (preview || !result.next) {
            break;
        }
        state.rounds.count += 1;
        round =
            result.next.type === "continue"
                ? {
                      continueSend: true,
                      continueMessageId: result.messageId,
                      usedContinueTokens: result.next.usedContinueTokens,
                  }
                : { continueSend: false, usedContinueTokens: 0 };
    }
    // A reply an output trigger removed afterwards is not reported.
    refreshChat(store, scope);
    if (last && !scopeChat(scope)?.message.some((message) => message.chatId === last!.messageId)) {
        last = null;
    }
    flushChatMetadata(job);
    handOffTranslations(job, deps, [...replyIds, ...(sentUserMessageId ? [sentUserMessageId] : [])]);
    handOffMemory(job, deps, memoryTask, memoryVectorWarm);
    return {
        type: "reply",
        revision: store.chatRevision(characterId, chatId),
        ...(last ? { messageId: last.messageId } : {}),
        ...(stopped ? { stopped: true as const } : {}),
        ...(state.skippedHooks.length > 0 ? { skipped: [...state.skippedHooks] } : {}),
        ...(state.missedHooks.length > 0 ? { missed: [...state.missedHooks] } : {}),
    };
}

/**
 * Automatic translation of a send's messages: after the final writes (each released its message's
 * lock) and before `done`, the messages go to the translation runner, which decides from the chat's
 * settings whether to translate them and runs detached from the job (the next send is not blocked).
 * The replies come first, so a runner near capacity takes them before the user message. The tab gets
 * a `translating` notice for the ones handed over and follows them. An aborted job hands over nothing
 * (its partial reply is not translated).
 */
function handOffTranslations(job: RunningJob, deps: GenerationRunnerDeps, messageIds: string[]) {
    if (!deps.translations || job.signal.aborted || messageIds.length === 0) {
        return;
    }
    const { characterId, chatId, presetId, modelPresetId, personaId } = job.context;
    if (!presetId || !modelPresetId || !personaId) {
        return;
    }
    let handed: string[];
    try {
        handed = deps.translations.handOff({ characterId, chatId, presetId, modelPresetId, personaId }, messageIds);
    } catch (error) {
        // A translation never fails the send it follows.
        console.error("[translate] hand-off failed:", error instanceof Error ? error.name : typeof error);
        return;
    }
    if (handed.length > 0) {
        job.channel.notice({ kind: "translating", payload: { chaId: characterId, chatId, messageIds: handed } });
    }
}

/**
 * The chat's background memory: after the final writes and before `done`, the last completed speaker
 * or round's memory input goes to the memory task service when work is due (HypaV3's summaries, a
 * Structured Memory window) or a manual start waits for it (`pendingManual`). Nothing without a
 * service, for an aborted or non-input job, or when the input's epoch or source generation is no
 * longer the chat's (a whole-chat replace, a trash, or a delete of the chat or its owner since the
 * history was read): the next send's input is used. Deferred record vectors use a separate, optional
 * cache-only request under those same freshness checks, even when no writer window is due. Never fails the send.
 */
function handOffMemory(
    job: RunningJob,
    deps: GenerationRunnerDeps,
    memoryTask: MemoryTaskHandOff | undefined,
    memoryVectorWarm: MemoryTaskBase | undefined,
) {
    const tasks = deps.memoryTasks;
    if (!tasks || job.signal.aborted || !INPUT_KINDS.has(job.kind)) return;
    const current = (input: MemoryTaskBase) =>
        deps.store.epoch() === input.epoch &&
        deps.store.chatSourceGeneration(input.chatRef.chaId, input.chatRef.chatId) === input.sourceGeneration;
    try {
        if (
            memoryTask &&
            current(memoryTask.input) &&
            (memoryTask.due || tasks.pendingManual(memoryTask.input.chatRef))
        ) {
            const { input } = memoryTask;
            tasks.handOff(input.kind === "structuredMemory" ? input : { ...input, sources: input.sources() }, {
                transfer: true,
            });
        }
    } catch (error) {
        // Memory never fails the send it follows.
        console.error("[memory] hand-off failed:", error instanceof Error ? error.name : typeof error);
    }
    try {
        if (memoryVectorWarm && current(memoryVectorWarm)) tasks.warmVectors?.(memoryVectorWarm);
    } catch (error) {
        console.warn("[memory] vector warming hand-off failed");
    }
}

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

function chatMessageOverhead(scope: JobScope): number {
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

type SpeakerResult =
    | {
          type: "reply";
          messageId: string;
          /** The round's memory task input (only with a memory task service and an input job). */
          memoryTask?: MemoryTaskHandOff;
          memoryVectorWarm?: MemoryTaskBase;
          /**
           * The next round of this speaker: a continue of this reply (auto-continue, with the tokens
           * counted so far), or a fresh send (a trigger's `sendAIprompt`). None: the reply is done.
           */
          next?: { type: "continue"; usedContinueTokens: number } | { type: "resend" };
      }
    | { type: "preview"; result: unknown }
    /** The output trigger removed the reply: this speaker's turn ends with the removal. */
    | { type: "removed"; memoryTask?: MemoryTaskHandOff; memoryVectorWarm?: MemoryTaskBase }
    /** The send ended for this speaker (an error shown, stopped by a trigger, nothing to continue). */
    | { type: "stop"; messageId?: string };

async function runSpeaker(arg: {
    job: RunningJob;
    deps: GenerationRunnerDeps;
    state: JobRunState;
    scope: JobScope;
    owner: character;
    chatAdditonalTokens: number;
    continueSend: boolean;
    sentUserMessageId: string | null;
    /** Only the first round regenerates this carrier. */
    rerollMessageId?: string;
    /** Whether this round's assembly ends the send when the lore budget leaves a required entry out. */
    stopOverLoreBudget: boolean;
    /** The message a continue extends: the reply of the round before (auto-continue), else the job's. */
    continueMessageId?: string;
    /** `usedContinueTokens`: the tokens of the replies this auto-continue chain produced so far. */
    usedContinueTokens: number;
    /** Whether the job's prompt preset is a `presetChain` pick. */
    fromChain: boolean;
    /** Per-reply baselines for the current job, before the append cleanup discards older checkpoints. */
    replyBaselines: Map<string, ScriptstateSnapshot | undefined>;
    onSetup: (setup: RunSetup) => void;
    writeOwn: (
        ops: ChatOp[],
        covers?: { messageId: string; generationId: string; seq: number; raw?: true }[],
        options?: { rerollAttempt?: RerollAttemptWrite; metadataFlushed?: boolean },
    ) => CheckpointOutcome[];
}): Promise<SpeakerResult> {
    const { job, deps, state, scope, owner, writeOwn } = arg;
    const ooc = job.kind === "preview" && job.context.oocExchangeId !== undefined;
    const { store, kinds } = deps;
    // Every speaker and every round of one starts over: its setup, then assembly, request, tail.
    state.stage = "setup";
    reportStage(job, "preparing");
    const { characterId, chatId } = job.context;
    const db = scope.db;

    const chatRef = { chaId: characterId, chatId };
    const generationId = randomUUID();
    let generation: Generation | null = null;
    let continuingStream = false;
    let generationInfo: MessageGenerationInfo | undefined;
    // Set once an answer is kept, again when the tail finishes timing, and kept for a retry of the final write.
    let finalGenerationInfo: MessageGenerationInfo | undefined;
    /** What a continued reply had cost before this round. */
    let held: GenerationFigures = {};
    /** Every request sent for this reply. A dropped or failed answer was paid too. */
    const requests: JobRequestInfo[] = [];
    /** What the reply has cost so far. Writes set this sum and never add to a stored one, so a retry counts once. */
    const figures = () =>
        sumFigures([held, ...requests.map(({ usage, cost }) => ({ usage: usage?.(), cost: cost?.() }))]);
    let memoryTask: MemoryTaskHandOff | undefined;
    let memoryVectorWarm: MemoryTaskBase | undefined;
    const reroll = arg.rerollMessageId;
    let originalReply: Message | undefined;
    let previousCandidate: MessageCandidate | undefined;
    let newCandidateId: string | undefined;
    let before: ScriptstateSnapshot | undefined;
    let failed = false;
    let noReply = false;
    /** Set while the stored reply shows image placeholders: its text with the images made so far. */
    let partialImages: (() => string) | undefined;
    let samples: string[] = [];
    const candidateId = () => randomUUID().replaceAll("-", "");
    const notice = (code: CandidateNoticeCode) => {
        // Sends and previews skip oversized checkpoints silently; only this round can lose a reroll restore.
        if (code === "scriptstateCheckpointSkipped" && !reroll) return;
        candidateNotice(job, code);
    };
    const chatNow = (): Chat | undefined => {
        refreshChat(store, scope);
        return scopeChat(scope);
    };
    const historyNow = () => {
        refreshChat(store, scope);
        return scopeHistoryChat(scope);
    };
    /**
     * The newest streamed chunk covered by a checkpoint. Every later generation write claims it,
     * or the tab would put its streamed text over the processed one.
     */
    let coverSeq: number | undefined;
    const cover = () =>
        generation && coverSeq !== undefined
            ? [{ messageId: generation.messageId, generationId: generation.generationId, seq: coverSeq }]
            : undefined;
    const owned: OwnedGeneration = {
        reroll: !!reroll,
        get messageId() {
            return generation?.messageId ?? "";
        },
        next(): MessageGeneration {
            generation!.seq += 1;
            return { id: generation!.generationId, seq: generation!.seq };
        },
        covers: () =>
            generation && coverSeq !== undefined ? { generationId: generation.generationId, seq: coverSeq } : undefined,
    };

    const currentChar = owner;
    const setup = createRunSetup(job, deps, state, scope, {
        runCharacterId: currentChar.chaId,
        engineCharacterId: characterId,
    });
    arg.onSetup(setup);
    const { bindings, nativeCtx } = setup;
    const { services, evaluator } = bindings;
    /** The speaker as stored now: a trigger that adds to a card field starts from the text saved last. */
    const storedSpeaker = () => {
        services.refresh();
        return findCharacter(scope, currentChar.chaId) ?? currentChar;
    };

    // Holds and the push queue keep this object until delivery serializes it. A synchronous final
    // write can stamp it first. Delivery during an awaited tail callback gets no revision, so the
    // page cannot mistake an intermediate copy for the finished reply.
    let completion: CompletionNotification | undefined;
    /**
     * The completion notification: the tab's notice and Web Push, both naming the job's chat and its
     * owner. A requested hold delays only
     * Web Push; an aborted runner cannot place a hold after the registry forced its job to end.
     * A failure here never changes the reply.
     */
    function notifyCompletion() {
        try {
            const notification = completionNotification({
                name: owner.name,
                customMessage: owner.customNotificationMessage,
                language: db.language,
                chaId: characterId,
                chatId,
            });
            services.notice({
                kind: "notification",
                payload: {
                    chaId: characterId,
                    chatId,
                    title: notification.title,
                    body: notification.body,
                    url: notification.url,
                    tag: notification.tag,
                },
            });
            completion = notification;
            if (job.context.completionHoldMs !== undefined && deps.completionHolds && !job.signal.aborted) {
                deps.completionHolds.hold(job.id, notification, job.context.completionHoldMs);
            } else {
                deps.push?.send(notification, { jobId: job.id }).catch((error) => console.error("[Push]", error));
            }
        } catch (error) {
            console.error("[Push] The completion notification failed", error);
        }
    }

    /**
     * `throwError`: into the chat with `inlayErrorResponse` (the locked reply, last row or a new message), else the
     * job's error, with `failure` (a failed request's id and provider code). A preview writes no message.
     */
    function throwError(error: string, failure?: GenerationFailure, status = 500): SpeakerResult {
        if (!db.inlayErrorResponse || job.kind === "preview" || job.kind === "previewPrompt") {
            throw new SendError(error, failure, status);
        }
        const chat = chatNow();
        if (!chat) {
            throw new SendError(error, failure, status);
        }
        const lastMessage =
            (reroll || arg.continueSend) && generation && !generation.final
                ? chat.message.find((message) => message.chatId === generation!.messageId)
                : chat.message[chat.message.length - 1];
        const suffix = `\n\`\`\`risuerror\n${error}\n\`\`\``;
        if (lastMessage?.role === "char") {
            const mine = generation && !generation.final && generation.messageId === lastMessage.chatId;
            if (mine) {
                writeOwn(
                    [
                        {
                            op: "setText",
                            id: lastMessage.chatId!,
                            text: lastMessage.data + suffix,
                            generation: owned.next(),
                        },
                    ],
                    cover(),
                );
            } else if (deps.lock.holder(characterId, chatId, lastMessage.chatId!) === null) {
                // The reply that shows the error also holds what the failed requests had cost.
                const row = { ...lastMessage };
                addDiscarded(row, [figures()]);
                const set = { data: lastMessage.data + suffix, ...(row.discarded && { discarded: row.discarded }) };
                writeOwn([{ op: "patchMessage", id: lastMessage.chatId!, set, unset: [] }]);
            }
            return { type: "stop", ...(reroll && generation ? { messageId: generation.messageId } : {}) };
        }
        const message: Message = {
            role: "char",
            data: `\`\`\`risuerror\n${error}\n\`\`\``,
            time: Date.now(),
            // The id its requests were recorded for, so the overview's rows find their message.
            chatId: generation ? randomUUID() : generationId,
        };
        if (currentChar?.chaId) {
            message.saying = currentChar.chaId;
        }
        if (generationInfo) {
            // A typed message that is being continued is still open: its final write takes the figures.
            message.generationInfo = { ...generationInfo, ...(generation ? {} : figures()) };
        }
        writeOwn([{ op: "append", messages: [message], anchor: { end: true } }]);
        return { type: "stop" };
    }

    /**
     * `AssemblyHost.memoryTrim.confirm`: none for a preview (it trims as before); "memory" when the user
     * turned memory on in this job or the chat's switch now resolves on; the user's answer when this job
     * already asked; "trim" while this chat's acknowledgement matches the owner's legacy count
     * (turning this chat on removes its acknowledgement); otherwise the owner's tab
     * is asked. Both memory fields follow the stored head even when the chat pins a card version.
     */
    async function confirmMemoryTrim(): Promise<"memory" | "trim"> {
        if (state.memoryTrim === "memory") {
            return state.memoryTrim;
        }
        if (!INPUT_KINDS.has(job.kind)) {
            return "trim";
        }
        const charactersKind = kinds.get(RESOURCE_KIND.characters);
        if (!charactersKind) {
            throw new Error(`Unknown resource kind ${RESOURCE_KIND.characters}`);
        }
        const readOwner = () => {
            const revision = store.revisionOf(charactersKind, characterId);
            if (revision === null) return undefined;
            if (scope.characterRevisions?.get(characterId) === revision) {
                const projected = db.characters.find((entry) => entry?.chaId === characterId);
                if (projected) return projected;
            }
            return store.get(charactersKind, characterId)?.data as (character | groupChat) | undefined;
        };
        const owner = readOwner();
        const chat = chatNow();
        if (chatMemoryEnabled(chat, owner, db)) {
            state.memoryTrim = "memory";
            return state.memoryTrim;
        }
        if (state.memoryTrim === "trim" || chat?.memoryTrimAck === supaMemoryOnCount(owner)) {
            return "trim";
        }
        const answer = await services.ask({ kind: "memoryTrim", payload: {} }, nativeCtx);
        setup.check();
        if (typeof answer !== "string" || !MEMORY_TRIM_CHOICES.includes(answer as MemoryTrimChoice)) {
            throw new SendError(`The memory question got no valid answer: ${String(answer)}`);
        }
        const choice = answer as MemoryTrimChoice;
        if (choice === "memory") {
            services.writeChat(
                (chat) => [
                    {
                        op: "meta",
                        set: { memoryEnabled: true },
                        ...(Object.hasOwn(chat, "memoryTrimAck") ? { unset: ["memoryTrimAck"] } : {}),
                    },
                ],
                nativeCtx,
            );
            state.memoryTrim = "memory";
            return state.memoryTrim;
        }
        if (choice === "ignore") {
            services.writeChat((chat) => {
                const count = supaMemoryOnCount(readOwner());
                return chat.memoryTrimAck === count ? null : [{ op: "meta", set: { memoryTrimAck: count } }];
            }, nativeCtx);
        }
        state.memoryTrim = "trim";
        return state.memoryTrim;
    }

    /**
     * `AssemblyMemoryJob.confirmGap`: the job's one `memoryGap` question. An earlier answer serves the
     * job (`generate` again; `continue` and a stop select only); none without a memory task service
     * or for a job that is not an input; none while the chat's task is queued or running (not
     * recorded: a later speaker may ask). A dismissed (`null`), timed-out, or disconnected question
     * continues; any other answer ends the send with `SendError`; an abort propagates.
     */
    async function confirmMemoryGap(payload: { gapTokens: number; plannedCalls: number }): Promise<MemoryGapChoice> {
        if (state.memoryGap === "generate") {
            return "generate";
        }
        const tasks = deps.memoryTasks;
        if (state.memoryGap || !tasks || !INPUT_KINDS.has(job.kind)) {
            return "continue";
        }
        const status = tasks.status(chatRef);
        if (status?.state === "queued" || status?.state === "running") {
            return "continue";
        }
        const lastTaskError = status?.state === "failed" ? status.error : undefined;
        const result = await bindings.askOptional(
            { kind: "memoryGap", payload: { ...payload, ...(lastTaskError ? { lastTaskError } : {}) } },
            nativeCtx,
        );
        setup.check();
        let choice: MemoryGapChoice = "continue";
        if (result.outcome === "answered" && result.value !== null) {
            if (typeof result.value !== "string" || !MEMORY_GAP_CHOICES.includes(result.value as MemoryGapChoice)) {
                throw new SendError(`The memory gap question got no valid answer: ${String(result.value)}`);
            }
            choice = result.value as MemoryGapChoice;
        }
        state.memoryGap = choice;
        return choice;
    }

    /**
     * Finalize from the stored row after the metadata flush. A reroll rollback restores the previous
     * candidate in this same final write, while the store restores its translation and attempt-owned variables.
     * Closure is remembered only after admission succeeds, so a failed write can still recover.
     */
    const finalize = (text?: string, covers: number | undefined = coverSeq) => {
        if (!generation || generation.final) return;
        let flushError: unknown;
        try {
            flushChatMetadata(job);
        } catch (error) {
            if (!reroll) throw error;
            failed = true;
            flushError = error;
        }
        refreshChat(store, scope);
        const chat = scopeChat(scope);
        const stored = chat?.message.find((message) => message.chatId === generation!.messageId);
        if (!stored || !chat) {
            generation.final = true;
            return;
        }
        const { generationInfo: written, ...row } = stored;
        const info: MessageGenerationInfo = { ...(finalGenerationInfo ?? written), ...figures() };
        // Until assembly ends, a reroll's row still holds the metadata of the version it replaces, which counts itself.
        if (originalReply && !generationInfo)
            for (const key of ["usage", "cost", "requestId"] as const) delete info[key];
        let message: Message = structuredClone({
            ...row,
            data: text ?? partialImages?.() ?? stored.data,
            ...(Object.keys(info).length > 0 ? { generationInfo: info } : {}),
        });
        if (continuingStream) message.time = Date.now();
        const rollback = !!previousCandidate && (failed || noReply || job.signal.aborted || message.data.length === 0);
        if (rollback) {
            message = structuredClone(originalReply!);
            // Nothing of the attempt is kept, but it was paid for.
            addDiscarded(message, [figures()]);
        } else {
            const after = structuredClone(chat.scriptstate ?? null);
            if (!arg.replyBaselines.has(generation.messageId)) arg.replyBaselines.set(generation.messageId, before);
            const firstReply = chat.message
                .slice(rerollTurnStart(chat.message))
                .find((reply) => arg.replyBaselines.has(reply.chatId!));
            const turnBefore = firstReply ? arg.replyBaselines.get(firstReply.chatId!) : before;
            if (turnBefore !== undefined && isScriptstateSnapshot(after))
                message.scriptstateCheckpoint = { before: turnBefore, after };
            else {
                message = withoutCandidateCheckpoints(message);
                if (before !== undefined) notice("scriptstateCheckpointSkipped");
            }
            if (originalReply && previousCandidate && newCandidateId) {
                const previous = withCandidate(originalReply);
                message.candidates = [
                    ...(previous.candidates ?? [previousCandidate]),
                    candidateOf(message, newCandidateId),
                ];
                message.selected = message.candidates.length - 1;
            } else message = withCandidate(message);
            if (samples.length > 0) {
                message.candidates = [
                    ...(message.candidates ?? [candidateOf(message, candidateId())]),
                    ...samples.map((data) => ({ id: candidateId(), data })),
                ];
                message.selected ??= 0;
            }
        }
        if (!isLatestReply(chat, generation.messageId)) message = withoutCandidateCheckpoints(message);
        if (!rollback) message = trimCandidates(message, notice);
        generation.seq += 1;
        const gen = { id: generation.generationId, seq: generation.seq, final: true };
        const outcomes = writeOwn(
            [{ op: "setMessage", message, generation: gen }],
            covers !== undefined
                ? [{ messageId: generation.messageId, generationId: generation.generationId, seq: covers }]
                : undefined,
            {
                metadataFlushed: true,
                ...(rollback
                    ? {
                          rerollAttempt: {
                              characterId,
                              chatId,
                              messageId: generation.messageId,
                              generationId: generation.generationId,
                              action: "rollback",
                          } as const,
                      }
                    : {}),
            },
        );
        if (outcomes.at(-1) === "ignored") {
            throw new GenerationRunnerError(409, "The reply was closed by another write before it was finished", {
                stage: "persist",
            });
        }
        generation.final = true;
        if (flushError !== undefined) throw flushError;
        if (completion) stampCompletionRevision(completion, scope.chatRevision);
    };

    try {
        flushChatMetadata(job);
        const initialChat = chatNow();
        const snapshot = structuredClone(initialChat?.scriptstate ?? null);
        // Use the same turn for a Continue's variable baseline and its generation lock. A later
        // round names its own reply, and a typed Continue extends the job's input.
        const initialTarget = reroll
            ? initialChat?.message.find((message) => message.chatId === reroll)
            : arg.continueSend && initialChat
              ? continueTurn(
                    initialChat.message,
                    arg.continueMessageId ?? job.context.continueMessageId ?? arg.sentUserMessageId ?? undefined,
                )
              : undefined;
        // Null is a real baseline, so preserve an explicitly absent variable map.
        const keptBaseline = initialTarget?.scriptstateCheckpoint
            ? initialTarget.scriptstateCheckpoint.before
            : snapshot;
        if (isScriptstateSnapshot(keptBaseline)) before = structuredClone(keptBaseline);
        else notice("scriptstateCheckpointSkipped");
        if (reroll) {
            if (
                !initialChat ||
                !initialTarget ||
                !isRerollCarrier(initialChat, reroll) ||
                deps.lock.holder(characterId, chatId, reroll) !== null
            ) {
                throw new GenerationRunnerError(409, "The reply is no longer the newest reply or is being generated");
            }
            originalReply = structuredClone(initialTarget);
            previousCandidate = candidateOf(
                initialTarget,
                initialTarget.candidates?.[initialTarget.selected ?? 0].id ?? candidateId(),
            );
            newCandidateId = candidateId();
            // Candidate eviction belongs to commit. The original row also lives in the
            // durable attempt journal, independently of candidate-list size limits.
            const begin: Message = { ...initialTarget, data: "" };
            if (before !== undefined) begin.scriptstateCheckpoint = { before };
            else delete begin.scriptstateCheckpoint;
            const set: Extract<ChatOp, { op: "patchMessage" }>["set"] = { data: "" };
            const unset: NonNullable<Extract<ChatOp, { op: "patchMessage" }>["unset"]> = [];
            if (begin.scriptstateCheckpoint) set.scriptstateCheckpoint = begin.scriptstateCheckpoint;
            else unset.push("scriptstateCheckpoint");
            const ops: ChatOp[] = [
                { op: "patchMessage", id: reroll, set, unset },
                { op: "setTranslation", id: reroll, translation: null },
            ];
            const checkpoint = initialTarget.scriptstateCheckpoint;
            if (before !== undefined && checkpoint?.after !== undefined) {
                const restore = scriptstateRestorePatch(before, checkpoint.after, initialChat.scriptstate);
                if (Object.keys(restore.merge).length || restore.mergeUnset.length)
                    ops.push({
                        op: "meta",
                        merge: { scriptstate: restore.merge },
                        mergeUnset: { scriptstate: restore.mergeUnset },
                    });
            }
            ops.push({ op: "begin", id: reroll, generationId });
            writeOwn(ops, undefined, {
                rerollAttempt: { characterId, chatId, messageId: reroll, generationId, action: "begin" },
            });
            generation = { messageId: reroll, generationId, seq: 0, final: false };
            scope.rerollHistoryMessageId = reroll;
            job.emit({
                type: "accepted",
                jobId: job.id,
                messageId: reroll,
                generationId,
                revision: scope.chatRevision,
                text: "",
            });
        }
        // A continue locks the message it extends before anything else (the client's `startGeneration`).
        if (arg.continueSend && !(job.kind === "preview" || job.kind === "previewPrompt")) {
            if (!initialTarget?.chatId) {
                return { type: "stop" };
            }
            const continueMessageId = initialTarget.chatId;
            // An explicit Continue can extend a user row only when its own input stage supplied it.
            if (
                initialTarget.role === "user" &&
                arg.continueMessageId === undefined &&
                continueMessageId !== arg.sentUserMessageId
            ) {
                return { type: "stop" };
            }
            setup.check();
            held = sumFigures([initialTarget.generationInfo]);
            writeOwn([{ op: "begin", id: continueMessageId, generationId }]);
            generation = { messageId: continueMessageId, generationId, seq: 0, final: false };
            job.emit({
                type: "accepted",
                jobId: job.id,
                messageId: continueMessageId,
                generationId,
                revision: scope.chatRevision,
                text: initialTarget.data,
            });
        }

        const requestDb = scope.request.db;
        const scripts = createScriptProcessor({
            job,
            setup,
            scriptWorkers: deps.scriptWorkers,
            sharedCache: deps.sharedScriptCache,
            lock: deps.lock,
            cache: state.scriptCache,
            assetMatches: state.assetMatches,
            showEmotion: (chaId, name, image) => showEmotion(job, state, chaId, name, image),
            skipped: state.skippedHooks,
        });
        /** `runCurrentChatFunction`: every message through CBS with variables, the changed ones written. */
        const runCurrentChatFunction = () => {
            const chat = historyNow();
            if (!chat) {
                return;
            }
            for (const message of chat.message) {
                const data = evaluator.risuChatParser(message.data, {
                    chatRef,
                    chara: currentChar,
                    runVar: true,
                    forStorage: true,
                });
                if (data === message.data) {
                    continue;
                }
                const id = message.chatId!;
                if (generation && !generation.final && generation.messageId === id) {
                    setup.check();
                    writeOwn([{ op: "setText", id, text: data, generation: owned.next() }], cover());
                } else {
                    services.writeChat(
                        (current) =>
                            current.message.some((entry) => entry.chatId === id)
                                ? [{ op: "setText", id, text: data }]
                                : null,
                        nativeCtx,
                    );
                }
            }
        };
        const stageTimings = { stage1Duration: 0, stage2Duration: 0 };
        // The memory algorithms' services of this run (`memory-on-server`): the job's settings, its
        // own requests and embeddings, its chat's CBS, and its abort.
        // Memory algorithms can replace an error's text; keep a refusal until its failure is recovered.
        const localModelOutcome = { refusal: null as ReturnType<typeof localModelRefusal> };
        const recoverLocalModelFailure = () => {
            localModelOutcome.refusal = null;
        };
        async function trackLocalModel<T>(call: () => Promise<T>): Promise<T> {
            try {
                const result = await call();
                recoverLocalModelFailure();
                return result;
            } catch (error) {
                localModelOutcome.refusal = localModelRefusal(error);
                throw error;
            }
        }
        const embeddingEnv = services.embeddings(nativeCtx);
        // Environments are per round; the RunningJob identity spans all rounds.
        shareRecordEmbeddingAllowance(embeddingEnv, job);
        const embeddingTransformers = embeddingEnv.transformers;
        embeddingEnv.transformers = {
            ...embeddingTransformers,
            runEmbedding: (...args) => trackLocalModel(() => embeddingTransformers.runEmbedding(...args)),
        };
        let memoryProgressOpen = false;
        const memory = createJobMemoryHost({
            deps,
            setup,
            chatRef,
            embeddingEnv,
            recoverLocalModelFailure,
            onProgress: (open) => {
                memoryProgressOpen = open;
            },
        });
        // What a memory task of either kind takes from this job.
        const memoryTaskBase = (sourceGeneration: number): MemoryTaskBase =>
            jobMemoryTaskBase({
                job,
                scope,
                sourceGeneration,
                speakerId: currentChar.chaId ?? null,
                fromChain: arg.fromChain,
                chatAdditionalTokens: arg.chatAdditonalTokens,
            });
        const preview = job.kind === "preview" || job.kind === "previewPrompt";
        const placementScope: PlacementScopeKey = {
            chaId: characterId,
            chatId,
            epoch: store.epoch(),
            settingsFingerprint: memorySettingsFingerprint(scope),
            modelKey: getGenerationModelString(db),
            useDynamicSlot: effectiveTemplateHasDynamicSlot(db, currentChar),
        };
        // The lore snapshot of this chat, model and greeting: entries with `@@is_greeting` belong to one
        // greeting, so two greetings never share a card.
        const loreScope: LoreSnapshotScope = {
            chaId: characterId,
            chatId,
            epoch: store.epoch(),
            modelKey: placementScope.modelKey,
            fmIndex: historyNow()?.fmIndex ?? -1,
        };
        const dynamicSection = deps.dynamicSections?.lease({
            ...loreScope,
            settingsFingerprint: placementScope.settingsFingerprint,
        });
        // The lore sources this send starts from, which its compaction candidate is built of.
        const dynamicSources = dynamicSection && !preview ? loreSourcesFingerprint(store, characterId) : undefined;
        // The placement states share one clock and the main connection's assumed cache lifetime,
        // counted from the reply request's start (`committedAt` below).
        const placementNow = Date.now();
        const cacheTtlMs = assumedCacheTtlMs(requestDb);
        // The memory steps' side of the job: its kind, the task service, the gap question, the writer
        // lease, the `memoryProgress` runs, the chat's sources, and Structured Memory's records and gap run.
        const memoryJob: AssemblyMemoryJob = {
            vectorInput: memoryTaskBase,
            preview,
            input: INPUT_KINDS.has(job.kind),
            tasks: !!deps.memoryTasks,
            sourceGeneration: () => scope.chatSourceGeneration,
            readSource: () => {
                const chat = historyNow();
                if (!chat) {
                    return null;
                }
                // The greeting of the chat's effective character as stored now (a projection may be
                // older): the card the chat is pinned to, or its owner's current one. A pin whose
                // snapshot is gone has no greeting to read, like an owner that is gone.
                const stored = resolveEffectiveCharacter(store, kinds, characterId, chat)?.character;
                if (!stored || stored.type === "group") {
                    return null;
                }
                return {
                    messages: chat.message,
                    fmIndex: chat.fmIndex,
                    greeting: chat.firstMessageDisabled ? undefined : greetingText(stored, chat.fmIndex),
                };
            },
            // After a stop the job's later steps select only, whatever would block them now.
            blockingReason: () => (state.memoryGap === "stopped" ? null : jobMemoryBlockingReason(scope)),
            confirmGap: confirmMemoryGap,
            markStopped: () => {
                state.memoryGap = "stopped";
            },
            acquireWriter: () => acquireJobWriter(job, deps, setup),
            openRun: (phase, reason) => openJobMemoryRun(job, setup, phase, reason),
            taskInput: (part) => (deps.memoryTasks ? { ...part, ...memoryTaskBase(part.sourceGeneration) } : null),
            structuredMemory: {
                records: () => readMemoryRecords(store, characterId, chatId),
                taskInput: (sourceGeneration, confirmedBefore) =>
                    deps.memoryTasks
                        ? { ...memoryTaskBase(sourceGeneration), kind: "structuredMemory", confirmedBefore }
                        : null,
                recordGap: async (input) => {
                    if (state.memoryGapRecorded) {
                        return null;
                    }
                    state.memoryGapRecorded = true;
                    return recordGapInJob(job, deps, setup, memory, input);
                },
                placement: {
                    previous: !preview && !ooc ? deps.memoryPlacement?.get(placementScope) : undefined,
                    policy: { estimatedCacheTtlMs: cacheTtlMs },
                    now: placementNow,
                },
            },
        };
        state.stage = "assembly";
        let toolSet: JobToolSet | null | undefined;
        let toolListFailure: Error | undefined;
        const toolSchemaTokens = async () => {
            try {
                toolSet = await bindings.listTools(nativeCtx);
            } catch (error) {
                // Fatal/abort outcomes keep the job's fence; an ordinary list failure uses the
                // same request-stage failure path as listing inside services.request, without retry.
                setup.check();
                toolListFailure = new Error(`MCP: ${error instanceof Error ? error.message : String(error)}`);
                throw toolListFailure;
            }
            setup.check();
            const text = serializeToolSchemas(resolveJobRequestModel(requestDb, "model"), toolSet?.descriptors ?? []);
            return text === null ? 0 : deps.tokens.count(text, tokenScopeFor(requestDb), nativeCtx.signal);
        };
        // The reply request is a "model" request: the request layer inserts these rules' messages
        // into it after assembly, from the settings the request is sent with. A preview reports
        // them too, since reading the rules needs no network.
        const interceptions = interceptionMessages(requestDb.requestInterceptions, "model");
        const insertedMessages = [...interceptions.start, ...interceptions.end];
        const inlayImages = deps.inlayImages ?? createInlayImageCache(deps.savePath);
        let assetModules: ReturnType<typeof jobModules> = [];
        let moduleAssets: readonly (readonly [string, string, string])[] = [];
        const assembled: AssembledPrompt | null = await assemblePrompt(
            {
                db,
                owner,
                speaker: currentChar,
                chatRef,
                parse: (text, parseArg) => evaluator.risuChatParser(text, { chatRef, ...parseArg }),
                chat: () => historyNow() ?? services.liveChat(),
                durableChat: chatNow,
                findCharacter: (id) => findCharacter(scope, id) ?? { name: "Unknown Character" },
                userName: () => scope.effectivePersona.name,
                personaPrompt: () => scope.effectivePersona.personaPrompt,
                activateLore: (options) =>
                    options ? services.activateLore(nativeCtx, options) : services.activateLore(nativeCtx),
                scripts,
                runStartTrigger: async () => {
                    if (ooc) {
                        return null;
                    }
                    const result = await setup.runOnCopy(
                        storedSpeaker(),
                        "start",
                        {},
                        generation ? { generation: owned } : {},
                    );
                    noReply ||= !!result?.noReply;
                    return result;
                },
                runEditRequest: (formated) => scripts.editRequest(currentChar, formated),
                readInlay: (id, caption) =>
                    bindings.readInlay(id, (asset, mime) => inlayImages.read(asset, mime, caption)),
                readAsset: async (path) => (await inlayImages.read(path, "image/png"))?.data ?? null,
                moduleAssets: () => {
                    const active = jobModules(scope);
                    if (
                        active.length !== assetModules.length ||
                        active.some((module, i) => module !== assetModules[i])
                    ) {
                        assetModules = active;
                        moduleAssets = active.flatMap((module) => module.assets ?? []);
                    }
                    return moduleAssets;
                },
                moduleToggles: () => {
                    let toggles = "";
                    for (const module of jobModules(scope)) {
                        if (module?.customModuleToggle) {
                            toggles += "\n" + module.customModuleToggle + "\n";
                        }
                    }
                    return toggles;
                },
                runCurrentChatFunction,
                setLastMemory: (memo) => {
                    services.writeChat((chat) => {
                        if (chat.lastMemory === memo) {
                            return null;
                        }
                        return memo !== undefined
                            ? [{ op: "meta", set: { lastMemory: memo } }]
                            : [{ op: "meta", unset: ["lastMemory"] }];
                    }, nativeCtx);
                },
                memoryTrim: {
                    enabled: () => state.memoryTrim === "memory",
                    confirm: confirmMemoryTrim,
                },
                memory,
                writeMemory: (build) => {
                    services.writeChat((chat) => {
                        const fields = build(chat);
                        if (!fields) {
                            return null;
                        }
                        // A field without a value (no stored fallback either) is not written.
                        const set = Object.fromEntries(
                            Object.entries(fields).filter(([, value]) => value !== undefined),
                        );
                        return Object.keys(set).length > 0 ? [{ op: "meta", set }] : null;
                    }, nativeCtx);
                },
                endMemoryProgress: () => {
                    if (memoryProgressOpen) {
                        memoryProgressOpen = false;
                        services.notice({
                            kind: "progress",
                            payload: { open: false, miniMsg: "", msg: "", subMsg: "" },
                        });
                    }
                },
                stage: (stage) => {
                    if (stage === "preparing") {
                        recoverLocalModelFailure();
                    }
                    reportStage(job, stage);
                },
                captionImage: (dataUrl) =>
                    trackLocalModel(async () => {
                        setup.check();
                        try {
                            return await deps.transformers.runImageCaption(dataUrl, nativeCtx.signal);
                        } finally {
                            setup.check();
                        }
                    }),
                tokenizer: jobChatTokenCounter(deps, scope, arg.chatAdditonalTokens, nativeCtx.signal),
                ...(job.kind !== "preview" ? { toolSchemaTokens } : {}),
                insertedMessages,
                tokenScope: tokenizerIdentityKey(tokenScopeFor(requestDb)),
                getModelInfo: (model) =>
                    resolveModelInfo(model, {
                        enableCustomFlags: db.enableCustomFlags,
                        customFlags: db.customFlags,
                        customModels: db.customModels,
                        pluginModels: requestDb.pluginModels,
                    }),
                fence: () => setup.check(),
                memoryJob,
                // Every kind of job reads the snapshot, so a preview shows the card the next send would
                // carry and an OOC question can share the chat's cached prefix. Only a send commits one.
                lorePlacement: {
                    previous: deps.lorePlacement?.get(loreScope),
                    ttlMs: cacheTtlMs,
                    now: placementNow,
                },
                // Likewise read by every kind of job and committed by a send alone.
                dynamicSection: {
                    committed: dynamicSection?.committed,
                    compact: dynamicSection?.compact,
                    ...(dynamicSection?.manual ? { manual: dynamicSection.manual } : {}),
                    compactOnExpiry: dynamicSection?.onExpiry,
                    ttlMs: cacheTtlMs,
                    now: placementNow,
                    policy: (memoryEnabled) =>
                        mainDynamicCompactionPolicy(
                            requestDb,
                            chatDynamicCompactionPolicy(scopeChat(scope), memoryEnabled, db),
                        ),
                },
            },
            {
                chatAdditonalTokens: arg.chatAdditonalTokens,
                continue: arg.continueSend,
                ...(arg.continueSend && generation ? { continueMessageId: generation.messageId } : {}),
                generationId,
                stageTimings,
                ...(arg.stopOverLoreBudget ? { stopOverLoreBudget: true } : {}),
                ...(ooc ? { ooc: true } : {}),
            },
        ).catch((error: unknown) => {
            if (toolListFailure !== undefined && error === toolListFailure) {
                return null;
            }
            throw error;
        });
        setup.check();
        if (assembled === null) {
            return throwError(toolListFailure!.message, { stage: "request" });
        }
        if (assembled.type === "stopped") {
            return { type: "stop" };
        }
        const refusal = localModelOutcome.refusal;
        if (assembled.type === "error") {
            return throwError(refusal?.message ?? assembled.error, { stage: "assembly" }, refusal?.status);
        }
        if (assembled.type === "alert") {
            // The client's `alertError` and `return false`: the job's error, never an inlay error message.
            throw new SendError(
                refusal?.message ?? assembled.error,
                {
                    stage: "assembly",
                    ...(assembled.code !== undefined ? { code: assembled.code } : {}),
                    ...(assembled.lore !== undefined ? { lore: assembled.lore } : {}),
                },
                refusal?.status,
            );
        }
        const { formated, biases, promptInfo } = assembled;
        generationInfo = assembled.generationInfo;
        memoryTask = assembled.memoryTask;
        memoryVectorWarm = assembled.memoryVectorWarm;
        if (job.kind === "preview") {
            const result: GenerationPreviewResult = {
                messages: formated,
                context: generationInfo.context,
                ...(assembled.memoryBlock ? { memoryBlock: assembled.memoryBlock } : {}),
                ...(ooc ? { ooc: true } : {}),
            };
            return { type: "preview", result };
        }

        if (reroll && generation) {
            const stored = chatNow()?.message.find((message) => message.chatId === generation!.messageId);
            if (stored)
                writeOwn([
                    {
                        op: "setMessage",
                        message: { ...structuredClone(stored), generationInfo, promptInfo },
                        generation: owned.next(),
                    },
                ]);
        }
        // Request triggers and every tail reader see the stored carrier again.
        delete scope.rerollHistoryMessageId;
        const stage3Start = Date.now();
        state.stage = "request";
        if (job.kind !== "previewPrompt") {
            reportStage(job, "generating");
        }
        const replyModel = resolveJobRequestModel(requestDb, "model");
        const quiet =
            !requestDb.useStreaming &&
            requestDb.halfStreaming === true &&
            job.kind !== "previewPrompt" &&
            replyModel.kind === "resolved" &&
            replyModel.modelInfo.format !== LLMFormat.OobaLegacy;
        /**
         * One request for the reply. Its arguments are built on every call, since an adapter writes into them
         * (`bias`). `resent` marks the call that asks again for a reply whose quiet stream was rejected: the job's
         * retry count then rises as that request goes out. Each call records when its request starts: providers count
         * a cache's lifetime from there, so the placement commit uses it rather than the time the reply was read.
         */
        let replyRequestStartedAt = Date.now();
        const requestReply = (resent: boolean) => {
            replyRequestStartedAt = Date.now();
            return services.request(
                {
                    formated,
                    biasString: biases,
                    currentChar,
                    useStreaming: true,
                    ...(quiet ? { forceStreaming: true } : {}),
                    isGroupChat: false,
                    bias: {},
                    continue: arg.continueSend,
                    chatId: generationId,
                    chatRef,
                    imageResponse: db.outputImageModal,
                    previewBody: job.kind === "previewPrompt",
                    escape: owner.escapeOutput,
                    rememberToolUsage: db.rememberToolUsage,
                } as Parameters<typeof services.request>[0],
                "model",
                nativeCtx,
                "send",
                // The reply's message: a continue's own, else the one the reply is appended as.
                {
                    messageId: generation?.messageId ?? generationId,
                    requests,
                    ...(toolSet !== undefined ? { toolSet } : {}),
                    ...(resent ? { resent: true as const } : {}),
                },
            );
        };
        const prefixOf = (id: string) => scopeChat(scope)?.message.find((message) => message.chatId === id)?.data ?? "";
        /** The model assembly named: the reply's model when the answer that is kept names none. */
        const assembledModel = generationInfo.model;
        /**
         * The row the reply's streams are read into and the text it held before them (a continue's), both fixed
         * when the first stream arrives, so a later stream of the same reply uses the same id and prefix. A
         * continue's or a reroll's row exists already; a quiet new reply's row exists only once a read ends
         * (`openDeferredRow`).
         */
        let streamTarget: { messageId: string; prefix: string } | undefined;
        /**
         * A quiet new reply has no row while it streams, so no client shows an empty bubble: the row, its `begin`
         * lock, and its text are written in one append when the read ends, as the buffered path appends its reply.
         * No `accepted` follows, as on that path (it would also clear the output estimate the window shows).
         */
        let deferredRow = false;
        /**
         * Appends a quiet new reply's row with the read's text. A kept answer always has one; a stop, failure, or
         * rejection with no text writes none, as a buffered request that ends that way writes no reply. A chat
         * deleted during the read gets none.
         */
        const openDeferredRow = (text: string, kept = false) => {
            if (!deferredRow || generation || (!text && !kept) || !chatNow()) {
                return;
            }
            writeOwn([
                {
                    op: "append",
                    messages: [
                        {
                            role: "char",
                            data: text,
                            saying: currentChar.chaId,
                            time: Date.now(),
                            generationInfo,
                            promptInfo,
                            chatId: generationId,
                        },
                    ],
                    anchor: { end: true },
                },
                { op: "begin", id: generationId, generationId },
            ]);
            generation = { messageId: generationId, generationId, seq: 0, final: false };
        };
        /** The streams of this reply the response checks rejected; only a quiet one is followed by a request. */
        let rejections = 0;
        /** The read of the stream that is kept as the reply; none while the answer is buffered. */
        let stream: Awaited<ReturnType<typeof readReply>> | undefined;
        let req = await requestReply(false);

        // The request and, for a stream, its read. A stream that ends whole goes through the response checks the
        // request layer applies to a buffered answer only (`responseRejection`). A stream the user saw fails
        // there with its text kept. A quiet stream showed nothing, so its text is dropped and the reply is
        // requested again, up to `requestRetrys` times. A quiet new reply has no row until a read ends; a continue's
        // or reroll's row is not written until an answer is kept, so a stop in between closes it as stored. Every
        // result, the first as a later one, passes the same checks.
        while (true) {
            setup.check();
            if (req.model) {
                generationInfo.model = getGenerationModelString(db, req.model);
            } else if (rejections > 0) {
                // Not the model of an answer that was dropped.
                generationInfo.model = assembledModel;
            }
            if (job.kind === "previewPrompt" && req.type === "success") {
                return { type: "preview", result: req.result };
            }
            if (!chatNow()) {
                // The chat was deleted while the request ran: the send is cancelled.
                return { type: "stop" };
            }

            if (req.type === "fail") {
                return throwError(
                    req.result,
                    {
                        stage: "request",
                        ...(req.request ? { requestId: req.request.id, providerCode: req.request.providerCode } : {}),
                    },
                    req.localModelRefusal?.status,
                );
            }
            if (req.type !== "streaming") {
                break;
            }

            if (!streamTarget) {
                if (generation) {
                    // Continue keeps the message's id and text; the final write refreshes its time once.
                    continuingStream = true;
                    streamTarget = { messageId: generation.messageId, prefix: prefixOf(generation.messageId) };
                } else if (quiet) {
                    deferredRow = true;
                    streamTarget = { messageId: generationId, prefix: "" };
                } else {
                    writeOwn([
                        {
                            op: "append",
                            messages: [
                                {
                                    role: "char",
                                    data: "",
                                    saying: currentChar.chaId,
                                    time: Date.now(),
                                    generationInfo,
                                    promptInfo,
                                    chatId: generationId,
                                },
                            ],
                            anchor: { end: true },
                        },
                        { op: "begin", id: generationId, generationId },
                    ]);
                    generation = { messageId: generationId, generationId, seq: 0, final: false };
                    job.emit({
                        type: "accepted",
                        jobId: job.id,
                        messageId: generationId,
                        generationId,
                        revision: scope.chatRevision,
                        text: "",
                    });
                    streamTarget = { messageId: generationId, prefix: "" };
                }
            }
            const { messageId, prefix } = streamTarget;
            const meter = createOutputMeter({
                count: (text) => deps.tokens.countLocal(text, tokenScopeFor(requestDb)),
                report: (output) => job.emit({ type: "output", ...output }),
                now: Date.now,
                log: (error) => logEvent("generation.outputCount", { job: job.id }, error, deps.diagnostics),
            });
            let read: Awaited<ReturnType<typeof readReply>>;
            try {
                read = await readReply(job, req.result, {
                    prefix,
                    ...(quiet ? { quiet: true } : {}),
                    removeIncompleteResponse: !!db.removeIncompleteResponse,
                    onRaw: meter.note,
                    emitChunk: (text, seq) => job.emit({ type: "chunk", messageId, generationId, text, seq }),
                    checkpoint: (text, seq) => {
                        generation!.seq += 1;
                        writeOwn(
                            [
                                {
                                    op: "setText",
                                    id: messageId,
                                    text,
                                    generation: { id: generationId, seq: generation!.seq },
                                },
                            ],
                            [{ messageId, generationId, seq, raw: true }],
                        );
                        coverSeq = seq;
                    },
                });
            } finally {
                meter.stop();
            }
            if (read.error !== undefined || job.signal.aborted) {
                // An abort or a read failure: the final write carries the text so far; nothing after
                // the stream runs.
                // A failure of that write is the job's error instead. A quiet new reply's row is appended first.
                failed = true;
                openDeferredRow(read.text);
                finalize(read.text, read.seq);
                if (read.error !== undefined && !job.signal.aborted) {
                    const failure = read.failure ?? {};
                    // A read failure is the request's; a checkpoint's is the write's.
                    throw new GenerationRunnerError(
                        500,
                        read.error,
                        failure.stage === "request" && req.request
                            ? { requestId: req.request.id, ...failure }
                            : failure,
                    );
                }
                return { type: "stop" };
            }

            // The provider's text as it arrived: before punctuation trimming, without a continue's prefix. A
            // `previewPrompt` result is not an answer.
            let rejection: string | null = null;
            if (job.kind !== "previewPrompt") {
                try {
                    rejection = responseRejection(read.choices[0] ?? "", requestDb, {
                        mode: "model",
                        continue: arg.continueSend,
                    });
                } catch (error) {
                    // Preserve the read's text before propagating an unexpected response-check failure.
                    failed = true;
                    openDeferredRow(read.text);
                    finalize(read.text, read.seq);
                    throw error;
                }
            }
            if (rejection === null) {
                if (deferredRow && !chatNow()) {
                    // The chat was deleted while the quiet reply streamed: the send is cancelled.
                    return { type: "stop" };
                }
                stream = read;
                openDeferredRow(read.text, true);
                break;
            }
            rejections += 1;
            if (!quiet || rejections > requestDb.requestRetrys) {
                // As a read failure: the final write carries the rejected text (a reroll gets its previous
                // candidate back), and the send fails without the `risuerror` text of a buffered failure. A
                // failure of that write is the job's error instead. A quiet read's sequence is 0.
                failed = true;
                openDeferredRow(read.text);
                finalize(read.text, read.seq);
                throw new GenerationRunnerError(500, rejection, {
                    stage: "request",
                    ...(req.request ? { requestId: req.request.id } : {}),
                });
            }
            // The dropped text's token count leaves the progress now; the retry report alone would keep it.
            job.emit({ type: "outputReset" });
            setup.check();
            if (!chatNow()) {
                return { type: "stop" };
            }
            req = await requestReply(true);
        }
        // The answer is kept: every later write names its request, so a crash or a failing hook loses no figure.
        if (req.request) generationInfo.requestId = req.request.id;
        Object.assign(generationInfo, figures());
        finalGenerationInfo = structuredClone(generationInfo);

        // The placement states are committed only after the model response succeeded, by a send.
        const replyCommits =
            !preview &&
            !ooc &&
            !job.signal.aborted &&
            (stream !== undefined || req.type === "success" || (req.type === "multiline" && req.result.length > 0));
        if (replyCommits && deps.lorePlacement && assembled.lorePlacement) {
            // On a reuse too, so the assumed cache lifetime counts from the latest request.
            deps.lorePlacement.commit(loreScope, { ...assembled.lorePlacement, committedAt: replyRequestStartedAt });
        }
        if (replyCommits && assembled.dynamicSection) {
            // On a reuse too, like the lore snapshot. A chat replaced meanwhile takes no commit.
            const extras = assembled.dynamicCommit;
            dynamicSection?.commit(
                assembled.dynamicSection,
                replyRequestStartedAt,
                extras?.compaction && dynamicSources !== undefined
                    ? { ...extras, compaction: { ...extras.compaction, sources: dynamicSources } }
                    : extras,
            );
        } else if (replyCommits) {
            dynamicSection?.discard();
        }
        if (replyCommits && deps.memoryPlacement && assembled.memoryPlacement) {
            const usage = req.request?.usage?.();
            deps.memoryPlacement.commit(placementScope, {
                ...assembled.memoryPlacement,
                committedAt: replyRequestStartedAt,
                ...(usage
                    ? {
                          lastUsage: {
                              inputTokens: usage.inputTokens,
                              ...(reportsCacheRead(usage) ? { cacheReadTokens: usage.cacheReadTokens } : {}),
                              ...(usage.cacheWriteTokens !== undefined
                                  ? { cacheWriteTokens: usage.cacheWriteTokens }
                                  : {}),
                          },
                          // A usage without a cache read count observed neither a hit nor a miss.
                          ...(reportsCacheRead(usage)
                              ? {
                                    observedCache: {
                                        hit: (usage.cacheReadTokens ?? 0) > 0,
                                        cacheReadTokens: usage.cacheReadTokens ?? 0,
                                        cacheWriteTokens: usage.cacheWriteTokens ?? 0,
                                        inputTokens: usage.inputTokens ?? 0,
                                        source: "observed" as const,
                                    },
                                }
                              : {}),
                      }
                    : {}),
            });
        }

        // ---- The tail: what `sendChatInner` does after the provider answers, in its order on each
        // path.

        /** The client's `result`: the reply's text as the later stages read it (see each path). */
        let result = "";
        /** Whether `result` also holds the text of the rounds before this one. */
        let resultHoldsEarlierText = false;
        let emoChanged = false;
        /** The output trigger asked for another send (`sendAIprompt`). */
        let resend = false;
        let replyId: string | undefined;

        const storedReply = () => {
            const id = generation?.messageId;
            return id ? chatNow()?.message.find((message) => message.chatId === id) : undefined;
        };
        const indexOfMessage = (id: string | undefined) =>
            id ? (chatNow()?.message.findIndex((message) => message.chatId === id) ?? -1) : -1;
        /** Even identical text needs a write when it claims a newer streamed chunk before hooks. */
        const writeReplyText = (text: string, advancesStream = false) => {
            if (!generation || generation.final) return;
            const reply = storedReply();
            if (!reply) return;
            if (!advancesStream && reply.data === text) {
                flushChatMetadata(job);
                return;
            }
            writeOwn([{ op: "setText", id: generation.messageId, text, generation: owned.next() }], cover());
        };
        /** `throwError` where the client goes on afterwards: the error is shown, the send is not stopped. */
        const showError = (error: string) => {
            if (db.inlayErrorResponse) {
                throwError(error);
            } else {
                services.notice({ kind: "alertError", payload: { message: error } });
            }
        };
        /**
         * A callback of the tail. Answered: its value. Null: the hook is not registered, the hook itself
         * failed (logged), or no tab is attached (the Safety Contract: listeners and images of a reply
         * that completes while its client is away are skipped; skipped listeners are recorded for the
         * tab to run late, `done.skipped`). A barrier or protocol failure, a timeout, or an abort ends
         * the job.
         */
        const tailCallback = async <N extends "chatOutput" | "imggen">(
            name: N,
            payload: CallbackPayloads[N],
            options: { timeoutMs?: number } = {},
        ): Promise<{ value: unknown } | null> => {
            setup.check();
            let outcome: CallbackResult;
            try {
                outcome = await untilAborted(job.channel.callback(name, payload, options), nativeCtx.signal);
            } finally {
                services.refresh();
            }
            setup.check();
            switch (outcome.outcome) {
                case "answered":
                    return { value: outcome.value };
                case "disconnected":
                    // Listeners a tab had taken may have run there: only ones nobody took run late.
                    if (name === "chatOutput") {
                        const hooks = outcome.delivered ? state.missedHooks : state.skippedHooks;
                        hooks.push({ name, payload: payload as CallbackPayloads["chatOutput"] });
                    }
                    return null;
                case "refused":
                    if (outcome.refusal === "unregistered") {
                        return null;
                    }
                    throw services.latch(
                        new LuaJobFatalError(`The ${name} callback was refused (${outcome.refusal ?? "unknown"})`),
                    );
                case "failed":
                    if (outcome.failure === "hook") {
                        console.error(`[Generation] The ${name} callback failed: ${outcome.error}`);
                        return null;
                    }
                    throw services.latch(
                        new LuaJobFatalError(`The ${name} callback failed (${outcome.failure}): ${outcome.error}`),
                    );
                default:
                    throw services.latch(new LuaJobFatalError(`The ${name} callback ended: ${outcome.outcome}`));
            }
        };
        /** One image of an inlay command: the tab generates and stores it; null leaves the command out. */
        const generateInlayImage = (prompt: string, negative: string) =>
            services.generateImageInlay(prompt, negative, currentChar.chaId, nativeCtx, { skipDisconnected: true });
        /** The `output` trigger on a copy of the chat, its changes applied with the reply's generation. */
        const runOutputTrigger = async () => {
            const triggerResult = await setup.runOnCopy(
                storedSpeaker(),
                "output",
                {},
                generation && !generation.final ? { generation: owned } : {},
            );
            setup.check();
            noReply ||= !!triggerResult?.noReply;
            if (triggerResult && triggerResult.sendAIprompt) {
                resend = true;
            }
        };
        /** The `chatOutput` listeners, in the tab (none registered when the job was created: nothing). */
        const runChatOutputListeners = async (messageId: string) => {
            if (!job.hooks.chatOutput) {
                return;
            }
            await tailCallback("chatOutput", { messageId, speakerId: currentChar.chaId });
        };
        const sayTTS = (text: string) => {
            if (db.ttsAutoSpeech) {
                services.notice({ kind: "tts", payload: { chaId: currentChar.chaId, text } });
            }
        };
        /** Store the kept answer's model, request and figures before any hook or a crash can end a stream's tail. */
        const checkpointAnswerInfo = () => {
            const reply = storedReply();
            if (reply && generationInfo && generation && !generation.final) {
                writeOwn(
                    [
                        {
                            op: "setMessage",
                            message: { ...structuredClone(reply), generationInfo: structuredClone(generationInfo) },
                            generation: owned.next(),
                        },
                    ],
                    cover(),
                );
            }
        };

        let alternativeBaseline: JobScope | undefined;
        let alternativeTexts: string[] = [];
        let alternativePrefix = "";
        let streamedAlternatives = false;
        const captureAlternatives = (texts: string[], prefix: string, streamed: boolean) => {
            if (texts.length === 0) return;
            if (job.hooks.scripts.includes("editoutput")) {
                services.notice({
                    kind: "alertToast",
                    payload: {
                        message:
                            "Extra reply candidates were omitted because a browser plugin editoutput hook is registered.",
                    },
                });
                return;
            }
            flushChatMetadata(job);
            setup.check();
            services.refresh();
            // Capture before selected output hooks mutate variables, chat metadata or history.
            alternativeBaseline = cloneDetachedScope(scope);
            alternativeTexts = texts;
            alternativePrefix = prefix;
            streamedAlternatives = streamed;
        };

        if (stream && streamTarget) {
            const { messageId } = streamTarget;
            state.stage = "tail";
            reportStage(job, "finishing");
            // Store completed raw text before hooks; a failed reroll later restores its previous candidate.
            // Every later write of the reply claims the stream's last chunk.
            const advancesStream = stream.seq > (coverSeq ?? 0);
            coverSeq = stream.seq;
            writeReplyText(stream.text, advancesStream);
            // A crash before the last write gives a reroll its previous version back; any other reply keeps this row.
            if (rejections > 0 || !reroll) checkpointAnswerInfo();
            result = stream.result;
            replyId = messageId;
            captureAlternatives(stream.choices.slice(1), streamTarget.prefix, true);

            // `editoutput` once, on the completed text (per chunk in the tab; the Safety Contract).
            const processed = await scripts.process(
                owner,
                stream.text,
                "editoutput",
                indexOfMessage(messageId),
                {},
                { messageId },
            );
            setup.check();
            writeReplyText(processed.data);
            emoChanged = processed.emoChanged;

            runCurrentChatFunction();
            await runOutputTrigger();
            const outputMessage = storedReply();
            if (noReply) return { type: "stop" };
            if (!outputMessage) {
                // The trigger removed the reply: the turn ends with the removal.
                generation!.final = true;
                return {
                    type: "removed",
                    ...(memoryTask ? { memoryTask } : {}),
                    ...(memoryVectorWarm ? { memoryVectorWarm } : {}),
                };
            }
            const inlay = runInlayScreen(currentChar, outputMessage.data);
            writeReplyText(inlay.text);
            if (inlay.images) {
                partialImages = inlay.partial;
                const withImages = await inlay.images(generateInlayImage);
                setup.check();
                writeReplyText(withImages);
                partialImages = undefined;
            }
            await runChatOutputListeners(messageId);
            sayTTS(result);
        } else {
            state.stage = "tail";
            reportStage(job, "finishing");
            // Non-streaming: the first text is the reply; later samples become text-only candidates.
            const msgs: readonly (readonly ["user" | "char", string])[] =
                req.type === "success" ? [["char", req.result]] : req.type === "multiline" ? req.result : [];
            let outputMessageId: string | undefined;
            // Only the selected sample uses live hooks and downstream output effects.
            if (!msgs[0]) return { type: "stop" };
            const [role, answer] = msgs[0];
            // Trim a continue's answer alone, as `readReply` does: the text it extends stays whole.
            const mess = arg.continueSend && db.removeIncompleteResponse ? trimUntilPunctuation(answer) : answer;
            // The message a continue extends (locked since the send started).
            const lastMessage = generation ? storedReply() : chatNow()?.message.at(-1);
            // Existing replies keep their source index even when comments or other rows follow them.
            const outputIndex = generation ? indexOfMessage(generation.messageId) : (chatNow()?.message.length ?? 0);
            const rawText = (arg.continueSend ? (lastMessage?.data ?? "") + mess : mess).trim();
            // Protect the raw reply before hooks, as for streams; later writes update this same generation.
            if (generation) {
                if (!lastMessage) {
                    // The message to continue is gone.
                    generation.final = true;
                    return { type: "stop" };
                }
                // In-place writes preserve the stored row's candidate and display fields.
                outputMessageId = generation.messageId;
                writeOwn([
                    {
                        op: "setMessage",
                        message: {
                            ...structuredClone(storedReply() ?? lastMessage),
                            // A continue only extends the row, as a stream does: typed input stays the user's.
                            ...(arg.continueSend ? {} : { role: "char" as const, saying: currentChar.chaId }),
                            data: rawText,
                            time: Date.now(),
                            generationInfo,
                            promptInfo,
                            chatId: outputMessageId,
                        },
                        generation: owned.next(),
                    },
                ]);
            } else {
                outputMessageId = generationId;
                writeOwn([
                    {
                        op: "append",
                        messages: [
                            {
                                role,
                                data: rawText,
                                saying: currentChar.chaId,
                                time: Date.now(),
                                generationInfo,
                                promptInfo,
                                chatId: outputMessageId,
                            },
                        ],
                        anchor: { end: true },
                    },
                    // Locked until its final write (the tail may still write it).
                    { op: "begin", id: outputMessageId, generationId },
                ]);
                generation = { messageId: outputMessageId, generationId, seq: 0, final: false };
            }
            captureAlternatives(
                msgs.slice(1).map(([, text]) => text),
                arg.continueSend ? (lastMessage?.data ?? "") : "",
                false,
            );
            const rawOutput = arg.continueSend ? ((lastMessage?.data ?? "") + mess).trim() : mess.trim();
            const result2 = await scripts.process(
                owner,
                rawOutput,
                "editoutput",
                arg.continueSend ? indexOfMessage(lastMessage?.chatId) : outputIndex,
                {},
                { messageId: outputMessageId! },
            );
            setup.check();
            if (!arg.continueSend && db.removeIncompleteResponse) {
                result2.data = trimUntilPunctuation(result2.data);
            }
            result = result2.data;
            resultHoldsEarlierText = arg.continueSend;
            const inlayResult = runInlayScreen(currentChar, result);
            result = inlayResult.text;
            emoChanged = result2.emoChanged;
            writeReplyText(result);
            // Image generation belongs only to the selected reply.
            if (inlayResult.images) {
                partialImages = inlayResult.partial;
                const withImages = await inlayResult.images(generateInlayImage);
                setup.check();
                writeReplyText(withImages);
                partialImages = undefined;
            }
            sayTTS(result);
            replyId = outputMessageId;

            runCurrentChatFunction();
            await runOutputTrigger();
            if (noReply) return { type: "stop" };
            if (!storedReply()) {
                generation!.final = true;
                return {
                    type: "removed",
                    ...(memoryTask ? { memoryTask } : {}),
                    ...(memoryVectorWarm ? { memoryVectorWarm } : {}),
                };
            }
            await runChatOutputListeners(outputMessageId);
        }

        // Both provider response forms use one sequential, isolated transformation path.
        if (alternativeBaseline && replyId) {
            for (const raw of alternativeTexts) {
                setup.check();
                const isolated = createDetachedRunSetup(job, deps, state, alternativeBaseline, {
                    runCharacterId: currentChar.chaId,
                    engineCharacterId: characterId,
                });
                const privateScope = isolated.setup.scope;
                const privateChat = scopeChat(privateScope)!;
                const outputIndex = privateChat.message.findIndex((message) => message.chatId === replyId);
                if (outputIndex < 0) continue;
                const privateCharacter = findCharacter(privateScope, currentChar.chaId);
                if (!privateCharacter) continue;
                const trimsRaw = streamedAlternatives || arg.continueSend;
                const input = (
                    alternativePrefix + (trimsRaw && db.removeIncompleteResponse ? trimUntilPunctuation(raw) : raw)
                ).trim();
                privateChat.message[outputIndex].data = input;
                const processor = createScriptProcessor({
                    job: isolated.job,
                    setup: isolated.setup,
                    scriptWorkers: deps.scriptWorkers,
                    lock: deps.lock,
                    cache: isolated.state.scriptCache,
                    assetMatches: isolated.state.assetMatches,
                    showEmotion: (chaId, name, image) => showEmotion(isolated.job, isolated.state, chaId, name, image),
                    skipped: isolated.state.skippedHooks,
                });
                const transformed = await processor.process(
                    privateCharacter,
                    input,
                    "editoutput",
                    outputIndex,
                    {},
                    { messageId: replyId },
                );
                isolated.setup.check();
                setup.check();
                let text = transformed.data;
                if (!trimsRaw && db.removeIncompleteResponse) text = trimUntilPunctuation(text);
                if (!streamedAlternatives) text = runInlayScreen(privateCharacter, text).text;
                const chat = scopeChat(privateScope)!;
                const reply = chat.message.find((message) => message.chatId === replyId);
                if (!reply) continue;
                reply.data = text;
                // CBS variable commands use the detached scope too, including commands in older rows.
                for (const message of chat.message) {
                    message.data = isolated.setup.bindings.evaluator.risuChatParser(message.data, {
                        chatRef,
                        chara: privateCharacter,
                        runVar: true,
                        forStorage: true,
                    });
                }
                isolated.setup.check();
                samples.push(streamedAlternatives ? runInlayScreen(privateCharacter, reply.data).text : reply.data);
            }
        }

        // The stored reply keeps its comments and hidden keys; the checks and the emotion request below do not read them.
        result = withoutHiddenCalls(result);

        // Auto-continue: the reply is closed and the next round continues it.
        let needsAutoContinue = false;
        let resultTokens: number | null = null;
        try {
            resultTokens = (await services.tokenize(result)) + (resultHoldsEarlierText ? 0 : arg.usedContinueTokens);
        } catch (error) {
            if (!isTokenizerTextRefusal(error)) throw error;
        }
        setup.check();
        if (resultTokens !== null && db.autoContinueMinTokens > 0 && resultTokens < db.autoContinueMinTokens) {
            needsAutoContinue = true;
        }
        // After a trimmed continue an unfinished end belongs to the text it extended: as for a stream, no new round.
        const trimmedContinue = arg.continueSend && db.removeIncompleteResponse;
        if (resultTokens !== null && db.autoContinueChat && !trimmedContinue && !isLastCharPunctuation(result)) {
            //if result doesn't end with punctuation or special characters, auto continue
            needsAutoContinue = true;
        }
        /** Whether the job may run another round; past the cap the reply is finished as it stands. */
        const roundLeft = () => {
            if (state.rounds.count < MAX_SEND_ROUNDS) {
                return true;
            }
            if (!state.rounds.noticed) {
                state.rounds.noticed = true;
                services.notice({
                    kind: "alertToast",
                    payload: { message: `Auto-continue and resend stopped after ${MAX_SEND_ROUNDS} rounds` },
                });
            }
            return false;
        };
        if (needsAutoContinue && resultTokens !== null && roundLeft()) {
            // The continue takes the reply over as a new generation (a resend this round's trigger
            // asked for is dropped with it, as the tab's recursion drops it).
            finalize();
            return {
                type: "reply",
                messageId: replyId,
                ...(memoryTask ? { memoryTask } : {}),
                ...(memoryVectorWarm ? { memoryVectorWarm } : {}),
                next: { type: "continue", usedContinueTokens: resultTokens },
            };
        }
        const willResend = resend && roundLeft();

        // `igp`: once, on the reply no further round follows (after the loop).
        if (!willResend) {
            const igp = evaluator.risuChatParser(db.igpPrompt ?? "", { chatRef });
            if (igp) {
                const igpFormated = parseChatML(igp, (part) => evaluator.risuChatParser(part, { chatRef }));
                let appended: string | undefined;
                if (!igpFormated) {
                    // The tab hands the request `null` here and fails inside it.
                    services.notice({ kind: "alertError", payload: { message: "The IGP prompt is not ChatML" } });
                } else {
                    const rq = await services.request(
                        { formated: igpFormated, bias: {}, chatRef } as Parameters<typeof services.request>[0],
                        "emotion",
                        nativeCtx,
                        "igp",
                    );
                    setup.check();
                    if (rq.type !== "streaming" && rq.endReason === "length") {
                        services.notice({ kind: "alertError", payload: { message: messages.cutOff.igp } });
                    } else if (rq.type === "success") {
                        appended = rq.result;
                    } else if (rq.type === "multiline") {
                        appended = rq.result[0]?.[1];
                    } else {
                        if (rq.type === "streaming") {
                            // Never read: the request is released.
                            void rq.result.cancel().catch(() => {});
                        }
                        services.notice({
                            kind: "alertError",
                            payload: { message: rq.type === "fail" ? rq.result : "Unexpected response type" },
                        });
                    }
                }
                // Appended to this send's reply (not whatever message is last now).
                const reply = storedReply();
                if (reply && appended !== undefined) {
                    writeReplyText(reply.data + appended);
                }
            }
        }

        const stage3Duration = Date.now() - stage3Start;
        if (generationInfo.stageTiming) {
            generationInfo.stageTiming.stage3 = stage3Duration;
        }
        const stage4Start = Date.now();
        const finalizeWithTimings = () => {
            if (generationInfo!.stageTiming) {
                generationInfo!.stageTiming.stage1 = stageTimings.stage1Duration;
                generationInfo!.stageTiming.stage2 = stageTimings.stage2Duration;
                generationInfo!.stageTiming.stage3 = stage3Duration;
                generationInfo!.stageTiming.stage4 = Date.now() - stage4Start;
            }
            finalGenerationInfo = generationInfo;
            finalize();
        };
        const reply = (next?: { type: "resend" }): SpeakerResult => ({
            type: "reply",
            messageId: replyId!,
            ...(memoryTask ? { memoryTask } : {}),
            ...(memoryVectorWarm ? { memoryVectorWarm } : {}),
            ...(next ? { next } : {}),
        });

        if (willResend) {
            finalizeWithTimings();
            return reply({ type: "resend" });
        }

        if (db.notification) {
            notifyCompletion();
        }

        if (req.special?.emotion) {
            // The tab drops its oldest shown emotion here whether or not the name matches.
            const shown = emotionHistory(state, currentChar.chaId);
            if (shown.length > 4) {
                shown.splice(0, 1);
            }
            for (const emo of currentChar.emotionImages ?? []) {
                if (emo[0] === req.special.emotion) {
                    showEmotion(job, state, currentChar.chaId, emo[0], emo[1]);
                    emoChanged = true;
                    break;
                }
            }
        }

        if (!currentChar.inlayViewScreen) {
            if (currentChar.viewScreen === "emotion" && !emoChanged && !job.signal.aborted) {
                await runEmotionMode(
                    {
                        emotionProcesser: db.emotionProcesser,
                        emotionPrompt2: db.emotionPrompt2,
                        history: () => emotionHistory(state, currentChar.chaId),
                        show: (emo) => showEmotion(job, state, currentChar.chaId, emo[0], emo[1]),
                        embeddings: () => services.embeddings(nativeCtx),
                        tokenizeNum: (text) => deps.tokens.encode(text, tokenScopeFor(requestDb)),
                        request: async (emotionPrompt, bias) => {
                            const rq = await services.request(
                                { formated: emotionPrompt, bias, currentChar, maxTokens: 30, chatRef } as Parameters<
                                    typeof services.request
                                >[0],
                                "emotion",
                                nativeCtx,
                                "emotion",
                            );
                            setup.check();
                            return rq;
                        },
                        random: deps.random ?? Math.random,
                        showError,
                        aborted: () => job.signal.aborted,
                        fence: () => setup.check(),
                        httpError: messages.errors.httpError,
                    },
                    currentChar,
                    result,
                );
                setup.check();
                // As the tab: these modes end the send before its last generation-info write.
                finalize();
                return reply();
            } else if (currentChar.viewScreen === "imggen") {
                const chatMessages = chatNow()?.message ?? [];
                let msgStr = "";
                for (let i = chatMessages.length - 1; i >= 0; i--) {
                    const text = withoutHiddenCalls(chatMessages[i].data).replace(/\n/g, " ");
                    if (chatMessages[i].role === "char") {
                        msgStr = `character: ${text} \n` + msgStr;
                    } else {
                        msgStr = `user: ${text} \n` + msgStr;
                        break;
                    }
                }
                // The tab runs `stableDiff` with its own image settings and shows the image.
                await tailCallback(
                    "imggen",
                    { characterId: currentChar.chaId, text: msgStr },
                    { timeoutMs: IMAGE_CALLBACK_TIMEOUT_MS },
                );
            }
        }

        finalizeWithTimings();
        return reply();
    } catch (error) {
        failed = true;
        if (error instanceof JobWriteConflictError) {
            throw new GenerationRunnerError(409, "The send's write conflicted with another change", {
                ...failureOf(error),
                stage: "persist",
            });
        }
        throw error;
    } finally {
        delete scope.rerollHistoryMessageId;
        // Every unfinished attempt closes while its lock is held, including recovery after a tail failure.
        if (generation && !generation.final) {
            try {
                finalize();
            } catch (error) {
                logEvent("generation.release", { job: job.id }, error, deps.diagnostics);
            }
        }
    }
}

/**
 * Reads a streaming reply to its end, an abort, or a read failure. Each snapshot's first choice goes
 * to `onRaw` before trimming or adding the continue's prefix. With `removeIncompleteResponse` it is
 * trimmed by `trimUntilPunctuation`, then combined with `prefix` and trimmed. Unless `quiet`, the text
 * is sent as a `chunk` and text not yet stored is checkpointed `CHECKPOINT_INTERVAL_MS` after the last
 * checkpoint (a timer, so a provider that stalls after a chunk does not hold it back). A provider
 * chunk that leaves the text equal to the last one sent (a punctuation trim that drops everything
 * new, or only whitespace at the end) sends nothing and takes no sequence, so it is not checkpointed
 * again either; the read's first chunk is always sent, and a text that shrinks is a change. A quiet
 * read calls neither publication callback, starts no checkpoint timer, and keeps sequence 0; `onRaw`
 * and the returned text are unchanged. Returns the text, the newest published chunk's sequence, the
 * last raw choices, and the read failure (an abort, or a checkpoint that failed, is one).
 */
async function readReply(
    job: RunningJob,
    stream: ReadableStream<StreamResponseChunk>,
    options: {
        prefix: string;
        quiet?: boolean;
        removeIncompleteResponse: boolean;
        onRaw?: (raw: string) => void;
        emitChunk: (text: string, seq: number) => void;
        checkpoint: (text: string, seq: number) => void;
    },
): Promise<{
    text: string;
    result: string;
    seq: number;
    choices: string[];
    error?: string;
    /** The failure's stage: a checkpoint's (`persist`) or the read's (`request`, with its provider code). */
    failure?: GenerationFailure;
}> {
    const reader = stream.getReader();
    let text = options.prefix.trim();
    /** The newest snapshot's first choice (trimmed to punctuation), without the prefix. */
    let chunkResult = "";
    let seq = 0;
    /** The text of the newest chunk sent; undefined until the first one, which is sent whatever its text. */
    let sentText: string | undefined;
    const choices: string[] = [];
    let lastCheckpoint = Date.now();
    let checkpointed = 0;
    let checkpointError: unknown = null;
    const onAbort = () => {
        void reader.cancel().catch(() => {});
    };
    job.signal.addEventListener("abort", onAbort, { once: true });
    const timer = options.quiet
        ? undefined
        : setInterval(
              () => {
                  if (job.signal.aborted || checkpointError !== null || checkpointed >= seq) {
                      return;
                  }
                  if (Date.now() - lastCheckpoint < CHECKPOINT_INTERVAL_MS) {
                      return;
                  }
                  lastCheckpoint = Date.now();
                  checkpointed = seq;
                  try {
                      options.checkpoint(text, seq);
                  } catch (error) {
                      checkpointError = error;
                      void reader.cancel().catch(() => {});
                  }
              },
              Math.min(250, CHECKPOINT_INTERVAL_MS),
          );
    try {
        while (!job.signal.aborted && checkpointError === null) {
            const read = await reader.read();
            const chunk: StreamResponseChunk | undefined =
                typeof read.value === "string" ? { "0": read.value } : read.value;
            if (chunk) {
                // Usage and other adapter metadata can accompany the choices in the final snapshot.
                let count = 0;
                for (const key of Object.keys(chunk)) {
                    if (!key.startsWith("__")) choices[count++] = chunk[key];
                }
                if (!count) continue;
                choices.length = count;
                let result = choices[0] ?? "";
                options.onRaw?.(result);
                if (options.removeIncompleteResponse) {
                    result = trimUntilPunctuation(result);
                }
                chunkResult = result;
                text = (options.prefix + result).trim();
                if (!options.quiet && text !== sentText) {
                    seq += 1;
                    sentText = text;
                    options.emitChunk(text, seq);
                }
            }
            if (read.done) {
                break;
            }
        }
        if (checkpointError !== null) {
            throw checkpointError;
        }
        return job.signal.aborted
            ? { text, result: chunkResult, seq, choices, error: "request aborted" }
            : { text, result: chunkResult, seq, choices };
    } catch (error) {
        const failure: GenerationFailure =
            error === checkpointError
                ? { ...failureOf(error), stage: "persist" }
                : error instanceof JobRequestError
                  ? { stage: "request", requestId: error.requestId, providerCode: error.providerCode }
                  : { stage: "request" };
        return {
            text,
            result: chunkResult,
            seq,
            choices,
            error: error instanceof Error ? error.message : String(error),
            failure,
        };
    } finally {
        if (timer !== undefined) {
            clearInterval(timer);
        }
        job.signal.removeEventListener("abort", onAbort);
        void reader.cancel().catch(() => {});
    }
}
