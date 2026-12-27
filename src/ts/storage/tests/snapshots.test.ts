import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The snapshot builders (`snapshots.svelte.ts`) that serve the legacy whole-database shape now that
// the aggregate is gone. Each answers a fresh plain object built from the records: `rootSnapshot`
// (every root name as an own key, `undefined` kept, no `proxyKey` since the model profiles removed
// it, the three selection indexes), `buildDatabaseSubset` (the plugin `getDatabase`: the 23 allowed
// keys, the characters with their chats, the persona index, a hook's preset for the preset keys, an
// own `__proto__` storage key kept as data), `buildSettingsReport` (the bug-report export: listed
// numbers, switches, built-in choices and model ids, with `meta`), and `buildBackupInventory`
// (chat-free character asset fields and the five settings). The model fields of the fixture live in
// the model presets' main profiles. The report is checked with a marker written into every settings
// field: only the choices listed here may carry it. The builders are checked to be detached (a write
// into a result changes and queues nothing) and untracked (a read inside a `$derived` repairs a stale
// selection without throwing).

const held = vi.hoisted(() => ({
    asset: null as null | ((path: string) => void),
}));

vi.mock("../../globalApi.svelte", async () =>
    (await import("../../tests/globalApiMock")).createGlobalApiMock({
        saveAsset: vi.fn(() => new Promise<string>((resolve) => (held.asset = resolve))),
    }),
);
vi.mock("../../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../../process/files/inlays", () => ({ reencodeImage: vi.fn(async (data: Uint8Array) => data) }));
vi.mock("../serverAuth", () => ({
    authFetch: vi.fn(),
    getNodeServerProxyAuth: vi.fn(async () => "token"),
    ensureAuth: vi.fn(async () => undefined),
}));

import { maskSecrets } from "../../../../shared/llmSecrets.ts";
import { SECTION_FIELDS } from "../../../../shared/sections.ts";
import { mirrorFields } from "../llmSecrets.svelte";
import { normalizeModelPresets, normalizeModelProfiles, plainClone } from "../../../../shared/presets.ts";
import { characterList } from "../characterStore.svelte";
import { findChat } from "../chatStore.svelte";
import { resetRecords, setRecordWriteListener } from "../records.svelte";
import * as records from "../records.svelte";
import { selection, selectLoreBookPage, selectPersona, selectPreset } from "../selection.svelte";
import {
    activeMainProfile,
    activePreset,
    readSettingsRoot,
    SETTINGS_ROOT_KEYS,
    selectedPresetIndex,
    settings,
    writeSettingsRoot,
} from "../settingsViews.svelte";
import { buildBackupInventory, buildDatabaseSubset, buildSettingsReport, rootSnapshot } from "../snapshots.svelte";
import { evaluateInDerived } from "./derivedProbe.svelte";
import { installFlatDatabaseWithChats } from "./installFlatDatabase";

type AnyRecord = Record<string, any>;

/** The plugin API's `allowedDbKeys` (`plugins.svelte.ts`), the contract the subset serves. */
const ALLOWED_DB_KEYS = [
    "characters",
    "modules",
    "enabledModules",
    "moduleIntergration",
    "personas",
    "plugins",
    "pluginCustomStorage",
    "temperature",
    "askRemoval",
    "maxContext",
    "maxResponse",
    "frequencyPenalty",
    "PresensePenalty",
    "theme",
    "textTheme",
    "lineHeight",
    "seperateModelsForAxModels",
    "seperateModels",
    "customCSS",
    "guiHTML",
    "colorSchemeName",
    "selectedPersona",
    "characterOrder",
] as const;

