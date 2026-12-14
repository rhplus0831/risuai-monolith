#!/usr/bin/env node
// `pnpm test:agent [--force] [--verbose] [--all] [--whole] [--slow-tests[=<ms>]] [--no-rerun] [--no-lock] [vitest args]`:
// `pnpm test` for agents.
//
// With no Vitest argument the run is the gate, and it leaves out the tests the change cannot reach
// (`util/agentTestScope.mjs`): when every changed path is under `src/`, the server tests that read no
// client file, and the reverse for a change under `server/`. Its first line says what was decided and
// why. `--whole` runs every test, and so does a run on the active base branch (`stage`, else `dev`).
//
// Runs `vitest run --tags-filter=!slow` (`--all` drops the tag filter, like `pnpm test:all`) with
// `util/agentTestReporter.ts` (failures and one summary line only, on stdout, and a warning listing the
// passed tests slower than DEFAULT_SLOW_TESTS_MS; `--slow-tests[=<ms>]` lowers that threshold to <ms>,
// default 1000) and caches results in `<git common dir>/agent-test-cache/<key>.json` shared across
// every worktree of the repository (entries older than MAX_AGE_MS are pruned on store). A per-arguments
// duration baseline (`last-<argsHash>.json` in the same directory) tracks the previous run so a passing
// run that took much longer than the previous passing run with the same arguments ends with a SLOWER
// warning (`slowerLine`). Everything the run writes to stderr (Node warnings, worker-thread traces from
// passing tests) is held back: a passing run reports only its line count, a failing run prints the
// last STDERR_TAIL lines after the report, and `--verbose` prints all of it either way. The key
// uses the working-tree files (omitting doc-inert files such as root Markdown, `docs/`/`handover/`
// Markdown, and planning/report/backlog/IDE directories, while keeping `docs/structure/ownership.json`
// and code-tree `.md` fixtures) and the git-ignored files in the type-check cache's source roots,
// plus the Node and test tool versions, the arguments, and when `--changed` is active the resolved
// `HEAD` and optional base commit SHAs (so committing invalidates cached `--changed` results). An
// unchanged key replays the stored output and exit code. A result (including failure) is saved only
// when its key still matches after the run. `--force` runs anyway and replaces the entry if the inputs
// stayed the same.
// A whole-suite run (no file filter and no `--changed` or `--related` selection: the gate,
// `--tags-filter=slow`, `--all`) first takes a machine-wide lock (GATE_LOCK_PORT) that every checkout
// and worktree sees, so such runs queue instead of sharing the CPUs: the suite is compute-bound, and
// three at once each take about two and a half times as long as one, while queued they finish one
// after another in the single run's time. Filtered, `--changed`, and `--related` runs never wait.
// `--no-lock` skips the lock (`test:overload` passes it: its runs are pinned to one CPU and meant to
// run under load).
// An explicit `--tags-filter` replaces the default one. The child gets `AGENT_TEST=1`, which is what
// lets it through the human gate in `vitest.config.ts` (`util/requireHuman.mjs`).
// When a run fails in at most MAX_RERUN_FILES files with no unhandled or shutdown errors, each file
// runs again alone. When the original failures pass on a successful retry, the file passes and its
// full-run failures are listed in a FLAKY warning and appended to FLAKY_LOG, and a file that fails again
// shows the failures of its run alone. `--no-rerun` (which `test:overload` passes) turns this off.
//
// `pnpm test:agent --e2e [<spec>...] [--all] [--e2e-since=<rev>] [--force] [--verbose] [playwright args]`
// runs the Playwright specs in `e2e/` instead (`pnpm test:e2e` for agents), with the dot reporter and
// the same cache. Named specs (`e2e/openChat.spec.ts` or `openChat.spec.ts`) run as named and `--all`
// runs every spec; otherwise the specs are the ones the change reaches (`util/agentE2e.mjs`): the
// files changed since the merge base with `stage` (else `dev`, or `HEAD` at the base tip), or since
// `--e2e-since=<rev>`. A spec that only imports a changed script in the page is left out when the change touches
// no name it uses; those are reported. When the change reaches no spec, nothing runs and the specs are
// listed so the agent can name the ones that cover the behavior it changed. One e2e run at a time per machine: the stack's
// ports are fixed, so a run waits for E2E_LOCK_PORT and then for the stack's ports to be free. There
// is no rerun of failed specs alone: the specs share one stack's store in file order.
// See `docs/structure/test-harness.md`.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
    appendFileSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
    changedFiles,
    defaultBase,
    fileVersions,
    loadSpecs,
    repositoryFiles,
    selectSpecs,
    specSummary,
} from "./agentE2e.mjs";
import {
    DEFAULT_SLOW_TESTS_MS,
    MAX_RERUN_FILES,
    RESULTS_FILE_ENV,
    RERUN_FILE_ENV,
    mergeRerun,
    planRerun,
    slowerLine,
    summaryLine,
    withoutFilters,
} from "./agentTestResults.mjs";
import { E2E_SERVER_PORT, E2E_VITE_PORT } from "./playwright/globalSetup.mjs";
import { programKey, workingTreeFiles } from "./typeCheckCache.mjs";
import { git } from "./workingTree.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const localCacheDir = join(root, "node_modules", ".cache", "agent-test");
const vitestBin = join(root, "node_modules", "vitest", "vitest.mjs");
const playwrightCli = join(root, "node_modules", "@playwright", "test", "cli.js");
const reporter = join(root, "util", "agentTestReporter.ts");
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** Files whose edits cannot affect test results; omitted from the cache key. */
const TEST_INERT = [
    /^[^/]+\.md$/i,
    /^(?:docs|handover)\/.*\.md$/i,
    /^(?:docs\/(?:plan|archived-plan|reports|backlog)|handover|\.claude|\.github|\.vscode|\.idea)\//,
];
const isTestInert = (file) => TEST_INERT.some((pattern) => pattern.test(file));
/**
 * Held (listened on) by the e2e run in progress: a machine-wide lock that every checkout and worktree
 * sees, released by the kernel when the process ends.
 */
