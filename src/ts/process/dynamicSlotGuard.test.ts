// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { PRESET_DEFAULTS } from "../../../shared/presets.ts";
import { findDynamicSlotMismatch, refuseDynamicSlotMismatch } from "./dynamicSlotGuard";

const mocks = vi.hoisted(() => ({
    alertSelect: vi.fn<typeof import("../alert").alertSelect>(),
    openSetting: vi.fn<typeof import("../setting/settingJump.svelte").openSetting>(),
}));

vi.mock("../alert", () => ({ alertSelect: mocks.alertSelect }));
vi.mock("../setting/settingJump.svelte", () => ({ openSetting: mocks.openSetting }));

afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
});

function seedChat(options: {
    preferDynamicSlot?: boolean;
    promptTemplate?: any;
    promptSettings?: Record<string, unknown>;
    structuredMemory?: boolean;
    utilityBot?: boolean;
}) {
    const presetId = "p1";
    const modelPresetId = "mp1";
    const personaId = "u1";
    installFlatDatabaseWithChats({
        preferDynamicSlot: options.preferDynamicSlot ?? true,
        memoryAlgorithmType: options.structuredMemory === false ? "none" : "structuredMemory",
        botPresets: [
            {
                id: presetId,
                name: "Test Preset",
                promptTemplate: options.promptTemplate,
                promptSettings: { ...PRESET_DEFAULTS.promptSettings, ...options.promptSettings },
            },
        ],
        modelPresets: [{ id: modelPresetId, name: "M", mainSlot: { profileId: "prof1" } }],
        modelProfiles: [{ id: "prof1", name: "P", modelId: "gpt-4o" }],
        personas: [{ id: personaId, name: "User" }],
        characters: [
            {
                chaId: "c1",
                type: "character",
                name: "Ada",
                supaMemory: options.structuredMemory !== false,
                utilityBot: options.utilityBot ?? false,
                chats: [
                    {
                        id: "k1",
                        name: "Chat",
                        message: [{ role: "user", data: "hi", chatId: "m1" }],
                        ...(options.structuredMemory === false ? {} : { memoryMode: "structuredMemory" as const }),
                        promptPresetId: presetId,
                        modelPresetId,
                        bindedPersona: personaId,
                    },
                ],
                chatPage: 0,
            } as any,
        ],
    });
    return { chaId: "c1", chatId: "k1" };
}

