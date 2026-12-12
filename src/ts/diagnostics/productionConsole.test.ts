// @vitest-environment node
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { IDBFactory } from "fake-indexeddb";
import { build } from "vite";
import { expect, it } from "vitest";

it("retains masked app diagnostics and opt-in debug output through the production build", async () => {
    // Use the real Vite pipeline and recorder, but stand in for the plugin host and a dependency
    // to exercise their different output policies without building the entire UI.
    const entry = resolve("src/consoleProbe.ts");
    const fixtures = new Map([
        [
            entry,
            `import { debugLog, setDebugLogEnabled } from "/src/ts/diagnostics/debugLog.ts";
             import { startBrowserLog, setBrowserLogEnabled, readBrowserLog } from "/src/ts/diagnostics/browserLog.ts";
             import { log } from "probe-host";
             import "probe-dependency";
             import "probe-vendor";
             globalThis.result = (async () => {
                 startBrowserLog();
                 console.log("unrequested");
                 console.error("chunk failed");
                 setBrowserLogEnabled(true);
                 debugLog("off");
                 setDebugLogEnabled(true);
                 debugLog("on", { token: "example", data: 3 });
                 setDebugLogEnabled(false);
                 debugLog("off again");
                 log("ready");
                 console.warn("request /route?key=example");
                 setBrowserLogEnabled(false);
                 return readBrowserLog();
             })();`,
        ],
        [resolve("src/ts/plugins/apiV3/v3.svelte.ts"), 'export const log = msg => console.log("plugin", msg);'],
        [resolve("src/ts/rpack/probe.js"), 'console.warn("vendored library");'],
        [resolve("node_modules/probe/index.js"), 'console.warn("library"); console.log("library");'],
    ]);
    const output = await build({
        configFile: resolve("vite.config.ts"),
        logLevel: "silent",
        plugins: [
            {
                name: "probe-modules",
                enforce: "pre",
                resolveId(id) {
                    if (id === entry) return entry;
                    if (id === "probe-host") return resolve("src/ts/plugins/apiV3/v3.svelte.ts");
                    if (id === "probe-vendor") return resolve("src/ts/rpack/probe.js");
                    if (id === "probe-dependency") return resolve("node_modules/probe/index.js");
                },
                load(id) {
                    return fixtures.get(id);
                },
            },
        ],
        build: { write: false, lib: { entry, formats: ["iife"], name: "probe" } },
    });
    const result = Array.isArray(output) ? output[0] : output;
    if (!("output" in result)) throw new Error("Expected an in-memory client build");
    const lines: unknown[][] = [];
    const method =
        (level: string) =>
        (...args: unknown[]) =>
            lines.push([level, ...args]);
    const context = {
        console: { log: method("log"), warn: method("warn"), error: method("error") },
        indexedDB: new IDBFactory(),
        setTimeout,
        clearTimeout,
        result: undefined as Promise<{ level: string; text: string }[]> | undefined,
    };
    runInNewContext(result.output[0].code, context);
    const rows = await context.result;
    const recorded = [
        ["log", "on {token: [redacted], data: 3}"],
        ["log", "plugin ready"],
        ["warn", "request /route?key=[redacted]"],
    ];
    expect(lines).toEqual([["error", "chunk failed"], ...recorded]);
    expect(rows?.map(({ level, text }) => [level, text])).toEqual(recorded);
});
