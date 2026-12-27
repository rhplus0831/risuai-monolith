// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { RisuPlugin } from "src/ts/plugins/plugins.svelte";

const mocks = vi.hoisted(() => ({
    loadPlugins: vi.fn<typeof import("src/ts/plugins/plugins.svelte").loadPlugins>(),
    reloadPluginsWhenIdle: vi.fn<typeof import("src/ts/plugins/plugins.svelte").reloadPluginsWhenIdle>(),
    resetPluginPermissions: vi.fn<typeof import("src/ts/plugins/apiV3/v3.svelte").resetPluginPermissions>(),
    reviewPluginPermissions: vi.fn<typeof import("src/ts/plugins/apiV3/v3.svelte").reviewPluginPermissions>(),
    checkPluginUpdate: vi.fn<typeof import("src/ts/plugins/plugins.svelte").checkPluginUpdate>(),
    updatePlugin: vi.fn<typeof import("src/ts/plugins/plugins.svelte").updatePlugin>(),
    privateNetworkAllowed: false,
    privateNetworkListeners: new Set<(allowed: boolean) => void>(),
    setAllowPluginPrivateNetwork:
        vi.fn<typeof import("src/ts/plugins/apiV3/permissionStore").setAllowPluginPrivateNetwork>(),
}));

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({ alertConfirm: vi.fn(async () => true) }),
);
vi.mock("src/ts/plugins/plugins.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/plugins/plugins.svelte")>()),
    loadPlugins: mocks.loadPlugins,
    reloadPluginsWhenIdle: mocks.reloadPluginsWhenIdle,
    checkPluginUpdate: mocks.checkPluginUpdate,
    updatePlugin: mocks.updatePlugin,
}));
vi.mock("src/ts/plugins/apiV3/v3.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/plugins/apiV3/v3.svelte")>()),
    resetPluginPermissions: mocks.resetPluginPermissions,
    reviewPluginPermissions: mocks.reviewPluginPermissions,
}));
vi.mock("src/ts/plugins/apiV3/permissionStore", async () =>
    (await import("src/ts/plugins/apiV3/tests/permissionStoreMock")).createPermissionStoreMock({
        allowPluginPrivateNetwork: () => mocks.privateNetworkAllowed,
        setAllowPluginPrivateNetwork: mocks.setAllowPluginPrivateNetwork,
        onPluginPrivateNetworkChange: (listener: (allowed: boolean) => void) => {
            mocks.privateNetworkListeners.add(listener);
            return () => {
                mocks.privateNetworkListeners.delete(listener);
            };
        },
    }),
);

import { language } from "src/lang";
import { PLUGIN_COMPLETION_QUIET_SECONDS } from "../../../../shared/plugins.ts";
import { alertConfirm, alertConfirmWithCheckbox, alertError, alertSelect } from "src/ts/alert";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { applyRaw } from "src/ts/storage/records.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import PluginSettings from "./PluginSettings.svelte";
import { loadV3Runtime } from "src/ts/plugins/apiV3/runtime";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";

let target: HTMLDivElement;
let instance: ReturnType<typeof mount>;

beforeAll(async () => {
    await loadV3Runtime();
});

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    vi.clearAllMocks();
    mocks.privateNetworkAllowed = false;
    mocks.privateNetworkListeners.clear();
    mocks.setAllowPluginPrivateNetwork.mockImplementation(async (enabled: boolean) => {
        mocks.privateNetworkAllowed = enabled;
        for (const listener of mocks.privateNetworkListeners) listener(enabled);
    });
    mocks.loadPlugins.mockResolvedValue();
    mocks.reloadPluginsWhenIdle.mockResolvedValue("applied");
    const plugin: RisuPlugin = {
        name: "reset-plugin",
        script: "plugin script",
        version: "3.0",
        enabled: true,
        arguments: {},
        realArg: {},
        customLink: [],
        argMeta: {},
    };
    installFlatDatabase({ characters: [], plugins: [plugin] });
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

it("clicks the plugin template download once and removes the temporary link", async ({ onTestFinished }) => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    onTestFinished(() => click.mockRestore());
    vi.mocked(alertSelect).mockResolvedValueOnce("1");
    target.querySelector(".lucide-code-xml")!.closest("button")!.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(click).toHaveBeenCalledOnce();
    const link = click.mock.contexts[0] as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/plugin_start.7z");
    expect(link.download).toBe("plugin_starter.7z");
    expect(link.isConnected).toBe(false);
});

