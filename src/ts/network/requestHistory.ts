import {
    REQUEST_HISTORY_JOBS_PATH,
    REQUEST_HISTORY_PATH,
    REQUEST_HISTORY_SHARE_PATH,
    REQUEST_HISTORY_SHARES_PATH,
    type RequestHistoryJob,
    type RequestHistoryJobPage,
    type RequestHistoryPage,
    type RequestHistoryRecord,
    type RequestHistoryShareBody,
    type RequestHistoryShareList,
    type RequestHistoryShareResult,
    type RequestHistoryStatus,
} from "../../../shared/requestHistory.ts";
import { authFetch } from "../storage/serverAuth";

/**
 * The server's LLM request history: the viewer's reads, its "Delete all", and sharing for support.
 * Each call throws `RequestHistoryError` for an answer that is not a success, with the server's
 * message when it sent one.
 */

/** Page filters; absent, null, and empty-string values are omitted from the URL query. */
export type RequestHistoryQuery = {
    cursor?: string | null;
    limit?: number;
    chaId?: string | null;
    chatId?: string | null;
    jobId?: string | null;
    status?: RequestHistoryStatus | null;
};

/** An unsuccessful HTTP answer's status, optional code, and server error text, falling back to `HTTP <status>`. */
export class RequestHistoryError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly code: string | null = null,
    ) {
        super(message);
        this.name = "RequestHistoryError";
    }
}

async function failure(response: Response): Promise<RequestHistoryError> {
    let message = `HTTP ${response.status}`;
    let code: string | null = null;
    try {
        const body = (await response.json()) as { error?: unknown; code?: unknown };
        if (typeof body?.error === "string" && body.error !== "") {
            message = body.error;
        }
        if (typeof body?.code === "string" && body.code !== "") {
            code = body.code;
        }
    } catch {}
    return new RequestHistoryError(message, response.status, code);
}

/** `path` with the query's present values. */
function withQuery(path: string, query: Record<string, unknown>): string {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) {
        if (value !== undefined && value !== null && value !== "") {
            params.set(name, String(value));
        }
    }
    const search = params.toString();
    return search ? `${path}?${search}` : path;
}

/** A page of summaries, newest first. */
export async function listRequestHistory(query: RequestHistoryQuery = {}): Promise<RequestHistoryPage> {
    const response = await authFetch(withQuery(REQUEST_HISTORY_PATH, query), { cache: "no-store" });
    if (!response.ok) {
        throw await failure(response);
    }
    return (await response.json()) as RequestHistoryPage;
}

/** Job page filters, omitted from the URL like `RequestHistoryQuery`'s. */
export type RequestHistoryJobQuery = Pick<RequestHistoryQuery, "cursor" | "limit" | "chaId" | "chatId">;

/** A page of the timed generation jobs, newest first. */
export async function listRequestHistoryJobs(query: RequestHistoryJobQuery = {}): Promise<RequestHistoryJobPage> {
    const response = await authFetch(withQuery(REQUEST_HISTORY_JOBS_PATH, query), { cache: "no-store" });
    if (!response.ok) {
        throw await failure(response);
    }
    return (await response.json()) as RequestHistoryJobPage;
}

/** One job's outcome and timing, or null when the history has none (a job it never timed, or a removed row). */
export async function readRequestHistoryJob(id: string): Promise<RequestHistoryJob | null> {
    const response = await authFetch(`${REQUEST_HISTORY_JOBS_PATH}/${encodeURIComponent(id)}`, {
        cache: "no-store",
    });
    if (response.status === 404) {
        return null;
    }
    if (!response.ok) {
        throw await failure(response);
    }
    return (await response.json()) as RequestHistoryJob;
}

/**
 * One request with its content, or null when the history no longer has it. Aborting `signal` stops the
 * read and rejects it. A caching reader can take the uncompressed JSON size before parsing,
 * including field names and escaping that the server's storage charge omits.
 */
export async function readRequestHistory(
    id: string,
    options: { signal?: AbortSignal; onBodyBytes?: (bytes: number) => void } = {},
): Promise<RequestHistoryRecord | null> {
    const response = await authFetch(`${REQUEST_HISTORY_PATH}/${encodeURIComponent(id)}`, {
        cache: "no-store",
        signal: options.signal,
    });
    if (response.status === 404) {
        return null;
    }
    if (!response.ok) {
        throw await failure(response);
    }
    if (!options.onBodyBytes) return (await response.json()) as RequestHistoryRecord;
    const body = await response.arrayBuffer();
    options.onBodyBytes(body.byteLength);
    return JSON.parse(new TextDecoder().decode(body)) as RequestHistoryRecord;
}

/** Removes every request of the history. */
export async function deleteRequestHistory(): Promise<void> {
    const response = await authFetch(REQUEST_HISTORY_PATH, { method: "DELETE" });
    if (!response.ok) {
        throw await failure(response);
    }
}

/** Shares a job's requests to the server's diagnostics folder, or withdraws the share. */
export async function shareRequestHistory(body: RequestHistoryShareBody): Promise<RequestHistoryShareResult> {
    const response = await authFetch(REQUEST_HISTORY_SHARE_PATH, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        throw await failure(response);
    }
    return (await response.json()) as RequestHistoryShareResult;
}

/** The shares the diagnostics folder holds, newest first. */
export async function listRequestHistoryShares(): Promise<RequestHistoryShareList> {
    const response = await authFetch(REQUEST_HISTORY_SHARES_PATH, { cache: "no-store" });
    if (!response.ok) {
        throw await failure(response);
    }
    return (await response.json()) as RequestHistoryShareList;
}
