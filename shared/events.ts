import type { GenerationKind, GenerationStage, MemoryTaskStatus, StreamingMessage } from "./jobs.ts";
import type { ChangeSet } from "./resources.ts";
import type { RemoteCommandFrameState } from "./remoteCommands.ts";

/**
 * The path of the live-update socket (`/api/events/ws?risu-auth=<JWT>`). Optional `proto` is a finite
 * non-negative integer logged on connection (invalid or absent: none), never enforced.
 */
export const EVENT_FEED_PATH = "/api/events/ws";

/** Presence names are capped in UTF-16 code units, on both the tab and server. */
export const MAX_FEED_CLIENT_NAME = 64;
export const MAX_FEED_CLIENTS = 64;

/** A registered live-update socket's tab identity, worker preference, and optional command-host mode. */
export type FeedClient = { clientId: string; name: string; worker: boolean; host?: boolean };
/** Client-to-server live-update frames: presence registration and in-band JWT deadline refresh. */
export type EventFeedClientMessage = ({ type: "register" } & FeedClient) | { type: "auth"; token: string };

/**
 * A chat's generation locks after a job's write or end: every message of the chat a generation job
 * still owns, each with its generation and the newest chunk `seq` its stored text includes (the
 * shape of a job's chat events). Empty: no message of the chat is locked.
 */
export type ChatStreaming = { characterId: string; id: string; streaming: StreamingMessage[] };

/**
 * A chat's current generation locks. `revision` is the chat's stored revision sampled in the same
 * synchronous step as the ownership, not a version of the ownership (null: the chat is gone).
 */
export type ChatStreamingSnapshot = ChatStreaming & { revision: string | null };

/**
 * A chat's memory task status (HypaV3 summaries or the Structured Memory writer) on the live-update
 * socket: the running task, else the queued one, else the last terminal (kept 10 minutes).
 * A terminal carries `terminalRevision`, the chat's revision when the task's writes closed (null:
 * the chat is gone).
 */
export type MemoryTaskEntry = { characterId: string; chatId: string; status: MemoryTaskStatus };

/** An offer contains only job identity and routing, never chat content. */
export type HandoffOffer = {
    epoch: string;
    jobId: string;
    characterId: string;
    chatId: string;
    state: "open" | "closed";
    reason: "absent" | "preferred" | "requested";
    target?: string;
};

/** A running job's content-free progress, sampled from the process-local generation registry. */
export type GenerationProgressEntry = {
    jobId: string;
    characterId: string;
    chatId: string;
    kind: GenerationKind;
    /** The immutable creating client, also used by GenerationCurrent.owned. */
    clientId: string;
    /** Admission time and sampling time, in server-clock milliseconds. */
    startedAt: number;
    at: number;
    stage?: GenerationStage;
    retry?: number;
    /**
     * Approximate local token count of the reply being generated now. `since` is when its first
     * counted text was noted and `at` when this measurement was sampled, in server-clock
     * milliseconds. `rate` is the server's recent 5-second sliding-window speed in tokens/s once a
     * periodic sample has elapsed.
     */
    output?: { tokens: number; since: number; at: number; rate?: number };
};

/**
 * A server translation run's content-free progress (`server/src/translation/runner.ts`): which
 * message it translates, never the message's text or a failure's text.
 */
export type TranslationProgressEntry = {
    /** One run of the message; the message's next run has another id. */
    runId: string;
    characterId: string;
    chatId: string;
    messageId: string;
    /** The run's start and this sample, in server-clock milliseconds. */
    startedAt: number;
    at: number;
    /**
     * The provider request the run is on, counted over batches times steps (`index` from 1); only on
     * a run of more than one. A batch's per-chunk fallback requests count as that batch's parts.
     */
    part?: { index: number; total: number };
    /** Re-sent attempts of the current request; absent before the first. */
    retry?: number;
};

/**
 * How a translation run ended: its translation stored (`applied`), dropped because the message, its
 * text, or its stored translation changed or a newer run replaced it (`ignored`, also a 404 or 409
 * end), `cancelled` through the cancel route, or `failed` (a 429 or 5xx end).
 */
export type TranslationRunOutcome = "applied" | "ignored" | "cancelled" | "failed";

