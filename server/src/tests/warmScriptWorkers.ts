import type { ScriptWorkerPool } from "../scripts/workerPool.ts";
import { UNHURRIED_SCRIPT_WORKERS } from "./unhurriedLimits.ts";

/** Submit together so each probe occupies a separate slot before any worker can reply. */
export async function warmScriptWorkers(pool: ScriptWorkerPool, count = 1): Promise<void> {
    const probes = Array.from({ length: count }, () =>
        pool.regex(
            { op: "test", pattern: "a", flags: "", input: "a" },
            { deadlineMs: UNHURRIED_SCRIPT_WORKERS.regexDeadlineMs },
        ),
    );
    for (const result of await Promise.all(probes)) {
        if ("error" in result) throw new Error(result.error);
    }
}