/** The settings the bug report may carry as text: ids of built-in choices and model ids. */
const REPORTED_CHOICES = [
    "language",
    "theme",
    "textTheme",
    "colorSchemeName",
    "heightMode",
    "font",
    "promptDiffPrefs",
    "newMessageButtonStyle",
    "streamingDisplayOptimizationMode",
    "newChatBinding",
    "keepSessionAlive",
    "contextMeterTurnUnit",
    "progressIndicatorPosition",
    "chatNavStyle",
    "nanogptSubscriptionState",
    "gptVisionQuality",
    "ollamaThinkingMode",
    "vertexRegion",
    "banCharacterset",
    "translator",
    "translatorType",
    "translatorInputLanguage",
    "llmTranslationTarget",
    "inlayImageFormat",
    "inlayImageQuality",
    "emotionProcesser",
    "sdProvider",
    "NAIImgModel",
    "dallEQuality",
    "stabilityModel",
    "stabllityStyle",
    "falModel",
    "ImagenModel",
    "ImagenImageSize",
    "ImagenAspectRatio",
    "ImagenPersonGeneration",
    "formatingOrder",
    "groupOtherBotRole",
    "thinkingType",
    "deepseekThinkingType",
    "adaptiveThinkingEffort",
    "deepseekReasoningEffort",
    "aiModel",
    "subModel",
    "seperateModels",
    "currentPluginProvider",
    "openrouterRequestModel",
    "openrouterProvider",
    "systemRoleReplacement",
    "instructChatTemplate",
    "modelTools",
    "nanogptRequestModel",
    "nanogptRequestModelName",
    "nanogptProvider",
    "ollamaModel",
    "ollamaModelName",
    "ollamaModelSource",
    "ollamaInputMode",
    "ollamaCloudModel",
    "ollamaCloudModelName",
    "customTokenizer",
];

const chat = (id: string) => ({ id, name: id, message: [{ chatId: `${id}-m1`, role: "user", data: "hi" }] });

function fixture(): AnyRecord {
    return {
        characters: [
            {
                chaId: "c1",
                type: "character",
                name: "Alice",
                image: "img-alice",
                emotionImages: [["happy", "asset-happy"]],
                additionalAssets: [["a1", "asset-a1", "png"]],
                desc: "A description",
                chats: [chat("k")],
                chatPage: 0,
            },
            {
                chaId: "g1",
                type: "group",
                name: "Group",
                image: "img-group",
                characters: ["c1"],
                chats: [chat("kg")],
                chatPage: 0,
            },
        ],
        botPresets: [
            { id: "a", name: "A", temperature: 40, moduleIntergration: "mod-a" },
            { id: "b", name: "B", temperature: 60 },
        ],
        // The model presets of the same ids; their main slots name the profiles `pa` and `pb`.
        modelPresets: normalizeModelPresets([
            { id: "a", name: "A", mainSlot: { profileId: "pa" }, subSlot: { profileId: "pa" } },
            { id: "b", name: "B", mainSlot: { profileId: "pb" }, subSlot: { profileId: "pb" } },
        ]),
        modelProfiles: normalizeModelProfiles([
            { id: "pa", name: "PA", modelId: "model-a", maxContext: 1234 },
            { id: "pb", name: "PB", modelId: "model-b", maxContext: 5678 },
        ]),
        personas: [
            { id: "p1", name: "Ann", icon: "icon-ann", personaPrompt: "pp1", note: "" },
            { id: "p2", name: "Bob", icon: "icon-bob", personaPrompt: "pp2", note: "" },
        ],
        theme: "dark",
        textTheme: "standard",
        didFirstSetup: true,
        customBackground: "asset-bg",
        hypaV3: true,
        openAIKey: "sk-secret-in-record",
        claudeAPIKey: "",
        characterOrder: ["c1", { name: "folder", data: ["g1"], color: "", id: "f1" }],
        pluginCustomStorage: JSON.parse('{"__proto__": {"evil": 1}, "plain": 2}'),
        modules: [],
        plugins: [],
        enabledModules: [],
        loreBook: [{ name: "L0", data: [] }],
        inputHooks: [
            { id: "h1", name: "Private", type: "draft", prompt: "private hook prompt", model: { mode: "inherit" } },
        ],
    };
}

/** The record kinds a write notified, in order (the save loop's hook). */
let notified: string[] = [];

function boot() {
    installFlatDatabaseWithChats(fixture());
    notified = [];
    setRecordWriteListener((kind) => notified.push(kind));
}

beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    selectPreset("");
    selectPersona("");
    selectLoreBookPage(0);
});

afterEach(() => {
    setRecordWriteListener(null);
    resetRecords();
});

