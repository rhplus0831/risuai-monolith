/**
 * The server's console verbosity, from `RISU_LOG_LEVEL` (`error`, `warn`, `info`, `debug`; unset or
 * blank is `info`, any case). `main.ts` applies it once at start by silencing the console methods
 * below the level, so every call site keeps its plain `console.*` call:
 *
 * - `error`: only `console.error`.
 * - `warn`: adds `console.warn`.
 * - `info` (default): adds `console.log` and `console.info`: startup, shutdown, and failures.
 * - `debug`: adds `console.debug`: per-request and per-connection lines (each page load's client
 *   address, failed JWT checks on authenticated requests, socket protocol, `TaskRateLimiter`
 *   queue waits) and the `v2ConsoleLog` trigger effect, which can print chat text.
 *
 * Only the process entry applies it; tests and workers keep the console as it is. The diagnostics
 * journal (`server/src/diagnostics/`) is separate and records whatever the level.
 */

export const LOG_LEVELS = ["error", "warn", "info", "debug"] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

/** The console methods each level adds on top of the levels before it. */
const LEVEL_METHODS: Record<LogLevel, readonly ("error" | "warn" | "log" | "info" | "debug")[]> = {
    error: ["error"],
    warn: ["warn"],
    info: ["log", "info"],
    debug: ["debug"],
};

/** `RISU_LOG_LEVEL`, trimmed and lowercased; anything but the four names throws with the variable's name. */
export function parseLogLevel(raw: string | undefined): LogLevel {
    const value = raw?.trim().toLowerCase();
    if (!value) {
        return "info";
    }
    if ((LOG_LEVELS as readonly string[]).includes(value)) {
        return value as LogLevel;
    }
    throw new Error(`Invalid RISU_LOG_LEVEL: ${raw} (expected ${LOG_LEVELS.join(", ")})`);
}

/** Replaces the methods above `level` on `target` with no-ops. */
export function applyLogLevel(level: LogLevel, target: Pick<Console, "error" | "warn" | "log" | "info" | "debug">) {
    const quiet = () => {};
    for (const name of LOG_LEVELS.slice(LOG_LEVELS.indexOf(level) + 1)) {
        for (const method of LEVEL_METHODS[name]) {
            target[method] = quiet;
        }
    }
}
