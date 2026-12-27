import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeModelProfile } from "../../../../../shared/presets.ts";
import { LLMFlags, LLMFormat, LLMProvider, LLMTokenizer } from "src/ts/model/types";
import { customV3ProviderMetaStore } from "src/ts/plugins/apiV3/providerMeta";
import { pluginHooks } from "src/ts/plugins/pluginHooks";
import { activeModelPreset, settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";

const mocks = vi.hoisted(() => ({
    runTransformers: vi.fn<typeof import("../../transformers").runTransformers>(),
    applyChatTemplate: vi.fn<typeof import("../../templates/chatTemplate").applyChatTemplate>(),
}));

vi.mock("../../transformers", () => ({ runTransformers: mocks.runTransformers }));
vi.mock("../../templates/chatTemplate", () => ({ applyChatTemplate: mocks.applyChatTemplate }));

import { requestChatDataMain } from "../request";

const provider = vi.fn<NonNullable<ReturnType<typeof pluginHooks.providers.get>>>();

function installModel(id: string, format: LLMFormat) {
    customV3ProviderMetaStore.length = 0;
    if (format === LLMFormat.Plugin) {
        customV3ProviderMetaStore.push({
            id,
            name: "TestProvider",
            shortName: "TestProvider",
            fullName: "TestProvider",
            internalID: id,
            provider: LLMProvider.AsIs,
            format: LLMFormat.Plugin,
            flags: [LLMFlags.hasFullSystemPrompt],
            parameters: [],
            tokenizer: LLMTokenizer.Unknown,
        });
    }
    installFlatDatabase({
        aiModel: id,
        requestRetrys: 2,
        maxResponse: 128,
        temperature: 80,
        useStreaming: false,
    });
    settings.modelProfiles = [normalizeModelProfile({ id: "p-main", name: "Main", modelId: id })];
    activeModelPreset.mainSlot = { profileId: "p-main" };
}

beforeEach(() => {
    vi.clearAllMocks();
    pluginHooks.providers.clear();
    pluginHooks.providers.set("TestProvider", provider);
    customV3ProviderMetaStore.length = 0;
    mocks.applyChatTemplate.mockResolvedValue("formatted prompt");
});

afterEach(() => {
    customV3ProviderMetaStore.length = 0;
    pluginHooks.providers.clear();
});

describe("tab dispatcher abortSignal", () => {
    it("skips pre-aborted WebLLM generation and prevents late success when aborted during inference", async () => {
        installModel("hf:::test/local-model", LLMFormat.WebLLM);

        const preAborted = new AbortController();
        preAborted.abort("stop-before-start");
        const early = await requestChatDataMain(
            { formated: [{ role: "user", content: "hi" }], bias: {} },
            "model",
            preAborted.signal,
        );
        expect(early).toMatchObject({ type: "fail", noRetry: true, noFallback: true, result: "Aborted" });
        expect(mocks.runTransformers).not.toHaveBeenCalled();

        const controller = new AbortController();
        let resolveLate!: (value: { generated_text: string }) => void;
        mocks.runTransformers.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveLate = resolve;
                }),
        );

        const pending = requestChatDataMain(
            { formated: [{ role: "user", content: "hi" }], bias: {} },
            "model",
            controller.signal,
        );
        await vi.waitFor(() => expect(resolveLate).toBeDefined());
        expect(mocks.runTransformers).toHaveBeenCalledWith(
            "formatted prompt",
            "test/local-model",
            expect.anything(),
            "wasm",
            controller.signal,
        );

        controller.abort("unload");
        resolveLate({ generated_text: "late reply" });
        await expect(pending).resolves.toMatchObject({
            type: "fail",
            noRetry: true,
            noFallback: true,
            result: "Aborted",
        });
    });

    it("cancels stalled failed and streaming tab plugin provider streams on abort", async () => {
        installModel("pluginmodel:::TestProvider", LLMFormat.Plugin);

        const preAborted = new AbortController();
        preAborted.abort();
        expect(
            await requestChatDataMain(
                { formated: [{ role: "user", content: "hi" }], bias: {} },
                "model",
                preAborted.signal,
            ),
        ).toMatchObject({ type: "fail", noRetry: true, noFallback: true, result: "Aborted" });
        expect(provider).not.toHaveBeenCalled();

        // Failed stream that never closes or finishes cancelling still settles on abort.
        const failedCancelled = vi.fn(() => new Promise<void>(() => {}));
        provider.mockResolvedValueOnce({
            success: false,
            content: new ReadableStream<string>({
                pull: () => new Promise<void>(() => {}),
                cancel: failedCancelled,
            }),
        });
        const failController = new AbortController();
        const failPending = requestChatDataMain(
            { formated: [{ role: "user", content: "hi" }], bias: {} },
            "model",
            failController.signal,
        );
        await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
        await Promise.resolve();
        failController.abort("stop-failed-stream");
        await expect(failPending).resolves.toMatchObject({
            type: "fail",
            noRetry: true,
            noFallback: true,
            result: "Aborted",
        });
        expect(failedCancelled).toHaveBeenCalledWith("stop-failed-stream");

        // Success stream cancels the underlying source and errors the reader on abort.
        const successCancelled = vi.fn(() => new Promise<void>(() => {}));
        provider.mockResolvedValueOnce({
            success: true,
            content: new ReadableStream<string>({
                pull: () => new Promise<void>(() => {}),
                cancel: successCancelled,
            }),
        });
        const streamController = new AbortController();
        const streamRes = await requestChatDataMain(
            { formated: [{ role: "user", content: "hi" }], bias: {} },
            "model",
            streamController.signal,
        );
        expect(streamRes.type).toBe("streaming");
        if (streamRes.type !== "streaming") return;
        const reader = streamRes.result.getReader();
        const readPending = reader.read();
        streamController.abort("stop-success-stream");
        await expect(readPending).rejects.toBe("stop-success-stream");
        expect(successCancelled).toHaveBeenCalledWith("stop-success-stream");

        // Provider returning a stream after abort is cancelled immediately without exposing it.
        const lateCancelled = vi.fn(async () => {});
        const lateController = new AbortController();
        provider.mockImplementationOnce(async () => {
            lateController.abort("late-abort");
            return {
                success: true,
                content: new ReadableStream<string>({
                    cancel: lateCancelled,
                }),
            };
        });
        const lateRes = await requestChatDataMain(
            { formated: [{ role: "user", content: "hi" }], bias: {} },
            "model",
            lateController.signal,
        );
        expect(lateRes).toMatchObject({ type: "fail", noRetry: true, noFallback: true, result: "Aborted" });
        expect(lateCancelled).toHaveBeenCalledWith("late-abort");
    });
});
