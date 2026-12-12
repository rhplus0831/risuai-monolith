// @vitest-environment node
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { readListenConfig } from "../../../server/src/listenConfig.ts";
import { startMeasurementServer, startStack } from "../stack.mjs";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => ({
    ...(await importOriginal<typeof import("node:child_process")>()),
    spawn,
}));

function child(error?: Error) {
    const process = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exitCode: null as number | null,
        signalCode: null as string | null,
        kill(signal: string) {
            this.signalCode = signal;
            this.emit("exit", null, signal);
            this.emit("close", null, signal);
        },
    });
    queueMicrotask(() => {
        if (error) {
            process.exitCode = -2;
            process.emit("error", error);
            // A failed spawn emits close without an exit event.
            process.emit("close", -2, null);
        } else {
            process.emit("spawn");
        }
    });
    return process;
}

async function temporaryRoot() {
    const root = await mkdtemp(path.join(tmpdir(), "risu-stack-test-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    for (const key of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(key, root);
    return root;
}

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    spawn.mockReset();
});

it("returns the Vite spawn failure after stopping the server and removing its store", async () => {
    await temporaryRoot();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const answered = Promise.withResolvers<void>();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        answered.resolve();
        return new Response();
    });
    const missing = new Error("spawn vite ENOENT");
    let server: ReturnType<typeof child>;
    let workDir: string;
    spawn
        .mockImplementationOnce((_command, _args, options) => {
            workDir = options.cwd;
            return (server = child());
        })
        .mockImplementationOnce(() => child(missing));

    const startup = expect(startStack()).rejects.toBe(missing);
    await answered.promise;
    await vi.runAllTimersAsync();
    await startup;
    expect(server.signalCode).toBe("SIGTERM");
    expect(existsSync(workDir)).toBe(false);
});

it("waits for its production listener and temporary store before contacting a responsive port", async () => {
    const dist = path.join(await temporaryRoot(), "build");
    await mkdir(dist);
    await writeFile(path.join(dist, "index.html"), "test build");
    vi.stubEnv("RISU_DIST", path.relative(process.cwd(), dist));
    vi.stubEnv("RISU_SAVE_DIR", dist);
    // Windows preserves spelling on enumeration but looks up child environment variables without regard to case.
    vi.stubEnv("risu_diagnostics_dir", dist);
    vi.stubEnv("Risu_Diagnostics_Max_Bytes", "invalid");
    vi.stubEnv("RISU_AGENT_DEV_AUTH_BYPASS", "1");
    vi.stubEnv("PORT", "6407");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const http = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    const spawned = Promise.withResolvers<{ server: ReturnType<typeof child>; cwd: string; env: NodeJS.ProcessEnv }>();
    spawn.mockImplementationOnce((_command, _args, { cwd, env }) => {
        const server = child();
        spawned.resolve({ server, cwd, env });
        return server;
    });

    const startup = startMeasurementServer(6263);
    const { server, cwd, env } = await spawned.promise;
    const childEnv = Object.fromEntries(Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]));
    const listen = readListenConfig(childEnv, cwd);
    expect(listen.authBypass).toBe(false);
    expect(path.dirname(listen.savePath)).toBe(cwd);
    expect(childEnv.RISU_DIAGNOSTICS_DIR).toBeUndefined();
    expect(childEnv.RISU_DIAGNOSTICS_MAX_BYTES).toBeUndefined();
    expect(await readFile(path.join(cwd, "dist/index.html"), "utf8")).toBe("test build");
    server.stdout.write("[Server] http://127.0.0.1:6407/\n[Server] Stor");
    await vi.advanceTimersToNextTimerAsync();
    expect(http).not.toHaveBeenCalled();

    server.stdout.write(`age: ${listen.savePath}\n`);
    await vi.runAllTimersAsync();
    const measurement = await startup;
    expect(measurement.baseURL).toBe("http://127.0.0.1:6407");
    expect(http).toHaveBeenCalledTimes(1);
    await measurement.stop();
    expect(server.signalCode).toBe("SIGTERM");
    expect(existsSync(cwd)).toBe(false);
});
