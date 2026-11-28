import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAlertQueue, type AlertQueue } from "./alertQueue";

// The alert helpers' entries in the opt-in browser log (`src/ts/diagnostics/browserLog.ts`): a toast
// records its text, an error alert the text it shows with the error's stack; a suppressed error ("{}")
// records no error-alert entry (its `console.error` is still logged, and the console wrapper records
// that). The real module over the real alert queue, with the log's recorder replaced.

const { alertStore, recordBrowserLog } = vi.hoisted(() => ({
    alertStore: { current: null as unknown as AlertQueue },
    recordBrowserLog: vi.fn(),
}));

vi.mock("./stores.svelte", async () =>
    (await import("src/ts/tests/storesMock")).createStoresMock({
        alertStore: new Proxy({} as AlertQueue, { get: (_target, key) => Reflect.get(alertStore.current, key) }),
    }),
);
vi.mock("./storage/database.svelte", () => ({ getDatabase: () => ({}) }));
vi.mock("../lang", () => ({ language: { errors: {} } }));
vi.mock("./diagnostics/browserLog", () => ({ recordBrowserLog }));

import { alertError, alertToast } from "./alert";

beforeEach(() => {
    alertStore.current = createAlertQueue({ type: "none", msg: "" }, { gapMs: 0 });
    recordBrowserLog.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe("browser log entries of alerts", () => {
    it("records a toast's text", () => {
        alertToast("Copied");
        expect(recordBrowserLog).toHaveBeenCalledExactlyOnceWith("toast", "info", ["Copied"]);
    });

    it("records an error alert's shown text with the error's stack", () => {
        const error = new Error("  Request failed  ");
        error.stack = "Error: Request failed\n    at send (app.js:1:2)";
        alertError(error);
        expect(recordBrowserLog).toHaveBeenCalledExactlyOnceWith("error", "error", [
            "Request failed\nError: Request failed\n    at send (app.js:1:2)",
        ]);
    });

    it("records an error alert given as text", () => {
        alertError("Plain failure", { log: false });
        expect(recordBrowserLog).toHaveBeenCalledExactlyOnceWith("error", "error", ["Plain failure"]);
    });

    it("records no error-alert entry for a suppressed error", () => {
        alertError("{}");
        expect(recordBrowserLog).not.toHaveBeenCalled();
    });
});
