import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type PermissionRemovalListener = Parameters<typeof import("./apiV3/permissionStore").onPermissionGrantsRemoved>[0];

// The reload after a remote `plugins` change (`plugin-sandbox.md` Deferred reload): `loadPlugins`
// registers the remote listener once; a change to the load signature of the enabled 3.0 plugins
// requests one reload, which waits until `pluginWorkIdle` (running work is never interrupted),
// checks idleness again on the `pluginReload` chain, loads the newest list, and skips a
// list equal to what runs. A local `loadPlugins` cancels it; a remote change while a local load is
// queued is reconciled after that load. Permission resets of running plugins force the same deferred
// reload even with an unchanged signature. The v3 loader, idle predicate, storage listener, and
// permission removal listener are controlled here.

const mocks = vi.hoisted(() => ({
    alertError: vi.fn(),
    loadV3Plugins: vi.fn(async (_plugins: any[]) => {}),
    guestStartup: undefined as Promise<void> | undefined,
    guestsSettled: undefined as Promise<void> | undefined,
    idle: true,
    workListeners: new Set<() => void>(),
    remoteListeners: new Set<(kind: string, id: string) => void>(),
    permissionListeners: new Set<PermissionRemovalListener>(),
}));

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: vi.fn(async () => true),
        alertError: mocks.alertError,
    }),
);
vi.mock("src/ts/util", () => ({ selectSingleFile: vi.fn() }));
// Importing the real job client claims a tab identity and installs page listeners on each boot.
vi.mock("../network/generationJobs", async () =>
    (await import("../network/tests/generationJobsMock")).createGenerationJobsMock(),
);
// The update check and download go through `globalFetch`.
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/stores.svelte", async () =>
    (await import("src/ts/tests/storesMock")).createStoresMock({ hotReloading: [] as string[] }),
);
vi.mock("./apiV3/transpiler", () => ({ pluginCodeTranspiler: vi.fn(async (code: string) => code) }));
vi.mock("./apiV3/permissionStore", async () =>
    (await import("./apiV3/tests/permissionStoreMock")).createPermissionStoreMock({
        onPermissionGrantsRemoved: (listener) => {
            mocks.permissionListeners.add(listener);
            return () => mocks.permissionListeners.delete(listener);
        },
    }),
);
vi.mock("./apiV3/v3.svelte", () => ({
    loadV3Plugins: mocks.loadV3Plugins,
    pluginGuestsSettled: async () => mocks.guestsSettled,
    getV3PluginInstance: () => (mocks.guestStartup ? { host: { startup: mocks.guestStartup } } : undefined),
    pluginWorkIdle: () => mocks.idle,
    onPluginWorkChange: (listener: () => void) => {
        mocks.workListeners.add(listener);
        return () => mocks.workListeners.delete(listener);
    },
}));

type Plugins = typeof import("./plugins.svelte");
let settings: typeof import("src/ts/storage/settingsViews.svelte").settings;
let loadPlugins: Plugins["loadPlugins"];
let reloadPluginsWhenIdle: Plugins["reloadPluginsWhenIdle"];

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const plugin = (name: string, overrides: Record<string, unknown> = {}) =>
    ({ name, version: "3.0", enabled: true, script: `script of ${name}`, ...overrides }) as any;
const remoteChange = (kind = "plugins") => {
    for (const listener of [...mocks.remoteListeners]) listener(kind, kind);
};
const workChanged = () => {
    for (const listener of [...mocks.workListeners]) listener();
};
const permissionReset = (...names: string[]) => {
    // A reset count can change even when there were no persisted grants to remove.
    for (const listener of [...mocks.permissionListeners]) listener(new Set(), new Set(names));
};
/** The lists loaded so far, by plugin name. */
const loads = () => mocks.loadV3Plugins.mock.calls.map(([plugins]) => plugins.map((p: any) => p.name));
/** Lets every queued microtask and chain step run. */
const settle = () => vi.advanceTimersByTimeAsync(0);

const offHereKey = "risu-plugins-off-here";
function receiveOffHere(names: string[] | null) {
    const oldValue = localStorage.getItem(offHereKey);
    const newValue = names === null ? null : JSON.stringify(JSON.stringify(names));
    if (newValue === null) localStorage.removeItem(offHereKey);
    else localStorage.setItem(offHereKey, newValue);
    window.dispatchEvent(
        new StorageEvent("storage", { key: offHereKey, oldValue, newValue, storageArea: localStorage }),
    );
}

