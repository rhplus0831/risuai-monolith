/**
 * The LLM request history's wire shapes: what the server's store
 * (`server/src/data/requestHistory.ts`) answers and its routes
 * (`server/src/routes/requestHistory.ts`) send to the app's viewer.
 */

import { GENERATION_STAGES, type GenerationStage } from "./jobs.ts";

export const REQUEST_HISTORY_PATH = "/api/request-history";

export const REQUEST_HISTORY_STATUSES = ["pending", "success", "error", "aborted", "interrupted"] as const;

export type RequestHistoryStatus = (typeof REQUEST_HISTORY_STATUSES)[number];

/**
 * A provider's error code (OpenAI `error.code`, Anthropic `error.type`, Google `error.status`): the
 * only provider text a content-free record may carry.
 */
export const PROVIDER_CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

export function isProviderCode(value: unknown): value is string {
    return typeof value === "string" && PROVIDER_CODE_PATTERN.test(value);
}

export type RequestHistoryFieldCut = { originalBytes: number; storedBytes: number };

/** Every cut field: `prompt`, `error`, a short field by name, or `exchange.<index>.<field>`. */
export type RequestHistoryTruncation = Record<string, RequestHistoryFieldCut>;

export type RequestHistorySummary = {
    id: string;
    jobId: string | null;
    source: string;
    mode: string;
    chaId: string | null;
    chatId: string | null;
    messageId: string | null;
    modelId: string | null;
    profileId: string | null;
    profileName: string | null;
    provider: string | null;
    /** The request interception prompts inserted into the request; null when none was recorded. */
    interceptions: number | null;
    startedAt: number;
    firstByteAt: number | null;
    completedAt: number | null;
    status: RequestHistoryStatus;
    httpStatus: number | null;
    providerCode: string | null;
    hasError: boolean;
    requestBytes: number | null;
    responseBytes: number | null;
    content: boolean;
    /** Exchanges offered to the row, kept or not. */
    exchangeCount: number;
    /** Exchanges kept (at most 32). */
    storedExchanges: number;
    /** Whether a field was cut or an exchange dropped. */
    truncated: boolean;
    sharedAt: number | null;
    /** The bytes the row counts toward the byte cap. */
    bytes: number;
};

export type RequestHistoryExchange = {
    url: string;
    header: string;
    body: string;
    response: string;
    success: boolean;
    status: number | null;
    date: string;
    responseType: string | null;
};

export type RequestHistoryRecord = RequestHistorySummary & {
    error: string | null;
    /** The prompt's JSON text (it may be cut), or null (content off, none given, or unserializable). */
    prompt: string | null;
    /** In order; null when content is off. */
    exchanges: RequestHistoryExchange[] | null;
    truncation: RequestHistoryTruncation;
};

/** `GET /api/request-history`: a page of summaries, newest first. */
export type RequestHistoryPage = {
    items: RequestHistorySummary[];
    /** The cursor of the next page, null on the last. */
    next: string | null;
};

/**
 * `PUT`: shares a job's requests to the diagnostics folder for support, or withdraws the share
 * Body: `RequestHistoryShareBody`.
 */
export const REQUEST_HISTORY_SHARE_PATH = "/api/request-history/share";

/** The share route's 500 body carries this `code` beside `error` when an older copy remains. */
export const REQUEST_HISTORY_SHARE_OLDER_COPIES_REMAIN = "share-older-copies-remain";

export type RequestHistoryErrorCode = typeof REQUEST_HISTORY_SHARE_OLDER_COPIES_REMAIN;

/** `GET`: the shares the folder holds (`RequestHistoryShareList`), kept even when their rows are gone. */
export const REQUEST_HISTORY_SHARES_PATH = "/api/request-history/shares";

const UUID_TEXT = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** A request id the server issues (`randomUUID`). */
export const SHARE_REQUEST_ID = new RegExp(`^${UUID_TEXT}$`);

/** A history job id: a generation UUID, a translation run's `translate-<UUID>`, or a memory task's `memory-<UUID>`. */
export const SHARE_JOB_ID = new RegExp(`^(?:(?:translate|memory)-)?${UUID_TEXT}$`);

/**
 * What a share is of: a job (every request of it), or a request that ran without a job (a tab's own
 * request), shared alone.
 */
export type RequestHistoryShareTarget = { jobId: string; requestId: null } | { jobId: null; requestId: string };

/**
 * A share or a withdrawal. A `requestId` whose row has a job stands for that job; a withdrawal of a
 * request whose row is gone withdraws that request's own share.
 */
export type RequestHistoryShareBody =
    | { jobId: string; requestId?: undefined; shared: boolean }
    | { requestId: string; jobId?: undefined; shared: boolean };

export type RequestHistoryShareResult = RequestHistoryShareTarget & {
    shared: boolean;
    /** The share's time, null after a withdrawal. */
    sharedAt: number | null;
    /** The rows marked (a share: every row in the shared copy) or unmarked (a withdrawal). */
    ids: string[];
};

export type RequestHistoryShareEntry = RequestHistoryShareTarget & { sharedAt: number };

/** `GET /api/request-history/shares`: newest first. */
export type RequestHistoryShareList = { items: RequestHistoryShareEntry[] };

/**
 * `GET`: the generation jobs the history timed (`RequestHistoryJobPage`), newest first;
 * `GET <path>/:id` reads one (`RequestHistoryJob`).
 */
export const REQUEST_HISTORY_JOBS_PATH = "/api/request-history/jobs";

/** `running` until the job's end is written; `interrupted` when the server stopped while it ran. */
export const REQUEST_HISTORY_JOB_STATUSES = ["running", "done", "error", "aborted", "interrupted"] as const;

