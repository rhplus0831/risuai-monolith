import { RESOURCE_KIND } from "../../../shared/resources.ts";
import type { AdmissionSnapshot } from "./jobScope.ts";
import type { RerollAttemptWrite } from "../data/chatStore.ts";
import { createHash, randomUUID } from "node:crypto";
import type http from "node:http";
import type { Duplex } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { WebSocketServer, type WebSocket } from "ws";
import type { Chat } from "../../../shared/database.ts";
import type { ChatGroup, ChatOrderChange } from "../../../shared/chats.ts";
import {
    type CallbackTargets,
    type ChatResyncRequest,
    type ReplyResyncRequest,
    type GenerationChunkEvent,
    type GenerationChatPatchEvent,
    type GenerationChatWindowEvent,
    type GenerationCommand,
    type GenerationContext,
    type GenerationCreateBody,
    type GenerationCreated,
    type GenerationCancelBody,
    type GenerationCancelled,
    type GenerationCurrent,
    type GenerationStopBody,
    type GenerationHooks,
    type GenerationNotice,
    type GenerationHandoffBody,
    type GenerationTakeoverBody,
    type GenerationTakeoverAnswer,
    type HydrationReceipt,
    GENERATION_ERROR_CODES,
    GENERATION_ERROR_STAGES,
    GENERATION_ID_PATTERN,
    type GenerationErrorCode,
    type GenerationErrorReason,
    type GenerationErrorStage,
    type GenerationEvent,
    type GenerationKind,
    type GenerationResourceEvent,
    type GenerationStage,
    type GenerationStatus,
    type GenerationTerminalEvent,
    HIDDEN_HYDRATION_KINDS,
    type StreamingMessage,
} from "../../../shared/jobs.ts";
import { type LoreBudgetStop, parseLoreBudgetStop } from "../../../shared/contextReport.ts";
import { isProviderCode, jobTimingTotals, type RequestHistoryJobMeter } from "../../../shared/requestHistory.ts";
import {
    type BatchConflict,
    type ChatMetaFields,
    type ChatPatchBody,
    type ChatWindowRequest,
    isValidResourceId,
    parseRevisionToken,
} from "../../../shared/resources.ts";
import { type ChatWriteChange, chatMetaFields, messageOrderAfterChange } from "../data/chatStore.ts";
import type { ResourceKindRegistry } from "../data/kinds.ts";
import {
    GENERATION_RECEIPT_MS,
    MAX_GENERATION_RECEIPTS,
    KEPT_OUTCOME_MS,
    MAX_KEPT_OUTCOMES,
    type GenerationReceipts,
} from "../data/generationReceipts.ts";
import type {
    ChatStreaming,
    ChatStreamingSnapshot,
    EventFeedFrame,
    GenerationProgressEntry,
    HandoffOffer,
} from "../../../shared/events.ts";
import {
    type AppliedChanges,
    CommittedWriteError,
    ResourceBatchConflictError,
    type ResourceBatchOperation,
    type ResourceStore,
    type WrittenChanges,
} from "../data/resourceStore.ts";
import type { MaintenanceGate, SnapshotManager } from "../data/snapshots.ts";
import { type DiagnosticsRecorder, logEvent, recordSafely } from "../diagnostics/log.ts";
import type { DiagnosticEventInput } from "../../../shared/diagnostics.ts";
import type { RequestHistory } from "../data/requestHistory.ts";
import { checkChatBinding, readChatBindingState } from "./chatBinding.ts";
import { characterVersionGoneBody, characterVersionsKind, overlayPinnedVersion } from "./effectiveCharacter.ts";
import { createJobTiming, type JobTiming } from "./jobTiming.ts";
import { readOrphanedOverrideEntries } from "./loreOverrides.ts";
import {
    type ChannelHub,
    createChannelHub,
    type JobChannel,
    type NoticeAudience,
    parseGenerationHooks,
} from "./channel.ts";
import type { GenerationLock, MessageOwner, MessageRef } from "./generationLock.ts";

/** After its first abort, a job has this long to persist its text and end before it is ended for it. */
export const JOB_ABORT_GRACE_MS = 5000;
/** A negotiated owner socket stops counting after this long without an incoming frame. */
export const OWNER_SILENT_MS = 45_000;
/** A dispatched channel request waits at most this long while its job has no effective owner. */
export const OWNER_ABSENT_MS = 120_000;
/** Delay before an absent owner offers its running job to another client. */
export const HANDOFF_OFFER_DELAY_MS = 10_000;
/** A takeover ticket must attach within this allowance; a pending attached takeover has no expiry. */
export const HANDOFF_TICKET_MS = 10_000;
/** An ended job stays readable (status, reconnect) this long. */
export const JOB_DONE_GRACE_MS = 60_000;
/** Minimum time since a running publication before output alone publishes progress again. */
export const GENERATION_PROGRESS_INTERVAL_MS = 1000;
/**
 * After that, its outcome (`GenerationStatus.kept`) stays readable this long, at most
 * `MAX_KEPT_OUTCOMES` of them (the oldest goes first), so an owner that comes back late still learns
 * how its job ended. The memory view expires from collection; disk receipts expire from the end.
 * An epoch change clears both.
 */
export { KEPT_OUTCOME_MS, MAX_KEPT_OUTCOMES };
/** A kept error's message is cut to this many UTF-8 bytes. */
export const MAX_KEPT_MESSAGE_BYTES = 4096;
/** A running job is aborted (`timeout`) after this long. */
export const JOB_MAX_DURATION_MS = 30 * 60_000;
const JOB_GC_INTERVAL_MS = 30_000;
const JOB_HEARTBEAT_MS = 15_000;
/**
 * Bounds each job socket's queued outbound bytes so a transport that stops reading cannot grow
 * server memory without limit. An over-cap socket is terminated and recovers by reconnecting and hydrating.
 */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
/**
 * The largest message a job socket accepts. It is not lower because the tab answers `bodyIntercepter`
 * and `replacerbeforeRequest` over this socket with the whole request body or prompt, inline base64
 * media included, and one inlay file alone may be 32 MiB (about 43 MiB as base64). A smaller limit
 * would close the socket on such an answer, and the tab sends its cached answer again on every reconnect.
 */
const MAX_JOB_SOCKET_PAYLOAD_BYTES = 100 * 1024 * 1024;
/** Most records a job remembers for re-sending on attach. */
const MAX_TRACKED_REFS = 256;

/** The copy of a record a socket took: its revision, and a chat's `streaming` list as sent (JSON). */
type SentRecord = { revision: string; streaming?: string };

/** A record's key in `Job.refs` and `Job.sentRecords`: `kind\0id`, or `chats\0characterId\0id`. */
function recordKey(event: GenerationResourceEvent): string {
    return `${event.kind}\0${event.characterId ? `${event.characterId}\0` : ""}${event.id}`;
}

function sentRecordOf(event: GenerationResourceEvent): SentRecord {
    return event.kind === "chats"
        ? {
              revision: event.revision,
              streaming: JSON.stringify(("streaming" in event ? event.streaming : undefined) ?? null),
          }
        : { revision: event.revision };
}

const socketPath = /^\/api\/generations\/([^/]+)\/ws$/;

/**
 * Where a runner failed, for the terminal `error` event: the stage, the LLM request that failed when
 * it was one, its provider error code, the failure's own code when a tab tells it apart by one, and,
 * for a send stopped over the lore budget (`loreOverBudget`), the budget pass's result.
 */
export type GenerationFailure = {
    stage?: GenerationErrorStage;
    requestId?: string;
    providerCode?: string | null;
    code?: GenerationErrorCode;
    lore?: LoreBudgetStop;
};

/** A runner's failure with an HTTP-like status for the terminal `error` event. */
export class GenerationRunnerError extends Error {
    readonly status: number;
    /** Filled by `markFailure`: the site nearest the failure sets a field first. */
    readonly failure: GenerationFailure = {};
    constructor(status: number, message: string, failure?: GenerationFailure) {
        super(message);
        this.name = "GenerationRunnerError";
        this.status = status;
        if (failure) {
            markFailure(this, failure);
        }
    }
}

/** The failure fields of any other thrown object (a `GenerationRunnerError` holds its own). */
const foreignFailures = new WeakMap<object, GenerationFailure>();

/**
 * Adds to `error`'s failure fields each field of `failure` it does not have yet (a field is had when
 * it holds a value: the site nearest the failure wins, and a later site only fills the gaps). A
 * primitive thrown value takes none. Returns `error`, so a site can `throw markFailure(error, …)`.
 *
 * Marking sites: this module's runningJob.write catch around writeAsJob marks persist;
 * `server/src/jobs/runSetup.ts` asScript marks script (including Lua, triggers and plugin hooks),
 * as do the hook wrappers in `server/src/lua/bindings.ts` runRequest. That module's request wrapper
 * marks request unless an inner site marked a stage. `server/src/prompt/runner.ts` runSpeaker
 * marks returned request failures as request, with request id/provider code; readReply distinguishes
 * request reads from persist checkpoints. Its runPromptSend catch fills an unmarked stage from
 * JobRunState.stage (setup, input, assembly, request or tail); its assembly alert branch marks
 * the alert's code and, for a lore budget stop, `lore`. errorTerminal copies checked fields.
 */
export function markFailure<E>(error: E, failure: GenerationFailure): E {
    if (typeof error !== "object" || error === null) {
        return error;
    }
    let target: GenerationFailure;
    if (error instanceof GenerationRunnerError) {
        target = error.failure;
    } else {
        target = foreignFailures.get(error) ?? {};
        foreignFailures.set(error, target);
    }
    for (const key of ["stage", "requestId", "providerCode", "code", "lore"] as const) {
        const value = failure[key];
        if ((target[key] === undefined || target[key] === null) && value !== undefined && value !== null) {
            (target as Record<string, unknown>)[key] = value;
        }
    }
    return error;
}

/** The failure fields `markFailure` gave `error` (a copy; empty for none), to carry to a replacement. */
export function failureOf(error: unknown): GenerationFailure {
    if (error instanceof GenerationRunnerError) {
        return { ...error.failure };
    }
    return typeof error === "object" && error !== null ? { ...foreignFailures.get(error) } : {};
}

/** A job used a capability after it ended (its token is dead; nothing more is written or sent). */
export class GenerationJobEndedError extends Error {
    constructor() {
        super("The generation job has ended");
        this.name = "GenerationJobEndedError";
    }
}

/** A job write conflicted again after its one re-read, or conflicted on a chat or order. */
export class JobWriteConflictError extends Error {
    readonly conflicts: BatchConflict[];
    constructor(conflicts: BatchConflict[]) {
        super("The job's write conflicted with another change");
        this.name = "JobWriteConflictError";
        this.conflicts = conflicts;
    }
}

/** What a job writes in one call: the batch body's parts, with typed chat groups. */
export type JobChanges = {
    ops?: readonly ResourceBatchOperation[];
    chats?: readonly ChatGroup[];
    chatOrders?: readonly ChatOrderChange[];
};

/**
 * What a job write applied (the store's `AppliedChanges`) and, when the store handed them over, its
 * own chat changes (`written`, aligned with `chats`). Without `written`, nothing is known of them.
 */
export type JobWriteResult = AppliedChanges & { written?: WrittenChanges };

type Distribute<T> = T extends unknown ? Omit<T, "epoch"> : never;
/**
 * The registry computes chunk deltas and retry counts from runner reports, and adds the epoch.
 * The registry reads records for `emitRecords` and builds the chat snapshots, patches and windows.
 * `retry`, `output`, and `outputReset` are registry-only inputs; output counts go only to live-update progress.
 * `outputReset` drops the count of a reply text the runner discarded (it requests that reply again), which a
 * `retry` alone keeps.
 */
type JobEventInput =
    | Distribute<Extract<GenerationEvent, { type: "accepted" | "stage" }>>
    | TerminalInput
    | { type: "retry" }
    | { type: "output"; tokens: number; since: number; at: number; rate?: number }
    | { type: "outputReset" }
    | Omit<GenerationChunkEvent, "epoch" | "base" | "keep">;
type TerminalInput = Distribute<GenerationTerminalEvent>;

/** What the injected runner gets for one job. */
export type RunningJob = {
    /** One-shot admission read, checked again by loadJobScope before reuse. */
    takeAdmissionSnapshot?(): AdmissionSnapshot | undefined;
    readonly id: string;
    readonly kind: GenerationKind;
    readonly context: Readonly<GenerationContext>;
    /** A `command` job's command (validated by the route; a copy), null for every other kind. */
    readonly command: Readonly<GenerationCommand> | null;
    /** The plugin hooks the owner registered (validated; the channel calls back only for these). */
    readonly hooks: GenerationHooks;
    /** Notices, questions, and plugin callbacks to the owner (the job channel). */
    readonly channel: JobChannel;
    /** Whether an owner socket is attached now. */
    ownerAttached(): boolean;
    /** The database epoch the job was admitted under; every write and event names it. */
    readonly epoch: string;
    /** Aborted by owner DELETE, request cancel, chat stop, the time limit, shutdown, or maintenance;
     * the job then has its abort grace
     * (`abortGraceMs`, `JOB_ABORT_GRACE_MS` by default) to persist its text and return. It may already
     * be aborted when the runner starts (check `aborted` before adding a listener). */
    readonly signal: AbortSignal;
    /**
     * Sends an event to the owner. `accepted` is preceded by the job chat's hydration; `done` and
     * `error` end the job (the chat's hydration and the terminal event go out, and later calls other
     * than `output` and `outputReset` throw `GenerationJobEndedError`).
     * A `stage` equal to the job's current one is not sent; the registry keeps the latest and
     * replays it on attach while the job runs. `retry` is a report the registry turns into a count.
     * `output` only updates live-update progress, without flushing pending writes or sending to job
     * sockets; reports after the job ends or its epoch changes are silently dropped, and never throw.
     * `outputReset` clears that output count under the same rules and publishes the progress without it
     * at once.
     */
    emit(event: JobEventInput): void;
    /**
     * Reads the named records and chats, skips missing ones and sends `resource` events.
     * Hidden or unknown record kinds throw. Returns
     * a receipt for each record read even when delivery to a socket is skipped because it holds
     * that revision (for other chats, also the same `streaming` list). A reconnect holds no copies.
     *
     * With no open socket the job chat is tracked but neither read nor included in the receipts.
     * Otherwise `deliverJobChat` sends a `chatPatch` when possible, falling back to a `chatWindow`
     * for a `chatView=tail` socket or the whole chat for other sockets. Its receipt names the
     * revision of the event built for that chat.
     */
    emitRecords(records: {
        refs?: readonly { kind: string; id: string }[];
        chats?: readonly { characterId: string; id: string }[];
    }): HydrationReceipt[];
    /**
     * `writeAsJob`: applies `build()` with the job's epoch and token. `build` is synchronous and
     * replay-safe: a conflict that names only resource records (a patch racing a client edit) calls
     * it again, after it re-reads, and applies once more; any other conflict, or a second one,
     * throws `JobWriteConflictError`. A `begin` op takes the message's lock first; a `final`
     * generation write whose checkpoint is `applied` releases it.
     *
     * Returns what the store applied, with `written`: each chat group's own change as stored by the
     * attempt that applied (`WrittenChanges`, from `applyChanges` with `changes: true`; undefined
     * for a group without a by-id change). The job scope adopts its chat's change from it instead of
     * reading the chat again (`refreshChatAfterWrite`).
     *
     * `covers`: for a generation write, the newest chunk `seq` its text includes (captured with
     * the text). Once that write applies, the job's chat events tell the client the stored text
     * holds that chunk, so a processed checkpoint is not overwritten by older streamed text. Every
     * applied generation write replaces the claim with its own: one without `covers` claims 0, so
     * the client keeps any streamed text over the stored one.
     * Only a raw stream checkpoint marks its cover `raw`; its operation's text is retained so a
     * later rewrite without a generation cannot make the row eligible for stream reconstruction.
     * `rerollAttempt` opens provenance with a begin group or requests rollback with its final write;
     * it reaches the store as an option, separate from the wire ops.
     *
     * `byPerson`: a person confirmed this very change, so it may take back something requests carry. A
     * `command` job's writes are always a person's; any other write is part of the exchange (`automatic`).
     */
    write(
        build: () => JobChanges,
        options?: {
            covers?: readonly { messageId: string; generationId: string; seq: number; raw?: true }[];
            rerollAttempt?: RerollAttemptWrite;
            byPerson?: true;
        },
    ): JobWriteResult;
    /**
     * Throws what `write` throws before it builds anything: the job ended, or maintenance closed the
     * writes. For a runner with a write of its own to make first, in the same synchronous step
     * (available on registry jobs).
     */
    assertWritable?(): void;
    /** Parsed JSON messages from the owner's socket (the job channel answers through it). */
    onClientMessage(listener: (message: unknown) => void): () => void;
    /**
     * The preset the job's later callbacks name in their targets (a send's `presetChain` pick);
     * callbacks already sent keep theirs.
     */
    setCallbackPreset?(presetId: string): void;
    /** Flush synchronous metadata setters before a write, event, or callback barrier. */
    setPendingFlush?(flush: (() => void) | null): void;
    /**
     * Registers the job's initial memory summarization run `runId` (fresh for each run) for the
     * owner's stop control (`requestMemoryStop`), replacing any earlier registration. Throws
     * `GenerationJobEndedError` once the job ended. The job's end clears it.
     */
    registerMemoryControl?(runId: string): MemoryControl;
    /**
     * Starts one call of `meter` in the job's timing (`server/src/jobs/jobTiming.ts`); the returned
     * function ends it. Present only on a registry job whose registry writes job timings.
     */
    meter?(meter: RequestHistoryJobMeter): () => void;
};

/**
 * A registered memory run's stop control: `stopRequested()` turns true once the owner asked this
 * run to stop (the run saves the summary in progress, starts no further one, and the job goes on);
 * `release()` unregisters it while it is still the registered run, and does nothing after that or
 * after the job's end.
 */
export type MemoryControl = { stopRequested(): boolean; release(): void };

/** `requestMemoryStop`'s answer: the stop is recorded, or the route's status and body. */
export type MemoryStopResult = { ok: true } | { ok: false; status: 404 | 409 | 412; body: Record<string, unknown> };

/** A normal return without a terminal becomes an error; a registry abort takes precedence. */
export type GenerationRunner = (job: RunningJob) => Promise<void>;

/** Admission or identity replay; null replay status comes from a retained disk receipt without its outcome payload. */
export type CreateResult =
    | ({ ok: true } & GenerationCreated)
    | { ok: false; status: 400 | 404 | 409 | 412 | 503; body: Record<string, unknown> };

/**
 * Whether a chat's rebuild refuses this job. The lock is the run row, not a task, because a send on a
 * stopped run could write live records the swap would lose, so job admission, the one chokepoint, reads it.
 * A preview writes nothing, and the rebuild's own command is what ends the lock.
 */
function rebuildLocks(body: GenerationCreateBody): boolean {
    return body.kind !== "preview" && body.kind !== "previewPrompt" && body.command?.type !== "memoryRebuild";
}

function canonicalJson(value: unknown): string {
    if (value === undefined || value === null) return "null";
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
    if (typeof value === "object") {
        const object = value as Record<string, unknown>;
        return `{${Object.keys(object)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
            .join(",")}}`;
    }
    return JSON.stringify(value);
}

/**
 * SHA-256 of exactly kind, characterId, chatId, command, input, userMessageId, continueMessageId and rerollMessageId,
 * plus oocExchangeId only when present, with recursively sorted JSON object keys, array order kept,
 * and the other absent fields encoded as null. Omitting the OOC key preserves existing receipts.
 * Revision, binding ids, hooks, client id and inputOriginal are excluded: retry identity follows the action and
 * input even after its owner's stored revision or connection changed.
 */
