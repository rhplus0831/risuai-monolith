import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { reloadPluginsWhenIdle, type RisuPlugin } from "src/ts/plugins/plugins.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import PluginSettings from "./PluginSettings.svelte";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/plugins/plugins.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/plugins/plugins.svelte")>()),
    reloadPluginsWhenIdle: vi.fn<typeof reloadPluginsWhenIdle>().mockResolvedValue("applied"),
}));

const guard = "asset_maid:v1:active-instance";
let target: HTMLDivElement;
let instance: ReturnType<typeof mount>;

function keyFields() {
    return [...target.querySelectorAll("label")]
        .filter((label) => label.textContent?.trim() === language.pluginInstanceLocalKeys)
        .map((label) => label.control as HTMLTextAreaElement);
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(reloadPluginsWhenIdle).mockClear();
    const plugins: RisuPlugin[] = ["Asset Maid", "Another Plugin"].map((name) => ({
        name,
        script: "",
        version: "3.0",
        enabled: true,
        arguments: {},
        realArg: {},
        customLink: [],
        argMeta: {},
    }));
    installFlatDatabase({ characters: [], plugins });
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(PluginSettings, { target });
    flushSync();
});

afterEach(async () => {
    await unmount(instance);
    target.remove();
    vi.useRealTimers();
});

it("offers the known guard only for Asset Maid, then adds it and requests an idle reload", () => {
    settings.plugins[0].instanceLocalKeys = ["user-key"];
    flushSync();
    const suggestionText = language.pluginInstanceLocalKeysSuggestion.replace("{key}", guard);
    const suggestions = () =>
        [...target.querySelectorAll("button")].filter((button) => button.textContent?.trim() === suggestionText);
    expect(suggestions()).toHaveLength(1);

    suggestions()[0].click();
    flushSync();

    expect(settings.plugins[0].instanceLocalKeys).toEqual(["user-key", guard]);
    expect(settings.plugins[1].instanceLocalKeys).toBeUndefined();
    expect(keyFields().map((field) => field.value)).toEqual([`user-key\n${guard}`, ""]);
    expect(suggestions()).toHaveLength(0);
    expect(reloadPluginsWhenIdle).toHaveBeenCalledExactlyOnceWith();
});

it("requests an idle reload when chat instances are toggled and explains why an empty list keeps them off", () => {
    const switchLabel = language.pluginChatInstances;
    const toggles = target.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][alt="${switchLabel}"]`);
    expect(toggles).toHaveLength(2);
    const [toggle] = toggles;
    expect(toggle.checked).toBe(false);
    expect(target.textContent).not.toContain(language.pluginChatInstancesNeedKey);

    toggle.click();
    flushSync();

    expect(settings.plugins[0].chatInstances).toBe(true);
    expect(target.textContent).toContain(language.pluginChatInstancesNeedKey);
    expect(reloadPluginsWhenIdle).toHaveBeenCalledExactlyOnceWith();

    settings.plugins[0].instanceLocalKeys = ["user-key"];
    flushSync();
    expect(target.textContent).not.toContain(language.pluginChatInstancesNeedKey);
});

it("requests an idle reload on blur only when the effective key list changes", () => {
    const [field] = keyFields();
    function typeKeys(text: string) {
        field.focus();
        field.value = text;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    }
    function leaveField() {
        // happy-dom does not emit the native change event for an edited textarea on blur.
        field.dispatchEvent(new Event("change", { bubbles: true }));
        field.blur();
        flushSync();
    }

    typeKeys("beta\nalpha");
    expect(reloadPluginsWhenIdle).not.toHaveBeenCalled();
    leaveField();
    expect(settings.plugins[0].instanceLocalKeys).toEqual(["beta", "alpha"]);
    expect(reloadPluginsWhenIdle).toHaveBeenCalledExactlyOnceWith();

    vi.mocked(reloadPluginsWhenIdle).mockClear();
    typeKeys(" beta \nalpha\nbeta\n ");
    leaveField();
    expect(settings.plugins[0].instanceLocalKeys).toEqual(["beta", "alpha"]);
    expect(reloadPluginsWhenIdle).not.toHaveBeenCalled();
});
