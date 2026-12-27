import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RisuPlugin } from "../../../../shared/plugins";
import { deferred, FakeResourceServer } from "../../storage/tests/fakeResourceServer";
import { holdPermissionRequest } from "./tests/permissionRequests";

type CapturedApi = {
    requestPluginPermission: (permission: string) => Promise<boolean>;
    getDatabase: (includeOnly: string[], options: { chats: "summaries" }) => Promise<unknown>;
    setDatabaseLite: (db: object, options: object) => Promise<{ applied: boolean; conflicts: string[] }>;
    showContainer: () => void;
    hideContainer: () => void;
};

const { server, captured, confirm, restart } = vi.hoisted(() => ({
    restart: vi.fn(async () => "applied" as const),
    server: { current: null as Pick<FakeResourceServer, "fetch"> | null },
    captured: { api: null as CapturedApi | null },
    confirm: vi.fn(async () => true),
}));

vi.mock("../../storage/serverAuth", async () =>
    (await import("../../storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: (path: string, init?: RequestInit) => server.current!.fetch(path, init),
    }),
);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({ alertConfirm: confirm }),
);
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("../plugins.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../plugins.svelte")>()),
    reloadPluginsWhenIdle: restart,
}));
vi.mock("./factory", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./factory")>()),
    SandboxHost: class {
        constructor(api: CapturedApi) {
            captured.api = api;
        }
        run() {}
        terminate() {}
    },
}));

import { alertConfirm, alertConfirmWithChecklist, openAlertDialog } from "src/ts/alert";
import { language } from "src/lang";
import { installFlatDatabase } from "../../storage/tests/installFlatDatabase";
import { settings } from "../../storage/settingsViews.svelte";
import { setResourceEpoch } from "../../storage/resourceClient";
import { pluginPermissions } from "./permissionIdentity";
import { loadPluginPermissions, refreshPluginPermissions } from "./permissionStore";
import {
    executePluginV3,
    loadV3Plugins,
    removeOrphanPluginPermissionGrants,
    resetPluginPermissions,
    reviewPluginPermissions,
} from "./v3.svelte";

const hash = (script: string) => createHash("sha256").update(script, "utf8").digest("hex");
const permissions = ["fetchLogs", "db", "mainDom", "replacer", "provider", "sendChat", "inlay"];
const grantsFor = (script: string) =>
    Object.fromEntries(permissions.map((permission) => [`${hash(script)}_${permission}`, true]));
const timesFor = (name: string) =>
    Object.fromEntries(permissions.map((permission) => [`${name}_${permission}_lastGrantTime`, 100]));
const plugin = (name: string, script: string): RisuPlugin => ({
    name,
    script,
    version: "3.0",
    arguments: {},
    realArg: {},
    argMeta: {},
    customLink: [],
});

async function load(plugin: RisuPlugin): Promise<CapturedApi> {
    captured.api = null;
    await executePluginV3(plugin);
    expect(captured.api).not.toBeNull();
    return captured.api!;
}

let fake: FakeResourceServer;

beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-01T00:00:00Z"));
    confirm.mockReset().mockResolvedValue(true);
    restart.mockClear();
    fake = new FakeResourceServer();
    // Live updates compare real revision tokens, not the fake's default r1/r2 strings.
    fake.restore("00000000-0000-4000-8000-000000000002");
    let counter = 0;
    const set = fake.set.bind(fake);
    fake.set = (kind, id, data) => {
        set(kind, id, data);
        const revision = `${fake.epoch}:1:${++counter}`;
        fake.records.get(fake.key(kind, id))!.revision = revision;
        return revision;
    };
    server.current = fake;
    setResourceEpoch(fake.epoch);
    installFlatDatabase({ characters: [], plugins: [] });
    await loadPluginPermissions();
});

afterEach(async () => {
    await loadV3Plugins([]);
    document.body.replaceChildren();
    vi.clearAllTimers();
    vi.useRealTimers();
});

