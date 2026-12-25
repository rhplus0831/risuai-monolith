import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { alertConfirm, alertInput, alertSelect } from "src/ts/alert";
import { discardEditorDraft, editorDrafts, unsavedEditorDrafts } from "src/ts/gui/editorDrafts.svelte";
import { loadPlugins, reloadPluginsWhenIdle, type RisuPlugin } from "src/ts/plugins/plugins.svelte";
import { applyRaw } from "src/ts/storage/records.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { closePopupEditorSession, popUpEditorStore } from "src/ts/stores.svelte";
import PluginSettings from "./PluginSettings.svelte";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/plugins/plugins.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/plugins/plugins.svelte")>()),
    loadPlugins: vi.fn<typeof loadPlugins>().mockResolvedValue(undefined),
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

const initialPopup = { ...popUpEditorStore };

beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(reloadPluginsWhenIdle).mockClear();
    vi.mocked(loadPlugins).mockClear();
    vi.mocked(alertConfirm).mockReset().mockResolvedValue(false);
    for (const draft of [...editorDrafts.records]) discardEditorDraft(draft.id);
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
    Object.assign(popUpEditorStore, initialPopup);
    for (const draft of [...editorDrafts.records]) discardEditorDraft(draft.id);
    localStorage.clear();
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

it("preserves A's popup instance-key draft without touching shifted B or reloading when A is removed", async () => {
    const [fieldA] = keyFields();
    fieldA
        .parentElement!.querySelector<HTMLButtonElement>(`button[aria-label="${language.hotkeyDesc.popupEditor}"]`)!
        .click();
    flushSync();
    expect(popUpEditorStore).toMatchObject({ open: true, value: "" });
    popUpEditorStore.value = "key-for-a";

    const remaining = [JSON.parse(JSON.stringify(settings.plugins[1]))];
    applyRaw("plugins", remaining);
    flushSync();
    await tick();
    closePopupEditorSession(popUpEditorStore.sessionId);
    await tick();
    flushSync();

    expect(settings.plugins).toHaveLength(1);
    expect(settings.plugins[0].name).toBe("Another Plugin");
    expect(settings.plugins[0].instanceLocalKeys).toBeUndefined();
    expect(keyFields().map((field) => field.value)).toEqual([""]);
    expect(reloadPluginsWhenIdle).not.toHaveBeenCalled();
    expect(editorDrafts.records.some((record) => record.value === "key-for-a")).toBe(true);
});

it("preserves A's inline instance-key draft without mutating shifted B when A is remotely removed", () => {
    const [fieldA] = keyFields();
    fieldA.focus();
    fieldA.value = "inline-key-a";
    fieldA.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    const remaining = [JSON.parse(JSON.stringify(settings.plugins[1]))];
    applyRaw("plugins", remaining);
    flushSync();

    expect(settings.plugins).toHaveLength(1);
    expect(settings.plugins[0].name).toBe("Another Plugin");
    expect(settings.plugins[0].instanceLocalKeys).toBeUndefined();
    expect(keyFields().map((field) => field.value)).toEqual([""]);
    expect(reloadPluginsWhenIdle).not.toHaveBeenCalled();
    expect(
        editorDrafts.records.some((record) => record.state === "conflicted" && record.value === "inline-key-a"),
    ).toBe(true);
});

it("marks what is typed for a plugin as text that may hold a key", async () => {
    const [plugin] = settings.plugins;
    plugin.arguments = { token: "string" };
    plugin.argMeta = { token: { textarea: "true" } };
    target.querySelector<HTMLElement>('[role="button"][aria-expanded]')!.click();
    flushSync();
    const [keys] = keyFields();
    const argument = target.querySelector<HTMLTextAreaElement>('textarea[aria-label="Asset Maid: token"]')!;
    for (const field of [keys, argument]) {
        field
            .parentElement!.querySelector<HTMLButtonElement>(`button[aria-label="${language.hotkeyDesc.popupEditor}"]`)!
            .click();
        flushSync();
        popUpEditorStore.value = "sk-secret";
        closePopupEditorSession(popUpEditorStore.sessionId, "unmount");
        await tick();
    }
    keys.focus();
    keys.value = "sk-inline";
    keys.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    expect(unsavedEditorDrafts().map(({ value, mayHoldKey }) => [value, mayHoldKey])).toEqual([
        ["sk-secret", true],
        ["sk-secret", true],
        ["sk-inline", true],
    ]);
});

