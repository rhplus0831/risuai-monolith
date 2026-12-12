import version from "../version.json";
import { BOOT_RESOURCE_KINDS } from "../shared/resources.ts";
import { recordClientEvent } from "./ts/diagnostics/collector";
import { indexedDbBootCacheStore, loadBootSnapshot } from "./ts/storage/bootCache";
import { readWithDeadline } from "./ts/storage/readDeadline";
import { readBoot, readKinds } from "./ts/storage/resourceClient";
import { ensureAuth } from "./ts/storage/serverAuth";

const BOOT_READ_DEADLINE_MS = 120_000;

/**
 * Start the snapshot read independently of App and its stores. Both reads request the same
 * record kinds and chat summaries, leaving chat bodies and version snapshots on demand.
 * The cache key uses the upstream compatibility version shared with database.svelte.ts's appVer.
 */
export function boot(beforePrompt?: () => Promise<void>) {
    async function read<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
        // Sign-in has independent network bounds. A password prompt may stay open indefinitely.
        await ensureAuth(beforePrompt);
        return readWithDeadline(BOOT_READ_DEADLINE_MS, "The boot read timed out", request);
    }

    return loadBootSnapshot({
        store: indexedDbBootCacheStore(version.version),
        appVer: version.version,
        readBoot: (request) => read((signal) => readBoot(request, { signal })),
        readKinds: () => read((signal) => readKinds(BOOT_RESOURCE_KINDS, { chatSummaries: true, signal })),
        report: recordClientEvent,
    });
}
