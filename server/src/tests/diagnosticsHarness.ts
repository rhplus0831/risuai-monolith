import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import type { DiagnosticEvent, DiagnosticEventInput } from "../../../shared/diagnostics.ts";
import { buildDiagnosticReport } from "../../../shared/diagnosticsReport.ts";
import { createDiagnosticsJournal } from "../diagnostics/journal.ts";
import type { ResourceTestClient } from "./testSupport.ts";

/** Let signing and admission finish before shutdown, then deliver a valid body to the waiting handler. */
export async function shutdownDuringBodyRead(
    server: ResourceTestClient,
    text: string,
    send: (body: ReadableStream<Uint8Array>) => Promise<Response>,
) {
    let reading!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => (reading = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    const pending = send(
        new ReadableStream<Uint8Array>(
            {
                async pull(controller) {
                    reading();
                    await released;
                    controller.enqueue(new TextEncoder().encode(text));
                    controller.close();
                },
            },
            { highWaterMark: 0 },
        ),
    );
    try {
        const early = await Promise.race([entered, pending]);
        if (early) throw new Error(`Request ended before its body was read (HTTP ${early.status})`);
        server.context.beginShutdown();
    } finally {
        release();
    }
    return pending;
}

export const posix = process.platform !== "win32";
export const ID = "0f6c2b1e-9a7d-4c3e-8b21-5d4e6f7a8b9c";
export const WARNING = "[Diagnostics] Could not write the diagnostics folder:";
/** 2026-01-15T12:00:00Z; the tests move it by whole days. */
export const DAY_ONE = Date.UTC(2026, 0, 15, 12);
export const dayFile = (at: number) => `${new Date(at).toISOString().slice(0, 10)}.jsonl`;

export function createDiagnosticsHarness(now: () => number, resetOverrides: () => void) {
    const cleanups: (() => Promise<void> | void)[] = [];
    beforeEach(() => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(console, "log").mockImplementation(() => {});
    });
    afterEach(async () => {
        resetOverrides();
        vi.useRealTimers();
        for (const cleanup of cleanups.splice(0).reverse()) {
            await cleanup();
        }
        vi.restoreAllMocks();
    });

    function tempDir(prefix = "risu-diagnostics-") {
        const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
        cleanups.push(() => {
            // A folder a test made unwritable is made writable again, so it can be removed.
            for (const entry of [dir, ...walk(dir)]) {
                try {
                    chmodSync(entry, 0o700);
                } catch {}
            }
            rmSync(dir, { recursive: true, force: true });
        });
        return dir;
    }
    function walk(dir: string): string[] {
        const out: string[] = [];
        try {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    out.push(full, ...walk(full));
                }
            }
        } catch {}
        return out;
    }

    /**
     * A journal in `<temp>/diag` with the test clock; `sources` and the sizes as given. It is finished
     * before the folder goes, so nothing queued outlives it (here and for the journals tests open directly).
     */
    function openJournal(options: Partial<Parameters<typeof createDiagnosticsJournal>[0]> = {}) {
        const root = tempDir();
        const dir = options.dir ?? path.join(root, "diag");
        const journal = createDiagnosticsJournal({ now, ...options, dir });
        cleanups.push(() => journal.finish());
        return { root, dir, events: path.join(dir, "events"), journal };
    }

    /** The journal's warnings: `[Diagnostics] Could not write…` with the code only. */
    const warnings = (): unknown[][] =>
        (vi.mocked(console.warn).mock.calls as unknown[][]).filter((call) =>
            String(call[0]).startsWith("[Diagnostics]"),
        );

    return { cleanups, tempDir, openJournal, warnings };
}

export const lines = (file: string): DiagnosticEvent[] =>
    readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as DiagnosticEvent);
export const readState = (dir: string) =>
    JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8")) as Record<string, unknown>;
export const mode = (file: string) => statSync(file).mode & 0o777;
export const sizes = (events: string) =>
    readdirSync(events)
        .sort()
        .map((name) => [name, statSync(path.join(events, name)).size] as const);
export const boot: DiagnosticEventInput = { kind: "lifecycle", phase: "boot" };

export const reportInput = (server: unknown) => ({
    meta: {
        version: "2026.8.250",
        browser: "Chrome",
        os: "Linux",
        online: true,
        viewport: { width: 1280, height: 720 },
        exportedAt: DAY_ONE,
    },
    server: server as { state: unknown; events: unknown } | null,
    browser: [{ at: DAY_ONE - 1000, kind: "page", phase: "boot" }] as unknown[],
});
/** The report of a journal's own state and ring: what the panel would build from `GET /api/diagnostics`. */
export const reportOf = (journal: ReturnType<typeof createDiagnosticsJournal>) =>
    buildDiagnosticReport(reportInput({ state: journal.state(), events: journal.recent() }));
