/**
 * Debug console output: developer traces (request bodies, provider responses, parsed intermediate
 * values) that would otherwise print on every run. They often hold prompt, reply, or file text, so they
 * stay silent unless this browser turns them on (Settings → Advanced → Developer & diagnostics,
 * `BrowserLogPanel.svelte`). The switch is this browser's `localStorage`, not a synchronized setting, so
 * turning it on for one device leaves the others quiet.
 *
 * - `console.warn` and `console.error` are not routed through here: failures keep printing so a user
 *   can report them.
 * - When the browser log (`browserLog.ts`) is also on, it records these lines like any other console
 *   output.
 * - The switch is read once, on first use, and kept in memory; `setDebugLogEnabled` updates both.
 *   Without storage the change holds for this page only. Nothing here throws.
 */

/** The `localStorage` key of the switch; "1" is on. */
export const DEBUG_LOG_ENABLED_KEY = "risu-debug-log";

let enabled: boolean | null = null;

function readSwitch(): boolean {
    try {
        return globalThis.localStorage?.getItem(DEBUG_LOG_ENABLED_KEY) === "1";
    } catch {
        return false;
    }
}

/** Whether debug output prints on this page. */
export function isDebugLogEnabled(): boolean {
    enabled ??= readSwitch();
    return enabled;
}

/** Turns debug output on or off, now and for later page loads. */
export function setDebugLogEnabled(on: boolean): void {
    enabled = on;
    try {
        if (on) {
            globalThis.localStorage?.setItem(DEBUG_LOG_ENABLED_KEY, "1");
        } else {
            globalThis.localStorage?.removeItem(DEBUG_LOG_ENABLED_KEY);
        }
    } catch {}
}

/** `console.log` when debug output is on; nothing otherwise. */
export function debugLog(...args: unknown[]): void {
    if (isDebugLogEnabled()) {
        console.log(...args);
    }
}