beforeEach(async () => {
    // Device actions import the loader on demand. Use one page's settings and loader throughout a case.
    vi.resetModules();
    // Give the device preference and tab selection their own happy-dom storage for this page.
    vi.stubGlobal("localStorage", new Storage());
    vi.stubGlobal("sessionStorage", new Storage());
    vi.spyOn(window, "addEventListener");
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    mocks.idle = true;
    mocks.guestStartup = undefined;
    mocks.guestsSettled = undefined;
    mocks.loadV3Plugins.mockReset().mockImplementation(async () => {});
    mocks.alertError.mockClear();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(await import("../storage/resourceSync.svelte"), "onRemoteRecordApplied").mockImplementation((listener) => {
        mocks.remoteListeners.add(listener);
        return () => mocks.remoteListeners.delete(listener);
    });
    (await import("../storage/tests/installFlatDatabase")).installFlatDatabase({ characters: [], plugins: [] });
    ({ settings } = await import("../storage/settingsViews.svelte"));
    ({ loadPlugins, reloadPluginsWhenIdle } = await import("./plugins.svelte"));
});

afterEach(() => {
    // Module resets leave the shared window and the mocked subscriptions alive.
    for (const [type, listener, options] of vi.mocked(window.addEventListener).mock.calls) {
        if (type === "storage") window.removeEventListener(type, listener, options);
    }
    mocks.remoteListeners.clear();
    mocks.permissionListeners.clear();
    mocks.workListeners.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe("the reload after a remote plugins change", () => {
    it("compares plugin scripts without serializing their source on remote argument changes", async () => {
        const script = "/* unchanged source */";
        settings.plugins = [plugin("script-compare", { script })];
        await loadPlugins();
        settings.plugins = [plugin("script-compare", { script, realArg: { value: "changed" } })];
        const stringify = vi.spyOn(JSON, "stringify");
        remoteChange();
        const copies = stringify.mock.results.filter(
            ({ value }) => typeof value === "string" && value.includes(script),
        );
        stringify.mockRestore();
        await settle();
        expect(copies).toHaveLength(0);
        expect(loads()).toEqual([["script-compare"]]);
        settings.plugins[0].script += "!";
        remoteChange();
        await settle();
        expect(loads()).toEqual([["script-compare"], ["script-compare"]]);
    });
    it("reloads once with the new list when a remote change disables a loaded plugin, resetting the hooks first", async () => {
        const { pluginHooks } = await import("./pluginHooks");
        settings.plugins = [plugin("a1"), plugin("a2")];
        await loadPlugins();
        expect(loads()).toEqual([["a1", "a2"]]);
        expect(mocks.remoteListeners.size).toBeGreaterThan(0);

        const handler = async (text: string) => text;
        pluginHooks.editinput.add(handler);
        const hooksWhenLoading: number[] = [];
        mocks.loadV3Plugins.mockImplementationOnce(async () => {
            hooksWhenLoading.push(pluginHooks.editinput.size);
        });
        settings.plugins = [plugin("a1"), plugin("a2", { enabled: false })];
        remoteChange();
        await settle();
        expect(loads()).toEqual([["a1", "a2"], ["a1"]]);
        expect(hooksWhenLoading).toEqual([0]);

        // The same list again: nothing to do.
        remoteChange();
        await settle();
        expect(loads()).toHaveLength(2);
    });

    it("ignores a change to a disabled plugin, a non-3.0 plugin, a plugin's arguments, or another record kind", async () => {
        settings.plugins = [plugin("b1"), plugin("b2", { enabled: false }), plugin("b3", { version: "2.1" })];
        await loadPlugins();
        expect(loads()).toEqual([["b1"]]);

        settings.plugins = [
            plugin("b1", { realArg: { key: "changed" } }),
            plugin("b2", { enabled: false, script: "changed" }),
            plugin("b3", { version: "2.1", script: "changed" }),
        ];
        remoteChange();
        await settle();
        settings.plugins = [
            plugin("b1", { script: "changed" }),
            plugin("b2", { enabled: false }),
            plugin("b3", { version: "2.1" }),
        ];
        remoteChange("characters");
        await settle();
        expect(loads()).toEqual([["b1"]]);
    });

    it("does not reload after a remote change to either completion setting", async () => {
        settings.plugins = [plugin("completion-settings", { completionWait: false, completionQuietSeconds: 3 })];
        await loadPlugins();
        expect(loads()).toEqual([["completion-settings"]]);

        settings.plugins[0].completionWait = true;
        remoteChange();
        await settle();
        expect(loads()).toEqual([["completion-settings"]]);

        settings.plugins[0].completionQuietSeconds = 12;
        remoteChange();
        await settle();
        expect(loads()).toEqual([["completion-settings"]]);
    });

    it.each([
        { option: "chatInstances", change: { chatInstances: true } },
        { option: "instanceLocalKeys", change: { instanceLocalKeys: ["new-guard"] } },
    ])("reloads at idle when a remote plugins record changes $option", async ({ change }) => {
        const initial = plugin("instance-settings", { chatInstances: false, instanceLocalKeys: ["guard"] });
        settings.plugins = [initial];
        await loadPlugins();

        mocks.idle = false;
        const updated = { ...initial, ...change };
        settings.plugins = [updated];
        remoteChange();
        await settle();
        expect(mocks.loadV3Plugins).toHaveBeenCalledExactlyOnceWith([initial]);

        mocks.idle = true;
        workChanged();
        await settle();
        expect(mocks.loadV3Plugins).toHaveBeenCalledTimes(2);
        expect(mocks.loadV3Plugins).toHaveBeenLastCalledWith([updated]);
    });

    it("waits while plugin work runs and reloads once it is idle", async () => {
        settings.plugins = [plugin("c1"), plugin("c2")];
        await loadPlugins();
        mocks.idle = false;
        settings.plugins = [plugin("c1")];
        remoteChange();
        await settle();
        expect(loads()).toEqual([["c1", "c2"]]);

        // A notification while still busy changes nothing.
        workChanged();
        await settle();
        expect(loads()).toEqual([["c1", "c2"]]);

        mocks.idle = true;
        workChanged();
        await settle();
        expect(loads()).toEqual([["c1", "c2"], ["c1"]]);
    });

    it("reloads once with the newest list after two changes while waiting", async () => {
        settings.plugins = [plugin("d1"), plugin("d2")];
        await loadPlugins();
        mocks.idle = false;
        settings.plugins = [plugin("d1")];
        remoteChange();
        settings.plugins = [plugin("d1"), plugin("d3")];
        remoteChange();
        await settle();
        expect(loads()).toEqual([["d1", "d2"]]);

        mocks.idle = true;
        workChanged();
        await settle();
        expect(loads()).toEqual([
            ["d1", "d2"],
            ["d1", "d3"],
        ]);
    });

    it("is cancelled by a local loadPlugins, which loads the list as it is", async () => {
        settings.plugins = [plugin("e1"), plugin("e2")];
        await loadPlugins();
        mocks.idle = false;
        settings.plugins = [plugin("e1")];
        remoteChange();
        await settle();
        settings.plugins = [plugin("e1"), plugin("e3")];
        await loadPlugins();
        expect(loads()).toEqual([
            ["e1", "e2"],
            ["e1", "e3"],
        ]);

        mocks.idle = true;
        workChanged();
        await settle();
        expect(loads()).toHaveLength(2);
    });

    it("reconciles a remote change that arrives while a local load is queued", async () => {
        settings.plugins = [plugin("f1"), plugin("f2")];
        await loadPlugins();

        // The local load captured [f1]; before its chain step starts, the record is back to the running list.
        settings.plugins = [plugin("f1")];
        const local = loadPlugins();
        settings.plugins = [plugin("f1"), plugin("f2")];
        remoteChange();
        await local;
        await settle();
        expect(loads()).toEqual([["f1", "f2"], ["f1"], ["f1", "f2"]]);
    });

    it("checks idleness again on the chain and waits when work started meanwhile", async () => {
        settings.plugins = [plugin("g1")];
        await loadPlugins();
        const gate = deferred<void>();
        mocks.loadV3Plugins.mockImplementationOnce(() => gate.promise);
        settings.plugins = [plugin("g1"), plugin("g2")];
        const local = loadPlugins();
        await settle();
        expect(loads()).toEqual([["g1"], ["g1", "g2"]]);

        // Idle when the change arrives: the reload is queued behind the running local load.
        settings.plugins = [plugin("g1"), plugin("g2"), plugin("g3")];
        remoteChange();
        await settle();
        // Work starts before the chain reaches it.
        mocks.idle = false;
        gate.resolve();
        await local;
        await settle();
        expect(loads()).toEqual([["g1"], ["g1", "g2"]]);

        mocks.idle = true;
        workChanged();
        await settle();
        expect(loads()).toEqual([["g1"], ["g1", "g2"], ["g1", "g2", "g3"]]);
    });

    it("loads the latest list once when a local load supersedes an already queued remote reload", async () => {
        settings.plugins = [plugin("starting")];
        const entered = deferred<void>();
        const hold = deferred<void>();
        mocks.loadV3Plugins.mockImplementationOnce(() => {
            entered.resolve();
            return hold.promise;
        });
        const starting = loadPlugins();
        await entered.promise;

        settings.plugins = [plugin("remote")];
        remoteChange();
        await settle();
        settings.plugins = [plugin("latest")];
        const local = loadPlugins();
        hold.resolve();
        await Promise.all([starting, local]);
        await settle();

        expect(loads()).toEqual([["starting"], ["latest"]]);
    });

    it("reloads the previously running list when it returns remotely after a failed replacement", async () => {
        const original = plugin("original");
        settings.plugins = [original];
        await loadPlugins();
        mocks.loadV3Plugins.mockRejectedValueOnce(new Error("replacement failed"));
        settings.plugins = [plugin("replacement")];
        await expect(loadPlugins()).rejects.toThrow("replacement failed");

        settings.plugins = [original];
        remoteChange();
        await settle();
        expect(loads()).toEqual([["original"], ["replacement"], ["original"]]);
    });

    it("leaves the running signature unset after a failed load, so the next change reloads", async () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        settings.plugins = [plugin("h1"), plugin("h2")];
        await loadPlugins();
        mocks.loadV3Plugins.mockRejectedValueOnce(new Error("start failed"));
        settings.plugins = [plugin("h1")];
        remoteChange();
        await settle();
        expect(loads()).toEqual([["h1", "h2"], ["h1"]]);
        expect(logged).toHaveBeenCalledWith(expect.objectContaining({ message: "start failed" }));

        // Nothing is known to run: even a change to a disabled plugin reloads the list.
        settings.plugins = [plugin("h1"), plugin("h2", { enabled: false })];
        remoteChange();
        await settle();
        expect(loads()).toEqual([["h1", "h2"], ["h1"], ["h1"]]);
    });
});

describe("the reload after a permission reset", () => {
    it("reloads once for a running plugin's reset with an unchanged load signature", async () => {
        settings.plugins = [plugin("reset-running", { allowedIPC: ["peer"] })];
        await loadPlugins();
        expect(loads()).toEqual([["reset-running"]]);

        permissionReset("reset-running");
        permissionReset("reset-running");
        expect(loads()).toEqual([["reset-running"]]);
        await settle();
        expect(loads()).toEqual([["reset-running"], ["reset-running"]]);

        workChanged();
        remoteChange();
        await settle();
        expect(loads()).toEqual([["reset-running"], ["reset-running"]]);
    });

    it("ignores resets of plugins not running in this tab", async () => {
        settings.plugins = [
            plugin("reset-active"),
            plugin("reset-disabled", { enabled: false }),
            plugin("reset-unsupported", { version: "2.1" }),
        ];
        await loadPlugins();
        expect(loads()).toEqual([["reset-active"]]);

        permissionReset("reset-disabled", "reset-unsupported", "reset-absent");
        await settle();
        workChanged();
        await settle();
        expect(loads()).toEqual([["reset-active"]]);
    });

    it("keeps the forced reload through busy retries and work resuming on the reload chain", async () => {
        settings.plugins = [plugin("reset-busy")];
        await loadPlugins();
        const gate = deferred<void>();
        mocks.loadV3Plugins.mockImplementationOnce(() => gate.promise);
        const local = loadPlugins();
        await settle();
        expect(loads()).toEqual([["reset-busy"], ["reset-busy"]]);

        mocks.idle = false;
        permissionReset("reset-busy");
        await settle();
        workChanged();
        await settle();
        expect(loads()).toEqual([["reset-busy"], ["reset-busy"]]);

        // Queue behind the local load, then become busy before that chain step can run.
        mocks.idle = true;
        workChanged();
        await settle();
        mocks.idle = false;
        gate.resolve();
        await local;
        await settle();
        expect(loads()).toEqual([["reset-busy"], ["reset-busy"]]);

        mocks.idle = true;
        workChanged();
        await settle();
        expect(loads()).toEqual([["reset-busy"], ["reset-busy"], ["reset-busy"]]);
        workChanged();
        await settle();
        expect(loads()).toHaveLength(3);
    });

    it("lets a local load supersede a forced reload waiting for idle", async () => {
        settings.plugins = [plugin("reset-local")];
        await loadPlugins();
        mocks.idle = false;
        permissionReset("reset-local");
        await settle();
        expect(loads()).toEqual([["reset-local"]]);

        await loadPlugins();
        expect(loads()).toEqual([["reset-local"], ["reset-local"]]);
        mocks.idle = true;
        workChanged();
        await settle();
        expect(loads()).toEqual([["reset-local"], ["reset-local"]]);
    });
});

describe("explicit deferred plugin reloads", () => {
    it("forces an unchanged signature once, waits for idle, and resolves only after the load", async () => {
        settings.plugins = [plugin("forced")];
        await loadPlugins();
        mocks.idle = false;
        const gate = deferred<void>();
        mocks.loadV3Plugins.mockImplementationOnce(() => gate.promise);
        const outcomes: string[] = [];
        void reloadPluginsWhenIdle().then((outcome) => outcomes.push(outcome));
        try {
            workChanged();
            await settle();
            expect(loads()).toEqual([["forced"]]);
            expect(outcomes).toEqual([]);

            mocks.idle = true;
            workChanged();
            await settle();
            expect(loads()).toEqual([["forced"], ["forced"]]);
            expect(outcomes).toEqual([]);
            gate.resolve();
            await settle();
            expect(outcomes).toEqual(["applied"]);

            workChanged();
            remoteChange();
            await settle();
            expect(loads()).toEqual([["forced"], ["forced"]]);
        } finally {
            gate.resolve();
            mocks.idle = true;
            workChanged();
            await settle();
        }
    });

    it("resolves from a superseding local load without a second reload", async () => {
        settings.plugins = [plugin("superseded")];
        await loadPlugins();
        mocks.idle = false;
        const outcomes: string[] = [];
        void reloadPluginsWhenIdle().then((outcome) => outcomes.push(outcome));
        await settle();
        expect(outcomes).toEqual([]);

        const gate = deferred<void>();
        mocks.loadV3Plugins.mockImplementationOnce(() => gate.promise);
        const local = loadPlugins();
        try {
            await settle();
            expect(loads()).toEqual([["superseded"], ["superseded"]]);
            expect(outcomes).toEqual([]);
            gate.resolve();
            await local;
            await settle();
            expect(outcomes).toEqual(["applied"]);
            mocks.idle = true;
            workChanged();
            await settle();
            expect(loads()).toEqual([["superseded"], ["superseded"]]);
        } finally {
            gate.resolve();
            await local;
            mocks.idle = true;
            workChanged();
            await settle();
        }
    });

    it("keeps a request made after a load began pending until the next load completes", async () => {
        settings.plugins = [plugin("next-load")];
        await loadPlugins();
        const first = deferred<void>();
        const next = deferred<void>();
        mocks.loadV3Plugins.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => next.promise);
        const local = loadPlugins();
        const outcomes: string[] = [];
        try {
            await settle();
            expect(loads()).toEqual([["next-load"], ["next-load"]]);
            void reloadPluginsWhenIdle().then((outcome) => outcomes.push(outcome));
            await settle();
            expect(outcomes).toEqual([]);
            first.resolve();
            await local;
            await settle();
            expect(loads()).toEqual([["next-load"], ["next-load"], ["next-load"]]);
            expect(outcomes).toEqual([]);
            next.resolve();
            await settle();
            expect(outcomes).toEqual(["applied"]);
            workChanged();
            await settle();
            expect(loads()).toHaveLength(3);
        } finally {
            first.resolve();
            next.resolve();
            await local;
            await settle();
        }
    });

    it("resolves failed when the deferred load rejects", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        settings.plugins = [plugin("failing")];
        await loadPlugins();
        const gate = deferred<void>();
        mocks.loadV3Plugins.mockImplementationOnce(() => gate.promise);
        const outcomes: string[] = [];
        void reloadPluginsWhenIdle().then((outcome) => outcomes.push(outcome));
        try {
            await settle();
            expect(loads()).toEqual([["failing"], ["failing"]]);
            expect(outcomes).toEqual([]);
            gate.reject(new Error("loader failed"));
            await settle();
            expect(outcomes).toEqual(["failed"]);
        } finally {
            gate.resolve();
            await settle();
        }
    });
});

