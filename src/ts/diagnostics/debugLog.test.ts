// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Debug output stays silent unless this browser's switch is on; the switch is read once from
// localStorage and kept, and setting it writes storage for later page loads.

const KEY = "risu-debug-log";

async function load() {
    vi.resetModules();
    return import("./debugLog");
}

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
    localStorage.clear();
    log = vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
});

describe("debugLog", () => {
    it("prints nothing while the switch is absent", async () => {
        const { debugLog, isDebugLogEnabled } = await load();
        debugLog("request body", { prompt: "secret prompt" });
        expect(isDebugLogEnabled()).toBe(false);
        expect(log).not.toHaveBeenCalled();
    });

    it("prints when the stored switch is on at first use", async () => {
        localStorage.setItem(KEY, "1");
        const { debugLog } = await load();
        debugLog("request body", 1);
        expect(log).toHaveBeenCalledExactlyOnceWith("request body", 1);
    });

    it("treats any stored value other than 1 as off", async () => {
        localStorage.setItem(KEY, "true");
        const { debugLog } = await load();
        debugLog("x");
        expect(log).not.toHaveBeenCalled();
    });

    it("applies a change at once and keeps it for the next page load", async () => {
        const first = await load();
        first.setDebugLogEnabled(true);
        first.debugLog("on");
        expect(log).toHaveBeenCalledExactlyOnceWith("on");
        expect(localStorage.getItem(KEY)).toBe("1");

        first.setDebugLogEnabled(false);
        first.debugLog("off");
        expect(log).toHaveBeenCalledOnce();
        expect(localStorage.getItem(KEY)).toBeNull();
    });

    it("stays off and does not throw when storage is unavailable", async () => {
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new Error("SecurityError");
        });
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("SecurityError");
        });
        const { debugLog, setDebugLogEnabled } = await load();
        debugLog("x");
        expect(log).not.toHaveBeenCalled();
        expect(() => setDebugLogEnabled(true)).not.toThrow();
        debugLog("page only");
        expect(log).toHaveBeenCalledExactlyOnceWith("page only");
    });
});
