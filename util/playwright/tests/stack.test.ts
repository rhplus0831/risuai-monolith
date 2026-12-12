// @vitest-environment node
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { startStack } from "../stack.mjs";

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

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    spawn.mockReset();
});

it("returns the Vite spawn failure after stopping the server and removing its store", async () => {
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
            onTestFinished(() => rm(workDir, { recursive: true, force: true }));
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