export type RequestHistoryJobStatus = (typeof REQUEST_HISTORY_JOB_STATUSES)[number];

/**
 * What a job's time is metered by inside its spans: `scripts` is the script worker pool (regex
 * scripts, single regexes, Lua, with the wait for a free worker and a Lua run's host calls), `tokens`
 * the token counter (the tokenizer worker, its caches, and a remote count), and `embeddings` the
 * embedding env's remote requests through their body reads and local Transformers calls. Vector
 * cache hits make no provider call; the env's legacy SupaMemory completions request is also metered.
 */
export const REQUEST_HISTORY_JOB_METERS = ["scripts", "tokens", "embeddings"] as const;

export type RequestHistoryJobMeter = (typeof REQUEST_HISTORY_JOB_METERS)[number];

/**
 * A meter inside one span: `ms` is the time at least one of its calls was outstanding (overlapping
 * calls count once), `calls` the calls that ended in the span.
 */
export type RequestHistoryJobMeterValue = { ms: number; calls: number };

/**
 * A stretch of a job in one presentation stage (`GENERATION_STAGES`), in order. `stage` null is the
 * time before the job's first stage, which is the whole job for a kind that reports none.
 */
export type RequestHistoryJobSpan = {
    stage: GenerationStage | null;
    /** Milliseconds from the job's start. */
    at: number;
    ms: number;
    meters?: Partial<Record<RequestHistoryJobMeter, RequestHistoryJobMeterValue>>;
};

/** The most spans a job's timing keeps; a later stage change is only counted (`dropped`). */
export const REQUEST_HISTORY_JOB_SPANS = 64;

export type RequestHistoryJobTiming = {
    spans: RequestHistoryJobSpan[];
    /** Stage changes after the last kept span; their time is in no span. */
    dropped: number;
};

/** A generation job the history timed: its outcome and where its time went, with no content. */
export type RequestHistoryJob = {
    id: string;
    /** The job's `GenerationKind`. */
    kind: string;
    chaId: string | null;
    chatId: string | null;
    startedAt: number;
    endedAt: number | null;
    status: RequestHistoryJobStatus;
    /** A failed job's `GenerationErrorStage`, when it named one. */
    errorStage: string | null;
    /** A failed job's `GenerationErrorReason`. */
    reason: string | null;
    /** Null until the job ended, and for an interrupted one. */
    timing: RequestHistoryJobTiming | null;
    /** The request rows of the job the history still holds. */
    requests: number;
};

/** `GET /api/request-history/jobs`: a page of jobs, newest first. */
export type RequestHistoryJobPage = {
    items: RequestHistoryJob[];
    /** The cursor of the next page, null on the last. */
    next: string | null;
};

const wholeMs = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;

/**
 * A job timing as the history stores and answers it, from any value: whole nonnegative
 * milliseconds and counts, known stages and meters, at most `REQUEST_HISTORY_JOB_SPANS` spans. A
 * span with a malformed time or stage is left out; null when the value is no timing at all.
 */
export function parseJobTiming(value: unknown): RequestHistoryJobTiming | null {
    if (typeof value !== "object" || value === null || !Array.isArray((value as { spans?: unknown }).spans)) {
        return null;
    }
    const input = value as { spans: unknown[]; dropped?: unknown };
    const spans: RequestHistoryJobSpan[] = [];
    let dropped = wholeMs(input.dropped) ?? 0;
    for (const entry of input.spans) {
        if (typeof entry !== "object" || entry === null) {
            continue;
        }
        const span = entry as { stage?: unknown; at?: unknown; ms?: unknown; meters?: unknown };
        const stage = span.stage === null ? null : GENERATION_STAGES.find((known) => known === span.stage);
        const at = wholeMs(span.at);
        const ms = wholeMs(span.ms);
        if (stage === undefined || at === null || ms === null) {
            continue;
        }
        if (spans.length === REQUEST_HISTORY_JOB_SPANS) {
            dropped++;
            continue;
        }
        const meters: RequestHistoryJobSpan["meters"] = {};
        if (typeof span.meters === "object" && span.meters !== null) {
            for (const name of REQUEST_HISTORY_JOB_METERS) {
                const meter = (span.meters as Record<string, unknown>)[name] as
                    { ms?: unknown; calls?: unknown } | null | undefined;
                const meterMs = wholeMs(meter?.ms);
                const calls = wholeMs(meter?.calls);
                if (meterMs !== null && calls !== null && (meterMs > 0 || calls > 0)) {
                    meters[name] = { ms: meterMs, calls };
                }
            }
        }
        spans.push({ stage, at, ms, ...(Object.keys(meters).length > 0 ? { meters } : {}) });
    }
    return { spans, dropped };
}

/** A timing's sums as a diagnostics `job` event carries them: `<stage>Ms` and `<meter>Ms`. */
export type JobTimingTotals = Partial<Record<`${GenerationStage | RequestHistoryJobMeter}Ms`, number>>;

/**
 * The time of each stage a timing holds (every span of the stage added up) and of each meter with a
 * call or a time (added up over all spans, the span without a stage included). A stage the job never
 * reported and a meter it never used have no field.
 */
export function jobTimingTotals(timing: RequestHistoryJobTiming): JobTimingTotals {
    const totals: JobTimingTotals = {};
    for (const span of timing.spans) {
        if (span.stage !== null) {
            totals[`${span.stage}Ms`] = (totals[`${span.stage}Ms`] ?? 0) + span.ms;
        }
        for (const name of REQUEST_HISTORY_JOB_METERS) {
            const meter = span.meters?.[name];
            if (meter) {
                totals[`${name}Ms`] = (totals[`${name}Ms`] ?? 0) + meter.ms;
            }
        }
    }
    return totals;
}
