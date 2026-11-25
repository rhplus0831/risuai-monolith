import type { ChatRef } from "../storage/chatStore.svelte";

/**
 * The seam through which a job's creator (`src/ts/process/serverCommands.ts`) reaches the plugin
 * chat instances of `apiV3/v3.svelte.ts` without importing that module, which imports the
 * generation process and with it the creator. `v3.svelte.ts` registers its implementation when it
 * loads; until then, and in a page that loads no plugin, nothing is wanted, bound or released, and
 * every function here returns at once.
 */

/** The chat instances one job creation asked for (`ensureJobChatInstances`). */
export type JobChatInstances = {
    /**
     * Settles when the instances are ready or no longer coming: at the latest when the wait limit
     * passed or the creation's signal aborted. Absent when there is nothing to wait for, so the
     * caller does not yield. Never rejects.
     */
    readonly wait?: Promise<void>;
    /**
     * Records the job's hook bindings from the instances that are ready and alive at this call.
     * True when this call recorded any; false when none qualifies or the job already has bindings.
     */
    bind(jobId: string): boolean;
};

export type JobChatInstanceSource = {
    /** Whether a job creation now would start or reuse any chat instance. Reads only. */
    wanted(): boolean;
    /** Starts or reuses the instances of `chatRef` before returning; see `JobChatInstances`. */
    ensure(chatRef: ChatRef, signal?: AbortSignal): JobChatInstances;
    /** Drops what `JobChatInstances.bind` recorded for the job; nothing for a job without bindings. */
    release(jobId: string): void;
};

let source: JobChatInstanceSource | null = null;

/** Installs the implementation; `apiV3/v3.svelte.ts` calls it once at module load. */
export function provideJobChatInstances(provided: JobChatInstanceSource) {
    source = provided;
}

/**
 * Whether a job creation should ask for chat instances at all. False keeps the creation on the
 * path it has without them, with no extra read and no await.
 */
export function jobChatInstancesWanted(): boolean {
    return source?.wanted() ?? false;
}

const none: JobChatInstances = { bind: () => false };

/** The chat instances for a job this tab is about to create for `chatRef`; synchronous up to the returned `wait`. */
export function ensureJobChatInstances(chatRef: ChatRef, signal?: AbortSignal): JobChatInstances {
    return source?.ensure(chatRef, signal) ?? none;
}

/** Ends the job's bindings, once: a job that has none (never bound, or released already) is left alone. */
export function releaseJobChatInstances(jobId: string) {
    source?.release(jobId);
}
