// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import promises from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DiagnosticEventInput } from "../../../shared/diagnostics.ts";
import { canonicalDiagnosticReport } from "../../../shared/diagnosticsReport.ts";
import { createResourceTestClient } from "./testSupport.ts";
import { createOrderedWriter } from "../data/orderedWriter.ts";
import { createDiagnosticsJournal, type JournalFs } from "../diagnostics/journal.ts";
import {
    boot,
    createDiagnosticsHarness,
    DAY_ONE,
    dayFile,
    ID,
    lines,
    mode,
    posix,
    readState,
    reportOf,
    sizes,
    WARNING,
} from "./diagnosticsHarness.ts";

// Appends and state publications are queued. Read files after the journal settles or an awaited writeState.
const { fsOverrides } = vi.hoisted(() => ({
    fsOverrides: {
        writeSync: null as null | ((fd: number, buffer: Buffer, offset: number, length: number) => number),
        fstatSync: null as null | ((fd: number) => void),
    },
}));
vi.mock("node:fs", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs")>();
    return {
        ...actual,
        writeSync: (fd: number, buffer: Buffer, offset: number, length: number) =>
            fsOverrides.writeSync
                ? fsOverrides.writeSync(fd, buffer, offset, length)
                : actual.writeSync(fd, buffer, offset, length),
        // A hook that runs right after the real `fstatSync` (a file growing after the size was taken).
        fstatSync: (...args: Parameters<typeof actual.fstatSync>) => {
            const stat = actual.fstatSync(...args);
            fsOverrides.fstatSync?.(args[0]);
            return stat;
        },
    };
});
/** The real `node:fs`, outside the mock. */
const realFs = process.getBuiltinModule("node:fs") as typeof import("node:fs");

type QueuedWrite = (buffer: Buffer, offset: number, length: number) => Promise<{ bytesWritten: number }>;
/** Answers each write of `writingFs`'s file handles in place of `real`, for one journal operation. */
let queuedWrite: null | ((real: QueuedWrite, buffer: Buffer, offset: number) => Promise<{ bytesWritten: number }>) =
    null;
/** A journal's `fs`: `node:fs/promises` as it is, except a file handle `write` a test may replace. */
const writingFs: JournalFs = {
    ...promises,
    async open(file, flags, mode) {
        const handle = await promises.open(file, flags, mode);
        const real: QueuedWrite = handle.write.bind(handle);
        const write: QueuedWrite = (buffer, offset, length) =>
            queuedWrite ? queuedWrite(real, buffer, offset) : real(buffer, offset, length);
        return Object.assign(handle, { write });
    },
};

const notRoot = posix && process.getuid?.() !== 0;
const DAY_MS = 24 * 60 * 60 * 1000;
/** An `http` line is 91 bytes with the test clock; a `runtime` one with a job id and 8 frames 291. */
const HTTP_LINE: DiagnosticEventInput = { kind: "http", method: "GET", route: "/*", status: 503, durationMs: 1 };
const BIG_LINE: DiagnosticEventInput = {
    kind: "runtime",
    origin: "dispose",
    jobId: ID,
    stack: Array(8).fill("server/src/x.ts:1:1"),
};

let clock = DAY_ONE;
beforeEach(() => {
    clock = DAY_ONE;
});
const { cleanups, openJournal, tempDir, warnings } = createDiagnosticsHarness(
    () => clock,
    () => {
        fsOverrides.writeSync = null;
        fsOverrides.fstatSync = null;
        queuedWrite = null;
    },
);

const totalSize = (events: string) => sizes(events).reduce((sum, [, size]) => sum + size, 0);
const failure = (reason = "failed"): DiagnosticEventInput => ({ kind: "job", phase: "error", jobId: ID, reason });
const warnedCodes = () => warnings().map((call) => call[1]);

