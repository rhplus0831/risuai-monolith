// @vitest-environment node
import type { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import type { RisuPlugin } from "../../../shared/plugins.ts";
import { RESOURCE_KIND } from "../../../shared/resources.ts";
import { COLLECTION_KIND, DROPPED_FIELDS, SECTION_KIND } from "../../../shared/sections.ts";
import { collectAssetReferences, collectUpstreamAssetReferences } from "../data/upstream/assetReferences.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { buildUpstreamDatabase, type UpstreamExportOptions } from "../data/upstream/exportDatabase.ts";
import { decodeUpstreamSave, encodeUpstreamDatabase } from "../data/upstream/risuSave.ts";
import { memoryRecords, projectionHistory, writeMemory } from "./memoryFixtures.ts";
import {
    characterNamed,
    chatsOf,
    converted,
    createUpstreamExportHarness,
    excluded,
    exportOf,
    libraryRoundTrip,
    LIMIT,
    NOW,
    record,
    type Root,
    seedLibrary,
    SELECT_A,
} from "./upstreamExportHarness.ts";
import { readSnapshot } from "./stagedRestore.ts";

const { snapshotOf, candidateSnapshot } = createUpstreamExportHarness();

const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;

describe("buildUpstreamDatabase: presets and the root", () => {
    it("exports one upstream preset per prompt preset, in stored order, with the chosen model preset", async () => {
        const { db, report } = exportOf(await snapshotOf());
        const presets = db.botPresets as Root[];
        expect(presets.map((preset) => preset.name)).toEqual(["Prompt A", "Prompt B"]);
        for (const preset of presets) {
            expect(preset.aiModel).toBe("gpt4o");
            expect(preset.subModel).toBe("reverse_proxy");
            expect(preset.seperateModels).toEqual({ memory: "", translate: "xcustom:::m1", emotion: "", otherAx: "" });
            expect(preset.seperateModelsForAxModels).toBe(true);
            for (const field of [
                "id",
                "archived",
                "maxContextOverride",
                "maxContextOverrideSize",
                "proxyCredentialId",
            ]) {
                expect(preset, field).not.toHaveProperty(field);
            }
            expect(preset).not.toHaveProperty("customTokenizer");
        }
        expect(presets[0].mainPrompt).toBe("A main");
        expect(presets[0].temperature).toBe(70);
        // The override wins over the main profile's context; without one the profile's applies.
        expect(presets[0].maxContext).toBe(8000);
        expect(presets[1].maxContext).toBe(4000);
        expect(presets[0].image).toBe("assets/presetA.png");
        expect(converted(report, "model-presets-flattened")).toMatchObject({
            count: 2,
            examples: ["Model B", "Model C"],
        });
        expect(report.counts.promptPresets).toBe(2);
    });

    it("fills the root from the selected pair and persona, and indexes the selection", async () => {
        const snapshot = await snapshotOf();
        const { db } = exportOf(snapshot, { promptPresetId: "ppB", personaId: "u2" });
        expect(db.botPresetsId).toBe(1);
        expect(db.mainPrompt).toBe("B main");
        expect(db.temperature).toBe(50);
        expect(db.maxContext).toBe(4000);
        expect(db.aiModel).toBe("gpt4o");
        expect(db.subModel).toBe("reverse_proxy");
        expect(db.selectedPersona).toBe(1);
        expect(db.username).toBe("Vic");
        expect(db.personaPrompt).toBe("I am Vic");
        expect(db).not.toHaveProperty("maxContextOverride");
        expect(db).not.toHaveProperty("maxContextOverrideSize");

        const first = exportOf(snapshot).db;
        expect(first.botPresetsId).toBe(0);
        expect(first.mainPrompt).toBe("A main");
        expect(first.maxContext).toBe(8000);
        expect(first.selectedPersona).toBe(0);
        expect(first.username).toBe("Uma");
    });

    it("falls back to the first records for unknown ids and reports it; botPresets is never empty", async () => {
        const { db, report } = exportOf(await snapshotOf(), {
            promptPresetId: "gone",
            modelPresetId: "gone",
            personaId: "gone",
        });
        expect((db.botPresets as Root[]).length).toBeGreaterThanOrEqual(1);
        expect(db.botPresetsId).toBe(0);
        expect(db.selectedPersona).toBe(0);
        expect(converted(report, "selection-fallback")).toMatchObject({
            count: 3,
            examples: ["Prompt A", "Model A", "Uma"],
        });

        // A store with nothing written: the normalizers' defaults still give one preset.
        const empty = exportOf(await snapshotOf(() => {}));
        expect((empty.db.botPresets as Root[]).length).toBeGreaterThanOrEqual(1);
        expect((empty.db.personas as Root[]).length).toBeGreaterThanOrEqual(1);
        expect(empty.db.formatversion).toBe(5);
    });

    it("reports a sub or auxiliary profile whose options the main profile's flattening loses", async () => {
        const snapshot = await snapshotOf();
        const { report } = exportOf(snapshot);
        // The proxy sub profile has its own URL and request model; the translate slot has none of its own.
        expect(excluded(report, "slot-options-flattened")).toMatchObject({ count: 1, examples: ["sub"] });
        // Model B uses one profile for both slots: nothing is lost.
        expect(excluded(exportOf(snapshot, { modelPresetId: "mpB" }).report, "slot-options-flattened")).toBeUndefined();
    });
});

describe("buildUpstreamDatabase: settings", () => {
    it("omits assumed cache minutes everywhere and reports the configured main connection", async () => {
        const snapshot = await snapshotOf((w) => {
            w.put(COLLECTION_KIND.modelProfiles, "main", [
                { id: "configured", modelId: "gpt4o", assumedCacheMinutes: 0 },
                { id: "unset", modelId: "gpt4om" },
            ]);
            w.put(COLLECTION_KIND.modelPresets, "main", [
                { id: "mpA", mainSlot: { profileId: "configured" }, subSlot: { profileId: "unset" } },
                { id: "mpB", mainSlot: { profileId: "unset" }, subSlot: { profileId: "configured" } },
            ]);
            w.put(RESOURCE_KIND.presets, "main", [
                { id: "ppA", name: "Prompt A" },
                { id: "ppB", name: "Prompt B" },
            ]);
        });
        const configured = exportOf(snapshot, { modelPresetId: "mpA" });
        const unset = exportOf(snapshot, { modelPresetId: "mpB" });

        for (const { db } of [configured, unset]) {
            expect.soft(db).not.toHaveProperty("assumedCacheMinutes");
            const presets = db.botPresets as Root[];
            expect(presets.map((preset) => preset.name)).toEqual(["Prompt A", "Prompt B"]);
            for (const preset of presets) {
                expect.soft(preset, String(preset.name)).not.toHaveProperty("assumedCacheMinutes");
            }
        }
        expect(excluded(configured.report, "metatron-settings")).toMatchObject({
            count: 1,
            examples: ["assumedCacheMinutes"],
        });
        expect(excluded(unset.report, "metatron-settings")).toBeUndefined();
    });

    it("omits a connection's compaction settings everywhere and reports the main connection's", async () => {
        const snapshot = await snapshotOf((w) => {
            w.put(COLLECTION_KIND.modelProfiles, "main", [
                { id: "own", modelId: "gpt4o", dynamicCompaction: { patchCount: null } },
                { id: "inherits", modelId: "gpt4o" },
            ]);
            w.put(COLLECTION_KIND.modelPresets, "main", [
                { id: "mpA", mainSlot: { profileId: "own" }, subSlot: { profileId: "inherits" } },
                { id: "mpB", mainSlot: { profileId: "inherits" }, subSlot: { profileId: "own" } },
            ]);
            w.put(RESOURCE_KIND.presets, "main", [{ id: "ppA", name: "Prompt A" }]);
        });
        const own = exportOf(snapshot, { modelPresetId: "mpA" });
        const inherits = exportOf(snapshot, { modelPresetId: "mpB" });
        for (const { db } of [own, inherits]) {
            for (const record of [db, ...(db.botPresets as Root[])]) {
                expect.soft(record).not.toHaveProperty("dynamicCompaction");
            }
        }
        expect(excluded(own.report, "metatron-settings")).toMatchObject({ count: 1, examples: ["dynamicCompaction"] });
        expect(excluded(inherits.report, "metatron-settings")).toBeUndefined();
    });

    it("omits Custom API token price fields everywhere and reports configured ones on the main connection", async () => {
        const priceFields = [
            "inputPricePerMillion",
            "outputPricePerMillion",
            "cacheReadPricePerMillion",
            "cacheWritePricePerMillion",
        ] as const;
        const snapshot = await snapshotOf((w) => {
            w.put(COLLECTION_KIND.modelProfiles, "main", [
                {
                    id: "priced",
                    modelId: "reverse_proxy",
                    inputPricePerMillion: 2,
                    outputPricePerMillion: 8,
                    cacheReadPricePerMillion: 0.5,
                    cacheWritePricePerMillion: 2.5,
                },
                { id: "unset", modelId: "reverse_proxy" },
            ]);
            w.put(COLLECTION_KIND.modelPresets, "main", [
                { id: "mpA", mainSlot: { profileId: "priced" }, subSlot: { profileId: "unset" } },
                { id: "mpB", mainSlot: { profileId: "unset" }, subSlot: { profileId: "priced" } },
            ]);
            w.put(RESOURCE_KIND.presets, "main", [{ id: "ppA", name: "Prompt A" }]);
        });
        const configured = exportOf(snapshot, { modelPresetId: "mpA" });
        const unset = exportOf(snapshot, { modelPresetId: "mpB" });

        for (const { db } of [configured, unset]) {
            for (const field of priceFields) {
                expect.soft(db, field).not.toHaveProperty(field);
                for (const preset of db.botPresets as Root[]) {
                    expect.soft(preset, `${preset.name}.${field}`).not.toHaveProperty(field);
                }
            }
        }
        expect(excluded(configured.report, "metatron-settings")?.count).toBe(4);
        expect(excluded(unset.report, "metatron-settings")).toBeUndefined();
    });

    it("strips and reports per-device send keys while retaining sendWithEnter", async () => {
        const snapshot = await snapshotOf((w) =>
            w.put(SECTION_KIND.ui, "main", {
                sendKeyDesktop: "ctrlEnter",
                sendKeyMobile: "buttonOnly",
                sendWithEnter: false,
            }),
        );
        const { db, report } = exportOf(snapshot);
        expect(db.sendWithEnter).toBe(false);
        expect.soft(db).not.toHaveProperty("sendKeyDesktop");
        expect.soft(db).not.toHaveProperty("sendKeyMobile");
        expect(excluded(report, "metatron-settings")).toMatchObject({
            count: 2,
            examples: ["sendKeyDesktop", "sendKeyMobile"],
        });
    });

    it.each([
        ["contextMeter", false],
        ["contextMeterTurnUnit", "message"],
        ["contextMeterFixedWarn", 75],
        ["contextMeterLookahead", false],
        ["completionWaitMaxSeconds", 300],
        ["chatTrashDays", 7],
        ["chatHistoryEnabled", false],
        ["allowedCssImportHosts", ["fonts.example.com"]],
        ["characterFavorites", ["alice"]],
        ["chatHistoryMinutes", 15],
        ["chatHistoryDays", 7],
        ["chatHistoryMaxMb", 0],
        ["memoMarkdown", true],
        ["realmTermsAccepted", "accepted"],
        ["scrollToReplyStartAfterStreaming", false],
        ["disableAutoPopupMessageEditor", true],
    ])("omits %s from upstream backups and reports only a non-default value", async (field, value) => {
        const defaults = exportOf(await snapshotOf((w) => w.put(SECTION_KIND.ui, "main", {})));
        const configured = exportOf(await snapshotOf((w) => w.put(SECTION_KIND.ui, "main", { [field]: value })));

        expect(configured.db).not.toHaveProperty(field);
        expect(excluded(configured.report, "metatron-settings")).toMatchObject({ count: 1, examples: [field] });
        expect(defaults.db).not.toHaveProperty(field);
        expect(excluded(defaults.report, "metatron-settings")).toBeUndefined();
    });

    it("omits fork-specific preferDynamicSlot and ignoreDynamicSlotPreference from upstream exports", async () => {
        const snapshot = await snapshotOf((w) => {
            w.put(SECTION_KIND.memoryTranslateMedia, "main", { preferDynamicSlot: false });
            w.put("presets", "main", [
                {
                    id: "p-optout",
                    name: "OptOut Preset",
                    promptSettings: { ignoreDynamicSlotPreference: true, sendName: true },
                },
            ]);
        });
        const { db, report } = exportOf(snapshot, { promptPresetId: "p-optout" });
        expect(db).not.toHaveProperty("preferDynamicSlot");
        expect(excluded(report, "metatron-settings")?.examples).toContain("preferDynamicSlot");
        expect((db.promptSettings as Record<string, unknown> | undefined)?.ignoreDynamicSlotPreference).toBeUndefined();
        expect(
            ((db.botPresets as Record<string, any>[])[0]?.promptSettings as Record<string, unknown> | undefined)
                ?.ignoreDynamicSlotPreference,
        ).toBeUndefined();
    });

    it("omits all six configured response minimums from an upstream export", async () => {
        const minimums = {
            minResponseLengthModel: 1,
            minResponseLengthSubmodel: 2,
            minResponseLengthMemory: 3,
            minResponseLengthEmotion: 4,
            minResponseLengthOtherAx: 5,
            minResponseLengthTranslate: 6,
        };
        const snapshot = await snapshotOf((w) => w.put(SECTION_KIND.providers, "main", minimums));
        const { db } = exportOf(snapshot);
        for (const field of Object.keys(minimums)) {
            expect(db).not.toHaveProperty(field);
        }
    });

    it("omits non-empty request interceptions and reports them as excluded metatron settings", async () => {
        const snapshot = await snapshotOf((w) => {
            w.put(SECTION_KIND.providers, "main", {
                requestInterceptions: [
                    {
                        id: "private-rule",
                        enabled: true,
                        modes: ["model"],
                        position: "start",
                        prompt: { type: "plain", type2: "normal", role: "system", text: "Private instruction." },
                    },
                ],
            });
        });
        const { db, report } = exportOf(snapshot);

        expect(db).not.toHaveProperty("requestInterceptions");
        expect(excluded(report, "metatron-settings")).toMatchObject({
            examples: expect.arrayContaining(["requestInterceptions"]),
        });
    });

    it("omits the input hook list and Draft hook ids from every exported chat", async () => {
        const snapshot = await snapshotOf((w) => {
            w.put("inputHooks", "main", [
                { id: "polish", name: "Polish", type: "draft", prompt: "Private prompt.", model: { mode: "inherit" } },
            ]);
            for (const type of ["character", "group"]) {
                w.put("characters", type, { chaId: type, name: type, type });
                for (const id of ["one", "two"]) {
                    w.chat(type, id, {
                        name: id,
                        draftHookId: id === "one" ? "polish" : "missing-hook",
                        message: [{ role: "user", data: `${type} ${id}`, chatId: "m" }],
                    });
                }
            }
        });
        const { db } = exportOf(snapshot);
        expect(db).not.toHaveProperty("inputHooks");
        for (const type of ["character", "group"]) {
            const chats = chatsOf(db, type);
            expect(chats.map((chat) => chat.name)).toEqual(["one", "two"]);
            for (const chat of chats) {
                expect(chat).not.toHaveProperty("draftHookId");
                expect(chat.message).toEqual([{ role: "user", data: `${type} ${chat.name}`, chatId: "m" }]);
            }
        }
    });

    it("omits owned plugin storage from upstream exports and counts every excluded entry", async () => {
        const snapshot = await snapshotOf((w) => {
            w.put(RESOURCE_KIND.pluginStorage, "main", {
                keep: { custom: true },
                _pluginStorage: { legacy: 1 },
                _safeLocalPluginStorage: { local: 2 },
                _ownedPluginStorage: {
                    "plug\u0000key": 3,
                    "other\u0000key": 4,
                    plug: { legacyHidden: true },
                },
            });
        });
        const { db, report } = exportOf(snapshot);
        expect(db.pluginCustomStorage).toEqual({ keep: { custom: true } });
        expect(excluded(report, "plugin-storage")).toMatchObject({ count: 5 });
    });

    it("omits the generation progress window and layout placement settings from upstream exports", async () => {
        const snapshot = await snapshotOf((writer) => {
            seedLibrary(writer);
            writer.put(SECTION_KIND.ui, "main", {
                generationProgressWindow: false,
                progressIndicatorPosition: "top-right",
                chatNavStyle: "right-middle",
            });
        });
        const { db } = exportOf(snapshot);
        expect(db).not.toHaveProperty("generationProgressWindow");
        expect(db).not.toHaveProperty("progressIndicatorPosition");
        expect(db).not.toHaveProperty("chatNavStyle");
    });

    it("omits Half Streaming from upstream exports for either stored preference", async () => {
        for (const halfStreaming of [false, true]) {
            const snapshot = await snapshotOf((writer) => {
                seedLibrary(writer);
                writer.put(SECTION_KIND.providers, "main", { halfStreaming, useStreaming: false });
            });
            const { db } = exportOf(snapshot);
            expect(db).not.toHaveProperty("halfStreaming");
            expect(db.useStreaming).toBe(false);
        }
    });

    it("omits the lore budget send warning from upstream exports even when disabled", async () => {
        const snapshot = await snapshotOf((writer) => {
            seedLibrary(writer);
            writer.put(SECTION_KIND.ui, "main", { loreBudgetStop: false });
        });
        expect(exportOf(snapshot).db).not.toHaveProperty("loreBudgetStop");
    });

    it("writes formatversion 5, keeps upstream shapes, and strips metatron-only settings with a report", async () => {
        const { db, report } = exportOf(await snapshotOf());
        expect(db.formatversion).toBe(5);
        expect(Array.isArray(db.hotkeys)).toBe(true);
        expect(db).not.toHaveProperty("fallbackModels");
        // `proxyKey`, `formatversion`, `hypaV3`, and `supaModelType` are dropped roots upstream still reads.
        const upstreamExportedDropped = new Set(["proxyKey", "formatversion", "hypaV3", "supaModelType"]);
        for (const field of DROPPED_FIELDS) {
            if (!upstreamExportedDropped.has(field)) {
                expect(db, field).not.toHaveProperty(field);
            }
        }
        expect(db.supaModelType).toBe("none");
        expect(db.hypaV3).toBe(
            (db.characters as { supaMemory?: boolean }[]).some((entry) => Boolean(entry.supaMemory)),
        );
        for (const field of [
            "chatScreenWidth",
            "googleSearchCredentials",
            "requestHistoryContent",
            "requestHistoryLimit",
            "togglePresets",
            "credentials",
            "modelPresets",
            "modelProfiles",
            "irisDialogue",
            "llmTranslationTarget",
            "newChatBinding",
            "translatorHistoryMaxTokens",
        ]) {
            expect(db, field).not.toHaveProperty(field);
        }
        // Changed settings are reported, false and zero included; settings at their default are not.
        const settings = excluded(report, "metatron-settings")!;
        expect(settings.examples).toEqual(
            expect.arrayContaining(["requestHistoryContent", "chatScreenWidth", "googleSearchCredentials"]),
        );
        expect(settings.examples).not.toContain("requestHistoryLimit");
        expect(settings.examples).not.toContain("togglePresets");
        expect(settings.examples).not.toContain("credentials");
    });

    it("projects upstream hypaV3 and supaModelType flags and preserves legacy per-chat supaMemoryData and hypaV2Data", async () => {
        const hypaV2Data = {
            lastMainChunkID: 1,
            mainChunks: [{ id: 1, text: "Saved V2 chunk", chatMemos: ["m0"], lastChatMemo: "m0" }],
            chunks: [{ mainChunkID: 1, text: "Saved V2 chunk" }],
        };
        const offSnapshot = await snapshotOf((writer) => {
            seedLibrary(writer);
            writer.put(RESOURCE_KIND.characters, "c-off", {
                chaId: "c-off",
                type: "character",
                name: "Off",
                supaMemory: false,
            });
            writer.chat("c-off", "k-legacy", {
                id: "k-legacy",
                name: "Legacy",
                message: [{ chatId: "m0", role: "user", data: "hi" }],
                supaMemoryData: "m0\nSaved supa summary",
                hypaV2Data,
                lastMemory: "m0",
            });
        });
        const offExport = exportOf(offSnapshot).db;
        expect(offExport.hypaV3).toBe(false);
        expect(offExport.supaModelType).toBe("none");
        const exportedChat = (offExport.characters as { chaId: string; chats: Record<string, unknown>[] }[]).find(
            (entry) => entry.chaId === "c-off",
        )!.chats[0];
        expect(exportedChat.supaMemoryData).toBe("m0\nSaved supa summary");
        expect(exportedChat.hypaV2Data).toEqual(hypaV2Data);
        expect(exportedChat.lastMemory).toBe("m0");

        const onSnapshot = await snapshotOf((writer) => {
            seedLibrary(writer);
            writer.put(RESOURCE_KIND.characters, "c-on", {
                chaId: "c-on",
                type: "character",
                name: "On",
                supaMemory: true,
            });
        });
        const onExport = exportOf(onSnapshot).db;
        expect(onExport.hypaV3).toBe(true);
        expect(onExport.supaModelType).toBe("none");
    });

    it("omits both folder collections, reports only non-empty folders, and imports them as empty", async () => {
        for (const nonempty of ["moduleFolders", "personaFolders"] as const) {
            const empty = nonempty === "moduleFolders" ? "personaFolders" : "moduleFolders";
            const snapshot = await snapshotOf((w) => {
                w.put(COLLECTION_KIND[nonempty], "main", [{ id: "folder", name: "Private folder", data: ["item"] }]);
                w.put(COLLECTION_KIND[empty], "main", []);
            });
            const { exported, decoded, imported } = libraryRoundTrip(snapshot);
            expect(exported.db).not.toHaveProperty("moduleFolders");
            expect(exported.db).not.toHaveProperty("personaFolders");
            expect(decoded).not.toHaveProperty("moduleFolders");
            expect(decoded).not.toHaveProperty("personaFolders");
            expect(excluded(exported.report, "metatron-settings")?.examples).toContain(nonempty);
            expect(excluded(exported.report, "metatron-settings")?.examples).not.toContain(empty);
            expect(record(imported, COLLECTION_KIND.moduleFolders)).toEqual([]);
            expect(record(imported, COLLECTION_KIND.personaFolders)).toEqual([]);
        }
    });

    it("converts translator presets to upstream's shape from the first enabled step and selects by position", async () => {
        const { db, report } = exportOf(await snapshotOf());
        expect(db.translatorPresets).toEqual([
            { name: "T1", prompt: "P1", maxResponse: 500 },
            { name: "T2", prompt: "P2", maxResponse: 700 },
        ]);
        expect(db.translatorPresetId).toBe(1);
        expect(db.hypaV3PresetId).toBe(1);
        expect((db.hypaV3Presets as Root[]).map((preset) => preset.name)).toEqual(["H1", "H2"]);
        expect(excluded(report, "translator-steps")).toMatchObject({ count: 1, examples: ["T2"] });
    });

    it("repairs the shapes upstream's boot walks unchecked and reports each path", async () => {
        const { db, report } = exportOf(await snapshotOf());
        expect(db.characterOrder).toEqual([
            "c1",
            { name: "Folder", id: "f1", data: ["c2"], img: "assets/folder.png", imgFile: "assets/folder-file.png" },
            { name: "F", data: [] },
        ]);
        expect((db.loreBook as Root[])[0].data).toEqual([
            { key: "k", content: "entry" },
            { key: "bad", content: "" },
        ]);
        expect((db.modules as Root[])[0].lorebook).toEqual([{ key: "m", content: "module entry" }]);
        expect(((db.personas as Root[])[1].embeddedModule as Root).lorebook).toEqual([
            { key: "e", content: "embedded" },
        ]);
        expect(characterNamed(db, "Alice").globalLore).toEqual([{ key: "g", content: "global" }]);
        expect(chatsOf(db, "Alice")[1].localLore).toEqual([{ key: "l", content: "local" }]);
        const repaired = converted(report, "shape-repaired")!;
        // The store's normalizer already dropped the folder's non-string member, so characterOrder[1] needs no repair.
        expect(repaired.count).toBe(6);
        expect(repaired.examples).toHaveLength(5);
        expect(repaired.examples).toEqual(
            expect.arrayContaining(["characterOrder[2]", "loreBook[0]", "modules[0].lorebook"]),
        );
    });

    it("strips the persona module links and reports them", async () => {
        const { db, report } = exportOf(await snapshotOf());
        const personas = db.personas as Root[];
        expect(personas.map((persona) => persona.name)).toEqual(["Uma", "Vic"]);
        expect(personas[0]).not.toHaveProperty("modules");
        expect(excluded(report, "persona-modules")).toMatchObject({ count: 1, examples: ["Uma"] });
        expect(report.counts.personas).toBe(2);
    });
});

describe("buildUpstreamDatabase: HypaV3 budgets", () => {
    const newFields = [
        "budgetMode",
        "memoryBudgetTokens",
        "lookaheadHeadroomTokens",
        "extraSummarizationTokens",
        "structured",
    ];
    const ratios = { memoryTokensRatio: 0.25, lookaheadHeadroomRatio: 0.125, extraSummarizationRatio: 0.5 };
    const tokenPreset = (id: string, memory: number, headroom: number, extra: number) =>
        createHypaV3Preset(
            id,
            {
                ...ratios,
                budgetMode: "tokens",
                memoryBudgetTokens: memory,
                lookaheadHeadroomTokens: headroom,
                extraSummarizationTokens: extra,
            },
            id,
        );

    it("exports token amounts as rounded and clamped ratios of the selected root context without changing stored presets", async () => {
        const presets = [
            tokenPreset("rounded", 2666, 1234, 875),
            tokenPreset("capped", 16000, 24000, 8000),
            tokenPreset("extra-capped", 2666, 0, 12000),
            tokenPreset("zero", 0, 0, 0),
            createHypaV3Preset("Ratio", { ...ratios, budgetMode: "ratio" }, "ratio"),
        ];
        const snapshot = await snapshotOf((w) => {
            seedLibrary(w);
            w.put(COLLECTION_KIND.hypaV3Presets, "main", { items: presets, selectedId: "rounded" });
        });
        const before = structuredClone(snapshot);
        // Prompt A overrides the profile's 4000 with 8000; B uses the profile. These are
        // configured amounts / C, irrespective of maxResponse or the runtime reduction.
        const cases = [
            {
                promptPresetId: "ppA",
                context: 8000,
                ratios: [
                    [0.33, 0.15, 0.11],
                    [1, 0.99, 0],
                    [0.33, 0, 0.67],
                    [0, 0, 0],
                    [0.25, 0.125, 0.5],
                ],
            },
            {
                promptPresetId: "ppB",
                context: 4000,
                ratios: [
                    [0.67, 0.31, 0.22],
                    [1, 0.99, 0],
                    [0.67, 0, 0.33],
                    [0, 0, 0],
                    [0.25, 0.125, 0.5],
                ],
            },
        ];
        for (const testCase of cases) {
            const { db } = exportOf(snapshot, { promptPresetId: testCase.promptPresetId });
            expect(db.maxContext).toBe(testCase.context);
            const exported = db.hypaV3Presets as { settings: Root }[];
            expect(exported).toHaveLength(presets.length);
            for (const [i, preset] of exported.entries()) {
                const [memoryTokensRatio, lookaheadHeadroomRatio, extraSummarizationRatio] = testCase.ratios[i];
                const kept = Object.fromEntries(
                    Object.entries(presets[i].settings).filter(([key]) => !newFields.includes(key)),
                );
                expect(preset.settings).toEqual({
                    ...kept,
                    memoryTokensRatio,
                    lookaheadHeadroomRatio,
                    extraSummarizationRatio,
                });
                for (const field of newFields) expect(preset.settings).not.toHaveProperty(field);
            }
            expect(snapshot).toEqual(before);
        }
    });

    it("keeps stored ratios when the exported root context is not positive while dropping token fields", async () => {
        const preset = tokenPreset("tokens", 6000, 4000, 1000);
        const snapshot = await snapshotOf((w) => {
            seedLibrary(w);
            w.put(COLLECTION_KIND.hypaV3Presets, "main", { items: [preset], selectedId: preset.id });
        });
        for (const context of [0, -1]) {
            // Raw export rows let the boundary see a context the profile normalization keeps.
            const rows = snapshot.rows.map((row) => {
                if (row.kind !== COLLECTION_KIND.modelProfiles) return row;
                const profiles = JSON.parse(row.text) as Root[];
                profiles.find((profile) => profile.id === "pMain")!.maxContext = context;
                return { ...row, text: JSON.stringify(profiles) };
            });
            const before = structuredClone(rows);
            const { db } = buildUpstreamDatabase(rows, snapshot, { ...SELECT_A, promptPresetId: "ppB" });
            expect(db.maxContext).toBe(context);
            const settings = (db.hypaV3Presets as { settings: Root }[])[0].settings;
            expect(settings).toMatchObject(ratios);
            for (const field of newFields) expect(settings).not.toHaveProperty(field);
            expect(rows).toEqual(before);
        }
    });
});

describe("buildUpstreamDatabase: characters and chats", () => {
    it("reports skipped checkpoint counts without loading payloads and omits a zero count", async () => {
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const store = createResourceStore({ file: ":memory:", kinds, now: () => NOW });
        const dir = mkdtempSync(path.join(os.tmpdir(), "risu-export-checkpoints-"));
        const file = path.join(dir, "copy.sqlite");
        try {
            store.put(kinds.get("characters")!, "c", { chaId: "c", name: "Guide" }, null);
            store.applyChanges({
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: null,
                        ops: [{ op: "create", chat: { message: [{ chatId: "m", role: "user", data: "Hello" }] } }],
                    },
                ],
            });
            await store.backupTo(file);
            const empty = readSnapshot(file, kinds);
            expect(excluded(exportOf(empty).report, "checkpoints")).toBeUndefined();
            expect(store.checkpoints.save("c", "k", "First", "manual")).not.toBeNull();
            expect(store.checkpoints.save("c", "k", "Second", "manual")).not.toBeNull();
            rmSync(file);
            await store.backupTo(file);
            const captured = readSnapshot(file, kinds);
            expect(captured).not.toHaveProperty("checkpoints");
            expect(excluded(exportOf(captured).report, "checkpoints")).toEqual({
                code: "checkpoints",
                count: 2,
                examples: [],
            });
        } finally {
            store.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("strips reroll fields from every message, keeps selected text, and counts messages with candidates once", async () => {
        const { db, report } = exportOf(await candidateSnapshot());
        const messages = (db.characters as Root[]).flatMap((character) =>
            (character.chats as Root[]).flatMap((chat) => chat.message as Root[]),
        );
        expect(messages.map(({ data }) => data)).toEqual(["Selected reply", "Checkpoint only", "Group selected"]);
        for (const message of messages) {
            for (const field of ["candidates", "selected", "candidatesRevision", "scriptstateCheckpoint"]) {
                expect(message).not.toHaveProperty(field);
            }
        }
        expect(
            report.excluded
                .filter(({ code }) => code === "message-candidates")
                .map(({ code, count }) => ({ code, count })),
        ).toEqual([{ code: "message-candidates", count: 2 }]);
    });

    it("strips a checkpoint without reporting candidate loss when no message has candidates", async () => {
        const snapshot = await snapshotOf((w) => {
            w.put("characters", "choices", { chaId: "choices", name: "Choices", type: "character" });
            w.chat("choices", "chat", {
                message: [
                    {
                        chatId: "reply",
                        role: "char",
                        data: "Only reply",
                        scriptstateCheckpoint: { before: null, after: { score: 1 } },
                    },
                ],
            });
        });
        const { db, report } = exportOf(snapshot);
        expect(chatsOf(db, "Choices")[0].message).toEqual([{ chatId: "reply", role: "char", data: "Only reply" }]);
        expect(excluded(report, "message-candidates")).toBeUndefined();
    });

    it("leaves out what the discarded replies of a message had cost", async () => {
        const reply = { chatId: "reply", role: "char", data: "Reply" };
        const cost = { totalUsd: 1, inputUsd: 1, cacheReadUsd: 0, outputUsd: 0, pricingSource: "catalog" };
        const snapshot = await snapshotOf((w) => {
            w.put("characters", "paid", { chaId: "paid", name: "Paid", type: "character" });
            w.chat("paid", "chat", { message: [{ ...reply, discarded: { cost } }] });
        });
        expect(chatsOf(exportOf(snapshot).db, "Paid")[0].message).toEqual([reply]);
    });

    it("omits writer settings from every preset and Structured Memory overrides from characters, groups, and their chats", async () => {
        const snapshot = await snapshotOf((w) => {
            seedLibrary(w);
            w.put(COLLECTION_KIND.hypaV3Presets, "main", {
                items: [
                    createHypaV3Preset(
                        "Ratio",
                        { structured: { language: "ko", instructions: "Writer only" } },
                        "ratio",
                    ),
                    createHypaV3Preset("Tokens", { budgetMode: "tokens", structured: { language: "ja" } }, "tokens"),
                ],
                selectedId: "tokens",
            });
            for (const type of ["character", "group"]) {
                w.put(RESOURCE_KIND.characters, type, {
                    chaId: type,
                    name: type,
                    type,
                    structuredMemoryLanguage: "ko",
                    structuredMemoryInstructions: "Always record HP and MP.",
                });
                for (const id of ["one", "two"]) {
                    w.chat(type, id, {
                        name: id,
                        message: [{ role: "user", data: `${type} ${id}`, chatId: "m" }],
                        structuredMemoryLanguage: "ja",
                        structuredMemoryHighlight: id === "one" ? "none" : "all",
                    });
                }
            }
        });
        const { db } = exportOf(snapshot);
        const presets = db.hypaV3Presets as { name: string; settings: Root }[];
        expect(presets.map((preset) => preset.name)).toEqual(["Ratio", "Tokens"]);
        for (const preset of presets) expect(preset.settings).not.toHaveProperty("structured");
        for (const type of ["character", "group"]) {
            const owner = characterNamed(db, type);
            expect(owner).not.toHaveProperty("structuredMemoryLanguage");
            expect(owner).not.toHaveProperty("structuredMemoryInstructions");
            const chats = chatsOf(db, type);
            expect(chats.map((chat) => chat.name)).toEqual(["one", "two"]);
            for (const chat of chats) {
                expect(chat).not.toHaveProperty("structuredMemoryLanguage");
                expect(chat).not.toHaveProperty("structuredMemoryHighlight");
                expect(chat.message).toEqual([{ role: "user", data: `${type} ${chat.name}`, chatId: "m" }]);
            }
        }
    });

    it("strips lore overrides from every exported character and group chat", async () => {
        const snapshot = await snapshotOf((w) => {
            for (const type of ["character", "group"]) {
                w.put(RESOURCE_KIND.characters, type, { chaId: type, name: type, type });
                for (const id of ["one", "two"]) {
                    w.chat(type, id, {
                        name: id,
                        message: [{ role: "user", data: `${type} ${id}`, chatId: "m" }],
                        loreOverrides: [{ entry: { id: "owner", content: "Only in metatron" }, off: id === "one" }],
                    });
                }
            }
        });
        const { db } = exportOf(snapshot);
        for (const type of ["character", "group"]) {
            const chats = chatsOf(db, type);
            expect(chats.map((chat) => chat.name)).toEqual(["one", "two"]);
            for (const chat of chats) {
                expect(chat).not.toHaveProperty("loreOverrides");
                expect(chat.message).toEqual([{ role: "user", data: `${type} ${chat.name}`, chatId: "m" }]);
            }
        }
    });

    it("omits and reports trashed chats before locating the selected chat in upstream order", async () => {
        const snapshot = await snapshotOf(
            (w) => {
                w.put("characters", "c", { chaId: "c", type: "character", name: "Story" });
                w.chat("c", "selected", { name: "Selected" });
                w.chat("c", "first", { name: "First" }, 0);
                w.chat("c", "hidden", { name: "Hidden" }, 0);
            },
            {
                editCopy(db) {
                    db.prepare("UPDATE chats SET trashedAt = ? WHERE id = 'hidden'").run(NOW - 1);
                },
            },
        );
        const { db, report } = exportOf(snapshot, { selectedChat: { characterId: "c", chatId: "selected" } });
        const character = characterNamed(db, "Story");
        expect((character.chats as Root[]).map((chat) => chat.id)).toEqual(["first", "selected"]);
        expect(character.chatPage).toBe(1);
        expect(excluded(report, "trashed-chats")).toEqual({ code: "trashed-chats", count: 1, examples: [] });
    });

    it("rebuilds chats in chatOrders order, strips metatron chat fields and translations, and sets lastDate", async () => {
        const { db, report } = exportOf(await snapshotOf(), { selectedChat: { characterId: "c1", chatId: "k1" } });
        const alice = characterNamed(db, "Alice");
        const chats = alice.chats as Root[];
        expect(chats.map((chat) => chat.name)).toEqual(["K2", "K1"]);
        expect(alice.chatPage).toBe(1);
        expect(characterNamed(db, "Bob").chatPage).toBe(0);
        const k1 = chats[1];
        for (const field of [
            "pinned",
            "memos",
            "togglePresetId",
            "promptPresetId",
            "modelPresetId",
            "translatorPresetId",
            "autoTranslate",
            "translateBotOnly",
            "bilingualDisplay",
            "bilingualEmphasis",
            "bilingualSentences",
        ]) {
            expect(k1, field).not.toHaveProperty(field);
        }
        expect(k1.id).toBe("k1");
        expect(k1.useLocallySetGlobalVariables).toBe(true);
        expect(k1.GLGlobalVariables).toEqual({ toggle_x: "1" });
        expect(chats[0]).not.toHaveProperty("useLocallySetGlobalVariables");
        const messages = k1.message as Root[];
        expect(messages.map((message) => message.data)).toEqual(["hello {{inlay::abc}}", "hi there"]);
        expect(messages[0]).not.toHaveProperty("translation");
        expect(messages.every((message) => typeof message.chatId === "string")).toBe(true);
        // The stored 500 is older than the newest message; the other chat keeps its message time.
        expect(k1.lastDate).toBe(3000);
        expect(chats[0].lastDate).toBe(2000);
        expect(excluded(report, "chat-fields")).toMatchObject({ count: 1 });
        expect(excluded(report, "chat-fields")!.examples).toEqual(
            expect.arrayContaining(["pinned", "memos", "togglePresetId"]),
        );
        expect(excluded(report, "message-translations")).toMatchObject({ count: 1 });
        expect(excluded(report, "inlays")).toMatchObject({ count: 1, examples: ["Alice"] });
        // Zed and the group hold the empty first chat each.
        expect(report.counts).toMatchObject({ characters: 4, groups: 1, chats: 5, messages: 4 });
    });

    it.each([true, false])(
        "omits and reports firstMessageDisabled=%s while keeping the selected greeting",
        async (disabled) => {
            const snapshot = await snapshotOf((w) => {
                w.put(RESOURCE_KIND.characters, "c", {
                    chaId: "c",
                    type: "character",
                    name: "Owner",
                    firstMessage: "Main greeting",
                    alternateGreetings: ["First alternate", "Selected alternate"],
                });
                w.chat("c", "k", { name: "Chat", firstMessageDisabled: disabled, fmIndex: 1 });
            });

            const { decoded, exported } = libraryRoundTrip(snapshot);
            const [chat] = chatsOf(decoded, "Owner");
            expect(chat).not.toHaveProperty("firstMessageDisabled");
            expect(chat.fmIndex).toBe(1);
            expect((characterNamed(decoded, "Owner").alternateGreetings as string[])[1]).toBe("Selected alternate");
            expect(excluded(exported.report, "chat-fields")).toEqual({
                code: "chat-fields",
                count: 1,
                examples: ["firstMessageDisabled"],
            });
        },
    );

    it("strips metatron character fields, refreshes an expired trash time only, and raises lastInteraction", async () => {
        const { db, report } = exportOf(await snapshotOf());
        const alice = characterNamed(db, "Alice");
        expect(alice).not.toHaveProperty("customNotificationMessage");
        expect(alice).not.toHaveProperty("remoteMedia");
        expect(alice).not.toHaveProperty("supaMemoryOnCount");
        expect(excluded(report, "character-fields")).toMatchObject({
            count: 1,
            examples: ["customNotificationMessage", "remoteMedia", "supaMemoryOnCount"],
        });
        // Upstream deletes a character trashed three days ago at boot; zero means not trashed.
        expect(characterNamed(db, "Bob").trashTime).toBe(NOW);
        expect(characterNamed(db, "Zed").trashTime).toBe(0);
        expect(converted(report, "trash-time-refreshed")).toMatchObject({ count: 1, examples: ["Bob"] });
        // Upstream's cold storage reads lastInteraction: at least the newest chat.
        expect(alice.lastInteraction).toBe(3000);
        expect(characterNamed(db, "Bob").lastInteraction).toBe(2500);
        expect(characterNamed(db, "Zed")).not.toHaveProperty("lastInteraction");
        const group = characterNamed(db, "Group");
        expect(group.type).toBe("group");
        expect(group.characters).toEqual(["c1", "c2"]);
        // A character without chats gets upstream's empty first chat (upstream reads `chats[chatPage]` unguarded).
        expect(group.chats).toEqual([{ message: [], note: "", name: "Chat 1", localLore: [] }]);
        expect(chatsOf(db, "Zed")).toEqual([{ message: [], note: "", name: "Chat 1", localLore: [] }]);
    });

    it("leaves a recent trash time alone", async () => {
        const { db, report } = exportOf(
            await snapshotOf(
                (w) => {
                    w.put(RESOURCE_KIND.characters, "c", {
                        chaId: "c",
                        type: "character",
                        name: "Recent",
                        trashTime: NOW - THREE_DAYS + 1,
                    });
                },
                { now: () => NOW - THREE_DAYS + 1 },
            ),
        );
        expect(characterNamed(db, "Recent").trashTime).toBe(NOW - THREE_DAYS + 1);
        expect(converted(report, "trash-time-refreshed")).toBeUndefined();
    });

    it("strips device plugin storage and reports it", async () => {
        const { db, report } = exportOf(await snapshotOf());
        expect(db.pluginCustomStorage).toEqual({ keep: "yes" });
        expect(excluded(report, "plugin-storage")).toMatchObject({ count: 3, examples: ["plug"] });
        expect(db.plugins).toEqual([{ name: "plug", displayName: "Plug" }]);
        expect(report.counts).toMatchObject({ plugins: 1, modules: 1 });
    });

    it("exports deferred TypeScript plugins as JavaScript and reports scripts it cannot convert", async () => {
        const defaults = { version: "3.0" as const, arguments: {}, realArg: {}, customLink: [], argMeta: {} };
        const typescript = { scriptLanguage: "typescript" } as const;
        const javascript = { ...defaults, name: "JavaScript", enabled: true, script: "const  count = 3;\n" };
        const plugins = [
            { ...defaults, ...typescript, name: "Enabled", enabled: true, script: "const count: number = 1;" },
            { ...defaults, ...typescript, name: "Disabled", enabled: false, script: "const count: number = 2;" },
            javascript,
            { ...defaults, ...typescript, name: "Invalid", enabled: true, script: "const count: number = ;" },
            { ...defaults, ...typescript, name: "Module", enabled: true, script: "export const count: number = 4;" },
        ] satisfies RisuPlugin[];
        const snapshot = await snapshotOf((w) => {
            w.put(RESOURCE_KIND.plugins, "main", plugins);
            w.put(RESOURCE_KIND.pluginStorage, "main", { _pluginStorage: { ignored: 1 }, keep: { value: true } });
        });

        const { decoded, exported } = libraryRoundTrip(snapshot);
        const [enabled, disabled, unchanged, ...rejected] = decoded.plugins as RisuPlugin[];
        expect(enabled?.script.trim()).toBe("const count = 1;");
        expect(disabled?.script.trim()).toBe("const count = 2;");
        expect(enabled).toMatchObject({ name: "Enabled", enabled: true });
        expect(disabled).toMatchObject({ name: "Disabled", enabled: false });
        expect(enabled).not.toHaveProperty("scriptLanguage");
        expect(disabled).not.toHaveProperty("scriptLanguage");
        expect(unchanged).toEqual(javascript);
        expect(rejected).toEqual([]);
        expect(exported.report.counts.plugins).toBe(3);
        expect(converted(exported.report, "plugin-typescript-compiled")).toMatchObject({
            count: 2,
            examples: ["Enabled", "Disabled"],
        });
        expect(excluded(exported.report, "plugin-typescript-uncompilable")).toMatchObject({
            count: 2,
            examples: ["Invalid", "Module"],
        });
        expect(excluded(exported.report, "plugin-storage")?.examples).toEqual(["Enabled", "Disabled", "JavaScript"]);
        expect(decoded.pluginCustomStorage).toEqual({ keep: { value: true } });
        const source = snapshot.rows.find(({ kind, id }) => kind === RESOURCE_KIND.plugins && id === "main");
        expect(JSON.parse(source!.text)).toEqual(plugins);
    });
});

describe("buildUpstreamDatabase: assets", () => {
    it("collects each referenced asset once and leaves the inventory check to the route", async () => {
        const { assetKeys, report } = exportOf(await snapshotOf());
        const byKey = Object.fromEntries(assetKeys.map((asset) => [asset.key, asset]));
        expect(byKey).toMatchObject({
            "assets/alice.png": { owner: "Alice", role: "profile" },
            "assets/happy.png": { owner: "Alice", role: "emotion" },
            "assets/bg.png": { owner: "Alice", role: "additional" },
            "assets/voice.wav": { owner: "Alice", role: "vits" },
            "assets/cc.png": { owner: "Alice", role: "ccAsset" },
            "assets/ref.wav": { owner: "Alice", role: "sovitsReference" },
            "assets/group.png": { owner: "Group", role: "profile" },
            "assets/background.png": { role: "background" },
            // The selected persona's icon is also the root `userIcon`, which the walker meets first.
            "assets/uma.png": { owner: "", role: "userIcon" },
            "assets/vic.png": { owner: "Vic", role: "persona" },
            "assets/embedded.png": { owner: "Vic", role: "module" },
            "assets/embedded-icon.png": { owner: "Vic", role: "moduleIcon" },
            "assets/folder.png": { owner: "Folder", role: "folder" },
            "assets/folder-file.png": { owner: "Folder", role: "folder" },
            "assets/presetA.png": { owner: "Prompt A", role: "preset" },
            "assets/module.png": { owner: "Mod", role: "module" },
            "assets/module-icon.png": { owner: "Mod", role: "moduleIcon" },
        });
        expect(Object.keys(byKey)).toHaveLength(17);
        expect(assetKeys).toHaveLength(17);
        expect(report.missing).toEqual([]);
        expect(report.counts.assets).toBe(0);
    });

    it("walks only assets/ keys and dedups a key referenced twice, keeping the first owner", () => {
        const assets = collectUpstreamAssetReferences({
            characters: [
                { name: "A", image: "assets/shared.png", emotionImages: [["e", "assets/shared.png"]] },
                { name: "B", image: "https://example/not-an-asset.png", emotionImages: [["x", 5]] },
            ],
            userIcon: "assets/user.png",
            personas: [{ name: "P", icon: "assets/shared.png" }],
        });
        expect(assets).toEqual([
            { key: "assets/shared.png", owner: "A", role: "profile" },
            { key: "assets/user.png", owner: "", role: "userIcon" },
        ]);
    });

    it("uses the same nested plugin references on import and export and keeps the first owner of shared keys", () => {
        const characters = [{ name: "A", image: "assets/shared.png" }];
        const pluginStorage = {
            firstPlugin: { images: [["assets/shared.png", "assets/plugin.png"]] },
            secondPlugin: ["assets/plugin.png", { image: "assets/second.png" }],
        };
        const expected = [
            { key: "assets/shared.png", owner: "A", role: "profile" },
            { key: "assets/plugin.png", owner: "firstPlugin", role: "plugin" },
            { key: "assets/second.png", owner: "secondPlugin", role: "plugin" },
        ];
        expect(collectUpstreamAssetReferences({ characters, pluginCustomStorage: pluginStorage })).toEqual(expected);
        expect(
            collectAssetReferences([
                { kind: RESOURCE_KIND.characters, data: characters[0] },
                { kind: RESOURCE_KIND.pluginStorage, data: pluginStorage },
            ]),
        ).toEqual(expected);
    });
});

describe("buildUpstreamDatabase: purity", () => {
    it("does not mutate the snapshot rows, the chat tables, or the options", async () => {
        const snapshot = await snapshotOf();
        const before = JSON.stringify(snapshot);
        const options: UpstreamExportOptions = {
            ...SELECT_A,
            includeSecrets: true,
            selectedChat: { characterId: "c1", chatId: "k1" },
        };
        const optionsBefore = JSON.stringify(options);
        const first = buildUpstreamDatabase(snapshot.rows, snapshot, options);
        expect(JSON.stringify(snapshot)).toBe(before);
        expect(JSON.stringify(options)).toBe(optionsBefore);
        // The result shares nothing with the rows: a second export is equal and independent.
        const second = buildUpstreamDatabase(snapshot.rows, snapshot, options);
        expect(second.db).toEqual(first.db);
        expect(second.report).toEqual(first.report);
        (first.db.characters as Root[])[0].name = "changed";
        expect((second.db.characters as Root[])[0].name).toBe("Alice");
    });

    it("encodes to bytes `decodeUpstreamSave` decodes back to the same database", async () => {
        const { db } = exportOf(await snapshotOf(), { includeSecrets: true });
        const decoded = decodeUpstreamSave(encodeUpstreamDatabase(db), LIMIT).database;
        expect(decoded).toEqual(JSON.parse(JSON.stringify(db)));
    });
});

describe("Structured Memory export", () => {
    const real = { summaries: [{ text: "Real HypaV3", chatMemos: [], isImportant: false }] };
    it("reports only customized Structured Memory presets by name as left out", async () => {
        const snapshot = await snapshotOf((w) => {
            w.put(COLLECTION_KIND.hypaV3Presets, "main", {
                items: [
                    createHypaV3Preset("Default", {}, "default"),
                    createHypaV3Preset("Korean", { structured: { language: "ko" } }, "korean"),
                    createHypaV3Preset("Batch pages", { structured: { patchBatchEvents: 5 } }, "batch"),
                ],
                selectedId: "default",
            });
        });
        const { db, report } = exportOf(snapshot);
        for (const { settings } of db.hypaV3Presets as { settings: Root }[]) {
            expect(settings).not.toHaveProperty("structured");
        }
        expect(excluded(report, "structured-memory-presets")).toEqual({
            code: "structured-memory-presets",
            count: 2,
            examples: ["Korean", "Batch pages"],
        });
    });

    it("counts omitted pages and threads even without events or after a chat changes memory mode", async () => {
        const history = projectionHistory();
        const pages = memoryRecords(["manual", "notes"], "Manual gate notes").pages;
        pages[0].sections[0].userCorrected = true;
        const threads = memoryRecords(["gate", "keeper", "key"], "Find the gate keeper").threads;
        const snapshot = await snapshotOf(
            (w) => {
                w.put("characters", "memory", { chaId: "memory", type: "character", name: "Memory" });
                for (const id of ["events", "no-events", "changed-mode"]) {
                    w.chat("memory", id, { name: id, memoryMode: "structuredMemory", message: history.messages });
                }
            },
            {
                populate: (store) => {
                    writeMemory(store, "memory", "events", {
                        events: history.events,
                        pages: pages.slice(0, 1),
                        threads: threads.slice(0, 1),
                    });
                    writeMemory(store, "memory", "no-events", { pages: pages.slice(1) });
                    writeMemory(store, "memory", "changed-mode", { threads: threads.slice(1) });
                    store.applyChanges({
                        chats: [
                            {
                                characterId: "memory",
                                chatId: "changed-mode",
                                baseRevision: store.chatRevision("memory", "changed-mode")!,
                                ops: [{ op: "meta", set: { memoryMode: "hypaV3" } }],
                            },
                        ],
                    });
                },
                editCopy: (db) => {
                    for (const [table, expected] of [
                        ["memory_pages", pages],
                        ["memory_threads", threads],
                    ] as const) {
                        const rows = db.prepare(`SELECT data FROM ${table} ORDER BY seq`).all();
                        expect(rows.map((row) => JSON.parse(row.data as string))).toEqual(expected);
                    }
                },
            },
        );
        const before = JSON.stringify(snapshot);
        const { db, report } = exportOf(snapshot);
        expect(excluded(report, "memory-pages")).toEqual({ code: "memory-pages", count: 2, examples: [] });
        expect(excluded(report, "memory-threads")).toEqual({ code: "memory-threads", count: 3, examples: [] });
        expect(converted(report, "memory-projected")).toMatchObject({ count: 1 });
        expect(chatsOf(db, "Memory").find((chat) => chat.name === "events")!.hypaV3Data).toEqual(history.expected);
        expect(JSON.stringify(db)).not.toContain("Manual gate notes");
        expect(JSON.stringify(db)).not.toContain("Find the gate keeper");
        expect(JSON.stringify(snapshot)).toBe(before);
    });

    async function memorySnapshot(
        algorithm: "structuredMemory" | "hypaV3" = "structuredMemory",
        editCopy?: (db: DatabaseSync) => void,
    ) {
        const history = projectionHistory();
        return snapshotOf(
            (w) => {
                w.put("characters", "memory", { chaId: "memory", type: "character", name: "Memory" });
                for (const [id, hypaV3Data] of [
                    ["projected", undefined],
                    ["empty", { summaries: [] }],
                    ["owned", real],
                    ["no-events", undefined],
                ] as const) {
                    w.chat("memory", id, {
                        name: id,
                        note: "Stored note",
                        memoryMode: algorithm,
                        message: history.messages,
                        ...(hypaV3Data ? { hypaV3Data } : {}),
                    });
                }
            },
            {
                populate: (store) => {
                    for (const id of ["projected", "empty", "owned"])
                        writeMemory(store, "memory", id, { events: history.events });
                },
                editCopy,
            },
        );
    }

    it("exports records as HypaV3 summaries only for chats whose own mode selects Structured Memory", async () => {
        const history = projectionHistory();
        for (const algorithm of ["structuredMemory", "hypaV3"]) {
            const snapshot = await snapshotOf(
                (w) => {
                    w.put(SECTION_KIND.ui, "main", { memoryAlgorithmType: algorithm });
                    w.put("memoryTranslateMedia", "main", { hypaV3: true, supaModelType: "none" });
                    w.put("characters", "memory", { chaId: "memory", type: "character", name: "Memory" });
                    for (const [id, memoryMode] of [
                        ["structured", "structuredMemory"],
                        ["hypa", "hypaV3"],
                        ["owned", "structuredMemory"],
                    ] as const) {
                        w.chat("memory", id, {
                            name: id,
                            message: history.messages,
                            memoryMode,
                            memoryEnabled: false,
                            ...(id === "owned" ? { hypaV3Data: real } : {}),
                        });
                    }
                },
                {
                    populate: (store) => {
                        for (const id of ["structured", "hypa", "owned"])
                            writeMemory(store, "memory", id, { events: history.events });
                    },
                },
            );
            const { db } = exportOf(snapshot);
            const chats = chatsOf(db, "Memory");
            expect(chats.find(({ name }) => name === "structured")!.hypaV3Data).toEqual(history.expected);
            expect(chats.find(({ name }) => name === "hypa")).not.toHaveProperty("hypaV3Data");
            expect(chats.find(({ name }) => name === "owned")!.hypaV3Data).toEqual(real);
        }
    });

    it("exports the reconciled chronological projection unsealed using the snapshot algorithm and stored summary ownership", async () => {
        for (const algorithm of ["structuredMemory", "hypaV3"] as const) {
            const snapshot = await memorySnapshot(algorithm);
            const { db, report } = exportOf(snapshot);
            const chats = chatsOf(db, "Memory");
            const chat = (id: string) => chats.find((chat) => chat.name === id)!;
            expect(chat("owned").hypaV3Data).toEqual(real);
            expect(chat("no-events")).not.toHaveProperty("hypaV3Data");
            if (algorithm === "structuredMemory") {
                for (const id of ["projected", "empty"])
                    expect(chat(id).hypaV3Data).toEqual(projectionHistory().expected);
                expect(converted(report, "memory-projected")).toMatchObject({ count: 2 });
            } else {
                expect(chat("projected")).not.toHaveProperty("hypaV3Data");
                expect(chat("empty").hypaV3Data).toEqual({ summaries: [] });
                expect(converted(report, "memory-projected")).toBeUndefined();
            }
            expect(JSON.stringify(db)).not.toContain("structuredMemoryProjection");
        }
    });

    it("exports stored chats and reports unreadable memory after malformed events or a failed memory walk, but refuses other corrupt tables", async () => {
        const base = await memorySnapshot("structuredMemory");
        const projectedSeq = base.chats.find((chat) => chat.id === "projected")!.seq;
        const malformed = {
            ...base,
            memoryEvents: base.memoryEvents!.map((row) =>
                row.chatSeq === projectedSeq ? { ...row, data: "{bad json" } : row,
            ),
        };
        const exported = exportOf(malformed);
        expect(chatsOf(exported.db, "Memory").find((chat) => chat.name === "projected")).not.toHaveProperty(
            "hypaV3Data",
        );
        expect(chatsOf(exported.db, "Memory").find((chat) => chat.name === "empty")!.hypaV3Data).toEqual(
            projectionHistory().expected,
        );
        expect(excluded(exported.report, "memory-unreadable")).toMatchObject({ count: 1 });
        const broken = await memorySnapshot("structuredMemory", (db) => db.exec("DROP TABLE memory_runs"));
        expect(broken.memoryEvents).toBeNull();
        const fallback = exportOf(broken);
        const chats = chatsOf(fallback.db, "Memory");
        expect(chats.find((chat) => chat.name === "projected")).not.toHaveProperty("hypaV3Data");
        expect(chats.find((chat) => chat.name === "empty")!.hypaV3Data).toEqual({ summaries: [] });
        expect(chats.find((chat) => chat.name === "owned")!.hypaV3Data).toEqual(real);
        expect(excluded(fallback.report, "memory-unreadable")).toBeDefined();
        expect(converted(fallback.report, "memory-projected")).toBeUndefined();
        await expect(
            memorySnapshot("structuredMemory", (db) => db.exec("UPDATE chatMetadata SET meta = 'null'")),
        ).rejects.toThrow();
    });
});

it("exports complete legacy HypaMemory arrays for older checkpoints", async () => {
    const newest = { id: "b", supa: "Recent", hypa: ["first", "next"] };
    const previous = { id: "a", supa: "Earlier", hypa: [] };
    const supaMemoryData = "hypa:\n" + JSON.stringify([newest, { ...previous, hypaPrefix: 1 }]);
    const snapshot = await snapshotOf((w) => {
        w.put("characters", "legacy", { chaId: "legacy", type: "character", name: "Legacy" });
        w.chat("legacy", "history", { name: "history", message: [], supaMemoryData });
    });
    const data = chatsOf(exportOf(snapshot).db, "Legacy")[0].supaMemoryData as string;
    expect(JSON.parse(data.slice("hypa:\n".length))).toEqual([newest, { ...previous, hypa: ["first"] }]);
});

it("exports each owner's resolved memory switch and strips the four chat-only settings", async () => {
    const memory = {
        memoryMode: "structuredMemory",
        memoryPresetId: "chat-preset",
        memoryProfileId: "chat-connection",
    };
    const snapshot = await snapshotOf((w) => {
        w.put("memoryTranslateMedia", "main", { hypaV3: true, supaModelType: "none" });
        w.put("hypaV3Presets", "main", {
            items: [
                createHypaV3Preset("Manual", { alwaysToggleOn: false }, "manual"),
                createHypaV3Preset("Auto", { alwaysToggleOn: true }, "automatic"),
            ],
            selectedId: "automatic",
        });
        for (const [id, supaMemory] of [
            ["mixed", false],
            ["off", true],
            ["default", false],
            ["empty", false],
        ] as const) {
            w.put("characters", id, { chaId: id, type: "character", name: id, supaMemory });
        }
        w.chat("mixed", "off", { name: "off", message: [], ...memory, memoryEnabled: false });
        w.chat("mixed", "on", { name: "on", message: [], ...memory, memoryEnabled: true });
        w.chat("off", "off", { name: "off", message: [], ...memory, memoryEnabled: false });
        w.chat("default", "default", { name: "default", message: [] });
    });
    const { db } = exportOf(snapshot);
    expect(["mixed", "off", "default", "empty"].map((name) => characterNamed(db, name).supaMemory)).toEqual([
        true,
        false,
        true,
        true,
    ]);
    // The selected preset is second, and must be resolved before its id becomes upstream's index.
    expect(db.hypaV3PresetId).toBe(1);
    for (const character of db.characters as Root[]) {
        for (const chat of character.chats as Root[]) {
            for (const key of ["memoryEnabled", "memoryMode", "memoryPresetId", "memoryProfileId"]) {
                expect(chat).not.toHaveProperty(key);
            }
        }
    }
});

describe("upstream character speech credential export", () => {
    it("rebuilds character speech apiKey only with includeSecrets and counts the bound key as used", async () => {
        const snapshot = await snapshotOf((w) => {
            w.put("credentials", "main", [
                { id: "speech", name: "Speech key", type: "custom" },
                { id: "unused", name: "Unused key", type: "openai" },
            ]);
            w.put("llmSecrets", "main", {
                credentials: { speech: { key: "export-speech-secret" }, unused: { key: "unused-secret" } },
            });
            w.put("characters", "speaker", {
                chaId: "speaker",
                name: "Speaker",
                oaiTTSConfig: {
                    enabled: true,
                    credentialId: "speech",
                    baseURL: "https://speech.test/v1",
                    voice: "nova",
                },
            });
        });
        const included = exportOf(snapshot, { includeSecrets: true });
        expect(characterNamed(included.db, "Speaker").oaiTTSConfig).toEqual({
            enabled: true,
            apiKey: "export-speech-secret",
            baseURL: "https://speech.test/v1",
            voice: "nova",
        });
        expect(excluded(included.report, "named-keys")).toMatchObject({ count: 1, examples: ["Unused key"] });
        expect(excluded(included.report, "api-keys")).toBeUndefined();
        const omitted = exportOf(snapshot, { includeSecrets: false });
        expect(characterNamed(omitted.db, "Speaker").oaiTTSConfig).toEqual({
            enabled: true,
            apiKey: "",
            baseURL: "https://speech.test/v1",
            voice: "nova",
        });
        expect(JSON.stringify(omitted.db)).not.toContain("export-speech-secret");
        expect(excluded(omitted.report, "api-keys")?.examples).toContain("oaiTTSConfig.apiKey");
    });
});

it("exports only the head to upstream bin, stripping version metadata and chat pins", async () => {
    const snapshot = await snapshotOf((w) => {
        w.put("characters", "c", {
            chaId: "c",
            name: "Head",
            firstMessage: "Current greeting",
            versions: [{ id: "v1", label: "Original", characterVersion: "1", createdAt: 1 }],
        });
        w.put("characterVersions", "v1", {
            id: "v1",
            characterId: "c",
            label: "Original",
            createdAt: 1,
            card: { name: "Snapshot-only name", firstMessage: "Historical greeting" },
        });
        w.chat("c", "k", { name: "Pinned chat", characterVersionId: "v1", message: [] });
    });
    const { db } = exportOf(snapshot);
    const exported = characterNamed(db, "Head");
    expect(exported).toHaveProperty("firstMessage", "Current greeting");
    expect(exported).not.toHaveProperty("versions");
    expect(chatsOf(db, "Head")).toHaveLength(1);
    expect(chatsOf(db, "Head")[0]).not.toHaveProperty("characterVersionId");
    expect(db).not.toHaveProperty("characterVersions");
    expect((db.characters as Root[]).map((character) => character.name)).toEqual(["Head"]);
    expect(JSON.stringify(db)).not.toContain("Snapshot-only name");
    expect(JSON.stringify(db)).not.toContain("Historical greeting");
});

it("maps local kimiK3PreservedThinking (29) to upstream 28 and omits local claudeTemperatureOrTopP (28) on export", async () => {
    const snapshot = await snapshotOf((w) => {
        w.put(COLLECTION_KIND.customModels, "main", [
            {
                id: "xcustom:::kimi",
                internalId: "kimi-k3",
                name: "Kimi K3",
                url: "https://example.test",
                format: 0,
                flags: [8, 28, 29],
                tokenizer: 0,
                params: "",
            },
        ]);
        w.put(COLLECTION_KIND.modelProfiles, "main", [
            { id: "p1", name: "Kimi", modelId: "xcustom:::kimi", enableCustomFlags: true, customFlags: [8, 28, 29] },
        ]);
        w.put(COLLECTION_KIND.modelPresets, "main", [
            {
                id: "m1",
                name: "Default",
                mainSlot: { profileId: "p1" },
                subSlot: { profileId: "p1" },
                auxSlots: {},
                seperateModelsForAxModels: false,
            },
        ]);
    });
    const { db } = exportOf(snapshot, { modelPresetId: "m1" });
    expect((db.customModels as Root[])[0].flags).toEqual([8, 28]);
    expect(db.customFlags).toEqual([8, 28]);
    for (const preset of db.botPresets as Root[]) {
        expect(preset.customFlags).toEqual([8, 28]);
    }
});