describe("rootSnapshot", () => {
    it("holds every root name as an own key (an unset one as undefined), no proxyKey, and the three selection indexes", () => {
        boot();
        const snapshot = rootSnapshot();
        for (const key of SETTINGS_ROOT_KEYS) {
            expect(Object.hasOwn(snapshot, key), key).toBe(true);
            expect(snapshot[key], key).toEqual(plainClone(readSettingsRoot(key)));
        }
        const unset = SETTINGS_ROOT_KEYS.filter((key) => readSettingsRoot(key) === undefined);
        expect(unset.length).toBeGreaterThan(0);
        for (const key of unset) {
            expect(Object.hasOwn(snapshot, key), key).toBe(true);
            expect(snapshot[key], key).toBeUndefined();
        }
        expect(Object.hasOwn(snapshot, "proxyKey")).toBe(false);
        expect(snapshot.botPresetsId).toBe(0);
        expect(snapshot.selectedPersona).toBe(0);
        expect(snapshot.loreBookPage).toBe(0);
        expect(Object.hasOwn(snapshot, "characters")).toBe(false);
        // The selection travels as indexes.
        selectPreset("b");
        selectPersona("p2");
        const again = rootSnapshot();
        expect(again.botPresetsId).toBe(1);
        expect(again.selectedPersona).toBe(1);
        expect(again.temperature).toBe(60);
        expect(again.username).toBe("Bob");
        expect(notified).toEqual([]);
    });

    it("is plain detached data: a write into it changes no record and queues nothing", () => {
        boot();
        const snapshot = rootSnapshot();
        expect(Object.getOwnPropertyDescriptor(snapshot, "temperature")).toHaveProperty("value", 40);
        (snapshot.botPresets as AnyRecord[])[0].name = "renamed in the snapshot";
        (snapshot.personas as AnyRecord[])[0].name = "renamed too";
        (snapshot.characterOrder as unknown[]).push("stray");
        snapshot.theme = "light";
        expect(settings.presets[0].name).toBe("A");
        expect(settings.personas[0].name).toBe("Ann");
        expect(plainClone(settings.characterOrder)).toEqual(fixture().characterOrder);
        expect(settings.ui.theme).toBe("dark");
        expect(notified).toEqual([]);
        // Two snapshots share nothing.
        expect(rootSnapshot().botPresets).not.toBe(snapshot.botPresets);
    });

    it("reads untracked: inside a $derived it repairs a stale selection without a tracked write", () => {
        boot();
        selectPreset("gone");
        selectPersona("gone");
        const indexes = evaluateInDerived(() => {
            const snapshot = rootSnapshot();
            return [snapshot.botPresetsId, snapshot.selectedPersona, snapshot.temperature];
        });
        expect(indexes).toEqual([0, 0, 40]);
        expect(selection.presetId).toBe("a");
        expect(selection.personaId).toBe("p1");
        expect(notified).toEqual([]);
    });
});

