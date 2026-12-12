import { cleanupStaging } from "../http/spool.ts";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { Context, Hono, MiddlewareHandler } from "hono";
import {
    CHAT_HISTORY_CAPTURES_PATH,
    CHAT_HISTORY_CHATS_PATH,
    CHAT_HISTORY_DELETE_PATH,
    CHAT_HISTORY_EXPORT_PATH,
    CHAT_HISTORY_IMPORT_PATH,
    CHAT_HISTORY_PATH,
    CHAT_HISTORY_PIN_PATH,
    CHAT_HISTORY_DOWNLOAD_PATH,
    CHAT_HISTORY_RESTORE_PATH,
    CHAT_HISTORY_RUN_PATH,
    CHAT_HISTORY_STATUS_PATH,
    isChatHistoryGeneration,
    MAX_CHAT_HISTORY_CAPTURE_ID_LENGTH,
    MAX_CHAT_HISTORY_DELETE_IDS,
    MAX_CHAT_HISTORY_LIST_LIMIT,
} from "../../../shared/chatHistory.ts";
import type {
    ChatHistoryCapturePage,
    ChatHistoryDeleteAnswer,
    ChatHistoryDeleteScope,
    ChatHistoryErrorAnswer,
    ChatHistoryErrorCode,
    ChatHistoryImportAnswer,
    ChatHistoryLineagePage,
    ChatHistoryPinAnswer,
    ChatHistoryRanAnswer,
    ChatHistoryStatusAnswer,
} from "../../../shared/chatHistory.ts";
import { isValidResourceId } from "../../../shared/resources.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { runChatHistoryFileWorker } from "../data/chatHistoryFile/runner.ts";
import { ChatHistoryFileRefusal } from "../data/chatHistoryFile/validate.ts";
import type { ChatHistoryPass } from "../data/chatHistoryPass.ts";
import type { ChatHistoryFailed, ChatHistoryStore, ChatHistoryUnavailable } from "../data/chatHistoryStore.ts";
import {
    captureCharacter,
    captureStream,
    CaptureRefusal,
    openCapture,
    restoreCapture,
} from "../data/chatHistoryCapture.ts";
import { ResourceEpochError, type ResourceStore } from "../data/resourceStore.ts";
import type { ResourceKindRegistry } from "../data/kinds.ts";
import type { MaintenanceGate } from "../data/snapshots.ts";
import { MaintenanceError } from "../data/snapshots.ts";
import { readJsonBody } from "../http/body.ts";
import { compressedJson, compressedStream, pickEncoding } from "../http/compressedJson.ts";
import { type DiskStatfs, ensureFreeSpace, InsufficientStorageError, liveDatabaseBytes } from "../http/diskSpace.ts";
import { makeStaging, spool } from "../http/spool.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";
import { limitedBody } from "./limitedBody.ts";

export { CHAT_HISTORY_IMPORT_PATH, CHAT_HISTORY_PATH };

/** The POST routes' body cap (their own, after the auth; the app's 100 MiB limit skips these paths). */
export const CHAT_HISTORY_BODY_BYTES = 64 * 1024;

/**
 * The routes that read a body under `CHAT_HISTORY_BODY_BYTES`, for the app's body-limit middleware. The
 * import is not one: its raw body is the history file, capped by `maxImportBytes` instead.
 */
export const CHAT_HISTORY_POST_PATHS: readonly string[] = [
    CHAT_HISTORY_DOWNLOAD_PATH,
    CHAT_HISTORY_RESTORE_PATH,
    CHAT_HISTORY_PIN_PATH,
    CHAT_HISTORY_DELETE_PATH,
    CHAT_HISTORY_RUN_PATH,
    CHAT_HISTORY_EXPORT_PATH,
];

/** The size of one read of the staged copy while it is sent. */
const EXPORT_CHUNK_BYTES = 1024 * 1024;

/** A list cursor or page size: a positive decimal integer. */
const POSITIVE_INTEGER = /^[1-9][0-9]{0,15}$/;

type Refused = { refused: Response };

/** Whether `body` has exactly the keys `keys`. */
function hasExactKeys(body: Record<string, unknown>, keys: readonly string[]): boolean {
    const own = Object.keys(body);
    return own.length === keys.length && keys.every((key) => Object.hasOwn(body, key));
}