describe("the journal's folder and events", () => {
    it("creates the folder and `events/` (0750), appends each projected event as one JSON line to the UTC day's file (0640), and counts the bytes", async () => {
        const { dir, events, journal } = openJournal();
        expect(lstatSync(events).isDirectory()).toBe(true);
        expect(journal.stats()).toEqual({ eventBytes: 0, writeFailures: 0, dropped: 0 });
        expect(readdirSync(events)).toEqual([]);

        journal.record(boot);
        journal.record({ ...HTTP_LINE, url: "/secret?x=1" });
        clock += DAY_MS;
        journal.record({ kind: "lifecycle", phase: "shutdown", message: "secret" });
        await journal.settled();

        expect(readdirSync(events).sort()).toEqual([dayFile(DAY_ONE), dayFile(DAY_ONE + DAY_MS)]);
        expect(lines(path.join(events, dayFile(DAY_ONE)))).toEqual([
            { at: DAY_ONE, kind: "lifecycle", phase: "boot" },
            { at: DAY_ONE, ...HTTP_LINE },
        ]);
        expect(lines(path.join(events, dayFile(DAY_ONE + DAY_MS)))).toEqual([
            { at: DAY_ONE + DAY_MS, kind: "lifecycle", phase: "shutdown" },
        ]);
        const text = readFileSync(path.join(events, dayFile(DAY_ONE)), "utf8");
        expect(text.endsWith("\n")).toBe(true);
        expect(text).not.toContain("secret");
        expect(statSync(path.join(events, dayFile(DAY_ONE))).size).toBe(Buffer.byteLength(text));
        expect(journal.stats().eventBytes).toBe(totalSize(events));
        if (posix) {
            expect(mode(dir)).toBe(0o750);
            expect(mode(events)).toBe(0o750);
            expect(mode(path.join(events, dayFile(DAY_ONE)))).toBe(0o640);
        }
        expect(warnings()).toEqual([]);
    });

    it("drops an event the projection refuses, with nothing written", async () => {
        const { events, journal } = openJournal();
        journal.record({ kind: "script", name: "Error" } as never);
        journal.record({ kind: "Private" } as never);
        await journal.settled();
        expect(readdirSync(events)).toEqual([]);
        expect(journal.recent()).toEqual([]);
        expect(journal.stats()).toEqual({ eventBytes: 0, writeFailures: 0, dropped: 0 });
    });

    it("samples client errors across routes before the ring and disk, leaving other events independent", async () => {
        const { events, journal } = openJournal();
        journal.record(boot);
        for (let i = 0; i < 12; i++) journal.record({ ...HTTP_LINE, status: 404, durationMs: i });
        const another = { ...HTTP_LINE, status: 400, method: "POST", route: "/api/diagnostics/report" };
        journal.record(another);
        journal.record(HTTP_LINE);
        journal.record(failure());
        clock += 59_999;
        journal.record(another);
        clock++;
        journal.record(another);
        await journal.settled();
        const recent = journal.recent();
        expect(recent).toHaveLength(16);
        expect(recent[0]).toMatchObject(boot);
        expect(recent.slice(-3)).toMatchObject([HTTP_LINE, failure(), { ...another, at: clock }]);
        expect(lines(path.join(events, dayFile(clock)))).toEqual(recent);
        expect(journal.stats().dropped).toBe(0);
    });

    it("retains other events beside the newest 30 client errors, including after a restart", async () => {
        const { dir, journal } = openJournal();
        journal.record(boot);
        for (let i = 0; i < 32; i++) {
            clock += 60_000;
            journal.record({ ...HTTP_LINE, status: 404, durationMs: i });
        }
        await journal.settled();
        await journal.finish();
        const recent = journal.recent();
        expect(recent).toHaveLength(31);
        expect(recent[0]).toMatchObject(boot);
        expect(recent[1]).toMatchObject({ status: 404, durationMs: 2 });
        expect(recent.at(-1)).toMatchObject({ status: 404, durationMs: 31 });
        const reopened = openJournal({ dir }).journal;
        expect(reopened.recent()).toEqual(recent);
        expect(reopened.eventsFor(() => true, DAY_ONE).events).toHaveLength(33);
    });

    it("keeps a client error sample in memory when writing it would consume reserved day-file space", async () => {
        const { events, journal } = openJournal({ maxBytes: 360 });
        journal.record(boot);
        clock += DAY_MS;
        for (const status of [400, 401, 402, 403]) journal.record({ ...HTTP_LINE, status });
        await journal.settled();
        expect(journal.recent().map((event) => event.status)).toEqual([undefined, 400, 401, 402, 403]);
        expect(lines(path.join(events, dayFile(DAY_ONE)))).toEqual([{ at: DAY_ONE, ...boot }]);
        expect(lines(path.join(events, dayFile(clock))).map((event) => event.status)).toEqual([400]);
        journal.record(HTTP_LINE);
        await journal.settled();
        expect(lines(path.join(events, dayFile(clock))).map((event) => event.status)).toEqual([400, 503]);
        expect(journal.stats()).toEqual({ eventBytes: totalSize(events), writeFailures: 0, dropped: 0 });
    });

    it("keeps the last 300 events in the ring and the last 20 job failures (an owner's abort is not one), as copies", () => {
        const { journal } = openJournal();
        for (let i = 0; i < 310; i++) {
            journal.record({ ...HTTP_LINE, durationMs: i });
        }
        const recent = journal.recent();
        expect(recent).toHaveLength(300);
        expect(recent[0]).toMatchObject({ durationMs: 10 });
        expect(recent[299]).toMatchObject({ durationMs: 309 });
        recent[0].durationMs = 999;
        expect(journal.recent()[0]).toMatchObject({ durationMs: 10 });

        for (let i = 0; i < 25; i++) {
            journal.record({ ...failure(), durationMs: i });
        }
        journal.record(failure("aborted"));
        journal.record({ kind: "job", phase: "done", jobId: ID });
        const failures = journal.state().recentJobFailures;
        expect(failures).toHaveLength(20);
        expect(failures.map((event) => event.durationMs)).toEqual(Array.from({ length: 20 }, (_, i) => i + 5));
        expect(failures.every((event) => event.reason === "failed")).toBe(true);
        failures[0].reason = "changed";
        expect(journal.state().recentJobFailures[0].reason).toBe("failed");
        // A runtime event's frames are copied too.
        journal.record({ kind: "runtime", origin: "dispose", stack: ["server/src/app.ts:1:1"] });
        const last = journal.recent().at(-1)!;
        (last.stack as string[]).push("server/src/evil.ts:1:1");
        expect(journal.recent().at(-1)!.stack).toEqual(["server/src/app.ts:1:1"]);
    });

    it("prunes past the cap: the oldest day file first, the current day too when it alone passes, and the next event starts it again", async () => {
        const { events, journal } = openJournal({ maxBytes: 400 });
        // Two days of two lines (91 bytes each) fit under 400; a third day's first line does not.
        const LINE = Buffer.byteLength(JSON.stringify({ at: DAY_ONE, ...HTTP_LINE })) + 1;
        expect(4 * LINE).toBeLessThanOrEqual(400);
        expect(5 * LINE).toBeGreaterThan(400);
        journal.record(HTTP_LINE);
        journal.record(HTTP_LINE);
        clock += DAY_MS;
        journal.record(HTTP_LINE);
        journal.record(HTTP_LINE);
        await journal.settled();
        expect(totalSize(events)).toBe(4 * LINE);
        clock += DAY_MS;
        journal.record(HTTP_LINE);
        await journal.settled();
        expect(readdirSync(events).sort()).toEqual([dayFile(DAY_ONE + DAY_MS), dayFile(DAY_ONE + 2 * DAY_MS)]);
        expect(journal.stats().eventBytes).toBe(totalSize(events));
        expect(totalSize(events)).toBe(3 * LINE);

        // The current day grows past the cap: the older day goes first.
        journal.record(HTTP_LINE);
        journal.record(HTTP_LINE);
        await journal.settled();
        expect(readdirSync(events)).toEqual([dayFile(DAY_ONE + 2 * DAY_MS)]);
        expect(lines(path.join(events, dayFile(DAY_ONE + 2 * DAY_MS)))).toHaveLength(3);
        // A day that alone passes the cap is deleted; the next event starts it again.
        journal.record(BIG_LINE);
        await journal.settled();
        expect(readdirSync(events)).toEqual([]);
        expect(journal.stats().eventBytes).toBe(0);
        journal.record(HTTP_LINE);
        await journal.settled();
        expect(lines(path.join(events, dayFile(DAY_ONE + 2 * DAY_MS)))).toEqual([{ at: clock, ...HTTP_LINE }]);
        expect(journal.stats()).toEqual({ eventBytes: LINE, writeFailures: 0, dropped: 0 });
        // The ring keeps what the files lost.
        expect(journal.recent().length).toBe(9);
        expect(warnings()).toEqual([]);
    });

    it("prunes an oversized folder at creation, counting only day files and leaving every other entry alone", async () => {
        const root = tempDir();
        const dir = path.join(root, "diag");
        const events = path.join(dir, "events");
        mkdirSync(events, { recursive: true });
        writeFileSync(path.join(events, "2026-01-01.jsonl"), "x".repeat(100));
        writeFileSync(path.join(events, "2026-01-02.jsonl"), "x".repeat(100));
        writeFileSync(path.join(events, "2026-01-03.jsonl"), "x".repeat(100));
        writeFileSync(path.join(events, "notes.txt"), "x".repeat(1000));
        writeFileSync(path.join(events, "2026-01-04.jsonl.bak"), "x".repeat(1000));
        mkdirSync(path.join(events, "2026-01-05.jsonl"));
        const journal = createDiagnosticsJournal({ dir, maxBytes: 250, now: () => clock });
        cleanups.push(() => journal.finish());
        expect(readdirSync(events).sort()).toEqual([
            "2026-01-02.jsonl",
            "2026-01-03.jsonl",
            "2026-01-04.jsonl.bak",
            "2026-01-05.jsonl",
            "notes.txt",
        ]);
        expect(journal.stats()).toEqual({ eventBytes: 200, writeFailures: 0, dropped: 0 });
        // A file that went away on its own is not a failure; a line over the cap on its own leaves no file.
        rmSync(path.join(events, "2026-01-02.jsonl"));
        journal.record(BIG_LINE);
        await journal.settled();
        expect(journal.stats()).toEqual({ eventBytes: 0, writeFailures: 0, dropped: 0 });
        expect(readdirSync(events).sort()).toEqual(["2026-01-04.jsonl.bak", "2026-01-05.jsonl", "notes.txt"]);
        expect(warnings()).toEqual([]);
    });

    it("starts the next line on a new line when the day file does not end in one (a partial tail from an earlier process)", async () => {
        const root = tempDir();
        const dir = path.join(root, "diag");
        const events = path.join(dir, "events");
        mkdirSync(events, { recursive: true });
        const file = path.join(events, dayFile(DAY_ONE));
        writeFileSync(file, '{"at":1,"kind":"lifecycle","phase":"boot"}\n{"at":2,"ki');
        const journal = createDiagnosticsJournal({ dir, now: () => clock });
        cleanups.push(() => journal.finish());
        journal.record(boot);
        await journal.settled();
        const text = readFileSync(file, "utf8");
        expect(text).toBe(
            `{"at":1,"kind":"lifecycle","phase":"boot"}\n{"at":2,"ki\n{"at":${DAY_ONE},"kind":"lifecycle","phase":"boot"}\n`,
        );
        expect(journal.stats()).toEqual({ eventBytes: Buffer.byteLength(text), writeFailures: 0, dropped: 0 });
        // Every complete line parses; only the cut one does not.
        const parsed = text.split("\n").filter(Boolean);
        expect(parsed).toHaveLength(3);
        expect(() => JSON.parse(parsed[0])).not.toThrow();
        expect(() => JSON.parse(parsed[2])).not.toThrow();
    });

    it("truncates a failed append back to the line before it, resyncs the count from the file, and appends cleanly next", async () => {
        const { events, journal } = openJournal({ fs: writingFs });
        journal.record(boot);
        await journal.settled();
        const file = path.join(events, dayFile(DAY_ONE));
        const before = statSync(file).size;
        // A short write, then the disk is full.
        let calls = 0;
        queuedWrite = async (real, buffer, offset) => {
            calls++;
            if (calls === 1) {
                return real(buffer, offset, 3);
            }
            throw Object.assign(new Error("No space left on device"), { code: "ENOSPC" });
        };
        journal.record({ kind: "lifecycle", phase: "shutdown" });
        await journal.settled();
        queuedWrite = null;
        expect(calls).toBe(2);
        expect(statSync(file).size).toBe(before);
        expect(journal.stats()).toEqual({ eventBytes: before, writeFailures: 1, dropped: 0 });
        expect(warnings()).toEqual([[WARNING, "ENOSPC"]]);
        journal.record({ kind: "lifecycle", phase: "shutdown" });
        await journal.settled();
        expect(lines(file)).toEqual([
            { at: DAY_ONE, kind: "lifecycle", phase: "boot" },
            { at: DAY_ONE, kind: "lifecycle", phase: "shutdown" },
        ]);
        expect(journal.stats()).toEqual({ eventBytes: statSync(file).size, writeFailures: 1, dropped: 0 });
        // The ring kept the event the file lost.
        expect(journal.recent().map((event) => event.phase)).toEqual(["boot", "shutdown", "shutdown"]);
        // A write that makes no progress is a failure, not a loop.
        queuedWrite = async () => ({ bytesWritten: 0 });
        journal.record(boot);
        await journal.settled();
        queuedWrite = null;
        expect(journal.stats()).toEqual({ eventBytes: statSync(file).size, writeFailures: 2, dropped: 0 });
        expect(lines(file)).toHaveLength(2);
        expect(warnings()).toHaveLength(1);
    });
});

