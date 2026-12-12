import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Test the real server gate and the lightweight data entry. Starting the app and reading
// storage are the boundaries. Neither side should have to wait for the other's result.
const { order, read, start } = vi.hoisted(() => ({
    order: [] as string[],
    read: vi.fn(),
    start: vi.fn(),
}));

vi.mock("./ts/diagnostics/collector", async () => {
    order.push("collector module");
    return (await import("./ts/diagnostics/tests/collectorMock")).createCollectorMock({
        startDiagnosticsCollector: () => order.push("collector start"),
    });
});
vi.mock("./ts/diagnostics/browserLog", () => ({ startBrowserLog: () => order.push("log start") }));
vi.mock("./ts/diagnostics/trafficMeter", () => ({ startTrafficMeter: () => order.push("meter start") }));
vi.mock("./ts/storage/bootCache", () => {
    order.push("data module");
    return { indexedDbBootCacheStore: vi.fn(), loadBootSnapshot: read };
});
vi.mock("./startApp", () => {
    order.push("startApp module");
    return { startApp: start };
});
vi.mock("./ts/alert", () => {
    throw new Error("Boot data must not import the UI");
});

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    order.length = 0;
    vi.stubGlobal("__NODE__", true);
});

afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe("boot", () => {
    it("starts recorders before loading either branch and mounts while the snapshot is pending", async () => {
        let finish!: () => void;
        const pending = new Promise<void>((resolve) => {
            finish = resolve;
        });
        // Neither branch has finished when we check the call counts.
        start.mockReturnValueOnce(pending);
        read.mockReturnValueOnce(pending);
        await import("./main");
        await vi.dynamicImportSettled();
        expect(order.slice(0, 4)).toEqual(["collector module", "collector start", "log start", "meter start"]);
        expect(order.slice(4).sort()).toEqual(["data module", "startApp module"]);
        expect(read).toHaveBeenCalledOnce();
        expect(start).toHaveBeenCalledExactlyOnceWith(expect.any(Promise));
        finish();
        await start.mock.calls[0][0];
    });

    it("requests the app module independently of the boot module", async () => {
        vi.doMock("./boot", () => ({ boot: () => new Promise<never>(() => {}) }));
        try {
            await import("./main");
            await vi.dynamicImportSettled();
            expect(start).toHaveBeenCalledOnce();
        } finally {
            vi.doUnmock("./boot");
        }
    });

    it("loads neither branch and starts no recorder on a static page", async () => {
        vi.stubGlobal("__NODE__", false);
        document.body.innerHTML = '<div id="preloading"></div><div id="app"></div>';
        await import("./main");
        await vi.dynamicImportSettled();
        expect(order).not.toContain("collector start");
        expect(order).not.toContain("startApp module");
        expect(order).not.toContain("data module");
        expect(document.querySelector("#app h1")).not.toBeNull();
        expect(document.getElementById("preloading")).toBeNull();
    });
});
