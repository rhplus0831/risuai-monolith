import { flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import { language } from "src/lang";
import { alertConfirm, alertConfirmWithCheckbox, alertError } from "src/ts/alert";
import { installBootRecords } from "src/ts/bootstrap";
import { globalFetch } from "src/ts/globalApi.svelte";
import { loadPlugins, type RisuPlugin } from "src/ts/plugins/plugins.svelte";
import { resetPluginPermissions } from "src/ts/plugins/apiV3/runtime";
import { readKinds, setResourceEpoch } from "src/ts/storage/resourceClient";
import * as pluginStorage from "src/ts/storage/pluginStorageStore.svelte";
import * as resourceSync from "src/ts/storage/resourceSync.svelte";
import { activeMainProfile, settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";
import { StoreBackedServer } from "src/ts/storage/tests/storeBackedServer";
import { pluginFixture } from "src/ts/plugins/tests/pluginsMock";
import type { PluginUninstallResult } from "../../../../shared/pluginUninstall.ts";
import { DEFAULT_MODEL_PROFILE_ID, normalizeModelProfile } from "../../../../shared/presets.ts";
import { RESOURCE_KIND } from "../../../../shared/resources.ts";
import PluginSettings from "./PluginSettings.svelte";

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>() }));
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: (path, init, options) => {
            options?.beforeDispatch?.();
            return fetch(path, init);
        },
    }),
);
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/plugins/plugins.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/plugins/plugins.svelte")>()),
    loadPlugins: vi.fn<typeof loadPlugins>().mockResolvedValue(undefined),
}));
vi.mock("src/ts/plugins/apiV3/runtime", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/plugins/apiV3/runtime")>()),
    resetPluginPermissions: vi.fn<typeof resetPluginPermissions>().mockResolvedValue(undefined),
}));