describe("dynamicSlotGuard", () => {
    it("auto-inserts a dynamic slot before the final turn and allows send when chosen", async () => {
        const ref = seedChat({
            preferDynamicSlot: true,
            promptTemplate: [{ type: "lorebook" }, { type: "chat", rangeStart: 0, rangeEnd: "end" }],
        });
        expect(findDynamicSlotMismatch(ref)?.mismatch).toBe("missing");

        mocks.alertSelect.mockResolvedValue("0");
        const refused = await refuseDynamicSlotMismatch(ref);
        expect(refused).toBe(false);
        expect(settings.presets[0].promptTemplate).toEqual([
            { type: "lorebook" },
            { type: "chat", rangeStart: 0, rangeEnd: -1 },
            { type: "dynamic" },
            { type: "chat", rangeStart: -1, rangeEnd: "end" },
        ]);
        expect(findDynamicSlotMismatch(ref)).toBeNull();
    });

    it("saves ignoreDynamicSlotPreference on the preset when opt-out is chosen", async () => {
        const ref = seedChat({
            preferDynamicSlot: false,
            promptTemplate: [
                { type: "lorebook" },
                { type: "dynamic" },
                { type: "chat", rangeStart: 0, rangeEnd: "end" },
            ],
        });
        expect(findDynamicSlotMismatch(ref)?.mismatch).toBe("unexpected");

        mocks.alertSelect.mockResolvedValue("0");
        const refused = await refuseDynamicSlotMismatch(ref);
        expect(refused).toBe(false);
        expect(settings.presets[0].promptSettings.ignoreDynamicSlotPreference).toBe(true);
        expect(findDynamicSlotMismatch(ref)).toBeNull();
    });

    it("opens Prompt & Cache settings and blocks send when settings option is chosen", async () => {
        const ref = seedChat({
            preferDynamicSlot: true,
            promptTemplate: [{ type: "lorebook" }, { type: "chat", rangeStart: 0, rangeEnd: "end" }],
        });
        mocks.alertSelect.mockResolvedValue("2");
        const refused = await refuseDynamicSlotMismatch(ref);
        expect(refused).toBe(true);
        expect(mocks.openSetting).toHaveBeenCalledWith(
            expect.objectContaining({
                kind: "section",
                id: "prompt.cache",
                label: language.promptCacheSection.title,
                target: expect.objectContaining({ tab: 1, sectionId: "prompt.cache" }),
            }),
        );
    });

    it("detects missing mismatch for lore-only legacy presets with no template and omits auto-insert", async () => {
        const ref = seedChat({
            preferDynamicSlot: true,
            structuredMemory: false,
            promptTemplate: undefined,
            promptSettings: { loreCacheMode: "snapshot" },
        });
        expect(findDynamicSlotMismatch(ref)?.mismatch).toBe("missing");

        mocks.alertSelect.mockResolvedValue("0");
        const refused = await refuseDynamicSlotMismatch(ref);
        expect(refused).toBe(false);
        // Without a template, option 0 is opt-out (auto-insert is omitted).
        expect(mocks.alertSelect.mock.calls[0]?.[0]).not.toContain(language.promptCacheSection.mismatchInsertAction);
        expect(settings.presets[0].promptSettings.ignoreDynamicSlotPreference).toBe(true);
    });

    it("omits auto-insert for positive-start chat ranges that cannot be safely split", async () => {
        const ref = seedChat({
            preferDynamicSlot: true,
            promptTemplate: [
                { type: "lorebook" },
                { type: "chat", rangeStart: 0, rangeEnd: 1 },
                { type: "chat", rangeStart: 1, rangeEnd: "end" },
            ],
        });
        expect(findDynamicSlotMismatch(ref)?.mismatch).toBe("missing");
        mocks.alertSelect.mockResolvedValue("2"); // Cancel (after optOut, openSettings)
        const refused = await refuseDynamicSlotMismatch(ref);
        expect(refused).toBe(true);
        expect(mocks.alertSelect.mock.calls[0]?.[0]).not.toContain(language.promptCacheSection.mismatchInsertAction);
    });

    it("aborts without mutating a stale preset if binding changes while the dialog is open", async () => {
        const ref = seedChat({
            preferDynamicSlot: true,
            promptTemplate: [{ type: "lorebook" }, { type: "chat", rangeStart: 0, rangeEnd: "end" }],
        });
        settings.presets.push({
            ...settings.presets[0],
            id: "p2",
            name: "Other Preset",
            promptTemplate: [
                { type: "lorebook" },
                { type: "chat", rangeStart: 0, rangeEnd: -1 },
                { type: "dynamic" },
                { type: "chat", rangeStart: -1, rangeEnd: "end" },
            ],
        });
        mocks.alertSelect.mockImplementation(async () => {
            // Simulate another tab rebinding the chat to p2 while the dialog is open.
            const { setChatMeta } = await import("src/ts/storage/chatStore.svelte");
            setChatMeta(ref, { promptPresetId: "p2" });
            return "1"; // optOut
        });

        const refused = await refuseDynamicSlotMismatch(ref);
        expect(refused).toBe(true);
        expect(settings.presets[0].promptSettings.ignoreDynamicSlotPreference).toBeUndefined();
    });

    it("returns null when a pinned character version snapshot is unresolved rather than falling back to head", async () => {
        const ref = seedChat({
            preferDynamicSlot: true,
            promptTemplate: [{ type: "lorebook" }, { type: "chat", rangeStart: 0, rangeEnd: "end" }],
        });
        const { setChatMeta } = await import("src/ts/storage/chatStore.svelte");
        setChatMeta(ref, { characterVersionId: "unloaded-pin-v1" });
        expect(findDynamicSlotMismatch(ref)).toBeNull();
    });

    it("skips mismatch checks when neither Structured Memory nor Lorebook cache is active", () => {
        const ref = seedChat({
            preferDynamicSlot: true,
            structuredMemory: false,
            promptTemplate: [{ type: "lorebook" }, { type: "chat", rangeStart: 0, rangeEnd: "end" }],
        });
        expect(findDynamicSlotMismatch(ref)).toBeNull();
    });
});