const E2E_LOCK_PORT = 6199;
/** Wait up to 30 minutes for the e2e lock; timeout exits 1 before checking the stack's ports. */
const E2E_LOCK_WAIT_MS = 30 * 60_000;
/** Held the same way by a whole-suite Vitest run (no file filter), so such runs queue per machine. */
const GATE_LOCK_PORT = 6198;
/** How long a whole-suite run waits for the lock before running anyway. */
const GATE_LOCK_WAIT_MS = 15 * 60_000;
/** A separate two-minute wait for leftover stack ports; timeout exits 1 naming the busy ports. */
const E2E_PORTS_WAIT_MS = 2 * 60_000;
/**
 * How the wrapper hands the slow-test threshold to the reporter (empty: no slow-test list, which is
 * what a `--no-lock` run gets without `--slow-tests`: `test:overload` inflates every duration). The
 * threshold is part of the cache key: a replay keeps the stored durations; `--force` measures again.
 */
const SLOW_TESTS_ENV = "RISU_REPORT_SLOW_TESTS_MS";
const STDERR_TAIL = 60;
/** One JSON line per test that failed in a full run and passed when its file ran alone. */
const FLAKY_LOG = join(localCacheDir, "flaky.jsonl");

const SLOW_TESTS_DEFAULT_MS = 1000;

const args = process.argv.slice(2);
const force = args.includes("--force");
const lock = !args.includes("--no-lock");
const verbose = args.includes("--verbose");
const all = args.includes("--all");
const whole = args.includes("--whole");
const e2e = args.includes("--e2e");
const toolPackage = e2e ? "@playwright/test" : "vitest";
/** Rerun policy is part of the cache key, so disabling reruns cannot replay a merged result. */
const rerun = !args.includes("--no-rerun");
const isSlowTests = (arg) => arg === "--slow-tests" || arg.startsWith("--slow-tests=");

const log = (line) => process.stdout.write(`[agent-test] ${line}\n`);
const usage = (message) => {
    process.stderr.write(`[agent-test] ${message}\n`);
    process.exit(2);
};

// `--slow-tests[=<ms>]`: the reporter also lists the passed tests slower than this (it gets the
// threshold through SLOW_TESTS_ENV); never forwarded to Vitest.
let slowTestsMs;
for (const arg of args.filter(isSlowTests)) {
    const value = arg === "--slow-tests" ? String(SLOW_TESTS_DEFAULT_MS) : arg.slice("--slow-tests=".length);
    if (!/^\d+$/.test(value)) usage(`--slow-tests=<ms> takes a whole number of milliseconds, got "${value}"`);
    slowTestsMs = Number(value);
}
/** The threshold the reporter gets: the default unless one was given, and none for a plain `--no-lock` run. */
const reportSlowMs = slowTestsMs ?? (lock ? DEFAULT_SLOW_TESTS_MS : undefined);

