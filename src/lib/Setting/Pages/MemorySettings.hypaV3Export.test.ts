// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHypaV3Preset } from "../../../../shared/hypaV3Presets.ts";

// The HypaV3 JSON export carries no `id` (the `.risup` round trip). The export lives inline in
// the page's download button, so the page is mounted on the HypaV3 memory section and the button
// clicked: the file handed to `downloadFile` is exactly `{ type: "risu", ver: 1, data: { name,
// settings } }`, and the import button beside it gives the same file a fresh id and selects it.

const mocks = vi.hoisted(() => ({
    downloadFile: vi.fn(async () => undefined),
    selectSingleFile: vi.fn(),
    alertError: vi.fn(),
    alertNormal: vi.fn(),
}));

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: mocks.alertError,
        alertNormal: mocks.alertNormal,
    }),
);
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({ downloadFile: mocks.downloadFile }),
);
vi.mock("src/ts/util", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/util")>()),
    selectSingleFile: mocks.selectSingleFile,
}));
// The page's token counters, character images, and the memory module reach the request pipeline;
// nothing under test needs them.
vi.mock("src/ts/process/prompt", () => ({ tokenizePreset: vi.fn(async () => 0) }));
vi.mock("src/ts/tokenizer", () => ({ getCharToken: vi.fn(async () => ({ total: 0 })) }));
vi.mock("src/ts/characters", () => ({ getCharImage: vi.fn(() => "") }));
vi.mock("src/ts/process/memory/hypav3", async () => ({
    createHypaV3Preset: (await import("../../../../shared/hypaV3Presets.ts")).createHypaV3Preset,
}));
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());

import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import MemorySettings from "./MemorySettings.svelte";

const mounted: ReturnType<typeof mount>[] = [];

