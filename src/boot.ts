import { startBrowserLog } from "./ts/diagnostics/browserLog";
import { startDiagnosticsCollector } from "./ts/diagnostics/collector";

/**
 * The app's entry on the self-host server (`src/main.ts`): the diagnostics collector and the opt-in
 * browser log start first, before the app's modules are even loaded, so a failure or console output
 * while they load or start is recorded too; then the app starts (`startApp.ts`).
 */
export async function boot() {
    startDiagnosticsCollector();
    startBrowserLog();
    const { startApp } = await import("./startApp");
    startApp();
}