function requestFingerprint(body: GenerationCreateBody): string {
    const { characterId, chatId, input, userMessageId, continueMessageId, rerollMessageId, oocExchangeId } =
        body.context;
    return createHash("sha256")
        .update(
            canonicalJson({
                kind: body.kind,
                characterId,
                chatId,
                command: body.command,
                input,
                userMessageId,
                continueMessageId,
                rerollMessageId,
                ...(oocExchangeId !== undefined ? { oocExchangeId } : {}),
            }),
        )
        .digest("hex");
}

/** Frozen terminal routing survives collection; disk receipts already contain the creator's view. */
type TerminalReaders = {
    clientId: string | null;
    ownerClientId?: string;
    skippedRecipient?: string;
    stoppedBy?: string;
};

type RequestIdentity =
    | { cancelled: true }
    | {
          cancelled: false;
          jobId: string;
          clientId: string | null;
          ownerClientId?: string;
          /** Present only in process memory; disk receipts have no ownership history. */
          everHandedOff?: boolean;
          skippedRecipient?: string;
          stoppedBy?: string;
          fingerprint: string | null;
          status: GenerationStatus | null;
      };

/** Each view keeps the canonical terminal intact; only its frozen recipient runs late listeners. */
function projectTerminal(
    terminal: GenerationTerminalEvent,
    readers: TerminalReaders,
    clientId: string | undefined,
): GenerationTerminalEvent {
    if (terminal.type === "done") {
        return terminal.skipped === undefined || clientId === (readers.skippedRecipient ?? readers.clientId)
            ? { ...terminal }
            : { ...terminal, skipped: [] };
    }
    if (terminal.reason !== "aborted" || !readers.stoppedBy) return { ...terminal };
    const { abortedBy, ...rest } = terminal;
    return {
        ...rest,
        ...(clientId !== readers.stoppedBy && (clientId === readers.clientId || clientId === readers.ownerClientId)
            ? { abortedBy: "other" as const }
            : {}),
    };
}

function projectStatus(
    status: GenerationStatus | null,
    readers: TerminalReaders,
    clientId: string | undefined,
): GenerationStatus | null {
    return status?.terminal ? { ...status, terminal: projectTerminal(status.terminal, readers, clientId) } : status;
}

/** Replays also omit another client's preview result, independently of late-listener routing. */
function replayStatus(
    identity: Exclude<RequestIdentity, { cancelled: true }>,
    clientId: string,
): GenerationStatus | null {
    const status = projectStatus(identity.status, identity, clientId);
    if (identity.clientId === clientId || status?.terminal?.type !== "done") return status;
    const { result, ...terminal } = status.terminal;
    return { ...status, terminal };
}

type Job = {
    admission?: AdmissionSnapshot;
    id: string;
    /** Immutable creator: receipts, owned, and device notices keep this identity. */
    clientId: string;
    /** Current callback authority and request-lane identity. */
    ownerClientId: string;
    /** Once callbacks change owner, the creator cannot release the job's completion hold. */
    everHandedOff: boolean;
    requestId?: string;
    fingerprint: string | null;
    kind: GenerationKind;
    context: GenerationContext;
    command: GenerationCommand | null;
    hooks: GenerationHooks;
    channelLink: ReturnType<ChannelHub["open"]>;
    epoch: string;
    token: string;
    controller: AbortController;
    abortReason: GenerationErrorReason | null;
    /** First explicit Stop participant (or the foreign client of a chat-slot Stop). */
    stoppedBy?: string;
    /** Frozen at finalize: owner if present, otherwise creator. */
    skippedRecipient?: string;
    abortTimer: ReturnType<typeof setTimeout> | null;
    startedAt: number;
    ended: boolean;
    endedAt: number;
    /** Only the current owner's sockets can answer callbacks or count as owner presence. */
    sockets: Set<WebSocket>;
    /** Creator, former owners, and a pending takeover watch the same chat baseline. */
    viewers: Set<WebSocket>;
    offer: HandoffOffer | null;
    /** Targeted request's opening time, retained while its ticket or pending takeover holds it. */
    requestedAt: number | null;
    offerTimer: ReturnType<typeof setTimeout> | null;
    ticket: {
        value: string;
        clientId: string;
        until: number;
        offer: HandoffOffer;
        timer: ReturnType<typeof setTimeout> | null;
    } | null;
    pendingTakeover: { clientId: string; ws: WebSocket; offer: HandoffOffer } | null;
    switchTimer: ReturnType<typeof setTimeout> | null;
    /** Admission or the last effective owner's departure; null while an owner is present. */
    ownerAbsentSince: number | null;
    /** The latest `accepted`, its text kept current by `chunk`; null once its final write applied. */
    current: Extract<GenerationEvent, { type: "accepted" }> | null;
    /**
     * Per message id: the last applied generation write's chunk claim. Only a raw checkpoint keeps
     * `raw` and `rawText`, taken from its operation, not the group's final row. Every applied
     * generation write replaces this claim; unmarked writes clear raw eligibility.
     */
    watermarks: Map<string, { generationId: string; seq: number; raw?: true; rawText?: string }>;
    /** Attach stamps are ordered only within one client, never across devices. */
    attachStamps: Map<string, number>;
    /** The current presentation stage, retained for attach while the job runs. */
    stage: GenerationStage | null;
    /** The job's spans and meters for its request history row; null without `timings`. */
    timing: JobTiming | null;
    /** Re-sent provider requests since the last stage change, also retained for jobs without a stage. */
    retry: number | null;
    /** Local count of the current reply, cleared before preparing or accepting another reply. */
    output?: GenerationProgressEntry["output"];
    lastProgressAt: number;
    outputTimer: ReturnType<typeof setTimeout> | null;
    /** What the job's callbacks act on (each send can pick a preset: `setCallbackPreset`). */
    targets: CallbackTargets;
    /** Records the job sent (`kind\0id`, or `chats\0characterId\0id`), re-sent fresh on attach. */
    refs: Map<string, { kind: string; id: string; characterId?: string }>;
    /**
     * Admission, then the last broadcast or sole follower's recovery. A recovery with other
     * followers never advances this baseline; `socketChats` keeps each delivered copy separately.
     * This is delivery evidence, not an acknowledgement: a tab unable to apply a patch asks for
     * a targeted resync of its snapshot. Finalization clears the baseline. A sole follower
     * attaching later can set it again by taking the whole chat.
     */
    sentChat: ChatBaseline | null;
    /**
     * The copy of each tracked record a socket actually took (`recordKey`), written only when the
     * socket admitted the frame: its revision, and for a chat the `streaming` list sent with it
     * (which can change while the revision stays). Receipt-only barriers compare the revision;
     * `emitRecords` skips a socket that holds the same copy. A reconnect is a new socket with none.
     */
    sentRecords: WeakMap<WebSocket, Map<string, SentRecord>>;
    /**
     * The job chat as stored at its `revision`: the chat's last read (at admission, or by a job chat
     * event that read it, `jobChatEvent`), advanced by each own write whose stored change starts at
     * that revision (`writeAsJob`'s `committed`). While the stored revision is still its own, the next
     * `chatPatch` is `sentChat` diffed against it without reading the chat, however many writes no
     * socket took. Own writes use applyChanges with changes: true, adopting ChatWriteChange via
     * advanceChatBaseline and `server/src/data/chatStore.ts` messageOrderAfterChange. A checkpoint
     * with no open socket advances only this baseline, so the next attach includes all such writes.
     * Null when unknown: an own write of the chat without a by-id change (a whole-chat
     * write, a remove and reappend, a group that applied nothing), one whose change starts at another
     * revision (another writer's change landed first), or a change that did not fit; the next chat
     * event then reads the chat. Behind the stored revision after another writer's change alone, which
     * that event finds the same way. Null once the job ended. No baseline is changed in place, so this
     * one shares its message order, position index and root strings across in-place row writes.
     */
    workingChat: ChatBaseline | null;
    pendingFlush?: (() => void) | null;
    /**
     * Messages this job began a generation on whose final state has not been delivered. Patches
     * carry them even unchanged, since a client can hold streamed text. A delivered chat event
     * retires the ids it no longer lists in `streaming`; a later `begin` adds the id again.
     */
    generated: Set<string>;
    /** Every chat this job locked a message in (`chatKey`): the job's end publishes their locks again. */
    lockChats: Map<string, { characterId: string; chatId: string }>;
    /**
     * Generations released by a final write (`retiredKey`). Replaying their `begin` leaves the
     * store unchanged and takes no lock.
     */
    retired: Set<string>;
    terminal: GenerationTerminalEvent | null;
    /** The registered memory run (`registerMemoryControl`) and whether its stop was asked; null for none. */
    memoryControl: { runId: string; stopRequested: boolean } | null;
    listeners: Set<(message: unknown) => void>;
    finished: Promise<void>;
    resolveFinished: () => void;
};

const chatKey = (characterId: string, chatId: string) => `${characterId}\u0000${chatId}`;
/** A released generation of a message (`Job.retired`). */
const retiredKey = (ref: MessageRef, generationId: string) =>
    `${ref.characterId}\u0000${ref.chatId}\u0000${ref.messageId}\u0000${generationId}`;

/** `text` cut to at most `bytes` UTF-8 bytes, never inside a code point. */
function cutUtf8(text: string, bytes: number): string {
    const encoded = Buffer.from(text);
    if (encoded.length <= bytes) {
        return text;
    }
    // A code point the limit cuts decodes as one U+FFFD at the end: dropped.
    return encoded
        .subarray(0, bytes)
        .toString()
        .replace(/\uFFFD$/, "");
}

/** A terminal as an outcome keeps it: small, whatever the job produced (`MAX_KEPT_*`). */
function keptTerminal(terminal: GenerationTerminalEvent): GenerationTerminalEvent {
    if (terminal.type === "error") {
        return { ...terminal, message: cutUtf8(terminal.message, MAX_KEPT_MESSAGE_BYTES) };
    }
    const { result: _result, ...rest } = terminal;
    return rest;
}

/** The same trimmed outcome for memory and disk. */
function keptStatus(job: Job, terminal: GenerationTerminalEvent): GenerationStatus {
    return {
        jobId: job.id,
        kind: job.kind,
        characterId: job.context.characterId,
        chatId: job.context.chatId,
        epoch: job.epoch,
        state: "ended",
        ...(job.ownerClientId !== job.clientId ? { handedOff: true as const } : {}),
        ...(job.current?.messageId ? { messageId: job.current.messageId } : {}),
        terminal: keptTerminal(terminal),
        kept: true,
    };
}

function isResyncRequest(message: unknown): message is ChatResyncRequest {
    return typeof message === "object" && message !== null && (message as { type?: unknown }).type === "resync";
}

function isReplyResyncRequest(message: unknown): message is ReplyResyncRequest {
    return typeof message === "object" && message !== null && (message as { type?: unknown }).type === "resyncReply";
}

/**
 * A stored chat as a patch base: its revision, its metadata JSON and its
 * message ids in order with each message's JSON. Never changed in place: in-place writes share
 * the order, position index and root strings, replacing only the small overrides map. Compaction
 * bounds the overrides; no parent baselines are retained. `baselineText` looks up a row across both maps.
 */
export type ChatBaseline = {
    revision: string;
    meta: string;
    /** A single targeted write's stored delta. Earlier socket revisions need a fresh comparison. */
    metaDelta?: { baseRevision: string; fields: string };
    ids: readonly string[];
    positions: ReadonlyMap<string, number> | null;
    root: ReadonlyMap<string, string>;
    overrides: ReadonlyMap<string, string>;
};

/** The current stored JSON of a row, whether untouched or overridden since the root was built. */
export function baselineText(base: Pick<ChatBaseline, "root" | "overrides">, id: string): string | undefined {
    return base.overrides.get(id) ?? base.root.get(id);
}

/** The fields of a stored chat without `message`. */
function chatMeta(data: Chat): Record<string, unknown> {
    const { message: _message, ...meta } = data as Chat & Record<string, unknown>;
    return meta;
}

/**
 * The baseline of a chat read at `revision`. Takes ownership of the message JSON captured by
 * `readChatSource`, if supplied. A missing id stays in `ids` as `undefined`, so `diffChat` gives
 * up on the copy. Missing or repeated ids disable the index.
 */
export function chatBaseline(revision: string, data: Chat, messageTexts?: Map<string, string>): ChatBaseline {
    const root = messageTexts ?? new Map<string, string>();
    let positions: Map<string, number> | null = new Map();
    const ids: string[] = [];
    for (const message of data.message ?? []) {
        const id = message.chatId!;
        if (typeof id !== "string" || positions?.has(id)) {
            positions = null;
        }
        positions?.set(id, ids.length);
        ids.push(id);
        if (!messageTexts) root.set(id, JSON.stringify(message));
    }
    return {
        revision,
        meta: JSON.stringify(chatMeta(data)),
        ids,
        positions,
        root,
        overrides: new Map(),
    };
}

/**
 * `base` (the stored chat at `change.baseRevision`) with the change a write stored laid onto it: the
 * stored chat at `change.revision`, equal to `chatBaseline` of a read there. The removed ids leave,
 * and each touched row is placed after its anchor (`messageOrderAfterChange`) with its stored JSON,
 * which is what a read's `JSON.stringify` of the parsed row gives (a row is stored as the JSON of a
 * parsed value). The other messages keep their strings. The metadata is the change's only when the
 * group changed it. In-place rewrites share the order and root, copying only the overrides until
 * enough distinct rows have changed to amortize a new root. All other row changes use the general
 * ordering validation and rebuild the index. Null when the change does not fit `base`.
 */
export function advanceChatBaseline(base: ChatBaseline, change: ChatWriteChange): ChatBaseline | null {
    let { ids, positions, root, overrides } = base;
    if (change.rows.length > 0 || change.removed.length > 0) {
        let previous = -1;
        const inPlace =
            positions !== null &&
            change.removed.length === 0 &&
            change.count === ids.length &&
            change.rows.every((row) => {
                const position = positions!.get(row.id);
                if (
                    position === undefined ||
                    position <= previous ||
                    row.after !== (position > 0 ? ids[position - 1] : null)
                ) {
                    return false;
                }
                previous = position;
                return true;
            });
        if (inPlace) {
            const updated = new Map(overrides);
            for (const row of change.rows) updated.set(row.id, row.data);
            if (updated.size > Math.max(64, root.size / 4)) {
                const compacted = new Map(root);
                for (const [id, text] of updated) compacted.set(id, text);
                root = compacted;
                overrides = new Map();
            } else {
                overrides = updated;
            }
        } else {
            const order = messageOrderAfterChange(ids, change);
            if (!order) {
                return null;
            }
            ids = order.map((entry) => (typeof entry === "number" ? change.rows[entry].id : entry));
            const flattened = new Map(root);
            for (const [id, text] of overrides) flattened.set(id, text);
            for (const id of change.removed) flattened.delete(id);
            for (const row of change.rows) flattened.set(row.id, row.data);
            root = flattened;
            overrides = new Map();
            let rebuilt: Map<string, number> | null = new Map();
            for (const [index, id] of ids.entries()) {
                if (typeof id !== "string" || rebuilt.has(id)) {
                    rebuilt = null;
                    break;
                }
                rebuilt.set(id, index);
            }
            positions = rebuilt;
        }
    }
    if (ids.length !== change.count) {
        return null;
    }
    let { meta, metaDelta } = base;
    if (change.meta !== undefined) {
        metaDelta = change.metaFields ? { baseRevision: change.baseRevision, fields: change.metaFields } : undefined;
        // An exact delta lets us keep the stored text until a legacy or stale socket needs it.
        meta = metaDelta ? change.meta : projectedMetadata(change.meta);
    }
    return {
        revision: change.revision,
        meta,
        metaDelta,
        ids,
        positions,
        root,
        overrides,
    };
}

/** Project as a read does even for in-process writers with a `message` field or unusual number spelling. */
function projectedMetadata(stored: string): string {
    return JSON.stringify(chatMeta(JSON.parse(stored) as Chat));
}

type MetadataPatch =
    { meta?: Record<string, unknown>; metaFields?: never } | { meta?: never; metaFields: ChatMetaFields };

function metadataPatch(base: ChatBaseline, next: ChatBaseline, preferFields: boolean): MetadataPatch {
    if (base.meta === next.meta) return {};
    const delta = next.metaDelta;
    // Targeted writes only touch validated, representable fields. Another base can span multiple writes,
    // including one that reverted the first, so compare the projected values in that case.
    if (delta?.baseRevision === base.revision && preferFields)
        return { metaFields: JSON.parse(delta.fields) as ChatMetaFields };
    const meta = chatMeta(JSON.parse(next.meta) as Chat);
    if (delta?.baseRevision !== base.revision && (base.metaDelta || delta)) {
        const before = base.metaDelta ? projectedMetadata(base.meta) : base.meta;
        if (before === (delta ? JSON.stringify(meta) : next.meta)) return {};
    }
    return { meta };
}

/**
 * The change from the stored chat `base` to the stored chat `next` (a read's baseline, or the job's
 * working baseline), as a `chatPatch` body, or null when a patch cannot express it and the chat goes
 * whole: another incarnation or epoch, an older revision, a message of `next` without an id or with a
 * repeated one, or surviving messages in another order (a `replace` that reordered them).
 * `generated` messages are carried until a delivered event releases them (see `GenerationChatPatchEvent`).
 * A shared order and root limit comparisons to overridden and generated ids, emitted in stored
 * position order. Only the carried rows, and the metadata when it changed, are parsed (from `next`).
 */
export function diffChat(
    base: ChatBaseline,
    next: ChatBaseline,
    generated: ReadonlySet<string>,
    preferFields = false,
): (Pick<ChatPatchBody, "removed" | "messages" | "count"> & MetadataPatch) | null {
    const from = parseRevisionToken(base.revision);
    const to = parseRevisionToken(next.revision);
    if (!from || !to || from.epoch !== to.epoch || from.seq !== to.seq || from.revision > to.revision) {
        return null;
    }
    const ids = next.ids;
    if (base.ids === ids && base.root === next.root && next.positions) {
        const positions = next.positions;
        const candidates = new Set([...base.overrides.keys(), ...next.overrides.keys()]);
        for (const id of generated) {
            if (positions.has(id)) candidates.add(id);
        }
        const changed = [...candidates]
            .filter((id) => generated.has(id) || baselineText(base, id) !== baselineText(next, id))
            .sort((left, right) => positions.get(left)! - positions.get(right)!)
            .map((id) => {
                const position = positions.get(id)!;
                return {
                    after: position > 0 ? ids[position - 1] : null,
                    message: JSON.parse(baselineText(next, id)!),
                };
            });
        return {
            ...metadataPatch(base, next, preferFields),
            ...(changed.length > 0 ? { messages: changed } : {}),
            count: ids.length,
        };
    }
    const present = new Set<string>();
    for (const id of ids) {
        if (typeof id !== "string" || present.has(id)) {
            return null;
        }
        present.add(id);
    }
    const removed = base.ids.filter((id) => !present.has(id));
    // The surviving messages in the same relative order: a patch never moves a message.
    const survivorsBefore = base.ids.filter((id) => present.has(id));
    const survivorsAfter = ids.filter((id) => baselineText(base, id) !== undefined);
    if (survivorsBefore.some((id, index) => survivorsAfter[index] !== id)) {
        return null;
    }
    const changed: { after: string | null; message: unknown }[] = [];
    ids.forEach((id, index) => {
        const text = baselineText(next, id)!;
        if (generated.has(id) || baselineText(base, id) !== text) {
            changed.push({ after: index > 0 ? ids[index - 1] : null, message: JSON.parse(text) });
        }
    });
    return {
        ...metadataPatch(base, next, preferFields),
        ...(removed.length > 0 ? { removed } : {}),
        ...(changed.length > 0 ? { messages: changed } : {}),
        count: ids.length,
    };
}