/** A capture id a request may name: a non-empty string of at most `MAX_CHAT_HISTORY_CAPTURE_ID_LENGTH`. */
function isCaptureId(id: unknown): id is string {
    return typeof id === "string" && id.length >= 1 && id.length <= MAX_CHAT_HISTORY_CAPTURE_ID_LENGTH;
}

/** A delete body: exactly one `ChatHistoryDeleteScope`, or null. */
function parseDeleteScope(body: Record<string, unknown>): ChatHistoryDeleteScope | null {
    switch (body.scope) {
        case "captures": {
            const ids = body.ids;
            return hasExactKeys(body, ["scope", "ids"]) &&
                Array.isArray(ids) &&
                ids.length >= 1 &&
                ids.length <= MAX_CHAT_HISTORY_DELETE_IDS &&
                ids.every(isCaptureId)
                ? { scope: "captures", ids }
                : null;
        }
        case "lineage":
            return hasExactKeys(body, ["scope", "characterId", "chatId"]) &&
                isValidResourceId(body.characterId) &&
                isValidResourceId(body.chatId)
                ? { scope: "lineage", characterId: body.characterId, chatId: body.chatId }
                : null;
        case "notConnected":
        case "all":
            return hasExactKeys(body, ["scope"]) ? { scope: body.scope } : null;
        default:
            return null;
    }
}

/**
 * The chat history (`server/src/data/chatHistoryStore.ts`) for the Storage page: JWT, the shared
 * limiter. The history is not part of the resource store's epoch, so no route carries or checks the
 * epoch header. Restore checks the maintenance gate because it creates a live chat.
 * The app's admission middleware refuses these routes during shutdown (the history file closes at
 * dispose) and makes every answer `no-store`, the limiter's 429 and the body limit's 413 included.
 * Every refusal is a `ChatHistoryErrorAnswer` whose `error` is a stable `ChatHistoryErrorCode`.
 *
 * - `GET /status`: `ChatHistoryStatusAnswer`, the store's status and `chatHistoryEnabled`. An
 *   unavailable store is a 200 that says so with its reason; a failed status read is 500 `failed`,
 *   a failed setting read 500 `settingsReadFailed`.
 * - `GET /chats?cursor&limit&characterId&notConnected=1`: `ChatHistoryLineagePage`, lineages in
 *   creation order with their state, optionally of one character and only those not connected.
 * - `GET /captures?characterId&chatId&cursor&limit`: `ChatHistoryCapturePage`, one lineage's
 *   captures newest first; 404 `missing` when the store has no lineage of that chat.
 * - `POST /download` `{ id, includeMemos? }`: a streamed chat JSON file after page validation, sent
 *   zstd or gzip (level 1, `pickEncoding`) when the request's `Accept-Encoding` takes one, with
 *   `Vary: Accept-Encoding` either way. The stream deadline and the transfer slot hold until the
 *   answer's bytes, compressed or not, are read to their end, cancelled, or cut off.
 * - `POST /restore` `{ id, createdAtLabel? }`: a fresh live chat and atomic memory restore.
 * - `POST /pin` `{ id, pinned }`: `ChatHistoryPinAnswer`; 404 `missing`, 409 `pinLimit`.
 * - `POST /delete` with a `ChatHistoryDeleteScope`: `ChatHistoryDeleteAnswer`; pinned captures go
 *   too. Ids the store does not have delete nothing.
 * - `POST /run` with an empty or `{}` body: a pass now, answered when it ends with
 *   `ChatHistoryRanAnswer`; 409 `running` or `maintenance`, 503 `closed` (with `Retry-After: 5`) or
 *   `unavailable`.
 * - `POST /export` with an empty or `{}` body: the history file, `application/octet-stream` with its
 *   `Content-Length`. The worker stages a compact copy under `save/.tmp` after a free-space check
 *   for the live file and its WAL (507 `insufficientStorage`) and removes the optional retention
 *   indexes from the copy for compatibility with older servers.
 *   A second export answers 409 `running` until the first one's staged copy is cleaned up.
 * - `POST /import[?replace=1&generation=…]` with a history file as the raw body, which the app's 100 MiB limit skips:
 *   `ChatHistoryImportAnswer`. 413 `tooLarge` past `maxImportBytes`, declared or counted; 409
 *   `importRunning` while another import runs; 409 `replaceRequired` with `captures` and `generation`
 *   when confirmation for the current history is required, checked at admission and again inside the
 *   install's transaction. The body is spooled under `save/.tmp`, walked in the worker
 *   (400 `invalidFile` with what failed), and installed by `history.install`. Disk shortages answer
 *   507 `insufficientStorage` when checked before the spool, during an unknown-length upload, or
 *   before installation. A refused file changes nothing.
 *
 * The export and the import check the shutdown again after the auth, and each is one lifetime `track`
 * keeps from its first step to its last cleanup, so dispose waits for it before the history closes. The
 * export's finalizer removes its staged copy once the worker ended and the body was sent, cancelled,
 * or failed. The client leaving or a shutdown (`shutdown`) terminates a worker, and during the send it
 * errors the body instead of ending it, so a cut download never looks whole. The import stops before
 * the install on either (503 `closed` for a shutdown) and removes its staging folder once the worker
 * ended.
 *
 * List query parameters: an empty value is absent; an unknown or repeated one, an invalid `characterId` or
 * `chatId` (`isValidResourceId`), or a `notConnected` other than `1` is 400 `invalidQuery`. A cursor or
 * page size that is not a positive integer is 400 `invalidCursor` or `invalidLimit`; a page size over
 * `MAX_CHAT_HISTORY_LIST_LIMIT` is clamped to it, and an absent one is `CHAT_HISTORY_LIST_LIMIT`.
 *
 * Bodies: at most `CHAT_HISTORY_BODY_BYTES`, read after the auth (413 past it). A body that does not
 * parse is 400 `invalidJson`; a non-object, an unknown or missing key, a value of the wrong kind, an
 * invalid resource id, or capture ids that are empty, over `MAX_CHAT_HISTORY_DELETE_IDS`, or not
 * strings of 1 to `MAX_CHAT_HISTORY_CAPTURE_ID_LENGTH` characters is 400 `invalidRequest`. A body
 * whose content type is not JSON reads as `{}`.
 *
 * On any route but `/status`, an unavailable store is 503 `unavailable` with its reason and a store
 * failure is 500 `failed` with its error. The routes only call the store and the pass: what a delete,
 * a pin, a lineage's state, or a read-back envelope is, is theirs.
 */