describe("buildDatabaseSubset (the plugin getDatabase)", () => {
    it("keeps absent and non-record collection values undefined as the settings views do", () => {
        records.initializeRecords({ plugins: null, personas: false, pluginStorage: null });
        const copy = buildDatabaseSubset(["modules", "plugins", "personas", "pluginCustomStorage"], null);
        expect(copy).toStrictEqual({
            modules: undefined,
            plugins: undefined,
            personas: undefined,
            pluginCustomStorage: undefined,
        });
    });

    it("answers every allowed key: the characters with their chats (archived groups left out, also from the order), the persona index, the selected preset's fields, and the rest by root name", () => {
        boot();
        selectPersona("p2");
        const subset = buildDatabaseSubset(ALLOWED_DB_KEYS, null) as AnyRecord;
        expect(Object.keys(subset).sort()).toEqual([...ALLOWED_DB_KEYS].sort());
        expect(subset.characters.map((entry: AnyRecord) => entry.chaId)).toEqual(["c1"]);
        expect(subset.characters.map((entry: AnyRecord) => entry.chats.map((c: AnyRecord) => c.id))).toEqual([["k"]]);
        expect(subset.characters.map((entry: AnyRecord) => entry.chatPage)).toEqual([0]);
        expect(subset.selectedPersona).toBe(1);
        expect(subset.temperature).toBe(40);
        expect(subset.maxContext).toBe(1234);
        expect(subset.moduleIntergration).toBe("mod-a");
        expect(subset.theme).toBe("dark");
        expect(subset.textTheme).toBe("standard");
        expect(subset.characterOrder).toEqual(["c1", { name: "folder", data: [], color: "", id: "f1" }]);
        expect(subset.personas.map((entry: AnyRecord) => entry.name)).toEqual(["Ann", "Bob"]);
        expect(subset.modules).toEqual([]);
        expect(subset.plugins).toEqual([]);
        // A requested key the records do not hold is an own `undefined` key.
        expect(Object.hasOwn(subset, "guiHTML")).toBe(true);
        expect(subset.guiHTML).toBeUndefined();
        expect(notified).toEqual([]);
    });

    it("keeps an own __proto__ key of the plugin storage as data", () => {
        boot();
        const subset = buildDatabaseSubset(["pluginCustomStorage"], null) as AnyRecord;
        const storage = subset.pluginCustomStorage;
        expect(Object.hasOwn(storage, "__proto__")).toBe(true);
        expect(Object.hasOwn(storage, "plain")).toBe(true);
        expect(storage.plain).toBe(2);
        expect(Object.getPrototypeOf(storage)).toBe(Object.prototype);
        expect(JSON.parse(JSON.stringify(storage))).toEqual(JSON.parse('{"__proto__": {"evil": 1}, "plain": 2}'));
    });

    it.each(['{"x":1}', "null", "42"])("keeps an own __proto__ value of %s in detached records", (value) => {
        const extension = () => JSON.parse(`{"__proto__":${value}}`);
        const raw = fixture();
        raw.characters[0].extentions = extension();
        raw.characters[0].globalLore = [{ extentions: extension() }];
        raw.plugins = [{ name: "Example", realArg: extension() }];
        raw.modules = [{ id: "mod", lorebook: [{ extentions: extension() }] }];
        raw.personas[0].module = { id: "persona-mod", lorebook: [{ extentions: extension() }] };
        raw.enabledModules = ["mod"];
        raw.loreBook = [{ name: "L0", data: [{ extentions: extension() }] }];
        installFlatDatabaseWithChats(raw);

        const subset = buildDatabaseSubset(
            ["characters", "plugins", "modules", "personas", "enabledModules", "loreBook"],
            null,
        ) as AnyRecord;
        expect(subset.enabledModules).toEqual(["mod"]);
        for (const record of [
            subset.characters[0].extentions,
            subset.characters[0].globalLore[0].extentions,
            subset.plugins[0].realArg,
            subset.modules[0].lorebook[0].extentions,
            subset.personas[0].module.lorebook[0].extentions,
            subset.loreBook[0].data[0].extentions,
        ]) {
            expect(Object.hasOwn(record, "__proto__")).toBe(true);
            expect(Object.getPrototypeOf(record)).toBe(Object.prototype);
            expect(record["__proto__"]).toEqual(JSON.parse(value));
        }
    });

    it("reads a hook's presets for the preset keys, each from its owner, whatever is selected, and never redirects a gone one", () => {
        boot();
        expect(selection.presetId).toBe("a");
        expect(selection.modelPresetId).toBe("a");
        const keys = ["temperature", "maxContext", "theme", "selectedPersona"];
        const hooked = buildDatabaseSubset(keys, { presetId: "b", modelPresetId: "b" }) as AnyRecord;
        expect(hooked).toEqual({ temperature: 60, maxContext: 5678, theme: "dark", selectedPersona: 0 });
        // The pair is independent: the prompt preset `b` with the model preset `a`.
        expect(buildDatabaseSubset(keys, { presetId: "b", modelPresetId: "a" })).toMatchObject({
            temperature: 60,
            maxContext: 1234,
        });
        expect(selection.presetId).toBe("a");
        expect(selection.modelPresetId).toBe("a");
        expect(activePreset.temperature).toBe(40);
        expect(activeMainProfile.maxContext).toBe(1234);
        // A missing preset does not fall back to another preset of its kind.
        const gone = buildDatabaseSubset(["temperature", "maxContext"], {
            presetId: "gone",
            modelPresetId: "a",
        }) as AnyRecord;
        expect(Object.hasOwn(gone, "temperature")).toBe(true);
        expect(gone.temperature).toBeUndefined();
        expect(gone.maxContext).toBe(1234);
        const modelGone = buildDatabaseSubset(["temperature", "maxContext"], {
            presetId: "a",
            modelPresetId: "gone",
        }) as AnyRecord;
        expect(modelGone.temperature).toBe(40);
        expect(Object.hasOwn(modelGone, "maxContext")).toBe(true);
        expect(modelGone.maxContext).toBeUndefined();
    });

    it("is detached: a write into the subset changes no record, no chat, and queues nothing", () => {
        boot();
        const subset = buildDatabaseSubset(ALLOWED_DB_KEYS, null) as AnyRecord;
        subset.characters[0].name = "renamed in the subset";
        subset.characters[0].chats[0].message.push({ chatId: "z", role: "char", data: "Z" });
        subset.personas[0].name = "renamed too";
        subset.characterOrder.push("stray");
        subset.pluginCustomStorage.plain = 3;
        expect(characterList()[0].name).toBe("Alice");
        expect(findChat({ chaId: "c1", chatId: "k" })!.message).toHaveLength(1);
        expect(settings.personas[0].name).toBe("Ann");
        expect(plainClone(settings.characterOrder)).toEqual(fixture().characterOrder);
        expect((settings.pluginStorage as AnyRecord).plain).toBe(2);
        expect(notified).toEqual([]);
    });
});

