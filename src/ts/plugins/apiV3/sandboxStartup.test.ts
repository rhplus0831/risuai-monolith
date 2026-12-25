import { afterEach, beforeEach, describe, expect, it, type MockInstance, onTestFinished, vi } from "vitest";
import { FakeResourceServer } from "src/ts/storage/tests/fakeResourceServer";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import * as client from "src/ts/storage/resourceClient";
import { additionalSettingsMenu } from "src/ts/stores.svelte";
import { language } from "src/lang";
import * as alerts from "src/ts/alert";
import { loadPluginsForBoot } from "../plugins.svelte";
import { SandboxHost } from "./factory";
import { loadPluginPermissions, seedPluginPermissions } from "./permissionStore";
import { codeServerPolicy, fileServerPolicy } from "./pluginFramePolicy";
import {
    disposeChatInstance,
    executePluginV3,
    getV3PluginInstance,
    loadV3Plugins,
    startChatInstance,
} from "./v3.svelte";

const { alertConfirm } = alerts;
const fake = vi.hoisted(() => ({ server: null as FakeResourceServer | null }));

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: (path, init) => fake.server!.fetch(path, init),
    }),
);

// `SandboxHost.startup` (safe boot, `plugin-sandbox.md`): how the guest's start ended. `ready` on
// `SCRIPT_SETTLED`, `failed` on `SCRIPT_SETTLED` with `failed: true` (the script threw or never ran),
// `stopped` when terminated before either; the first answer stays. A started guest with open work is
// still `ready`, and a failed one is still idle. The guest is simulated: its messages arrive as window
// messages from the iframe's window.

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => (resolve = res));
    return { promise, resolve };
}

let guestWindow: { postMessage: (data: any, origin: string, ports?: MessagePort[]) => void };
let posted: unknown[];
let host: SandboxHost;
let srcdoc: MockInstance<(html: string) => void>;
const api: Record<string, (...args: any[]) => unknown> = {};

const send = (data: unknown) => {
    window.dispatchEvent(new MessageEvent("message", { data, source: guestWindow as unknown as Window }));
};
/** Whether `promise` is still pending after the queued microtasks ran. */
const pending = (promise: Promise<unknown>) =>
    Promise.race([promise.then(() => false), new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 0))]);

beforeEach(() => {
    posted = [];
    guestWindow = {
        postMessage(data) {
            posted.push(data);
        },
    };
    vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockImplementation(() => guestWindow as any);
    srcdoc = vi.spyOn(HTMLIFrameElement.prototype, "srcdoc", "set").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const key of Object.keys(api)) delete api[key];
    host = new SandboxHost(api);
    host.run(document.createElement("iframe"), "");
});

afterEach(() => {
    host.terminate();
    vi.restoreAllMocks();
});

describe("SandboxHost.startup", () => {
    it("is pending until the guest reports, then ready", async () => {
        expect(await pending(host.startup)).toBe(true);
        send({ type: "SCRIPT_SETTLED" });
        await expect(host.startup).resolves.toBe("ready");
        expect(host.isIdle()).toBe(true);
    });

    it("is failed when the guest reports a failed start, which still settles the script for idleness", async () => {
        send({ type: "SCRIPT_SETTLED", failed: true });
        await expect(host.startup).resolves.toBe("failed");
        expect(host.isIdle()).toBe(true);
    });

    it("is stopped when terminated before the guest reported", async () => {
        host.terminate();
        await expect(host.startup).resolves.toBe("stopped");
    });

    it("keeps the guest's answer once given: ready survives a later terminate, failed a later settle", async () => {
        send({ type: "SCRIPT_SETTLED" });
        host.terminate();
        await expect(host.startup).resolves.toBe("ready");

        const failed = new SandboxHost(api);
        failed.run(document.createElement("iframe"), "");
        send({ type: "SCRIPT_SETTLED", failed: true });
        send({ type: "SCRIPT_SETTLED" });
        await expect(failed.startup).resolves.toBe("failed");
        failed.terminate();
    });

    it("is ready for a started guest whose host call is still open (not idle)", async () => {
        const headers = deferred<string>();
        api.nativeFetch = () => headers.promise;
        send({ type: "CALL_ROOT", reqId: "fetch", method: "nativeFetch", args: ["https://example.test/"] });
        send({ type: "SCRIPT_SETTLED" });
        expect(host.isIdle()).toBe(false);
        await expect(host.startup).resolves.toBe("ready");
        headers.resolve("answer");
        await vi.waitFor(() => expect(posted.at(-1)).toMatchObject({ type: "RESPONSE", reqId: "fetch" }));
    });
});