export function registerChatHistoryRoutes(
    app: Hono<AppEnv>,
    {
        history,
        store,
        kinds,
        maintenance,
        pass,
        auth,
        limiter,
        enabled,
        savePath,
        historyFile,
        maxImportBytes,
        statfs,
        track,
        shutdown,
        transferLimits = {},
    }: {
        history: ChatHistoryStore;
        store: ResourceStore;
        kinds: ResourceKindRegistry;
        maintenance: MaintenanceGate;
        pass: Pick<ChatHistoryPass, "run" | "pause">;
        auth: AuthStore;
        limiter: MiddlewareHandler<AppEnv>;
        /** The `ui` record's `chatHistoryEnabled`; it may throw, which `/status` answers as a 500. */
        enabled: () => boolean;
        /** `save/`: its `.tmp` holds the staged files, and its file system is the one checked for space. */
        savePath: string;
        /** The history store's file, which the export copies. */
        historyFile: string;
        /** The import's cap (`RISU_MAX_IMPORT_BYTES`). */
        maxImportBytes: number;
        /** The disk probe of the free-space checks (tests inject one). */
        statfs?: DiskStatfs;
        /** Admits an operation dispose waits for (`snapshots.track`); throws `MaintenanceError` at shutdown. */
        track: <T>(start: () => Promise<T>) => Promise<T>;
        /** Aborted when shutdown begins. */
        shutdown: AbortSignal;
        /** Capture readers are held through restore preparation or download consumption. */
        transferLimits?: { maxActive?: number; preflightMs?: number; streamMs?: number };
    },
) {
    const tmpPath = path.join(savePath, ".tmp");
    const maxTransfers = transferLimits.maxActive ?? 4;
    const preflightMs = transferLimits.preflightMs ?? 120_000;
    const streamMs = transferLimits.streamMs ?? 300_000;
    if (![maxTransfers, preflightMs, streamMs].every((value) => Number.isSafeInteger(value) && value > 0)) {
        throw new Error("Invalid chat history transfer limits");
    }
    let transfers = 0;
    let exporting = false;
    /** Whether a history file import runs; one runs at a time. */
    let importing = false;
    const authenticated: MiddlewareHandler<AppEnv> = async (c, next) => {
        const denied = await auth.checkAuth(c);
        if (denied) {
            return denied;
        }
        await next();
    };
    // A failed body read under the cap answers the same code as a body that does not parse.
    const limitBody = limitedBody(CHAT_HISTORY_BODY_BYTES, "invalidJson" satisfies ChatHistoryErrorCode);

    const refuse = (
        c: Context<AppEnv>,
        status: 400 | 404 | 409 | 413 | 422 | 500 | 503 | 507,
        error: ChatHistoryErrorCode,
        reason?: string,
    ) => c.json((reason === undefined ? { error } : { error, reason }) satisfies ChatHistoryErrorAnswer, status);
    const unavailable = (c: Context<AppEnv>) =>
        refuse(c, 503, "unavailable", history.unavailableReason() ?? "The chat history is unavailable");
    const storeRefusal = (c: Context<AppEnv>, result: ChatHistoryUnavailable | ChatHistoryFailed) =>
        result.outcome === "unavailable" ? unavailable(c) : refuse(c, 500, "failed", result.error);
    const closed = (c: Context<AppEnv>) => {
        c.header("Retry-After", "5");
        return refuse(c, 503, "closed");
    };
    const replaceRequired = (c: Context<AppEnv>, { captures, generation }: { captures: number; generation: string }) =>
        c.json({ error: "replaceRequired", captures, generation } satisfies ChatHistoryErrorAnswer, 409);
    /** The answer of an export or import step that threw, `signal` being the one it ran under. */
    const transferRefusal = (c: Context<AppEnv>, error: unknown, signal: AbortSignal) => {
        if (shutdown.aborted || error instanceof MaintenanceError) {
            return closed(c);
        }
        if (error instanceof InsufficientStorageError || (error as NodeJS.ErrnoException | null)?.code === "ENOSPC") {
            return refuse(c, 507, "insufficientStorage");
        }
        if (error instanceof ChatHistoryFileRefusal) {
            return refuse(c, 400, "invalidFile", error.message);
        }
        if (signal.aborted) {
            // The client left; nobody reads this answer.
            return refuse(c, 400, "invalidRequest", "The request was aborted");
        }
        return refuse(c, 500, "failed", error instanceof Error ? error.message : String(error));
    };

    /** The query's parameters named in `allowed`, or the 400 for an unknown or repeated key. */
    const readQuery = (
        c: Context<AppEnv>,
        allowed: readonly string[],
        { keepEmpty = false } = {},
    ): Refused | { refused: null; values: Map<string, string> } => {
        const values = new Map<string, string>();
        const seen = new Set<string>();
        for (const [name, value] of new URL(c.req.url).searchParams) {
            if (!allowed.includes(name) || seen.has(name)) {
                return { refused: refuse(c, 400, "invalidQuery") };
            }
            seen.add(name);
            if (keepEmpty || value !== "") {
                values.set(name, value);
            }
        }
        return { refused: null, values };
    };

    /** A list's page parameters, or the 400 for a malformed one. */
    const readPage = (
        c: Context<AppEnv>,
        values: Map<string, string>,
    ): Refused | { refused: null; cursor: number | undefined; limit: number | undefined } => {
        const cursor = values.get("cursor");
        if (cursor !== undefined && (!POSITIVE_INTEGER.test(cursor) || !Number.isSafeInteger(Number(cursor)))) {
            return { refused: refuse(c, 400, "invalidCursor") };
        }
        const limit = values.get("limit");
        if (limit !== undefined && (!POSITIVE_INTEGER.test(limit) || !Number.isSafeInteger(Number(limit)))) {
            return { refused: refuse(c, 400, "invalidLimit") };
        }
        return {
            refused: null,
            cursor: cursor === undefined ? undefined : Number(cursor),
            limit: limit === undefined ? undefined : Math.min(Number(limit), MAX_CHAT_HISTORY_LIST_LIMIT),
        };
    };

    /** The body as a plain object, or the 400 for anything else. */
    const readBody = async (
        c: Context<AppEnv>,
    ): Promise<Refused | { refused: null; body: Record<string, unknown> }> => {
        const parsed = await readJsonBody(c);
        if (!parsed.ok) {
            return { refused: refuse(c, 400, "invalidJson") };
        }
        if (!isPlainObject(parsed.body)) {
            return { refused: refuse(c, 400, "invalidRequest") };
        }
        return { refused: null, body: parsed.body };
    };

    app.get(CHAT_HISTORY_STATUS_PATH, limiter, authenticated, (c) => {
        const query = readQuery(c, []);
        if (query.refused) {
            return query.refused;
        }
        let on: boolean;
        try {
            on = enabled();
        } catch (error) {
            return refuse(c, 500, "settingsReadFailed", error instanceof Error ? error.message : String(error));
        }
        const status = history.status();
        switch (status.outcome) {
            case "ok":
                return c.json({
                    available: true,
                    enabled: on,
                    captures: status.captures,
                    generation: status.generation,
                    lineages: status.lineages,
                    countedBytes: status.countedBytes,
                    fileBytes: status.fileBytes,
                    lastPass: status.lastPass,
                    overCap: status.overCap,
                } satisfies ChatHistoryStatusAnswer);
            case "unavailable":
                return c.json({
                    available: false,
                    enabled: on,
                    reason: status.reason,
                } satisfies ChatHistoryStatusAnswer);
            case "failed":
                return refuse(c, 500, "failed", status.error);
        }
    });

    app.get(CHAT_HISTORY_CHATS_PATH, limiter, authenticated, (c) => {
        const query = readQuery(c, ["cursor", "limit", "characterId", "notConnected"]);
        if (query.refused) {
            return query.refused;
        }
        const page = readPage(c, query.values);
        if (page.refused) {
            return page.refused;
        }
        const characterId = query.values.get("characterId");
        const notConnected = query.values.get("notConnected");
        if (
            (characterId !== undefined && !isValidResourceId(characterId)) ||
            (notConnected !== undefined && notConnected !== "1")
        ) {
            return refuse(c, 400, "invalidQuery");
        }
        const result = history.listLineages({
            cursor: page.cursor,
            limit: page.limit,
            characterId,
            notConnected: notConnected === "1",
        });
        if (result.outcome !== "ok") {
            return storeRefusal(c, result);
        }
        return c.json({ lineages: result.lineages, next: result.next } satisfies ChatHistoryLineagePage);
    });

    app.get(CHAT_HISTORY_CAPTURES_PATH, limiter, authenticated, (c) => {
        const query = readQuery(c, ["characterId", "chatId", "cursor", "limit"]);
        if (query.refused) {
            return query.refused;
        }
        const page = readPage(c, query.values);
        if (page.refused) {
            return page.refused;
        }
        const characterId = query.values.get("characterId");
        const chatId = query.values.get("chatId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return refuse(c, 400, "invalidQuery");
        }
        const result = history.listCaptures(characterId, chatId, { cursor: page.cursor, limit: page.limit });
        switch (result.outcome) {
            case "ok":
                return compressedJson(c, {
                    captures: result.captures,
                    next: result.next,
                } satisfies ChatHistoryCapturePage);
            case "missing":
                return refuse(c, 404, "missing");
            default:
                return storeRefusal(c, result);
        }
    });

    for (const action of ["download", "restore"] as const) {
        app.post(
            action === "download" ? CHAT_HISTORY_DOWNLOAD_PATH : CHAT_HISTORY_RESTORE_PATH,
            limiter,
            authenticated,
            limitBody,
            async (c) => {
                if (action === "restore" && shutdown.aborted) return closed(c);
                const admissionEpoch = action === "restore" ? store.epoch() : undefined;
                const read = await readBody(c);
                if (admissionEpoch !== undefined && store.epoch() !== admissionEpoch) {
                    return refuse(c, 409, "epochMismatch");
                }
                if (read.refused) return read.refused;
                const { body } = read;
                const optional = action === "download" ? "includeMemos" : "createdAtLabel";
                if (
                    !isCaptureId(body.id) ||
                    Object.keys(body).some((key) => key !== "id" && key !== optional) ||
                    (Object.hasOwn(body, optional) &&
                        typeof body[optional] !== (action === "download" ? "boolean" : "string"))
                ) {
                    return refuse(c, 400, "invalidRequest");
                }
                if (shutdown.aborted) return closed(c);
                if (action === "restore" && maintenance.active) return refuse(c, 409, "maintenance");
                if (!history.available()) return unavailable(c);
                if (transfers >= maxTransfers) {
                    c.header("Retry-After", "5");
                    return refuse(c, 409, "running");
                }
                transfers++;
                const deadline = new AbortController();
                const signal = AbortSignal.any([c.req.raw.signal, shutdown, deadline.signal]);
                const expire = () => deadline.abort(new Error("The capture transfer took too long"));
                let timer = setTimeout(expire, preflightMs);
                timer.unref?.();
                let capture: ReturnType<typeof openCapture> | undefined;
                let release!: () => void;
                const lifetime = new Promise<void>((resolve) => {
                    release = resolve;
                });
                let finished = false;
                const finish = () => {
                    if (finished) return;
                    finished = true;
                    clearTimeout(timer);
                    signal.removeEventListener("abort", finish);
                    try {
                        capture?.close();
                    } finally {
                        transfers--;
                        release();
                    }
                };
                signal.addEventListener("abort", finish, { once: true });
                try {
                    let prepare!: Promise<Response>;
                    // A streamed response keeps the snapshot alive until consumption or cancellation ends.
                    const tracked = track(() => {
                        prepare = (async () => {
                            signal.throwIfAborted();
                            capture = openCapture(historyFile, body.id as string);
                            if (action === "restore") captureCharacter(store, capture.characterId, maintenance);
                            const hasMemory = await capture.preflight(signal);
                            signal.throwIfAborted();
                            if (admissionEpoch !== undefined) {
                                if (store.epoch() !== admissionEpoch) throw new CaptureRefusal("epochMismatch");
                                const answer = await restoreCapture(
                                    capture,
                                    hasMemory,
                                    body.createdAtLabel as string | undefined,
                                    store,
                                    admissionEpoch,
                                    kinds,
                                    maintenance,
                                    signal,
                                );
                                finish();
                                return c.json(answer);
                            }
                            clearTimeout(timer);
                            timer = setTimeout(expire, streamMs);
                            timer.unref?.();
                            const pages = capture.json(body.includeMemos === true, hasMemory, signal);
                            const encoding = pickEncoding(c.req.header("accept-encoding"));
                            c.header("Vary", "Accept-Encoding", { append: true });
                            if (encoding === null) {
                                return c.body(captureStream(pages, signal, finish), 200, {
                                    "Content-Type": "application/json; charset=utf-8",
                                });
                            }
                            // The pages end while compressed output is still unread, so their end only
                            // closes the snapshot. The compressed stream ends the transfer: the deadline
                            // and the transfer slot hold until its output is read, cancelled, or cut.
                            const snapshot = capture;
                            return c.body(
                                compressedStream(
                                    captureStream(pages, signal, () => snapshot.close()),
                                    encoding,
                                    signal,
                                    finish,
                                ),
                                200,
                                {
                                    "Content-Type": "application/json; charset=utf-8",
                                    "Content-Encoding": encoding,
                                },
                            );
                        })();
                        return prepare.then(
                            () => lifetime,
                            () => lifetime,
                        );
                    });
                    // Also handle a rejected admission before the preparation starts.
                    if (!prepare) await tracked;
                    void tracked.catch(() => {});
                    return await prepare;
                } catch (error) {
                    finish();
                    if (deadline.signal.aborted && !shutdown.aborted) {
                        c.header("Retry-After", "5");
                        return refuse(c, 503, "failed");
                    }
                    if (error instanceof ResourceEpochError) return refuse(c, 409, "epochMismatch");
                    if (error instanceof CaptureRefusal) {
                        const code = error.code;
                        return refuse(
                            c,
                            code === "corrupt" ? 422 : code === "missing" || code === "characterGone" ? 404 : 409,
                            code,
                        );
                    }
                    return transferRefusal(c, error, signal);
                }
            },
        );
    }

    app.post(CHAT_HISTORY_PIN_PATH, limiter, authenticated, limitBody, async (c) => {
        const read = await readBody(c);
        if (read.refused) {
            return read.refused;
        }
        const { body } = read;
        if (!hasExactKeys(body, ["id", "pinned"]) || !isCaptureId(body.id) || typeof body.pinned !== "boolean") {
            return refuse(c, 400, "invalidRequest");
        }
        const result = history.pin(body.id, body.pinned);
        switch (result.outcome) {
            case "ok":
                return c.json({ capture: result.capture } satisfies ChatHistoryPinAnswer);
            case "missing":
                return refuse(c, 404, "missing");
            case "pinLimit":
                return refuse(c, 409, "pinLimit");
            default:
                return storeRefusal(c, result);
        }
    });

    app.post(CHAT_HISTORY_DELETE_PATH, limiter, authenticated, limitBody, async (c) => {
        const read = await readBody(c);
        if (read.refused) {
            return read.refused;
        }
        const scope = parseDeleteScope(read.body);
        if (!scope) {
            return refuse(c, 400, "invalidRequest");
        }
        const result = history.delete(scope);
        if (result.outcome !== "ok") {
            return storeRefusal(c, result);
        }
        return c.json({
            captures: result.captures,
            lineages: result.lineages,
            pagesRemoved: result.pagesRemoved,
            bytesFreed: result.bytesFreed,
        } satisfies ChatHistoryDeleteAnswer);
    });

    app.post(CHAT_HISTORY_RUN_PATH, limiter, authenticated, limitBody, async (c) => {
        const read = await readBody(c);
        if (read.refused) {
            return read.refused;
        }
        if (Object.keys(read.body).length > 0) {
            return refuse(c, 400, "invalidRequest");
        }
        const answer = await pass.run();
        switch (answer.outcome) {
            case "ran":
                return c.json({ outcome: "ran", result: answer.result } satisfies ChatHistoryRanAnswer);
            case "running":
            case "maintenance":
                return refuse(c, 409, answer.outcome);
            case "closed":
                c.header("Retry-After", "5");
                return refuse(c, 503, "closed");
            case "unavailable":
                return unavailable(c);
        }
    });

    app.post(CHAT_HISTORY_EXPORT_PATH, limiter, authenticated, limitBody, async (c) => {
        const read = await readBody(c);
        if (read.refused) {
            return read.refused;
        }
        if (Object.keys(read.body).length > 0) {
            return refuse(c, 400, "invalidRequest");
        }
        // Again after the auth: the admission middleware let the request in before shutdown began.
        if (shutdown.aborted) {
            return closed(c);
        }
        if (!history.available()) {
            return unavailable(c);
        }
        if (exporting) {
            return refuse(c, 409, "running");
        }
        const signal = AbortSignal.any([c.req.raw.signal, shutdown]);
        let release!: () => void;
        const lifetime = new Promise<void>((resolve) => (release = resolve));
        const staged: { dir: string | null; handle: FileHandle | null; size: number } = {
            dir: null,
            handle: null,
            size: 0,
        };
        const prepare = async () => {
            await ensureFreeSpace(savePath, await liveDatabaseBytes(savePath, historyFile), { statfs });
            signal.throwIfAborted();
            staged.dir = await makeStaging(tmpPath, "chat-history-export");
            const file = path.join(staged.dir, "chat-history.sqlite");
            await runChatHistoryFileWorker({ task: "copy", source: historyFile, output: file }, { signal });
            staged.handle = await fs.open(file, "r");
            staged.size = (await staged.handle.stat()).size;
        };
        let prepared: Promise<void> | undefined;
        // The one finalizer: once the preparation settled (its worker ended), the staged copy goes.
        let finalized: Promise<void> | null = null;
        const finalize = () =>
            (finalized ??= (async () => {
                try {
                    await prepared?.catch(() => {});
                    await staged.handle?.close().catch(() => {});
                    if (staged.dir) {
                        await cleanupStaging(staged.dir);
                    }
                } finally {
                    exporting = false;
                    release();
                }
            })());
        exporting = true;
        try {
            // One tracked operation spans the preparation, the send, and the finalizer.
            void track(() => {
                prepared = prepare();
                return prepared.then(
                    () => lifetime,
                    () => lifetime,
                );
            });
            await prepared;
            signal.throwIfAborted();
            return c.body(stagedCopyStream(staged.handle!, staged.size, signal, finalize), 200, {
                "Content-Type": "application/octet-stream",
                "Content-Length": String(staged.size),
            });
        } catch (error) {
            await finalize();
            return transferRefusal(c, error, signal);
        }
    });

    app.post(CHAT_HISTORY_IMPORT_PATH, limiter, authenticated, async (c) => {
        const query = readQuery(c, ["replace", "generation"], { keepEmpty: true });
        if (query.refused) {
            return query.refused;
        }
        const flag = query.values.get("replace");
        const generation = query.values.get("generation");
        const replace = flag === "1";
        if (
            (flag !== undefined && !replace) ||
            (generation !== undefined && (!replace || !isChatHistoryGeneration(generation)))
        ) {
            return refuse(c, 400, "invalidQuery");
        }
        // Again after the auth: the admission middleware let the request in before shutdown began.
        if (shutdown.aborted) {
            return closed(c);
        }
        if (Number(c.req.header("content-length") ?? "0") > maxImportBytes) {
            return refuse(c, 413, "tooLarge");
        }
        if (importing) {
            return refuse(c, 409, "importRunning");
        }
        const admission = history.replacementState();
        if (admission.outcome !== "ok") {
            return storeRefusal(c, admission);
        }
        if (replace ? generation !== admission.generation : admission.captures > 0) {
            return replaceRequired(c, admission);
        }
        const body = c.req.raw.body;
        if (!body) {
            return refuse(c, 400, "invalidRequest");
        }
        const signal = AbortSignal.any([c.req.raw.signal, shutdown]);
        importing = true;
        try {
            const expectedGeneration = generation ?? admission.generation;
            return await track(() => runImport(c, body, { replace, expectedGeneration }, signal));
        } catch (error) {
            return transferRefusal(c, error, signal);
        } finally {
            importing = false;
        }
    });

    /** An admitted import's steps (see `registerChatHistoryRoutes`); its staging folder goes at its end. */
    async function runImport(
        c: Context<AppEnv>,
        body: ReadableStream<Uint8Array>,
        installOptions: Parameters<ChatHistoryStore["install"]>[2],
        signal: AbortSignal,
    ): Promise<Response> {
        let staging: string | null = null;
        try {
            const declared = Number(c.req.header("content-length"));
            const checkSpace = (bytes: number) => ensureFreeSpace(savePath, bytes, { statfs });
            const knownLength = Number.isFinite(declared) && declared >= 0;
            if (knownLength) {
                await checkSpace(declared);
            }
            staging = await makeStaging(tmpPath, "chat-history-import");
            const file = path.join(staging, "chat-history.sqlite");
            if (!(await spool(body, file, maxImportBytes, signal, knownLength ? undefined : checkSpace))) {
                return refuse(c, 413, "tooLarge");
            }
            const report = await runChatHistoryFileWorker({ task: "validate", file }, { signal });
            // The install writes the file's rows into the history file through its WAL.
            await checkSpace(2 * (await fs.stat(file)).size);
            const resume = await pass.pause();
            let result;
            try {
                // No worker can touch the history during install, and no await follows this check.
                signal.throwIfAborted();
                result = history.install(file, report, installOptions);
            } finally {
                resume();
            }
            switch (result.outcome) {
                case "installed":
                    return c.json({
                        lineages: result.lineages,
                        captures: result.captures,
                        pages: result.pages,
                        countedBytes: result.countedBytes,
                    } satisfies ChatHistoryImportAnswer);
                case "replaceRequired":
                    return replaceRequired(c, result);
                default:
                    return storeRefusal(c, result);
            }
        } finally {
            if (staging) {
                await cleanupStaging(staging);
            }
        }
    }
}

