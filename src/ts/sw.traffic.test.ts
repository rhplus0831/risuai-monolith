// @vitest-environment node

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

// The worker's traffic report (`public/sw.js`): its own fetches' Resource Timing entries, posted to one
// controlled window as `risu-traffic` with only the URL and sizes; nothing without a window or an entry;
// a worker without `PerformanceObserver` still loads.
const origin = "https://installed.example:8443";
const source = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");

type Observed = { callback: (list: { getEntries: () => unknown[] }) => void; options: unknown[] };

function worker(windows: { postMessage: ReturnType<typeof vi.fn> }[], withObserver = true) {
    const observers: Observed[] = [];
    const matchAll = vi.fn(async (_options?: unknown) => windows);
    const listeners = new Map<string, (event: unknown) => void>();
    runInNewContext(source, {
        self: {
            location: { origin },
            clients: { matchAll },
            addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
        },
        URL,
        ...(withObserver
            ? {
                  PerformanceObserver: class {
                      private readonly record: Observed;
                      constructor(callback: Observed["callback"]) {
                          this.record = { callback, options: [] };
                          observers.push(this.record);
                      }
                      observe(options: unknown) {
                          this.record.options.push(options);
                      }
                  },
              }
            : {}),
    });
    return { observers, matchAll, listeners };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("the worker's traffic report", () => {
    it("skips timing reads and window lookups while the meter is off and resumes when enabled", async () => {
        const window = { postMessage: vi.fn() };
        const { observers, matchAll, listeners } = worker([window]);
        const update = (enabled: boolean) =>
            listeners.get("message")!({
                origin,
                source: { type: "window" },
                data: { type: "risu-traffic-meter", enabled },
            });
        const getEntries = vi.fn(() => [{ name: `${origin}/api/asset/6162`, transferSize: 30 }]);
        update(false);
        for (let i = 0; i < 3; i++) observers[0].callback({ getEntries });
        await settle();
        expect.soft(getEntries).not.toHaveBeenCalled();
        expect.soft(matchAll).not.toHaveBeenCalled();
        expect.soft(window.postMessage).not.toHaveBeenCalled();

        update(true);
        observers[0].callback({ getEntries });
        await settle();
        expect(window.postMessage).toHaveBeenCalledOnce();
    });

    it("posts each of its fetches' sizes to one controlled window", async () => {
        const first = { postMessage: vi.fn() };
        const second = { postMessage: vi.fn() };
        const { observers, matchAll } = worker([first, second]);
        expect(observers).toHaveLength(1);
        expect(observers[0].options).toEqual([{ type: "resource" }]);
        observers[0].callback({
            getEntries: () => [
                {
                    name: `${origin}/api/asset/6162?w=256`,
                    transferSize: 4300,
                    decodedBodySize: 4000,
                    encodedBodySize: 4000,
                    initiatorType: "fetch",
                    serverTiming: [{ name: "secret" }],
                },
                { name: `${origin}/api/asset/6163`, transferSize: 0, decodedBodySize: 900 },
            ],
        });
        await settle();
        expect(matchAll).toHaveBeenCalledWith({ type: "window" });
        expect(JSON.parse(JSON.stringify(first.postMessage.mock.calls))).toEqual([
            [
                {
                    type: "risu-traffic",
                    entries: [
                        { name: `${origin}/api/asset/6162?w=256`, transferSize: 4300, decodedBodySize: 4000 },
                        { name: `${origin}/api/asset/6163`, transferSize: 0, decodedBodySize: 900 },
                    ],
                },
            ],
        ]);
        expect(second.postMessage).not.toHaveBeenCalled();
    });

    it("posts nothing without an entry or without a window, and survives a failed window lookup", async () => {
        const window = { postMessage: vi.fn() };
        const withWindow = worker([window]);
        withWindow.observers[0].callback({ getEntries: () => [] });
        await settle();
        expect(withWindow.matchAll).not.toHaveBeenCalled();
        const alone = worker([]);
        alone.observers[0].callback({ getEntries: () => [{ name: `${origin}/api/read`, transferSize: 5 }] });
        await settle();
        expect(alone.matchAll).toHaveBeenCalledTimes(1);
        const failing = worker([window]);
        failing.matchAll.mockRejectedValueOnce(new Error("no clients"));
        failing.observers[0].callback({ getEntries: () => [{ name: `${origin}/api/read`, transferSize: 5 }] });
        await settle();
        expect(window.postMessage).not.toHaveBeenCalled();
    });

    it("still installs its handlers where the worker has no PerformanceObserver", () => {
        const { observers, listeners } = worker([], false);
        expect(observers).toEqual([]);
        expect(listeners.has("fetch")).toBe(true);
    });
});