describe("a plugin whose start asks for a permission", () => {
    // A page keeps its answers per plugin name.
    let starts = 0;
    const plugin = () => ({
        name: `asks-at-start-${++starts}`,
        script: "",
        version: "3.0" as const,
        arguments: {},
        realArg: {},
        argMeta: {},
        customLink: [],
    });
    let answer!: (allowed: boolean) => void;

    /** Starts the plugin, whose script reads the database and has not reported its end; its question is open. */
    async function startReading() {
        const asking = plugin();
        await executePluginV3(asking);
        send({ type: "CALL_ROOT", reqId: "read", method: "getDatabase", args: [[]] });
        await vi.waitFor(() => expect(alertConfirm).toHaveBeenCalledTimes(1));
        return getV3PluginInstance(asking.name)!.host;
    }

    beforeEach(() => {
        host.terminate();
        installFlatDatabaseWithChats({ characters: [] });
        vi.mocked(alertConfirm)
            .mockReset()
            .mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    });

    afterEach(async () => {
        await loadV3Plugins([]);
        seedPluginPermissions(undefined);
    });

    it("counts as started while it waits for the answer, and stays busy", async () => {
        const asking = await startReading();
        expect(await pending(asking.startup)).toBe(false);
        await expect(asking.startup).resolves.toBe("ready");
        expect(asking.isIdle()).toBe(false);
        expect(asking.isStarting()).toBe(true);
        answer(false);
        await vi.waitFor(() => expect(posted.at(-1)).toMatchObject({ type: "RESPONSE", reqId: "read", result: null }));
        send({ type: "SCRIPT_SETTLED" });
        expect(asking.isStarting()).toBe(false);
    });

    it("reports its own end when the question is about a saved Yes and holds nothing", async () => {
        // The SHA-256 of the empty script; without a time the Yes is due.
        const grant = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855_db";
        seedPluginPermissions({ revision: "r", data: { grants: { [grant]: true }, lastGrantTime: {} } } as any);
        const reading = await startReading();
        await vi.waitFor(() => expect(posted.at(-1)).toMatchObject({ type: "RESPONSE", reqId: "read" }));
        expect(await pending(reading.startup)).toBe(true);
        send({ type: "SCRIPT_SETTLED", failed: true });
        await expect(reading.startup).resolves.toBe("failed");
    });
});

describe("a plugin whose start imports code from another server", () => {
    // The SHA-256 of the empty script.
    const grant = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855_fetch_cdn.example.com";
    let starts = 0;
    let name: string;
    const saved = () => fake.server!.get("pluginPermissions", "main")!.data;

    /**
     * The app starts with the plugin, whose import the frame's policy refuses, and which fails with it. A page keeps its
     * answers per plugin name, so under a new name it knows the saved ones alone, as after a reload.
     */
    async function boot() {
        name = `imports-at-start-${++starts}`;
        const plugin = { name, script: "", version: "3.0", enabled: true, arguments: {}, realArg: {}, argMeta: {} };
        installFlatDatabaseWithChats({ characters: [], plugins: [plugin] });
        const { guestsStarted } = await loadPluginsForBoot();
        send({ type: "FILE_REFUSED", origin: "https://cdn.example.com", code: true });
        send({ type: "SCRIPT_SETTLED", failed: true });
        // Too many failed boots in a row turn all plugins off.
        await expect(guestsStarted).resolves.toBe(true);
    }

    beforeEach(async () => {
        host.terminate();
        fake.server = new FakeResourceServer();
        client.setResourceEpoch(fake.server.epoch);
        fake.server.set("pluginPermissions", "main", { grants: {}, lastGrantTime: {} });
        await loadPluginPermissions();
        vi.mocked(alertConfirm).mockReset().mockResolvedValue(true);
        vi.mocked(alerts.alertError).mockClear();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        onTestFinished(async () => {
            vi.useRealTimers();
            await loadV3Plugins([]);
            seedPluginPermissions(undefined);
        });
    });

    it("fails, asks for the server, and runs after a Yes", async () => {
        await boot();
        const failed = getV3PluginInstance(name)!;
        await vi.waitFor(() =>
            expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(
                language.pluginFetchConsent(name, "cdn.example.com"),
                expect.anything(),
            ),
        );
        expect(alerts.alertError).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(saved()).toMatchObject({ grants: { [grant]: true } }));

        await vi.waitFor(async () => {
            await vi.advanceTimersByTimeAsync(3_000);
            expect(getV3PluginInstance(name)?.fileServers).toEqual(["cdn.example.com"]);
        });
        const restarted = getV3PluginInstance(name)!;
        expect(restarted).not.toBe(failed);
        send({ type: "SCRIPT_SETTLED" });
        await expect(restarted.host.startup).resolves.toBe("ready");
        expect(alertConfirm).toHaveBeenCalledTimes(1);
    });

    it("fails quietly after a No, at this start and at later ones", async () => {
        vi.mocked(alertConfirm).mockResolvedValue(false);
        await boot();
        await vi.waitFor(() => expect(saved()).toMatchObject({ refused: { [grant]: true } }));
        await vi.advanceTimersByTimeAsync(60_000);
        await boot();
        expect(alertConfirm).toHaveBeenCalledTimes(1);
        expect(alerts.alertError).not.toHaveBeenCalled();
    });
});