describe("buildSettingsReport", () => {
    it.each([
        ["text", "PRIVATE-MARKER"],
        ["nested text", ["PRIVATE-MARKER", { typed: "PRIVATE-MARKER", amount: 1 }]],
    ])("carries %s only of listed choices and model ids, so a new field stays out", (_form, typed) => {
        const name = "PRIVATE-MARKER";
        installFlatDatabaseWithChats({
            botPresets: [{ id: "a", name }],
            // The model roots are read from the slots, not written.
            modelPresets: [
                {
                    ...normalizeModelPresets([
                        { id: "a", mainSlot: { profileId: "pa" }, subSlot: { profileId: "pa" } },
                    ])[0],
                    name,
                    auxSlots: { memory: { profileId: "pa" } },
                },
            ],
            modelProfiles: normalizeModelProfiles([{ id: "pa", name, modelId: "PRIVATE-MARKER" }]),
            personas: [{ id: "p1", name, icon: name, personaPrompt: name, note: name }],
        });
        const planted = SETTINGS_ROOT_KEYS.filter(
            (key) =>
                !["botPresets", "modelPresets", "modelProfiles", "personas"].includes(key) &&
                !["aiModel", "subModel", "seperateModels", "seperateModelsForAxModels"].includes(key) &&
                // Their own test below plants keys in the form these records accept.
                !(SECTION_FIELDS.llmSecrets as readonly string[]).includes(key) &&
                !(SECTION_FIELDS.secrets as readonly string[]).includes(key),
        );
        for (const key of planted) writeSettingsRoot(key, typed);

        const report = buildSettingsReport();
        const carried = Object.keys(report).filter((key) => JSON.stringify(report[key] ?? null).includes(name));
        expect(carried.sort()).toEqual([...REPORTED_CHOICES].sort());
    });

    it("keeps numbers, switches, choices and model ids, and drops the text between them", () => {
        const promptSettings = { assistantPrefill: "typed prefill", sendName: true, maxThoughtTagDepth: -1 };
        installFlatDatabaseWithChats({
            ...fixture(),
            botPresets: [{ id: "a", name: "A", temperature: 40, promptSettings }],
            useStreaming: false,
            translator: "ko",
            sdConfig: { width: 512, sampler_name: "typed sampler" },
        });
        const report = buildSettingsReport();
        expect(report).toMatchObject({
            theme: "dark",
            translator: "ko",
            useStreaming: false,
            temperature: 40,
            aiModel: "model-a",
            maxContext: 1234,
            botPresetsId: 0,
            selectedPersona: 0,
            loreBookPage: 0,
            meta: { isNodeServer: true, protocol: location.protocol },
        });
        expect(report.promptSettings).toEqual({ sendName: true, maxThoughtTagDepth: -1 });
        expect(report.sdConfig).toEqual({ width: 512 });
    });

    it("leaves typed request parameters and addresses out of the bug report", () => {
        const additionalParams = [
            ["Header::X-Custom", "private header"],
            ["temperature", "0.8"],
        ] satisfies [string, string][];
        const voicevoxUrl = "https://user:pass@voice.test/api?%74oken=private&speaker=1";
        const falLora = "https://user:pass@files.test/file?type=Model&token=private";
        installFlatDatabaseWithChats({ ...fixture(), additionalParams, voicevoxUrl, falLora });

        const report = buildSettingsReport();
        for (const key of ["additionalParams", "voicevoxUrl", "falLora"]) {
            expect(Object.hasOwn(report, key), key).toBe(false);
        }
        expect(JSON.stringify(report)).not.toMatch(/private|user:pass|\.test/);
        expect(rootSnapshot()).toMatchObject({ additionalParams, voicevoxUrl, falLora });
    });

    it("carries no part of a custom API address that can hold a key", () => {
        const { modelProfiles } = fixture();
        const forceReplaceUrl =
            "https://user:ADDRESS-MARKER@host.test/v1?subscription-key=ADDRESS-MARKER#ADDRESS-MARKER";
        installFlatDatabaseWithChats({
            ...fixture(),
            modelProfiles: modelProfiles.map((profile) => ({ ...profile, forceReplaceUrl })),
        });

        expect(rootSnapshot().forceReplaceUrl).toBe(forceReplaceUrl);
        expect(JSON.stringify(buildSettingsReport())).not.toContain("ADDRESS-MARKER");
    });

    it("omits non-empty request interceptions from the settings report", () => {
        const requestInterceptions = [
            {
                id: "private-rule",
                enabled: true,
                modes: ["model"],
                position: "start",
                prompt: {
                    type: "plain",
                    type2: "normal",
                    role: "system",
                    text: "Private instruction.",
                    name: "Private label",
                },
            },
        ];
        installFlatDatabaseWithChats({ ...fixture(), requestInterceptions });

        expect(rootSnapshot().requestInterceptions).toEqual(requestInterceptions);
        const report = buildSettingsReport();
        expect(report).not.toHaveProperty("requestInterceptions");
        expect(JSON.stringify(report)).not.toContain("Private instruction.");
    });

    it("omits every owned secret field while keeping ordinary settings and the full settings snapshot intact", () => {
        const secretFields = [...SECTION_FIELDS.llmSecrets, ...SECTION_FIELDS.secrets];
        const secrets: Record<string, unknown> = {
            ...Object.fromEntries(secretFields.map((field) => [field, "sample-token-value"])),
            google: { accessToken: "sample-token-value", projectId: "sample-project" },
            hordeConfig: { apiKey: "sample-token-value", model: "sample-model" },
            novelai: { token: "sample-token-value", model: "sample-model" },
            vertexAccessTokenExpires: 12345,
            OaiCompAPIKeys: { provider: "sample-token-value" },
            deeplOptions: { key: "sample-token-value", freeApi: true },
            deeplXOptions: { url: "https://translator.test", token: "sample-token-value" },
            hypaCustomSettings: { url: "https://embeddings.test", key: "sample-token-value", model: "sample-model" },
            openaiCompatImage: {
                url: "https://image.test",
                key: "sample-token-value",
                model: "sample-model",
                size: "1024x1024",
                quality: "standard",
            },
            wavespeedImage: {
                key: "sample-token-value",
                model: "sample-model",
                loras: [],
                reference_mode: "none",
                reference_image: "",
                reference_base64image: "",
            },
            googleSearchCredentials: { apiKey: "sample-token-value", searchEngineId: "sample-engine" },
        };
        // The tab never holds a `secrets` credential: the record is installed in the mirror form the
        // boot gives it (`mirrorFields` of the masked record): every leaf "", each credential container
        // present with its leaf "" and its readable siblings kept.
        const auxiliary = Object.fromEntries(SECTION_FIELDS.secrets.map((field) => [field, secrets[field]]));
        const mirror = mirrorFields(maskSecrets(auxiliary, "secrets"), "secrets");
        expect(mirror).toMatchObject({
            NAIApiKey: "",
            deeplOptions: { key: "", freeApi: true },
            deeplXOptions: { url: "https://translator.test", token: "" },
            googleSearchCredentials: { apiKey: "", searchEngineId: "sample-engine" },
        });
        const installed = { ...secrets, ...mirror };
        installFlatDatabaseWithChats({ ...fixture(), ...installed });

        const report = buildSettingsReport();
        expect(report.theme).toBe("dark");
        expect(JSON.stringify(report)).not.toContain("sample-token-value");
        expect(JSON.stringify(report)).not.toContain("sample-engine");
        const fullSettings = rootSnapshot();
        for (const field of secretFields) {
            expect(Object.hasOwn(report, field), field).toBe(false);
            expect(fullSettings[field], field).toEqual(installed[field]);
            expect(plainClone(readSettingsRoot(field)), field).toEqual(installed[field]);
        }
        expect(JSON.stringify(SECTION_FIELDS.secrets.map((field) => fullSettings[field]))).not.toContain(
            "sample-token-value",
        );
    });

    it("omits approved CSS import hosts from the serialized settings report", () => {
        const allowedCssImportHosts = ["private-css.example"];
        installFlatDatabaseWithChats({ ...fixture(), allowedCssImportHosts });
        expect(rootSnapshot().allowedCssImportHosts).toEqual(allowedCssImportHosts);
        const report = buildSettingsReport();
        expect(report).not.toHaveProperty("allowedCssImportHosts");
        expect(JSON.stringify(report)).not.toContain(allowedCssImportHosts[0]);
    });

    it("omits image generation inputs, favorite character ids and global scripts from the settings report", () => {
        const privateSettings = {
            NAIImgConfig: {
                base64image: "sample-image-base64",
                character_base64image: "sample-character-base64",
                vibe_data: { thumbnail: "sample-vibe-thumbnail", encodings: { v4: { ref: { encoding: "vibe" } } } },
                v4_prompt: { caption: { base_caption: "Private image prompt" } },
            },
            characterFavorites: ["favorite-character-id"],
            globalscript: [{ type: "editinput", in: "private pattern", out: "private replacement" }],
        };
        installFlatDatabaseWithChats({ ...fixture(), ...privateSettings });

        const root = rootSnapshot();
        const report = buildSettingsReport();
        for (const [key, value] of Object.entries(privateSettings)) {
            expect(root[key], key).toEqual(value);
            expect(Object.hasOwn(report, key), key).toBe(false);
        }
    });

    it("carries no credential text and is detached from the records", () => {
        boot();
        expect(rootSnapshot().openAIKey).toBe("sk-secret-in-record");
        const report = buildSettingsReport();
        const text = JSON.stringify(report);
        expect(text).not.toContain("sk-secret-in-record");
        expect(rootSnapshot().inputHooks).toEqual([expect.objectContaining({ prompt: "private hook prompt" })]);
        expect(text).not.toContain("private hook prompt");
        expect(text).toContain('"theme":"dark"');
        report.theme = "light";
        (report.meta as AnyRecord).protocol = "x:";
        expect(settings.ui.theme).toBe("dark");
        expect(notified).toEqual([]);
    });
});