/**
 * A frame of the live-update socket, server to client:
 * - `hello`: sent once on every connection with the database epoch, current generation locks
 *   (`streaming`), every chat's memory task status (`memoryTasks`), and optional open handoff offers
 *   (`handoffs`), running job progress (`generations`), running translations (`translations`), and
 *   connected clients (`clients`); these
 *   snapshots replace the client's whole sets. The optional `digest` fingerprints the revision listing
 *   sampled with those snapshots. A matching advertised map reconciles locally; otherwise the client reads
 *   `GET /api/resources/revisions`, as a digest-checked log replay up to the optional `cursor`
 *   (the change log's high-water mark) or as the whole listing. The optional `build` identifies the
 *   client build served by this server.
 * - `change`: one committed write's refs and revisions, optionally with record or by-id chat patches;
 *   `streaming` lists the locks of every chat a generation job's write touched, or whose locks the
 *   job's end released (then `changes` may be empty); the optional `cursor` is the newest log row
 *   of its refs, absent from a lock-only frame and on older servers;
 * - `memoryTask`: a chat's memory task status changed (in `epoch`); a memory task's write reaches
 *   the client as its `change` frame first;
 * - `handoff`: a content-free job handoff offer opened or closed;
 * - `generation`: a content-free running job's progress or its end, process-local like `memoryTask` and `handoff`;
 * - `translation`: a content-free translation run's progress or its end, process-local like `generation`;
 *   a run's `ended` comes after the `change` frame of its write;
 * - `clients`: the whole registered-client list; presence is process-local and has no epoch;
 * - `remoteCommand`: a content-free pickup or stop notice to one command target;
 * - `remoteCommandState`: a content-free state change to one command sender;
 * - `epoch`: a restore or import replaced the database; the client reloads;
 * - `ping`: the heartbeat.
 */
export type EventFeedFrame =
    | {
          type: "hello";
          rerollInPlace?: true;
          epoch: string;
          streaming: ChatStreamingSnapshot[];
          memoryTasks: MemoryTaskEntry[];
          digest?: string;
          /** Optional on older servers; the log high-water cursor sampled with the digest. */
          cursor?: number;
          build?: string;
          handoffs?: HandoffOffer[];
          generations?: GenerationProgressEntry[];
          translations?: TranslationProgressEntry[];
          clients?: FeedClient[];
      }
    | { type: "change"; epoch: string; changes: ChangeSet; streaming?: ChatStreaming[]; cursor?: number }
    | ({ type: "memoryTask"; epoch: string } & MemoryTaskEntry)
    | ({ type: "handoff" } & HandoffOffer)
    | ({ type: "generation"; epoch: string } & (
          | ({ state: "running" } & GenerationProgressEntry)
          | { state: "ended"; jobId: string; characterId: string; chatId: string }
      ))
    | ({ type: "translation"; epoch: string } & (
          | ({ state: "running" } & TranslationProgressEntry)
          | {
                state: "ended";
                runId: string;
                characterId: string;
                chatId: string;
                messageId: string;
                outcome: TranslationRunOutcome;
            }
      ))
    | { type: "clients"; clients: FeedClient[] }
    | { type: "remoteCommand"; epoch: string; commandId: string; stop?: true }
    | { type: "remoteCommandState"; epoch: string; commandId: string; state: RemoteCommandFrameState; code?: string }
    | { type: "epoch"; epoch: string }
    | { type: "ping"; ts: number };

/**
 * The memory task routes: `POST` starts a chat's task (`MemoryTaskStartBody`), `DELETE
 * <path>/:characterId/:chatId` cancels it. Both are refused with 503 `notEnabled` only on a server
 * without a memory task service (`memoryTasks: "disabled"`).
 */
export const MEMORY_TASKS_PATH = "/api/memory/tasks";

export type MemoryTaskStartBody = { characterId: string; chatId: string };

/**
 * A manual start's answer: the chat's task runs or is queued (also a retained input queued now), or
 * no usable input is retained and the chat's next send hands one off (`pendingManual`).
 */
export type MemoryTaskStartAnswer =
    { outcome: "running" | "queued"; status: MemoryTaskStatus } | { outcome: "pendingManual" };

/** A cancel's answer: whether a queued or running task, or a waiting manual start, was cancelled. */
export type MemoryTaskCancelAnswer = { cancelled: boolean };