describe("device plugin reloads", () => {
    afterEach(async () => {
        settings.plugins = [];
        receiveOffHere(null);
        await loadPlugins();
    });

    it("applies local off and temporary load requests while plugin work is busy", async () => {
        const { loadPluginForNow, setPluginOffHere, withheldPluginNames } = await import("./devicePlugins");
        mocks.idle = false;
        vi.spyOn(crypto.subtle, "digest").mockResolvedValue(new ArrayBuffer(32));
        receiveOffHere(["device-legacy"]);
        settings.plugins = [
            plugin("device-notes"),
            plugin("device-search"),
            plugin("device-disabled", { enabled: false }),
            plugin("device-legacy", { version: "2.1" }),
        ];
        await loadPlugins();
        expect(loads()).toEqual([["device-notes", "device-search"]]);
        expect(mocks.alertError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("device-legacy (API 2.1)"));

        await setPluginOffHere("device-notes", true);
        expect(loads()).toEqual([["device-notes", "device-search"], ["device-search"]]);
        expect(withheldPluginNames()).toEqual(["device-notes"]);
        expect(settings.plugins[0].enabled).toBe(true);

        await loadPluginForNow("device-notes");
        expect(loads()).toEqual([
            ["device-notes", "device-search"],
            ["device-search"],
            ["device-notes", "device-search"],
        ]);
        expect(withheldPluginNames()).toEqual([]);
        expect(JSON.parse(localStorage.getItem(offHereKey)!)).toBe('["device-legacy","device-notes"]');
    });

    it.each(["this tab", "another tab"] as const)(
        "withholds a plugin reactivated by %s until the replacement guest finishes startup",
        async (tab) => {
            const { auxRequestRefusal, setPluginOffHere } = await import("./devicePlugins");
            const name = "reactivated-notes";
            settings.plugins = [plugin(name, { neededForAuxRequests: true })];
            await setPluginOffHere(name, true);
            const refusal = auxRequestRefusal();
            expect(refusal).toEqual(expect.stringContaining(name));

            const first = deferred<void>();
            const replacement = deferred<void>();
            mocks.loadV3Plugins.mockImplementationOnce(async () => {
                mocks.guestStartup = first.promise;
            });
            let reactivating: Promise<void> | undefined;
            if (tab === "this tab") reactivating = setPluginOffHere(name, false);
            else receiveOffHere([]);
            await settle();
            expect(loads().at(-1)).toEqual([name]);
            expect.soft(auxRequestRefusal()).toBe(refusal);

            settings.plugins[0].script = "replacement script";
            mocks.loadV3Plugins.mockImplementationOnce(async () => {
                mocks.guestStartup = replacement.promise;
            });
            await loadPlugins();
            first.resolve();
            await settle();
            expect.soft(auxRequestRefusal()).toBe(refusal);

            replacement.resolve();
            await reactivating;
            await settle();
            expect(auxRequestRefusal()).toBeNull();
        },
    );

    it("keeps withholding active while a sibling restarted guest is still starting after the named plugin finishes", async () => {
        const { auxRequestRefusal, loadPluginForNow, setPluginOffHere } = await import("./devicePlugins");
        const primary = "primary-plugin";
        const reactivated = "secondary-plugin";
        settings.plugins = [
            plugin(primary, { neededForAuxRequests: true }),
            plugin(reactivated, { neededForAuxRequests: true }),
        ];
        await setPluginOffHere(reactivated, true);
        const refusal = auxRequestRefusal();
        expect(refusal).toEqual(expect.stringContaining(reactivated));

        const primaryStartup = deferred<void>();
        const secondaryStartup = deferred<void>();
        mocks.loadV3Plugins.mockImplementationOnce(async () => {
            mocks.guestStartup = secondaryStartup.promise;
            mocks.guestsSettled = Promise.allSettled([primaryStartup.promise, secondaryStartup.promise]).then(
                () => undefined,
            );
        });
        const finishing = loadPluginForNow(reactivated);
        await settle();
        expect(loads().at(-1)).toEqual([primary, reactivated]);

        secondaryStartup.resolve();
        await settle();
        expect(auxRequestRefusal()).toBe(refusal);

        primaryStartup.resolve();
        await finishing;
        await settle();
        expect(auxRequestRefusal()).toBeNull();
    });

    it("applies another tab's off list at idle and skips it when the loadable list is unchanged", async () => {
        settings.plugins = [
            plugin("remote-notes"),
            plugin("remote-search"),
            plugin("remote-disabled", { enabled: false }),
        ];
        await loadPlugins();
        expect(loads()).toEqual([["remote-notes", "remote-search"]]);

        mocks.idle = false;
        receiveOffHere(["remote-notes"]);
        await settle();
        expect(loads()).toEqual([["remote-notes", "remote-search"]]);

        mocks.idle = true;
        workChanged();
        await settle();
        expect(loads()).toEqual([["remote-notes", "remote-search"], ["remote-search"]]);

        receiveOffHere(["remote-notes", "remote-disabled", "uninstalled"]);
        await settle();
        expect(loads()).toEqual([["remote-notes", "remote-search"], ["remote-search"]]);
    });

    it("notifies withheld listeners only when list or plugin record changes alter the withheld set", async () => {
        const { onWithheldChange, withheldPluginNames } = await import("./devicePlugins");
        settings.plugins = [plugin("watch-notes"), plugin("watch-search", { enabled: false })];
        flushSync();
        const listener = vi.fn(() => withheldPluginNames());
        const notifications = () => listener.mock.results.map(({ value }) => value);
        const unsubscribe = onWithheldChange(listener);
        try {
            receiveOffHere(["watch-notes", "watch-search"]);
            expect(notifications()).toEqual([["watch-notes"]]);

            settings.plugins[1].enabled = true;
            flushSync();
            expect(notifications()).toEqual([["watch-notes"], ["watch-notes", "watch-search"]]);

            settings.plugins = [settings.plugins[0], { ...settings.plugins[1], script: "updated script" }];
            flushSync();
            receiveOffHere(["watch-notes", "watch-search", "uninstalled"]);
            expect(notifications()).toEqual([["watch-notes"], ["watch-notes", "watch-search"]]);
        } finally {
            unsubscribe();
        }
    });
});

