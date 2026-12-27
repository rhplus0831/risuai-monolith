// @vitest-environment happy-dom

import { LLMFlags, LLMFormat, LLMTokenizer } from "../../../../shared/llm.ts";
import { selectTokenizer } from "../../../../shared/tokenizerChoice.ts";
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeSelect } from "src/lib/UI/tests/changeSelect";

// The Chat Bot page is split into the Model page (`ModelSettings.svelte`, the selected model
// preset) and the Prompt page (`PromptPresetSettings.svelte`, the selected prompt preset). Each
// page names its preset and opens its own list, and an edit on one page lands in that page's preset
// only. With the model profiles, the Model menu's Preset tab picks a profile per slot and its
// Connections tab (`ModelProfilesSettings.svelte`) edits the profiles themselves.

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/tokenizer", () => ({
    tokenizeAccurate: vi.fn(async () => 0),
    tokenizerList: [["tik", "Tiktoken"]],
}));
vi.mock("src/ts/process/prompt", () => ({ tokenizePreset: vi.fn(async () => 0) }));

import { get } from "svelte/store";
import { changeLanguage, language } from "src/lang";
import { languageEnglish } from "src/lang/en";
import { languageKorean } from "src/lang/ko";
import * as modelRegistry from "src/ts/model/modellist";
import * as nanogpt from "src/ts/model/nanogpt";
import * as auxRequests from "src/ts/network/auxFetch";
import * as hordeModels from "src/ts/horde/getModels";
import { customV3ProviderMetaStore } from "src/ts/plugins/apiV3/providerMeta";
import { setMaskedSecrets } from "src/ts/storage/llmSecrets.svelte";
import { maskSecrets } from "../../../../shared/llmSecrets.ts";
import { alertConfirm, alertError } from "src/ts/alert";
import * as util from "src/ts/util";
import { RISU_MODEL_PROFILE_DRAG_TYPE } from "src/ts/dragTypes";
import { deleteModelProfile, translatorPresetsUsingModelProfile } from "src/ts/storage/collectionStore.svelte";
import { normalizeModelPreset, normalizeModelProfile, normalizePreset } from "../../../../shared/presets.ts";
import { createTranslatorPreset } from "../../../../shared/translatorPresets.ts";
import { settings, activePreset, activeMainProfile, editedPreset } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase, installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import BotPreset from "../botpreset.svelte";
import { chatBindingIds } from "src/ts/storage/chatBinding.svelte";
import { selectChat } from "src/ts/storage/chatStore.svelte";
import { applyRaw } from "src/ts/storage/records.svelte";
import {
    selectCharacter,
    selection,
    selectModelPreset,
    selectPreset,
    setChatOpen,
} from "src/ts/storage/selection.svelte";
import {
    API_KEYS_SETTINGS_MENU,
    closePopupEditorSession,
    MODEL_PROFILES_SETTINGS_MENU,
    MODEL_SETTINGS_MENU,
    openModelPresetList,
    openPresetList,
    popUpEditorStore,
    SettingsMenuIndex,
    settingsOpen,
} from "src/ts/stores.svelte";
import ModelProfilesSettings from "./ModelProfilesSettings.svelte";
import ModelSettings from "./ModelSettings.svelte";
import PromptPresetSettings from "./PromptPresetSettings.svelte";
import BanCharacterSetSettings from "./Advanced/BanCharacterSetSettings.svelte";
import CustomModelsSettings from "./Advanced/CustomModelsSettings.svelte";

const mounted: ReturnType<typeof mount>[] = [];
const catalogueLength = modelRegistry.LLMModels.length;

function button(page: HTMLElement, label: string) {
    const found = [...page.querySelectorAll<HTMLButtonElement>("button")].find(
        (entry) => entry.textContent?.trim() === label,
    );
    expect(found, `button ${label}`).toBeDefined();
    return found!;
}

function checkFlagEdits(page: HTMLElement, readFlags: () => number[]) {
    expect(page.textContent).not.toContain("hasCache");
    expect(page.textContent).not.toContain("poolSupported");
    expect(page.textContent).not.toContain("claudeTemperatureOrTopP");
    for (const [label, code] of [
        ["noStructuredOutput", 25],
        ["geminiThinkingNoMinimal", 26],
        ["claudeThinkingOnByDefault", 27],
        ["kimiK3PreservedThinking", 29],
    ] as const) {
        button(page, label).click();
        flushSync();
        expect(readFlags()).toEqual([5, 11, code]);
        button(page, label).click();
        flushSync();
        expect(readFlags()).toEqual([5, 11]);
    }
}

function render(
    component:
        | typeof ModelSettings
        | typeof PromptPresetSettings
        | typeof ModelProfilesSettings
        | typeof CustomModelsSettings
        | typeof BanCharacterSetSettings,
) {
    const target = document.createElement("div");
    document.body.appendChild(target);
    mounted.push(mount(component as typeof ModelSettings, { target }));
    flushSync();
    return target;
}

beforeEach(async () => {
    await changeLanguage("en");
    setMaskedSecrets(maskSecrets({}, "llmSecrets"), "all");
    vi.spyOn(hordeModels, "getHordeModels").mockResolvedValue([]);
    installFlatDatabase({
        characters: [],
        customModels: [],
        useLegacyGUI: false,
        botPresets: [{ id: "p1", name: "Prompt One", temperature: 80, maxResponse: 300 }],
        modelPresets: [
            normalizeModelPreset(
                { name: "Model One", mainSlot: { profileId: "echo" }, subSlot: { profileId: "echo" } },
                { id: "m1" },
            ),
        ],
        // The main and sub slots name one profile.
        modelProfiles: [
            normalizeModelProfile({ id: "echo", name: "Echo", modelId: "echo_model", maxContext: 9000 }),
            normalizeModelProfile({ id: "spare", name: "Spare", modelId: "echo_model", maxContext: 5000 }),
        ],
    } as any);
    selectPreset("p1");
    selectModelPreset("m1");
    openPresetList.set(false);
    openModelPresetList.set(false);
});

afterEach(async () => {
    for (const instance of mounted.splice(0)) {
        unmount(instance);
    }
    document.body.innerHTML = "";
    modelRegistry.LLMModels.splice(catalogueLength);
    customV3ProviderMetaStore.length = 0;
    vi.clearAllMocks();
    vi.restoreAllMocks();
    await changeLanguage("en");
});

