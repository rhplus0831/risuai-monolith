import type { vi } from "vitest";
import type { GenerationHooks } from "../../../../shared/jobs.ts";
import type { ModuleMockOverrides } from "../../tests/mockOverrides";

/** Fresh dependency handles and hoisted mock factories for one generation transport test file. */
export function createGenerationJobsTransportMocks(mock: typeof vi) {
    const stubs = {
        /** Pending `getNodeServerProxyAuth` calls, settled by the test. */
        auth: [] as { resolve: (token: string) => void; reject: (error: unknown) => void }[],
        fetch: mock.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
        applyServerGeneration: mock.fn(() => true),
        /** `applyServerGenerationChunk`: false when the chat module lacks the delta's base text. */
        applyServerGenerationChunk: mock.fn<(...args: unknown[]) => boolean>(() => true),
        endServerJob: mock.fn(),
        applyHydration: mock.fn<typeof import("../../storage/resourceSync.svelte").applyHydration>(() => true),
        applyWindowHydration: mock.fn<typeof import("../../storage/resourceSync.svelte").applyWindowHydration>(
            () => "applied",
        ),
        applyPatchHydration: mock.fn<typeof import("../../storage/resourceSync.svelte").applyPatchHydration>(
            () => "applied",
        ),
        /** `flushResources`: the recovery's save of the local work that kept a job chat copy out. */
        flushResources: mock.fn<typeof import("../../storage/resourceSync.svelte").flushResources>(async () => ({
            discarded: [],
            refused: [],
        })),
        /** `isChatStale` and `chatHydrationHold`: what the recovery reads of the chat module. */
        isChatStale: mock.fn<() => boolean>(() => false),
        chatHydrationHold: mock.fn<() => "none" | "saving" | "held">(() => "none"),
        registeredHooks: mock.fn<() => Promise<GenerationHooks>>(),
        handleChannelEvent: mock.fn(),
        rememberHydration: mock.fn(),
        rememberJobStreaming: mock.fn(),
        endJobChannel: mock.fn(),
        changeToPreset: mock.fn(),
        /** `recordClientEvent`: the job link's diagnostics. */
        record: mock.fn<(input: unknown) => void>(),
        /** `meterSocketFrame`: the traffic meter's tap on the job socket. */
        meterFrame: mock.fn<(...args: unknown[]) => void>(),
    };

    return {
        stubs,
        serverAuth: async () =>
            (await import("../../storage/tests/serverAuthMock")).createServerAuthMock({
                authFetch: (path: string, init?: RequestInit) => stubs.fetch(path, init),
                getNodeServerProxyAuth: () =>
                    new Promise<string>((resolve, reject) => {
                        stubs.auth.push({ resolve, reject });
                    }),
            }),
        alert: async () => (await import("../../tests/alertMock")).createAlertMock(),
        chatStore: async () =>
            (await import("../../storage/tests/chatStoreMock")).createChatStoreMock({
                applyServerGeneration: stubs.applyServerGeneration,
                applyServerGenerationChunk: stubs.applyServerGenerationChunk,
                endServerJob: stubs.endServerJob,
                isChatStale: stubs.isChatStale,
                chatHydrationHold: stubs.chatHydrationHold,
            }),
        resourceSync: async () =>
            (await import("../../tests/bootMocks")).createBootMock("resourceSync", {
                applyHydration: stubs.applyHydration,
                applyPatchHydration: stubs.applyPatchHydration,
                applyWindowHydration: stubs.applyWindowHydration,
                flushResources: stubs.flushResources,
            }),
        jobChannel: () =>
            ({
                registeredHooks: stubs.registeredHooks,
                handleChannelEvent: stubs.handleChannelEvent,
                rememberHydration: stubs.rememberHydration,
                rememberJobStreaming: stubs.rememberJobStreaming,
                endJobChannel: stubs.endJobChannel,
            }) satisfies ModuleMockOverrides<typeof import("../jobChannel")>,
        presets: () =>
            ({
                changeToPreset: stubs.changeToPreset,
            }) satisfies ModuleMockOverrides<typeof import("../../storage/presets.svelte")>,
        collector: async () =>
            (await import("../../diagnostics/tests/collectorMock")).createCollectorMock({
                recordClientEvent: (input: unknown) => stubs.record(input),
            }),
        trafficMeter: async () =>
            (await import("../../diagnostics/tests/trafficMeterMock")).createTrafficMeterMock({
                meterSocketFrame: (...args: unknown[]) => stubs.meterFrame(...args),
            }),
    };
}

export type GenerationJobsTransportStubs = ReturnType<typeof createGenerationJobsTransportMocks>["stubs"];