it("keeps local plugins after an atomic uninstall conflict and adopts the server list on retry", async ({
    onTestFinished,
}) => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    onTestFinished(() => {
        vi.restoreAllMocks();
        vi.clearAllTimers();
        vi.useRealTimers();
    });
    const fake = await StoreBackedServer.create();
    onTestFinished(() => {
        resourceSync.stopResourceSync();
        fake.close();
    });
    setResourceEpoch("");
    const makePlugin = (name: string): RisuPlugin => ({
        name,
        script: "",
        version: "3.0",
        enabled: false,
        arguments: {},
        realArg: {},
        customLink: [],
        argMeta: {},
    });
    const targetPlugin = makePlugin("Remove me");
    const otherPlugin = makePlugin("Keep me");
    fake.set("plugins", "main", [targetPlugin, { ...targetPlugin, displayName: "Extra instance" }, otherPlugin]);
    const folder = { id: "tools", name: "Tools", data: [targetPlugin.name, otherPlugin.name] };
    fake.set("pluginFolders", "main", [folder]);
    fetch.mockImplementation(fake.fetch);
    const snapshot = await readKinds(Object.values(RESOURCE_KIND));
    resourceSync.seedResources(snapshot);
    installBootRecords(snapshot);
    resourceSync.startResourceSync();
    const uninstall = vi.spyOn(resourceSync, "uninstallPluginWithStorage");
    const atomicRequest = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ error: "Revision conflict" }, { status: 409 }))
        .mockImplementationOnce(async () => {
            const baseRevision = fake.record("plugins", "main")!.revision;
            fake.set("plugins", "main", [otherPlugin]);
            const next = fake.record("plugins", "main")!;
            const answer: PluginUninstallResult = {
                version: 1,
                epoch: snapshot.epoch,
                plugins: { state: "changed", baseRevision, revision: next.revision, removedKeys: [targetPlugin.name] },
                pluginStorage: { state: "absent", revision: null },
                removedPluginCount: 1,
                removedOwnedCount: 0,
            };
            return Response.json(answer);
        });
    fetch.mockImplementation((path, init) =>
        path === "/api/plugins/uninstall" ? atomicRequest(path, init) : fake.fetch(path, init),
    );
    vi.mocked(alertConfirmWithCheckbox).mockResolvedValue({ confirmed: true, checked: true });

    const target = document.createElement("div");
    document.body.append(target);
    const instance = mount(PluginSettings, { target });
    onTestFinished(async () => {
        await unmount(instance);
        target.remove();
    });
    const removeButtons = () =>
        target.querySelectorAll<HTMLButtonElement>(`button[aria-label="${language.pluginRemove}"]`);
    const removeFirst = async () => {
        removeButtons()[0].click();
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
    };

    removeButtons()[1].click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(uninstall).not.toHaveBeenCalled();
    expect(settings.plugins).toEqual([targetPlugin, otherPlugin]);
    expect(settings.pluginFolders).toEqual([folder]);
    await resourceSync.flushResources();
    const revision = fake.record("plugins", "main")!.revision;
    vi.mocked(loadPlugins).mockClear();
    vi.mocked(resetPluginPermissions).mockClear();

    await removeFirst();
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(targetPlugin.name, {
        deleteOwnedStorage: true,
        expectedRow: expect.any(Symbol),
    });
    expect(atomicRequest).toHaveBeenCalledExactlyOnceWith(
        "/api/plugins/uninstall",
        expect.objectContaining({
            method: "POST",
            body: JSON.stringify({ name: targetPlugin.name, baseRevision: revision, deleteOwnedStorage: true }),
        }),
    );
    expect(alertError).toHaveBeenCalledExactlyOnceWith("Revision conflict");
    expect(settings.plugins.map(({ name }) => name)).toEqual([targetPlugin.name, otherPlugin.name]);
    expect(removeButtons()[0].disabled).toBe(false);
    expect(resetPluginPermissions).not.toHaveBeenCalled();
    expect(loadPlugins).not.toHaveBeenCalled();
    expect(settings.pluginFolders).toEqual([folder]);

    await removeFirst();
    expect(atomicRequest).toHaveBeenCalledTimes(2);
    expect(settings.plugins).toEqual([otherPlugin]);
    expect(removeButtons()).toHaveLength(1);
    expect(loadPlugins).toHaveBeenCalledOnce();
    const remainingFolder = { ...folder, data: [otherPlugin.name] };
    expect(settings.pluginFolders).toEqual([remainingFolder]);
    await resourceSync.flushResources();
    expect(fake.record("pluginFolders", "main")!.data).toEqual([remainingFolder]);

    // Concurrent replacement of the remaining plugin during save flush is rejected before dispatch.
    vi.mocked(alertError).mockClear();
    let replaceDuringBatch = true;
    fetch.mockImplementation(async (path, init) => {
        if (path === "/api/plugins/uninstall") return atomicRequest(path, init);
        const res = await fake.fetch(path, init);
        if (replaceDuringBatch && path === "/api/resources/batch") {
            replaceDuringBatch = false;
            const replacement = makePlugin(otherPlugin.name);
            const legacyBlank = makePlugin("");
            const legacyNul = makePlugin("bad\u0000name");
            const nextList = [replacement, legacyBlank, legacyNul];
            fake.set("plugins", "main", nextList);
            const updated = fake.record("plugins", "main")!;
            resourceSync.noteRemoteChanges({
                resources: [{ kind: RESOURCE_KIND.plugins, id: "main", revision: updated.revision }],
                chats: [],
                chatOrders: [],
            });
        }
        return res;
    });
    const legacyBlankPlugin = makePlugin("");
    const legacyNulPlugin = makePlugin("bad\u0000name");
    settings.plugins = [{ ...otherPlugin, enabled: true }, legacyBlankPlugin, legacyNulPlugin];
    flushSync();
    removeButtons()[0].click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(atomicRequest).toHaveBeenCalledTimes(2);
    expect(alertError).toHaveBeenCalledWith(expect.stringContaining(language.pluginRemovalChanged));
    expect(settings.plugins).toHaveLength(3);

    // Legacy empty-name and NUL-containing plugin entries bypass the atomic endpoint and remove cleanly via fallback.
    removeButtons()[2].click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    removeButtons()[1].click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(atomicRequest).toHaveBeenCalledTimes(2);
    expect(settings.plugins.map(({ name }) => name)).toEqual([otherPlugin.name]);
});

