import { spawn } from "node:child_process";
import type { TestContext } from "vitest";

/** Run a plain Node child and drain both pipes before its fixtures can be removed. */
export async function runNode(
    args: string[],
    cwd: string,
    context: Pick<TestContext, "signal" | "onTestFinished">,
    options: { extraEnv?: Record<string, string>; timeoutMs?: number } = {},
) {
    const env = { ...process.env, ...options.extraEnv };
    delete env.NODE_OPTIONS;
    const child = spawn(process.execPath, args, {
        cwd,
        env,
        signal: context.signal,
        timeout: options.timeoutMs,
        killSignal: "SIGKILL",
        stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));

    // Spawn errors and cancellations can precede close. Vitest can also start cleanup while the
    // test is still awaiting this child, so register the same close barrier for that path.
    let failure: Error | undefined;
    child.once("error", (error) => (failure = error));
    const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
    context.onTestFinished(async () => {
        await closed;
    });
    const code = await closed;
    if (failure) throw failure;
    return { code, stdout, stderr, timedOut: child.killed };
}