describe("reload outcomes on a fresh boot", () => {
    async function freshBoot(safe = false) {
        history.replaceState(null, "", safe ? "/?safe=plugins" : "/");
        const { beginSafeBoot } = await import("../safeBoot");
        beginSafeBoot();
        return import("./plugins.svelte");
    }

    afterEach(() => history.replaceState(null, "", "/"));

    it("answers pluginsOff immediately under safe boot without waiting for idle or loading", async () => {
        const plugins = await freshBoot(true);
        mocks.idle = false;
        const outcomes: string[] = [];
        void plugins.reloadPluginsWhenIdle().then((outcome) => outcomes.push(outcome));
        await settle();
        expect(outcomes).toEqual(["pluginsOff"]);
        expect(loads()).toEqual([]);
    });

    it.each(["applied", "failed", "pluginsOff"] as const)(
        "publishes the boot plugin load outcome %s",
        async (outcome) => {
            const plugins = await freshBoot(outcome === "pluginsOff");
            if (outcome !== "pluginsOff") {
                settings.plugins = [plugin("boot")];
            }
            const outcomes: string[] = [];
            void plugins.bootPluginLoadOutcome.then((result) => outcomes.push(result));
            await settle();
            expect(outcomes).toEqual([]);
            const gate = deferred<void>();
            mocks.loadV3Plugins.mockImplementationOnce(() => gate.promise);
            // A failed boot load is accounted for even though its caller handles the rejection.
            const boot = plugins.loadPluginsForBoot().catch(() => undefined);
            try {
                await settle();
                if (outcome !== "pluginsOff") {
                    expect(loads()).toEqual([["boot"]]);
                    expect(outcomes).toEqual([]);
                }
                if (outcome === "failed") gate.reject(new Error("boot loader failed"));
                else gate.resolve();
                await boot;
                await settle();
                expect(outcomes).toEqual([outcome]);
                if (outcome === "pluginsOff") expect(loads()).toEqual([]);
            } finally {
                gate.resolve();
                await boot;
            }
        },
    );
});
