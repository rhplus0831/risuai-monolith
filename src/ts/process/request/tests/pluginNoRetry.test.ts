import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeModelProfile } from "../../../../../shared/presets.ts";
import { LLMFlags, LLMFormat, LLMProvider, LLMTokenizer } from "src/ts/model/types";
import { customV3ProviderMetaStore } from "src/ts/plugins/apiV3/providerMeta";
import { pluginHooks } from "src/ts/plugins/pluginHooks";
import { activeModelPreset, settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { requestChatData } from "../request";

const provider = vi.fn<NonNullable<ReturnType<typeof pluginHooks.providers.get>>>();

beforeEach(() => {
    provider.mockReset();
    pluginHooks.providers.clear();
    pluginHooks.providers.set("TestProvider", provider);
    customV3ProviderMetaStore.length = 0;
    customV3ProviderMetaStore.push({
        id: "pluginmodel:::TestProvider",
        name: "TestProvider",
        shortName: "TestProvider",
        fullName: "TestProvider",
        internalID: "pluginmodel:::TestProvider",
        provider: LLMProvider.AsIs,
        format: LLMFormat.Plugin,
        flags: [LLMFlags.hasFullSystemPrompt],
        parameters: [],
        tokenizer: LLMTokenizer.Unknown,
    });
    installFlatDatabase({
        aiModel: "pluginmodel:::TestProvider",
        requestRetrys: 2,
        maxResponse: 300,
        temperature: 80,
        useStreaming: false,
    });
    settings.modelProfiles = [
        normalizeModelProfile({ id: "p-main", name: "Main", modelId: "pluginmodel:::TestProvider" }),
    ];
    activeModelPreset.mainSlot = { profileId: "p-main" };
});

afterEach(() => {
    customV3ProviderMetaStore.length = 0;
    pluginHooks.providers.clear();
});

function request() {
    return requestChatData(
        {
            formated: [{ role: "user", content: "hello" }],
            bias: {},
            tools: [],
        },
        "model",
    );
}

describe("plugin provider noRetry", () => {
    it("stops retries when a failed result sets noRetry: true", async () => {
        provider.mockResolvedValue({ success: false, content: "invalid request", noRetry: true });

        const res = await request();

        expect(provider).toHaveBeenCalledTimes(1);
        expect(res).toMatchObject({ type: "fail", result: "invalid request", noRetry: true });
    });

    it("retries up to requestRetrys when noRetry is absent or not strictly true", async () => {
        provider.mockResolvedValue({ success: false, content: "temporary error" });

        const res = await request();

        expect(provider).toHaveBeenCalledTimes(settings.providers.requestRetrys + 1);
        expect(res).toMatchObject({ type: "fail", result: "temporary error" });
        expect(res).not.toHaveProperty("noRetry");

        provider.mockReset();
        provider.mockResolvedValue({ success: false, content: "bad flag", noRetry: "yes" as unknown as boolean });

        const res2 = await request();

        expect(provider).toHaveBeenCalledTimes(settings.providers.requestRetrys + 1);
        expect(res2).toMatchObject({ type: "fail", result: "bad flag" });
        expect(res2).not.toHaveProperty("noRetry");
    });

    it("ignores noRetry: true on successful responses", async () => {
        provider.mockResolvedValue({ success: true, content: "ok", noRetry: true });

        const res = await request();

        expect(provider).toHaveBeenCalledTimes(1);
        expect(res).toMatchObject({ type: "success", result: "ok" });
        expect(res).not.toHaveProperty("noRetry");
    });
});
