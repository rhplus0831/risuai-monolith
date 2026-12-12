// @vitest-environment node
/** @module-tag slow */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// The process hook `main.ts` installs, in a fresh plain `node` process (Vitest's own
// `uncaughtException` and `unhandledRejection` listeners would change what reaches the monitor). An
// `uncaughtExceptionMonitor` bound to the journal hands the fault (its origin and class name, never
// its message) to `recordFatal`, which appends it and publishes `state.json` synchronously before Node
// ends the process as it would without the monitor: an uncaught exception and, with no
// `unhandledRejection` listener in the process, an unhandled rejection too, both with exit code 1.

const diagnosticModule = (name: string) =>
    JSON.stringify(pathToFileURL(path.resolve(import.meta.dirname, "../diagnostics", name)).href);
const roots: string[] = [];
// Wait for all concurrent child processes before removing their separate journals.
afterAll(() => {
    for (const root of roots.splice(0)) {
        rmSync(root, { recursive: true, force: true });
    }
});

/** A plain Node script that installs the server's monitor and then faults in `mode`. */
function writeScript(root: string): string {
    const script = path.join(root, "crash.mjs");
    writeFileSync(
        script,
        `
import { createDiagnosticsJournal } from ${diagnosticModule("journal.ts")};
import { installFatalDiagnostics } from ${diagnosticModule("log.ts")};
import fs from "node:fs/promises";
const [dir, mode] = process.argv.slice(2);
const appendEntered = Promise.withResolvers();
const stateEntered = Promise.withResolvers();
const forever = new Promise(() => {});
const journal = createDiagnosticsJournal({ dir, ...(mode === "stalled" ? {
    maxBytes: 80,
    fs: { ...fs, async open(file, flags, permissions) {
        if (file.endsWith(".jsonl")) { appendEntered.resolve(); await forever; }
        const handle = await fs.open(file, flags, permissions);
        return Object.assign(handle, { sync: async () => { stateEntered.resolve(); await forever; } });
    } },
} : {}) });
journal.start();
installFatalDiagnostics(journal);
if (mode === "stalled") {
    void journal.writeState();
    journal.record({ kind: "lifecycle", phase: "boot" });
    await Promise.all([appendEntered.promise, stateEntered.promise]);
    journal.record({ kind: "lifecycle", phase: "shutdown" });
    queueMicrotask(() => { throw new TypeError("the secret message"); });
} else if (mode === "throw") {
    setImmediate(() => {
        throw new TypeError("the secret message");
    });
} else {
    Promise.reject(new RangeError("the secret rejection"));
}
`,
    );
    return script;
}

/** Runs the script with plain `node` (no flags, no `NODE_OPTIONS`): the default rejection mode. */
async function crash(mode: "throw" | "reject" | "stalled") {
    const root = mkdtempSync(path.join(os.tmpdir(), "risu-diagnostics-crash-"));
    roots.push(root);
    const dir = path.join(root, "diag");
    const child = spawn(process.execPath, [writeScript(root), dir, mode], {
        cwd: root,
        env: { HOME: root, USERPROFILE: root, TMPDIR: root, TMP: root, TEMP: root },
        stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const [code] = await once(child, "close");
    const folder = path.join(dir, "events");
    const text = readdirSync(folder)
        .sort()
        .map((day) => readFileSync(path.join(folder, day), "utf8"))
        .join("");
    if (!text) throw new Error(`No fatal diagnostic after ${mode} (exit ${code}): ${stderr}`);
    const events = text
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    const state = JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8")) as Record<string, unknown>;
    return { code, stderr, text, events, state };
}

describe.concurrent("a fatal fault in a plain Node process", () => {
    it("records an uncaught exception and writes the state before the process exits with 1, the crash output unchanged", async ({
        expect,
    }) => {
        const { code, stderr, text, events, state } = await crash("throw");
        expect(code).toBe(1);
        expect(stderr).toContain("TypeError: the secret message");
        expect(events).toEqual([
            { at: expect.any(Number), kind: "runtime", origin: "uncaughtException", name: "TypeError", stack: [] },
        ]);
        expect(text).not.toContain("secret");
        expect(state).toMatchObject({ version: 1, node: process.versions.node, journal: { writeFailures: 0 } });
        expect(JSON.stringify(state)).not.toContain("secret");
    });

    it("records an unhandled rejection (origin `unhandledRejection`) the same way: no listener suppresses Node's default", async ({
        expect,
    }) => {
        const { code, stderr, text, events, state } = await crash("reject");
        expect(code).toBe(1);
        expect(stderr).toContain("RangeError: the secret rejection");
        expect(events).toEqual([
            { at: expect.any(Number), kind: "runtime", origin: "unhandledRejection", name: "RangeError", stack: [] },
        ]);
        expect(text).not.toContain("secret");
        expect(state).toMatchObject({ version: 1, journal: { writeFailures: 0 } });
    });
});

it("leaves queued lines, the fault, and final state on disk when the asynchronous writer cannot finish", async () => {
    const { code, stderr, text, events, state } = await crash("stalled");
    expect(code).toBe(1);
    expect(stderr).toContain("TypeError: the secret message");
    expect(events).toEqual([
        { at: expect.any(Number), kind: "lifecycle", phase: "boot" },
        { at: expect.any(Number), kind: "lifecycle", phase: "shutdown" },
        { at: expect.any(Number), kind: "runtime", origin: "uncaughtException", name: "TypeError", stack: [] },
    ]);
    expect(state).toMatchObject({ journal: { eventBytes: Buffer.byteLength(text), writeFailures: 0, dropped: 0 } });
});