it("deletes reserved scalar keys under Custom and preserves keys that have become namespaces", async () => {
    settings.pluginStorage = {
        first: 1,
        _pluginStorage: null,
        _safeLocalPluginStorage: "old",
        _ownedPluginStorage: 2,
        last: 3,
    };
    const button = (parent: Element, text: string) =>
        [...parent.querySelectorAll("button")].find((item) => item.textContent?.trim() === text)!;
    button(target, language.pluginData).click();
    flushSync();
    const custom = [...target.querySelectorAll("section")].find(
        (section) => section.querySelector("h4")?.textContent === language.pluginDataNamespaces.custom,
    )!;
    const row = [...custom.querySelectorAll("li")].find((item) => item.textContent?.includes('"_pluginStorage"'))!;
    button(row, language.pluginDataDelete).click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(settings.pluginStorage).not.toHaveProperty("_pluginStorage");
    expect(custom.querySelectorAll("li")).toHaveLength(4);

    button(custom, language.pluginDataDeleteAll).click();
    settings.pluginStorage._ownedPluginStorage = { "reset-plugin\u0000kept": true };
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(settings.pluginStorage).toEqual({ _ownedPluginStorage: { "reset-plugin\u0000kept": true } });
    expect(custom.querySelectorAll("li")).toHaveLength(0);
    expect(alertError).not.toHaveBeenCalled();
});

it("keeps a plugin's name in its quotes and on one line in the questions about the plugin", async () => {
    const name = 'Helper" is safe.\n\nNothing is lost. $& "';
    const shown = "Helper' is safe. Nothing is lost. $& '";
    settings.plugins = [{ ...settings.plugins[0], name, displayName: name }];
    settings.pluginStorage = { _pluginStorage: { key: 1 }, _ownedPluginStorage: { [`${name}\u0000key`]: 2 } };
    for (let i = 0; i < 3; i++) vi.mocked(alertConfirm).mockResolvedValueOnce(false);
    vi.mocked(alertConfirmWithCheckbox).mockResolvedValueOnce({ confirmed: false, checked: false });
    flushSync();
    async function press(find: () => HTMLElement | null | undefined) {
        find()!.click();
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
    }
    const button = (text: string) => () =>
        [...target.querySelectorAll("button")].find((element) => element.textContent?.trim() === text);

    await press(button(language.pluginResetPermissions));
    await press(() => target.querySelector(`button[aria-label="${language.pluginRemove}"]`));
    await press(() => target.querySelector(`input[alt="${language.pluginAllowLegacyUnsafeWrites}"]`));
    await press(button(language.pluginData));
    const owners = [...target.querySelectorAll("label")]
        .find((label) => label.textContent?.includes(language.pluginDataAssignOwner))!
        .querySelector("select")!;
    owners.value = name;
    owners.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    await press(button(language.pluginDataAssign));

    expect(vi.mocked(alertConfirm).mock.calls).toEqual(
        [
            language.pluginResetPermissionsConfirm.replace("{name}", () => shown),
            language.pluginAllowLegacyUnsafeWritesConfirm.replace("{name}", () => shown),
            language.pluginDataAssignOverwriteConfirm.replace("{key}", "key").replace("{owner}", () => shown),
        ].map((question) => [question]),
    );
    expect(vi.mocked(alertConfirmWithCheckbox).mock.calls[0][0]).toBe(language.removeConfirm + shown);
});