describe("the journal's refusals and failures", () => {
    it("refuses a symlinked `events/`: nothing is written or pruned through it, the failure is counted, warned once with its code", async () => {
        const root = tempDir();
        const dir = path.join(root, "diag");
        const elsewhere = path.join(root, "elsewhere");
        mkdirSync(dir, { recursive: true });
        mkdirSync(elsewhere);
        writeFileSync(path.join(elsewhere, "2020-01-01.jsonl"), "x".repeat(1000));
        symlinkSync(elsewhere, path.join(dir, "events"), "dir");
        const journal = createDiagnosticsJournal({ dir, maxBytes: 10, now: () => clock });
        cleanups.push(() => journal.finish());
        expect(journal.stats()).toEqual({ eventBytes: 0, writeFailures: 1, dropped: 0 });
        journal.record(boot);
        journal.record(boot);
        await journal.settled();
        expect(journal.stats()).toEqual({ eventBytes: 0, writeFailures: 3, dropped: 0 });
        expect(readdirSync(elsewhere)).toEqual(["2020-01-01.jsonl"]);
        expect(statSync(path.join(elsewhere, "2020-01-01.jsonl")).size).toBe(1000);
        expect(lstatSync(path.join(dir, "events")).isSymbolicLink()).toBe(true);
        expect(journal.recent()).toHaveLength(2);
        expect(warnings()).toEqual([[WARNING, "ESYMLINK"]]);
        // `state.json` is still written beside it.
        await journal.writeState();
        expect(readState(dir)).toMatchObject({ journal: { eventBytes: 0, writeFailures: 3 } });
    });

    it("refuses a regular file in place of `events/`, and a symlink or a FIFO in place of the day file, without following or blocking", async () => {
        const asFile = openJournal({ dir: path.join(tempDir(), "f") });
        rmSync(asFile.events, { recursive: true });
        writeFileSync(asFile.events, "not a directory");
        asFile.journal.record(boot);
        await asFile.journal.settled();
        expect(readFileSync(asFile.events, "utf8")).toBe("not a directory");
        expect(asFile.journal.stats().writeFailures).toBe(1);

        const { root, events, journal } = openJournal();
        const target = path.join(root, "target.jsonl");
        writeFileSync(target, "keep\n");
        symlinkSync(target, path.join(events, dayFile(DAY_ONE)));
        journal.record(boot);
        await journal.settled();
        expect(readFileSync(target, "utf8")).toBe("keep\n");
        expect(lstatSync(path.join(events, dayFile(DAY_ONE))).isSymbolicLink()).toBe(true);
        expect(journal.stats().writeFailures).toBe(1);
        if (posix) {
            clock += DAY_MS;
            execFileSync("mkfifo", [path.join(events, dayFile(clock))]);
            journal.record(boot);
            await journal.settled();
            expect(lstatSync(path.join(events, dayFile(clock))).isFIFO()).toBe(true);
            expect(journal.stats().writeFailures).toBe(2);
        }
        // Another day is unaffected.
        clock += DAY_MS;
        journal.record(boot);
        await journal.settled();
        expect(lines(path.join(events, dayFile(clock)))).toEqual([{ at: clock, kind: "lifecycle", phase: "boot" }]);
        expect(journal.stats().eventBytes).toBe(statSync(path.join(events, dayFile(clock))).size);
        // One warning per journal.
        expect(warnedCodes()).toEqual(["ESYMLINK", "ESYMLINK"]);
    });

    it.runIf(notRoot)("counts and warns once when the folder is not writable, and nothing throws", async () => {
        const { dir, events, journal } = openJournal();
        journal.record(boot);
        await journal.settled();
        chmodSync(events, 0o500);
        chmodSync(dir, 0o500);
        clock += DAY_MS;
        expect(() => journal.record(boot)).not.toThrow();
        expect(() => journal.record(boot)).not.toThrow();
        await journal.settled();
        await expect(journal.writeState()).resolves.toBeUndefined();
        expect(journal.stats().writeFailures).toBe(3);
        expect(warnings()).toEqual([[WARNING, "EACCES"]]);
        expect(readdirSync(dir).sort()).toEqual(["events"]);
        expect(readdirSync(events)).toEqual([dayFile(DAY_ONE)]);
        chmodSync(dir, 0o750);
        chmodSync(events, 0o750);
        journal.record(boot);
        await journal.settled();
        await journal.writeState();
        expect(readdirSync(events).sort()).toEqual([dayFile(DAY_ONE), dayFile(DAY_ONE + DAY_MS)]);
        expect(readState(dir)).toMatchObject({ journal: { writeFailures: 3 } });
    });

    it("works without its folder: a file in its place, or the folder removed later, fails every write quietly", async () => {
        const root = tempDir();
        const asFile = path.join(root, "diag");
        writeFileSync(asFile, "a file");
        const journal = createDiagnosticsJournal({ dir: asFile, now: () => clock });
        cleanups.push(() => journal.finish());
        expect(journal.stats().writeFailures).toBe(1);
        expect(() => journal.record(boot)).not.toThrow();
        await journal.settled();
        expect(journal.stats().writeFailures).toBe(2);
        await expect(journal.writeState()).resolves.toBeUndefined();
        expect(journal.recent()).toHaveLength(1);
        // The state's open is one failure; a temp name the open never created is not cleaned up (not a second one).
        expect(journal.stats().writeFailures).toBe(3);
        expect(readFileSync(asFile, "utf8")).toBe("a file");
        expect(warnings()).toHaveLength(1);
        expect(["EEXIST", "ENOTDIR"]).toContain(warnedCodes()[0]);

        const gone = openJournal();
        gone.journal.record(boot);
        await gone.journal.settled();
        rmSync(gone.dir, { recursive: true });
        await expect(gone.journal.writeState()).resolves.toBeUndefined();
        expect(gone.journal.stats().writeFailures).toBe(1);
        expect(warnedCodes()[1]).toBe("ENOENT");
        // `events/` is created again on the next append (the folder came back), the count following the file.
        mkdirSync(gone.dir);
        gone.journal.record(boot);
        await gone.journal.settled();
        expect(lines(path.join(gone.events, dayFile(DAY_ONE)))).toHaveLength(1);
        expect(gone.journal.stats()).toEqual({
            eventBytes: statSync(path.join(gone.events, dayFile(DAY_ONE))).size,
            writeFailures: 1,
            dropped: 0,
        });
    });
});