/**
 * The staged copy `handle` as a response body of exactly `size` bytes, read in `EXPORT_CHUNK_BYTES`
 * chunks. An abort of `signal` (the client gone, or shutdown) errors the body at once, whether or not a
 * read is pending, so the response ends in an error, never as a short file that looks whole; a failed
 * read or a copy that shrank errors it too. `finalize` runs once, when the body closed, errored, or was
 * cancelled.
 */
function stagedCopyStream(
    handle: FileHandle,
    size: number,
    signal: AbortSignal,
    finalize: () => Promise<void>,
): ReadableStream<Uint8Array> {
    let offset = 0;
    let ended = false;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const end = () => {
        ended = true;
        signal.removeEventListener("abort", onAbort);
        void finalize();
    };
    const fail = (error: unknown) => {
        if (ended) {
            return;
        }
        try {
            controller.error(error);
        } catch {}
        end();
    };
    const onAbort = () => fail(signal.reason);
    return new ReadableStream<Uint8Array>({
        start(started) {
            controller = started;
            signal.addEventListener("abort", onAbort, { once: true });
            if (signal.aborted) {
                onAbort();
            }
        },
        async pull(pulled) {
            if (ended) {
                return;
            }
            if (offset >= size) {
                pulled.close();
                end();
                return;
            }
            try {
                const chunk = Buffer.alloc(Math.min(EXPORT_CHUNK_BYTES, size - offset));
                const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
                if (ended) {
                    return;
                }
                if (bytesRead === 0) {
                    throw new Error("The staged chat history copy shrank while it was sent");
                }
                offset += bytesRead;
                pulled.enqueue(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
            } catch (error) {
                fail(error);
            }
        },
        cancel() {
            if (!ended) {
                end();
            }
        },
    });
}