it.each(["atomic uninstall", "duplicate name", "reinstallation during reload"] as const)(
    "skips local owned-storage deletion in the case of %s",
    async (scenario) => {
        vi.useFakeTimers();
        const plugin = pluginFixture("Shared storage");
        const other = pluginFixture(plugin.name, { script: "// other owner" });
        installFlatDatabase({ plugins: scenario === "duplicate name" ? [plugin, other] : [plugin] });
        vi.mocked(alertConfirmWithCheckbox).mockResolvedValue({ confirmed: true, checked: true });
        const deleteStorage = vi.spyOn(pluginStorage, "deleteOwnedPluginStorage");
        const uninstall = vi.spyOn(resourceSync, "uninstallPluginWithStorage").mockImplementation(async () => {
            if (scenario !== "atomic uninstall") return false;
            // The atomic endpoint owns deletion and installs the returned plugin list.
            settings.plugins = [];
            return true;
        });
        const reload = deferred<void>();
        vi.mocked(loadPlugins).mockClear().mockReturnValueOnce(reload.promise);
        const target = document.createElement("div");
        document.body.append(target);
        const instance = mount(PluginSettings, { target });
        onTestFinished(async () => {
            reload.resolve();
            await unmount(instance);
            target.remove();
            vi.restoreAllMocks();
            vi.useRealTimers();
        });
        flushSync();
        target.querySelector<HTMLButtonElement>(`button[aria-label="${language.pluginRemove}"]`)!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(loadPlugins).toHaveBeenCalledOnce();
        expect(settings.plugins.map(({ script }) => script)).toEqual(
            scenario === "duplicate name" ? [other.script] : [],
        );
        if (scenario === "atomic uninstall") {
            expect(uninstall).toHaveBeenCalledWith(plugin.name, {
                deleteOwnedStorage: true,
                expectedRow: expect.any(Symbol),
            });
        }
        if (scenario === "reinstallation during reload") settings.plugins = [other];
        reload.resolve();
        await vi.advanceTimersByTimeAsync(0);

        expect(deleteStorage).not.toHaveBeenCalled();
        if (scenario === "atomic uninstall") return;

        flushSync();
        target.querySelector<HTMLButtonElement>(`button[aria-label="${language.pluginRemove}"]`)!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(settings.plugins).toEqual([]);
        expect(deleteStorage).toHaveBeenCalledExactlyOnceWith(plugin.name);
    },
);

it.each([
    {
        stage: "permission reset",
        message: language.pluginPermissionResetError.replace("{error}", "Error: Grant write failed"),
        deletesStorage: true,
    },
    { stage: "reload", message: "Could not reload plugins.\nError: Reload failed", deletesStorage: false },
])("reports a $stage error after removing the plugin", async ({ stage, message, deletesStorage }) => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    const plugin = pluginFixture("Remove me");
    installFlatDatabase({ plugins: [plugin] });
    vi.mocked(alertConfirmWithCheckbox).mockResolvedValue({ confirmed: true, checked: true });
    vi.spyOn(resourceSync, "uninstallPluginWithStorage").mockResolvedValue(false);
    const deleteStorage = vi.spyOn(pluginStorage, "deleteOwnedPluginStorage").mockImplementation(() => {});
    if (stage === "permission reset") {
        vi.mocked(resetPluginPermissions).mockRejectedValueOnce(new Error("Grant write failed"));
    } else {
        vi.mocked(loadPlugins).mockRejectedValueOnce(new Error("Reload failed"));
    }

    const target = document.body.appendChild(document.createElement("div"));
    const instance = mount(PluginSettings, { target });
    onTestFinished(async () => {
        await unmount(instance);
        target.remove();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });
    const removeButton = () => target.querySelector<HTMLButtonElement>(`button[aria-label="${language.pluginRemove}"]`);
    flushSync();
    removeButton()!.click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();

    expect(alertError).toHaveBeenCalledExactlyOnceWith(message);
    expect(settings.plugins).toEqual([]);
    expect(removeButton()).toBeNull();
    expect(resetPluginPermissions).toHaveBeenCalledExactlyOnceWith(plugin.name, plugin.script);
    expect(loadPlugins).toHaveBeenCalledOnce();
    if (deletesStorage) {
        expect(deleteStorage).toHaveBeenCalledExactlyOnceWith(plugin.name);
    } else {
        expect(deleteStorage).not.toHaveBeenCalled();
    }
});