describe("restoring at creation", () => {
    /** Another journal on `dir`, as the next process opens it. */
    function reopen(dir: string, options: Partial<Parameters<typeof createDiagnosticsJournal>[0]> = {}) {
        const journal = createDiagnosticsJournal({ now: () => clock, ...options, dir });
        cleanups.push(() => journal.finish());
        return journal;
    }
    const prev = (dir: string) => path.join(dir, "state.prev.json");

    it("refills the ring and the job failures from the newest day files: the next process shows the last 300 events and 20 failures, each once in `eventsFor`", async () => {
        const { dir, journal } = openJournal();
        for (let i = 0; i < 200; i++) {
            journal.record({ ...HTTP_LINE, durationMs: i });
        }
        for (let i = 0; i < 25; i++) {
            journal.record({ ...failure(), durationMs: i });
        }
        journal.record(failure("aborted"));
        clock += DAY_MS;
        for (let i = 200; i < 320; i++) {
            journal.record({ ...HTTP_LINE, durationMs: i });
        }
        const before = journal.recent();
        const failures = journal.state().recentJobFailures;
        expect(before).toHaveLength(300);
        expect(failures.map((event) => event.durationMs)).toEqual(Array.from({ length: 20 }, (_, i) => i + 5));
        await journal.finish();

        clock += 1000;
        const next = reopen(dir);
        expect(next.recent()).toEqual(before);
        expect(next.state().recentJobFailures).toEqual(failures);
        expect(next.stats().writeFailures).toBe(0);
        next.record(boot);
        expect(next.recent()).toHaveLength(300);
        expect(next.recent().at(-2)).toEqual(before.at(-1));
        expect(next.recent().at(-1)).toEqual({ at: clock, kind: "lifecycle", phase: "boot" });
        await next.settled();
        // The restored ring holds what the files hold: no event is read twice.
        const { events, partial } = next.eventsFor(() => true, DAY_ONE);
        expect(partial).toBe(false);
        expect(events).toHaveLength(200 + 25 + 1 + 120 + 1);
        expect(events.filter((event) => event.kind === "http").map((event) => event.durationMs)).toEqual(
            Array.from({ length: 320 }, (_, i) => i),
        );
    });

    it("restores failures from an older day after the newest day fills the event ring", () => {
        const dir = tempDir();
        const events = path.join(dir, "events");
        mkdirSync(events);
        const newer = DAY_ONE + DAY_MS;
        const ordinary = Array.from({ length: 300 }, (_, durationMs) => ({ ...HTTP_LINE, at: newer, durationMs }));
        const failures = Array.from({ length: 20 }, (_, durationMs) => ({ ...failure(), at: DAY_ONE, durationMs }));
        for (const [at, entries] of [
            [DAY_ONE, failures],
            [newer, ordinary],
        ] as const) {
            writeFileSync(
                path.join(events, dayFile(at)),
                entries.map((event) => JSON.stringify(event) + "\n").join(""),
            );
        }

        clock = newer;
        const journal = reopen(dir);
        expect(journal.recent()).toEqual(ordinary);
        expect(journal.state().recentJobFailures).toEqual(failures);
    });

    it("reads at most `restoreBytes` from the ends of the newest files, passing over a line that start cuts, a malformed or refused line, and a symlinked day file", () => {
        const root = tempDir();
        const dir = path.join(root, "diag");
        const events = path.join(dir, "events");
        mkdirSync(events, { recursive: true });
        const line = (durationMs: number) => `${JSON.stringify({ at: DAY_ONE, ...HTTP_LINE, durationMs })}\n`;
        writeFileSync(path.join(events, dayFile(DAY_ONE)), line(1) + line(2));
        const refused = `${JSON.stringify({ at: DAY_ONE, kind: "Private" })}\n`;
        const newer = [line(3), "not json\n", refused, line(4), line(5)].join("");
        writeFileSync(path.join(events, dayFile(DAY_ONE + DAY_MS)), newer);
        // The newest name is a symlink to events of its own: never read.
        const outside = path.join(root, "outside.jsonl");
        writeFileSync(outside, line(9));
        symlinkSync(outside, path.join(events, dayFile(DAY_ONE + 2 * DAY_MS)));
        const bytes = (text: string) => Buffer.byteLength(text);
        const restored = (restoreBytes?: number) =>
            reopen(dir, { restoreBytes })
                .recent()
                .map((event) => event.durationMs);

        expect(restored()).toEqual([1, 2, 3, 4, 5]);
        expect(restored(0)).toEqual([]);
        // A start right after a newline keeps that line; one inside a line passes it over.
        expect(restored(bytes(line(4) + line(5)))).toEqual([4, 5]);
        expect(restored(bytes(line(4) + line(5)) + 3)).toEqual([4, 5]);
        expect(restored(bytes(line(5)) + 1)).toEqual([5]);
        // What the newest file leaves of the budget is read from the end of the one before it.
        expect(restored(bytes(newer) + bytes(line(2)))).toEqual([2, 3, 4, 5]);
        expect(restored(bytes(newer) + bytes(line(2)) - 1)).toEqual([3, 4, 5]);
        expect(readFileSync(path.join(events, dayFile(DAY_ONE + DAY_MS)), "utf8")).toBe(newer);
        // A damaged line whose end is an event on its own: a whole read refuses it, so a cut read does too.
        const damaged = `garbage${line(6)}`;
        writeFileSync(path.join(events, dayFile(DAY_ONE + DAY_MS)), newer + damaged + line(7));
        expect(restored()).toEqual([1, 2, 3, 4, 5, 7]);
        expect(restored(bytes(line(6) + line(7)))).toEqual([7]);
        // What is appended after the size was taken is not read: the budget holds while a file grows.
        fsOverrides.fstatSync = () => {
            fsOverrides.fstatSync = null;
            writeFileSync(path.join(events, dayFile(DAY_ONE + DAY_MS)), line(8), { flag: "a" });
        };
        expect(restored(bytes(line(7)))).toEqual([7]);
        expect(restored(bytes(line(7)))).toEqual([8]);
        expect(warnings()).toEqual([]);
    });

    it("moves the previous process's `state.json` to `state.prev.json`, one generation kept: a symlink at `state.prev.json` is replaced, not followed; one at `state.json` is not moved; a directory in the way is a counted failure", async () => {
        const { root, dir, journal } = openJournal();
        journal.record(failure());
        await journal.finish();
        const first = readFileSync(path.join(dir, "state.json"), "utf8");

        const second = reopen(dir);
        expect(readFileSync(prev(dir), "utf8")).toBe(first);
        expect(existsSync(path.join(dir, "state.json"))).toBe(false);
        second.writeStateSync();
        expect(readState(dir).recentJobFailures).toEqual(JSON.parse(first).recentJobFailures);
        clock += 1000;
        await second.finish();
        const last = readFileSync(path.join(dir, "state.json"), "utf8");
        expect(last).not.toBe(first);

        const target = path.join(root, "target.json");
        writeFileSync(target, "keep");
        rmSync(prev(dir));
        symlinkSync(target, prev(dir));
        const third = reopen(dir);
        expect(readFileSync(target, "utf8")).toBe("keep");
        expect(lstatSync(prev(dir)).isSymbolicLink()).toBe(false);
        expect(readFileSync(prev(dir), "utf8")).toBe(last);
        expect(third.stats().writeFailures).toBe(0);
        await third.finish();

        rmSync(path.join(dir, "state.json"));
        symlinkSync(target, path.join(dir, "state.json"));
        const fourth = reopen(dir);
        expect(readFileSync(prev(dir), "utf8")).toBe(last);
        expect(lstatSync(path.join(dir, "state.json")).isSymbolicLink()).toBe(true);
        fourth.writeStateSync();
        expect(lstatSync(path.join(dir, "state.json")).isSymbolicLink()).toBe(false);
        expect(readFileSync(target, "utf8")).toBe("keep");
        expect(fourth.stats().writeFailures).toBe(0);
        await fourth.finish();

        rmSync(prev(dir));
        mkdirSync(prev(dir));
        const fifth = reopen(dir);
        expect(fifth.stats().writeFailures).toBe(1);
        expect(readState(dir)).toMatchObject({ version: 1 });
        expect(warnings()).toHaveLength(1);
    });
});

