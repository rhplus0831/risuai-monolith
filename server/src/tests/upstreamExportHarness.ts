import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect } from "vitest";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import { LLMFormat, LLMTokenizer } from "../../../shared/llm.ts";
import { RESOURCE_KIND, type ResourceKindName } from "../../../shared/resources.ts";
import { COLLECTION_KIND, SECTION_KIND } from "../../../shared/sections.ts";
import type { UpstreamReportEntry } from "../../../shared/upstreamBackup.ts";
import type { UpstreamExportReport } from "../../../shared/upstreamExportReport.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore, type ValidatedSnapshot } from "../data/resourceStore.ts";
import { buildUpstreamDatabase, type UpstreamExportOptions } from "../data/upstream/exportDatabase.ts";
import { convertUpstreamDatabase, type UpstreamConversion } from "../data/upstream/importDatabase.ts";
import { decodeUpstreamSave, encodeUpstreamDatabase } from "../data/upstream/risuSave.ts";
import { readSnapshot } from "./stagedRestore.ts";

export type Root = Record<string, unknown>;
type Entry = UpstreamReportEntry<string>;

const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
export const LIMIT = { maxDecodedBytes: 64 * 1024 * 1024 };
/** The export time of every test: 2033, so a 2020s trash time is long expired and nothing depends on the clock. */
export const NOW = 2_000_000_000_000;

export const KEYS = {
    rootOpenAI: "sk-root-OPENAI-ROOT-0001",
    rootClaude: "sk-ant-ROOT-0002",
    rootGoogle: "gcp-access-ROOT-0003",
    rootVertexKey: "pem-vertex-ROOT-0004",
    rootVertexToken: "cached-VERTEX-TOKEN-0005",
    deepseek: "ds-oaicomp-ROOT-0006",
    proxy: "proxy-NAMED-0007",
    custom: "custom-model-NAMED-0008",
    openaiB: "sk-named-B-0009",
    orphan: "orphan-no-metadata-0010",
    nai: "nai-aux-KEY-0011",
    deepl: "deepl-aux-KEY-0012",
    tts: "tts-character-KEY-0013",
    mcpRefresh: "mcp-refresh-TOKEN-0014",
    mcpSecret: "mcp-client-SECRET-0015",
};

export type Writer = {
    put: (kind: string, id: string, data: unknown) => void;
    chat: (characterId: string, chatId: string, chat: Root, index?: number) => void;
};

/**
 * The standard library: two prompt presets (A with a context override), three model presets (A:
 * OpenAI main without a key, a keyed reverse-proxy sub with its own URL, a keyed custom-model
 * translate slot; B: a keyed OpenAI profile; C: the default-backed main with B's keyed sub), named
 * keys with an orphan value (and one Alice's speech binds), two personas (one with module links, one with an embedded module),
 * two translator and HypaV3 presets with the second selected, lorebooks and folders with shapes
 * upstream's boot trips on, device plugin storage, and four characters: Alice (every asset role,
 * two chats in a non-creation order, toggles, an inlay, a translation), Bob (trashed long ago),
 * Zed (`trashTime: 0`), and a group.
 */