/** The chat metadata fields a `chatWindows` read can leave out, in reporting order. */
const OMISSIBLE_META = ["memos", "oocLog"] as const;
type OmissibleMeta = (typeof OMISSIBLE_META)[number];

/**
 * How a job socket takes the job chat. `legacy` (no `chatView`) and `full` take it whole. `tail`
 * takes `chatWindow` events and never the whole chat: `tailFromMessageId` is the first row the
 * follower said it holds (absent: it named none), `omitMeta` the metadata fields its windows leave out.
 */
type SocketChatView =
    { kind: "legacy" | "full" } | { kind: "tail"; tailFromMessageId?: string; omitMeta: readonly OmissibleMeta[] };
type TailChatView = Extract<SocketChatView, { kind: "tail" }>;

/**
 * A chat view as a socket's query or a `resync` frame names it, or null when `chatView` is neither
 * `tail` nor `full`. A `tailFromMessageId` that is not a valid resource id counts as absent.
 * `omitMeta` is a list (anything else counts as absent): its known fields are kept once each, an
 * empty list omits nothing, and an absent one omits both fields.
 */
function parseChatView(chatView: unknown, tailFromMessageId: unknown, omitMeta: unknown): SocketChatView | null {
    if (chatView === "full") {
        return { kind: "full" };
    }
    if (chatView !== "tail") {
        return null;
    }
    return {
        kind: "tail",
        ...(isValidResourceId(tailFromMessageId) ? { tailFromMessageId } : {}),
        omitMeta: Array.isArray(omitMeta) ? OMISSIBLE_META.filter((field) => omitMeta.includes(field)) : OMISSIBLE_META,
    };
}

/**
 * What a `chatView=tail` socket holds of the job chat: the rows from `startIndex` on in stored order
 * (`rowIds`; `firstRowId` is the first, null for none), through the newest row unless `hasNewer`,
 * and the metadata without `omittedMeta`. Never changed in place.
 */
export type SocketWindowCoverage = {
    startIndex: number;
    hasNewer: boolean;
    rowIds: Set<string>;
    firstRowId: string | null;
    omittedMeta: ReadonlySet<OmissibleMeta>;
};

/**
 * Whether a tab that holds `coverage` can apply the patch `event` to its window. The tab refuses a patch on
 * a window when a removed row or a row's `after` is not among its rows (`localWindowPatch` in
 * `src/ts/storage/chatStore.svelte.ts`); this check is never looser. It holds when the window
 * reaches the newest row, every removed id is held, each row's `after` is held once the removed
 * ids left and the earlier rows of the patch arrived (null only for a window that starts the chat),
 * a `streamed` row is already held, and the metadata change neither comes whole while a field is
 * omitted nor names an omitted field.
 */
export function patchFitsCoverage(event: GenerationChatPatchEvent, coverage: SocketWindowCoverage): boolean {
    if (coverage.hasNewer) {
        return false;
    }
    const removed = event.removed ?? [];
    if (removed.some((id) => !coverage.rowIds.has(id))) {
        return false;
    }
    // Copied only when the patch changes which rows are held: a checkpoint rewrites held rows.
    let held: ReadonlySet<string> = coverage.rowIds;
    const changing = () => {
        if (held === coverage.rowIds) {
            held = new Set(coverage.rowIds);
        }
        return held as Set<string>;
    };
    for (const id of removed) {
        changing().delete(id);
    }
    for (const entry of event.messages ?? []) {
        if (entry.after === null ? coverage.startIndex !== 0 : !held.has(entry.after)) {
            return false;
        }
        if ("streamed" in entry) {
            if (!coverage.rowIds.has(entry.id)) {
                return false;
            }
            continue;
        }
        const id = (entry.message as { chatId?: unknown } | null)?.chatId;
        if (typeof id !== "string") {
            return false;
        }
        if (!held.has(id)) {
            changing().add(id);
        }
    }
    if (coverage.omittedMeta.size > 0) {
        if (event.meta !== undefined) {
            return false;
        }
        const fields = event.metaFields;
        const named = fields
            ? [
                  ...Object.keys(fields.set),
                  ...fields.remove,
                  ...Object.keys(fields.merge ?? {}),
                  ...Object.keys(fields.mergeUnset ?? {}),
              ]
            : [];
        if (named.some((field) => coverage.omittedMeta.has(field as OmissibleMeta))) {
            return false;
        }
    }
    return true;
}

/**
 * `coverage` once its socket took the fitting patch `event`, whose result is `baseline`: the same
 * start, and the rows from there on in `baseline`'s order. A patch that neither removed nor added a
 * row leaves the coverage as it is.
 */
function coverageAfterPatch(
    coverage: SocketWindowCoverage,
    event: GenerationChatPatchEvent,
    baseline: ChatBaseline,
): SocketWindowCoverage {
    const sameRows =
        !event.removed?.length &&
        (event.messages ?? []).every(
            (entry) => "streamed" in entry || coverage.rowIds.has((entry.message as { chatId: string }).chatId),
        );
    if (sameRows) {
        return coverage;
    }
    const ids = baseline.ids.slice(coverage.startIndex);
    return { ...coverage, rowIds: new Set(ids), firstRowId: ids[0] ?? null };
}

/**
 * The coverage of a tail socket that attached holding `baseline`'s revision: the rows from the
 * view's `tailFromMessageId` on. Null when the view names no row or `baseline` cannot place it.
 */
function coverageFromAnchor(baseline: ChatBaseline, view: TailChatView): SocketWindowCoverage | null {
    const anchor = view.tailFromMessageId;
    const startIndex = anchor === undefined ? undefined : baseline.positions?.get(anchor);
    if (anchor === undefined || startIndex === undefined) {
        return null;
    }
    return {
        startIndex,
        hasNewer: false,
        rowIds: new Set(baseline.ids.slice(startIndex)),
        firstRowId: anchor,
        omittedMeta: new Set(view.omitMeta),
    };
}

const abortMessages: Record<GenerationErrorReason, { status: number; message: string }> = {
    aborted: { status: 499, message: "The generation was aborted" },
    shutdown: { status: 503, message: "The server is shutting down" },
    maintenance: { status: 503, message: "A restore or import is replacing the data" },
    timeout: { status: 504, message: "The generation took too long" },
    failed: { status: 500, message: "The generation failed" },
};

/**
 * The generation job registry: admission (one running job per chat), the owner and viewer sockets, the job's
 * writes (`writeAsJob` with the generation lock), and the lifecycle. Every abort fixes one
 * deadline (`abortGraceMs`, `JOB_ABORT_GRACE_MS` by default); a job is finalized once: its token dies,
 * its locks and chat slot are released, its chat's hydration and one terminal event are sent, and `finished`
 * resolves. Shutdown aborts every job at `beginShutdown`; a restore or import aborts them from
 * `withMaintenance` and waits for their end while writes are still open, so an abort checkpoint
 * lands before the data is replaced and no old job can write afterwards.
 * The default `server/src/jobs/channel.ts` hub shares `now` with the registry's owner clock.
 */