describe("state.json", () => {
    it("is built from explicit checked fields, each source on its own: a throwing source is null, a wrong value null, the version bounded", async () => {
        const { dir, journal } = openJournal({
            sources: {
                appVersion: () => "2.0.1-beta+3",
                appBuild: () => "2026.10.26 · a9fa6f8c5",
                settings: () => ({ requestHistoryContent: false, requestHistoryLimit: 250 }),
                history: () => ({ rows: 3, bytes: 4096 }),
                workers: () => ({ workers: 2, busy: 1, queued: 0, spawned: 5, terminated: 3, secret: "x" }),
                liveJobs: () => 1,
            },
        });
        journal.record(failure());
        journal.record(failure("aborted"));
        await journal.settled();
        await journal.writeState();
        const state = readState(dir);
        expect(state).toEqual({
            version: 1,
            writtenAt: new Date(DAY_ONE).toISOString(),
            app: { version: "2.0.1-beta+3", build: "2026.10.26 · a9fa6f8c5" },
            node: process.versions.node,
            platform: process.platform,
            arch: process.arch,
            startedAt: state.startedAt,
            uptimeSec: state.uptimeSec,
            settings: { requestHistoryContent: false, requestHistoryLimit: 250 },
            history: { rows: 3, bytes: 4096 },
            journal: { eventBytes: journal.stats().eventBytes, writeFailures: 0, dropped: 0 },
            // The copies in `shared/` (none yet; the folder is made by the first share).
            shared: { files: 0 },
            workers: { workers: 2, busy: 1, queued: 0, spawned: 5, terminated: 3 },
            jobs: { live: 1 },
            recentJobFailures: [{ at: DAY_ONE, kind: "job", phase: "error", jobId: ID, reason: "failed" }],
        });
        expect(typeof state.uptimeSec).toBe("number");
        expect(() => new Date(state.startedAt as string).toISOString()).not.toThrow();
        expect(JSON.stringify(state)).not.toContain("secret");
        expect(readdirSync(dir).sort()).toEqual(["events", "state.json"]);
        if (posix) {
            expect(mode(path.join(dir, "state.json"))).toBe(0o640);
        }

        const odd = openJournal({
            sources: {
                appVersion: () => "1.0 (Alice's build with a long free text in it)",
                appBuild: () => "a9fa6f8c5 (Alice's build)",
                settings: () => {
                    throw new Error("closed");
                },
                history: () => ({ rows: "3", bytes: -1 }),
                workers: () => ({ busy: 1.5 }),
                liveJobs: () => {
                    throw new Error("closed");
                },
            },
        });
        expect(odd.journal.state()).toMatchObject({
            app: { version: null, build: null },
            settings: null,
            history: { rows: null, bytes: null },
            workers: { workers: null, busy: null, queued: null, spawned: null, terminated: null },
            jobs: null,
        });
        const none = openJournal();
        expect(none.journal.state()).toMatchObject({
            app: { version: null, build: null },
            settings: null,
            history: null,
            workers: null,
            jobs: null,
            recentJobFailures: [],
        });
    });

    it("is replaced atomically: a temp file renamed over it, none left behind, a symlink at its path replaced and never followed, a directory there a counted failure", async () => {
        const { root, dir, journal } = openJournal();
        await journal.writeState();
        const first = readState(dir);
        clock += 1000;
        await journal.writeState();
        expect(readState(dir).writtenAt).not.toBe(first.writtenAt);
        expect(readdirSync(dir).sort()).toEqual(["events", "state.json"]);

        const target = path.join(root, "target.json");
        writeFileSync(target, "keep");
        rmSync(path.join(dir, "state.json"));
        symlinkSync(target, path.join(dir, "state.json"));
        await journal.writeState();
        expect(readFileSync(target, "utf8")).toBe("keep");
        expect(lstatSync(path.join(dir, "state.json")).isSymbolicLink()).toBe(false);
        expect(readState(dir)).toMatchObject({ version: 1 });
        expect(journal.stats().writeFailures).toBe(0);

        rmSync(path.join(dir, "state.json"));
        mkdirSync(path.join(dir, "state.json"));
        await expect(journal.writeState()).resolves.toBeUndefined();
        expect(journal.stats().writeFailures).toBe(1);
        expect(readdirSync(dir).sort()).toEqual(["events", "state.json"]);
        expect(readdirSync(path.join(dir, "state.json"))).toEqual([]);
        expect(warnings()).toHaveLength(1);
    });

    it("is written at most 5 s after the first error event (not postponed by later ones), every 10 minutes once started, and no more after close", async () => {
        vi.useFakeTimers({ now: DAY_ONE });
        const writer = createOrderedWriter();
        const { dir, journal } = openJournal({ writer });
        // A publication a timer queued, or a timer that must not have queued one.
        const landed = () => writer.settled("diagnostics:state");
        const written = () => (existsSync(path.join(dir, "state.json")) ? readState(dir).writtenAt : null);
        journal.record({ ...HTTP_LINE, status: 404 });
        journal.record(failure("aborted"));
        vi.advanceTimersByTime(10_000);
        await landed();
        expect(written()).toBeNull();

        journal.record(failure());
        vi.advanceTimersByTime(4_000);
        await landed();
        expect(written()).toBeNull();
        journal.record(failure());
        journal.record({ ...HTTP_LINE, status: 500 });
        clock += 5_000;
        vi.advanceTimersByTime(1_000);
        await landed();
        expect(written()).toBe(new Date(DAY_ONE + 5_000).toISOString());
        // A write made by the caller clears a pending one.
        journal.record({ kind: "request", requestId: ID, status: "error" });
        clock += 1_000;
        await journal.writeState();
        expect(written()).toBe(new Date(DAY_ONE + 6_000).toISOString());
        clock += 10_000;
        vi.advanceTimersByTime(10_000);
        await landed();
        expect(written()).toBe(new Date(DAY_ONE + 6_000).toISOString());

        journal.start();
        journal.start();
        clock += 10 * 60_000;
        vi.advanceTimersByTime(10 * 60_000);
        await landed();
        expect(written()).toBe(new Date(DAY_ONE + 16_000 + 10 * 60_000).toISOString());
        clock += 10 * 60_000;
        vi.advanceTimersByTime(10 * 60_000);
        await landed();
        expect(written()).toBe(new Date(DAY_ONE + 16_000 + 20 * 60_000).toISOString());

        journal.close();
        journal.close();
        journal.record({ kind: "runtime", origin: "dispose" });
        clock += 10 * 60_000;
        vi.advanceTimersByTime(20 * 60_000);
        await landed();
        expect(written()).toBe(new Date(DAY_ONE + 16_000 + 20 * 60_000).toISOString());
        journal.start();
        vi.advanceTimersByTime(20 * 60_000);
        await landed();
        expect(written()).toBe(new Date(DAY_ONE + 16_000 + 20 * 60_000).toISOString());
        // Closed, the journal still records and writes on demand (a fatal fault, the final state).
        expect(journal.recent().at(-1)).toMatchObject({ kind: "runtime", origin: "dispose" });
        await journal.writeState();
        expect(written()).toBe(new Date(DAY_ONE + 16_000 + 30 * 60_000).toISOString());
        expect(journal.stats().writeFailures).toBe(0);
    });

    it("never throws from a timer when the write fails: the failure is counted", async () => {
        vi.useFakeTimers({ now: DAY_ONE });
        const writer = createOrderedWriter();
        const { dir, journal } = openJournal({ writer });
        journal.start();
        rmSync(dir, { recursive: true });
        journal.record(failure());
        expect(() => vi.advanceTimersByTime(10 * 60_000)).not.toThrow();
        await journal.settled();
        await writer.settled("diagnostics:state");
        // The append failed, and so did the one publication the error event's timer and the interval
        // shared: the timers fire in one step, so the second finds the first still queued.
        expect(journal.stats().writeFailures).toBe(2);
        expect(warnings()).toHaveLength(1);
    });
});