export function seedLibrary(w: Writer): void {
    w.put(SECTION_KIND.llmSecrets, "main", {
        openAIKey: KEYS.rootOpenAI,
        claudeAPIKey: KEYS.rootClaude,
        google: { accessToken: KEYS.rootGoogle, projectId: "root-project" },
        vertexPrivateKey: KEYS.rootVertexKey,
        vertexClientEmail: "root@example.iam",
        vertexAccessToken: KEYS.rootVertexToken,
        vertexAccessTokenExpires: 9_000_000_000_000,
        OaiCompAPIKeys: { deepseek: KEYS.deepseek },
        credentials: {
            credProxy: { key: KEYS.proxy },
            credCustom: { key: KEYS.custom },
            credOpenaiB: { key: KEYS.openaiB },
            credOrphan: { key: KEYS.orphan },
            credTts: { key: KEYS.tts },
        },
    });
    w.put(COLLECTION_KIND.credentials, "main", [
        { id: "credProxy", name: "Proxy key", type: "custom" },
        { id: "credCustom", name: "Custom key", type: "custom" },
        { id: "credOpenaiB", name: "B key", type: "openai" },
        { id: "credTts", name: "TTS key", type: "openai" },
    ]);
    w.put(COLLECTION_KIND.customModels, "main", [
        {
            id: "xcustom:::m1",
            internalId: "m1",
            url: "https://custom.example/v1",
            format: LLMFormat.OpenAICompatible,
            tokenizer: LLMTokenizer.Unknown,
            name: "Custom M1",
            params: "",
            flags: [],
        },
    ]);
    w.put(COLLECTION_KIND.modelProfiles, "main", [
        { id: "pMain", name: "Main", modelId: "gpt4o", maxContext: 4000 },
        {
            id: "pProxy",
            name: "Proxy",
            modelId: "reverse_proxy",
            credentialId: "credProxy",
            forceReplaceUrl: "https://proxy.example/v1",
            proxyRequestModel: "custom",
            customProxyRequestModel: "my-proxy-model",
        },
        { id: "pCustom", name: "Custom", modelId: "xcustom:::m1", credentialId: "credCustom", maxContext: 4000 },
        { id: "pB", name: "OpenAI B", modelId: "gpt4om", credentialId: "credOpenaiB", maxContext: 4000 },
    ]);
    w.put(COLLECTION_KIND.modelPresets, "main", [
        {
            id: "mpA",
            name: "Model A",
            mainSlot: { profileId: "pMain" },
            subSlot: { profileId: "pProxy" },
            auxSlots: { translate: { profileId: "pCustom" } },
            seperateModelsForAxModels: true,
        },
        { id: "mpB", name: "Model B", mainSlot: { profileId: "pB" }, subSlot: { profileId: "pB" }, auxSlots: {} },
        { id: "mpC", name: "Model C", mainSlot: { profileId: "pMain" }, subSlot: { profileId: "pB" }, auxSlots: {} },
    ]);
    w.put(RESOURCE_KIND.presets, "main", [
        {
            id: "ppA",
            name: "Prompt A",
            image: "assets/presetA.png",
            mainPrompt: "A main",
            temperature: 70,
            maxContextOverride: true,
            maxContextOverrideSize: 8000,
        },
        { id: "ppB", name: "Prompt B", mainPrompt: "B main", temperature: 50 },
    ]);
    w.put(COLLECTION_KIND.personas, "main", [
        { id: "u1", name: "Uma", personaPrompt: "I am Uma", icon: "assets/uma.png", modules: ["mod1"] },
        {
            id: "u2",
            name: "Vic",
            personaPrompt: "I am Vic",
            icon: "assets/vic.png",
            embeddedModule: {
                id: "em",
                name: "Embedded",
                lorebook: [{ key: "e", content: "embedded" }, null],
                assets: [["pic", "assets/embedded.png", "png"]],
                icon: "assets/embedded-icon.png",
            },
        },
    ]);
    w.put(COLLECTION_KIND.translatorPresets, "main", {
        items: [
            {
                id: "t1",
                name: "T1",
                steps: [
                    {
                        id: "s1",
                        name: "Only",
                        prompt: "P1",
                        maxResponse: 500,
                        enabled: true,
                        model: { mode: "inherit" },
                    },
                ],
            },
            {
                id: "t2",
                name: "T2",
                steps: [
                    { id: "s2a", name: "Off", prompt: "disabled", maxResponse: 100, enabled: false },
                    { id: "s2b", name: "On", prompt: "P2", maxResponse: 700, enabled: true },
                ],
            },
        ],
        selectedId: "t2",
    });
    w.put(COLLECTION_KIND.hypaV3Presets, "main", {
        items: [
            { id: "h1", name: "H1", settings: {} },
            { id: "h2", name: "H2", settings: {} },
        ],
        selectedId: "h2",
    });
    w.put(COLLECTION_KIND.characterOrder, "main", [
        "c1",
        { name: "Folder", id: "f1", data: ["c2", 5], img: "assets/folder.png", imgFile: "assets/folder-file.png" },
        { name: "F" },
    ]);
    w.put(COLLECTION_KIND.loreBook, "main", [
        { name: "Page", data: [{ key: "k", content: "entry" }, { key: "bad", content: 5 }, "junk"] },
    ]);
    w.put(RESOURCE_KIND.modules, "main", [
        {
            id: "mod1",
            name: "Mod",
            lorebook: [null, { key: "m", content: "module entry" }],
            assets: [["pic", "assets/module.png", "png"]],
            icon: "assets/module-icon.png",
        },
    ]);
    w.put(RESOURCE_KIND.plugins, "main", [{ name: "plug", displayName: "Plug" }]);
    w.put(RESOURCE_KIND.pluginStorage, "main", {
        _pluginStorage: { a: 1, b: 2 },
        _safeLocalPluginStorage: { c: 3 },
        _coldplugin: { d: 4 },
        keep: "yes",
    });
    w.put(SECTION_KIND.secrets, "main", {
        NAIApiKey: KEYS.nai,
        deeplOptions: { key: KEYS.deepl, upgradedAPI: true },
        googleSearchCredentials: { apiKey: "", cx: "cx-1" },
    });
    w.put(SECTION_KIND.providers, "main", { requestHistoryContent: true });
    w.put(SECTION_KIND.ui, "main", { chatScreenWidth: 0, customBackground: "assets/background.png" });
    w.put(COLLECTION_KIND.authRefreshes, "main", [
        {
            url: "https://mcp.example",
            tokenUrl: "https://mcp.example/token",
            refreshToken: KEYS.mcpRefresh,
            clientId: "client-1",
            clientSecret: KEYS.mcpSecret,
        },
    ]);

    w.put(RESOURCE_KIND.characters, "c1", {
        chaId: "c1",
        type: "character",
        name: "Alice",
        image: "assets/alice.png",
        emotionImages: [["happy", "assets/happy.png"]],
        additionalAssets: [["bg", "assets/bg.png", "png"]],
        vits: { files: { voice: "assets/voice.wav" } },
        ccAssets: [{ type: "icon", uri: "assets/cc.png", name: "cc", ext: "png" }],
        gptSoVitsConfig: { ref_audio_data: { assetId: "assets/ref.wav", name: "ref" } },
        oaiTTSConfig: { credentialId: "credTts", model: "tts-1", voice: "alloy" },
        globalLore: [{ key: "g", content: "global" }, null],
        customNotificationMessage: "Alice answered",
        remoteMedia: { allowed: ["pics.example"], refused: [] },
        supaMemoryOnCount: 3,
        lastInteraction: 1000,
    });
    w.chat("c1", "k1", {
        name: "K1",
        pinned: true,
        memos: { note: { text: "Private note", createdAt: 0, updatedAt: 1 } },
        togglePresetId: "tp",
        promptPresetId: "ppA",
        modelPresetId: "mpA",
        translatorPresetId: "t1",
        autoTranslate: true,
        translateBotOnly: false,
        bilingualDisplay: true,
        bilingualEmphasis: "original",
        bilingualSentences: 2,
        GLGlobalVariables: { toggle_x: "1" },
        localLore: [{ key: "l", content: "local" }, 7],
        lastDate: 500,
        message: [
            {
                role: "user",
                data: "hello {{inlay::abc}}",
                time: 1000,
                translation: { text: "안녕", sourceHash: "h1", targetLanguage: "ko", translatedAt: 1 },
            },
            { role: "char", data: "hi there", time: 3000 },
        ],
    });
    w.chat("c1", "k2", { name: "K2", message: [{ role: "user", data: "second", time: 2000 }] }, 0);
    w.put(RESOURCE_KIND.characters, "c2", {
        chaId: "c2",
        type: "character",
        name: "Bob",
        trashTime: 1000,
        lastInteraction: 500,
    });
    w.chat("c2", "kb", { name: "KB", message: [{ role: "user", data: "bob", time: 2500 }] });
    w.put(RESOURCE_KIND.characters, "c3", { chaId: "c3", type: "character", name: "Zed", trashTime: 0 });
    w.put(RESOURCE_KIND.characters, "g1", {
        chaId: "g1",
        type: "group",
        name: "Group",
        image: "assets/group.png",
        characters: ["c1", "c2"],
        characterTalks: [1, 1],
        characterActive: [true, true],
    });
}