it("allows modals only in the main instance's sandbox", async () => {
    const name = "sandbox-modals";
    const ref = { chaId: "c", chatId: "chat" };
    installFlatDatabaseWithChats({
        characters: [{ chaId: ref.chaId, name: "C", type: "character", chats: [{ id: ref.chatId, message: [] }] }],
    });
    await executePluginV3({
        name,
        script: "",
        version: "3.0",
        arguments: {},
        realArg: {},
        argMeta: {},
        customLink: [],
    });
    const mainFrame = document.body.querySelector("iframe")!;
    const chat = startChatInstance(getV3PluginInstance(name)!, ref);
    try {
        expect([...mainFrame.sandbox].sort()).toEqual(["allow-downloads", "allow-modals", "allow-scripts"]);
        expect([...chat.iframe.sandbox].sort()).toEqual(["allow-downloads", "allow-scripts"]);
    } finally {
        await disposeChatInstance(chat);
        await loadV3Plugins([]);
    }
});

it("limits the files of every frame to the servers allowed for the script", async () => {
    const ref = { chaId: "c", chatId: "chat" };
    installFlatDatabaseWithChats({
        characters: [{ chaId: ref.chaId, name: "C", type: "character", chats: [{ id: ref.chatId, message: [] }] }],
    });
    // The SHA-256 of the empty script.
    const grant = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855_fetch_cdn.example.com";
    seedPluginPermissions({ revision: "r", data: { grants: { [grant]: true }, lastGrantTime: {} } } as any);
    const name = "sandbox-files";
    await executePluginV3({
        name,
        script: "",
        version: "3.0",
        arguments: {},
        realArg: {},
        argMeta: {},
        customLink: [],
    });
    const mainFrame = document.body.querySelector("iframe")!;
    const chat = startChatInstance(getV3PluginInstance(name)!, ref);
    try {
        for (const frame of [mainFrame, chat.iframe]) {
            const policy = frame.getAttribute("csp")!;
            expect(policy).toContain(fileServerPolicy(["cdn.example.com"]));
            expect(policy).toContain("default-src 'none'; ");
            expect(policy).not.toMatch(/ \*[ ;]/);
        }
        const sources = srcdoc.mock.calls.slice(-2).map(([html]) => new DOMParser().parseFromString(html, "text/html"));
        for (const source of sources) {
            const [first, second, ...more] = source.head.querySelectorAll<HTMLMetaElement>("meta[http-equiv]");
            expect(first.content).toContain(fileServerPolicy(["cdn.example.com"]));
            // Both must allow a script. The second knows no nonce, which a browser lends to every import.
            expect(second.content).toBe(codeServerPolicy(["cdn.example.com"]));
            expect(more).toEqual([]);
        }
    } finally {
        await disposeChatInstance(chat);
        await loadV3Plugins([]);
        seedPluginPermissions(undefined);
    }
});

it("ends the whole plugin when one of its frames opens another page, and says so", async () => {
    const name = "frame-replacer";
    const ref = { chaId: "c", chatId: "chat" };
    const plugin = {
        name,
        script: "",
        version: "3.0" as const,
        arguments: {},
        realArg: {},
        argMeta: {},
        customLink: [],
    };
    installFlatDatabaseWithChats({
        characters: [{ chaId: ref.chaId, name: "C", type: "character", chats: [{ id: ref.chatId, message: [] }] }],
    });
    host.terminate();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    /** The load event of a sandboxed document, which the app cannot read. */
    const documentLoads = (frame: HTMLIFrameElement) => {
        const unreadable = vi.spyOn(frame, "contentDocument", "get").mockReturnValue(null);
        frame.dispatchEvent(new Event("load"));
        unreadable.mockRestore();
    };
    const frames = () => [...document.body.querySelectorAll("iframe")];
    try {
        for (const replaced of ["main", "chat"] as const) {
            await executePluginV3(plugin);
            const [mainFrame] = frames();
            documentLoads(mainFrame);
            send({
                type: "CALL_ROOT",
                reqId: "menu",
                method: "registerSetting",
                args: ["Probe", { __type: "CALLBACK_REF", id: "cb", sendCount: 1 }],
            });
            send({ type: "SCRIPT_SETTLED" });
            const chat = startChatInstance(getV3PluginInstance(name)!, ref);
            documentLoads(chat.iframe);
            expect(additionalSettingsMenu.map((item) => item.name)).toEqual(["Probe"]);
            expect(warn).not.toHaveBeenCalled();

            documentLoads(replaced === "main" ? mainFrame : chat.iframe);
            expect(getV3PluginInstance(name)?.name).toBeUndefined();
            // What the plugin registered goes with it, so no later send or click calls into the closed frame.
            expect(additionalSettingsMenu).toEqual([]);
            expect(warn).toHaveBeenCalledExactlyOnceWith(
                expect.stringMatching(/^\[RisuAI Plugin: frame-replacer\] .*ended/),
            );
            await disposeChatInstance(chat);
            // The main instance's unload ends in the microtasks after its chat instances are gone.
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(frames()).toEqual([]);
            warn.mockClear();
        }
    } finally {
        await loadV3Plugins([]);
    }
});
