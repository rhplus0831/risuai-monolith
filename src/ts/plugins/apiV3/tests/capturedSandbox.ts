import { afterEach, vi } from "vitest";
import type { ModuleMockOverrides } from "../../../tests/mockOverrides";
import type { SandboxHost } from "../factory";

/** Capture the API installed for the latest guest while leaving instance ownership to the real loader. */
export function createCapturedSandbox<Api>(captured: { api: Api | null }) {
    return {
        hostCallSignal: () => undefined,
        SandboxHost: class implements Pick<SandboxHost, "startup" | "run" | "terminate" | "isIdle"> {
            readonly startup = Promise.resolve("ready" as const);
            private iframe?: HTMLIFrameElement;
            constructor(api: Api) {
                captured.api = api;
            }
            run(iframe: HTMLIFrameElement) {
                this.iframe = iframe;
                return () => this.terminate();
            }
            isIdle() {
                return true;
            }
            terminate() {
                this.iframe?.remove();
            }
        },
    } satisfies ModuleMockOverrides<typeof import("../factory")>;
}

/** Unload main and chat guests, including their providers and listeners, before the next case. */
export function unloadGuestsAfterEach(load: typeof import("../v3.svelte").loadV3Plugins) {
    afterEach(async () => {
        // Even a synchronous unload schedules a one-second fallback timer.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            await load([]);
        } finally {
            vi.useRealTimers();
        }
    });
}