describe("buildBackupInventory", () => {
    it("lists each character's asset fields without its chats, and the selected persona's icon with the four other settings", () => {
        boot();
        const inventory = buildBackupInventory() as unknown as AnyRecord;
        expect(inventory.characters).toEqual([
            {
                name: "Alice",
                type: "character",
                image: "img-alice",
                emotionImages: [["happy", "asset-happy"]],
                additionalAssets: [["a1", "asset-a1", "png"]],
            },
            { name: "Group", type: "group", image: "img-group" },
        ]);
        for (const entry of inventory.characters) {
            expect(Object.hasOwn(entry, "chats")).toBe(false);
            expect(Object.hasOwn(entry, "chatPage")).toBe(false);
            expect(Object.hasOwn(entry, "chaId")).toBe(false);
        }
        expect(inventory.userIcon).toBe("icon-ann");
        expect(inventory.customBackground).toBe("asset-bg");
        expect(inventory.personas.map((entry: AnyRecord) => entry.icon)).toEqual(["icon-ann", "icon-bob"]);
        expect(inventory.characterOrder).toEqual(fixture().characterOrder);
        expect(inventory.botPresets.map((entry: AnyRecord) => entry.id)).toEqual(["a", "b"]);
        selectPersona("p2");
        expect((buildBackupInventory() as unknown as AnyRecord).userIcon).toBe("icon-bob");
        expect(selectedPresetIndex()).toBe(0);
        expect(notified).toEqual([]);
    });

    it("is detached: a write into the inventory changes no record and queues nothing", () => {
        boot();
        const inventory = buildBackupInventory() as unknown as AnyRecord;
        inventory.characters[0].image = "other";
        inventory.personas[0].icon = "other";
        inventory.botPresets.pop();
        inventory.characterOrder.length = 0;
        expect(characterList()[0].image).toBe("img-alice");
        expect(settings.personas[0].icon).toBe("icon-ann");
        expect(settings.presets).toHaveLength(2);
        expect(plainClone(settings.characterOrder)).toEqual(fixture().characterOrder);
        expect(notified).toEqual([]);
    });
});