it.each([
    {
        title: "keeps a plugin as every profile's provider while another row has its name",
        rows: 2,
        provider: "Provider plugin",
    },
    { title: "clears a plugin from every profile that uses it when its last row is removed", rows: 1, provider: "" },
])("$title", async ({ rows, provider }) => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    const name = "Provider plugin";
    installFlatDatabase({
        plugins: Array.from({ length: rows }, (_, index) => pluginFixture(name, { script: `// row ${index}` })),
        modelProfiles: [
            normalizeModelProfile({ currentPluginProvider: name }, { id: DEFAULT_MODEL_PROFILE_ID }),
            normalizeModelProfile({ currentPluginProvider: name }, { id: "same-provider" }),
            normalizeModelProfile({ currentPluginProvider: "Other plugin" }, { id: "other-provider" }),
        ],
    });
    expect(activeMainProfile.currentPluginProvider).toBe(name);
    vi.mocked(alertConfirmWithCheckbox).mockResolvedValue({ confirmed: true, checked: false });
    vi.spyOn(resourceSync, "uninstallPluginWithStorage").mockResolvedValue(false);

    const target = document.body.appendChild(document.createElement("div"));
    const instance = mount(PluginSettings, { target });
    onTestFinished(async () => {
        await unmount(instance);
        target.remove();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });
    flushSync();
    target.querySelector<HTMLButtonElement>(`button[aria-label="${language.pluginRemove}"]`)!.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(settings.plugins).toHaveLength(rows - 1);
    expect(activeMainProfile.currentPluginProvider).toBe(provider);
    expect(settings.modelProfiles.map(({ id, currentPluginProvider }) => [id, currentPluginProvider])).toEqual([
        [DEFAULT_MODEL_PROFILE_ID, provider],
        ["same-provider", provider],
        ["other-provider", "Other plugin"],
    ]);
});

it.each(["custom link", "update button", "power button"] as const)(
    "toggles the parameter drawer from the row header but not from its %s",
    async (control) => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        const link = "https://example.com/plugin";
        installFlatDatabase({
            plugins: [
                pluginFixture(`Header with ${control}`, {
                    customLink: [{ link, hoverText: "Homepage" }],
                    updateURL: "https://example.com/plugin.js",
                    versionOfPlugin: "1.0.0",
                }),
            ],
        });
        vi.mocked(globalFetch).mockResolvedValueOnce({
            ok: true,
            data: new TextEncoder().encode("//@version 2.0.0"),
            headers: {},
            status: 200,
        });
        // happy-dom would fetch the page of a followed link; without an address it follows none.
        vi.spyOn(HTMLAnchorElement.prototype, "href", "get").mockReturnValue("");
        let linkFollowed = false;

        const target = document.body.appendChild(document.createElement("div"));
        const instance = mount(PluginSettings, { target });
        onTestFinished(async () => {
            await unmount(instance);
            target.remove();
            vi.restoreAllMocks();
            vi.useRealTimers();
        });
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
        const header = target.querySelector<HTMLElement>('[role="button"][aria-expanded]')!;
        // The update button appears once the check finds a newer version, ahead of the power button.
        const [update, power] = header.querySelectorAll("button");
        const clickControl = async () => {
            if (control === "custom link") {
                // A browser follows the link unless a handler prevents the click's default action.
                linkFollowed = header
                    .querySelector("a")!
                    .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
            } else {
                (control === "update button" ? update : power).click();
            }
            await vi.advanceTimersByTimeAsync(0);
            flushSync();
        };
        const expectAction = (clicks: number) => {
            if (control === "custom link") {
                expect(header.querySelector("a")!.getAttribute("href")).toBe(link);
                expect(linkFollowed).toBe(true);
            } else if (control === "update button") {
                expect(alertConfirm).toHaveBeenCalledTimes(clicks);
                expect(alertConfirm).toHaveBeenLastCalledWith(language.pluginUpdateFoundInstallIt);
            } else {
                expect(settings.plugins[0].enabled).toBe(clicks % 2 === 0);
            }
        };

        await clickControl();
        expectAction(1);
        expect(header.getAttribute("aria-expanded")).toBe("false");

        header.click();
        flushSync();
        expect(header.getAttribute("aria-expanded")).toBe("true");
        await clickControl();
        expectAction(2);
        expect(header.getAttribute("aria-expanded")).toBe("true");

        header.click();
        flushSync();
        expect(header.getAttribute("aria-expanded")).toBe("false");
    },
);
