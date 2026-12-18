// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import { LLMFlags, LLMFormat } from "../../../../shared/llm.ts";
import { normalizeModelProfile } from "../../../../shared/presets.ts";
import { language } from "src/lang";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import {
    presetsUsingModelProfile,
    setAuxFallbackSlot,
    setSubFallbackSlot,
} from "src/ts/storage/collectionStore.svelte";
import { activeMainProfile, editedModelPreset, settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import ModelSettings from "./ModelSettings.svelte";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

let component: ReturnType<typeof mount> | undefined;
let target: HTMLDivElement | undefined;
afterEach(async () => {
    if (component) await unmount(component);
    target?.remove();
    vi.clearAllMocks();
});

it("shows and binds Half Streaming below Response Streaming only while Response Streaming is off", () => {
    installFlatDatabase({
        characters: [],
        customModels: [],
        aiModel: "echo_model",
        subModel: "echo_model",
        useStreaming: false,
        halfStreaming: false,
        additionalParams: [],
    });
    activeMainProfile.enableCustomFlags = true;
    activeMainProfile.customFlags = [LLMFlags.hasStreaming];
    target = document.createElement("div");
    document.body.append(target);
    component = mount(ModelSettings, { target });
    flushSync();
    const checkbox = (label: string) => target!.querySelector<HTMLInputElement>(`input[type=checkbox][alt="${label}"]`);
    const half = () => checkbox(language.modelProfiles.halfStreaming);
    const response = () => checkbox(language.modelProfiles.responseStreaming)!;
    expect(half()).not.toBeNull();
    expect(response().compareDocumentPosition(half()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(half()!.checked).toBe(false);
    half()!.click();
    flushSync();
    expect(settings.providers.halfStreaming).toBe(true);
    response().click();
    flushSync();
    expect(settings.providers.useStreaming).toBe(true);
    expect(half()).toBeNull();
    response().click();
    flushSync();
    expect(half()!.checked).toBe(true);
    half()!.click();
    flushSync();
    expect(settings.providers.halfStreaming).toBe(false);
});

it("shows and binds Save Gemini thought signatures only for a thinking model, independently of streaming", () => {
    installFlatDatabase({
        characters: [],
        customModels: [],
        aiModel: "echo_model",
        subModel: "echo_model",
        useStreaming: false,
        saveSignatures: false,
        additionalParams: [],
    });
    // Exercise flag-based visibility even when the selected model has no streaming flag.
    activeMainProfile.enableCustomFlags = true;
    activeMainProfile.customFlags = [LLMFlags.geminiThinking];
    target = document.createElement("div");
    document.body.append(target);
    component = mount(ModelSettings, { target });
    flushSync();
    const checkbox = () =>
        target!.querySelector<HTMLInputElement>(`input[type=checkbox][alt="${language.modelProfiles.saveSignatures}"]`);
    for (const streaming of [false, true]) {
        settings.providers.useStreaming = streaming;
        flushSync();
        const control = checkbox();
        expect(control).not.toBeNull();
        expect(control!.closest("label")?.textContent).toContain(language.modelProfiles.saveSignatures);
        expect(control!.checked).toBe(false);
        control!.click();
        flushSync();
        expect(settings.providers.saveSignatures).toBe(true);
        expect(checkbox()!.checked).toBe(true);
        control!.click();
        flushSync();
        expect(settings.providers.saveSignatures).toBe(false);
    }
    activeMainProfile.customFlags = [];
    flushSync();
    expect(checkbox()).toBeNull();
    expect(target.textContent).not.toContain(language.modelProfiles.saveSignatures);
});

it("edits sub and individual auxiliary fallbacks, excludes Plugin/WebLLM profiles, and warns on deleted or unsupported fallbacks", () => {
    installFlatDatabase({
        characters: [],
        customModels: [],
        aiModel: "echo_model",
        subModel: "echo_model",
        seperateModelsForAxModels: true,
        additionalParams: [],
        modelProfiles: [
            normalizeModelProfile({ id: "main", name: "Main", modelId: "echo_model" }),
            normalizeModelProfile({ id: "backup", name: "Fast Backup", modelId: "gpt-5.5" }),
            normalizeModelProfile({ id: "vertex-fb", name: "Vertex Backup", modelId: "gemini-4-carbon-vertex" }),
            normalizeModelProfile({ id: "plugin-p", name: "Plugin Conn", modelId: "pluginmodel:::prov" }),
            normalizeModelProfile({
                id: "proxy-plugin",
                name: "Proxy Plugin",
                modelId: "reverse_proxy",
                customAPIFormat: LLMFormat.Plugin,
            }),
            normalizeModelProfile({
                id: "webllm-p",
                name: "Browser Local",
                modelId: "reverse_proxy",
                customAPIFormat: LLMFormat.WebLLM,
            }),
        ],
    });
    target = document.createElement("div");
    document.body.append(target);
    component = mount(ModelSettings, { target });
    flushSync();

    // Open the auxiliary models accordion.
    const accordionBtn = [...target.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes(language.axModelsDef),
    );
    expect(accordionBtn).toBeDefined();
    accordionBtn!.click();
    flushSync();

    const subFallback = target.querySelector<HTMLSelectElement>('[data-model-fallback-slot="submodel"] select')!;
    const subLabels = [...subFallback.options].map((option) => option.textContent);
    expect(subLabels[0]).toBe(language.modelProfiles.noFallback);
    expect(subLabels.some((label) => label?.includes("Fast Backup"))).toBe(true);
    expect(subLabels.some((label) => label?.includes("Plugin Conn"))).toBe(false);
    expect(subLabels.some((label) => label?.includes("Proxy Plugin"))).toBe(false);
    expect(subLabels.some((label) => label?.includes("Browser Local"))).toBe(false);

    expect(target.textContent).not.toContain(language.modelProfiles.vertexRegion);
    changeSelect(subFallback, "profile:vertex-fb");
    flushSync();
    expect(target.textContent).toContain(language.modelProfiles.vertexRegion);

    changeSelect(subFallback, "profile:backup");
    flushSync();
    expect(target.textContent).not.toContain(language.modelProfiles.vertexRegion);
    expect(settings.modelPresets[0].subFallbackSlot).toEqual({ profileId: "backup" });
    expect(presetsUsingModelProfile("backup").map((preset) => preset.id)).toContain(editedModelPreset.id);

    // Individual memory fallback supports inherit (""), explicit none ("none"), and specific profile.
    const memoryFallback = target.querySelector<HTMLSelectElement>('[data-model-fallback-slot="memory"] select')!;
    expect([...memoryFallback.options].slice(0, 2).map((option) => option.textContent)).toEqual([
        language.modelProfiles.useSubFallback,
        language.modelProfiles.noFallback,
    ]);
    changeSelect(memoryFallback, "none");
    flushSync();
    expect(settings.modelPresets[0].auxFallbackSlots.memory).toEqual({ none: true });

    changeSelect(memoryFallback, "profile:backup");
    flushSync();
    expect(settings.modelPresets[0].auxFallbackSlots.memory).toEqual({ profileId: "backup" });

    // Deleted or later-converted browser-only fallback surfaces an explicit hint.
    setSubFallbackSlot(editedModelPreset.id, "deleted-id");
    setAuxFallbackSlot(editedModelPreset.id, "memory", "plugin-p");
    flushSync();
    expect(target.querySelector('[data-model-fallback-slot="submodel"]')?.textContent).toContain(
        language.modelProfiles.missingFallbackHint,
    );
    expect(target.querySelector('[data-model-fallback-slot="memory"]')?.textContent).toContain(
        language.modelProfiles.unsupportedFallbackHint,
    );
});
