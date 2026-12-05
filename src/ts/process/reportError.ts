import type { SendReport } from "../../../shared/remoteCommands.ts";
import { alertError, errorReportText } from "../alert";

/**
 * Collects a send's or job's error report or submits it for display; suppressed messages do neither.
 * With the caller's `reports` sink (a remote host returns it to the sender) the report goes there and
 * nothing is shown on this tab. Returns whether the message was submitted for display here.
 */
export function reportError(message: string, reports?: SendReport[]): boolean {
    const text = errorReportText(message);
    if (text === null) return false;
    if (reports) {
        reports.push({ kind: "error", text });
        return false;
    }
    alertError(message);
    return true;
}