describe("the Model page", () => {
    it("names the selected model preset, opens the model list, and picks the main slot's profile", () => {
        const page = render(ModelSettings);
        expect(page.querySelector("h2")?.textContent).toBe("Model");
        expect(page.textContent).toContain("Model One");
        expect(page.textContent).not.toContain("Prompt One");

        page.querySelector<HTMLElement>(".lucide-list")!.closest("button")!.click();
        expect(get(openModelPresetList)).toBe(true);
        expect(get(openPresetList)).toBe(false);

        // The context size is the profile's, edited on the Connections tab.
        const numbers = [...page.querySelectorAll<HTMLInputElement>("input[type=number]")].map((input) => input.value);
        expect(numbers).not.toContain("9000");

        const main = page.querySelector<HTMLSelectElement>("[data-model-slot=model] select")!;
        expect(main.value).toBe("profile:echo");
        changeSelect(main, "profile:spare");
        flushSync();
        expect(settings.modelPresets[0].mainSlot).toEqual({ profileId: "spare" });
        expect(settings.modelPresets[0].subSlot).toEqual({ profileId: "echo" });
        expect(activeMainProfile.maxContext).toBe(5000);
    });

    // The Model menu's tabs (`Model/ModelMenuTabs.svelte`) switch the settings screen by menu index.
    function tab(page: HTMLElement, label: string) {
        return [...page.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(
            (button) => button.textContent?.trim() === label,
        )!;
    }

    it("switches the settings screen between its Preset, Connections, and API Keys tabs", () => {
        SettingsMenuIndex.set(MODEL_SETTINGS_MENU);
        settingsOpen.set(true);
        const page = render(ModelSettings);
        expect(tab(page, "Preset").getAttribute("aria-pressed")).toBe("true");

        tab(page, "Connections").click();
        flushSync();
        expect(get(SettingsMenuIndex)).toBe(MODEL_PROFILES_SETTINGS_MENU);
        tab(page, "API Keys").click();
        flushSync();
        expect(get(SettingsMenuIndex)).toBe(API_KEYS_SETTINGS_MENU);
        expect(tab(page, "API Keys").getAttribute("aria-pressed")).toBe("true");
    });
});

describe("the Connections tab", () => {
    it("loads only the selected NanoGPT list on mount, endpoint change and key replacement", async () => {
        settings.modelProfiles[0].modelId = "nanogpt";
        settings.providers.nanogptSubscriptionState = "active";
        settings.providers.nanogptUseSubscriptionEndpoint = false;
        setMaskedSecrets(maskSecrets({ nanogptKey: "fixture" }, "llmSecrets"), "all");
        const read = vi.spyOn(nanogpt, "getNanoGPTSubscriptionModels");
        const aux = vi
            .spyOn(auxRequests, "auxFetch")
            .mockImplementation(async (operation) =>
                Response.json(
                    operation === "nanogpt-subscription" ? { state: "active" } : { data: [{ id: operation }] },
                ),
            );
        const lists = () => aux.mock.calls.map(([op]) => op).filter((op) => op.endsWith("-models"));
        const page = render(ModelProfilesSettings);
        page.querySelector<HTMLElement>("[data-profile-id=echo]")!.click();
        flushSync();
        expect(lists()).toEqual(["nanogpt-models"]);

        const endpoint = page.querySelector<HTMLInputElement>(
            `input[alt="${language.nanoGPTUseSubscriptionEndpoint}"]`,
        )!;
        endpoint.click();
        flushSync();
        expect(lists()).toEqual(["nanogpt-models", "nanogpt-subscription-models"]);

        setMaskedSecrets(maskSecrets({ nanogptKey: "replacement" }, "llmSecrets"), "all");
        flushSync();
        expect(lists()).toEqual(["nanogpt-models", "nanogpt-subscription-models", "nanogpt-subscription-models"]);
        await read.mock.results[1].value;
        await tick();
        expect(page.textContent).toContain("nanogpt-subscription-models");
        expect(page.textContent).not.toContain("nanogpt-models");
    });

    it.each(["inactive", "unavailable"] as const)(
        "keeps an enabled NanoGPT subscription endpoint editable after an %s account read",
        async (result) => {
            const profile = settings.modelProfiles[1];
            profile.modelId = "nanogpt";
            profile.nanogptRequestModel = "vendor/manual-model";
            settings.providers.nanogptSubscriptionState = "active";
            settings.providers.nanogptUseSubscriptionEndpoint = true;
            setMaskedSecrets(maskSecrets({ nanogptKey: "fixture" }, "llmSecrets"), "all");
            vi.spyOn(auxRequests, "auxFetch").mockImplementation(async (operation) =>
                operation === "nanogpt-subscription" && result === "inactive"
                    ? Response.json({ state: "inactive", period: { currentPeriodEnd: null } })
                    : new Response(null, { status: 503 }),
            );
            const read = vi.spyOn(nanogpt, "getNanoGPTSubscription");
            const page = render(ModelProfilesSettings);
            page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
            flushSync();
            const endpoint = () =>
                page.querySelector<HTMLInputElement>(`input[alt="${language.nanoGPTUseSubscriptionEndpoint}"]`);
            expect(endpoint()?.checked).toBe(true);
            expect(read).toHaveBeenCalledTimes(1);
            await read.mock.results[0].value;
            await tick();
            flushSync();
            expect(settings.providers.nanogptSubscriptionState).toBe(result === "inactive" ? "inactive" : "");
            expect(settings.providers.nanogptUseSubscriptionEndpoint).toBe(true);
            expect(profile.nanogptRequestModel).toBe("vendor/manual-model");
            page.querySelector<HTMLElement>("[data-profile-id=echo]")!.click();
            flushSync();
            page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
            flushSync();
            expect(endpoint()?.checked).toBe(true);

            endpoint()!.click();
            flushSync();
            expect(settings.providers.nanogptUseSubscriptionEndpoint).toBe(false);
            expect(profile.nanogptRequestModel).toBe("");
            expect(endpoint()).toBeNull();

            settings.providers.nanogptSubscriptionState = "grace";
            flushSync();
            expect(endpoint()?.checked).toBe(false);
        },
    );

    it("discovers through the edited profile and refreshes a provider list that was opened before discovery finished", async () => {
        settings.modelProfiles[1].modelId = "claude-opus-5";
        settings.modelProfiles[1].credentialId = "named";
        settings.providers.dynamicModelRegistry = true;
        let answer!: (response: Response) => void;
        const pending = new Promise<Response>((resolve) => {
            answer = resolve;
        });
        const aux = vi.spyOn(auxRequests, "auxFetch").mockReturnValueOnce(pending);
        const discovery = vi.spyOn(modelRegistry, "registerModelDynamic");
        vi.spyOn(console, "log").mockImplementation(() => {});
        const page = render(ModelProfilesSettings);
        page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
        flushSync();

        button(page, modelRegistry.getModelInfo("claude-opus-5").fullName!).click();
        flushSync();
        expect(discovery).toHaveBeenCalledExactlyOnceWith("spare");
        expect(aux).toHaveBeenCalledExactlyOnceWith(
            "anthropic-models",
            "https://api.anthropic.com/v1/models",
            expect.objectContaining({ profileId: "spare" }),
        );
        page.querySelector<HTMLButtonElement>('[data-provider-rail="provider:Anthropic"]')!.click();
        flushSync();
        expect(page.textContent).not.toContain("Connection Private Model");

        answer(
            Response.json({ data: [{ id: "claude-connection-private", display_name: "Connection Private Model" }] }),
        );
        await discovery.mock.results[0].value;
        await tick();
        const discoveredButton = page.querySelector<HTMLButtonElement>(
            '[data-model-id="dynamic_anthropic_claude-connection-private"]',
        )!;
        expect(discoveredButton.textContent).toContain("Connection Private Model");
        discoveredButton.click();
        flushSync();
        expect(settings.modelProfiles[1].modelId).toBe("dynamic_anthropic_claude-connection-private");
        expect(settings.modelProfiles[0].modelId).toBe("echo_model");
        expect(settings.modelPresets[0].mainSlot).toEqual({ profileId: "echo" });
    });

    it("discovers again with the current profile after switching connections or changing its binding", async () => {
        settings.modelProfiles.forEach((profile) => {
            profile.modelId = "claude-opus-5";
        });
        settings.providers.dynamicModelRegistry = true;
        const aux = vi.spyOn(auxRequests, "auxFetch");
        const discovery = vi.spyOn(modelRegistry, "registerModelDynamic");
        vi.spyOn(console, "log").mockImplementation(() => {});
        const page = render(ModelProfilesSettings);
        for (const [index, profileId, credentialId] of [
            [0, "spare", "first"],
            [1, "echo", "second"],
            [2, "echo", "replacement"],
        ] as const) {
            const profile = settings.modelProfiles.find((entry) => entry.id === profileId)!;
            profile.credentialId = credentialId;
            page.querySelector<HTMLElement>(`[data-profile-id=${profileId}]`)!.click();
            flushSync();
            const name = `Private models for ${credentialId}`;
            aux.mockResolvedValueOnce(Response.json({ data: [{ id: `claude-reopen-${index}`, display_name: name }] }));
            button(page, modelRegistry.getModelInfo(profile.modelId).fullName!).click();
            flushSync();
            expect(aux).toHaveBeenCalledTimes(index + 1);
            expect(aux).toHaveBeenLastCalledWith(
                "anthropic-models",
                expect.any(String),
                expect.objectContaining({ profileId }),
            );
            await discovery.mock.results[index].value;
            await tick();
            page.querySelector<HTMLButtonElement>('[data-provider-rail="provider:Anthropic"]')!.click();
            flushSync();
            const reopenedButton = page.querySelector<HTMLButtonElement>(
                `[data-model-id="dynamic_anthropic_claude-reopen-${index}"]`,
            );
            expect(reopenedButton?.textContent).toContain(name);
            page.querySelector<HTMLButtonElement>("[data-model-picker-close]")!.click();
            flushSync();
        }
    });

    it.each([
        [
            "en",
            "retired-vendor-model",
            "This model ID is not in the current model list. It will be sent as-is to an OpenAI-compatible endpoint until you choose another model.",
        ],
        [
            "ko",
            "intentional-private-model",
            "이 모델 ID는 현재 모델 목록에 없습니다. 다른 모델을 선택할 때까지 OpenAI 호환 엔드포인트로 ID를 그대로 전송합니다.",
        ],
    ])(
        "shows the %s fallback notice without rewriting the stored id and removes it after a model pick",
        async (locale, modelId, notice) => {
            await changeLanguage(locale);
            settings.modelProfiles[1].modelId = modelId;
            const before = settings.modelProfiles.map(({ id, modelId }) => ({ id, modelId }));
            const page = render(ModelProfilesSettings);
            page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
            flushSync();
            expect(page.textContent).toContain(notice);
            expect(settings.modelProfiles.map(({ id, modelId }) => ({ id, modelId }))).toEqual(before);

            button(page, modelId).click();
            flushSync();
            page.querySelector<HTMLButtonElement>('[data-provider-rail="provider:OpenAI"]')!.click();
            flushSync();
            page.querySelector<HTMLButtonElement>('[data-model-id="gpt-5.5"]')!.click();
            await tick();
            expect(settings.modelProfiles[1].modelId).toBe("gpt-5.5");
            expect(page.textContent).not.toContain(notice);
            expect(settings.modelProfiles[0].modelId).toBe("echo_model");
        },
    );

    it("clears the fallback notice for recognized custom endpoints, plugins, and dynamic ids", () => {
        settings.customModels = [
            {
                id: "xcustom:::private",
                name: "Private",
                internalId: "wire-private",
                url: "https://private.example",
                params: "",
                format: LLMFormat.OpenAICompatible,
                tokenizer: LLMTokenizer.Unknown,
                flags: [],
            },
        ];
        customV3ProviderMetaStore.push({
            ...modelRegistry.getModelInfo("reverse_proxy"),
            id: "pluginmodel:::private",
            name: "Private plugin",
            format: LLMFormat.Plugin,
        });
        settings.modelProfiles[1].modelId = "retired-vendor-model";
        const page = render(ModelProfilesSettings);
        page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
        flushSync();
        expect(page.textContent).toContain(language.modelProfiles.unresolvedModelNotice);

        for (const modelId of [
            "reverse_proxy",
            "xcustom:::private",
            "pluginmodel:::private",
            "dynamic_anthropic_claude-private",
        ]) {
            settings.modelProfiles[1].modelId = modelId;
            flushSync();
            expect(page.textContent, modelId).not.toContain(language.modelProfiles.unresolvedModelNotice);
            expect(settings.modelProfiles[1].modelId).toBe(modelId);
        }
    });

    it("says how to raise Ollama's context size on a local Ollama connection only", () => {
        const hint = language.modelProfiles.ollamaContextHint;
        const page = render(ModelProfilesSettings);
        page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
        flushSync();
        expect(page.textContent).not.toContain(hint);
        settings.modelProfiles[1].modelId = "ollama-hosted";
        flushSync();
        expect(page.textContent).toContain(hint);
        // A parameter for all connections would make the other providers refuse every request.
        for (const { modelProfiles } of [languageEnglish, languageKorean]) {
            expect(modelProfiles.ollamaContextHint).toContain("OLLAMA_CONTEXT_LENGTH");
            expect(modelProfiles.ollamaContextHint).not.toContain("num_ctx");
        }
    });

    it("edits profile flags while keeping stored cache and pool flags hidden and intact", () => {
        settings.modelProfiles[1].customFlags = [LLMFlags.hasCache, LLMFlags.poolSupported];
        const page = render(ModelProfilesSettings);
        page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
        flushSync();
        button(page, language.customFlags).click();
        flushSync();
        page.querySelector<HTMLInputElement>(`input[alt="${language.enableCustomFlags}"]`)!.click();
        flushSync();
        checkFlagEdits(page, () => settings.modelProfiles[1].customFlags);
    });

    it("edits the selected profile's context size, also for a profile no slot uses", () => {
        const page = render(ModelProfilesSettings);
        page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
        flushSync();
        const context = [...page.querySelectorAll<HTMLInputElement>("input[type=number]")].find(
            (input) => input.value === "5000",
        );
        expect(context, "the context size input").toBeDefined();
        context!.value = "12000";
        context!.dispatchEvent(new Event("input"));
        context!.dispatchEvent(new Event("change"));
        flushSync();
        expect(settings.modelProfiles.find((profile) => profile.id === "spare")?.maxContext).toBe(12000);
        // The main slot's profile keeps its own value.
        expect(activeMainProfile.maxContext).toBe(9000);
        expect(settings.modelPresets[0]).not.toHaveProperty("maxContext");
    });

    // A tab switch remounts the page (`Settings.svelte` keys it by the menu index); the selected
    // connection survives the remount.
    it("keeps the selected connection when the tab is left and opened again", () => {
        const page = render(ModelProfilesSettings);
        page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
        flushSync();
        unmount(mounted.pop()!);
        page.remove();
        flushSync();

        const again = render(ModelProfilesSettings);
        expect(again.querySelector("[data-profile-id=spare]")?.getAttribute("aria-pressed")).toBe("true");
        expect(again.querySelector("[data-profile-id=echo]")?.getAttribute("aria-pressed")).toBe("false");
        expect(again.querySelector<HTMLInputElement>("#model-profile-name")?.value).toBe("Spare");
        // The selection is editor state only: no slot changed.
        expect(settings.modelPresets[0].mainSlot).toEqual({ profileId: "echo" });

        // A removed connection falls back to the first one.
        unmount(mounted.pop()!);
        again.remove();
        expect(deleteModelProfile("spare")).toBe(true);
        flushSync();
        const after = render(ModelProfilesSettings);
        expect(after.querySelector("[data-profile-id=echo]")?.getAttribute("aria-pressed")).toBe("true");
    });

    it.each([
        ["en", "These input hooks will stop working until you choose another connection."],
        ["ko", "다른 연결을 선택할 때까지 다음 입력 훅을 실행할 수 없습니다."],
    ])("warns about input hooks naming the deleted connection in %s", async (locale, warning) => {
        await changeLanguage(locale);
        const model = { mode: "profile" as const, profileId: "spare" };
        settings.inputHooks = [
            { id: "h1", type: "draft", name: "Rewrite", prompt: "", model },
            { id: "h2", type: "btw", name: "Explain", prompt: "", model },
            { id: "h3", type: "btw", name: "Inherited", prompt: "", model: { mode: "inherit" } },
            { id: "h4", type: "draft", name: "Other", prompt: "", model: { mode: "profile", profileId: "echo" } },
        ];
        const page = render(ModelProfilesSettings);
        page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
        flushSync();
        vi.mocked(alertConfirm).mockResolvedValueOnce(false);
        page.querySelector<HTMLButtonElement>(
            `[data-profile-row="spare"] button[aria-label="${language.modelProfiles.delete}"]`,
        )!.click();
        await tick();
        const text = vi.mocked(alertConfirm).mock.calls[0][0] as string;
        expect(text).toContain(`${warning}\nRewrite\nExplain`);
        expect(text).not.toMatch(/Inherited|Other/);
        expect(settings.modelProfiles).toHaveLength(2);
    });

    // A translator step may name a profile; deleting the profile lists them.
    it("lists the translator presets with a step on the profile in the delete confirmation, disabled steps included, each preset once", async () => {
        const onSpare = (overrides: Record<string, unknown> = {}) => ({
            prompt: "x",
            model: { mode: "profile" as const, profileId: "spare" },
            ...overrides,
        });
        settings.translatorPresets.items = [
            createTranslatorPreset("Twice", { id: "t1", steps: [onSpare(), onSpare({ enabled: false })] }),
            createTranslatorPreset("Slot only", { id: "t2", prompt: "y" }),
            createTranslatorPreset("Disabled step", {
                id: "t3",
                steps: [{ prompt: "z" }, onSpare({ enabled: false })],
            }),
            createTranslatorPreset("Other profile", {
                id: "t4",
                steps: [{ prompt: "w", model: { mode: "profile", profileId: "echo" } }],
            }),
        ];
        expect(translatorPresetsUsingModelProfile("spare").map((preset) => preset.name)).toEqual([
            "Twice",
            "Disabled step",
        ]);
        expect(translatorPresetsUsingModelProfile("nobody")).toEqual([]);

        const page = render(ModelProfilesSettings);
        page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
        flushSync();
        vi.mocked(alertConfirm).mockResolvedValueOnce(false);
        page.querySelector<HTMLButtonElement>(
            `[data-profile-row="spare"] button[aria-label="${language.modelProfiles.delete}"]`,
        )!.click();
        await Promise.resolve();
        // No model preset slot names `spare`; two translator presets do.
        expect(alertConfirm).toHaveBeenCalledWith(
            language.modelProfiles.deleteConfirm("Spare", "", "Twice\nDisabled step"),
        );
        const text = vi.mocked(alertConfirm).mock.calls[0][0] as string;
        expect(text).toContain("Used by steps of these translator presets:\nTwice\nDisabled step");
        expect(text).not.toContain("Used by these model presets");
        // Declined: the profile and the presets stay.
        await Promise.resolve();
        expect(settings.modelProfiles.map((profile) => profile.id)).toEqual(["echo", "spare"]);
        expect(settings.translatorPresets.items).toHaveLength(4);
    });

    it("reorders connections via move buttons and drag-and-drop while keeping the selected connection", () => {
        settings.modelProfiles.push(
            normalizeModelProfile({ id: "third", name: "Third", modelId: "echo_model", maxContext: 7000 }),
        );
        const page = render(ModelProfilesSettings);
        const ids = () =>
            [...page.querySelectorAll<HTMLElement>("[data-profile-row]")].map((row) => row.dataset.profileRow);
        const rowButton = (id: string, label: string) =>
            page.querySelector<HTMLButtonElement>(`[data-profile-row="${id}"] button[aria-label="${label}"]`)!;

        page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
        flushSync();
        expect(ids()).toEqual(["echo", "spare", "third"]);
        expect(rowButton("echo", language.modelProfiles.moveUp).disabled).toBe(true);
        expect(rowButton("third", language.modelProfiles.moveDown).disabled).toBe(true);

        // Move the selected connection up, then move an unselected connection down.
        rowButton("spare", language.modelProfiles.moveUp).click();
        flushSync();
        expect(ids()).toEqual(["spare", "echo", "third"]);
        expect(settings.modelProfiles.map((profile) => profile.id)).toEqual(["spare", "echo", "third"]);
        expect(page.querySelector("[data-profile-id=spare]")?.getAttribute("aria-pressed")).toBe("true");

        rowButton("echo", language.modelProfiles.moveDown).click();
        flushSync();
        expect(ids()).toEqual(["spare", "third", "echo"]);
        expect(page.querySelector("[data-profile-id=spare]")?.getAttribute("aria-pressed")).toBe("true");

        // Drag `echo` (last) onto the top half of `spare` (first).
        const dragData = new Map<string, string>();
        const dataTransfer = {
            effectAllowed: "none",
            dropEffect: "none",
            get types() {
                return [...dragData.keys()];
            },
            setData: (type: string, value: string) => {
                dragData.set(type, value);
            },
            getData: (type: string) => dragData.get(type) ?? "",
        };
        const sourceRow = page.querySelector<HTMLElement>('[data-profile-row="echo"]')!;
        const targetRow = page.querySelector<HTMLElement>('[data-profile-row="spare"]')!;
        vi.spyOn(targetRow, "getBoundingClientRect").mockReturnValue({
            top: 0,
            bottom: 40,
            height: 40,
            left: 0,
            right: 200,
            width: 200,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        });
        sourceRow.dispatchEvent(Object.assign(new Event("dragstart", { bubbles: true }), { dataTransfer }));
        expect(dragData.get(RISU_MODEL_PROFILE_DRAG_TYPE)).toBe("echo");
        targetRow.dispatchEvent(
            Object.assign(new Event("dragover", { bubbles: true, cancelable: true }), { dataTransfer, clientY: 5 }),
        );
        targetRow.dispatchEvent(
            Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer, clientY: 5 }),
        );
        sourceRow.dispatchEvent(new Event("dragend", { bubbles: true }));
        flushSync();
        expect(ids()).toEqual(["echo", "spare", "third"]);
        expect(page.querySelector("[data-profile-id=spare]")?.getAttribute("aria-pressed")).toBe("true");

        // Drag `echo` (first) onto the bottom half of `third` (last).
        dragData.clear();
        const firstRow = page.querySelector<HTMLElement>('[data-profile-row="echo"]')!;
        const lastRow = page.querySelector<HTMLElement>('[data-profile-row="third"]')!;
        vi.spyOn(lastRow, "getBoundingClientRect").mockReturnValue({
            top: 80,
            bottom: 120,
            height: 40,
            left: 0,
            right: 200,
            width: 200,
            x: 0,
            y: 80,
            toJSON: () => ({}),
        });
        firstRow.dispatchEvent(Object.assign(new Event("dragstart", { bubbles: true }), { dataTransfer }));
        lastRow.dispatchEvent(
            Object.assign(new Event("dragover", { bubbles: true, cancelable: true }), { dataTransfer, clientY: 115 }),
        );
        lastRow.dispatchEvent(
            Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer, clientY: 115 }),
        );
        firstRow.dispatchEvent(new Event("dragend", { bubbles: true }));
        flushSync();
        expect(ids()).toEqual(["spare", "third", "echo"]);

        // Dropping a profile removed mid-drag is ignored without altering the live list.
        dragData.clear();
        const midRow = page.querySelector<HTMLElement>('[data-profile-row="third"]')!;
        midRow.dispatchEvent(Object.assign(new Event("dragstart", { bubbles: true }), { dataTransfer }));
        expect(deleteModelProfile("third")).toBe(true);
        flushSync();
        const remainingFirst = page.querySelector<HTMLElement>('[data-profile-row="spare"]')!;
        remainingFirst.dispatchEvent(
            Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer, clientY: 5 }),
        );
        flushSync();
        expect(ids()).toEqual(["spare", "echo"]);
    });

    it("adds, copies right after the source row, and deletes unselected rows from the list", async () => {
        const page = render(ModelProfilesSettings);
        const rowButton = (id: string, label: string) =>
            page.querySelector<HTMLButtonElement>(`[data-profile-row="${id}"] button[aria-label="${label}"]`)!;

        // Select `spare`, then copy unselected `echo`: the copy lands right after `echo` and is selected.
        page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
        flushSync();
        rowButton("echo", language.modelProfiles.copy).click();
        flushSync();
        await tick();
        await tick();
        flushSync();
        expect(settings.modelProfiles.map((profile) => profile.name)).toEqual([
            "Echo",
            language.modelProfiles.copyName("Echo"),
            "Spare",
        ]);
        const copiedId = settings.modelProfiles[1].id;
        expect(page.querySelector(`[data-profile-id="${copiedId}"]`)?.getAttribute("aria-pressed")).toBe("true");
        expect(document.activeElement).toBe(page.querySelector("#model-profile-name"));

        // Add appends a new connection, selects it, and focuses its name input.
        button(page, language.modelProfiles.add).click();
        flushSync();
        await tick();
        await tick();
        flushSync();
        const addedId = settings.modelProfiles[3].id;
        expect(settings.modelProfiles[3].name).toBe(language.modelProfiles.newName);
        expect(page.querySelector(`[data-profile-id="${addedId}"]`)?.getAttribute("aria-pressed")).toBe("true");
        expect(document.activeElement).toBe(page.querySelector("#model-profile-name"));

        // Deleting an unselected row keeps the current selection.
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        rowButton("spare", language.modelProfiles.delete).click();
        await tick();
        flushSync();
        expect(settings.modelProfiles.map((profile) => profile.id)).toEqual(["echo", copiedId, addedId]);
        expect(page.querySelector(`[data-profile-id="${addedId}"]`)?.getAttribute("aria-pressed")).toBe("true");

        // Deleting down to the last remaining connection disables delete and hides reorder buttons.
        vi.mocked(alertConfirm).mockResolvedValue(true);
        rowButton(copiedId, language.modelProfiles.delete).click();
        await tick();
        flushSync();
        rowButton(addedId, language.modelProfiles.delete).click();
        await tick();
        flushSync();
        expect(settings.modelProfiles.map((profile) => profile.id)).toEqual(["echo"]);
        expect(rowButton("echo", language.modelProfiles.delete).disabled).toBe(true);
        expect(page.querySelector(`[aria-label="${language.modelProfiles.moveUp}"]`)).toBeNull();
        expect(page.textContent).toContain(language.modelProfiles.keepOne);
    });
});

