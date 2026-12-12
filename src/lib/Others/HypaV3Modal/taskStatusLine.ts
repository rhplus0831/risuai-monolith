import { language } from "src/lang";
import type { MemoryTaskActionResult } from "src/ts/process/memoryTasks.svelte";
import type { MemoryTaskStatus } from "../../../../shared/jobs.ts";

/**
 * The memory panels' task status line and action notices (`src/ts/process/memoryTasks.svelte.ts`).
 * Repair gaps and usage log failures use localized reasons with a count when known; other reasons
 * keep the server error when present, then localized reason text, then the stored reason.
 * `memoryTaskActionNotice` formats `startMemoryTask` and `cancelMemoryTask` outcomes without
 * importing alert modules.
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

/** A user-facing notice for a memory task action that did not simply run or cancel. */
export type MemoryTaskActionNotice = { kind: "normal" | "error"; text: string };

/**
 * Formats the notice of a start or cancel that did not simply run. An `epoch` refusal returns null
 * because the epoch check raises the restore notice.
 */
export function memoryTaskActionNotice(
    result: MemoryTaskActionResult,
    action: "start" | "cancel",
): MemoryTaskActionNotice | null {
    switch (result.outcome) {
        case "pendingManual":
            return { kind: "normal", text: language.memoryTasks.pendingManual };
        case "refused":
            switch (result.reason) {
                case "notEnabled":
                    return { kind: "error", text: language.memoryTasks.notEnabled };
                case "chatGone":
                    return { kind: "error", text: language.memoryTasks.chatGone };
                case "groupArchived":
                    return { kind: "error", text: language.serverJob.groupArchived };
                case "chatTrashed":
                    return { kind: "error", text: language.memoryTasks.chatTrashed };
                case "queueFull":
                    return { kind: "error", text: language.memoryTasks.queueFull };
                case "shuttingDown":
                case "maintenance":
                    return { kind: "error", text: language.memoryTasks.unavailable };
                case "discarded":
                    return { kind: "error", text: language.memoryTasks.discarded };
                case "refused":
                    return { kind: "error", text: language.serverJob.refusedDraft };
                case "generating":
                    return { kind: "error", text: language.chatGenerating };
                case "epoch":
                    return null;
            }
            return null;
        case "failed":
            return {
                kind: "error",
                text:
                    result.stage === "save"
                        ? language.serverJob.saveFailed.replace("{0}", () => result.error)
                        : action === "start"
                          ? language.memoryTasks.startFailed(result.error)
                          : language.memoryTasks.cancelFailed(result.error),
            };
        default:
            return null;
    }
}