// The child's command line and the cache key's arguments: the tool's arguments plus the wrapper
// options that change the output.
let command;
let keyArgs;
const vitestArgs = [];
const locationArgs =
    rerun && !args.some((arg) => /^--(?:no-)?include-?task-?location(?:=|$)/i.test(arg))
        ? ["--includeTaskLocation"]
        : [];
if (e2e) {
    // These flags govern the Vitest reporter and per-file reruns; e2e refuses them with exit 2.
    if (slowTestsMs !== undefined || !rerun || whole) {
        usage("--slow-tests, --no-rerun, and --whole are for Vitest runs, not --e2e");
    }
    const specArgs = e2eSpecArgs();
    const playwrightArgs = args.filter(
        (arg) =>
            !["--e2e", "--force", "--verbose", "--all", "--no-lock"].includes(arg) &&
            !arg.startsWith("--e2e-since=") &&
            !isSpecArg(arg),
    );
    command = [playwrightCli, "test", ...specArgs, "--reporter=dot", ...playwrightArgs];
    // Selected specs and the Playwright version distinguish e2e cache entries.
    keyArgs = ["--e2e", ...specArgs, ...playwrightArgs];
} else {
    vitestArgs.push(
        ...args.filter(
            (arg) =>
                arg !== "--force" &&
                arg !== "--verbose" &&
                arg !== "--all" &&
                arg !== "--whole" &&
                arg !== "--no-rerun" &&
                arg !== "--no-lock" &&
                !isSlowTests(arg),
        ),
    );
    // The gate is the run with no Vitest argument and no `--all`; only it is narrowed to the changed side.
    // The module loads TypeScript, so a filtered run and an e2e run do not import it.
    let scope = { excludes: [], key: [] };
    if (vitestArgs.length === 0 && !all) {
        scope = whole
            ? { ...scope, line: "scope: whole suite (--whole)" }
            : (await import("./agentTestScope.mjs")).gateScope(root);
        log(scope.line);
    } else if (whole) {
        usage("--whole is for the gate: a run with Vitest arguments or --all is never narrowed");
    }
    if (!all && !vitestArgs.some((arg) => arg === "--tags-filter" || arg.startsWith("--tags-filter="))) {
        vitestArgs.unshift("--tags-filter=!slow");
    }
    // The excluded paths are not in `vitestArgs`: a rerun names its file, and the flaky log stays short.
    command = [vitestBin, "run", ...vitestArgs, ...locationArgs, ...scope.excludes, `--reporter=${reporter}`];
    keyArgs = [
        ...vitestArgs,
        ...scope.key,
        ...(reportSlowMs === undefined ? [] : [`--slow-tests=${reportSlowMs}`]),
        rerun ? `--rerun-alone=${MAX_RERUN_FILES}` : "--no-rerun",
    ];
}

function isSpecArg(arg) {
    return !arg.startsWith("-") && arg.endsWith(".spec.ts");
}