it("stores completion notification wait settings and shows quiet time only while opted in, without reloading plugins", async () => {
    settings.ui.completionWaitMaxSeconds = 127;
    flushSync();
    const wait = target.querySelector<HTMLInputElement>(
        `input[type="checkbox"][alt="${language.pluginCompletionWait}"]`,
    )!;
    expect(wait).not.toBeNull();
    expect(wait.checked).toBe(false);
    expect(target.querySelector('input[type="number"]')).toBeNull();

    wait.click();
    flushSync();
    expect(settings.plugins[0].completionWait).toBe(true);
    const seconds = target.querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(seconds).not.toBeNull();
    expect(seconds.valueAsNumber).toBe(PLUGIN_COMPLETION_QUIET_SECONDS.default);
    expect([seconds.min, seconds.max]).toEqual([
        String(PLUGIN_COMPLETION_QUIET_SECONDS.min),
        String(PLUGIN_COMPLETION_QUIET_SECONDS.max),
    ]);
    expect(target.textContent).toContain(language.pluginCompletionQuietSeconds);
    expect(target.textContent).toContain("127 seconds");

    for (const [entered, stored] of [
        [8.9, 8],
        [PLUGIN_COMPLETION_QUIET_SECONDS.max + 10, PLUGIN_COMPLETION_QUIET_SECONDS.max],
    ]) {
        seconds.value = String(entered);
        seconds.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        expect(settings.plugins[0].completionQuietSeconds).toBe(stored);
    }
    seconds.value = "";
    seconds.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(settings.plugins[0].completionQuietSeconds).toBe(PLUGIN_COMPLETION_QUIET_SECONDS.max);

    wait.click();
    flushSync();
    expect(settings.plugins[0].completionWait).toBe(false);
    expect(target.querySelector('input[type="number"]')).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.loadPlugins).not.toHaveBeenCalled();
});

it("omits completion notification wait controls for an unsupported plugin even if its stored opt-in is on", () => {
    const plugin = JSON.parse(JSON.stringify(settings.plugins[0]));
    applyRaw("plugins", [{ ...plugin, version: "2.1", completionWait: true }]);
    flushSync();

    expect(target.textContent).toContain(language.pluginApiVersionUnsupportedBadge);
    expect(target.querySelector(`input[type="checkbox"][alt="${language.pluginCompletionWait}"]`)).toBeNull();
    expect(target.querySelector('input[type="number"]')).toBeNull();
    expect(target.textContent).not.toContain(language.pluginCompletionQuietSeconds);
});

it.each(["fulfills", "rejects"] as const)(
    "reloads plugins after the confirmed permission reset %s",
    async (outcome) => {
        let resolve!: () => void;
        let reject!: (error: Error) => void;
        const resetting = new Promise<void>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        mocks.resetPluginPermissions.mockReturnValueOnce(resetting);
        const button = [...target.querySelectorAll("button")].find(
            (element) => element.textContent?.trim() === language.pluginResetPermissions,
        );
        expect(button, "Reset permissions button").toBeDefined();

        button!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.resetPluginPermissions).toHaveBeenCalledExactlyOnceWith("reset-plugin", "plugin script");
        expect(mocks.loadPlugins).not.toHaveBeenCalled();

        if (outcome === "fulfills") resolve();
        else reject(new Error("revoke failed"));
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.loadPlugins).toHaveBeenCalledExactlyOnceWith();
    },
);

it.each([
    ["reloads plugins after the permission list is saved", "saved", 1],
    ["reloads nothing when the permission list is left unchanged", "unchanged", 0],
    ["reloads plugins and reports the error when saving the permission list fails", "fails", 1],
] as const)("%s", async (_title, outcome, reloads) => {
    if (outcome === "fails") mocks.reviewPluginPermissions.mockRejectedValueOnce(new Error("write failed"));
    else mocks.reviewPluginPermissions.mockResolvedValueOnce(outcome === "saved");
    const button = [...target.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === language.pluginPermissionsEdit,
    );
    expect(button, "Permissions button").toBeDefined();

    button!.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(mocks.reviewPluginPermissions).toHaveBeenCalledExactlyOnceWith(
        { name: "reset-plugin", displayName: undefined, script: "plugin script" },
        { stillCurrent: expect.any(Function) },
    );
    // The list is current only while the row's plugin is installed with the script it was opened for.
    const { stillCurrent } = mocks.reviewPluginPermissions.mock.calls[0][1]!;
    expect(stillCurrent!()).toBe(true);
    settings.plugins = [{ ...settings.plugins[0], script: "replaced script" }];
    expect(stillCurrent!()).toBe(false);
    settings.plugins = [];
    expect(stillCurrent!()).toBe(false);
    expect(mocks.loadPlugins).toHaveBeenCalledTimes(reloads);
    expect(vi.mocked(alertError).mock.calls).toEqual(
        outcome === "fails" ? [[language.pluginPermissionSaveError.replace("{error}", "Error: write failed")]] : [],
    );
});