function render() {
    const target = document.createElement("div");
    document.body.appendChild(target);
    mounted.push(mount(MemorySettings, { target }));
    flushSync();
    const button = (icon: string) => {
        const element = [...target.querySelectorAll("button")].find((entry) => entry.innerHTML.includes(icon));
        expect(element, `Expected the ${icon} button to be rendered`).toBeDefined();
        return element!;
    };
    return {
        target,
        exportButton: () => button("lucide-download"),
        importButton: () => button("lucide-hard-drive-upload"),
    };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const dynamicCompaction = {
    patchCount: null,
    itemChanges: 3,
    stalePercent: 45,
    patchTokens: null,
    onCacheExpiry: false,
};
const stageProfiles = {
    patch: "page-writer",
    compact: "compactor",
    chapter: "synopsis-writer",
    review: "reviewer",
};

beforeEach(() => {
    const exported = createHypaV3Preset("Exported", {
        memoryTokensRatio: 0.35,
        queryChatCount: 7,
        gapConfirmTokens: 0,
        structured: {
            eventsPerGroup: 17,
            threadReminderTurns: 37,
            screening: { refusal: ["Cannot answer"], format: ["b".repeat(256)] },
            stageProfiles,
            patchBatchEvents: 7,
            patchFlushImportant: false,
            dynamicCompaction,
        },
    });
    const other = createHypaV3Preset("Other");
    // Installed into the records the way the app installs a boot (its fields moved into the
    // records), since the page reads the records through the settings views.
    installFlatDatabase({
        characters: [],
        hypaV3: true,
        hypav2: false,
        hanuraiEnable: false,
        supaModelType: "none",
        useLegacyGUI: false,
        hypaV3Presets: [other, exported],
        hypaV3PresetId: exported.id,
    } as any);
});

afterEach(() => {
    for (const instance of mounted.splice(0)) {
        unmount(instance);
    }
    document.body.innerHTML = "";
    vi.clearAllMocks();
});

describe("the HypaV3 preset export", () => {
    it("writes exactly { type, ver, data: { name, settings } } for the selected preset, without its id", async () => {
        const page = render();
        page.exportButton().click();
        await settle();

        expect(mocks.alertError).not.toHaveBeenCalled();
        expect(mocks.downloadFile).toHaveBeenCalledTimes(1);
        const [name, bytes] = mocks.downloadFile.mock.calls[0] as unknown as [string, Uint8Array];
        expect(name).toBe("hypaV3_export_Exported.json");
        const text = new TextDecoder().decode(bytes);
        expect(text).not.toContain(settings.hypaV3Presets.selectedId);
        const file = JSON.parse(text);
        expect(Object.keys(file)).toEqual(["type", "ver", "data"]);
        expect(Object.keys(file.data)).toEqual(["name", "settings"]);
        const selected = settings.hypaV3Presets.items[1];
        expect(file).toStrictEqual({
            type: "risu",
            ver: 1,
            data: { name: "Exported", settings: JSON.parse(JSON.stringify(selected.settings)) },
        });
        expect(file.data.settings).toMatchObject({ memoryTokensRatio: 0.35, queryChatCount: 7, gapConfirmTokens: 0 });
    });

    it.each([
        { limit: "65 refusal phrases", screening: { refusal: Array.from({ length: 65 }, (_, i) => `Phrase ${i}`) } },
        { limit: "a 257-character format phrase", screening: { format: ["x".repeat(257)] } },
    ])("refuses $limit without adding or selecting a preset", async ({ screening }) => {
        const page = render();
        const { items, selectedId } = settings.hypaV3Presets;
        const ids = items.map((preset) => preset.id);
        const file = {
            type: "risu",
            ver: 1,
            data: { name: "Over limit", settings: { structured: { screening } } },
        };
        mocks.selectSingleFile.mockResolvedValueOnce({
            name: "import.json",
            data: Buffer.from(JSON.stringify(file)),
        });
        page.importButton().click();
        await settle();
        expect(mocks.alertError).toHaveBeenCalledWith(expect.stringMatching(/64.*256/));
        expect(mocks.alertNormal).not.toHaveBeenCalled();
        expect(settings.hypaV3Presets.items.map((preset) => preset.id)).toEqual(ids);
        expect(settings.hypaV3Presets.selectedId).toBe(selectedId);
    });

    it("imports its own export as a new preset with a fresh id and selects it", async () => {
        const page = render();
        page.exportButton().click();
        await settle();
        const [, bytes] = mocks.downloadFile.mock.calls[0] as unknown as [string, Uint8Array];
        expect(JSON.parse(new TextDecoder().decode(bytes)).data.settings.structured).toMatchObject({
            patchBatchEvents: 7,
            patchFlushImportant: false,
        });
        const before = settings.hypaV3Presets.items.map((preset) => preset.id);

        mocks.selectSingleFile.mockResolvedValueOnce({ name: "hypaV3_export_Exported.json", data: bytes });
        page.importButton().click();
        await settle();

        expect(mocks.alertError).not.toHaveBeenCalled();
        expect(settings.hypaV3Presets.items).toHaveLength(3);
        const imported = settings.hypaV3Presets.items[2];
        expect(before).not.toContain(imported.id);
        expect(imported.id).toEqual(expect.any(String));
        expect(settings.hypaV3Presets.selectedId).toBe(imported.id);
        expect(imported.name).toBe("Exported");
        expect(imported.settings.gapConfirmTokens).toBe(0);
        expect(imported.settings.structured.eventsPerGroup).toBe(17);
        expect(imported.settings.structured.threadReminderTurns).toBe(37);
        expect(imported.settings.structured.screening).toEqual({
            refusal: ["Cannot answer"],
            format: ["b".repeat(256)],
        });
        expect(imported.settings.structured.stageProfiles).toEqual(stageProfiles);
        expect(imported.settings.structured.dynamicCompaction).toEqual(dynamicCompaction);
        expect(imported.settings.structured).toMatchObject({ patchBatchEvents: 7, patchFlushImportant: false });
        expect(JSON.parse(JSON.stringify(imported.settings))).toStrictEqual(
            JSON.parse(JSON.stringify(settings.hypaV3Presets.items[1].settings)),
        );
    });
});
