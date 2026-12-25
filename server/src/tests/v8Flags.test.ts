// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runNode } from "./plainNode.ts";

const MAIN = path.resolve(import.meta.dirname, "../main.ts");
/** `(module (import "m" "f" (func)) (func (export "run") (call 0)) (export "f" (func 0)))` */
const IMPORT_CALL = "AGFzbQEAAAABBAFgAAACBwEBbQFmAAADAgEABwsCA3J1bgABAWYAAAoGAQQAEAAL";

let rootDir: string;
beforeEach(() => {
    rootDir = mkdtempSync(path.join(os.tmpdir(), "risu-v8-flags-"));
    // The server under test must not use the caller's folders and settings.
    for (const key of Object.keys(process.env)) {
        if (/^(RISU_(?!REPORT_)|TRUST_PROXY$)/i.test(key)) vi.stubEnv(key, undefined);
    }
});
afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(rootDir, { recursive: true, force: true });
});

it("is the first import of main.ts, so that nothing runs before the V8 options are set", () => {
    expect(readFileSync(MAIN, "utf8").match(/^import .*/m)?.[0]).toMatch(/^import "\.\/v8Flags\.ts";/);
});

it.skipIf(!process.versions.v8.startsWith("13."))(
    "has set the V8 options for the main thread and for workers once main.ts is loaded, before any use of WebAssembly",
    { tags: ["slow"], timeout: 60_000 },
    async (context) => {
        // Asks V8 for a collection of WebAssembly code: the trace prints a line, unless the collection is
        // switched off. Then prints whether an import that was called once has its compiled wrapper.
        const probe = `{
    new Function("%WasmTriggerCodeGC();")();
    const module = new WebAssembly.Module(Buffer.from("${IMPORT_CALL}", "base64"));
    const { run, f } = new WebAssembly.Instance(module, { m: { f() {} } }).exports;
    run();
    const compiled = !new Function("f", "return %HasUnoptimizedWasmToJSWrapper(f);")(f);
    process.getBuiltinModule("node:fs").writeSync(1, "compiled at the first call: " + compiled + "\\n");
}`;
        const script = path.join(rootDir, "probe.mjs");
        writeFileSync(
            script,
            `import { stripTypeScriptTypes, syncBuiltinESMExports } from "node:module";
import v8 from "node:v8";
import { Worker } from "node:worker_threads";
${probe}
// Without WebAssembly until an option is set, whatever compiles it earlier fails and shows its file.
// Only Node's own type stripper has to be ready before.
stripTypeScriptTypes("");
const { setFlagsFromString } = v8;
const webAssembly = globalThis.WebAssembly;
globalThis.WebAssembly = undefined;
v8.setFlagsFromString = (option) => {
    setFlagsFromString(option);
    globalThis.WebAssembly = webAssembly;
};
syncBuiltinESMExports();
await import(${JSON.stringify(pathToFileURL(MAIN).href)});
${probe}
await new Promise((resolve, reject) => {
    new Worker(${JSON.stringify(probe)}, { eval: true }).once("error", reject).once("exit", resolve);
});
process.exit();
`,
        );
        const result = await runNode(["--allow-natives-syntax", "--trace-wasm-code-gc", script], rootDir, context, {
            extraEnv: { PORT: "0", RISU_HOST: "127.0.0.1", RISU_SAVE_DIR: path.join(rootDir, "save") },
        });
        expect(result.code, result.stderr).toBe(0);
        // The first probe runs before main.ts and shows what V8 does by itself.
        expect(result.stdout.match(/explicitly requested/g)).toEqual(["explicitly requested"]);
        expect(result.stdout.match(/(?<=at the first call: )\w+/g)).toEqual(["false", "true", "true"]);
    },
);
