import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { withNoFallback } from "../../../../../shared/llm/request.ts";
import { normalizeModelProfile } from "../../../../../shared/presets.ts";
import { pluginHooks } from "src/ts/plugins/pluginHooks";
import { setAuxFallbackSlot, setSubFallbackSlot } from "src/ts/storage/collectionStore.svelte";
import { activeModelPreset, settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { requestChatData } from "../request";
import { requestServer } from "../transport";

vi.mock("../transport", () => ({ requestServer: vi.fn() }));

const attempt = vi.mocked(requestServer);
const translate = (profileId?: string) =>
    requestChatData({ formated: [], bias: {}, tools: [], ...(profileId ? { profileId } : {}) }, "translate");

beforeEach(() => {
    installFlatDatabase({ aiModel: "echo_model", minResponseLengthTranslate: 4, requestRetrys: 1 });
    attempt.mockReset().mockRejectedValue(new Error("Unexpected extra request"));
});

it("ignores invalid script settings and still retries a valid banned buffered answer", async () => {
    installFlatDatabase({
        aiModel: "echo_model",
        banCharacterset: ["NotAScript", "Cyrl"],
        minResponseLengthTranslate: 4,
        requestRetrys: 1,
    });
    attempt.mockResolvedValueOnce({ type: "success", result: "Привет" });
    attempt.mockResolvedValueOnce({ type: "success", result: "Valid reply" });

    expect(await translate()).toEqual({ type: "success", result: "Valid reply" });
    expect(attempt).toHaveBeenCalledTimes(2);
});

it("retries a short translation after replacement and returns the complete second answer", async () => {
    const removePrefix = (text: string) => text.replace("Translation: ", "");
    pluginHooks.replacerafterRequest.add(removePrefix);
    onTestFinished(() => {
        pluginHooks.replacerafterRequest.delete(removePrefix);
    });
    attempt.mockResolvedValueOnce({ type: "success", result: "Translation: No." });
    attempt.mockResolvedValueOnce({ type: "success", result: "Translation:  done " });

    expect(await translate()).toEqual({ type: "success", result: " done " });
    expect(attempt).toHaveBeenCalledTimes(2);
});

it("returns the last length rejection with that attempt's model and special metadata when the tab spends its retry", async () => {
    attempt.mockResolvedValueOnce({
        type: "success",
        result: "",
        model: "first-model",
        special: { emotion: "neutral" },
    });
    attempt.mockResolvedValueOnce({
        type: "success",
        result: "🙂",
        model: "last-model",
        special: { emotion: "surprised" },
    });

    expect(await translate()).toEqual({
        type: "fail",
        result: "The model's answer was shorter than the minimum (1 < 4)",
        model: "last-model",
        special: { emotion: "surprised" },
    });
    expect(attempt).toHaveBeenCalledTimes(2);
});

it("falls back to the preset's eligible fallback profile on provider failure, honors explicit opt-out and noFallback", async () => {
    settings.modelProfiles = [
        ...settings.modelProfiles,
        normalizeModelProfile({ id: "override-p", name: "Override", modelId: "echo_model" }),
        normalizeModelProfile({ id: "fb-sub", name: "Sub Fallback", modelId: "echo_model" }),
        normalizeModelProfile({ id: "fb-tr", name: "Translate Fallback", modelId: "echo_model" }),
    ];
    setSubFallbackSlot(activeModelPreset.id, "fb-sub");

    // Explicit profileId override still inherits subFallbackSlot when seperateModelsForAxModels is off.
    attempt.mockResolvedValueOnce({ type: "fail", result: "quota exceeded", noRetry: true });
    attempt.mockResolvedValueOnce({ type: "success", result: "Fallback translation", model: "echo_model" });
    expect(await translate("override-p")).toEqual({
        type: "success",
        result: "Fallback translation",
        model: "echo_model",
    });
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(attempt.mock.calls[0][0].profileId).toBe("override-p");
    expect(attempt.mock.calls[1][0].profileId).toBe("fb-sub");

    // Explicit { none: true } on translate opts out of subFallbackSlot when seperateModelsForAxModels is on.
    attempt.mockReset().mockRejectedValue(new Error("Unexpected extra request"));
    activeModelPreset.seperateModelsForAxModels = true;
    setAuxFallbackSlot(activeModelPreset.id, "translate", { none: true });
    attempt.mockResolvedValueOnce({ type: "fail", result: "quota exceeded", noRetry: true });
    expect(await translate("override-p")).toEqual({ type: "fail", result: "quota exceeded", noRetry: true });
    expect(attempt).toHaveBeenCalledTimes(1);

    // Specific aux fallback overrides subFallbackSlot, while noFallback stops fallback immediately.
    attempt.mockReset().mockRejectedValue(new Error("Unexpected extra request"));
    setAuxFallbackSlot(activeModelPreset.id, "translate", "fb-tr");
    attempt.mockResolvedValueOnce(withNoFallback({ type: "fail", result: "binding refused", noRetry: true }));
    expect(await translate("override-p")).toEqual({
        type: "fail",
        result: "binding refused",
        noRetry: true,
    });
    expect(attempt).toHaveBeenCalledTimes(1);
});

it("asks again for a chat reply that failed at the token limit, but not for a translation, nor its fallback profile", async () => {
    settings.modelProfiles = [
        ...settings.modelProfiles,
        normalizeModelProfile({ id: "fb-sub", name: "Sub Fallback", modelId: "echo_model" }),
    ];
    setSubFallbackSlot(activeModelPreset.id, "fb-sub");
    const empty = { type: "fail", result: "{}", endReason: "length" } as const;
    attempt.mockResolvedValueOnce(empty);
    expect(await translate()).toEqual(empty);
    expect(attempt).toHaveBeenCalledTimes(1);

    attempt.mockResolvedValueOnce(empty);
    attempt.mockResolvedValueOnce({ type: "success", result: "Whole reply" });
    const reply = await requestChatData({ formated: [], bias: {}, tools: [] }, "model");
    expect(reply).toEqual({ type: "success", result: "Whole reply" });
    expect(attempt).toHaveBeenCalledTimes(3);
});