export function createUpstreamExportHarness() {
    const dirs: string[] = [];
    afterEach(() => {
        for (const dir of dirs.splice(0)) {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    /** Seeds a store, copies it as the route does, and reads the copy back. */
    async function snapshotOf(
        seed: (w: Writer) => void = seedLibrary,
        options: {
            now?: () => number;
            populate?: (store: ReturnType<typeof createResourceStore>) => void;
            editCopy?: (db: DatabaseSync) => void;
        } = {},
    ): Promise<ValidatedSnapshot> {
        const store = createResourceStore({ file: ":memory:", kinds, now: options.now ?? (() => 1000) });
        try {
            const w: Writer = {
                put(kind, id, data) {
                    const row = store.get(kinds.get(kind)!, id);
                    store.applyChanges({
                        ops: [{ kind: kinds.get(kind)!, id, baseRevision: row?.revision ?? null, data }],
                    });
                },
                chat(characterId, chatId, chat, index) {
                    store.applyChanges({
                        chats: [{ characterId, chatId, baseRevision: null, ops: [{ op: "create", chat, index }] }],
                    });
                },
            };
            seed(w);
            options.populate?.(store);
            const dir = mkdtempSync(path.join(os.tmpdir(), "risu-upstream-export-"));
            dirs.push(dir);
            const file = path.join(dir, "copy.sqlite");
            await store.backupTo(file);
            if (options.editCopy) {
                const db = new DatabaseSync(file);
                try {
                    options.editCopy(db);
                } finally {
                    db.close();
                }
            }
            return readSnapshot(file, kinds);
        } finally {
            store.close();
        }
    }

    async function candidateSnapshot() {
        return snapshotOf((w) => {
            w.put("characters", "choices", { chaId: "choices", name: "Choices", type: "character" });
            w.put("characters", "group", { chaId: "group", name: "Group", type: "group", characters: ["choices"] });
            w.chat("choices", "chat", {
                message: [
                    {
                        chatId: "reply",
                        role: "char",
                        data: "Selected reply",
                        candidates: [
                            { id: "discarded", data: "Discarded reply" },
                            { id: "selected", data: "Selected reply" },
                        ],
                        selected: 1,
                        candidatesRevision: 7,
                        scriptstateCheckpoint: { before: null, after: { score: 2 } },
                    },
                    {
                        chatId: "checkpoint",
                        role: "char",
                        data: "Checkpoint only",
                        scriptstateCheckpoint: { before: { score: 2 } },
                    },
                ],
            });
            w.chat("group", "chat", {
                message: [
                    {
                        chatId: "group-reply",
                        role: "char",
                        data: "Group selected",
                        candidates: [
                            { id: "gs", data: "Group selected" },
                            { id: "gd", data: "Group discarded" },
                        ],
                        selected: 0,
                        candidatesRevision: 3,
                    },
                ],
            });
        });
    }

    /** Writes a conversion into a fresh store in the converter's hand-off order and reads its `backupTo` copy back. */
    async function stage(out: UpstreamConversion): Promise<ValidatedSnapshot> {
        const store = createResourceStore({ file: ":memory:", kinds, now: () => NOW });
        try {
            for (const resource of out.resources) {
                const kind = kinds.get(resource.kind)!;
                store.put(kind, resource.id, resource.data, store.get(kind, resource.id)?.revision ?? null);
            }
            for (const character of out.characters) {
                store.put(kinds.get(RESOURCE_KIND.characters)!, character.id, character.data, null);
            }
            store.applyChanges({ chats: out.chats });
            const dir = mkdtempSync(path.join(os.tmpdir(), "risu-upstream-export-"));
            dirs.push(dir);
            const file = path.join(dir, "staged.sqlite");
            await store.backupTo(file);
            return readSnapshot(file, kinds);
        } finally {
            store.close();
        }
    }

    return { snapshotOf, candidateSnapshot, stage };
}

export const SELECT_A: UpstreamExportOptions = {
    promptPresetId: "ppA",
    modelPresetId: "mpA",
    personaId: "u1",
    includeSecrets: false,
    now: NOW,
};

export function exportOf(snapshot: ValidatedSnapshot, options: Partial<UpstreamExportOptions> = {}) {
    return buildUpstreamDatabase(snapshot.rows, snapshot, { ...SELECT_A, ...options });
}

const entry = (list: Entry[], code: string) => list.find((item) => item.code === code);
export const excluded = (report: UpstreamExportReport, code: string) => entry(report.excluded, code);
export const converted = (report: UpstreamExportReport, code: string) => entry(report.converted, code);
export const characterNamed = (db: Root, name: string) => {
    const found = (db.characters as Root[]).find((character) => character.name === name);
    expect(found, name).toBeDefined();
    return found!;
};
export const chatsOf = (db: Root, name: string) => characterNamed(db, name).chats as Root[];

export function record<T>(out: UpstreamConversion, kind: ResourceKindName): T {
    const found = out.resources.filter((resource) => resource.kind === kind);
    expect(found, kind).toHaveLength(1);
    return found[0].data as T;
}

/** Reimports the encoded export using its asset keys and the fixed export time. */
export function libraryRoundTrip(snapshot: ValidatedSnapshot, options: Partial<UpstreamExportOptions> = {}) {
    const exported = exportOf(snapshot, options);
    const decoded = decodeUpstreamSave(encodeUpstreamDatabase(exported.db), LIMIT).database;
    const imported = convertUpstreamDatabase(decoded, {
        cold: new Map(),
        assetKeys: new Set(exported.assetKeys.map((asset) => asset.key)),
        now: NOW,
    });
    return { exported, decoded, imported };
}
