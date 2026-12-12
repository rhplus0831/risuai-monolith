import path from "node:path";
import { setImmediate as yieldImmediate } from "node:timers/promises";
import type { ChatHistoryPassResult } from "../../../shared/chatHistory.ts";
import {
    normalizeChatHistoryDays,
    normalizeChatHistoryMaxMb,
    normalizeChatHistoryMinutes,
} from "../../../shared/database.ts";
import { SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import { ensureFreeSpace, InsufficientStorageError, liveDatabaseBytes } from "../http/diskSpace.ts";
import { createChatHistoryExamineWorker } from "./chatHistoryFile/examineRunner.ts";
import type { ChatHistoryFailed, ChatHistoryStore, ChatHistoryUnavailable } from "./chatHistoryStore.ts";
import type { ResourceKind } from "./kinds.ts";
import type { ResourceStore } from "./resourceStore.ts";
import type { MaintenanceGate } from "./snapshots.ts";

/**
 * The timed chat history pass. It runs `firstRunDelayMs` after `start` and then, after each timed run
 * ends, again after the `ui` record's `chatHistoryMinutes`, read at that moment. A manual `run` starts
 * no timer of its own.
 *
 * A run does nothing while the pass is closed, another run is going on, maintenance is active, or the
 * history store is unavailable. With `chatHistoryEnabled` on, it lists every chat's key. A worker reused
 * for the pass examines one chat per request when its key differs from its lineage's. A chat without a
 * lineage is captured as `first`. A chat a job holds is skipped and stays a candidate, since its key
 * did not move. Before capturing, the pass asks for free space under `save/data/`: twice the live
 * database's size if any chat has no lineage, otherwise 256 MiB. A known shortage skips captures and
 * is logged once until space is available again. With the setting on or off, the pass then marks orphans, runs
 * the retention cleanup with the `ui` record's days and cap, and returns free pages in bounded steps.
 * The result is kept with `recordPass`. `requestCleanup` coalesces retention after captures made inside
 * resource writes and runs it after those writes return, when no pass is active and the epoch still matches.
 *
 * The run stops before its next chat, and leaves out the orphan marks and the cleanup, once the pass
 * closes, maintenance starts, or the resource store's epoch differs from the one the run began with: a
 * whole maintenance window, a restore included, can begin and end while the run awaits. Maintenance
 * and history imports call `pause` to abort and drain the worker before changing either store, then
 * release admission. Shutdown aborts it too, and the pass always awaits termination before finishing.
 *
 * Nothing here throws out of the timer or writes the resource store: every history store method answers
 * an outcome, an unexpected error is caught at the run's boundary, and each kind of failure is logged
 * once.
 */

/** Free space a pass asks for when every chat has a lineage. */
const CAPTURE_SPACE_BYTES = 256 * 1024 * 1024;
const MINUTE_MS = 60_000;
type StoreFailure = ChatHistoryFailed | ChatHistoryUnavailable;

/** What `run` did: ran (with the result it kept), or why it did not start. */
export type ChatHistoryRunAnswer =
    | { outcome: "ran"; result: ChatHistoryPassResult }
    | { outcome: "running" }
    | { outcome: "closed" }
    | { outcome: "maintenance" }
    | { outcome: "unavailable" };

export type ChatHistoryPassOptions = {
    history: ChatHistoryStore;
    store: ResourceStore;
    gate: Pick<MaintenanceGate, "active">;
    /** The `ui` kind whose singleton holds the settings; without one, every setting is its default. */
    uiKind: ResourceKind | undefined;
    /** Whether a job holds the chat; a held chat is left for the next pass. */
    chatHeld: (characterId: string, chatId: string) => boolean;
    /** The save root: the free-space check is made under its `data/` folder. */
    savePath: string;
    /** Resolves when `estimate` bytes fit, throws `InsufficientStorageError` on a known shortage (default `ensureFreeSpace`). */
    freeSpace?: (estimate: number) => Promise<void>;
    /** The live database's size with its WAL (default `liveDatabaseBytes(savePath)`). */
    databaseBytes?: () => Promise<number>;
    /** Failed captures before a loss, reported with each pass (default none). */
    hookErrors?: () => number;
    /** The clock of a pass result's `at`. */
    now?: () => number;
    /** Delay of the first timed run after `start` (default two minutes). */
    firstRunDelayMs?: number;
    /** Awaited between chats and between vacuum steps (default the next `setImmediate`). */
    yieldTurn?: () => Promise<void>;
    /** Disable workers for synchronous fixtures; stores without file paths also run locally. */
    useWorker?: boolean;
    /** Takes each kind of failure's one log line (default `console.error`). */
    log?: (message: string) => void;
};

/** The pass options a test of the whole server replaces. */
export type ChatHistoryPassTestOptions = Pick<
    ChatHistoryPassOptions,
    "freeSpace" | "databaseBytes" | "now" | "firstRunDelayMs" | "yieldTurn" | "log" | "useWorker"
>;

export type ChatHistoryPass = ReturnType<typeof createChatHistoryPass>;

function errorText(error: unknown): string {
    try {
        return error instanceof Error ? String(error.message) : String(error);
    } catch {
        return "unknown error";
    }
}

export function createChatHistoryPass(options: ChatHistoryPassOptions) {
    const { history, store, gate, uiKind, chatHeld, savePath } = options;
    const now = options.now ?? Date.now;
    const firstRunDelayMs = options.firstRunDelayMs ?? 120_000;
    const yieldTurn = options.yieldTurn ?? (() => yieldImmediate());
    const freeSpace =
        options.freeSpace ?? ((estimate: number) => ensureFreeSpace(path.join(savePath, "data"), estimate));
    const databaseBytes = options.databaseBytes ?? (() => liveDatabaseBytes(savePath));
    const hookErrors = options.hookErrors ?? (() => 0);
    const log =
        options.log ??
        ((message: string) => {
            console.error(message);
        });
    let suspended = 0;
    let controller: AbortController | undefined;
    let started = false;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active: Promise<ChatHistoryRunAnswer> | undefined;
    let cleanupQueued = false;
    const logged = new Set<string>();

    // Never throws: it runs where the pass must not throw.
    function logOnce(kind: string, message: string): void {
        if (logged.has(kind)) {
            return;
        }
        logged.add(kind);
        try {
            log(`[ChatHistory] ${message}`);
        } catch {}
    }

    /** The `ui` record's fields, `{}` without a record or kind; throws when the store cannot be read. */
    function readUi(): Record<string, unknown> {
        if (!uiKind) {
            return {};
        }
        return (store.get(uiKind, SINGLETON_RESOURCE_ID)?.data as Record<string, unknown> | undefined) ?? {};
    }

    function intervalMs(): number {
        try {
            return normalizeChatHistoryMinutes(readUi().chatHistoryMinutes) * MINUTE_MS;
        } catch {
            return normalizeChatHistoryMinutes(undefined) * MINUTE_MS;
        }
    }

    function reportedHookErrors(): number {
        try {
            const count = hookErrors();
            return Number.isSafeInteger(count) && count >= 0 ? count : 0;
        } catch {
            return 0;
        }
    }

    function reportFailure(step: string, failure: StoreFailure): string {
        if (failure.outcome === "unavailable") return history.unavailableReason() ?? "The chat history is unavailable";
        const message = `${step} failed: ${failure.error}`;
        logOnce(step, message);
        return message;
    }

    /** Both cleanup paths retry the live-chat read after a failed mark. An unavailable store stops work. */
    function applyRetention(ui: Record<string, unknown>, report: (step: string, failure: StoreFailure) => void) {
        const orphans = history.markOrphans();
        if (orphans.outcome !== "ok") report("Marking orphans", orphans);
        if (orphans.outcome === "unavailable") return false;
        const cleanup = history.cleanup({
            ...(orphans.outcome === "ok" && orphans.liveChats ? { liveChats: orphans.liveChats } : {}),
            days: normalizeChatHistoryDays(ui.chatHistoryDays),
            maxMb: normalizeChatHistoryMaxMb(ui.chatHistoryMaxMb),
        });
        if (cleanup.outcome !== "ok") report("Cleanup", cleanup);
        return cleanup.outcome !== "unavailable";
    }

    async function pass(startEpoch: string, signal: AbortSignal): Promise<ChatHistoryRunAnswer> {
        const interrupted = () =>
            signal.aborted || closed || suspended > 0 || gate.active || store.epoch() !== startEpoch;
        let worker: ReturnType<typeof createChatHistoryExamineWorker> | undefined;
        const examine = (characterId: string, chatId: string) => {
            if (options.useWorker === false || !history.file || !history.databaseFile) {
                return history.examine(characterId, chatId, "timed");
            }
            worker ??= createChatHistoryExamineWorker({
                file: history.file,
                databaseFile: history.databaseFile,
                signal,
                noteExternalWrite: () => history.noteExternalWrite(),
                beginCaptureFlight: () => history.beginCaptureFlight(),
            });
            return worker.examine(characterId, chatId, now());
        };
        let captured = 0;
        let skipped = 0;
        let shortage = false;
        let error: string | null = null;
        // The first failure is the pass's error; an unavailable store stops the pass.
        const fail = (step: string, outcome: StoreFailure) => {
            const message = reportFailure(step, outcome);
            error ??= message;
            return outcome.outcome === "unavailable";
        };

        function readPassUi(): Record<string, unknown> | undefined {
            try {
                return readUi();
            } catch (readError) {
                const message = `Reading the settings failed: ${errorText(readError)}`;
                logOnce("settings", message);
                error ??= message;
            }
        }

        async function work(): Promise<void> {
            const ui = readPassUi();
            if (!ui) return;

            if (ui.chatHistoryEnabled !== false) {
                const keys = history.chatKeys();
                if (keys.outcome !== "ok") {
                    if (fail("Listing chats", keys)) {
                        return;
                    }
                } else {
                    const candidates = keys.chats.filter((chat) => chat.lineage !== "same");
                    let capturing = candidates.length > 0;
                    if (capturing) {
                        try {
                            // The first capture of a lineage needs room for the copy and its WAL.
                            await freeSpace(
                                keys.chats.some((chat) => chat.lineage === "none")
                                    ? 2 * (await databaseBytes())
                                    : CAPTURE_SPACE_BYTES,
                            );
                            logged.delete("shortage");
                        } catch (diskError) {
                            capturing = false;
                            if (diskError instanceof InsufficientStorageError) {
                                shortage = true;
                                logOnce(
                                    "shortage",
                                    `Captures skipped: insufficient storage (needed ${diskError.needed}, free ${diskError.free})`,
                                );
                            } else {
                                logOnce("diskCheck", `The free-space check failed: ${errorText(diskError)}`);
                                error ??= `The free-space check failed: ${errorText(diskError)}`;
                            }
                        }
                    }
                    if (!capturing) {
                        skipped += candidates.length;
                    } else {
                        for (const [index, { characterId, chatId }] of candidates.entries()) {
                            if (index > 0) {
                                await yieldTurn();
                            }
                            if (interrupted()) {
                                skipped += candidates.length - index;
                                return;
                            }
                            if (chatHeld(characterId, chatId)) {
                                skipped += 1;
                                continue;
                            }
                            let examined;
                            try {
                                examined = await examine(characterId, chatId);
                            } catch (failure) {
                                if (!interrupted()) throw failure;
                                skipped += candidates.length - index;
                                return;
                            }
                            if (examined.outcome === "captured") {
                                captured += 1;
                            } else if (examined.outcome === "unavailable" || examined.outcome === "failed") {
                                // Its key did not move: it is a candidate again next pass.
                                skipped += 1;
                                if (fail("Capturing a chat", examined)) {
                                    skipped += candidates.length - index - 1;
                                    return;
                                }
                            }
                        }
                    }
                }
            }

            await yieldTurn();
            if (interrupted()) {
                return;
            }
            const retention = readPassUi();
            if (!retention || !applyRetention(retention, fail)) return;
            const vacuum = await history.incrementalVacuum({ shouldStop: interrupted, yieldTurn });
            if (!interrupted()) history.checkpointWal?.();
            if (vacuum.outcome !== "ok") {
                fail("Vacuum", vacuum);
            }
        }

        try {
            await work();
        } catch (unexpected) {
            logOnce("unexpected", `The pass failed: ${errorText(unexpected)}`);
            error ??= `The pass failed: ${errorText(unexpected)}`;
        } finally {
            // Even an interrupted pass cannot finish, install a file, or close its stores with a
            // worker connection still alive. Keep the result only after the worker is gone.
            await worker?.close();
        }
        return finish();

        function finish(): ChatHistoryRunAnswer {
            const result: ChatHistoryPassResult = {
                at: now(),
                captured,
                skipped,
                shortage,
                hookErrors: reportedHookErrors(),
                error,
            };
            if (history.available()) {
                const kept = history.recordPass(result);
                if (kept.outcome === "failed") {
                    logOnce("recordPass", `Keeping the pass result failed: ${kept.error}`);
                }
            }
            return { outcome: "ran", result };
        }
    }

    /** One pass now, unless one is running or the pass cannot start. Never rejects. */
    function run(): Promise<ChatHistoryRunAnswer> {
        if (closed) {
            return Promise.resolve({ outcome: "closed" });
        }
        if (active) {
            return Promise.resolve({ outcome: "running" });
        }
        if (gate.active || suspended > 0) {
            return Promise.resolve({ outcome: "maintenance" });
        }
        if (!history.available()) {
            return Promise.resolve({ outcome: "unavailable" });
        }
        controller = new AbortController();
        const running = pass(store.epoch(), controller.signal)
            .catch((unexpected: unknown): ChatHistoryRunAnswer => {
                logOnce("unexpected", `The pass failed: ${errorText(unexpected)}`);
                return {
                    outcome: "ran",
                    result: {
                        at: now(),
                        captured: 0,
                        skipped: 0,
                        shortage: false,
                        hookErrors: 0,
                        error: `The pass failed: ${errorText(unexpected)}`,
                    },
                };
            })
            .finally(() => {
                if (active === running) {
                    active = undefined;
                    controller = undefined;
                }
            });
        active = running;
        return running;
    }

    function schedule(delay: number) {
        if (closed) {
            return;
        }
        timer = setTimeout(() => {
            timer = undefined;
            if (closed) {
                return;
            }
            // The next run is timed from this one's end, at the interval set then.
            void run().finally(() => {
                if (!closed) {
                    schedule(intervalMs());
                }
            });
        }, delay);
        timer.unref();
    }

    function beginShutdown() {
        closed = true;
        controller?.abort(new Error("The chat history pass closed"));
        clearTimeout(timer);
        timer = undefined;
    }

    return {
        /** Coalesce captures made inside resource writes; run only after those writes return. */
        requestCleanup() {
            if (cleanupQueued || closed) return;
            cleanupQueued = true;
            const epoch = store.epoch();
            setImmediate(() => {
                cleanupQueued = false;
                if (closed || suspended || gate.active || active || store.epoch() !== epoch) return;
                try {
                    applyRetention(readUi(), reportFailure);
                } catch (error) {
                    logOnce("cleanup", `History cleanup failed: ${errorText(error)}`);
                }
            }).unref?.();
        },
        /** Starts the timer once; a closed pass does not start. */
        start() {
            if (started || closed) {
                return;
            }
            started = true;
            schedule(firstRunDelayMs);
        },
        /** Refuses new runs and terminates/drains the current worker, until the returned release. */
        async pause(): Promise<() => void> {
            suspended += 1;
            controller?.abort(new Error("The chat history pass paused"));
            await active;
            let released = false;
            return () => {
                if (!released) {
                    released = true;
                    suspended -= 1;
                }
            };
        },
        /** Stops the timer and refuses new runs; terminates a running capture worker immediately. */
        beginShutdown,
        /** `beginShutdown`, then waits for a running pass to end. */
        async close(): Promise<void> {
            beginShutdown();
            await active;
        },
        run,
    };
}
