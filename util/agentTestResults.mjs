// Results of a `pnpm test:agent` run, shared by the reporter (`util/agentTestReporter.ts`) and the
// wrapper (`util/agentTest.mjs`): the summary line, and the rerun of failed files alone.
//
// With RESULTS_FILE_ENV set, the reporter writes a results file next to its output:
//   { root, reason, durationMs, unhandledErrors, slowLines, files: [FileResult] }
// where FileResult is { file, passed, failed, skipped, pending, errors, failures: [{ id, name, message }], passedTasks? }
// (`errors` counts module and suite errors; `failures` names each failed test, suite, or module as its
// FAIL line does). When a full run fails only in a few files, the wrapper runs each of those files
// again alone, one at a time. A retry must show that the original failures ran and passed. See
// `docs/structure/test-harness.md`.

/** How the wrapper tells the reporter where to write the results file. */
export const RESULTS_FILE_ENV = "RISU_REPORT_RESULTS_FILE";
/** Only a per-file retry needs to serialize the identities of successful tasks. */
export const RERUN_FILE_ENV = "RISU_REPORT_RERUN_FILE";
/** More failed files than this is taken as a real break, not load, and is not rerun. */
export const MAX_RERUN_FILES = 5;
const MAX_FLAKY_LINES = 10;
/**
 * The reporter lists the passed tests slower than this unless `--slow-tests=<ms>` names another
 * threshold. A gated test's own work is far shorter, so one this slow waits on real time or is close
 * to the 60 s hang guard under the run's load.
 */
export const DEFAULT_SLOW_TESTS_MS = 10_000;
/** A run is reported as slower when it took this many times its previous passing run, */
const SLOWER_FACTOR = 1.5;
/** and at least this much longer, so the noise of a short run is not reported. */
const SLOWER_MIN_EXTRA_MS = 30_000;

/**
 * The warning for a passing run that took much longer than the previous passing run with the same
 * arguments (`previous` is that run's cache entry, null when there is none), or "" when there is
 * nothing to say. The entry of a slower run replaces the previous one, so the warning appears in the
 * run that first shows the slowdown and not in the runs after it.
 */
export function slowerLine(previous, exitCode, durationMs) {
    if (exitCode !== 0 || previous?.exitCode !== 0 || typeof previous.durationMs !== "number") return "";
    if (durationMs < previous.durationMs * SLOWER_FACTOR || durationMs - previous.durationMs < SLOWER_MIN_EXTRA_MS) {
        return "";
    }
    const seconds = (ms) => `${Math.round(ms / 1000)}s`;
    return (
        `SLOWER this run took ${seconds(durationMs)}; the previous passing run with these arguments took ` +
        `${seconds(previous.durationMs)} (a warning, not a failure: other work on the machine can cause it, and so ` +
        "can a test that now waits on real time; --slow-tests lists the slowest tests)"
    );
}

/** A passing report can precede an error in global teardown. The wrapper has the final exit code. */
export function summaryLine({ reason, files, unhandledErrors, durationMs, note = undefined }, exitCode = 0) {
    const sum = (key) => files.reduce((total, file) => total + file[key], 0);
    const failed = sum("failed");
    const passed = sum("passed");
    const errors = sum("errors");
    const parts = [`${failed} failed`, `${passed} passed`];
    if (sum("skipped") > 0) parts.push(`${sum("skipped")} skipped`);
    if (sum("pending") > 0) parts.push(`${sum("pending")} not run`);
    if (errors > 0) parts.push(`${errors} module/suite errors`);
    if (unhandledErrors > 0) parts.push(`${unhandledErrors} unhandled errors`);
    const tail = `${(durationMs / 1000).toFixed(1)}s${note ? `, ${note}` : ""}`;
    const fileCount = `${files.length} files`;

    if (reason === "interrupted" || exitCode === null) return `INTERRUPTED ${parts.join(", ")} (${fileCount}, ${tail})`;
    const clean = reason === "passed" && !failed && !errors && !unhandledErrors;
    if (clean && exitCode !== 0)
        return `FAIL Vitest exited with code ${exitCode} after reporting ${parts.slice(1).join(", ")} (${fileCount}, ${tail})`;
    if (files.length === 0) return `${clean ? "EMPTY" : "FAIL"} no test files matched (${tail})`;
    if (clean) return `${passed ? "OK" : "EMPTY"} ${parts.slice(1).join(", ")} (${fileCount}, ${tail})`;
    const failedFiles = files.filter((file) => file.failed > 0 || file.errors > 0).length;
    return `FAIL ${parts.join(", ")} (${failedFiles} of ${fileCount} failed, ${tail})`;
}

/**
 * Which files to run again alone after a failed run: `{ files }`, or `{ files: [], reason }` when the
 * failure is not one a rerun can clear (`reason` is empty when there is nothing to say).
 */
export function planRerun(report, maxFiles = MAX_RERUN_FILES) {
    if (!report || !Array.isArray(report.files)) return { files: [], reason: "" };
    if (report.reason !== "failed") return { files: [], reason: "" };
    if (report.unhandledErrors > 0)
        return { files: [], reason: "not rerun: unhandled errors belong to no single file" };
    const files = report.files.filter((file) => file.failed > 0 || file.errors > 0).map((file) => file.file);
    if (files.length === 0) return { files: [], reason: "" };
    if (files.length > maxFiles)
        return {
            files: [],
            reason: `not rerun: ${files.length} files failed (more than ${maxFiles} is taken as a real break, not load)`,
        };
    return { files };
}

