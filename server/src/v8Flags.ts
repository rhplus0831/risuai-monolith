import { setFlagsFromString } from "node:v8";

/**
 * V8 options for the whole process. `main.ts` imports this module first, so they hold for every way
 * to start the server and for every worker thread.
 *
 * In Node 24 (V8 13) all threads share the compiled wrappers through which WebAssembly calls
 * JavaScript, and V8's collection of unused WebAssembly code can free one twice when another thread
 * looks it up at that moment: the whole process dies ("Check failed: jit_page.has_value()", "end >
 * addr"). `--no-wasm-code-gc` switches the collection off, and `--wasm-wrapper-tiering-budget=1`
 * compiles a wrapper at its first call, so that the script workers that stay use them all and new
 * ones share them; otherwise new workers would keep adding copies that nothing frees. This module can
 * go once `package.json` requires Node 25: worker threads that drop and call the same few hundred
 * imports in a loop killed Node 24.21.0 and 24.24.0 within seconds, but not 25.0.0, 26.0.0 or 26.15.1.
 */
// Only for V8 13, because V8 prints an error for an option that it does not know.
if (process.versions.v8.startsWith("13.")) {
    setFlagsFromString("--no-wasm-code-gc");
    setFlagsFromString("--wasm-wrapper-tiering-budget=1");
}
