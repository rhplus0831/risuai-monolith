import { language } from "src/lang";
import type { MemoryTaskStatus } from "../../../../shared/jobs.ts";

/**
 * The memory panels' task status line (`src/ts/process/memoryTasks.svelte.ts`). Repair gaps and usage
 * log failures use localized reasons with a count when known; other reasons keep the server error
 * when present, then localized reason text, then the stored reason.
 */

function reasonText(reason: string | undefined, count?: number): string {
    if (count !== undefined && (reason === "repairGap" || reason === "usageLogFailed")) {
        return language.memoryTasks.countedReasons[reason](count);
    }
    return reason === undefined ? "" : (language.memoryTasks.reasons[reason] ?? reason);
}

function terminalText(status: Extract<MemoryTaskStatus, { terminalRevision: string | null }>): string {
    const localized = reasonText(status.reason, status.count);
    return status.reason === "repairGap" || status.reason === "usageLogFailed"
        ? localized
        : (status.error ?? localized);
}

/** The status line of a chat's memory task: running or queued, else its last notable end. */
export function memoryTaskStatusLine(status: MemoryTaskStatus | null): string | null {
    if (!status) {
        return null;
    }
    switch (status.state) {
        case "queued":
            return language.memoryTasks.queued;
        case "running":
            return language.memoryTasks.running(status.done, status.total);
        case "done":
            if (status.reason === "rebuilt") {
                return language.memoryTasks.rebuilt;
            }
            // The chain's next task is already queued, and the panel holds the run's own line.
            if (status.reason === "rebuildContinues") {
                return null;
            }
            return status.reason || status.error ? language.memoryTasks.done(terminalText(status)) : null;
        case "failed":
            return language.memoryTasks.failed(terminalText(status));
        case "skipped":
            return language.memoryTasks.skipped(reasonText(status.reason, status.count));
        case "cancelled":
            return status.reason && status.reason !== "cancelled"
                ? language.memoryTasks.cancelled(reasonText(status.reason, status.count))
                : null;
    }
}