export function createGenerationJobs(options: {
    store: ResourceStore;
    kinds: ResourceKindRegistry;
    gate: MaintenanceGate;
    snapshots: SnapshotManager;
    lock: GenerationLock;
    /** The JWT check for the socket handshake. */
    authorize: (token: string | undefined) => Promise<boolean>;
    runner: GenerationRunner;
    /** Runs after a send, continue or reroll job ends done. A throw is only logged. */
    onChatJobDone?: (characterId: string, chatId: string, kind: GenerationKind) => void;
    /** Runs once on every end, including a forced end with a pending runner; a throw is only logged. */
    onJobEnded?: (jobId: string) => void;
    /** The channel hub (tests inject one with a fake clock). */
    hub?: ChannelHub;
    /**
     * The diagnostics journal: a `job` event at admission and at the end (with `timings`, the end
     * carries the timing's stage and meter totals), and the caught faults.
     */
    diagnostics?: DiagnosticsRecorder;
    /** Best-effort disk receipts; memory remains authoritative. */
    receipts?: GenerationReceipts;
    /**
     * The request history's job rows: one begun at every admission and finished at the job's end
     * with its outcome and its timing (stage spans and the runner's meters). The store never throws.
     */
    timings?: Pick<RequestHistory, "beginJob" | "finishJob">;
    /** The monotonic clock of a job's timing (default `performance.now`). */
    timingClock?: () => number;
    /**
     * How long an aborted runner may take before the job is ended for it (default JOB_ABORT_GRACE_MS;
     * tests raise it).
     */
    abortGraceMs?: number;
    /**
     * Owner absence allowance (default OWNER_ABSENT_MS); `server/src/app.ts` forwards the test option
     * generationOwnerAbsentMs.
     */
    ownerAbsentMs?: number;
    /**
     * Negotiated socket silence allowance (default OWNER_SILENT_MS); `server/src/app.ts` forwards the
     * test option generationOwnerSilentMs.
     */
    ownerSilentMs?: number;
    handoffOfferDelayMs?: number;
    handoffTicketMs?: number;
    /** Publishes content-free open/closed offers to the live-update feed. */
    publishHandoff?: (event: { type: "handoff" } & HandoffOffer) => void;
    /** Publishes content-free running/ended job progress to the live-update feed. */
    publishGeneration?: (event: Extract<EventFeedFrame, { type: "generation" }>) => void;
    /** Synchronous current-owner name lookup for role events; missing, empty or throwing lookups omit the name. */
    clientName?: (clientId: string) => string | undefined;
    /** Clock for job timestamps, owner liveness, channel deadlines and identity retention (defaults to Date.now). */
    now?: () => number;
}) {
    const { store, kinds, gate, snapshots, lock, authorize, diagnostics, receipts } = options;
    const abortGraceMs = options.abortGraceMs ?? JOB_ABORT_GRACE_MS;
    const ownerAbsentMs = options.ownerAbsentMs ?? OWNER_ABSENT_MS;
    const ownerSilentMs = options.ownerSilentMs ?? OWNER_SILENT_MS;
    const handoffOfferDelayMs = options.handoffOfferDelayMs ?? HANDOFF_OFFER_DELAY_MS;
    const handoffTicketMs = options.handoffTicketMs ?? HANDOFF_TICKET_MS;
    const clock = options.now ?? (() => Date.now());
    const timings = options.timings;
    const timingClock = options.timingClock ?? (() => performance.now());
    const runner = options.runner;
    const hub = options.hub ?? createChannelHub({ now: clock });
    const jobs = new Map<string, Job>();
    const liveness = new WeakMap<WebSocket, { lastFrameAt: number; timer: ReturnType<typeof setTimeout> | null }>();
    /**
     * Sockets that advertised `hydration=patch` (the `hydration` query): their tab reads the job
     * chat itself when a callback's receipt names a revision it does not hold, so the callback
     * barrier sends them the chat only as it changed (`hydrateAll`).
     */
    const patchHydration = new WeakSet<WebSocket>();
    const socketClients = new WeakMap<WebSocket, string>();
    /** Sockets that can reconstruct raw checkpoint rows from their stream buffers (`rows=streamed`). */
    const streamedRows = new WeakSet<WebSocket>();
    const fieldMetadata = new WeakSet<WebSocket>();
    const recordReceipts = new WeakSet<WebSocket>();
    const replySeeded = new WeakSet<WebSocket>();
    /** Each socket's negotiated chat view (`chatView`, or its last `resync` naming one); none means `legacy`. */
    const socketViews = new WeakMap<WebSocket, SocketChatView>();
    /**
     * Recovery may put one follower ahead of the others. Each next patch starts at its own copy.
     * `baseline` is the whole stored chat at the delivered revision, for a tail socket too (one
     * source for `diffChat` and the stream reference proofs); `coverage` says which of it that
     * socket holds. `baseline` is null only for a tail socket served from `chatWindows` after the
     * job ended, which builds no whole baseline. `streaming` is the JSON text of the streaming list
     * the socket holds with that copy, or `STREAMING_UNKNOWN`; it is only compared for equality.
     */
    const socketChats = new WeakMap<
        WebSocket,
        { baseline: ChatBaseline | null; streaming: string; coverage?: SocketWindowCoverage }
    >();
    /**
     * The `streaming` of a copy the tab said it holds while its streaming list is not known to
     * match the job's: the empty string equals no list's JSON text, so no delivery is skipped on it.
     */
    const STREAMING_UNKNOWN = "";
    /** The socket's view when it negotiated `chatView=tail`, else null. */
    const tailViewOf = (ws: WebSocket): TailChatView | null => {
        const view = socketViews.get(ws);
        return view?.kind === "tail" ? view : null;
    };
    /** Chat → its running job. */
    const chatSlots = new Map<string, string>();
    const wsServer = new WebSocketServer({ noServer: true, maxPayload: MAX_JOB_SOCKET_PAYLOAD_BYTES });
    let closed = false;
    let disposed = false;
    let maintenancePending = 0;
    let gcTimer: ReturnType<typeof setInterval> | null = null;
    /** The kept outcomes of collected jobs, oldest first (`KEPT_OUTCOME_MS`), all of `keptEpoch`. */
    const kept = new Map<
        string,
        TerminalReaders & {
            keptAt: number;
            status: GenerationStatus;
            requestId?: string;
            fingerprint: string | null;
            everHandedOff: boolean;
        }
    >();
    /** Request id → current-epoch job id, including ended jobs until collection moves their identity to kept. */
    const requestJobs = new Map<string, string>();
    /** Cancelled request id → first cancellation time, oldest first; bounded and cleared on epoch changes. */
    const cancelledRequests = new Map<string, number>();
    let keptEpoch = store.epoch();

    /** A `job` event to the journal; a recorder's throw never reaches the job. */
    const record = (input: DiagnosticEventInput) => recordSafely(diagnostics, input);

    /**
     * Starts absence only when the last effective socket leaves; a superseded socket's close
     * changes nothing. The channel is re-armed, without aborting callback-free work in the job.
     */
    function removeOwner(job: Job, ws: WebSocket, at: number) {
        const live = liveness.get(ws);
        if (live?.timer) clearTimeout(live.timer);
        if (!job.sockets.delete(ws)) return;
        if (job.sockets.size === 0) {
            job.ownerAbsentSince = at;
            job.channelLink.ownerChanged();
            armOffer(job);
        }
    }

    /**
     * Silence ends ownership and starts absence at its deadline, even when detection is late.
     * Socket events, sends and owner-presence reads (including MCP's) check it too: a late frame
     * cannot revive an expired socket while its timer is delayed.
     */
    function expireSilentOwners(job: Job) {
        let dropped = false;
        for (const ws of job.sockets) {
            const live = liveness.get(ws);
            if (live && clock() >= live.lastFrameAt + ownerSilentMs) {
                removeOwner(job, ws, live.lastFrameAt + ownerSilentMs);
                dropped = true;
                ws.close();
            }
        }
        if (dropped) job.channelLink.expireOverdue();
    }

    function ownerAttached(job: Job): boolean {
        expireSilentOwners(job);
        return job.sockets.size > 0;
    }

    function armSilence(job: Job, ws: WebSocket) {
        const live = liveness.get(ws);
        if (!live || !job.sockets.has(ws)) return;
        if (live.timer) clearTimeout(live.timer);
        live.timer = setTimeout(
            () => {
                live.timer = null;
                expireSilentOwners(job);
                armSilence(job, ws);
            },
            Math.max(1, live.lastFrameAt + ownerSilentMs - clock()),
        );
        live.timer.unref?.();
    }

    const noticeAudience: Record<GenerationNotice["kind"], NoticeAudience> = {
        alertNormal: "owner",
        alertError: "owner",
        alertToast: "owner",
        alertMd: "owner",
        openURL: "owner",
        emotion: "all",
        progress: "all",
        memoryProgress: "all",
        translating: "all",
        reloadChat: "all",
        reloadDisplay: "all",
        updateGUI: "all",
        tts: "creator",
        notification: "creator",
    };

    const allSockets = (job: Job) => [...job.sockets, ...job.viewers];

    /** `except` names sockets a `resource` skips (they take that record in another form). */
    function send(job: Job, event: GenerationEvent, except?: (ws: WebSocket) => boolean): boolean {
        const audience =
            event.type === "notice"
                ? noticeAudience[event.kind]
                : event.type === "callback" ||
                    event.type === "question" ||
                    event.type === "cancel" ||
                    event.type === "chunkResync"
                  ? "owner"
                  : "all";
        if (event.type === "resource") {
            expireSilentOwners(job);
            let taken = false;
            const text = JSON.stringify(event);
            const bytes = Buffer.byteLength(text);
            for (const ws of allSockets(job)) {
                if (!except?.(ws)) taken = sendResource(job, ws, event, text, bytes) || taken;
            }
            return taken;
        }
        return sendText(job, JSON.stringify(event), audience);
    }

    function sendResource(
        job: Job,
        ws: WebSocket,
        event: GenerationEvent,
        text = JSON.stringify(event),
        bytes = Buffer.byteLength(text),
    ): boolean {
        // A record can exceed the cap by itself; stage, retry and reply events stay ordinary frames.
        const taken = sendSocket(job, ws, text, bytes, event.type === "resource");
        if (taken && event.type === "resource") {
            let records = job.sentRecords.get(ws);
            if (!records) job.sentRecords.set(ws, (records = new Map()));
            records.set(recordKey(event), sentRecordOf(event));
            if (records.size > MAX_TRACKED_REFS) records.delete(records.keys().next().value!);
        }
        return taken;
    }

    /**
     * Whether the socket took this very copy of the record (the revision, and a chat's `streaming`
     * list), so the event would bring it nothing new.
     */
    function holdsRecord(job: Job, ws: WebSocket, event: GenerationEvent): boolean {
        if (event.type !== "resource") return false;
        const sent = job.sentRecords.get(ws)?.get(recordKey(event));
        const copy = sentRecordOf(event);
        return sent !== undefined && sent.revision === copy.revision && sent.streaming === copy.streaming;
    }

    /**
     * Measures UTF-8 bytes once for the fan-out; each socket admits the frame within its buffer cap.
     * A failing or over-cap socket never stops the others; the result says whether an eligible socket took it.
     */
    function sendText(job: Job, text: string, audience: NoticeAudience = "all"): boolean {
        expireSilentOwners(job);
        const bytes = Buffer.byteLength(text);
        let taken = false;
        for (const ws of audience === "owner" ? job.sockets : allSockets(job)) {
            if (audience === "creator" && socketClients.get(ws) !== job.clientId) continue;
            taken = sendSocket(job, ws, text, bytes) || taken;
        }
        return taken;
    }

    /**
     * An empty queue can take one oversized snapshot: a chat or window, or any other record. Until
     * its write completes, count the subsequent frames against the normal limit separately:
     * bufferedAmount includes the snapshot itself. Never grant a second exception while one is pending.
     */
    const bytesAfterSnapshot = new WeakMap<WebSocket, number>();
    function sendSocket(
        job: Job,
        ws: WebSocket,
        text: string,
        bytes = Buffer.byteLength(text),
        snapshot = false,
    ): boolean {
        try {
            if (ws.readyState !== ws.OPEN) return false;
            const following = bytesAfterSnapshot.get(ws);
            const buffered = following ?? ws.bufferedAmount;
            if ((following !== undefined || buffered > 0) && buffered + bytes > MAX_BUFFERED_BYTES) {
                ws.terminate();
                return false;
            }
            if (snapshot && bytes > MAX_BUFFERED_BYTES) {
                bytesAfterSnapshot.set(ws, 0);
                ws.send(text, () => bytesAfterSnapshot.delete(ws));
            } else {
                if (following !== undefined) bytesAfterSnapshot.set(ws, following + bytes);
                ws.send(text);
            }
            return true;
        } catch (error) {
            bytesAfterSnapshot.delete(ws);
            logEvent("generation.socketSend", { job: job.id }, error, diagnostics);
            return false;
        }
    }

    /**
     * Every socket sees the current owner's name, including self and pending viewers before promotion.
     * The synchronous presence lookup is best effort: an unavailable name never delays or prevents a role event.
     */
    function roleEvent(job: Job, ws: WebSocket): GenerationEvent {
        let clientName: string | undefined;
        try {
            clientName = options.clientName?.(job.ownerClientId);
        } catch {
            // Presence lookup failure must not interfere with ownership or callback delivery.
        }
        return {
            type: "handoff",
            epoch: job.epoch,
            owner: job.sockets.has(ws) ? "self" : "other",
            ...(typeof clientName === "string" && clientName ? { clientName } : {}),
            ...(job.pendingTakeover?.ws === ws ? { pending: true as const } : {}),
        };
    }

    function sendRoles(job: Job) {
        for (const ws of allSockets(job)) sendSocket(job, ws, JSON.stringify(roleEvent(job, ws)));
    }

    function canHandoff(job: Job): boolean {
        return (
            !closed &&
            !disposed &&
            !maintenancePending &&
            !gate.active &&
            !job.abortReason &&
            !job.ended &&
            !job.channelLink.closed &&
            job.epoch === store.epoch()
        );
    }

    function publishOffer(offer: HandoffOffer) {
        try {
            options.publishHandoff?.({ type: "handoff", ...offer });
        } catch (error) {
            logEvent("generation.handoffPublish", { job: offer.jobId }, error, diagnostics);
        }
    }

    function progressEntry(job: Job): GenerationProgressEntry {
        return {
            jobId: job.id,
            characterId: job.context.characterId,
            chatId: job.context.chatId,
            kind: job.kind,
            clientId: job.clientId,
            startedAt: job.startedAt,
            at: clock(),
            ...(job.stage !== null ? { stage: job.stage } : {}),
            ...(job.retry !== null ? { retry: job.retry } : {}),
            ...(job.output ? { output: job.output } : {}),
        };
    }

    function clearOutputTimer(job: Job) {
        const timer = job.outputTimer;
        job.outputTimer = null;
        try {
            if (timer !== null) clearTimeout(timer);
        } catch (error) {
            logEvent("generation.progressPublish", { job: job.id }, error, diagnostics);
        }
    }

    function publishProgress(job: Job, state: "running" | "ended" = "running") {
        try {
            if (job.epoch !== store.epoch() || (state === "running" && job.ended)) return;
            clearOutputTimer(job);
            if (state === "running") job.lastProgressAt = clock();
            options.publishGeneration?.(
                state === "running"
                    ? { type: "generation", epoch: job.epoch, state, ...progressEntry(job) }
                    : {
                          type: "generation",
                          epoch: job.epoch,
                          state,
                          jobId: job.id,
                          characterId: job.context.characterId,
                          chatId: job.context.chatId,
                      },
            );
        } catch (error) {
            logEvent("generation.progressPublish", { job: job.id }, error, diagnostics);
        }
    }

    /** Output never flushes a job write; a single timer publishes the latest state after the interval. */
    function publishOutputProgress(job: Job) {
        try {
            if (job.ended || job.epoch !== store.epoch()) return;
            const delay = GENERATION_PROGRESS_INTERVAL_MS - (clock() - job.lastProgressAt);
            if (delay <= 0) {
                publishProgress(job);
            } else if (job.outputTimer === null) {
                job.outputTimer = setTimeout(() => {
                    job.outputTimer = null;
                    publishOutputProgress(job);
                }, delay);
                job.outputTimer.unref?.();
            }
        } catch (error) {
            logEvent("generation.progressPublish", { job: job.id }, error, diagnostics);
        }
    }

    function closeOffer(job: Job) {
        const offer = job.offer;
        job.offer = null;
        if (offer) publishOffer({ ...offer, state: "closed" });
    }

    function openOffer(job: Job, reason: HandoffOffer["reason"], target?: string) {
        if (!canHandoff(job) || job.ticket || job.pendingTakeover) return;
        closeOffer(job);
        if (reason !== "requested" || !target) job.requestedAt = null;
        job.offer = {
            epoch: job.epoch,
            jobId: job.id,
            characterId: job.context.characterId,
            chatId: job.context.chatId,
            state: "open",
            reason,
            ...(target ? { target } : {}),
        };
        publishOffer(job.offer);
    }

    /**
     * An open offer turns absent one offer delay after owner absence; a targeted request counts
     * from the later of its opening or owner absence.
     */
    function absentOfferAt(job: Job, offer: HandoffOffer | null): number | null {
        if (job.ownerAbsentSince === null) return null;
        const since =
            offer?.reason === "requested" && offer.target
                ? Math.max(job.ownerAbsentSince, job.requestedAt ?? job.ownerAbsentSince)
                : job.ownerAbsentSince;
        return since + handoffOfferDelayMs;
    }

    /**
     * Callers refresh owner liveness before releasing the claim. Any offer past its absent deadline
     * reopens directly as absent; an earlier release keeps its reason, target, and deadline.
     */
    function reopenOffer(job: Job, offer: HandoffOffer) {
        const absentAt = absentOfferAt(job, offer);
        const absentDue = absentAt !== null && clock() >= absentAt;
        if (canHandoff(job)) {
            if (absentDue) {
                openOffer(job, "absent");
            } else if (offer.reason !== "absent") {
                openOffer(job, offer.reason, offer.target);
            }
        }
        armOffer(job);
    }

    function expireTicket(job: Job) {
        const ticket = job.ticket;
        if (!ticket || clock() < ticket.until) return;
        // Keep the claim while silence detection can re-arm offers through removeOwner.
        expireSilentOwners(job);
        if (ticket.timer) clearTimeout(ticket.timer);
        job.ticket = null;
        reopenOffer(job, ticket.offer);
    }

    /**
     * With no offer, or an unclaimed preferred or requested one, an absent offer opens one offer
     * delay after owner absence; a targeted request counts from the later of its opening or owner
     * absence. Tickets and pending takeovers keep their claim. Timers only wake checks;
     * absence starts at the effective removal time, even if detected late.
     */
    function armOffer(job: Job) {
        if (job.offerTimer) clearTimeout(job.offerTimer);
        job.offerTimer = null;
        if (!canHandoff(job) || job.ownerAbsentSince === null || job.ticket || job.pendingTakeover) return;
        if (job.offer?.reason === "absent") return;
        const remaining = absentOfferAt(job, job.offer)! - clock();
        if (remaining <= 0) {
            openOffer(job, "absent");
            return;
        }
        job.offerTimer = setTimeout(() => {
            job.offerTimer = null;
            armOffer(job);
        }, remaining);
        job.offerTimer.unref?.();
    }

    function clearHandoff(job: Job) {
        if (job.offerTimer) clearTimeout(job.offerTimer);
        if (job.ticket?.timer) clearTimeout(job.ticket.timer);
        if (job.switchTimer) clearTimeout(job.switchTimer);
        job.offerTimer = null;
        job.ticket = null;
        job.switchTimer = null;
        job.pendingTakeover = null;
        job.requestedAt = null;
        closeOffer(job);
    }

    function attachedAudiences(job: Job): NoticeAudience[] {
        return [
            "all",
            ...(job.sockets.size ? ["owner" as const] : []),
            ...(allSockets(job).some((ws) => socketClients.get(ws) === job.clientId && ws.readyState === ws.OPEN)
                ? ["creator" as const]
                : []),
        ];
    }

    /**
     * Never switch inside settlement: its promise continuation must first keep the reply or end
     * the job. The next enqueue switches before selecting a lane; otherwise a timer after the
     * continuation does it. Queued roots stay paused meanwhile, including settlement's own pump.
     */
    function scheduleSwitch(job: Job) {
        // Arm after the settlement stack unwinds, including when a clock batches timer wakeups.
        queueMicrotask(() => {
            if (!job.pendingTakeover || job.switchTimer || !canHandoff(job)) return;
            job.switchTimer = setTimeout(() => {
                job.switchTimer = null;
                switchOwner(job);
            }, 0);
            job.switchTimer.unref?.();
        });
    }

    function switchOwner(job: Job, snapshot?: () => void): boolean {
        const pending = job.pendingTakeover;
        if (
            !pending ||
            !canHandoff(job) ||
            job.channelLink.settling ||
            job.channelLink.hasDeliveredRequests() ||
            pending.ws.readyState !== pending.ws.OPEN
        )
            return false;
        if (job.switchTimer) clearTimeout(job.switchTimer);
        job.switchTimer = null;
        for (const ws of job.sockets) {
            const live = liveness.get(ws);
            if (live?.timer) clearTimeout(live.timer);
            if (live) live.timer = null;
            job.viewers.add(ws);
        }
        job.sockets.clear();
        job.viewers.delete(pending.ws);
        job.sockets.add(pending.ws);
        if (job.ownerClientId !== pending.clientId) job.everHandedOff = true;
        job.ownerClientId = pending.clientId;
        job.ownerAbsentSince = null;
        job.pendingTakeover = null;
        const live = liveness.get(pending.ws);
        if (live) {
            live.lastFrameAt = clock();
            armSilence(job, pending.ws);
        }
        armOffer(job);
        sendRoles(job);
        deliverJobChat(job, "whole", undefined, [pending.ws]);
        snapshot?.();
        // Transfer pumps both lanes only after roles and the new owner's chat recovery (whole, or its window) are sent.
        job.channelLink.transferOwner(pending.clientId, attachedAudiences(job));
        job.channelLink.ownerChanged();
        return true;
    }

    /** The chat as stored now, or null (gone, another epoch, or the store closed during shutdown). */
    function readChat(
        job: Job,
        characterId: string,
        id: string,
        messageTexts?: Map<string, string>,
    ): { revision: string; data: Chat } | null {
        try {
            if (store.epoch() !== job.epoch) {
                return null;
            }
            const chat = store.readChatSource(characterId, id, messageTexts);
            return chat.revision !== null ? chat : null;
        } catch {
            // The store closed during shutdown: nothing more to hydrate.
            return null;
        }
    }

    /** The chat's stored revision (no metadata or message read), or null as `readChat`. */
    function readChatRevision(job: Job, characterId: string, id: string): string | null {
        try {
            return store.epoch() === job.epoch ? store.chatRevision(characterId, id) : null;
        } catch {
            // The store closed during shutdown: nothing more to hydrate.
            return null;
        }
    }

    /**
     * The job's messages still generating in a chat: the client keeps their streamed text over a
     * copy, and takes the stored text of every other message of the job.
     */
    function streamingIn(job: Job, characterId: string, id: string) {
        return lock
            .ownedBy(job.token)
            .filter((ref) => ref.characterId === characterId && ref.chatId === id)
            .map((ref) => {
                const mark = job.watermarks.get(ref.messageId);
                return {
                    messageId: ref.messageId,
                    generationId: ref.generationId,
                    seq: mark?.generationId === ref.generationId ? mark.seq : 0,
                };
            });
    }

    /**
     * Every message of a chat a generation job owns (any job, as the change feed announces them), each
     * with the newest chunk its owner's stored text includes (as `streamingIn`).
     */
    function chatStreaming(characterId: string, chatId: string): ChatStreaming {
        return {
            characterId,
            id: chatId,
            streaming: lock.ownedIn(characterId, chatId).map((owner) => {
                const mark = jobs.get(owner.jobId)?.watermarks.get(owner.messageId);
                return {
                    messageId: owner.messageId,
                    generationId: owner.generationId,
                    seq: mark?.generationId === owner.generationId ? mark.seq : 0,
                };
            }),
        };
    }

    /** The chat's current server copy as a `resource` event, or null (gone, or another epoch). */
    function chatEvent(job: Job, characterId: string, id: string): GenerationEvent | null {
        const chat = readChat(job, characterId, id);
        return chat ? wholeChatEvent(job, characterId, id, chat) : null;
    }

    function wholeChatEvent(
        job: Job,
        characterId: string,
        id: string,
        chat: { revision: string; data: Chat },
    ): GenerationEvent {
        return {
            type: "resource",
            epoch: job.epoch,
            kind: "chats",
            characterId,
            id,
            revision: chat.revision,
            data: chat.data,
            streaming: streamingIn(job, characterId, id),
        };
    }

    /**
     * The job chat as an event, with the baseline it becomes once a socket takes it: a `chatPatch`
     * from `sentChat` when `mode` is `patch` and a patch can express the change (`diffChat`), else
     * the whole chat. Null when the chat is gone.
     *
     * A patch while the stored revision is still the working baseline's (`workingChat`) is diffed
     * against that baseline: one revision read (none when the caller passes the `stored` revision it
     * just read), and only the carried rows parsed. Otherwise the chat is read whole, and that read
     * becomes the working baseline while the job runs.
     */
    function jobChatEvent(
        job: Job,
        mode: "patch" | "whole",
        stored?: string,
        patchBase: ChatBaseline | null = job.sentChat,
    ): {
        event: GenerationEvent;
        streamedEvent?: () => GenerationChatPatchEvent;
        baseline: ChatBaseline;
    } | null {
        const { characterId, chatId } = job.context;
        const base = mode === "patch" ? patchBase : null;
        const working = job.workingChat;
        if (base && working) {
            const revision = stored ?? readChatRevision(job, characterId, chatId);
            if (revision === null) {
                return null;
            }
            // A diff that cannot be a patch (survivors reordered) goes whole from the read below.
            const diff = revision === working.revision ? diffChat(base, working, job.generated, true) : null;
            if (diff) {
                return { ...chatPatchEvent(job, base, working.revision, diff), baseline: working };
            }
        }
        const messageTexts = new Map<string, string>();
        const chat = readChat(job, characterId, chatId, messageTexts);
        if (!chat) {
            return null;
        }
        const baseline = chatBaseline(chat.revision, chat.data, messageTexts);
        if (!job.ended) {
            job.workingChat = baseline;
        }
        const diff = base ? diffChat(base, baseline, job.generated) : null;
        if (base && diff) {
            return { ...chatPatchEvent(job, base, chat.revision, diff), baseline };
        }
        return { event: wholeChatEvent(job, characterId, chatId, chat), baseline };
    }

    function chatPatchEvent(
        job: Job,
        base: ChatBaseline,
        revision: string,
        diff: NonNullable<ReturnType<typeof diffChat>>,
    ): { event: GenerationChatPatchEvent; streamedEvent: () => GenerationChatPatchEvent } {
        const { characterId, chatId } = job.context;
        const streaming = streamingIn(job, characterId, chatId);
        const event: GenerationChatPatchEvent = {
            type: "chatPatch",
            epoch: job.epoch,
            characterId,
            id: chatId,
            baseRevision: base.revision,
            revision,
            ...diff,
            streaming,
        };
        return {
            event,
            // Stream references require the socket to have received its initial reply snapshot.
            streamedEvent() {
                if (!diff.messages) return event;
                const live = new Map(streaming.map((entry) => [entry.messageId, entry]));
                let converted = false;
                const messages = diff.messages.map((entry) => {
                    const row = entry.message as Chat["message"][number];
                    const id = row.chatId!;
                    const mark = job.watermarks.get(id);
                    const active = live.get(id);
                    const before = baselineText(base, id);
                    if (
                        !job.generated.has(id) ||
                        before === undefined ||
                        !mark?.raw ||
                        !active ||
                        active.generationId !== mark.generationId ||
                        active.seq !== mark.seq ||
                        row.data !== mark.rawText
                    ) {
                        return entry;
                    }
                    const { data: _beforeData, ...beforeFields } = JSON.parse(before) as Chat["message"][number];
                    const { data: _data, ...fields } = row;
                    if (!isDeepStrictEqual(fields, beforeFields)) return entry;
                    converted = true;
                    return { after: entry.after, id, streamed: { generationId: mark.generationId, seq: mark.seq } };
                });
                return converted ? { ...event, messages } : event;
            },
        };
    }

    /**
     * The current `accepted` with the newest chunk's text, while its generation still owns the message
     * (a final reply is in the job chat, and its streamed text would be older); a command job's,
     * which has no message; null once the job ended.
     */
    function currentReply(job: Job): GenerationEvent | null {
        const current = job.current;
        if (!current || job.ended) {
            return null;
        }
        if (!current.messageId) {
            return current;
        }
        const owner = lock.ownerOf({
            characterId: job.context.characterId,
            chatId: job.context.chatId,
            messageId: current.messageId,
        });
        return owner?.token === job.token && owner.generationId === current.generationId ? current : null;
    }

    /**
     * The job chat's window for a `chatView=tail` socket, as a `chatWindow` event with the coverage
     * the socket holds once it takes it; null when the chat is gone (as `readChat`).
     *
     * One `chatWindows` read: the rows from the first row the socket holds (`coverage`, else the
     * row its view named) through the newest, or the chat's last rows when it holds none. The rows
     * the job is still generating (`streamingIn`) belong in the window: when one that is stored lies
     * outside it, the window is read once more from the earliest such row on (`fromMessageId`), and
     * reports `hasNewer` as that read found it. `full`, the whole chat's baseline when the caller
     * has one, gives those rows' stored order; without it the first read stands. A finished row of
     * the job outside the window is left out: a socket that does not hold it needs no final state.
     */
    function chatWindowEvent(
        job: Job,
        view: TailChatView,
        coverage: SocketWindowCoverage | undefined,
        full: ChatBaseline | null,
    ): { event: GenerationChatWindowEvent; coverage: SocketWindowCoverage } | null {
        const { characterId, chatId } = job.context;
        const omitMeta = [...view.omitMeta];
        const read = (range: Pick<ChatWindowRequest, "tailFromMessageId" | "fromMessageId" | "limit">) => {
            try {
                if (store.epoch() !== job.epoch) {
                    return null;
                }
                const found = store.readRefs([], { chatWindows: [{ characterId, id: chatId, ...range, omitMeta }] })
                    .chatWindows?.[0];
                return found && found.revision !== null ? found : null;
            } catch {
                // The store closed during shutdown: nothing more to hydrate.
                return null;
            }
        };
        const anchor = coverage?.firstRowId ?? view.tailFromMessageId;
        let found = read(anchor ? { tailFromMessageId: anchor, limit: 2000 } : { limit: 80 });
        if (!found) {
            return null;
        }
        const streaming = streamingIn(job, characterId, chatId);
        const positions = full?.positions;
        if (positions && streaming.length > 0) {
            const held = new Set(found.data.message.map((message) => message.chatId));
            const stored = streaming
                .flatMap(({ messageId }) => {
                    const at = positions.get(messageId);
                    return at === undefined ? [] : [{ id: messageId, at }];
                })
                .sort((left, right) => left.at - right.at);
            const missing = stored.filter((entry) => !held.has(entry.id));
            if (missing.length > 0) {
                // One read admits at most 2000 rows forward. When the generating rows span more,
                // the current reply's row starts the window.
                const current = missing.find((entry) => entry.id === job.current?.messageId);
                const from = current && stored[stored.length - 1].at - missing[0].at >= 2000 ? current : missing[0];
                found = read({ fromMessageId: from.id, limit: 2000 }) ?? found;
            }
        }
        const rows = found.data.message.flatMap((message) =>
            typeof message.chatId === "string" ? [message.chatId] : [],
        );
        return {
            event: {
                type: "chatWindow",
                epoch: job.epoch,
                characterId,
                id: chatId,
                revision: found.revision,
                data: found.data,
                startIndex: found.startIndex,
                totalMessages: found.totalMessages,
                hasOlder: found.hasOlder,
                hasNewer: found.hasNewer,
                omittedMeta: found.omittedMeta,
                memoCount: found.memoCount,
                oocCount: found.oocCount,
                streaming,
            },
            coverage: {
                startIndex: found.startIndex,
                hasNewer: found.hasNewer,
                rowIds: new Set(rows),
                firstRowId: rows[0] ?? null,
                omittedMeta: new Set(found.omittedMeta),
            },
        };
    }

    /**
     * Sends the job chat to every socket, or to `targets` alone (a recovery, local to its
     * sockets), and returns one event built for the stored chat, which names the revision for the
     * callers' receipt; null when the chat is gone.
     *
     * `mode` asks for a patch from each socket's delivered copy (`patch`) or for a snapshot
     * (`whole`); a function answers per socket and may `skip` one. What a socket gets:
     * - nothing, for a broadcast patch while no generated row is open and it holds the revision
     *   and streaming list (a targeted recovery already covered it);
     * - a `chatPatch` from its delivered baseline (`sentChat` before its first copy), with the
     *   `rows=streamed` and `meta=fields` projections it advertised. A `chatView=tail` socket
     *   patches only from a copy of its own, which `attachChat` records as `sentChat` for a socket
     *   that named its revision and a row in it, and takes the patch only when it fits the window
     *   it holds (`patchFitsCoverage`, checked on the projected patch);
     * - its snapshot otherwise (asked for, or no patch can express the change): the chat whole, or
     *   for a tail socket a `chatWindow` (`chatWindowEvent`), never the whole chat.
     * A broadcast diffs each distinct delivered baseline once and reads each distinct window once.
     *
     * A tail socket's recorded baseline stays the whole chat at the delivered revision: the working
     * baseline while it is current, else one whole read that is sent to no tail socket. The window
     * is read in the same synchronous step, so both name one revision. After the job ended no whole
     * read is made for it, and its baseline is null.
     *
     * A delivery advances `sentChat` and retires finished generated ids, except a targeted one
     * while a follower outside `targets` is open: it still needs those rows.
     */
    function deliverJobChat(
        job: Job,
        mode: "patch" | "whole" | ((ws: WebSocket) => "patch" | "whole" | "skip"),
        stored?: string,
        targets?: readonly WebSocket[],
    ): GenerationEvent | null {
        expireSilentOwners(job);
        const { characterId, chatId } = job.context;
        const sockets = targets ?? allSockets(job);
        const builds = new Map<ChatBaseline | null, ReturnType<typeof jobChatEvent>>();
        const windows = new Map<string, ReturnType<typeof chatWindowEvent>>();
        const projections = new Map<GenerationEvent, GenerationEvent>();
        const fieldProjections = new Map<GenerationEvent, GenerationEvent>();
        const frames = new Map<GenerationEvent, { text: string; bytes: number }>();
        /** A null base builds the whole chat. */
        const build = (base: ChatBaseline | null) => {
            let built = builds.get(base);
            if (built === undefined) {
                built = jobChatEvent(job, base ? "patch" : "whole", stored, base);
                builds.set(base, built);
            }
            return built;
        };
        let revisionNow = stored;
        /** The whole stored chat's baseline for a tail socket's record, or null (gone, or the job ended). */
        const fullBaseline = (): ChatBaseline | null => {
            revisionNow ??= readChatRevision(job, characterId, chatId) ?? undefined;
            if (job.workingChat && job.workingChat.revision === revisionNow) {
                return job.workingChat;
            }
            return job.ended ? null : (build(null)?.baseline ?? null);
        };
        const take = (ws: WebSocket, event: GenerationEvent) => {
            let frame = frames.get(event);
            if (!frame) {
                const text = JSON.stringify(event);
                frames.set(event, (frame = { text, bytes: Buffer.byteLength(text) }));
            }
            const snapshot = event.type === "chatWindow" || (event.type === "resource" && event.kind === "chats");
            return sendSocket(job, ws, frame.text, frame.bytes, snapshot);
        };
        let delivered: { baseline: ChatBaseline | null; streaming: readonly StreamingMessage[] } | null = null;
        let result: GenerationEvent | null = null;
        // Even with no socket, callers need a receipt of the stored chat.
        for (const ws of sockets.length ? sockets : [undefined]) {
            const wanted = typeof mode !== "function" ? mode : ws ? mode(ws) : "skip";
            if (wanted === "skip") continue;
            const sent = ws ? socketChats.get(ws) : undefined;
            const view = ws ? tailViewOf(ws) : null;
            // A tail socket patches only from a copy of its own: without one it holds no known window.
            const base = wanted === "patch" ? (sent?.baseline ?? (view ? null : job.sentChat)) : null;
            if (!view || base) {
                const built = build(base);
                if (!built) continue;
                result = built.event;
                if (!ws) continue;
                let event = built.event;
                const streaming = "streaming" in event ? (event.streaming ?? []) : [];
                const streamingText = JSON.stringify(streaming);
                if (
                    !targets &&
                    wanted === "patch" &&
                    job.generated.size === 0 &&
                    sent?.baseline?.revision === built.baseline.revision &&
                    sent.streaming === streamingText
                ) {
                    // A targeted recovery can already cover this broadcast. Forced generated rows
                    // still need delivery because the follower may be displaying streamed text.
                    continue;
                }
                if (streamedRows.has(ws) && (job.sockets.has(ws) || replySeeded.has(ws)) && built.streamedEvent) {
                    if (!projections.has(event)) projections.set(event, built.streamedEvent());
                    event = projections.get(event)!;
                }
                if (!fieldMetadata.has(ws) && event.type === "chatPatch" && event.metaFields) {
                    if (!fieldProjections.has(event)) {
                        const { metaFields: _fields, ...rest } = event;
                        fieldProjections.set(event, {
                            ...rest,
                            meta: chatMeta(JSON.parse(built.baseline.meta) as Chat),
                        });
                    }
                    event = fieldProjections.get(event)!;
                } else if (fieldMetadata.has(ws) && event.type === "chatPatch" && event.meta && base) {
                    if (!fieldProjections.has(event)) {
                        const { meta, ...rest } = event;
                        const fields = chatMetaFields(chatMeta(JSON.parse(base.meta) as Chat), meta);
                        const unrepresentable =
                            fields &&
                            [...Object.keys(fields.set), ...fields.remove].some(
                                (field) => field === "__proto__" || field === "message",
                            );
                        fieldProjections.set(
                            event,
                            unrepresentable ? event : { ...rest, ...(fields ? { metaFields: fields } : {}) },
                        );
                    }
                    event = fieldProjections.get(event)!;
                }
                const coverage = sent?.coverage;
                // A tail socket takes only a patch that fits its window; anything else becomes its window below.
                const record = !view
                    ? {}
                    : coverage && event.type === "chatPatch" && patchFitsCoverage(event, coverage)
                      ? { coverage: coverageAfterPatch(coverage, event, built.baseline) }
                      : null;
                if (record) {
                    if (take(ws, event)) {
                        socketChats.set(ws, { baseline: built.baseline, streaming: streamingText, ...record });
                        delivered = { baseline: built.baseline, streaming };
                    }
                    continue;
                }
            }
            if (!ws || !view) continue;
            const full = fullBaseline();
            const key = JSON.stringify([sent?.coverage?.firstRowId ?? view.tailFromMessageId ?? null, view.omitMeta]);
            let tailWindow = windows.get(key);
            if (tailWindow === undefined) {
                tailWindow = chatWindowEvent(job, view, sent?.coverage, full);
                windows.set(key, tailWindow);
            }
            if (!tailWindow) continue;
            result = tailWindow.event;
            if (take(ws, tailWindow.event)) {
                socketChats.set(ws, {
                    baseline: full,
                    streaming: JSON.stringify(tailWindow.event.streaming),
                    // A whole baseline of another revision says nothing about this window's rows.
                    ...(!full || full.revision === tailWindow.event.revision ? { coverage: tailWindow.coverage } : {}),
                });
                delivered = { baseline: full, streaming: tailWindow.event.streaming };
            }
        }
        // A targeted recovery cannot retire rows still needed by another follower.
        if (
            delivered &&
            (!targets || !allSockets(job).some((ws) => !targets.includes(ws) && ws.readyState === ws.OPEN))
        ) {
            // Only a tail socket's window after the job ended has no baseline, and nothing reads `sentChat` then.
            if (delivered.baseline) job.sentChat = delivered.baseline;
            const streaming = new Set(delivered.streaming.map((entry) => entry.messageId));
            for (const id of job.generated) if (!streaming.has(id)) job.generated.delete(id);
        }
        return result;
    }

    /**
     * The attaching socket's chat. `revision` is the copy the tab said it holds (`chatRevision`).
     * At the stored revision with nothing generated, a socket of a running job gets no frame and
     * its delivered copy is recorded; a tail socket only when the first row it named is in the
     * chat, since the rows it holds are those from that row on. Otherwise it gets a patch from
     * `sentChat` (no revision named, or `sentChat`'s) or its snapshot, through `deliverJobChat`.
     * A tail socket gets that patch only when it named `sentChat`'s revision, the first row it
     * named is in `sentChat`, and the patch fits the rows from that row on; otherwise its window.
     * After the job ended a matching revision gets no frame and any other the snapshot. A tail
     * socket's then comes straight from `chatWindows`, with no whole read and no whole baseline: it
     * gets no frame when the revision matches and the window starts at the row it named.
     */
    function attachChat(job: Job, ws: WebSocket, revision: string | null) {
        const { characterId, chatId } = job.context;
        const view = tailViewOf(ws);
        const streaming = streamingIn(job, characterId, chatId);
        if (job.ended && view) {
            const tailWindow = chatWindowEvent(job, view, undefined, null);
            if (!tailWindow) return;
            if (
                revision === tailWindow.event.revision &&
                streaming.length === 0 &&
                view.tailFromMessageId !== undefined &&
                tailWindow.coverage.firstRowId === view.tailFromMessageId
            ) {
                return;
            }
            if (sendSocket(job, ws, JSON.stringify(tailWindow.event), undefined, true)) {
                socketChats.set(ws, {
                    baseline: null,
                    streaming: JSON.stringify(tailWindow.event.streaming),
                    coverage: tailWindow.coverage,
                });
            }
            return;
        }
        const stored = readChatRevision(job, characterId, chatId);
        if (revision && revision === stored && (job.ended ? streaming.length === 0 : job.generated.size === 0)) {
            if (job.ended) return;
            const baseline =
                job.workingChat?.revision === stored ? job.workingChat : jobChatEvent(job, "whole")?.baseline;
            if (!baseline) return;
            const coverage = view ? coverageFromAnchor(baseline, view) : null;
            if (!view || coverage) {
                socketChats.set(ws, {
                    baseline,
                    streaming: JSON.stringify(streaming),
                    ...(coverage ? { coverage } : {}),
                });
                if (!job.sentChat || !allSockets(job).some((other) => other !== ws && other.readyState === other.OPEN))
                    job.sentChat = baseline;
                return;
            }
            // The rows this tail socket holds are unknown: its window says which.
            deliverJobChat(job, "whole", stored, [ws]);
            return;
        }
        // Legacy attaches keep their patch recovery; an explicit mismatched revision gets the snapshot.
        const patch = !job.ended && (revision === null || revision === job.sentChat?.revision);
        if (patch && view && revision !== null && job.sentChat) {
            // The tab holds `sentChat` from the row it named on: that is the copy its patch starts
            // from. Which rows it shows as streaming is unknown until it takes a frame.
            const coverage = coverageFromAnchor(job.sentChat, view);
            if (coverage) socketChats.set(ws, { baseline: job.sentChat, streaming: STREAMING_UNKNOWN, coverage });
        }
        deliverJobChat(job, patch ? "patch" : "whole", stored ?? undefined, [ws]);
    }

    function recordEvent(job: Job, kindName: string, id: string): GenerationEvent | null {
        const kind = kinds.get(kindName);
        if (!kind || HIDDEN_HYDRATION_KINDS.includes(kindName)) {
            throw new Error(`${kindName} records are never sent to the client`);
        }
        try {
            if (store.epoch() !== job.epoch) {
                return null;
            }
            const item = store.readRefs([{ kind, id }]).items[0];
            if (!item || item.revision === null) {
                return null;
            }
            return { type: "resource", epoch: job.epoch, kind: kindName, id, revision: item.revision, data: item.data };
        } catch (error) {
            if (error instanceof Error && error.name === "ResourceStoreClosedError") {
                return null;
            }
            throw error;
        }
    }

    function track(job: Job, key: string, ref: { kind: string; id: string; characterId?: string }) {
        job.refs.delete(key);
        job.refs.set(key, ref);
        if (job.refs.size > MAX_TRACKED_REFS) {
            job.refs.delete(job.refs.keys().next().value!);
        }
    }

    function sendChat(job: Job) {
        const sockets = allSockets(job).filter((ws) => ws.readyState === ws.OPEN);
        // A terminal broadcast has no receipt and discards both baselines. Any later attach reads a snapshot.
        if (job.ended && sockets.length === 0) return;
        const { characterId, chatId } = job.context;
        const revision = readChatRevision(job, characterId, chatId);
        const streaming = JSON.stringify(streamingIn(job, characterId, chatId));
        if (
            sockets.length &&
            sockets.every((ws) => {
                const sent = socketChats.get(ws);
                return sent?.baseline?.revision === revision && sent.streaming === streaming;
            })
        )
            return;
        deliverJobChat(job, "patch", revision ?? undefined);
    }

    /** The receipt of a sent record. The job chat's names the same copy as a patch, a window, or whole. */
    function receiptOf(event: GenerationEvent): HydrationReceipt {
        if (event.type === "chatPatch" || event.type === "chatWindow") {
            return { kind: "chats", id: event.id, characterId: event.characterId, revision: event.revision };
        }
        const resource = event as Extract<GenerationEvent, { type: "resource" }>;
        return {
            kind: resource.kind,
            id: resource.id,
            ...(resource.characterId !== undefined ? { characterId: resource.characterId } : {}),
            revision: resource.revision,
        };
    }

    /**
     * Every tracked record other than the job chat, read fresh for the attaching socket.
     */
    function freshRecords(job: Job): GenerationEvent[] {
        const events: GenerationEvent[] = [];
        for (const ref of job.refs.values()) {
            if (ref.kind === "chats" && ref.characterId === job.context.characterId && ref.id === job.context.chatId) {
                continue;
            }
            const event =
                ref.kind === "chats" ? chatEvent(job, ref.characterId!, ref.id) : recordEvent(job, ref.kind, ref.id);
            if (event) {
                events.push(event);
            }
        }
        return events;
    }

    /**
     * The callback barrier: the job chat (`hydrateJobChat`), then tracked records or receipts, after a pending own
     * write is written (its chat event, or this barrier's, carries it). Returns their receipts, the
     * job chat's first (synchronously: each receipt names the copy sent, or the job chat's stored
     * revision when nothing was sent).
     * `server/src/jobs/channel.ts` calls it when building callback events, replays included.
     */
    function hydrateAll(job: Job): HydrationReceipt[] {
        job.pendingFlush?.();
        const chat = hydrateJobChat(job);
        const receipts: HydrationReceipt[] = [];
        const sockets = allSockets(job).filter((ws) => ws.readyState === ws.OPEN);
        for (const [key, ref] of job.refs) {
            if (ref.kind === "chats" && ref.characterId === job.context.characterId && ref.id === job.context.chatId)
                continue;
            const kind = kinds.get(ref.kind);
            const revision =
                ref.kind === "chats"
                    ? readChatRevision(job, ref.characterId!, ref.id)
                    : kind && store.epoch() === job.epoch
                      ? store.revisionOf(kind, ref.id)
                      : null;
            if (!revision) continue;
            if (
                sockets.length &&
                sockets.every(
                    (ws) => recordReceipts.has(ws) && job.sentRecords.get(ws)?.get(key)?.revision === revision,
                )
            ) {
                receipts.push({ ...ref, revision });
                continue;
            }
            const event =
                ref.kind === "chats" ? chatEvent(job, ref.characterId!, ref.id) : recordEvent(job, ref.kind, ref.id);
            if (event) {
                send(job, event);
                receipts.push(receiptOf(event));
            }
        }
        return chat ? [chat, ...receipts] : receipts;
    }

    /**
     * The job chat's part of the callback barrier, as its receipt of the stored revision; null when
     * the chat is gone. The revision is read once and reused for every event.
     *
     * With no open socket nothing is read or sent: a tab that attaches later gets the chat then.
     * Otherwise each open socket is decided on its own. One that advertised `hydration=patch` reads
     * the chat itself when it does not hold the receipt, so it gets the chat only as it changed:
     * nothing while its delivered copy (`socketChats`) is of that revision with the same streaming
     * list (for a tail socket, a window that holds every row still generating), else a `chatPatch`
     * from that copy, or its snapshot when no patch can express the change or fit its window. Before
     * its first copy, a whole-chat socket is compared with `sentChat` instead. A socket that did not
     * advertise it (an older tab, which can only apply a remembered snapshot again once its local
     * work settled: a patch cannot be applied that late) gets its snapshot on every barrier: the
     * chat whole, or a tail socket's `chatWindow`.
     * Skipping relies on streaming locks and watermarks staying fixed at a revision. Checkpoint
     * watermarks move only when applied.
     */
    function hydrateJobChat(job: Job): HydrationReceipt | null {
        const { characterId, chatId } = job.context;
        const revision = readChatRevision(job, characterId, chatId);
        if (revision === null) {
            return null;
        }
        const receipt: HydrationReceipt = { kind: "chats", id: chatId, characterId, revision };
        const open = allSockets(job).filter((ws) => ws.readyState === ws.OPEN);
        if (open.length === 0) {
            return receipt;
        }
        const streaming = streamingIn(job, characterId, chatId);
        const streamingText = JSON.stringify(streaming);
        const select = (ws: WebSocket): "patch" | "whole" | "skip" => {
            if (!patchHydration.has(ws)) {
                return "whole";
            }
            const sent = socketChats.get(ws);
            const tail = tailViewOf(ws) !== null;
            if (!sent) {
                if (tail || !job.sentChat) return "whole";
                return job.sentChat.revision === revision ? "skip" : "patch";
            }
            const coverage = sent.coverage;
            if (
                sent.baseline?.revision === revision &&
                sent.streaming === streamingText &&
                (!tail || (coverage !== undefined && streaming.every((entry) => coverage.rowIds.has(entry.messageId))))
            ) {
                return "skip";
            }
            return sent.baseline ? "patch" : "whole";
        };
        if (!open.every((ws) => select(ws) === "skip")) {
            deliverJobChat(job, select, revision);
        }
        return receipt;
    }

    function assertLive(job: Job) {
        if (job.ended) {
            throw new GenerationJobEndedError();
        }
    }

    /**
     * Ends a job once. The first abort decides the outcome (a runner's `done` after it is an abort
     * error). A terminal that cannot be serialized becomes an error. The lifetime always ends:
     * `finished` resolves whatever delivery does.
     */
    function finalize(job: Job, requested: TerminalInput) {
        if (job.ended) {
            return;
        }
        job.skippedRecipient = ownerAttached(job) ? job.ownerClientId : job.clientId;
        // Before anything dies: the channel's requests settle `aborted` and the owner gets their `cancel`.
        try {
            job.channelLink.close("The job has ended");
        } catch (error) {
            logEvent("generation.channelClose", { job: job.id }, error, diagnostics);
        }
        let terminal: GenerationTerminalEvent = {
            ...(job.abortReason ? abortTerminal(job.abortReason) : requested),
            epoch: job.epoch,
        };
        try {
            // Freeze the wire value once: role projections must not rerun a result's toJSON
            // or getters independently and strand later sockets after an earlier send.
            terminal = JSON.parse(JSON.stringify(terminal)) as GenerationTerminalEvent;
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            terminal = {
                ...errorTerminal(new Error(`The job's result could not be sent: ${reason}`)),
                epoch: job.epoch,
            };
            JSON.stringify(terminal);
        }
        // A runner can outlive the abort grace. Settle its open reroll while the token and
        // lock still admit the final write, before publishing the terminal and final chat.
        if (job.context.rerollMessageId) {
            try {
                const { characterId, chatId } = job.context;
                const rollback = store.prepareRerollRollback(characterId, chatId, job.token);
                if (rollback) writeAsJob(job, () => ({ chats: [rollback.group] }), [], rollback.rerollAttempt);
            } catch (error) {
                // A failed transaction leaves the durable journal, which the chat's next write, job or open settles.
                logEvent("generation.release", { job: job.id }, error, diagnostics);
            }
        }
        job.ended = true;
        clearHandoff(job);
        job.stage = null;
        job.retry = null;
        job.endedAt = clock();
        try {
            options.onJobEnded?.(job.id);
        } catch (error) {
            logEvent("generation.endDelivery", { job: job.id }, error, diagnostics);
        }
        clearOutputTimer(job);
        publishProgress(job, "ended");
        job.terminal = terminal as GenerationTerminalEvent;
        job.memoryControl = null;
        try {
            if (receipts) {
                receipts.end(job.id, job.endedAt, keptStatus(job, projectTerminal(job.terminal, job, job.clientId)));
            }
        } catch (error) {
            // Even building a receipt must never strand the job's locks, slot, or finished promise.
            logEvent("generation.endDelivery", { job: job.id }, error, diagnostics);
        }
        const timing = job.timing?.finish() ?? null;
        if (timings && timing) {
            try {
                timings.finishJob(job.id, {
                    endedAt: job.endedAt,
                    status: terminal.type !== "error" ? "done" : terminal.reason === "aborted" ? "aborted" : "error",
                    errorStage: terminal.type === "error" ? (terminal.stage ?? null) : null,
                    reason: terminal.type === "error" ? terminal.reason : null,
                    timing,
                });
            } catch (error) {
                // Like the receipt: the timing must never strand the job's locks, slot, or finished promise.
                logEvent("generation.endDelivery", { job: job.id }, error, diagnostics);
            }
        }
        record({
            kind: "job",
            phase: terminal.type === "error" ? "error" : "done",
            jobId: job.id,
            jobKind: job.kind,
            durationMs: job.endedAt - job.startedAt,
            ...(timing ? jobTimingTotals(timing) : {}),
            ...(terminal.type === "error"
                ? {
                      reason: terminal.reason,
                      ...(job.stoppedBy && job.stoppedBy !== job.clientId ? { stoppedBy: "otherClient" } : {}),
                      status: terminal.status,
                      stage: terminal.stage,
                      requestId: terminal.requestId,
                      providerCode: terminal.providerCode,
                  }
                : {}),
        });
        if (terminal.type === "error" && terminal.reason !== "aborted") {
            logEvent("generation.failed", {
                job: job.id,
                kind: job.kind,
                reason: terminal.reason,
                status: terminal.status,
                stage: terminal.stage,
                request: terminal.requestId,
                providerCode: terminal.providerCode,
            });
        }
        if (job.abortTimer) {
            clearTimeout(job.abortTimer);
            job.abortTimer = null;
        }
        try {
            lock.endJob(job.token);
            store.dropRerollAttempts(job.token);
            try {
                // Every chat the job ever locked, with its locks now: a final write normally published
                // the same already; this covers a release that write could not publish and a job that
                // ended without a final write.
                store.publishStreaming(
                    [...job.lockChats.values()].map(({ characterId, chatId }) => chatStreaming(characterId, chatId)),
                );
            } catch (error) {
                logEvent("generation.endDelivery", { job: job.id }, error, diagnostics);
            }
            const key = chatKey(job.context.characterId, job.context.chatId);
            if (chatSlots.get(key) === job.id) {
                chatSlots.delete(key);
            }
            job.listeners.clear();
            sendChat(job);
            for (const ws of allSockets(job)) {
                sendSocket(job, ws, JSON.stringify(projectTerminal(terminal, job, socketClients.get(ws))));
            }
        } catch (error) {
            logEvent("generation.endDelivery", { job: job.id }, error, diagnostics);
        } finally {
            // An attach after the end gets the chat whole: neither baseline is needed any more.
            job.sentChat = null;
            job.admission = undefined;
            job.workingChat = null;
            job.resolveFinished();
        }
        if (terminal.type === "done" && (job.kind === "send" || job.kind === "continue" || job.kind === "reroll")) {
            try {
                options.onChatJobDone?.(job.context.characterId, job.context.chatId, job.kind);
            } catch (error) {
                logEvent("checkpoint.auto", { job: job.id, kind: job.kind }, error, diagnostics);
            }
        }
    }

    function abortTerminal(reason: GenerationErrorReason): TerminalInput {
        return { type: "error", reason, ...abortMessages[reason] };
    }

    /**
     * Copies markFailure/failureOf metadata into the failed terminal, admitting only checked
     * stages, request ids, provider codes and error codes, and `lore` only under the code
     * `loreOverBudget` and as `parseLoreBudgetStop` returns it. It does not infer a stage: the nearest
     * marking site, or `server/src/prompt/runner.ts` runPromptSend's current-stage fallback, owns it.
     */
    function errorTerminal(error: unknown): TerminalInput {
        const status =
            error instanceof GenerationRunnerError && error.status >= 400 && error.status <= 599 ? error.status : 500;
        // Only checked values: the event's failure fields are content-free, except `lore`, whose
        // `rejected` names the lore entries a stopped send left out.
        const failure = failureOf(error);
        const lore = failure.code === "loreOverBudget" ? parseLoreBudgetStop(failure.lore) : null;
        return {
            type: "error",
            reason: "failed",
            status,
            message: error instanceof Error ? error.message : String(error),
            ...(failure.stage && GENERATION_ERROR_STAGES.includes(failure.stage) ? { stage: failure.stage } : {}),
            ...(typeof failure.requestId === "string" && GENERATION_ID_PATTERN.test(failure.requestId)
                ? { requestId: failure.requestId }
                : {}),
            ...(isProviderCode(failure.providerCode) ? { providerCode: failure.providerCode } : {}),
            ...(failure.code !== undefined && GENERATION_ERROR_CODES.includes(failure.code)
                ? { code: failure.code }
                : {}),
            ...(lore ? { lore } : {}),
        };
    }

    function abort(job: Job, reason: GenerationErrorReason): boolean {
        if (job.ended || job.abortReason) {
            return false;
        }
        job.abortReason = reason;
        clearHandoff(job);
        // One deadline per job, set before the signal's listeners run (one may end the job at once);
        // later aborts do not extend it.
        job.abortTimer = setTimeout(() => finalize(job, abortTerminal(reason)), abortGraceMs);
        try {
            // A runner waiting on a question or callback gets `aborted` now, not at the deadline.
            job.channelLink.close(abortMessages[reason].message);
            job.controller.abort(reason);
        } finally {
            if (job.ended && job.abortTimer) {
                clearTimeout(job.abortTimer);
                job.abortTimer = null;
            }
        }
        return true;
    }

    function writeAsJob(
        job: Job,
        build: () => JobChanges,
        covers: readonly { messageId: string; generationId: string; seq: number; raw?: true }[] = [],
        rerollAttempt?: RerollAttemptWrite,
        byPerson = job.kind === "command",
    ): JobWriteResult {
        for (let attempt = 0; ; attempt += 1) {
            assertLive(job);
            gate.assertOpen();
            const changes = build();
            // Every acquisition in op order with what it replaced, undone in reverse on failure.
            const acquired: { ref: MessageRef; previous: MessageOwner | null }[] = [];
            // This attempt's own chat changes, as the store hands them to `committed`.
            let ownChanges: WrittenChanges | undefined;
            try {
                for (const group of changes.chats ?? []) {
                    for (const op of group.ops) {
                        if (op.op === "begin") {
                            const ref = { characterId: group.characterId, chatId: group.chatId, messageId: op.id };
                            if (job.retired.has(retiredKey(ref, op.generationId))) {
                                // A replay of a generation this job already released: the store keeps
                                // the message as it is, so the lock must not come back either.
                                continue;
                            }
                            const owner = { jobId: job.id, generationId: op.generationId, token: job.token };
                            acquired.push({ ref, previous: lock.acquire(ref, owner) });
                            job.lockChats.set(chatKey(group.characterId, group.chatId), {
                                characterId: group.characterId,
                                chatId: group.chatId,
                            });
                        }
                    }
                }
                const applied = store.applyChanges(changes, {
                    epoch: job.epoch,
                    jobToken: job.token,
                    rerollAttempt,
                    automatic: !byPerson,
                    changes: true,
                    // After the commit and before the change is published, so the published locks
                    // already show a final write's release and a `begin`'s new owner.
                    committed: (result, changesWritten) => {
                        ownChanges = changesWritten;
                        (changes.chats ?? []).forEach((group, index) => {
                            const outcomes = result.chats[index]?.checkpoints ?? [];
                            let checkpoint = 0;
                            if (group.characterId === job.context.characterId && group.chatId === job.context.chatId) {
                                // The working baseline follows the chat only through a change that
                                // starts at its revision (the stored base, also for a stale group).
                                const change = changesWritten?.chats[index];
                                const working = job.workingChat;
                                job.workingChat =
                                    working && change && change.baseRevision === working.revision
                                        ? advanceChatBaseline(working, change)
                                        : null;
                                for (const op of group.ops) {
                                    if (op.op === "begin") {
                                        // A client can hold streamed text: force the row until its
                                        // final state is delivered, including a new begin on a retired id.
                                        job.generated.add(op.id);
                                    }
                                }
                            }
                            for (const op of group.ops) {
                                if ((op.op === "setText" || op.op === "setMessage") && op.generation) {
                                    const outcome = outcomes[checkpoint];
                                    checkpoint += 1;
                                    const written = op.op === "setText" ? op.id : op.message.chatId!;
                                    const cover = covers.find(
                                        (entry) =>
                                            entry.messageId === written && entry.generationId === op.generation!.id,
                                    );
                                    if (outcome === "applied") {
                                        // The stored text is this write's: its claim (none: 0) replaces the last.
                                        job.watermarks.set(written, {
                                            generationId: op.generation.id,
                                            seq: cover?.seq ?? 0,
                                            ...(cover?.raw
                                                ? {
                                                      raw: true,
                                                      rawText: op.op === "setText" ? op.text : op.message.data,
                                                  }
                                                : {}),
                                        });
                                    }
                                    if (
                                        op.generation.final &&
                                        outcome === "applied" &&
                                        job.current?.messageId === written &&
                                        job.current.generationId === op.generation.id
                                    ) {
                                        // That reply is final: a reconnect gets it from the chat, not the stream.
                                        job.current = null;
                                    }
                                    if (op.generation.final && outcome === "applied") {
                                        // Only the generation that owns the message now: a `begin` later in
                                        // the same write keeps its new generation locked.
                                        const messageId = op.op === "setText" ? op.id : op.message.chatId!;
                                        const ref = { characterId: group.characterId, chatId: group.chatId, messageId };
                                        lock.release(ref, job.token, op.generation.id);
                                        job.retired.add(retiredKey(ref, op.generation.id));
                                    }
                                }
                            }
                        });
                        const chats = new Map(
                            (changes.chats ?? []).map((group) => [
                                chatKey(group.characterId, group.chatId),
                                chatStreaming(group.characterId, group.chatId),
                            ]),
                        );
                        return [...chats.values()];
                    },
                });
                return ownChanges ? { ...applied, written: ownChanges } : applied;
            } catch (error) {
                if (error instanceof CommittedWriteError) {
                    // The write is in the store and was published: nothing to restore or retry.
                    throw error;
                }
                for (const { ref, previous } of acquired.reverse()) {
                    lock.restore(ref, previous);
                }
                if (error instanceof ResourceBatchConflictError) {
                    const resourceOnly = error.conflicts.every(
                        (conflict) =>
                            conflict.kind !== "chat" &&
                            conflict.kind !== "chatOrder" &&
                            !("reason" in conflict && conflict.reason),
                    );
                    if (resourceOnly && attempt === 0) {
                        continue;
                    }
                    throw new JobWriteConflictError(error.conflicts);
                }
                throw error;
            }
        }
    }

    function runningJob(job: Job): RunningJob {
        return {
            takeAdmissionSnapshot() {
                const snapshot = job.admission;
                job.admission = undefined;
                return snapshot;
            },
            id: job.id,
            kind: job.kind,
            context: job.context,
            command: job.command,
            hooks: job.hooks,
            channel: job.channelLink.channel,
            ownerAttached: () => ownerAttached(job),
            epoch: job.epoch,
            signal: job.controller.signal,
            ...(job.timing ? { meter: (meter) => job.timing!.enter(meter) } : {}),
            emit(input) {
                if (input.type === "output") {
                    try {
                        if (job.ended || job.epoch !== store.epoch()) return;
                        job.output = {
                            tokens: input.tokens,
                            since: input.since,
                            at: input.at,
                            ...(input.rate !== undefined ? { rate: input.rate } : {}),
                        };
                        publishOutputProgress(job);
                    } catch (error) {
                        logEvent("generation.progressPublish", { job: job.id }, error, diagnostics);
                    }
                    return;
                }
                if (input.type === "outputReset") {
                    try {
                        if (job.ended || job.epoch !== store.epoch()) return;
                        job.output = undefined;
                        // Immediate, and it cancels a pending coalesced publication of the dropped count.
                        publishProgress(job);
                    } catch (error) {
                        logEvent("generation.progressPublish", { job: job.id }, error, diagnostics);
                    }
                    return;
                }
                job.pendingFlush?.();
                assertLive(job);
                if (input.type === "done" || input.type === "error") {
                    finalize(job, input);
                    return;
                }
                if (input.type === "retry") {
                    job.retry = (job.retry ?? 0) + 1;
                    send(job, { type: "retry", epoch: job.epoch, retry: job.retry });
                    publishProgress(job);
                    return;
                }
                const event = { ...input, epoch: job.epoch };
                switch (event.type) {
                    case "accepted":
                        job.output = undefined;
                        // The reply (and the user message) must exist in the client's mirror first.
                        sendChat(job);
                        // Always sequenced, so the client orders it against chunks.
                        event.seq ??= 0;
                        job.current = { ...event };
                        send(job, event);
                        return;
                    case "chunk": {
                        // Only the current reply's generation, in order: an older or foreign chunk is dropped.
                        if (
                            !job.current ||
                            job.current.messageId !== event.messageId ||
                            job.current.generationId !== event.generationId ||
                            event.seq <= (job.current.seq ?? 0)
                        ) {
                            return;
                        }
                        const previous = job.current.text;
                        let keep = previous.length;
                        if (!event.text.startsWith(previous)) {
                            keep = 0;
                            while (
                                keep < previous.length &&
                                keep < event.text.length &&
                                previous[keep] === event.text[keep]
                            ) {
                                keep += 1;
                            }
                        }
                        const chunk: GenerationChunkEvent = {
                            ...event,
                            base: job.current.seq ?? 0,
                            keep,
                            text: event.text.slice(keep),
                        };
                        job.current.text = event.text;
                        job.current.seq = event.seq;
                        send(job, chunk);
                        return;
                    }
                    case "stage":
                        if (event.stage === job.stage) {
                            return;
                        }
                        job.stage = event.stage;
                        job.timing?.stage(event.stage);
                        if (event.stage === "preparing") job.output = undefined;
                        send(job, event);
                        if (job.retry !== null) {
                            job.retry = null;
                            send(job, { type: "retry", epoch: job.epoch, retry: null });
                        }
                        publishProgress(job);
                        return;
                    default:
                        throw new Error("Unsupported runner event");
                }
            },
            emitRecords(records) {
                job.pendingFlush?.();
                assertLive(job);
                const receipts: HydrationReceipt[] = [];
                for (const ref of records.refs ?? []) {
                    const event = recordEvent(job, ref.kind, ref.id);
                    track(job, `${ref.kind}\u0000${ref.id}`, ref);
                    if (event) {
                        // A socket holding this revision would only replace the record with itself.
                        send(job, event, (ws) => holdsRecord(job, ws, event));
                        receipts.push(receiptOf(event));
                    }
                }
                for (const ref of records.chats ?? []) {
                    track(job, `chats\u0000${ref.characterId}\u0000${ref.id}`, { kind: "chats", ...ref });
                    if (ref.characterId === job.context.characterId && ref.id === job.context.chatId) {
                        // Nothing is buffered here. Leave sentChat alone: the working baseline keeps
                        // following the job's own writes, so the next attach's patch carries this one.
                        expireSilentOwners(job);
                        if (!allSockets(job).some((ws) => ws.readyState === ws.OPEN)) {
                            continue;
                        }
                        // The job chat: what changed since the last copy each socket took.
                        const event = deliverJobChat(job, "patch");
                        if (event) {
                            receipts.push(receiptOf(event));
                        }
                        continue;
                    }
                    const event = chatEvent(job, ref.characterId, ref.id);
                    if (event) {
                        // Another chat's `streaming` list can change at one revision, so a socket is
                        // skipped only when it holds both as sent here.
                        send(job, event, (ws) => holdsRecord(job, ws, event));
                        receipts.push(receiptOf(event));
                    }
                }
                return receipts;
            },
            write: (build, options) => {
                try {
                    // Before build/applyChanges: never flush inside another write's transaction.
                    job.pendingFlush?.();
                    return writeAsJob(job, build, options?.covers, options?.rerollAttempt, options?.byPerson);
                } catch (error) {
                    // Every job write fails here: a conflict, a refused write, a storage failure.
                    throw markFailure(error, { stage: "persist" });
                }
            },
            assertWritable() {
                assertLive(job);
                gate.assertOpen();
            },
            setCallbackPreset(presetId) {
                job.targets.presetId = presetId;
            },
            setPendingFlush(flush) {
                job.pendingFlush = flush;
            },
            registerMemoryControl(runId) {
                assertLive(job);
                const control = { runId, stopRequested: false };
                job.memoryControl = control;
                return {
                    stopRequested: () => control.stopRequested,
                    release: () => {
                        if (job.memoryControl === control) {
                            job.memoryControl = null;
                        }
                    },
                };
            },
            onClientMessage(listener) {
                assertLive(job);
                job.listeners.add(listener);
                return () => {
                    job.listeners.delete(listener);
                };
            },
        };
    }

    function start(job: Job) {
        // Not tracked itself: `stop` waits for `finished`, which the abort deadline bounds even for
        // a runner that ignores its signal.
        const run = Promise.resolve().then(() => runner(runningJob(job)));
        run.then(
            () =>
                finalize(job, {
                    type: "error",
                    reason: "failed",
                    status: 500,
                    message: "The job ended without a result",
                }),
            (error) => finalize(job, errorTerminal(error)),
        ).catch((error) => logEvent("generation.runnerSettle", { job: job.id }, error, diagnostics));
    }

    /**
     * Epoch first, then synchronize identity maps/receipts and look up requestId before shutdown,
     * maintenance/gate, hooks, chat existence, chatTrashed, groupArchived, occupied slot, rebuild lock,
     * revision, binding, characterVersionGone (the chat names a character version snapshot that is
     * gone) and orphaned overrides, which are checked against the chat's effective character: the
     * card the chat is pinned to, or the owner's current one. Matching identity replays the original
     * job/status even if those later gates would now refuse; another fingerprint is requestIdReused, a
     * tombstone requestCancelled.
     * No requestId admits normally without deduplication; its epoch still precedes the gates.
     * Lookup through slot and request-index installation is synchronous, with the runner deferred
     * to a later microtask: identical simultaneous requests admit once. Refusals install no identity.
     */
    function create(body: GenerationCreateBody, epoch: string | undefined): CreateResult {
        if (epoch !== store.epoch()) {
            return { ok: false, status: 412, body: { error: "EpochMismatch", epoch: store.epoch() } };
        }
        if (body.kind === "group") {
            return { ok: false, status: 400, body: { error: 'kind "group" is no longer accepted' } };
        }
        keptOutcomes();
        const fingerprint = body.requestId ? requestFingerprint(body) : null;
        const identity = body.requestId ? lookupRequest(body.requestId) : null;
        if (identity?.cancelled) {
            return { ok: false, status: 409, body: { error: "requestCancelled" } };
        }
        if (identity) {
            if (identity.fingerprint !== fingerprint) {
                return { ok: false, status: 409, body: { error: "requestIdReused" } };
            }
            const owned = identity.clientId === body.clientId;
            return {
                ok: true,
                jobId: identity.jobId,
                replayed: true,
                owned,
                status: replayStatus(identity, body.clientId),
            };
        }
        if (closed || maintenancePending > 0 || gate.active) {
            return { ok: false, status: 503, body: { error: "The server is not accepting generations now" } };
        }
        const hooks = parseGenerationHooks(body.hooks);
        if (typeof hooks === "string") {
            return { ok: false, status: 400, body: { error: hooks } };
        }
        const { characterId, chatId } = body.context;
        const chat = store.chatTrashState(characterId, chatId);
        if (!chat) {
            return { ok: false, status: 404, body: { error: "Chat not found" } };
        }
        if (chat.trashedAt !== null) {
            return { ok: false, status: 409, body: { error: "chatTrashed" } };
        }
        const ownerRecord = store.readRefs([{ kind: kinds.get(RESOURCE_KIND.characters)!, id: characterId }]).items[0];
        const owner = ownerRecord.data as ReturnType<ResourceStore["readCharacter"]>;
        if (owner?.type === "group") {
            return { ok: false, status: 409, body: { error: "groupArchived" } };
        }
        const { revision } = chat;
        const busy = chatSlots.get(chatKey(characterId, chatId));
        if (busy) {
            return { ok: false, status: 409, body: { error: "chatBusy", jobId: busy } };
        }
        if (rebuildLocks(body) && store.memory.rebuild.rebuilding(characterId, chatId)) {
            return { ok: false, status: 409, body: { error: "memoryRebuilding" } };
        }
        if (revision !== body.context.chatRevision) {
            return { ok: false, status: 409, body: { error: "stale" } };
        }
        // The job starts on the reply an earlier reroll could not put back. Only a reroll that removes the last
        // turn is refused, before it takes that reply away unseen.
        const settled = store.settleRerollAttempt(characterId, chatId);
        if (settled !== null && body.kind === "reroll" && body.context.rerollMessageId === undefined) {
            return { ok: false, status: 409, body: { error: "stale" } };
        }
        // The job runs on its chat's binding or not at all, whatever its kind (a preview too):
        // `targets` below is then the binding. `loadJobScope` checks it again.
        const binding = readChatBindingState(store, kinds, { characterId, chatId }, { owner });
        const refusal =
            binding.chat &&
            checkChatBinding(binding.chat, binding.lookup, body.context, "send", {
                memoryEnabled: binding.memoryEnabled,
            });
        if (refusal) {
            return { ok: false, status: 409, body: refusal };
        }
        const metadata = store.chatMeta(characterId, chatId);
        const meta = metadata?.data;
        const effective = owner ? overlayPinnedVersion(store, characterVersionsKind(kinds), owner, meta) : null;
        if (effective?.missingVersionId !== undefined) {
            return { ok: false, status: 409, body: characterVersionGoneBody(effective.missingVersionId) };
        }
        const entries = readOrphanedOverrideEntries(effective?.character ?? null, meta ?? null);
        if (entries.length > 0) {
            return { ok: false, status: 409, body: { error: "chatLoreOverrideOrphaned", entries } };
        }
        let resolveFinished!: () => void;
        const finished = new Promise<void>((resolve) => {
            resolveFinished = resolve;
        });
        const startedAt = clock();
        // The chat at the revision the owner named (checked above): the first patch's base, and
        // the state the job's own writes advance from.
        const messageTexts = new Map<string, string>();
        const admittedSource = store.readChatSource(characterId, chatId, messageTexts, metadata);
        const admitted =
            admittedSource.revision !== null && admittedSource.data
                ? chatBaseline(admittedSource.revision, admittedSource.data, messageTexts)
                : null;
        const job: Job = {
            admission: {
                epoch: store.epoch(),
                chat: admittedSource,
                records: [ownerRecord, ...binding.records],
                pinnedVersion:
                    effective?.versionId === undefined
                        ? undefined
                        : {
                              id: effective.versionId,
                              revision: effective.versionRevision,
                              data: effective.versionData,
                          },
            },
            id: randomUUID(),
            clientId: body.clientId,
            ownerClientId: body.clientId,
            everHandedOff: false,
            requestId: body.requestId,
            fingerprint,
            kind: body.kind,
            context: { ...structuredClone(body.context), chatRevision: settled ?? revision },
            command: body.command ? structuredClone(body.command) : null,
            hooks,
            channelLink: null as unknown as Job["channelLink"],
            epoch: store.epoch(),
            token: randomUUID(),
            controller: new AbortController(),
            abortReason: null,
            abortTimer: null,
            startedAt,
            ended: false,
            endedAt: 0,
            sockets: new Set(),
            viewers: new Set(),
            offer: null,
            requestedAt: null,
            offerTimer: null,
            ticket: null,
            pendingTakeover: null,
            switchTimer: null,
            ownerAbsentSince: startedAt,
            current: null,
            watermarks: new Map(),
            retired: new Set(),
            attachStamps: new Map(),
            stage: null,
            timing: timings ? createJobTiming(timingClock) : null,
            retry: null,
            lastProgressAt: startedAt,
            outputTimer: null,
            targets: {
                chatRef: { chaId: characterId, chatId },
                presetId: body.context.presetId ?? "",
                modelPresetId: body.context.modelPresetId ?? "",
                personaId: body.context.personaId ?? "",
            },
            refs: new Map(),
            // The owner's copy is from before a settled reroll.
            sentChat: settled === null ? admitted : null,
            sentRecords: new WeakMap(),
            workingChat: admitted,
            generated: new Set(),
            lockChats: new Map(),
            terminal: null,
            memoryControl: null,
            listeners: new Set(),
            finished,
            resolveFinished,
        };
        job.channelLink = hub.open({
            jobId: job.id,
            clientId: job.clientId,
            epoch: job.epoch,
            targets: job.targets,
            hooks,
            flushPending: () => job.pendingFlush?.(),
            noticeAudience: (notice) => noticeAudience[notice.kind],
            beforeEnqueue: () => {
                switchOwner(job);
            },
            onSettled: () => scheduleSwitch(job),
            send: (event) => {
                job.pendingFlush?.();
                return !job.ended && send(job, event);
            },
            hydrate: () => hydrateAll(job),
            ownerAttached: () => ownerAttached(job),
            ownerAbsentDeadline: () => {
                expireSilentOwners(job);
                return job.ownerAbsentSince === null ? Infinity : job.ownerAbsentSince + ownerAbsentMs;
            },
        });
        try {
            snapshots.track(() => finished);
        } catch {
            return { ok: false, status: 503, body: { error: "The server is shutting down" } };
        }
        lock.addToken(job.token);
        jobs.set(job.id, job);
        chatSlots.set(chatKey(characterId, chatId), job.id);
        if (job.requestId) requestJobs.set(job.requestId, job.id);
        receipts?.admit({
            jobId: job.id,
            clientId: job.clientId,
            epoch: job.epoch,
            kind: job.kind,
            characterId,
            chatId,
            admittedAt: job.startedAt,
            requestId: job.requestId,
            fingerprint: job.fingerprint,
        });
        publishProgress(job);
        record({ kind: "job", phase: "accepted", jobId: job.id, jobKind: job.kind });
        timings?.beginJob({ id: job.id, kind: job.kind, chaId: characterId, chatId, startedAt: job.startedAt });
        if (body.handoff === "prefer") openOffer(job, "preferred");
        armOffer(job);
        start(job);
        return { ok: true, jobId: job.id };
    }

    function participantJob(jobId: string, clientId: string | undefined): Job | null {
        const job = jobs.get(jobId);
        return job && (job.clientId === clientId || job.ownerClientId === clientId) ? job : null;
    }

    function currentJob(characterId: string, chatId: string): Job | null {
        const id = chatSlots.get(chatKey(characterId, chatId));
        const job = id ? jobs.get(id) : undefined;
        return job && !job.ended ? job : null;
    }

    /**
     * Read-only slot lookup covering every kind, even a command before it acquires a generation
     * lock. clientId only computes owned; no attachment, ownership change or callback authority.
     */
    function current(characterId: string, chatId: string, clientId: string | undefined): GenerationCurrent | null {
        const job = currentJob(characterId, chatId);
        return job
            ? {
                  jobId: job.id,
                  kind: job.kind,
                  owned: job.clientId === clientId,
                  ...(job.ownerClientId !== job.clientId ? { handedOff: true as const } : {}),
                  ...(job.stage ? { stage: job.stage } : {}),
              }
            : null;
    }

    /**
     * Checks the epoch, compares the confirmed job id with the current slot and aborts synchronously:
     * a replacement is never stopped. After jobChanged, look up and confirm the replacement again.
     * First abort wins: its stopping client is frozen for participant-relative abortedBy: "other"
     * projection and creator-relative stoppedBy: "otherClient" diagnostics. Request-id cancel
     * remains unattributed. Kept outcomes retain the stop attribution.
     */
    function stop(
        body: GenerationStopBody,
        epoch: string | undefined,
    ):
        | { ok: true; body: { aborted: boolean } }
        | { ok: false; status: 404 | 409 | 412; body: Record<string, unknown> } {
        if (epoch !== store.epoch()) {
            return { ok: false, status: 412, body: { error: "EpochMismatch", epoch: store.epoch() } };
        }
        const job = currentJob(body.characterId, body.chatId);
        if (!job) return { ok: false, status: 404, body: { error: "idle" } };
        if (job.id !== body.jobId) return { ok: false, status: 409, body: { error: "jobChanged" } };
        // Signal listeners can finalize synchronously; only the first abort decides attribution.
        if (!job.abortReason) job.stoppedBy = body.clientId;
        return { ok: true, body: { aborted: abort(job, "aborted") } };
    }

    /** The kept outcomes, cleared first when the epoch changed (a restore or import replaced the data). */
    function keptOutcomes(): typeof kept {
        const epoch = store.epoch();
        if (epoch !== keptEpoch) {
            for (const job of jobs.values()) if (job.epoch !== epoch) clearHandoff(job);
            kept.clear();
            requestJobs.clear();
            cancelledRequests.clear();
            keptEpoch = epoch;
            receipts?.sync(epoch);
        }
        return kept;
    }

    /** Drops the oldest cancellation tombstones past the time or count limit. */
    function expireCancelled(now: number) {
        for (const [id, at] of cancelledRequests) {
            if (now - at < GENERATION_RECEIPT_MS && cancelledRequests.size <= MAX_GENERATION_RECEIPTS) break;
            cancelledRequests.delete(id);
        }
    }

    /**
     * Current-epoch lookup order: live jobs (ended jobs in grace included), kept outcomes,
     * cancellation tombstones, then disk. Kept memory drops identity and payload together at the
     * MAX_KEPT_OUTCOMES cap or after KEPT_OUTCOME_MS. Only a retained disk receipt from a healthy
     * receipts store can return identity after payload pruning (status: null). create compares the
     * fingerprint before considering ordinary admission refusals.
     */
    function lookupRequest(requestId: string): RequestIdentity | null {
        expireOutcomes(clock());
        expireCancelled(clock());
        const jobId = requestJobs.get(requestId);
        const job = jobId ? jobs.get(jobId) : undefined;
        if (job && job.epoch === keptEpoch) {
            return {
                cancelled: false,
                jobId: job.id,
                clientId: job.clientId,
                fingerprint: job.fingerprint,
                ownerClientId: job.ownerClientId,
                everHandedOff: job.everHandedOff,
                skippedRecipient: job.skippedRecipient,
                stoppedBy: job.stoppedBy,
                status: status(job),
            };
        }
        for (const [id, outcome] of kept) {
            if (outcome.requestId === requestId) {
                return { cancelled: false, jobId: id, ...outcome };
            }
        }
        if (cancelledRequests.has(requestId)) return { cancelled: true };
        return receipts?.readByRequest(requestId) ?? null;
    }

    /** Current-epoch live or kept job identity; receipts alone cannot establish ownership history. */
    function requestJob(requestId: string): { jobId: string; everHandedOff: boolean } | null {
        const identity = lookupRequest(requestId);
        return identity && !identity.cancelled && identity.everHandedOff !== undefined
            ? { jobId: identity.jobId, everHandedOff: identity.everHandedOff }
            : null;
    }

    /** Epoch-checked completion lookup, available across owners and during shutdown or maintenance. */
    function releaseLookup(
        requestId: string,
        epoch: string | undefined,
    ): { ok: true; job: ReturnType<typeof requestJob> } | { ok: false; status: 412; body: Record<string, unknown> } {
        if (epoch !== store.epoch()) {
            return { ok: false, status: 412, body: { error: "EpochMismatch", epoch: store.epoch() } };
        }
        return { ok: true, job: requestJob(requestId) };
    }

    /**
     * Idempotent across ownership: aborts a running request, leaves an ended one intact, or installs
     * an unknown request's tombstone in memory before its best-effort disk write. Repeated cancel
     * keeps the first timestamp. An abort acknowledgement is not a terminal: the runner retains its
     * abort grace to save and end. Epoch-checked, but available during maintenance and shutdown;
     * never targets another job that later took the same chat slot.
     */
    function cancel(
        body: GenerationCancelBody,
        epoch: string | undefined,
    ): { ok: true; body: GenerationCancelled } | { ok: false; status: 412; body: Record<string, unknown> } {
        if (epoch !== store.epoch()) {
            return { ok: false, status: 412, body: { error: "EpochMismatch", epoch: store.epoch() } };
        }
        keptOutcomes();
        const identity = lookupRequest(body.requestId);
        if (identity && !identity.cancelled) {
            const job = jobs.get(identity.jobId);
            const running = job && job.epoch === keptEpoch && !job.ended;
            if (running) abort(job, "aborted");
            const owned = identity.clientId === body.clientId;
            return {
                ok: true,
                body: {
                    state: running ? "aborted" : "ended",
                    jobId: identity.jobId,
                    owned,
                    status: replayStatus(identity, body.clientId),
                },
            };
        }
        if (!identity) {
            const at = clock();
            cancelledRequests.set(body.requestId, at);
            expireCancelled(at);
            receipts?.cancel(body.requestId, body.clientId, at);
        }
        return { ok: true, body: { state: "cancelled" } };
    }

    /** Keeps a collected job's outcome; a job of an older epoch keeps none. */
    function keepOutcome(job: Job, now: number) {
        const outcomes = keptOutcomes();
        if (!job.terminal || job.epoch !== keptEpoch) {
            return;
        }
        outcomes.delete(job.id);
        outcomes.set(job.id, {
            clientId: job.clientId,
            ownerClientId: job.ownerClientId,
            everHandedOff: job.everHandedOff,
            skippedRecipient: job.skippedRecipient,
            stoppedBy: job.stoppedBy,
            keptAt: now,
            requestId: job.requestId,
            fingerprint: job.fingerprint,
            status: keptStatus(job, job.terminal),
        });
        for (const id of outcomes.keys()) {
            if (outcomes.size <= MAX_KEPT_OUTCOMES) {
                break;
            }
            outcomes.delete(id);
        }
    }

    function expireOutcomes(now: number) {
        for (const [id, outcome] of keptOutcomes()) {
            if (now - outcome.keptAt < KEPT_OUTCOME_MS) {
                break;
            }
            kept.delete(id);
        }
    }

    function status(job: Job): GenerationStatus {
        return {
            jobId: job.id,
            kind: job.kind,
            characterId: job.context.characterId,
            chatId: job.context.chatId,
            epoch: job.epoch,
            state: job.ended ? "ended" : "running",
            ...(job.ownerClientId !== job.clientId ? { handedOff: true as const } : {}),
            ...(job.current?.messageId ? { messageId: job.current.messageId } : {}),
            ...(job.current?.generationId ? { generationId: job.current.generationId } : {}),
            ...(job.terminal ? { terminal: job.terminal } : {}),
        };
    }

    /**
     * Every attach begins with its role and a chat projected per socket from one shared baseline.
     * Reconnects replace only this client's sockets. A ticket is consumed on attach: the current
     * owner's ticket reattaches it as owner, without a pending takeover or deferred transfer, even
     * with role=viewer. Owner attaches clear absence, close an absent offer and replay outstanding
     * requests in their original order. Another client's ticket attaches as a pending viewer until
     * a safe boundary promotes it, including a creator taking back a worker's job.
     * Viewers accept only chat/reply resync; pings reach them but their silence does not affect work.
     * `takesStreamedRows` advertises `rows=streamed`, independently of callback hydration. Record
     * it, the chat view (`chatView`) and the optional protocol number before building the snapshot;
     * log the number, never enforce it. A `resync` frame that names a chat view replaces the
     * socket's; on a running job it is answered with the socket's snapshot, and with nothing once
     * the job ended.
     */
    function attach(
        job: Job,
        ws: WebSocket,
        clientId: string,
        negotiated: boolean,
        hydratesByPatch: boolean,
        viewer: boolean,
        ticket: Job["ticket"],
        takesStreamedRows: boolean,
        proto: number | null,
        metaFields: boolean,
        receipts: boolean,
        chatRevision: string | null,
        chatView: SocketChatView,
    ) {
        const deliveredBeforeExpiry = job.channelLink.hasDeliveredRequests();
        expireSilentOwners(job);
        job.channelLink.expireOverdue();
        const takingOver = !!ticket && clientId !== job.ownerClientId;
        if (ticket) {
            if (ticket.timer) clearTimeout(ticket.timer);
            job.ticket = null;
            if (takingOver) {
                job.pendingTakeover = { clientId, ws, offer: ticket.offer };
                job.channelLink.deferTransfer(true);
            }
        }
        for (const old of allSockets(job)) {
            if (socketClients.get(old) !== clientId) continue;
            removeOwner(job, old, clock());
            job.viewers.delete(old);
            old.close(4001, "Superseded by a newer connection");
        }
        socketClients.set(ws, clientId);
        if (negotiated) liveness.set(ws, { lastFrameAt: clock(), timer: null });
        if (hydratesByPatch) patchHydration.add(ws);
        if (takesStreamedRows) streamedRows.add(ws);
        if (metaFields) fieldMetadata.add(ws);
        if (receipts) recordReceipts.add(ws);
        socketViews.set(ws, chatView);
        console.debug(`[Generation socket] proto=${proto ?? "none"}`);
        const owner = (!!ticket || !viewer) && clientId === job.ownerClientId;
        (owner ? job.sockets : job.viewers).add(ws);
        if (owner) {
            job.ownerAbsentSince = null;
            armSilence(job, ws);
            if (job.offer?.reason === "absent") closeOffer(job);
            armOffer(job);
            job.channelLink.ownerChanged();
        }
        const snapshot = () => {
            const events: GenerationEvent[] = freshRecords(job);
            if (!job.ended && job.stage !== null) events.push({ type: "stage", epoch: job.epoch, stage: job.stage });
            if (!job.ended && job.retry !== null) events.push({ type: "retry", epoch: job.epoch, retry: job.retry });
            const current = currentReply(job);
            if (current) events.push(current);
            for (const event of events) sendResource(job, ws, event);
            replySeeded.add(ws);
        };
        const switched = takingOver && !deliveredBeforeExpiry && switchOwner(job, snapshot);
        if (takingOver && !switched) scheduleSwitch(job);
        if (!switched) {
            sendSocket(job, ws, JSON.stringify(roleEvent(job, ws)));
            attachChat(job, ws, chatRevision);
            snapshot();
            if (!job.ended && owner) {
                job.channelLink.handleAttach(attachedAudiences(job));
            } else {
                // A viewer must not replay the owner's requests or consume its dialog buffer.
                const audiences: NoticeAudience[] = attachedAudiences(job).filter((audience) => audience !== "owner");
                if (job.ended && owner) audiences.push("owner");
                for (const event of job.channelLink.takeEarly(audiences)) send(job, event);
            }
        }
        if (job.terminal) sendSocket(job, ws, JSON.stringify(projectTerminal(job.terminal, job, clientId)));
        const ping = setInterval(() => {
            expireSilentOwners(job);
            if (job.sockets.has(ws) || job.viewers.has(ws)) {
                sendSocket(job, ws, JSON.stringify({ type: "ping", ts: clock() }));
            }
        }, JOB_HEARTBEAT_MS);
        const frame = () => {
            expireSilentOwners(job);
            if (!job.sockets.has(ws)) return false;
            const live = liveness.get(ws);
            if (live) {
                live.lastFrameAt = clock();
                armSilence(job, ws);
            }
            return true;
        };
        ws.on("ping", frame);
        ws.on("pong", frame);
        ws.on("message", (data) => {
            const ownerFrame = frame();
            if (!ownerFrame && !job.viewers.has(ws)) return;
            let message: unknown;
            try {
                message = JSON.parse(String(data));
            } catch {
                return;
            }
            if (isReplyResyncRequest(message)) {
                if (!job.ended && job.current?.messageId) sendSocket(job, ws, JSON.stringify(job.current));
                return;
            }
            if (isResyncRequest(message)) {
                const view = parseChatView(message.chatView, message.tailFromMessageId, message.omitMeta);
                if (view) {
                    // The frame says what the follower holds now: the rows recorded for it no longer count.
                    socketViews.set(ws, view);
                    const sent = socketChats.get(ws);
                    if (sent?.coverage) socketChats.set(ws, { baseline: sent.baseline, streaming: sent.streaming });
                }
                if (!job.ended && deliverJobChat(job, "whole", undefined, [ws])) {
                    const current = currentReply(job);
                    if (current) sendSocket(job, ws, JSON.stringify(current));
                }
                return;
            }
            if (!ownerFrame) return;
            job.channelLink.handleMessage(message);
            for (const listener of [...job.listeners]) {
                try {
                    listener(message);
                } catch (error) {
                    logEvent("generation.listener", { job: job.id }, error, diagnostics);
                }
            }
        });
        const drop = () => {
            clearInterval(ping);
            expireSilentOwners(job);
            removeOwner(job, ws, clock());
            job.viewers.delete(ws);
            if (job.pendingTakeover?.ws === ws) {
                const offer = job.pendingTakeover.offer;
                job.pendingTakeover = null;
                if (job.switchTimer) clearTimeout(job.switchTimer);
                job.switchTimer = null;
                job.channelLink.deferTransfer(false);
                reopenOffer(job, offer);
                sendRoles(job);
            }
        };
        ws.on("close", drop);
        ws.on("error", drop);
    }

    /**
     * JWT-protected job socket. A participant attaches with clientId and optional role=viewer;
     * a valid ticket authorizes its bound client instead. The creator cannot reclaim ownership
     * without a ticket. Attach stamps are compared within each client only (a lower one is 409).
     * liveness=1 negotiates owner silence; hydration=patch negotiates callback barrier patches;
     * rows=streamed, independently, accepts raw checkpoint rows rebuilt from the stream buffer.
     * Optional `proto` is recorded and logged, never enforced; absent or invalid (not a finite
     * non-negative integer) is recorded as none.
     * chatView negotiates how the socket takes the job chat (`parseChatView`): `tail` takes
     * `chatWindow` events and never the whole chat, `full` and any other or absent value take it
     * whole. With `tail`, tailFromMessageId names the first row the tab holds (an invalid id counts
     * as absent), and omitMeta is a comma-separated list of the metadata fields its windows leave
     * out, of `memos` and `oocLog` (unknown names are dropped): absent means both, empty means none.
     */
    function handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
        let url: URL;
        try {
            url = new URL(req.url ?? "", "http://localhost");
        } catch {
            return false;
        }
        const match = socketPath.exec(url.pathname);
        if (!match) {
            return false;
        }
        // The HTTP server has handed off this socket, but ws cannot handle errors until upgrade.
        const closeOnError = () => socket.destroy();
        socket.on("error", closeOnError);
        void (async () => {
            try {
                const headerAuth = req.headers["risu-auth"];
                const token =
                    url.searchParams.get("risu-auth") || (Array.isArray(headerAuth) ? headerAuth[0] : headerAuth);
                const authorized = await authorize(token);
                if (socket.destroyed) return;
                if (!authorized) {
                    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
                    socket.destroy();
                    return;
                }
                const jobId = decodeURIComponent(match[1]);
                const clientId = url.searchParams.get("clientId") ?? undefined;
                const ticketValue = url.searchParams.get("ticket");
                const job = jobs.get(jobId);
                const refuse = (status: 404 | 409) => {
                    socket.write(`HTTP/1.1 ${status} ${status === 404 ? "Not Found" : "Conflict"}\r\n\r\n`);
                    socket.destroy();
                };
                if (!job || !clientId) {
                    refuse(404);
                    return;
                }
                expireTicket(job);
                const ticket =
                    ticketValue && job.ticket?.value === ticketValue && job.ticket.clientId === clientId
                        ? job.ticket
                        : null;
                if (ticketValue && (!canHandoff(job) || !ticket)) {
                    refuse(409);
                    return;
                }
                if (disposed || (!ticket && !participantJob(jobId, clientId))) {
                    refuse(404);
                    return;
                }
                const stamp = Number(url.searchParams.get("attach") ?? 0);
                const role = url.searchParams.get("role") ?? "owner";
                if (
                    !Number.isFinite(stamp) ||
                    stamp < (job.attachStamps.get(clientId) ?? -1) ||
                    (role !== "owner" && role !== "viewer")
                ) {
                    refuse(409);
                    return;
                }
                job.attachStamps.set(clientId, stamp);
                const protocolQuery = url.searchParams.get("proto");
                const protocolNumber = protocolQuery?.trim() ? Number(protocolQuery) : NaN;
                const proto = Number.isInteger(protocolNumber) && protocolNumber >= 0 ? protocolNumber : null;
                wsServer.handleUpgrade(req, socket, head, (ws) => {
                    socket.off("error", closeOnError);
                    if (
                        disposed ||
                        stamp < (job.attachStamps.get(clientId) ?? -1) ||
                        (ticket && (job.ticket !== ticket || !canHandoff(job) || clock() >= ticket.until))
                    ) {
                        ws.close();
                        return;
                    }
                    attach(
                        job,
                        ws,
                        clientId,
                        url.searchParams.get("liveness") === "1",
                        url.searchParams.get("hydration") === "patch",
                        role === "viewer",
                        ticket,
                        url.searchParams.get("rows") === "streamed",
                        proto,
                        url.searchParams.get("meta") === "fields",
                        url.searchParams.get("records") === "receipt",
                        url.searchParams.get("chatRevision"),
                        parseChatView(
                            url.searchParams.get("chatView"),
                            url.searchParams.get("tailFromMessageId"),
                            url.searchParams.get("omitMeta")?.split(","),
                        ) ?? { kind: "legacy" },
                    );
                });
            } catch {
                if (socket.destroyed) return;
                socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
                socket.destroy();
            }
        })();
        return true;
    }

    const runningJobs = () => [...jobs.values()].filter((job) => !job.ended);

    snapshots.onMaintenance(async () => {
        maintenancePending += 1;
        const running = runningJobs();
        for (const job of running) {
            abort(job, "maintenance");
        }
        await Promise.all(running.map((job) => job.finished));
        return () => {
            maintenancePending -= 1;
        };
    });

    type HandoffResult<T> =
        { ok: true; body: T } | { ok: false; status: 404 | 409 | 412; body: Record<string, unknown> };

    /** Targeted requests start a fresh fallback window even when the owner is already absent. */
    function handoff(
        jobId: string,
        body: GenerationHandoffBody,
        epoch: string | undefined,
    ): HandoffResult<{ offered: true }> {
        if (epoch !== store.epoch())
            return { ok: false, status: 412, body: { error: "EpochMismatch", epoch: store.epoch() } };
        const job = participantJob(jobId, body.clientId);
        if (!job || job.epoch !== store.epoch())
            return { ok: false, status: 404, body: { error: "Generation not found" } };
        // A targeted handoff must name a different owner; open offers also let the owner reattach.
        if (body.target === job.ownerClientId) return { ok: false, status: 409, body: { error: "alreadyOwner" } };
        expireTicket(job);
        if (!canHandoff(job) || job.ticket || job.pendingTakeover)
            return { ok: false, status: 409, body: { error: "handoffUnavailable" } };
        job.requestedAt = body.target ? clock() : null;
        openOffer(job, "requested", body.target);
        armOffer(job);
        return { ok: true, body: { offered: true } };
    }

    /**
     * Reserves an open offer for its eligible caller, including the current owner, with a one-use
     * ticket. Attach consumes it: the current owner reconnects and replays its requests; another
     * client waits as a pending viewer until the old owner's delivered requests settle.
     */
    function takeover(
        jobId: string,
        body: GenerationTakeoverBody,
        epoch: string | undefined,
    ): HandoffResult<GenerationTakeoverAnswer> {
        if (epoch !== store.epoch())
            return { ok: false, status: 412, body: { error: "EpochMismatch", epoch: store.epoch() } };
        const job = jobs.get(jobId);
        if (!job) {
            expireOutcomes(clock());
            const receipt = receipts?.read(jobId);
            if (kept.has(jobId) || (receipt && receipt.epoch === store.epoch())) {
                return { ok: false, status: 409, body: { error: "jobEnded" } };
            }
            return { ok: false, status: 404, body: { error: "Generation not found" } };
        }
        if (job.epoch !== store.epoch()) return { ok: false, status: 404, body: { error: "Generation not found" } };
        expireSilentOwners(job);
        expireTicket(job);
        armOffer(job);
        if (
            !canHandoff(job) ||
            !job.offer ||
            job.ticket ||
            job.pendingTakeover ||
            (job.offer.target && job.offer.target !== body.clientId)
        ) {
            return { ok: false, status: 409, body: { error: "handoffUnavailable" } };
        }
        const ticket: NonNullable<Job["ticket"]> = {
            value: randomUUID(),
            clientId: body.clientId,
            until: clock() + handoffTicketMs,
            offer: job.offer,
            timer: null,
        };
        job.ticket = ticket;
        closeOffer(job);
        const wake = () => {
            if (job.ticket !== ticket) return;
            expireTicket(job);
            if (job.ticket === ticket) {
                ticket.timer = setTimeout(wake, Math.max(1, ticket.until - clock()));
                ticket.timer.unref?.();
            }
        };
        ticket.timer = setTimeout(wake, Math.max(1, handoffTicketMs));
        ticket.timer.unref?.();
        return { ok: true, body: { ticket: ticket.value } };
    }

    return {
        create,
        handoff,
        takeover,
        handoffSnapshot(): HandoffOffer[] {
            keptOutcomes();
            for (const job of jobs.values()) {
                expireSilentOwners(job);
                expireTicket(job);
                armOffer(job);
            }
            return [...jobs.values()].flatMap((job) => (job.offer && canHandoff(job) ? [{ ...job.offer }] : []));
        },
        /** Content-free progress for every running job in the current epoch, sampled synchronously. */
        generationSnapshot(): GenerationProgressEntry[] {
            const epoch = store.epoch();
            return [...jobs.values()].filter((job) => !job.ended && job.epoch === epoch).map(progressEntry);
        },
        cancel,
        requestJob,
        releaseLookup,
        current,
        stop,

        /** The change feed's whole lock snapshot, with stored chat revisions sampled synchronously. */
        streamingSnapshot(): ChatStreamingSnapshot[] {
            return lock.ownedChats().map(({ characterId, chatId }) => ({
                ...chatStreaming(characterId, chatId),
                revision: store.chatRevision(characterId, chatId),
            }));
        },

        /** A job of any kind holds the chat from admission, before it owns any message. */
        chatBusy(characterId: string, chatId: string): boolean {
            return chatSlots.has(chatKey(characterId, chatId));
        },

        /**
         * The job callback an aux request runs inside (`POST /api/llm/request` with `channelCall`),
         * when `clientId` is the current owner, the job has not ended, and that callback is outstanding: its channel,
         * a copy of the job's targets as they are now (a `presetChain` pick included), and an unwatch
         * for `onSettled`, which runs once when the callback settles. Else `null`.
         */
        parentCallback(
            jobId: string,
            clientId: string | undefined,
            callbackId: string,
            onSettled: () => void,
        ): { channel: JobChannel; targets: CallbackTargets; unwatch: () => void; endJob: () => void } | null {
            const job = jobs.get(jobId);
            if (!job || job.ownerClientId !== clientId || job.ended) {
                return null;
            }
            const unwatch = job.channelLink.watchCallback(callbackId, onSettled);
            // A child callback's barrier failure, timeout, or disconnect ends the job.
            return unwatch
                ? {
                      channel: job.channelLink.channel,
                      targets: structuredClone(job.targets),
                      unwatch,
                      endJob: () => abort(job, "failed"),
                  }
                : null;
        },

        /**
         * A participant's job, also readable by a valid ticket or pending takeover holder. Kept
         * outcomes retain the creator and final owner; disk receipts remain creator-only.
         */
        status(jobId: string, clientId: string | undefined): GenerationStatus | null {
            keptOutcomes();
            const job = jobs.get(jobId);
            if (job) {
                expireTicket(job);
                if (
                    !clientId ||
                    (!participantJob(jobId, clientId) &&
                        job.ticket?.clientId !== clientId &&
                        job.pendingTakeover?.clientId !== clientId)
                )
                    return null;
                return projectStatus(status(job), job, clientId);
            }
            expireOutcomes(clock());
            const outcome = kept.get(jobId);
            if (outcome) {
                return outcome.clientId === clientId || outcome.ownerClientId === clientId
                    ? projectStatus(outcome.status, outcome, clientId)
                    : null;
            }
            const receipt = receipts?.read(jobId);
            return receipt && receipt.clientId === clientId && receipt.epoch === store.epoch() ? receipt.status : null;
        },

        /**
         * The dispatched client reports its cancelled callback drained, including after a handoff:
         * the client's lane it kept is free (`server/src/jobs/channel.ts` createChannelHub). Also for
         * an ended job still in the registry, not a collected outcome; false when the callback holds
         * no lane. Null: no such job, or a non-participant without that dispatched hold.
         */
        callbackDrained(jobId: string, clientId: string | undefined, callbackId: string): boolean | null {
            const job = jobs.get(jobId);
            if (!job || !clientId) return null;
            const drained = job.channelLink.drained(callbackId, clientId);
            return drained || participantJob(jobId, clientId) ? drained : null;
        },

        /** A participant stops its job; the first stopper determines the other participant's terminal. */
        abort(jobId: string, clientId: string | undefined): boolean | null {
            const job = participantJob(jobId, clientId);
            if (!job) return null;
            if (!job.ended && !job.abortReason) job.stoppedBy = clientId;
            return abort(job, "aborted");
        },

        /**
         * A participant's stop of the job's registered initial memory run `runId`: the run stops after the
         * summary in progress, the job goes on. 412 for another epoch, 404 for an unknown job or
         * another client's, 409 for an ended job (`jobEnded`), no registered run (`noMemoryRun`), or
         * another run (`otherMemoryRun`). Asking again while the run is registered succeeds again.
         */
        requestMemoryStop(
            jobId: string,
            clientId: string | undefined,
            runId: string,
            epoch: string | undefined,
        ): MemoryStopResult {
            if (epoch !== store.epoch()) {
                return { ok: false, status: 412, body: { error: "EpochMismatch", epoch: store.epoch() } };
            }
            const job = participantJob(jobId, clientId);
            if (!job) {
                return { ok: false, status: 404, body: { error: "Generation not found" } };
            }
            if (job.ended) {
                return { ok: false, status: 409, body: { error: "jobEnded" } };
            }
            if (!job.memoryControl) {
                return { ok: false, status: 409, body: { error: "noMemoryRun" } };
            }
            if (job.memoryControl.runId !== runId) {
                return { ok: false, status: 409, body: { error: "otherMemoryRun" } };
            }
            job.memoryControl.stopRequested = true;
            return { ok: true };
        },

        handleUpgrade,

        startGc() {
            if (gcTimer || closed) {
                return;
            }
            gcTimer = setInterval(() => {
                const now = clock();
                expireOutcomes(now);
                expireCancelled(now);
                receipts?.prune(now);
                for (const [id, job] of jobs) {
                    if (job.ended && now - job.endedAt >= JOB_DONE_GRACE_MS) {
                        for (const ws of allSockets(job)) {
                            ws.close();
                        }
                        keepOutcome(job, now);
                        if (job.requestId && requestJobs.get(job.requestId) === id) requestJobs.delete(job.requestId);
                        jobs.delete(id);
                    } else if (!job.ended && now - job.startedAt >= JOB_MAX_DURATION_MS) {
                        abort(job, "timeout");
                    }
                }
            }, JOB_GC_INTERVAL_MS);
            gcTimer.unref();
        },

        /** Refuses new jobs and aborts every running one (their deadline starts now). */
        beginShutdown() {
            closed = true;
            if (gcTimer) {
                clearInterval(gcTimer);
                gcTimer = null;
            }
            for (const job of runningJobs()) {
                abort(job, "shutdown");
            }
        },

        /** Resolves once every job has ended (bounded by the abort deadline after `beginShutdown`). */
        drain(): Promise<void> {
            return Promise.all(runningJobs().map((job) => job.finished)).then(() => {});
        },

        /** The jobs not ended yet (`state.json`). */
        live(): number {
            let live = 0;
            for (const job of jobs.values()) {
                if (!job.ended) {
                    live++;
                }
            }
            return live;
        },
        /** Closes every socket; call after `drain`. */
        dispose() {
            disposed = true;
            for (const job of jobs.values()) {
                clearHandoff(job);
                clearOutputTimer(job);
                for (const ws of allSockets(job)) {
                    const live = liveness.get(ws);
                    if (live?.timer) clearTimeout(live.timer);
                    ws.close();
                }
            }
            wsServer.close();
        },
    };
}

/**
 * Registry capabilities: job-id controls are participant-scoped; current/stop and request-id cancel
 * cross owners.
 */
export type GenerationJobs = ReturnType<typeof createGenerationJobs>;
