// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { editedPreset, settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { PRESET_DEFAULTS } from "../../../../shared/presets.ts";
import PromptPresetSettings from "./PromptPresetSettings.svelte";

let component: ReturnType<typeof mount> | undefined;
let target: HTMLDivElement | undefined;

afterEach(async () => {
    if (component) await unmount(component);
    target?.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

function render() {
    target = document.createElement("div");
    document.body.append(target);
    component = mount(PromptPresetSettings, { target });
    flushSync();
    return target;
}

it("shows dynamic slot status, mismatch warnings, one-click auto-insert, opt-out, loreCacheMode, and global automaticCachePoint in Parameters & Cache", () => {
    installFlatDatabase({
        characters: [],
        preferDynamicSlot: true,
        promptSettings: { ...PRESET_DEFAULTS.promptSettings, loreCacheMode: "snapshot" },
        promptTemplate: [{ type: "lorebook" }, { type: "chat", rangeStart: 0, rangeEnd: "end" }],
    });

    const page = render();
    expect(page.textContent).toContain(language.parametersAndCache);
    expect(page.querySelector('[data-dynamic-slot-mismatch="missing"]')).not.toBeNull();
    expect(page.querySelector("[data-lore-cache-no-effect]")?.textContent).toContain(language.loreCacheMode.noEffect);
    expect(page.querySelector('[data-setting-id="adv.exp.cachePoint"]')).not.toBeNull();

    // Clicking one-click auto-insert splits the chat item around a dynamic card and clears both warnings.
    page.querySelector<HTMLButtonElement>("[data-add-dynamic-slot] button")!.click();
    flushSync();
    expect(editedPreset.promptTemplate).toEqual([
        { type: "lorebook" },
        { type: "chat", rangeStart: 0, rangeEnd: -1 },
        { type: "dynamic" },
        { type: "chat", rangeStart: -1, rangeEnd: "end" },
    ]);
    expect(page.querySelector('[data-dynamic-slot-mismatch="missing"]')).toBeNull();
    expect(page.querySelector("[data-lore-cache-no-effect]")).toBeNull();

    // Flipping preferDynamicSlot off raises an unexpected mismatch until ignoreDynamicSlotPreference is toggled.
    settings.memoryTranslateMedia.preferDynamicSlot = false;
    flushSync();
    expect(page.querySelector('[data-dynamic-slot-mismatch="unexpected"]')).not.toBeNull();

    const optOut = page.querySelector<HTMLInputElement>(
        '[data-ignore-dynamic-slot-preference] input[type="checkbox"]',
    )!;
    optOut.click();
    flushSync();
    expect(editedPreset.promptSettings.ignoreDynamicSlotPreference).toBe(true);
    expect(page.querySelector("[data-dynamic-slot-mismatch]")).toBeNull();

    // Lorebook cache select persists split / snapshot / removal cleanly.
    const select = page.querySelector<HTMLSelectElement>("[data-lore-cache-mode]")!;
    changeSelect(select, "split");
    flushSync();
    expect(editedPreset.promptSettings.loreCacheMode).toBe("split");
    changeSelect(select, "");
    flushSync();
    expect(editedPreset.promptSettings).not.toHaveProperty("loreCacheMode");

    // Moving dynamic ahead of chat raises the before-chat cache warning.
    editedPreset.promptTemplate = [
        { type: "lorebook" },
        { type: "dynamic" },
        { type: "chat", rangeStart: 0, rangeEnd: "end" },
    ];
    flushSync();
    expect(page.querySelector("[data-dynamic-slot-before-chat]")).not.toBeNull();
});
