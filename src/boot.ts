import { startBrowserLog } from "./ts/diagnostics/browserLog";
import { startDiagnosticsCollector } from "./ts/diagnostics/collector";
import { startTrafficMeter } from "./ts/diagnostics/trafficMeter";

/**
 * The app's entry on the self-host server (`src/main.ts`): the diagnostics collector, the opt-in
 * browser log, and the opt-in traffic meter start first, before the app's modules are even loaded, so a
 * failure, console output, or a transfer while they load or start is recorded too; then the app starts
 * (`startApp.ts`).
 */
export async function boot() {
    startDiagnosticsCollector();
    startBrowserLog();
    startTrafficMeter();
    const { startApp } = await import("./startApp");
    startApp();
}
