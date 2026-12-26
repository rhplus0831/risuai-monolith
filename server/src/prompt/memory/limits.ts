/** The service's caps and times. Tests shrink them. */
export type MemoryTaskLimits = {
    /** Tasks whose work has not settled, server-wide (also after their terminal). */
    maxRunning: number;
    /** Chats with a queued input. */
    maxPendingChats: number;
    /** The estimated bytes of every retained input (running, queued, and each chat's idle latest one). */
    maxRetainedBytes: number;
    /** One task's lifetime from its start; past it the task fails and writes nothing more. */
    taskDeadlineMs: number;
    /** How long a recording waits for its optional chapter. */
    chapterStepMs: number;
    /** Time to reserve before the task deadline when starting a chapter. */
    chapterStepMarginMs: number;
    /** How long a terminal status stays reported (`status`, `snapshot`). */
    terminalRetentionMs: number;
    /** How long `drain` waits for unsettled work. */
    drainWaitMs: number;
    /**
     * The writer windows one Structured Memory task runs. A long older chat must not spend one call per
     * turn in one task without a cost preview; the next hand-off continues it.
     */
    maxWriterWindows: number;
};

/**
 * The production caps; `createMemoryTasks` merges a test's `limits` over them. Structured Memory
 * planning outside the service (the gap question in `server/src/prompt/assemble.ts`,
 * `structured/rebuild.ts`, `structured/recordJob.ts`) reads `maxWriterWindows` from here.
 */
export const MEMORY_TASK_LIMITS: Readonly<MemoryTaskLimits> = {
    maxRunning: 4,
    maxPendingChats: 32,
    maxRetainedBytes: 64 * 1024 * 1024,
    taskDeadlineMs: 30 * 60_000,
    chapterStepMs: 120_000,
    chapterStepMarginMs: 60_000,
    terminalRetentionMs: 10 * 60_000,
    drainWaitMs: 5000,
    maxWriterWindows: 8,
};