it("renders the character set toggles directly in the prompt section", () => {
    settings.providers.banCharacterset = [];
    const page = render(BanCharacterSetSettings);
    expect(page.textContent).toContain(language.banCharacterset);
    const latin = [...page.querySelectorAll("button")].find((button) => button.textContent?.includes("(ABC)"));
    expect(latin).toBeDefined();
    latin!.click();
    flushSync();
    expect(settings.providers.banCharacterset).toEqual(["Latn"]);
});

describe("custom model definitions", () => {
    it("offers every supported format and tokenizer and persists newly exposed numeric codes", () => {
        settings.customModels = [
            {
                id: "xcustom:::test",
                name: "Definition",
                internalId: "test",
                url: "",
                format: 0,
                tokenizer: 1,
                params: "",
                flags: [],
            },
        ];
        const page = render(CustomModelsSettings);
        for (const label of [language.customModels, "Definition"]) {
            [...page.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!.click();
            flushSync();
        }
        const [tokenizer, format] = [...page.querySelectorAll("select")];
        expect([...format.options].map((option) => Number(option.value))).toEqual(Object.values(LLMFormat));
        expect([...tokenizer.options].map((option) => Number(option.value))).toEqual(Object.values(LLMTokenizer));
        for (const code of [10, 12, 15, 16, 19, 20, 21, 22, 23]) {
            changeSelect(format, String(code));
            flushSync();
            expect(settings.customModels[0].format).toBe(code);
        }
        changeSelect(tokenizer, "12");
        flushSync();
        expect(settings.customModels[0].tokenizer).toBe(12);
        expect(
            selectTokenizer({
                aiModel: "xcustom:::test",
                modelTokenizer: settings.customModels[0].tokenizer,
                customTokenizer: "tik",
                pluginTokenizer: "none",
                googleClaudeTokenizing: false,
            }),
        ).toEqual({ kind: "family", family: "cl100k_base" });
    });

    it("edits custom model flags while keeping stored cache and pool flags hidden and intact", () => {
        settings.customModels = [
            {
                id: "xcustom:::claude",
                name: "Custom Claude",
                internalId: "claude-opus-5",
                url: "https://custom.example/v1/messages",
                format: 2,
                tokenizer: 6,
                params: "",
                flags: [LLMFlags.hasCache, LLMFlags.poolSupported],
            },
        ];
        const page = render(CustomModelsSettings);
        for (const label of [language.customModels, "Custom Claude", language.flags]) {
            button(page, label).click();
            flushSync();
        }
        checkFlagEdits(page, () => settings.customModels[0].flags);
    });

    it("does not render token price controls in CustomModelsSettings", () => {
        settings.customModels = [
            {
                id: "xcustom:::plain",
                name: "Plain",
                internalId: "upstream",
                url: "https://custom.example/v1",
                format: 0,
                tokenizer: 0,
                params: "",
                flags: [],
            },
        ];
        const page = render(CustomModelsSettings);
        for (const label of [language.customModels, "Plain"]) {
            button(page, label).click();
            flushSync();
        }
        expect(page.textContent).not.toContain(language.modelProfiles.tokenPricing.title);
        expect(page.textContent).not.toContain(language.modelProfiles.tokenPricing.hint);
    });
});

describe("Custom API connection token prices (ModelProfileEditor)", () => {
    it("shows token price inputs only for reverse_proxy connections, edits/clears prices, warns on partial input/output, and opens by default when priced", () => {
        settings.modelProfiles = [
            normalizeModelProfile({
                id: "echo",
                name: "Echo",
                modelId: "echo_model",
            }),
            normalizeModelProfile({
                id: "proxy",
                name: "My Proxy",
                modelId: "reverse_proxy",
                forceReplaceUrl: "https://proxy.example/v1/chat/completions",
                customProxyRequestModel: "custom-model",
                customAPIFormat: LLMFormat.OpenAICompatible,
            }),
        ];
        const page = render(ModelProfilesSettings);
        // Selected `echo` connection does not show token pricing.
        expect(page.textContent).not.toContain(language.modelProfiles.tokenPricing.title);

        // Select the `reverse_proxy` connection.
        page.querySelector<HTMLElement>("[data-profile-id=proxy]")!.click();
        flushSync();
        expect(page.textContent).toContain(language.modelProfiles.tokenPricing.title);
        // Collapsed by default while no price is set.
        expect(page.textContent).not.toContain(language.modelProfiles.tokenPricing.hint);

        button(page, language.modelProfiles.tokenPricing.title).click();
        flushSync();
        expect(page.textContent).toContain(language.modelProfiles.tokenPricing.hint);

        const accordionBody = button(page, language.modelProfiles.tokenPricing.title).nextElementSibling as HTMLElement;
        const [input, output, cacheRead, cacheWrite] = [
            ...accordionBody.querySelectorAll<HTMLInputElement>("input[type=number]"),
        ];
        const type = (box: HTMLInputElement, value: string) => {
            box.value = value;
            box.dispatchEvent(new Event("input", { bubbles: true }));
            flushSync();
        };
        const prices = () => {
            const p = settings.modelProfiles.find((entry) => entry.id === "proxy")!;
            return {
                inputPricePerMillion: p.inputPricePerMillion,
                outputPricePerMillion: p.outputPricePerMillion,
                cacheReadPricePerMillion: p.cacheReadPricePerMillion,
                cacheWritePricePerMillion: p.cacheWritePricePerMillion,
            };
        };
        const none = {
            inputPricePerMillion: undefined,
            outputPricePerMillion: undefined,
            cacheReadPricePerMillion: undefined,
            cacheWritePricePerMillion: undefined,
        };
        expect(prices()).toEqual(none);
        expect(page.textContent).not.toContain(language.modelProfiles.tokenPricing.incomplete);

        type(input, "3");
        expect(prices()).toEqual({ ...none, inputPricePerMillion: 3 });
        expect(page.textContent).toContain(language.modelProfiles.tokenPricing.incomplete);
        type(output, "15");
        type(cacheRead, "0.3");
        type(cacheWrite, "3.75");
        expect(prices()).toEqual({
            inputPricePerMillion: 3,
            outputPricePerMillion: 15,
            cacheReadPricePerMillion: 0.3,
            cacheWritePricePerMillion: 3.75,
        });
        expect(page.textContent).not.toContain(language.modelProfiles.tokenPricing.incomplete);

        type(cacheRead, "");
        type(cacheWrite, "-1");
        type(output, "");
        expect(prices()).toEqual({ ...none, inputPricePerMillion: 3 });
        expect(page.textContent).toContain(language.modelProfiles.tokenPricing.incomplete);
        type(input, "0");
        type(output, "0");
        expect(prices()).toEqual({ ...none, inputPricePerMillion: 0, outputPricePerMillion: 0 });
        expect(page.textContent).not.toContain(language.modelProfiles.tokenPricing.incomplete);

        // Re-rendering with a configured price opens the token prices accordion by default.
        const reopened = render(ModelProfilesSettings);
        reopened.querySelector<HTMLElement>("[data-profile-id=proxy]")!.click();
        flushSync();
        expect(reopened.textContent).toContain(language.modelProfiles.tokenPricing.hint);
    });
});

describe("a connection's dynamic section compaction (ModelProfileEditor)", () => {
    const copy = language.dynamicCompaction;
    const stored = (id: string) => settings.modelProfiles.find((entry) => entry.id === id)!.dynamicCompaction;
    const row = (page: HTMLElement, name: string) =>
        page.querySelector<HTMLElement>(`[data-dynamic-compaction="${name}"]`)!;
    const choose = (page: HTMLElement, name: string, value: string) => {
        changeSelect(row(page, name).querySelector("select")!, value);
        flushSync();
    };
    const box = (page: HTMLElement, name: string) => row(page, name).querySelector<HTMLInputElement>("input")!;

    it("inherits until a limit is set, keeps no limit apart from inheriting, and stores nothing once all is inherited", () => {
        const page = render(ModelProfilesSettings);
        expect(page.textContent).not.toContain(copy.connectionHelp);
        button(page, copy.title).click();
        flushSync();
        expect(page.textContent).toContain(copy.connectionHelp);
        for (const name of ["patchCount", "itemChanges", "stalePercent", "patchTokens", "onCacheExpiry"]) {
            expect(row(page, name).querySelector("select")!.value, name).toBe("inherit");
        }
        expect(stored("echo")).toBeUndefined();

        choose(page, "patchCount", "limit");
        expect(stored("echo")).toEqual({ patchCount: 20 });
        const count = box(page, "patchCount");
        count.value = "6";
        count.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        choose(page, "stalePercent", "off");
        choose(page, "onCacheExpiry", "off");
        expect(stored("echo")).toEqual({ patchCount: 6, stalePercent: null, onCacheExpiry: false });

        // The other connection still inherits, and coming back shows what this one stored.
        page.querySelector<HTMLElement>("[data-profile-id=spare]")!.click();
        flushSync();
        expect(stored("spare")).toBeUndefined();
        page.querySelector<HTMLElement>("[data-profile-id=echo]")!.click();
        flushSync();
        expect(box(page, "patchCount").value).toBe("6");
        expect(row(page, "stalePercent").querySelector("select")!.value).toBe("off");
        expect(row(page, "onCacheExpiry").querySelector("select")!.value).toBe("off");

        for (const name of ["patchCount", "stalePercent", "onCacheExpiry"]) choose(page, name, "inherit");
        expect(stored("echo")).toBeUndefined();
        expect(JSON.stringify(settings.modelProfiles)).not.toContain("dynamicCompaction");
    });

    it("shows the settings in Korean", async () => {
        await changeLanguage("ko");
        const page = render(ModelProfilesSettings);
        button(page, "동적 구간 자동 압축").click();
        flushSync();
        const select = row(page, "stalePercent").querySelector("select")!;
        expect(row(page, "stalePercent").querySelector("label")!.textContent).toBe("구정보 비율 (%)");
        expect([...select.options].map((option) => option.textContent?.trim())).toEqual([
            "상속",
            "기준 설정",
            "제한 없음",
        ]);
    });
});

describe("the Prompt page", () => {
    function openBias() {
        const page = render(PromptPresetSettings);
        button(page, language.others).click();
        flushSync();
        const accordion = button(page, "Bias");
        accordion.click();
        flushSync();
        const panel = accordion.parentElement!;
        return { panel, upload: panel.querySelector(".lucide-hard-drive-upload")!.closest("button")! };
    }

    it.each(['[["hello",5],[1234,-100]]', "[null]", '[["hello","5"]]', '[["hello",1e400]]', "{}", "["])(
        "rejects invalid Bias JSON %s and leaves the preset's existing entries intact",
        async (text) => {
            editedPreset.bias = [["keep", 3]];
            vi.spyOn(util, "selectSingleFile").mockResolvedValueOnce({
                name: "bias.json",
                data: new TextEncoder().encode(text),
            });
            openBias().upload.click();
            await tick();
            expect(editedPreset.bias).toEqual([["keep", 3]]);
            expect(alertError).toHaveBeenCalledWith(language.errors.invalidBias);
        },
    );

    it("imports valid Bias pairs into the preset that opened the file picker", async () => {
        settings.presets.push(normalizePreset({ id: "p2", bias: [["keep", 1]] }));
        vi.spyOn(util, "selectSingleFile").mockResolvedValueOnce({
            name: "bias.json",
            data: new TextEncoder().encode('[["hello",0.5],["strong ban",-101]]'),
        });
        openBias().upload.click();
        selectPreset("p2");
        await tick();
        expect(settings.presets[0].bias).toEqual([
            ["hello", 0.5],
            ["strong ban", -101],
        ]);
        expect(editedPreset.bias).toEqual([["keep", 1]]);
        expect(alertError).not.toHaveBeenCalled();
    });

    it("keeps a Bias row valid while its weight is cleared for editing", () => {
        editedPreset.bias = [["keep", 3]];
        const input = openBias().panel.querySelector<HTMLInputElement>('input[type="number"]')!;
        input.focus();
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        expect(input.value).toBe("");
        expect(editedPreset.bias).toEqual([["keep", 3]]);
        input.value = "-5";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        expect(editedPreset.bias).toEqual([["keep", -5]]);
    });

    it("edits Ooba sampling while keeping unused preset fields hidden and intact", () => {
        settings.modelProfiles[0].modelId = "mancer";
        const ooba = { top_a: 0.42, skip_special_tokens: false, formating: { useName: true } };
        editedPreset.ooba = normalizePreset({ ooba }).ooba;
        const page = render(PromptPresetSettings);
        for (const label of ["Top A", "Skip Special Tokens", "Use Name Prefix"]) {
            expect(page.textContent).not.toContain(label);
        }
        page.querySelector<HTMLInputElement>('input[alt="Ban EOS Token"]')!.click();
        flushSync();
        expect(settings.presets[0].ooba).toMatchObject({ ...ooba, ban_eos_token: true });
    });

    it("puts an unticked Ooba text back in the preset it was typed for, never in another one", () => {
        settings.modelProfiles[0].modelId = "ooba";
        settings.presets.push(normalizePreset({ id: "p2" }));
        settings.presets[0].reverseProxyOobaArgs = { mode: "instruct", negative_prompt: "No purple prose" };
        settings.presets[1].reverseProxyOobaArgs = { mode: "instruct", negative_prompt: null };
        const page = render(PromptPresetSettings);
        const clickBox = () => {
            const accordion = button(page, "Ooba Settings");
            if (accordion.getAttribute("aria-expanded") === "false") accordion.click();
            flushSync();
            [...page.querySelectorAll("span")]
                .find((label) => label.textContent === "negative_prompt")!
                .nextElementSibling!.querySelector<HTMLInputElement>('input[type="checkbox"]')!
                .click();
            flushSync();
        };
        const texts = () => settings.presets.map((preset) => preset.reverseProxyOobaArgs.negative_prompt);
        clickBox();
        expect(texts()).toEqual([null, null]);
        clickBox();
        expect(texts()).toEqual(["No purple prose", null]);
        clickBox();
        selectPreset("p2");
        flushSync();
        clickBox();
        expect(texts()).toEqual([null, ""]);
    });

    it("starts the template with the old texts in the order in force when Use Prompt Template is ticked", () => {
        const texts = { mainPrompt: "Main rules", jailbreak: "Extra rules", globalNote: "Last note" };
        settings.providers.additionalPrompt = "Act as {{char}}.";
        settings.presets.push(
            normalizePreset({
                id: "p2",
                ...texts,
                promptPreprocess: true,
                formatingOrder: [
                    "personaPrompt",
                    "description",
                    "main",
                    "chats",
                    "jailbreak",
                    "lastChat",
                    "globalNote",
                    "authorNote",
                    "lorebook",
                ],
            }),
        );
        selectPreset("p2");
        const page = render(PromptPresetSettings);
        button(page, language.others).click();
        flushSync();
        button(page, language.promptTemplate).click();
        flushSync();
        page.querySelector<HTMLInputElement>(`input[alt="${language.usePromptTemplate}"]`)!.click();
        flushSync();
        expect(editedPreset.promptTemplate).toEqual([
            { type: "persona" },
            { type: "description" },
            { type: "plain", type2: "main", role: "system", text: "Main rules\nAct as {{char}}." },
            { type: "chat", rangeStart: 0, rangeEnd: -1 },
            { type: "jailbreak", type2: "normal", role: "system", text: "Extra rules" },
            { type: "chat", rangeStart: -1, rangeEnd: "end" },
            { type: "plain", type2: "globalNote", role: "system", text: "Last note" },
            { type: "authornote" },
            { type: "lorebook" },
        ]);
        expect(settings.presets[1]).toMatchObject(texts);
    });

    it("initializes text to an empty string when a persona item is switched to chatML through the type select", () => {
        activePreset.promptTemplate = [{ type: "persona" }];
        const page = render(PromptPresetSettings);
        [...page.querySelectorAll("button")].find((button) => button.textContent?.trim() === language.prompt)!.click();
        flushSync();
        const header = [...page.querySelectorAll<HTMLElement>('[draggable="true"]')].find(
            (item) => item.textContent?.trim() === language.formating.personaPrompt,
        )!;
        header.click();
        flushSync();
        const typeSelect = [...header.parentElement!.querySelectorAll("select")].find((select) =>
            [...select.options].some((option) => option.value === "chatML"),
        )!;
        expect(typeSelect.value).toBe("persona");
        changeSelect(typeSelect, "chatML");
        flushSync();
        expect(activePreset.promptTemplate[0]).toMatchObject({ type: "chatML", text: "" });
    });

    it("names the selected prompt preset, opens the prompt list, and shows no model selector", () => {
        const page = render(PromptPresetSettings);
        expect(page.querySelector("h2")?.textContent).toBe("Prompt");
        expect(page.textContent).toContain("Prompt One");
        expect(page.textContent).not.toContain("Model One");
        // Connections owns the profile's context size. The prompt override starts disabled.
        const numbers = [...page.querySelectorAll<HTMLInputElement>("input[type=number]")].map((input) => input.value);
        expect(numbers).toContain("300");
        expect(numbers).not.toContain("9000");

        page.querySelector<HTMLElement>(".lucide-list")!.closest("button")!.click();
        expect(get(openPresetList)).toBe(true);
        expect(get(openModelPresetList)).toBe(false);
        expect(activePreset.id).toBe("p1");
    });

    it("a field's popup writes the tab's preset it opened on, not the open chat's; a selection change while it is open discards it, even between presets with the same text", async () => {
        vi.useFakeTimers();
        const previousPopup = { ...popUpEditorStore };
        try {
            installFlatDatabaseWithChats({
                characters: [
                    {
                        chaId: "c",
                        type: "character",
                        name: "C",
                        chats: [{ id: "chat", name: "chat", message: [], localLore: [], promptPresetId: "bound" }],
                    },
                ],
                botPresets: [
                    { id: "bound", name: "Bound", moduleIntergration: "" },
                    { id: "tab", name: "Tab", moduleIntergration: "" },
                ],
                useLegacyGUI: false,
            } as any);
            selectPreset("tab");
            selectCharacter("c");
            selectChat("c", "chat");
            setChatOpen(true);
            // The open chat runs with its `bound`; the page edits the tab's `tab`.
            expect(activePreset.id).toBe("bound");
            expect(editedPreset.id).toBe("tab");
            const page = render(PromptPresetSettings);
            const button = (name: string) =>
                [...page.querySelectorAll("button")].find((button) => button.textContent?.trim() === name)!;
            button(language.others).click();
            flushSync();
            button(language.moduleIntergration).click();
            flushSync();
            const openPopup = () => {
                const area = [...page.querySelectorAll("textarea")].find((area) =>
                    area.closest("div.relative")?.querySelector("button"),
                )!;
                area.parentElement!.querySelector("button")!.click();
                flushSync();
                expect(popUpEditorStore).toMatchObject({ open: true, value: "" });
            };
            const closePopupWith = async (text: string) => {
                popUpEditorStore.value = text;
                closePopupEditorSession(popUpEditorStore.sessionId);
                await vi.advanceTimersByTimeAsync(100);
                flushSync();
                await vi.advanceTimersByTimeAsync(0);
                flushSync();
            };
            const moduleIntegrations = () => settings.presets.map((preset) => [preset.id, preset.moduleIntergration]);

            // The tab's preset is shown; the tab's selection moves to `bound` while its popup is open,
            // and `bound` (also "") is shown next, so the bound value alone would not notice.
            openPopup();
            popUpEditorStore.value = "typed for the tab preset";
            selectPreset("bound");
            flushSync();
            expect(editedPreset.id).toBe("bound");
            await closePopupWith("typed for the tab preset");
            expect(moduleIntegrations()).toEqual([
                ["bound", ""],
                ["tab", ""],
            ]);

            // Without a change the popup writes the shown preset (the tab's, while the open chat still
            // binds `bound`), also across a refresh of the preset list (another client renamed it) that
            // keeps its id.
            selectPreset("tab");
            flushSync();
            expect(activePreset.id).toBe("bound");
            openPopup();
            const refreshed = JSON.parse(JSON.stringify(settings.presets));
            refreshed[1].name = "Tab, renamed";
            applyRaw("presets", refreshed);
            flushSync();
            await vi.advanceTimersByTimeAsync(100);
            flushSync();
            expect(popUpEditorStore.open).toBe(true);
            await closePopupWith("typed for the tab preset");
            expect(moduleIntegrations()).toEqual([
                ["bound", ""],
                ["tab", "typed for the tab preset"],
            ]);
        } finally {
            popUpEditorStore.open = false;
            await vi.advanceTimersByTimeAsync(100);
            Object.assign(popUpEditorStore, previousPopup);
            vi.useRealTimers();
        }
    });
});

describe("settings lists with a bound chat open", () => {
    afterEach(() => selectCharacter(null));

    it.each(["prompt", "model"] as const)(
        "a %s settings pick selects for the page and its edits; an explicit chat list binds without selecting",
        (kind) => {
            installFlatDatabaseWithChats({
                characters: [
                    {
                        chaId: "c",
                        type: "character",
                        name: "C",
                        chats: [
                            {
                                id: "chat",
                                name: "Chat",
                                message: [],
                                localLore: [],
                                promptPresetId: "p1",
                                modelPresetId: "m1",
                            },
                        ],
                    },
                ],
                botPresets: [
                    { id: "p1", name: "Prompt One", temperature: 80, maxResponse: 300 },
                    { id: "p2", name: "Prompt Two", temperature: 50, maxResponse: 600 },
                ],
                modelPresets: [
                    normalizeModelPreset({
                        id: "m1",
                        name: "Model One",
                        mainSlot: { profileId: "echo" },
                        subSlot: { profileId: "echo" },
                    }),
                    normalizeModelPreset({
                        id: "m2",
                        name: "Model Two",
                        mainSlot: { profileId: "spare" },
                        subSlot: { profileId: "spare" },
                    }),
                ],
                modelProfiles: [
                    normalizeModelProfile({ id: "echo", name: "Echo", modelId: "echo_model", maxContext: 4000 }),
                    normalizeModelProfile({ id: "spare", name: "Spare", modelId: "echo_model", maxContext: 16000 }),
                ],
                useLegacyGUI: false,
            });
            const ref = { chaId: "c", chatId: "chat" };
            const isPrompt = kind === "prompt";
            selectPreset("p1");
            selectModelPreset(isPrompt ? "m2" : "m1");
            selectCharacter("c");
            selectChat("c", "chat");
            setChatOpen(true);
            const bindingBefore = chatBindingIds(ref);
            const boundBefore = JSON.stringify([settings.presets[0], settings.modelPresets[0]]);
            const field = isPrompt ? "promptPresetId" : "modelPresetId";
            const selectionKey = isPrompt ? "presetId" : "modelPresetId";
            const page = render(isPrompt ? PromptPresetSettings : ModelSettings);
            page.querySelector<HTMLElement>(".lucide-list")!.closest("button")!.click();
            expect(get(isPrompt ? openPresetList : openModelPresetList)).toBe(true);

            const list = document.createElement("div");
            document.body.append(list);
            mounted.push(mount(BotPreset, { target: list, props: { kind } }));
            flushSync();
            expect(list.textContent).not.toContain("For this chat");
            const pickSecond = (target: HTMLElement) => {
                const label = [...target.querySelectorAll("span")].find(
                    (span) => span.textContent?.trim() === (isPrompt ? "Prompt Two" : "Model Two"),
                );
                expect(label, "the second preset's list row").toBeDefined();
                label!.closest("button")!.click();
            };
            pickSecond(list);
            flushSync();
            expect(selection[selectionKey]).toBe(isPrompt ? "p2" : "m2");
            expect(chatBindingIds(ref)).toEqual(bindingBefore);
            expect(page.textContent).toContain(isPrompt ? "Prompt Two" : "Model Two");
            expect(page.textContent).not.toContain("Not this chat's");
            if (isPrompt) {
                const input = [...page.querySelectorAll<HTMLInputElement>("input[type=number]")].find(
                    (input) => input.value === "600",
                )!;
                expect(input).toBeDefined();
                input.value = "777";
                input.dispatchEvent(new Event("input", { bubbles: true }));
                flushSync();
                expect(settings.presets[1].maxResponse).toBe(777);

                // The chat runs on m1. Enabling the override takes m2's size from the tab.
                expect(activeMainProfile.maxContext).toBe(4000);
                page.querySelector<HTMLInputElement>('[data-setting-id="params.maxContextOverride"] input')!.click();
                flushSync();
                expect(settings.presets[1]).toMatchObject({ maxContextOverride: true, maxContextOverrideSize: 16000 });
                expect(
                    page.querySelector<HTMLInputElement>('[data-setting-id="params.maxContextOverrideSize"] input')
                        ?.value,
                ).toBe("16000");
            } else {
                const main = page.querySelector<HTMLSelectElement>("[data-model-slot=model] select")!;
                expect(main.value).toBe("profile:spare");
                changeSelect(main, "profile:echo");
                flushSync();
                expect(settings.modelPresets[1].mainSlot).toEqual({ profileId: "echo" });
            }
            expect(JSON.stringify([settings.presets[0], settings.modelPresets[0]])).toBe(boundBefore);

            // A new list with an explicit chat target has the opposite ownership: bind, leave the tab.
            selectPreset("p1");
            selectModelPreset("m1");
            const chatList = document.createElement("div");
            document.body.append(chatList);
            mounted.push(mount(BotPreset, { target: chatList, props: { kind, chatRef: ref } }));
            flushSync();
            expect(chatList.textContent).toContain("For this chat: Chat");
            pickSecond(chatList);
            flushSync();
            expect(chatBindingIds(ref)).toEqual({ ...bindingBefore, [field]: isPrompt ? "p2" : "m2" });
            expect([selection.presetId, selection.modelPresetId]).toEqual(["p1", "m1"]);
        },
    );
});