it("gates allowLegacyUnsafeWrites behind confirmation, isolates per plugin, turns off immediately, and refuses shifted rows", async () => {
    const unsafeToggles = () =>
        target.querySelectorAll<HTMLInputElement>(
            `input[type="checkbox"][alt="${language.pluginAllowLegacyUnsafeWrites}"]`,
        );
    expect(unsafeToggles()).toHaveLength(2);
    expect([...unsafeToggles()].map((node) => node.checked)).toEqual([false, false]);

    // Cancelling confirmation leaves opt-in false.
    settings.plugins[0].displayName = "Tidy Maid";
    vi.mocked(alertConfirm).mockResolvedValueOnce(false);
    unsafeToggles()[0].click();
    await tick();
    flushSync();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(
        language.pluginAllowLegacyUnsafeWritesConfirm.replace("{name}", "Tidy Maid"),
    );
    expect(settings.plugins[0].allowLegacyUnsafeWrites).not.toBe(true);
    expect(unsafeToggles()[0].checked).toBe(false);

    // Confirming enables opt-in for that plugin only.
    vi.mocked(alertConfirm).mockClear();
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    unsafeToggles()[0].click();
    await tick();
    flushSync();
    expect(settings.plugins[0].allowLegacyUnsafeWrites).toBe(true);
    expect(settings.plugins[1].allowLegacyUnsafeWrites).not.toBe(true);
    expect([...unsafeToggles()].map((node) => node.checked)).toEqual([true, false]);

    // Turning off requires no confirmation.
    vi.mocked(alertConfirm).mockClear();
    unsafeToggles()[0].click();
    await tick();
    flushSync();
    expect(alertConfirm).not.toHaveBeenCalled();
    expect(settings.plugins[0].allowLegacyUnsafeWrites).toBe(false);
    expect(unsafeToggles()[0].checked).toBe(false);

    // Row removal/replacement while confirmation is pending must never grant opt-in to the shifted or replacement row.
    let resolveConfirm!: (value: boolean) => void;
    vi.mocked(alertConfirm).mockImplementationOnce(
        () =>
            new Promise<boolean>((resolve) => {
                resolveConfirm = resolve;
            }),
    );
    unsafeToggles()[0].click();
    flushSync();
    const replaced: RisuPlugin[] = [
        { ...JSON.parse(JSON.stringify(settings.plugins[1])) },
        { ...JSON.parse(JSON.stringify(settings.plugins[0])), script: "// replaced" },
    ];
    applyRaw("plugins", replaced);
    flushSync();
    resolveConfirm(true);
    await tick();
    flushSync();
    expect(settings.plugins[0].allowLegacyUnsafeWrites).not.toBe(true);
    expect(settings.plugins[1].allowLegacyUnsafeWrites).not.toBe(true);
});

it("keeps plugin params on the same row after moving it and reordering the plugin list", async () => {
    const copy = language.itemFolders;
    settings.plugins[0].arguments = { "Maid option": "int" };
    settings.plugins[1].arguments = { "Other option": "int" };
    flushSync();
    const rows = () => [...target.querySelectorAll<HTMLElement>('[role="button"][aria-expanded]')];
    const row = (name: string) => rows().find((entry) => entry.textContent?.includes(name))!;
    async function press(label: string, scope: ParentNode = target) {
        scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();
        await tick();
    }
    vi.mocked(alertInput).mockResolvedValueOnce("Utilities");
    await press(copy.newFolder);

    row("Another Plugin").click();
    flushSync();
    expect(row("Another Plugin").getAttribute("aria-expanded")).toBe("true");
    vi.mocked(alertSelect).mockResolvedValueOnce("0");
    await press(copy.moveToFolder, row("Another Plugin"));
    expect(settings.pluginFolders).toEqual([{ id: expect.any(String), name: "Utilities", data: ["Another Plugin"] }]);
    expect(rows()[0]).toBe(row("Another Plugin"));
    expect(rows().map((entry) => entry.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
    expect(target.textContent).toContain("Other option");
    expect(target.textContent).not.toContain("Maid option");

    vi.mocked(alertInput).mockResolvedValueOnce("Renamed");
    await press(`${copy.rename}: Utilities`);
    expect(settings.pluginFolders[0].name).toBe("Renamed");
    await press(`${copy.disableAll}: Renamed`);
    expect(settings.plugins.map(({ enabled }) => enabled)).toEqual([true, false]);
    expect(loadPlugins).toHaveBeenCalledTimes(1);
    await press(`${copy.enableAll}: Renamed`);
    expect(settings.plugins.map(({ enabled }) => enabled)).toEqual([true, true]);
    expect(loadPlugins).toHaveBeenCalledTimes(2);

    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    await press(`${copy.remove}: Renamed`);
    expect(settings.pluginFolders).toEqual([]);
    expect(settings.plugins.map(({ name }) => name)).toEqual(["Asset Maid", "Another Plugin"]);
    expect(rows().map((entry) => entry.getAttribute("aria-expanded"))).toEqual(["false", "true"]);
    settings.plugins.reverse();
    flushSync();
    expect(settings.plugins.map(({ name }) => name)).toEqual(["Another Plugin", "Asset Maid"]);
    expect(rows().map((entry) => entry.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
    expect(target.textContent).toContain("Other option");
    expect(target.textContent).not.toContain("Maid option");
});
