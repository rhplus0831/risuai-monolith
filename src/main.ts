import "./ts/polyfill";
// APIs beyond Vite's browser baseline used by drafts, memory views, PDF.js, Monaco and memory run queries.
import "core-js/modules/es.array.to-reversed";
import "core-js/modules/es.array.to-sorted";
import "core-js/modules/es.promise.try";
import "core-js/modules/es.promise.with-resolvers";
import "core-js/modules/es.symbol.dispose";
import "core-js/modules/web.url-search-params.size";
import { mount } from "svelte";
import { isNodeServer } from "./ts/platform";
import NodeServerRequired from "./lib/Others/NodeServerRequired.svelte";
import { startBrowserLog } from "./ts/diagnostics/browserLog";
import { startDiagnosticsCollector } from "./ts/diagnostics/collector";
import { startTrafficMeter } from "./ts/diagnostics/trafficMeter";
import type { BootSnapshot } from "./ts/storage/bootCache";

/**
 * The client entry (`index.html`). Keep `./ts/polyfill` first and the required core-js modules next so
 * `safeStructuredClone`, `Buffer` and the browser polyfills are in place before the app graph loads.
 * A failed chunk load (`vite:preloadError`) alerts the user to refresh.
 *
 * On the self-host server start diagnostics before loading either the app or its boot data. Keep both dynamic
 * imports behind `isNodeServer`. Static hosting only mounts `NodeServerRequired` and removes `#preloading`.
 */

window.addEventListener("vite:preloadError", (event) => {
    console.error("Chunk load error detected:", event);
    alert("The server has been updated or the network connection has been lost. Please refresh the page.");
});

if (isNodeServer) {
    startDiagnosticsCollector();
    startBrowserLog();
    startTrafficMeter();

    // Only a password prompt waits for mount. startApp starts installation without awaiting the
    // snapshot. Observe early failures here until loadData can show its safe-boot error.
    let snapshot: Promise<BootSnapshot> | undefined = import("./boot").then(({ boot }) => boot(() => mounted));
    void snapshot.catch(() => {});
    const mounted: Promise<void> = import("./startApp")
        .then(({ startApp }) => startApp(snapshot!))
        .finally(() => {
            // A stylesheet preload listener can keep the import callback alive. Once installation
            // owns the read (or the import failed), let the original boot records be collected.
            snapshot = undefined;
        });
} else {
    mount(NodeServerRequired, {
        target: document.getElementById("app"),
    });
    document.getElementById("preloading").remove();
}