describe("permission revocation through the plugin API", () => {
    it("drops an expired database renewal when another tab resets during its write and asks again afterward", async () => {
        const loaded = plugin("foo", "renewing script");
        settings.plugins = [loaded];
        const api = await load(loaded);
        const grantKey = `${hash(loaded.script)}_db`;
        fake.set("pluginPermissions", "main", {
            grants: { [grantKey]: true },
            lastGrantTime: { foo_db_lastGrantTime: Date.now() - 4 * 24 * 60 * 60 * 1000 },
        });
        await loadPluginPermissions();
        const held = holdPermissionRequest(server, fake, "PUT");

        // getDatabase asks for periodic db consent beside the read; requestPluginPermission alone does not reconfirm it.
        expect(await api.getDatabase([], { chats: "summaries" })).not.toBeNull();
        await held.entered();
        const reset = { grants: {}, lastGrantTime: {}, resets: { foo: 1 } };
        // Tab B commits its reset while tab A's accepted renewal is still on the wire.
        fake.set("pluginPermissions", "main", reset);
        held.release();
        await vi.waitFor(() => expect(held.statuses).toEqual([409]));
        expect(fake.data("pluginPermissions", "main")).toEqual(reset);

        confirm.mockResolvedValue(false);
        await vi.waitFor(async () => expect(await api.getDatabase([], { chats: "summaries" })).toBeNull());
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(await api.requestPluginPermission("db")).toBe(false);
        await vi.waitFor(() =>
            expect(fake.data("pluginPermissions", "main")).toEqual({ ...reset, refused: { [grantKey]: true } }),
        );
    });

    it("rejects an open prompt after a live reset even when the plugin had no grants", async () => {
        const loaded = plugin("foo", "pending live script");
        settings.plugins = [loaded];
        const api = await load(loaded);
        const opened = deferred();
        const answer = deferred<boolean>();
        confirm.mockImplementationOnce(() => {
            opened.resolve();
            return answer.promise;
        });
        const requesting = api.requestPluginPermission("db");
        await opened.promise;

        const reset = { grants: {}, lastGrantTime: {}, resets: { foo: 1 } };
        const revision = fake.set("pluginPermissions", "main", reset);
        await refreshPluginPermissions(revision);
        answer.resolve(true);

        expect(await requesting).toBe(false);
        expect(fake.data("pluginPermissions", "main")).toEqual(reset);
        expect(fake.requests.filter(({ method }) => method === "PUT")).toEqual([]);
        confirm.mockResolvedValue(false);
        expect(await api.getDatabase([], { chats: "summaries" })).toBeNull();
        expect(confirm).toHaveBeenCalledTimes(2);
    });

    it("rejects an open prompt when the permission record and its reset count disappear", async () => {
        const loaded = plugin("foo", "script with a reset count");
        settings.plugins = [loaded];
        const revision = fake.set("pluginPermissions", "main", { grants: {}, lastGrantTime: {}, resets: { foo: 1 } });
        await refreshPluginPermissions(revision);
        const api = await load(loaded);
        const opened = deferred();
        const answer = deferred<boolean>();
        confirm.mockImplementationOnce(() => {
            opened.resolve();
            return answer.promise;
        });
        const requesting = api.requestPluginPermission("db");
        await opened.promise;

        fake.delete("pluginPermissions", "main");
        await refreshPluginPermissions(null);
        answer.resolve(true);

        expect(await requesting).toBe(false);
        expect(fake.requests.filter(({ method }) => method === "PUT")).toEqual([]);
    });

    it("keeps different permissions granted by concurrent tabs after a write conflict", async () => {
        const loaded = plugin("foo", "concurrent script");
        settings.plugins = [loaded];
        const api = await load(loaded);
        const held = holdPermissionRequest(server, fake, "PUT");
        const requesting = api.requestPluginPermission("fetchLogs");
        await held.entered(requesting);
        fake.set("pluginPermissions", "main", {
            grants: { [`${hash(loaded.script)}_sendChat`]: true },
            lastGrantTime: {},
        });
        held.release();

        expect(await requesting).toBe(true);
        expect(fake.data("pluginPermissions", "main")).toEqual({
            grants: {
                [`${hash(loaded.script)}_fetchLogs`]: true,
                [`${hash(loaded.script)}_sendChat`]: true,
            },
            lastGrantTime: {},
        });
        expect(held.statuses).toEqual([409, 200]);
        expect(await api.requestPluginPermission("sendChat")).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("persists every empty settings reset and allows consent begun after the reset", async () => {
        const loaded = plugin("foo", "empty reset script");
        settings.plugins = [loaded];
        const api = await load(loaded);

        await resetPluginPermissions(loaded.name, loaded.script);
        expect(fake.data("pluginPermissions", "main")).toEqual({
            grants: {},
            lastGrantTime: {},
            resets: { foo: 1 },
        });
        await resetPluginPermissions(loaded.name, loaded.script);
        expect(fake.data("pluginPermissions", "main")).toEqual({
            grants: {},
            lastGrantTime: {},
            resets: { foo: 2 },
        });

        expect(await api.requestPluginPermission("db")).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(fake.data("pluginPermissions", "main")).toEqual({
            grants: { [`${hash(loaded.script)}_db`]: true },
            lastGrantTime: { foo_db_lastGrantTime: Date.now() },
            resets: { foo: 2 },
        });
    });

    it("resets both settings and loaded scripts, preserves similarly named plugins, and asks again", async () => {
        const loaded = plugin("foo", "loaded script");
        settings.plugins = [loaded, plugin("foo_bar", "other script")];
        const api = await load(loaded);
        settings.plugins[0].script = "settings script";
        fake.set("pluginPermissions", "main", {
            grants: { ...grantsFor("loaded script"), ...grantsFor("settings script"), ...grantsFor("other script") },
            lastGrantTime: { ...timesFor("foo"), ...timesFor("foo_bar") },
        });
        await loadPluginPermissions();
        expect(await api.requestPluginPermission("fetchLogs")).toBe(true);
        expect(confirm).not.toHaveBeenCalled();

        await resetPluginPermissions("foo", settings.plugins[0].script);

        expect(fake.data("pluginPermissions", "main")).toEqual({
            grants: grantsFor("other script"),
            lastGrantTime: timesFor("foo_bar"),
            resets: { foo: 1 },
        });
        confirm.mockResolvedValue(false);
        expect(await api.requestPluginPermission("fetchLogs")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);

        // A reset also drops a denial held only in this page's answer cache.
        await resetPluginPermissions("foo", settings.plugins[0].script);
        confirm.mockResolvedValue(true);
        expect(await api.requestPluginPermission("fetchLogs")).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(fake.data("pluginPermissions", "main").grants).toEqual({
            ...grantsFor("other script"),
            [`${hash("loaded script")}_fetchLogs`]: true,
        });
    });

    it("rejects an open consent prompt after reset without recording its answer", async () => {
        const loaded = plugin("foo", "pending script");
        settings.plugins = [loaded];
        const api = await load(loaded);
        let markOpened!: () => void;
        let resolveAnswer!: (granted: boolean) => void;
        const opened = new Promise<void>((resolve) => (markOpened = resolve));
        const answer = new Promise<boolean>((resolve) => (resolveAnswer = resolve));
        confirm.mockImplementationOnce(() => {
            markOpened();
            return answer;
        });
        const requesting = api.requestPluginPermission("fetchLogs");
        await opened;

        await resetPluginPermissions(loaded.name, loaded.script);
        resolveAnswer(true);

        expect(await requesting).toBe(false);
        // Only the reset itself is written: its count, never the answered grant.
        expect(fake.data("pluginPermissions", "main")).toEqual({ grants: {}, lastGrantTime: {}, resets: { foo: 1 } });
        expect(fake.requests.filter(({ method }) => method === "PUT")).toHaveLength(1);
        confirm.mockResolvedValue(false);
        expect(await api.requestPluginPermission("fetchLogs")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(2);
    });

    it("asks again for a grant revoked by a live update while retaining other cached grants", async () => {
        const loaded = plugin("foo", "live script");
        settings.plugins = [loaded];
        const api = await load(loaded);
        expect(await api.requestPluginPermission("fetchLogs")).toBe(true);
        expect(await api.requestPluginPermission("sendChat")).toBe(true);
        expect(await api.requestPluginPermission("fetchLogs")).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(2);

        const revision = fake.set("pluginPermissions", "main", {
            grants: { [`${hash(loaded.script)}_sendChat`]: true },
            lastGrantTime: {},
        });
        await refreshPluginPermissions(revision);

        confirm.mockResolvedValue(false);
        expect(await api.requestPluginPermission("sendChat")).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(await api.requestPluginPermission("fetchLogs")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(3);
        await vi.waitFor(() =>
            expect(fake.data("pluginPermissions", "main")).toEqual({
                grants: { [`${hash(loaded.script)}_sendChat`]: true },
                lastGrantTime: {},
                refused: { [`${hash(loaded.script)}_fetchLogs`]: true },
            }),
        );
    });

    it("removes orphan grants and times while keeping installed and still-loaded scripts and names", async () => {
        const loaded = plugin("foo", "old script");
        const retiring = plugin("retiring", "retiring script");
        await load(loaded);
        await load(retiring);
        settings.plugins = [plugin("foo", "new script"), { ...plugin("disabled", "disabled script"), enabled: false }];
        const keptGrants = {
            ...grantsFor("old script"),
            ...grantsFor("new script"),
            ...grantsFor("retiring script"),
            ...grantsFor("disabled script"),
        };
        const keptTimes = { ...timesFor("foo"), ...timesFor("retiring"), ...timesFor("disabled") };
        fake.set("pluginPermissions", "main", {
            grants: { ...keptGrants, ...grantsFor("orphan script") },
            lastGrantTime: { ...keptTimes, ...timesFor("foo_bar") },
        });

        await removeOrphanPluginPermissionGrants();

        expect(fake.data("pluginPermissions", "main")).toEqual({ grants: keptGrants, lastGrantTime: keptTimes });
    });
});

describe("a No to a permission question", () => {
    const saved = () => fake.data("pluginPermissions", "main");
    const dbKey = (script: string) => `${hash(script)}_db`;

    it("stays across a reload of the plugin and is not asked on a page that reads the saved answer", async () => {
        const loaded = plugin("foo", "refused script");
        settings.plugins = [loaded];
        confirm.mockResolvedValue(false);
        expect(await (await load(loaded)).requestPluginPermission("db")).toBe(false);
        await loadV3Plugins([]);
        expect(await (await load(loaded)).getDatabase([], { chats: "summaries" })).toBeNull();
        expect(confirm).toHaveBeenCalledTimes(1);
        await vi.waitFor(() =>
            expect(saved()).toEqual({ grants: {}, lastGrantTime: {}, refused: { [dbKey("refused script")]: true } }),
        );

        // This page never asked for this script: the answer comes from another page or device.
        const other = plugin("bar", "refused elsewhere");
        fake.set("pluginPermissions", "main", { ...saved(), refused: { [dbKey("refused elsewhere")]: true } });
        await loadPluginPermissions();
        expect(await (await load(other)).requestPluginPermission("db")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("ends when the script changes, after a reset, and when the permission list is saved unchanged", async () => {
        const loaded = plugin("foo", "first version");
        settings.plugins = [loaded];
        confirm.mockResolvedValue(false);
        expect(await (await load(loaded)).requestPluginPermission("db")).toBe(false);
        await loadV3Plugins([]);
        const updated = plugin("foo", "second version");
        const api = await load(updated);
        expect(await api.requestPluginPermission("db")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(2);

        await resetPluginPermissions(updated.name, updated.script);
        expect(await api.requestPluginPermission("db")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(3);
        await vi.waitFor(() => expect(saved().refused).toHaveProperty(dbKey("second version")));

        const checklist = vi.mocked(alertConfirmWithChecklist).mockResolvedValueOnce({ confirmed: true, checked: [] });
        expect(await reviewPluginPermissions(updated)).toBe(true);
        expect(checklist.mock.lastCall![1].find(({ id }) => id === "db")).toEqual({
            id: "db",
            label: `${language.pluginPermissionNames.db} ${language.pluginPermissionRefused}`,
            checked: false,
        });
        expect(checklist.mock.lastCall![1].find(({ id }) => id === "inlay")!.label).toBe(
            language.pluginPermissionNames.inlay,
        );
        confirm.mockResolvedValue(true);
        expect(await api.requestPluginPermission("db")).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(4);
    });

    it("counts for this page load only when the question was closed with Escape", async () => {
        const loaded = plugin("foo", "dismissed script");
        settings.plugins = [loaded];
        vi.mocked(openAlertDialog).mockImplementationOnce((open) => ({
            value: open(),
            dialog: { cancel: vi.fn(), closed: Promise.resolve("") },
        }));
        confirm.mockResolvedValue(false);
        expect(await (await load(loaded)).requestPluginPermission("db")).toBe(false);
        // The plugin cannot bring the question back by having itself loaded again.
        await loadV3Plugins([]);
        expect(await (await load(loaded)).requestPluginPermission("db")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
        // Nothing saved: another page load, or another device, asks.
        expect(fake.requests.filter(({ method }) => method === "PUT")).toEqual([]);
    });

    it("takes back a Yes that was asked for again after three days", async () => {
        const loaded = plugin("foo", "expired script");
        settings.plugins = [loaded];
        fake.set("pluginPermissions", "main", {
            grants: { [dbKey("expired script")]: true },
            lastGrantTime: { foo_db_lastGrantTime: Date.now() - 4 * 24 * 60 * 60 * 1000 },
        });
        await loadPluginPermissions();
        const api = await load(loaded);
        confirm.mockResolvedValue(false);
        await api.getDatabase([], { chats: "summaries" });
        await vi.waitFor(() =>
            expect(saved()).toEqual({ grants: {}, lastGrantTime: {}, refused: { [dbKey("expired script")]: true } }),
        );
        expect(await api.getDatabase([], { chats: "summaries" })).toBeNull();
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("says under the question that a No is kept, and where to change it", async () => {
        const loaded = plugin("foo", "noted script");
        settings.plugins = [loaded];
        await (await load(loaded)).requestPluginPermission("db");
        expect(vi.mocked(alertConfirm)).toHaveBeenCalledExactlyOnceWith(
            language.getFullDatabaseConsent.replace("{}", "foo"),
            language.pluginConsentNote.replace("{place}", "Settings → Plugin → Permissions"),
        );
        expect(language.pluginConsentNote).toContain("{place}");
    });
});

describe("the servers in the permission list", () => {
    const servers = (script: string, ...hosts: string[]) =>
        Object.fromEntries(hosts.map((host) => [`${hash(script)}_fetch_${host}`, true as const]));
    const saved = () => fake.data("pluginPermissions", "main");
    /** Answers the next list with these rows checked. */
    const check = (...checked: string[]) =>
        vi.mocked(alertConfirmWithChecklist).mockResolvedValueOnce({ confirmed: true, checked });
    const rows = () =>
        vi
            .mocked(alertConfirmWithChecklist)
            .mock.lastCall![1].slice(pluginPermissions.length)
            .map(({ label, checked }) => [label, checked]);
    const row = (host: string) => language.pluginServerPermissionName.replace("{host}", host);

    beforeEach(async () => {
        fake.set("pluginPermissions", "main", {
            grants: { ...servers("first", "a.example.com", "b.example.com"), ...servers("other", "x.example.com") },
            lastGrantTime: {},
            refused: servers("first", "c.example.com"),
        });
        await loadPluginPermissions();
    });

    it("are checked when allowed and unchecked after a No, and an unchecked one is asked about again", async () => {
        const loaded = plugin("foo", "first");
        settings.plugins = [loaded];
        await load(loaded);
        check("fetch_a.example.com");
        expect(await reviewPluginPermissions(loaded)).toBe(true);
        expect(rows()).toEqual([
            [row("a.example.com"), true],
            [row("b.example.com"), true],
            [`${row("c.example.com")} ${language.pluginPermissionRefused}`, false],
        ]);
        expect(saved().grants).toEqual({ ...servers("first", "a.example.com"), ...servers("other", "x.example.com") });
        expect(saved().refused ?? {}).toEqual({});

        // The list as it is saved now changes nothing.
        check("fetch_a.example.com");
        expect(await reviewPluginPermissions(loaded)).toBe(false);
        expect(rows()).toEqual([[row("a.example.com"), true]]);
    });

    it("carry over to an update when they were allowed", async () => {
        const updated = plugin("foo", "second");
        check("fetch_b.example.com");
        expect(await reviewPluginPermissions(updated, { previousScript: "first" })).toBe(true);
        expect(rows()).toEqual([
            [row("a.example.com"), true],
            [row("b.example.com"), true],
        ]);
        expect(vi.mocked(alertConfirmWithChecklist).mock.lastCall![0]).toContain(language.pluginPermissionsCarriedOver);
        expect(saved().grants).toMatchObject(servers("second", "b.example.com"));
        expect(saved().grants).not.toHaveProperty([`${hash("second")}_fetch_a.example.com`]);
    });
});

it("a No to the list at an install takes back older answers about the script, since it says that the plugin asks", async () => {
    const old = (script: string) => ({ [`${hash(script)}_db`]: true as const });
    const record = { grants: { ...old("v2"), ...old("other") }, lastGrantTime: {}, refused: old("v3") };
    fake.set("pluginPermissions", "main", record);
    await loadPluginPermissions();
    const saved = () => fake.data("pluginPermissions", "main");
    vi.mocked(alertConfirmWithChecklist).mockResolvedValue({ confirmed: false, checked: [] });
    // The list of an installed plugin and the same script once more: a No changes nothing.
    expect(await reviewPluginPermissions(plugin("foo", "v2"))).toBe(false);
    expect(await reviewPluginPermissions(plugin("foo", "v2"), { installing: true, previousScript: "v2" })).toBe(false);
    expect(saved()).toEqual(record);

    // An update, and a plugin that was removed before. A script without older answers writes nothing.
    expect(await reviewPluginPermissions(plugin("foo", "v2"), { installing: true, previousScript: "v1" })).toBe(false);
    expect(await reviewPluginPermissions(plugin("foo", "v3"), { installing: true })).toBe(false);
    expect(await reviewPluginPermissions(plugin("foo", "v4"), { installing: true })).toBe(false);
    // The count of resets makes the other pages forget their answers.
    expect(saved()).toEqual({ grants: old("other"), lastGrantTime: {}, refused: {}, resets: { foo: 2 } });
});

describe("an answer given on another device", () => {
    const script = "asked on two devices";
    const key = `${hash(script)}_db`;
    /** Another device saves this record; a live update brings it here. */
    async function savedElsewhere(data: Record<string, unknown>) {
        const revision = fake.set("pluginPermissions", "main", { grants: {}, lastGrantTime: {}, ...data });
        await refreshPluginPermissions(revision);
    }
    /** Leaves this page's next question open; returns its dialog's cancel. */
    function leaveQuestionOpen() {
        const cancel = vi.fn();
        const never = new Promise<never>(() => {});
        vi.mocked(openAlertDialog).mockImplementationOnce((open) => {
            open();
            return { value: never, dialog: { cancel, closed: never } };
        });
        return cancel;
    }
    /** A host nobody sits at closes every dialog with Escape. */
    function closeNextQuestion() {
        vi.mocked(openAlertDialog).mockImplementationOnce((open) => ({
            value: open(),
            dialog: { cancel: vi.fn(), closed: Promise.resolve("") },
        }));
        confirm.mockResolvedValue(false);
    }
    const writes = () => fake.requests.filter(({ method }) => method === "PUT");

    it.each([
        ["Yes", { grants: { [key]: true } }, true],
        ["No", { refused: { [key]: true } }, false],
    ] as const)("closes the open question here with that %s, and writes nothing", async (_answer, record, allowed) => {
        const api = await load(plugin("foo", script));
        const cancel = leaveQuestionOpen();
        const answered = vi.fn();
        void api.requestPluginPermission("db").then(answered);
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        await savedElsewhere(record);
        await vi.waitFor(() => expect(answered).toHaveBeenCalledExactlyOnceWith(allowed));
        expect(cancel).toHaveBeenCalledOnce();
        expect(await api.requestPluginPermission("db")).toBe(allowed);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(writes()).toEqual([]);
        expect(restart).not.toHaveBeenCalled();
    });

    it("closes the question about a saved Yes that was renewed there", async () => {
        await savedElsewhere({ grants: { [key]: true }, lastGrantTime: { foo_db_lastGrantTime: 1 } });
        const api = await load(plugin("foo", script));
        const cancel = leaveQuestionOpen();
        expect(await api.getDatabase([], { chats: "summaries" })).not.toBeNull();
        expect(confirm).toHaveBeenCalledTimes(1);
        await savedElsewhere({ grants: { [key]: true }, lastGrantTime: { foo_db_lastGrantTime: Date.now() } });
        expect(cancel).toHaveBeenCalledOnce();
        expect(await api.getDatabase([], { chats: "summaries" })).not.toBeNull();
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(writes()).toEqual([]);
        expect(restart).not.toHaveBeenCalled();
    });

    it("closes a question about a change in a save with a No, which later saves and starts keep", async () => {
        const grants = { grants: { [`${key}Write`]: true }, lastGrantTime: { foo_dbWrite_lastGrantTime: Date.now() } };
        await savedElsewhere(grants);
        const change = "character c.gptSoVitsConfig";
        const save = (api: CapturedApi, chaId = "c") => {
            const voice = { chaId, type: "character", name: "C", gptSoVitsConfig: { url: "https://voice.test" } };
            return api.setDatabaseLite({ characters: [voice] }, {});
        };
        const cancel = leaveQuestionOpen();
        const saving = save(await load(plugin("foo", script)));
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        await savedElsewhere({ ...grants, refused: { [`${hash(script)}_${change}`]: true } });
        expect(await saving).toEqual({ applied: true, conflicts: [`${change}: needs the user's agreement`] });
        expect(cancel).toHaveBeenCalledOnce();
        expect(writes()).toEqual([]);

        await loadV3Plugins([]);
        installFlatDatabase({ characters: [], plugins: [] });
        const api = await load(plugin("foo", script));
        expect((await save(api)).conflicts).toEqual([`${change}: needs the user's agreement`]);
        expect(confirm).toHaveBeenCalledTimes(1);

        // A No given here is kept the same way.
        confirm.mockResolvedValue(false);
        await save(api, "d");
        await vi.waitFor(() =>
            expect(fake.data("pluginPermissions", "main")).toMatchObject({
                refused: {
                    [`${hash(script)}_${change}`]: true,
                    [`${hash(script)}_character d.gptSoVitsConfig`]: true,
                },
            }),
        );
    });

    it("counts here at once and restarts the plugins when this page had answered otherwise", async () => {
        const api = await load(plugin("foo", script));
        closeNextQuestion();
        expect(await api.requestPluginPermission("db")).toBe(false);
        await savedElsewhere({ grants: { [key]: true } });
        expect(restart).toHaveBeenCalledTimes(1);
        expect(await api.requestPluginPermission("db")).toBe(true);
        await savedElsewhere({ refused: { [key]: true } });
        expect(restart).toHaveBeenCalledTimes(2);
        expect(await api.requestPluginPermission("db")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(writes()).toEqual([]);
    });

    it("keeps a plugin's open window until it is closed after a Yes, but not after a No", async () => {
        const api = await load(plugin("foo", script));
        const { showContainer, hideContainer } = await load(plugin("with window", "another script"));
        closeNextQuestion();
        expect(await api.requestPluginPermission("db")).toBe(false);
        showContainer();
        await savedElsewhere({ grants: { [key]: true } });
        expect(await api.requestPluginPermission("db")).toBe(true);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(restart).not.toHaveBeenCalled();
        hideContainer();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(restart).toHaveBeenCalledTimes(1);

        showContainer();
        await savedElsewhere({ refused: { [key]: true } });
        expect(restart).toHaveBeenCalledTimes(2);
    });
});