// The spec files of an `--e2e` run, as Playwright's file filters (none: every spec). Prints what was
// selected and why; exits with 2 when nothing can be selected.
// Automatic selection shows up to three selecting changed paths per spec, with a count of the rest,
// and up to four touched names per changed script that left specs out.
function e2eSpecArgs() {
    const specs = loadSpecs(root);
    const known = new Set(specs.map((spec) => spec.file));
    const named = args.filter(isSpecArg).map((arg) => {
        const file = arg.replace(/^\.\//, "").includes("/") ? arg.replace(/^\.\//, "") : `e2e/${arg}`;
        if (!known.has(file)) usage(`no spec ${arg} in e2e/ (the specs: ${[...known].join(", ")})`);
        return file;
    });
    if (all) {
        if (named.length > 0) usage("--all runs every spec; name specs or pass --all, not both");
        log(`e2e: every spec (${specs.length})`);
        return [];
    }
    if (named.length > 0) {
        log(`e2e: the named ${named.length === 1 ? "spec" : "specs"}`);
        return [...new Set(named)];
    }
    if (args.includes("--e2e-since")) usage("--e2e-since takes a revision: --e2e-since=<rev>");
    const sinceArg = args.find((arg) => arg.startsWith("--e2e-since="));
    const since = sinceArg ? sinceArg.slice("--e2e-since=".length) : defaultBase(root);
    const sinceLabel = sinceArg || since === "HEAD" ? since : since.slice(0, 9);
    let changed;
    try {
        changed = changedFiles(root, since);
    } catch (error) {
        usage(`e2e: cannot list the files changed since ${sinceLabel}: ${error.message}`);
    }
    const { selected, unnamed, ignored, narrowed } = selectSpecs({
        specs,
        changed,
        tracked: repositoryFiles(root),
        versions: (file) => fileVersions(root, since, file),
    });
    const files = (count) => `${count} ${since === "HEAD" ? "uncommitted " : ""}${count === 1 ? "file" : "files"}`;
    const sinceText = since === "HEAD" ? "" : ` changed since ${sinceLabel}`;
    const listSpecs = () => {
        for (const spec of specs) log(`  ${spec.file}  ${specSummary(spec.text)}`);
    };
    const guidance =
        "name the specs whose behavior your change touches (`--e2e e2e/<name>.spec.ts ...`), or pass --all " +
        "to run every spec" +
        (sinceArg
            ? ""
            : since === "HEAD"
              ? " (`--e2e-since=<rev>` also counts the files you committed after <rev>)"
              : " (`--e2e-since=HEAD` checks uncommitted files only)");
    if (changed.length === 0) {
        log(
            `e2e: no ${since === "HEAD" ? "uncommitted files" : `files changed since ${sinceLabel}`}, so no spec is selected; ${guidance}. The specs:`,
        );
        listSpecs();
        process.exit(2);
    }
    log(
        `e2e: ${files(changed.length)}${sinceText}` +
            (ignored.length > 0 ? ` (${ignored.length} guides, notes, or unit tests no spec can see)` : ""),
    );
    if (unnamed.length > 0) {
        log(`e2e: no spec names ${unnamed.length === 1 ? "this changed file" : "these changed files"}:`);
        for (const file of unnamed) log(`  ${file}`);
    }
    if (narrowed.length > 0) {
        log("e2e: left out the specs that import a changed script in the page and use no name its change touches:");
        const NAMES = 4;
        for (const { file, touched, skipped } of narrowed) {
            const more = touched.length > NAMES ? `, +${touched.length - NAMES} more` : "";
            const names = touched.length === 0 ? "no declaration" : `${touched.slice(0, NAMES).join(", ")}${more}`;
            log(
                `  ${file}  touches ${names}; left out ${skipped.map((spec) => spec.replace(/^e2e\//, "")).join(", ")}`,
            );
        }
    }
    if (selected.length === 0) {
        log(`e2e: no spec is selected; ${guidance}. The specs:`);
        listSpecs();
        process.exit(2);
    }
    log(`e2e: ${selected.length} of ${specs.length} specs selected by the change:`);
    const SHOWN = 3;
    for (const { file, because } of selected) {
        const more = because.length > SHOWN ? `, +${because.length - SHOWN} more` : "";
        log(`  ${file}  (${because.slice(0, SHOWN).join(", ")}${more})`);
    }
    if (unnamed.length > 0) log("e2e: add the specs that cover the unnamed files by name if the selection misses them");
    return selected.map(({ file }) => file);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Listens on `port` for the rest of the process, waiting while another `what` run holds it. Waiting
 * emits `[agent-test] whole-suite: ...` or `[agent-test] e2e: ...`. Past `waitMs`, an e2e run exits 1
 * naming the lock port, while a whole-suite run goes ahead without the lock (after GATE_LOCK_WAIT_MS,
 * 15 minutes). Once the e2e lock is acquired, `waitForE2ePorts` checks the stack's ports separately.
 */
async function acquireLock(port, waitMs, what) {
    const startedWaiting = Date.now();
    for (let waiting = false; ; waiting = true) {
        const server = createServer();
        const error = await new Promise((done) => {
            server.once("error", done);
            server.listen(port, "127.0.0.1", () => done(null));
        });
        if (error === null) {
            server.unref();
            if (waiting) log(`${what}: waited ${Math.round((Date.now() - startedWaiting) / 1000)} s for the lock`);
            return;
        }
        if (error.code !== "EADDRINUSE") throw error;
        if (Date.now() - startedWaiting > waitMs) {
            log(`${what}: another ${what} run still holds port ${port} after ${waitMs / 60_000} min`);
            if (what === "e2e") process.exit(1);
            log(`${what}: running without the lock`);
            return;
        }
        if (!waiting) log(`${what}: another ${what} run is in progress (port ${port} held); waiting for it`);
        await sleep(2000);
    }
}

/** A whole-suite run has no file filter and no `--changed` or `--related` selection, regardless of tag filters. */
async function wholeSuite() {
    const { parseCLI } = await import("vitest/node");
    const parsed = parseCLI(["vitest", "run", ...vitestArgs]);
    return (parsed.filter ?? []).length === 0 && !parsed.options?.changed && !parsed.options?.related;
}

function portAnswers(port) {
    return new Promise((done) => {
        const socket = createConnection({ port, host: "localhost" });
        socket.once("connect", () => {
            socket.destroy();
            done(true);
        });
        socket.once("error", () => done(false));
    });
}

// Waits for the stack's ports to be free: a stack an interrupted run left behind holds them.
async function waitForE2ePorts() {
    const deadline = Date.now() + E2E_PORTS_WAIT_MS;
    for (let waiting = false; ; waiting = true) {
        const busy = [];
        for (const port of [E2E_SERVER_PORT, E2E_VITE_PORT]) if (await portAnswers(port)) busy.push(port);
        if (busy.length === 0) return;
        if (Date.now() > deadline) {
            log(
                `e2e: port ${busy.join(" and ")} still in use after ${E2E_PORTS_WAIT_MS / 1000} s: a leftover stack ` +
                    `(\`ss -ltnp 'sport = :${busy[0]}'\` shows its process); stop it and run again`,
            );
            process.exit(1);
        }
        if (!waiting) log(`e2e: port ${busy.join(" and ")} in use; waiting for it to be free`);
        await sleep(2000);
    }
}

function packageVersion(name) {
    try {
        return JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8")).version;
    } catch {
        return "unknown";
    }
}

function ago(iso) {
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

function readEntry(file) {
    try {
        return JSON.parse(readFileSync(file, "utf8"));
    } catch {
        return null;
    }
}

// Runs `argv` (a Node script and its arguments) with AGENT_TEST set, holding its stdout and stderr; the
// Vitest reporter prints nothing until the end. Returns the exit code (null when killed by a signal),
// the output, and the parsed results file (null when the reporter wrote none).
function run(argv, slowTests, rerunFile = "") {
    const tmp = mkdtempSync(join(tmpdir(), "agent-test-results-"));
    const resultsFile = join(tmp, "results.json");
    return new Promise((done) => {
        const out = [];
        const err = [];
        const result = (code) => {
            const report = readEntry(resultsFile);
            rmSync(tmp, { recursive: true, force: true });
            let stdout = Buffer.concat(out).toString("utf8");
            // A teardown can write a partial line. Keep it separate from the summary mergeRerun strips.
            if (!e2e && stdout && !stdout.endsWith("\n")) stdout += "\n";
            return {
                code,
                stdout: report ? stdout + summaryLine(report, code) + "\n" : stdout,
                stderr: Buffer.concat(err).toString("utf8"),
                report,
            };
        };
        const child = spawn(process.execPath, argv, {
            cwd: root,
            env: {
                ...process.env,
                NO_COLOR: "1",
                FORCE_COLOR: "0",
                AGENT_TEST: "1",
                [SLOW_TESTS_ENV]: slowTests,
                [RESULTS_FILE_ENV]: resultsFile,
                [RERUN_FILE_ENV]: rerunFile,
            },
            stdio: ["inherit", "pipe", "pipe"],
            windowsHide: true,
        });
        child.stdout.on("data", (chunk) => out.push(chunk));
        child.stderr.on("data", (chunk) => err.push(chunk));
        child.on("error", (error) => {
            err.push(Buffer.from(`${error.message}\n`));
            done(result(1));
        });
        child.on("close", (code, signal) => done(result(signal ? null : code)));
    });
}

function printStderr(stderr, exitCode) {
    const lines = stderr
        .replace(/\s+$/, "")
        .split("\n")
        .filter((line) => line !== "");
    if (lines.length === 0) return;
    if (verbose) {
        log(`stderr of the run (${lines.length} lines):`);
        process.stdout.write(`${lines.join("\n")}\n`);
    } else if (exitCode !== 0) {
        const tail = lines.slice(-STDERR_TAIL);
        const skipped = lines.length - tail.length;
        log(
            `stderr of the run${skipped > 0 ? ` (last ${tail.length} of ${lines.length} lines; --verbose for all)` : ""}:`,
        );
        process.stdout.write(`${tail.join("\n")}\n`);
    } else {
        log(`${lines.length} lines of stderr held back from the passing run (--verbose prints them)`);
    }
}

/** Active `--changed` selection in `argv`, or null when `--changed` is off or turned off by `--no-changed`. */
function changedArg(argv) {
    let active = null;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--no-changed") {
            active = null;
        } else if (arg.startsWith("--changed=")) {
            const since = arg.slice("--changed=".length);
            active = { since: since || null };
        } else if (arg === "--changed") {
            const next = argv[i + 1];
            if (next !== undefined && !next.startsWith("-")) {
                active = { since: next };
                i++;
            } else {
                active = { since: null };
            }
        }
    }
    return active;
}

/** Shared across every worktree of the repository at `root`, or null outside git. */
function resultCacheDirectory() {
    const common = git(root, ["rev-parse", "--git-common-dir"]);
    return common.status === 0 ? join(resolve(root, common.stdout.trim()), "agent-test-cache") : null;
}

function cacheInputs() {
    const inputs = workingTreeFiles(root);
    if (inputs === null) return null;
    const settings = { node: process.version, tool: packageVersion(toolPackage) };
    const changed = e2e ? null : changedArg(vitestArgs);
    if (changed !== null) {
        const head = git(root, ["rev-parse", "--verify", "HEAD^{commit}"]);
        if (head.status !== 0) return null;
        let sinceCommit = null;
        if (changed.since !== null) {
            const rev = git(root, ["rev-parse", "--verify", `${changed.since}^{commit}`]);
            if (rev.status !== 0) return null;
            sinceCommit = rev.stdout.trim();
        }
        settings.changed = { head: head.stdout.trim(), since: sinceCommit };
    }
    return { tree: inputs.tree, key: programKey(keyArgs, settings, inputs.files, (file) => !isTestInert(file)) };
}

function writeAtomic(target, data) {
    // Written beside the entry and renamed, so another checkout never reads half a file.
    const partial = `${target}.${process.pid}.partial`;
    writeFileSync(partial, JSON.stringify(data, null, 2));
    renameSync(partial, target);
}

const resultCacheDir = resultCacheDirectory();
const inputs = cacheInputs();
if (inputs === null) log("cache inputs unavailable, running without the cache");
const argsHash = createHash("sha256").update(JSON.stringify(keyArgs)).digest("hex").slice(0, 16);
const entryFile = resultCacheDir && inputs ? join(resultCacheDir, `${inputs.key}.json`) : null;
const baselineFile = resultCacheDir ? join(resultCacheDir, `last-${argsHash}.json`) : null;

/** The last result for these arguments, whatever tree it ran on: the SLOWER warning's baseline. */
const previous = baselineFile ? readEntry(baselineFile) : null;
/** Cache replays start with `[agent-test] cached result ...` and finish before either lock is acquired. */
const cached = !force && inputs && entryFile ? readEntry(entryFile) : null;
if (inputs && cached?.key === inputs.key && typeof cached.exitCode === "number") {
    log(
        `cached result from ${ago(cached.finishedAt)}: cache inputs unchanged (tree ${inputs.tree.slice(0, 7)}). ` +
            "Pass --force to run again.",
    );
    process.stdout.write(cached.stdout);
    printStderr(cached.stderr, cached.exitCode);
    process.exit(cached.exitCode);
}

/** A child terminated by a signal ends the wrapper without caching either the full run or a partial rerun. */
function interrupted(stdout, stderr) {
    process.stdout.write(stdout);
    printStderr(stderr, 1);
    log("interrupted: nothing cached");
    process.exit(1);
}

/**
 * Runs each file that `planRerun` accepts again alone, one at a time. Missing or interrupted reports,
 * unhandled errors, or more than MAX_RERUN_FILES (five) failing files prevent reruns; the latter two
 * print `[agent-test] not rerun: ...` with the original output.
 * `mergeRerun` replaces repeat failures with `RERUN <file> failed again when run alone` and that run's
 * failures. The summary counts the merged result and appends `<n> failed file(s) rerun alone in <s>s`.
 * Only a clean retry that exercised every original failure can clear the file. Inconclusive
 * retries keep the original counts and messages.
 */
async function rerunFailedFiles(full) {
    // Vitest 5 logs shutdown errors after the last reporter event. They share exit 1 with
    // any earlier test failure, so a clean file retry cannot account for the whole failure.
    // Stderr from the teardown can end mid-line just before Vitest writes this prefix.
    const plan = full.stderr.includes("error during close ")
        ? { files: [], reason: "not rerun: Vitest reported an error during close" }
        : planRerun(full.report);
    if (plan.files.length === 0) {
        return {
            ...full,
            stdout: plan.reason ? `${full.stdout}[agent-test] ${plan.reason}\n` : full.stdout,
        };
    }
    log(`${plan.files.length} failed ${plan.files.length === 1 ? "file" : "files"}; running each again alone`);
    const { parseCLI } = await import("vitest/node");
    const { options, filters } = withoutFilters(vitestArgs, parseCLI);
    const startedAt = Date.now();
    const reruns = [];
    let stderr = full.stderr;
    for (const file of plan.files) {
        // A file:line request must not pick up an unrelated test when retried. One shard also
        // overrides a project-level shard that already selected this file in the original run.
        const lines = filters.filter((arg) => {
            const match = /^(.*):\d+$/.exec(arg);
            return match && resolve(root, match[1]) === resolve(full.report.root ?? root, file);
        });
        const targets = lines.length ? lines : [file];
        const alone = await run(
            [vitestBin, "run", ...options, ...locationArgs, "--shard=1/1", ...targets, `--reporter=${reporter}`],
            "",
            file,
        );
        stderr += alone.stderr === "" ? "" : `[agent-test] stderr of ${file} run alone:\n${alone.stderr}`;
        if (alone.code === null) interrupted(full.stdout + alone.stdout, stderr);
        reruns.push({ file, ...alone });
    }
    const merged = mergeRerun(full.report, reruns, Date.now() - startedAt);
    if (merged.flaky.length > 0) {
        mkdirSync(localCacheDir, { recursive: true });
        const at = new Date().toISOString();
        const tree = inputs?.tree ?? null;
        appendFileSync(
            FLAKY_LOG,
            merged.flaky
                .map(({ name, message }) => `${JSON.stringify({ at, tree, args: vitestArgs, name, message })}\n`)
                .join(""),
        );
    }
    return { code: merged.code, stdout: merged.stdout, stderr };
}

if (e2e) {
    if (lock) await acquireLock(E2E_LOCK_PORT, E2E_LOCK_WAIT_MS, "e2e");
    await waitForE2ePorts();
} else if (lock && (await wholeSuite())) {
    await acquireLock(GATE_LOCK_PORT, GATE_LOCK_WAIT_MS, "whole-suite");
}
const startedAt = Date.now();
const full = await run(command, String(reportSlowMs ?? ""));
if (full.code === null) interrupted(full.stdout, full.stderr);
const finished = full.code !== 0 && rerun && !e2e ? await rerunFailedFiles(full) : full;
const { code, stderr } = finished;
const durationMs = Date.now() - startedAt;
// Part of the stored output, so a replay shows it too.
const slower = e2e ? "" : slowerLine(previous, code, durationMs);
const stdout = slower ? `${finished.stdout}${slower}\n` : finished.stdout;
process.stdout.write(stdout);
printStderr(stderr, code);
if (resultCacheDir && inputs && cacheInputs()?.key === inputs.key) {
    try {
        mkdirSync(resultCacheDir, { recursive: true });
        const now = Date.now();
        for (const name of readdirSync(resultCacheDir)) {
            const file = join(resultCacheDir, name);
            try {
                if (now - statSync(file).mtimeMs > MAX_AGE_MS) rmSync(file, { force: true });
            } catch {
                // Another checkout removed it first.
            }
        }
        const finishedAt = new Date(now).toISOString();
        writeAtomic(entryFile, {
            ...inputs,
            args: keyArgs,
            exitCode: code,
            finishedAt,
            durationMs,
            stdout,
            stderr,
        });
        writeAtomic(baselineFile, { exitCode: code, durationMs, finishedAt });
        log(`cached (tree ${inputs.tree.slice(0, 7)}); the next run with these inputs replays this output`);
    } catch {
        // A cache that cannot be written is not a failed test run.
    }
} else if (resultCacheDir && inputs) {
    log("cache inputs changed during the run, result was not saved");
}
process.exit(code);
