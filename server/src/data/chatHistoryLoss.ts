import { statfsSync, statSync } from "node:fs";
import path from "node:path";
import type { ChatHistoryStore } from "./chatHistoryStore.ts";

/**
 * Captures before a loss: the resource store's `beforeChatLoss` hook, called inside its open write
 * transaction before the first write of a `replace` chat op, of a `remove` op naming two or more
 * messages, of a permanent chat delete (the trash purge's included), and for each chat of a character's
 * delete. It examines that one chat with the reason `beforeLoss`. The history store reads on a
 * connection of its own, so a capture is the chat as last committed: an earlier op of the same batch is
 * not in it, and it stays when the batch then rolls back.
 *
 * It does nothing while the history store is unavailable or `enabled` answers false. Nothing the history
 * store does fails or alters the write: an examine that throws or answers `failed` (and an `available`
 * that throws) is counted in `errors`, cumulative for this instance, and only the first is logged.
 *
 * `enabled` is called outside any catch. It reads the resource store's own connection inside the write
 * transaction, where SQLite can roll the whole transaction back on a read error; caught, that error
 * would let the write's later statements run outside a transaction, so it fails the write instead. This
 * module never writes the resource store.
 */

export type ChatLossCaptureOptions = {
    history: Pick<ChatHistoryStore, "available" | "examine"> & Partial<Pick<ChatHistoryStore, "databaseFile">>;
    /** Whether `chatHistoryEnabled` is on, read where the write reads; its throw fails the write. */
    enabled: () => boolean;
    databaseFile?: string;
    /** Synchronous admission because the destructive resource transaction is already open. */
    admit?: () => boolean;
    afterCapture?: () => void;
    /** Takes the one log line of the first error (default `console.error`). */
    log?: (message: string) => void;
};

export type ChatLossCapture = {
    /** Captures the chat as last committed when its content is not captured yet. Throws only what `enabled` throws. */
    beforeChatLoss(characterId: string, chatId: string): void;
    /** Captures before a loss that failed since this instance was made. */
    errors(): number;
};

function errorText(error: unknown): string {
    try {
        return error instanceof Error ? String(error.message) : String(error);
    } catch {
        return "unknown error";
    }
}

export function createChatLossCapture(options: ChatLossCaptureOptions): ChatLossCapture {
    const { history, enabled } = options;
    const log =
        options.log ??
        ((message: string) => {
            console.error(message);
        });
    let errors = 0;
    let logged = false;

    // Never throws: it runs where the write must not fail.
    function fail(error: unknown): void {
        errors += 1;
        if (logged) {
            return;
        }
        logged = true;
        try {
            log(`[ChatHistory] A capture before a loss failed: ${errorText(error)}`);
        } catch {}
    }

    function hasHeadroom(): boolean {
        const databaseFile = options.databaseFile ?? history.databaseFile;
        if (!databaseFile) return true;
        const disk = statfsSync(path.dirname(databaseFile));
        let databaseBytes = 0;
        for (const file of [databaseFile, `${databaseFile}-wal`]) {
            try {
                databaseBytes += statSync(file).size;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            }
        }
        // Allow the capture and its WAL plus a resource write of the same size and reserve slack.
        const estimate = Math.max(256 * 1024 ** 2, 3 * databaseBytes);
        return Number(disk.bavail) * Number(disk.bsize) >= estimate + Math.max(estimate * 0.05, 64 * 1024 ** 2);
    }
    return {
        beforeChatLoss(characterId, chatId) {
            try {
                if (!history.available()) {
                    return;
                }
            } catch (error) {
                fail(error);
                return;
            }
            if (!enabled()) {
                return;
            }
            let failure: { error: unknown } | undefined;
            try {
                if (options.admit ? !options.admit() : !hasHeadroom()) return;
                const answer = history.examine(characterId, chatId, "beforeLoss");
                if (answer.outcome !== "failed" && answer.outcome !== "unavailable") options.afterCapture?.();
                if (answer.outcome === "failed") {
                    failure = { error: answer.error };
                }
            } catch (error) {
                failure = { error };
            }
            if (failure) {
                fail(failure.error);
            }
        },
        errors: () => errors,
    };
}
