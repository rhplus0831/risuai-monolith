import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RisuPlugin } from "src/ts/plugins/plugins.svelte";

const mocks = vi.hoisted(() => ({
    callSignal: undefined as AbortSignal | undefined,
    requestChatDataMain: vi.fn<typeof import("src/ts/process/request/request").requestChatDataMain>(),
}));

vi.mock("./factory", () => ({
    hostCallSignal: () => mocks.callSignal,
    SandboxHost: class {},
}));

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("./permissionStore", async () =>
    (await import("./tests/permissionStoreMock")).createPermissionStoreMock({
        hasPermissionGrant: () => true,
        getLastGrantTime: () => Date.now(),
        recordPermissionGrants: vi.fn(async () => undefined),
    }),
);
vi.mock("src/ts/process/request/request", async (importOriginal) => {
    const actual = await importOriginal<typeof import("src/ts/process/request/request")>();
    return {
        ...actual,
        requestChatDataMain: mocks.requestChatDataMain,
    };
});

import { createPluginInstanceRecord, makeRisuaiAPIV3, runInstanceUnloadCallbacks } from "./v3.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";

function createApi(name = "abort-plugin") {
    const plugin: RisuPlugin = {
        name,
        script: `// ${name}`,
        version: "3.0",
        enabled: true,
        arguments: {},
        realArg: {},
        customLink: [],
        argMeta: {},
    };
    const record = createPluginInstanceRecord();
    const api = makeRisuaiAPIV3(document.createElement("iframe"), plugin, plugin, record);
    return { api, record };
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.callSignal = undefined;
    mocks.requestChatDataMain.mockResolvedValue({ type: "success", result: "ok" });
    installFlatDatabase({ characters: [], plugins: [] });
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("Plugin V3 runLLMModel abortSignal", () => {
    it("forwards options.abortSignal and hostCallSignal to requestChatDataMain and rejects invalid signals", async () => {
        const { api } = createApi("abort-forward");

        await expect(
            api.runLLMModel({
                mode: "model",
                messages: [{ role: "user", content: "hi" }],
                abortSignal: {} as AbortSignal,
            }),
        ).rejects.toThrow(TypeError);
        expect(mocks.requestChatDataMain).not.toHaveBeenCalled();

        const guestController = new AbortController();
        const hostController = new AbortController();
        mocks.callSignal = hostController.signal;

        await api.runLLMModel({
            mode: "model",
            messages: [{ role: "user", content: "hi" }],
            abortSignal: guestController.signal,
        });
        const guestForwarded = mocks.requestChatDataMain.mock.calls[0][2]!;
        expect(guestForwarded.aborted).toBe(false);
        guestController.abort("guest-stop");
        expect(guestForwarded.aborted).toBe(true);
        expect(guestForwarded.reason).toBe("guest-stop");

        await api.runLLMModel({
            mode: "model",
            messages: [{ role: "user", content: "hi" }],
        });
        const hostForwarded = mocks.requestChatDataMain.mock.calls[1][2]!;
        expect(hostForwarded.aborted).toBe(false);
        hostController.abort("host-terminate");
        expect(hostForwarded.aborted).toBe(true);
        expect(hostForwarded.reason).toBe("host-terminate");
    });

    it("aborts an in-flight runLLMModel immediately when unload begins, before onUnload settles", async () => {
        const { api, record } = createApi("abort-unload");
        let releaseUnload!: () => void;
        let seenSignal!: AbortSignal;
        let resolveRequest!: (value: { type: "fail"; result: string }) => void;

        api.onUnload(
            () =>
                new Promise<void>((resolve) => {
                    releaseUnload = resolve;
                }),
        );
        mocks.requestChatDataMain.mockImplementationOnce(async (_arg, _mode, signal) => {
            seenSignal = signal!;
            return new Promise((resolve) => {
                resolveRequest = resolve;
            });
        });

        const pending = api.runLLMModel({ mode: "model", messages: [{ role: "user", content: "hi" }] });
        await vi.waitFor(() => expect(seenSignal).toBeDefined());
        expect(seenSignal.aborted).toBe(false);

        const unloadDone = runInstanceUnloadCallbacks(record);
        // Aborted synchronously when unload starts, without waiting for onUnload to resolve.
        expect(seenSignal.aborted).toBe(true);
        resolveRequest({ type: "fail", result: "Aborted" });
        await expect(pending).resolves.toEqual({ type: "fail", result: "Aborted" });
        releaseUnload();
        await unloadDone;
    });

    it("forwards aborts without AbortSignal.any (Safari < 17.4 fallback)", async () => {
        const originalAny = AbortSignal.any;
        Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true });
        try {
            const { api } = createApi("abort-fallback");
            const guestController = new AbortController();
            let seenSignal!: AbortSignal;
            let releaseRequest!: () => void;
            mocks.requestChatDataMain.mockImplementationOnce(async (_arg, _mode, signal) => {
                seenSignal = signal!;
                await new Promise<void>((resolve) => {
                    releaseRequest = resolve;
                });
                return { type: "fail", result: "Aborted" };
            });

            const pending = api.runLLMModel({
                mode: "model",
                messages: [{ role: "user", content: "hi" }],
                abortSignal: guestController.signal,
            });
            await vi.waitFor(() => expect(seenSignal).toBeDefined());
            guestController.abort("fallback-stop");
            expect(seenSignal.aborted).toBe(true);
            expect(seenSignal.reason).toBe("fallback-stop");
            releaseRequest();
            await expect(pending).resolves.toEqual({ type: "fail", result: "Aborted" });
        } finally {
            Object.defineProperty(AbortSignal, "any", { value: originalAny, configurable: true });
        }
    });
});