/**
 * Retain Vitest options for a single-file retry. Sharding and `--changed` already selected the file.
 * If a file filter also occurs as an option value, ask Vitest which position is positional.
 */
export function withoutFilters(args, parseCLI) {
    const filtersOf = (argv) => parseCLI(["vitest", "run", ...argv]).filter;
    const filters = filtersOf(args);
    let removed = 0;
    const options = args.filter((arg, index) => {
        if (
            arg === "--shard" ||
            arg.startsWith("--shard=") ||
            args[index - 1] === "--shard" ||
            arg === "--changed" ||
            arg.startsWith("--changed=") ||
            (args[index - 1] === "--changed" && !arg.startsWith("-"))
        ) {
            return false;
        }
        if (arg !== filters[removed]) return true;
        if (args.includes(arg, index + 1) && filtersOf(args.slice(0, index + 1)).length === removed) return true;
        removed++;
        return false;
    });
    return { options, filters };
}

/** The child's errors without the wrapper summary that closes each run. */
function withoutSummary(stdout) {
    const lines = stdout.replace(/\s+$/, "").split("\n");
    lines.pop();
    const text = lines.join("\n").replace(/\s+$/, "");
    return text === "" ? "" : `${text}\n\n`;
}

// A module may have failed before collecting any tests. Otherwise the same number of rows
// must be present and each failed task must have an unambiguous passing result.
const collected = (file) => file.passed + file.failed + file.skipped + file.pending;
const recovered = (rerun, original, alone) =>
    rerun.code === 0 &&
    rerun.report?.reason === "passed" &&
    rerun.report.unhandledErrors === 0 &&
    alone?.failed === 0 &&
    alone.errors === 0 &&
    alone.pending === 0 &&
    alone.passed > 0 &&
    (collected(original) === 0 || collected(original) === collected(alone)) &&
    original.failures.length === original.failed + original.errors &&
    original.failures.every(({ id, name }) => id != null && alone.passedTasks?.[id] === name);

/**
 * The run's final output after `reruns` ({ file, code, stdout, report }, one per planned file): a file
 * whose rerun passed has its full-run failures listed as FLAKY and its counts taken from the rerun; a
 * file that failed again shows the rerun's failures instead of the full run's. Returns
 * { stdout, code, flaky: [{ name, message }] }.
 */
export function mergeRerun(report, reruns, rerunMs) {
    const files = report.files.map((file) => ({ ...file }));
    const flaky = [];
    let failedOutput = "";
    let unhandledErrors = report.unhandledErrors;
    for (const rerun of reruns) {
        const index = files.findIndex((file) => file.file === rerun.file);
        const original = files[index];
        const alone = rerun.report?.files.find((file) => file.file === rerun.file);
        if (recovered(rerun, original, alone)) {
            for (const { name, message } of original.failures) flaky.push({ name, message });
            files[index] = alone;
            continue;
        }
        unhandledErrors += rerun.report?.unhandledErrors ?? 0;
        if (alone && (alone.failed > 0 || alone.errors > 0)) {
            files[index] = alone;
            failedOutput += `RERUN ${rerun.file} failed again when run alone.\n\n`;
        } else {
            // Preserve both the counts and the diagnostic when the retry has no replacement failure.
            failedOutput += `RERUN ${rerun.file} inconclusive (exit ${rerun.code}, ${rerun.report?.reason ?? "no report"}). Original failures follow.\n\n`;
            for (const { name, message } of original.failures) failedOutput += `FAIL ${name}\n  ${message}\n\n`;
        }
        failedOutput += rerun.report ? withoutSummary(rerun.stdout) : rerun.stdout;
    }

    let stdout = failedOutput;
    if (report.slowLines.length > 0) stdout += `${report.slowLines.join("\n")}\n`;
    if (flaky.length > 0) {
        stdout +=
            `FLAKY ${flaky.length} ${flaky.length === 1 ? "test" : "tests"} failed in the full run and passed when ` +
            "their files ran again alone. See node_modules/.cache/agent-test/flaky.jsonl for details.\n";
        for (const { name, message } of flaky.slice(0, MAX_FLAKY_LINES)) {
            stdout += `  ${name}\n`;
            if (message) stdout += `    ${message}\n`;
        }
        if (flaky.length > MAX_FLAKY_LINES) stdout += `  ... and ${flaky.length - MAX_FLAKY_LINES} more\n`;
        stdout += "\n";
    }
    const failed = files.some((file) => file.failed > 0 || file.errors > 0) || unhandledErrors > 0;
    const count = reruns.length;
    stdout += `${summaryLine({
        reason: failed ? "failed" : "passed",
        files,
        unhandledErrors,
        durationMs: report.durationMs,
        note: `${count} failed ${count === 1 ? "file" : "files"} rerun alone in ${(rerunMs / 1000).toFixed(1)}s`,
    })}\n`;
    return { stdout, code: failed ? 1 : 0, flaky };
}