function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

describe("queued journal writes", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }));

    it("appends a day's lines in order and finishes pruning that file before the next append", async () => {
        const writeEntered = deferred<void>();
        const releaseWrite = deferred<void>();
        const pruneEntered = deferred<void>();
        const releasePrune = deferred<void>();
        let appended = 0;
        let pruning = false;
        let pruneHeld = false;
        let crossedPrune = false;
        const fs: JournalFs = {
            ...promises,
            async lstat(file) {
                if (path.basename(file) === "events" && appended === 3 && !pruneHeld) {
                    pruning = true;
                    pruneHeld = true;
                    pruneEntered.resolve();
                    await releasePrune.promise;
                } else if (pruning) crossedPrune = true;
                return realFs.lstatSync(file);
            },
            async open(file, flags, mode) {
                const handle = await promises.open(file, flags, mode);
                const write = handle.write.bind(handle);
                if (file.endsWith(".jsonl"))
                    Object.assign(handle, {
                        write: async (buffer: Buffer, offset: number, length: number) => {
                            if (appended === 0) {
                                writeEntered.resolve();
                                await releaseWrite.promise;
                            }
                            const result = await write(buffer, offset, length);
                            appended++;
                            return result;
                        },
                    });
                return handle;
            },
        };
        const { events, journal } = openJournal({ fs, maxBytes: 200 });
        const file = path.join(events, dayFile(clock));
        for (const status of [500, 501, 502, 503]) journal.record({ ...HTTP_LINE, status });
        const settled = journal.settled();
        try {
            await writeEntered.promise;
            expect(readFileSync(file, "utf8")).toBe("");
            releaseWrite.resolve();
            await pruneEntered.promise;
            await vi.advanceTimersByTimeAsync(0);
            expect(crossedPrune).toBe(false);
            expect(lines(file).map((event) => event.status)).toEqual([500, 501, 502]);
            pruning = false;
            // The next append sees a fresh file after the over-cap day's deletion.
            releasePrune.resolve();
            await settled;
            expect(lines(file)).toEqual([{ at: DAY_ONE, ...HTTP_LINE, status: 503 }]);
            expect(journal.stats().eventBytes).toBe(statSync(file).size);
        } finally {
            releaseWrite.resolve();
            releasePrune.resolve();
            await settled;
        }
    });

    it("drops appends beyond the queued byte cap and publishes the count in state and a canonical report", async () => {
        const entered = deferred<void>();
        const release = deferred<void>();
        const fs: JournalFs = {
            ...promises,
            async open(file, flags, mode) {
                if (file.endsWith(".jsonl")) {
                    entered.resolve();
                    await release.promise;
                }
                return promises.open(file, flags, mode);
            },
        };
        const { dir, events, journal } = openJournal({ fs, maxQueuedBytes: 200, stateDelayMs: 5 });
        journal.record({ ...HTTP_LINE, status: 500 });
        await entered.promise;
        journal.record({ ...HTTP_LINE, status: 501 });
        journal.record({ ...HTTP_LINE, status: 502 });
        journal.record({ ...HTTP_LINE, status: 503 });
        try {
            expect(journal.state().journal.dropped).toBe(2);
            expect(journal.recent().map((event) => event.status)).toEqual([500, 501, 502, 503]);
            release.resolve();
            await journal.settled();
            await journal.writeState();
            expect(lines(path.join(events, dayFile(clock))).map((event) => event.status)).toEqual([500, 501]);
            expect(readState(dir)).toMatchObject({ journal: { dropped: 2 } });
            const report = reportOf(journal);
            expect(report).toContain('"dropped":2');
            expect(canonicalDiagnosticReport(report)).toBe(report);
        } finally {
            release.resolve();
            await journal.settled();
        }
    });

    it("completes a started state publication and collapses queued publications to the latest state", async () => {
        const entered = [deferred<void>(), deferred<void>()];
        const releases = [deferred<void>(), deferred<void>()];
        let publications = 0;
        let live = 1;
        const fs: JournalFs = {
            ...promises,
            async open(file, flags, mode) {
                const handle = await promises.open(file, flags, mode);
                if (path.basename(file).startsWith(".state-")) {
                    const index = publications++;
                    const sync = handle.sync.bind(handle);
                    Object.assign(handle, {
                        sync: async () => {
                            entered[index]?.resolve();
                            await releases[index]?.promise;
                            await sync();
                        },
                    });
                }
                return handle;
            },
        };
        const { dir, journal } = openJournal({ fs, sources: { liveJobs: () => live } });
        const first = journal.writeState();
        await entered[0].promise;
        live = 2;
        const second = journal.writeState();
        live = 3;
        const third = journal.writeState();
        try {
            releases[0].resolve();
            await first;
            await entered[1].promise;
            expect(readState(dir)).toMatchObject({ jobs: { live: 1 } });
            releases[1].resolve();
            await Promise.all([second, third]);
            expect(readState(dir)).toMatchObject({ jobs: { live: 3 } });
            expect(publications).toBe(2);
        } finally {
            releases.forEach((release) => release.resolve());
            await Promise.all([first, second, third]);
        }
    });

    it("tolerates EINVAL and EPERM when flushing a published state directory and counts other errors", async () => {
        for (const code of ["EINVAL", "EPERM", "EIO"]) {
            const fs: JournalFs = {
                ...promises,
                async open(file, flags, mode) {
                    const handle = await promises.open(file, flags, mode);
                    if (flags === "r")
                        Object.assign(handle, {
                            sync: async () => {
                                throw Object.assign(new Error(code), { code });
                            },
                        });
                    return handle;
                },
            };
            const { dir, journal } = openJournal({ fs });
            await journal.writeState();
            expect(readState(dir)).toMatchObject({ version: 1 });
            expect(journal.state().journal.writeFailures, code).toBe(code === "EIO" ? 1 : 0);
        }
    });

    it("takes over queued lines and publishes the fatal state without pruning or allowing an older publication to replace it", async () => {
        const appendEntered = deferred<void>();
        const appendRelease = deferred<void>();
        const stateEntered = deferred<void>();
        const stateRelease = deferred<void>();
        const writer = createOrderedWriter();
        let live = 1;
        const fs: JournalFs = {
            ...promises,
            async open(file, flags, mode) {
                if (file.endsWith(".jsonl")) {
                    appendEntered.resolve();
                    await appendRelease.promise;
                }
                const handle = await promises.open(file, flags, mode);
                if (path.basename(file).startsWith(".state-")) {
                    const sync = handle.sync.bind(handle);
                    Object.assign(handle, {
                        sync: async () => {
                            stateEntered.resolve();
                            await stateRelease.promise;
                            await sync();
                        },
                    });
                }
                return handle;
            },
        };
        const { dir, events, journal } = openJournal({ fs, writer, maxBytes: 80, sources: { liveJobs: () => live } });
        const publishing = journal.writeState();
        journal.record(boot);
        await Promise.all([appendEntered.promise, stateEntered.promise]);
        journal.record(failure());
        live = 0;
        const fatal: DiagnosticEventInput = { kind: "runtime", origin: "uncaughtException", name: "TypeError" };
        try {
            journal.recordFatal(fatal);
            const file = path.join(events, dayFile(clock));
            expect(lines(file)).toEqual([
                { at: clock, ...boot },
                { at: clock, ...failure() },
                { at: clock, ...fatal },
            ]);
            expect(readState(dir)).toMatchObject({
                jobs: { live: 0 },
                journal: { eventBytes: statSync(file).size, writeFailures: 0 },
            });
            const final = readFileSync(path.join(dir, "state.json"), "utf8");
            appendRelease.resolve();
            stateRelease.resolve();
            await publishing;
            await writer.settled("diagnostics:events");
            expect(readFileSync(path.join(dir, "state.json"), "utf8")).toBe(final);
            expect(lines(file).at(-1)).toEqual({ at: clock, ...fatal });
        } finally {
            appendRelease.resolve();
            stateRelease.resolve();
            await publishing;
            await writer.settled("diagnostics:events");
        }
    });

    it("prevents a submitted state rename from landing after the fatal publication", async () => {
        const renameEntered = deferred<void>();
        const releaseRename = deferred<void>();
        let live = 1;
        const fs = {
            ...promises,
            async rename(from: string, to: string) {
                renameEntered.resolve();
                await releaseRename.promise;
                await promises.rename(from, to);
            },
        };
        const { dir, journal } = openJournal({ fs, sources: { liveJobs: () => live } });
        const publishing = journal.writeState();
        // A synchronous publication has ended here. A submitted rename would still be in flight.
        await Promise.race([publishing, renameEntered.promise]);
        try {
            live = 0;
            journal.recordFatal({ kind: "runtime", origin: "uncaughtException", name: "TypeError" });
            const final = readFileSync(path.join(dir, "state.json"), "utf8");
            expect(JSON.parse(final)).toMatchObject({ jobs: { live: 0 } });
            releaseRename.resolve();
            await publishing;
            expect(readFileSync(path.join(dir, "state.json"), "utf8")).toBe(final);
        } finally {
            releaseRename.resolve();
            await publishing;
        }
    });

    it("never lets a failed append's deferred truncation erase a fatal event", async () => {
        const failed = deferred<void>();
        const release = deferred<void>();
        const writer = createOrderedWriter();
        const fs: JournalFs = {
            ...promises,
            async open(file, flags, mode) {
                const handle = await promises.open(file, flags, mode);
                if (!file.endsWith(".jsonl")) return handle;
                const write = handle.write.bind(handle);
                const stat = handle.stat.bind(handle);
                const truncate = handle.truncate.bind(handle);
                let writes = 0;
                let broken = false;
                return Object.assign(handle, {
                    write: async (buffer: Buffer, offset: number) => {
                        if (writes++ === 0) return write(buffer, offset, 8);
                        broken = true;
                        throw Object.assign(new Error("partial append"), { code: "EIO" });
                    },
                    // A queued truncate would still be outstanding when the fatal path takes over.
                    truncate: async (size: number) => {
                        failed.resolve();
                        await release.promise;
                        await truncate(size);
                    },
                    stat: async () => {
                        if (broken) {
                            failed.resolve();
                            await release.promise;
                        }
                        return stat();
                    },
                });
            },
        };
        const { events, journal } = openJournal({ fs, writer });
        journal.record(boot);
        await failed.promise;
        const fatal: DiagnosticEventInput = { kind: "runtime", origin: "uncaughtException", name: "TypeError" };
        try {
            journal.recordFatal(fatal);
            release.resolve();
            await writer.settled("diagnostics:events");
            expect(lines(path.join(events, dayFile(clock)))).toEqual([{ at: clock, ...fatal }]);
        } finally {
            release.resolve();
            await writer.settled("diagnostics:events");
        }
    });

    it("truncates its own synchronous partial append and keeps the next fatal line parseable", async () => {
        const { events, journal } = openJournal();
        journal.recordFatal(boot);
        const file = path.join(events, dayFile(clock));
        const before = readFileSync(file, "utf8");
        let writes = 0;
        fsOverrides.writeSync = (fd, buffer, offset, length) => {
            if (writes++ === 0) return realFs.writeSync(fd, buffer, offset, Math.min(8, length));
            throw Object.assign(new Error("short synchronous append"), { code: "EIO" });
        };
        try {
            journal.record(HTTP_LINE);
        } finally {
            fsOverrides.writeSync = null;
        }
        expect(readFileSync(file, "utf8")).toBe(before);
        const fatal: DiagnosticEventInput = { kind: "runtime", origin: "uncaughtException", name: "TypeError" };
        journal.recordFatal(fatal);
        expect(lines(file)).toEqual([
            { at: clock, ...boot },
            { at: clock, ...fatal },
        ]);
        expect(journal.state().journal.writeFailures).toBe(1);
    });

    it("drains before the final state and takes over a stalled queue at the drain deadline without losing lines", async () => {
        for (const stalled of [false, true]) {
            const appendEntered = deferred<void>();
            const appendRelease = deferred<void>();
            const stateEntered = deferred<void>();
            const stateRelease = deferred<void>();
            const writer = createOrderedWriter();
            let live = 1;
            const fs: JournalFs = {
                ...promises,
                async open(file, flags, mode) {
                    if (file.endsWith(".jsonl")) {
                        appendEntered.resolve();
                        await appendRelease.promise;
                    }
                    const handle = await promises.open(file, flags, mode);
                    if (path.basename(file).startsWith(".state-")) {
                        const sync = handle.sync.bind(handle);
                        Object.assign(handle, {
                            sync: async () => {
                                stateEntered.resolve();
                                await stateRelease.promise;
                                await sync();
                            },
                        });
                    }
                    return handle;
                },
            };
            const { dir, events, journal } = openJournal({
                fs,
                writer,
                drainDeadlineMs: 25,
                sources: { liveJobs: () => live },
            });
            const publishing = journal.writeState();
            journal.record(boot);
            await Promise.all([appendEntered.promise, stateEntered.promise]);
            journal.record({ kind: "lifecycle", phase: "shutdown" });
            live = 0;
            let finished = false;
            const finishing = journal.finish().then(() => {
                finished = true;
            });
            try {
                await vi.advanceTimersByTimeAsync(24);
                expect(finished).toBe(false);
                if (stalled) {
                    await vi.advanceTimersByTimeAsync(1);
                    expect(finished).toBe(true);
                } else {
                    appendRelease.resolve();
                    await journal.settled();
                    expect(finished).toBe(false);
                    stateRelease.resolve();
                }
                await finishing;
                const file = path.join(events, dayFile(clock));
                expect(lines(file)).toEqual([
                    { at: clock, ...boot },
                    { at: clock, kind: "lifecycle", phase: "shutdown" },
                ]);
                expect(readState(dir)).toMatchObject({
                    jobs: { live: 0 },
                    journal: { eventBytes: statSync(file).size, writeFailures: 0 },
                });
                const final = readFileSync(path.join(dir, "state.json"), "utf8");
                appendRelease.resolve();
                stateRelease.resolve();
                await publishing;
                await writer.settled("diagnostics:events");
                expect(readFileSync(path.join(dir, "state.json"), "utf8")).toBe(final);
            } finally {
                appendRelease.resolve();
                stateRelease.resolve();
                await publishing;
                await finishing;
                await writer.settled("diagnostics:events");
            }
        }
    });
});

it("varies the diagnostics response on Accept-Encoding and preserves no-store", async ({ onTestFinished }) => {
    const client = await createResourceTestClient();
    onTestFinished(client.close);
    const response = await client.request("/api/diagnostics");
    expect(response.status).toBe(200);
    expect(response.headers.get("vary")).toContain("Accept-Encoding");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ events: expect.any(Array), state: expect.any(Object) });
});