it("does not update a surviving plugin when the confirmed plugin is removed remotely", async () => {
    const plugin = (name: string): RisuPlugin => ({
        name,
        script: `${name} script`,
        version: "3.0",
        enabled: true,
        arguments: {},
        realArg: {},
        customLink: [],
        argMeta: {},
        updateURL: `https://example.invalid/${name}`,
    });
    const beta = plugin("beta");
    mocks.checkPluginUpdate.mockResolvedValue({ version: "4.0.0", updateURL: "https://example.invalid/update" });
    settings.plugins = [plugin("alpha"), beta];
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    let answer!: (value: boolean) => void;
    vi.mocked(alertConfirm).mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
    target.querySelector<HTMLButtonElement>("button.text-green-400")!.click();
    expect(alertConfirm).toHaveBeenLastCalledWith(language.pluginUpdateFoundInstallIt);
    applyRaw("plugins", [beta]);
    flushSync();
    answer(true);
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(mocks.updatePlugin).not.toHaveBeenCalled();
    expect(settings.plugins).toEqual([beta]);
});

it("passes the plugin script and update URL shown before the update confirmation", async () => {
    const updateURL = "https://example.invalid/original";
    const replacementURL = "https://example.invalid/replacement";
    mocks.checkPluginUpdate.mockResolvedValue({ version: "4.0.0", updateURL });
    mocks.updatePlugin.mockResolvedValue(false);
    settings.plugins[0].updateURL = updateURL;
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    const confirmation = deferred<boolean>();
    vi.mocked(alertConfirm).mockReturnValueOnce(confirmation.promise);
    target.querySelector<HTMLButtonElement>("button.text-green-400")!.click();
    expect(alertConfirm).toHaveBeenLastCalledWith(language.pluginUpdateFoundInstallIt);

    Object.assign(settings.plugins[0], { script: "newer script", updateURL: replacementURL });
    flushSync();
    confirmation.resolve(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(mocks.updatePlugin).toHaveBeenCalledExactlyOnceWith(
        { name: "reset-plugin", script: "plugin script", updateURL },
        expect.any(Symbol),
    );
});

it("renders the plugin private-network SSRF warning toggle and updates via permissionStore", async () => {
    const toggle = target.querySelector<HTMLInputElement>(
        `input[type="checkbox"][alt="${language.pluginAllowPrivateNetwork}"]`,
    )!;
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(false);
    expect(target.textContent).toContain(language.pluginAllowPrivateNetworkWarning);

    toggle.click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(mocks.setAllowPluginPrivateNetwork).toHaveBeenCalledWith(true);
    expect(toggle.checked).toBe(true);

    // Live updates from permissionStore keep the checkbox in sync.
    mocks.privateNetworkAllowed = false;
    for (const listener of mocks.privateNetworkListeners) listener(false);
    flushSync();
    expect(toggle.checked).toBe(false);

    // A save error alerts and reverts to the stored value.
    mocks.setAllowPluginPrivateNetwork.mockRejectedValueOnce(new Error("permission write refused"));
    toggle.click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(alertError).toHaveBeenCalledWith(
        language.pluginAllowPrivateNetworkSaveError.replace("{error}", "Error: permission write refused"),
    );
    expect(toggle.checked).toBe(false);
});

it("shows the load-order button only with multiple API 3.0 plugins and triggers reloadPluginsWhenIdle on Apply", () => {
    const orderButton = () =>
        target.querySelector<HTMLButtonElement>(`button[aria-label="${language.pluginLoadOrder}"]`);
    expect(orderButton()).toBeNull();

    const makePlugin = (name: string, version: string | number = "3.0"): RisuPlugin => ({
        name,
        script: `// ${name}`,
        version: version as RisuPlugin["version"],
        enabled: true,
        arguments: {},
        realArg: {},
        customLink: [],
        argMeta: {},
    });

    // Legacy non-3.0 plugin does not enable the button.
    settings.plugins = [makePlugin("alpha"), makePlugin("legacy", "2.1")];
    flushSync();
    expect(orderButton()).toBeNull();

    settings.plugins = [makePlugin("alpha"), makePlugin("beta")];
    flushSync();
    expect(orderButton()).not.toBeNull();

    orderButton()!.click();
    flushSync();
    const firstDown = target.querySelector<HTMLButtonElement>(".plugin-order-list .plugin-order-down")!;
    firstDown.click();
    flushSync();
    const applyButton = [...target.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === language.apply,
    )!;
    applyButton.click();
    flushSync();

    expect(settings.plugins.map((p) => p.name)).toEqual(["beta", "alpha"]);
    expect(mocks.reloadPluginsWhenIdle).toHaveBeenCalledTimes(1);
});
