import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { language } from "src/lang";
import { FakeResourceServer } from "src/ts/storage/tests/fakeResourceServer";
import * as client from "src/ts/storage/resourceClient";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";

type CapturedApi = {
    addRisuReplacer: (name: string, func: () => unknown) => Promise<void>;
    risuFetch: (url: string, options?: Record<string, unknown>) => Promise<unknown>;
    nativeFetch: (url: string, options?: RequestInit) => Promise<Response>;
    showContainer: () => void;
    hideContainer: () => void;
    setChatPanel: (content: string | null, options?: { id?: string }) => unknown;
    registerSetting: (name: string, callback: () => void, icon: string, iconType: MenuDef["iconType"]) => unknown;
    registerButton: (button: Pick<MenuDef, "name" | "icon" | "iconType">, callback: () => void) => unknown;
};

/** A frame as the host makes it: the servers its files may come from, and the report of a refused file. */
type Frame = { servers: readonly string[]; refuse: (origin: unknown) => void };

const { server, captured, frames, confirm, cancels, restart } = vi.hoisted(() => ({
    server: { current: null as FakeResourceServer | null },
    captured: { api: null as CapturedApi | null },
    frames: [] as Frame[],
    confirm: vi.fn(async (_msg: string) => true),
    cancels: [] as ReturnType<typeof vi.fn>[],
    restart: vi.fn(async () => "applied" as const),
}));

vi.mock("./factory", () => ({
    hostCallSignal: () => undefined,
    SandboxHost: class {
        startup = Promise.resolve("ready");
        refuse: Frame["refuse"] = () => {};
        constructor(
            api: CapturedApi,
            readonly servers: readonly string[],
        ) {
            captured.api = api;
            frames.push(this);
        }
        onFileRefused(listener: Frame["refuse"]) {
            this.refuse = listener;
        }
        run() {}
        dispose() {}
        terminate() {}
    },
}));

vi.mock("../plugins.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../plugins.svelte")>()),
    reloadPluginsWhenIdle: restart,
}));

vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: (path, init) => server.current!.fetch(path, init),
    }),
);

vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        globalFetch: vi.fn(async () => ({ ok: true, data: { ok: true }, headers: {}, status: 200 })),
        fetchNative: vi.fn(async () => new Response("ok", { status: 200 })),
    }),
);

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        // The question alone: the note under it is the same for all of them.
        alertConfirm: (msg) => confirm(msg),
        openAlertDialog: vi.fn((open: () => unknown) => {
            const cancel = vi.fn();
            cancels.push(cancel);
            return { value: open(), dialog: { cancel, closed: Promise.resolve() } };
        }) as unknown as typeof import("src/ts/alert").openAlertDialog,
    }),
);

vi.mock("src/ts/parser/parser.svelte", () => ({
    hasher: vi.fn(async (bytes: Uint8Array) => `h(${new TextDecoder().decode(bytes)})`),
    risuChatParser: (s: string) => s,
    risuChatParserScoped: (s: string) => s,
    risuUnescape: (s: string) => s,
}));

vi.mock("src/ts/process/modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: () => [],
    getModuleMcps: () => [],
}));

import { alertToast } from "src/ts/alert";
import { fetchNative, globalFetch } from "src/ts/globalApi.svelte";
import { hasher } from "src/ts/parser/parser.svelte";
import {
    additionalFloatingActionButtons,
    additionalSettingsMenu,
    chatPanelStore,
    type MenuDef,
} from "src/ts/stores.svelte";
import { pluginHooks } from "../pluginHooks";
import { loadPluginPermissions, setAllowPluginPrivateNetwork } from "./permissionStore";
import {
    disposeChatInstance,
    executePluginV3,
    getV3PluginInstance,
    loadV3Plugins,
    resetPluginPermissions,
    startChatInstance,
} from "./v3.svelte";

let fake: FakeResourceServer;
let counter = 0;

async function startPlugin(script = "fetch-script-a") {
    captured.api = null;
    const plugin = { name: `fetch-plugin-${++counter}`, version: "3.0" as const, script };
    installFlatDatabase({ characters: [], plugins: [plugin] });
    await executePluginV3(plugin as any);
    expect(captured.api).not.toBeNull();
    return { api: captured.api!, plugin };
}

beforeEach(async () => {
    fake = new FakeResourceServer();
    server.current = fake;
    client.setResourceEpoch(fake.epoch);
    await loadPluginPermissions();
    confirm.mockReset().mockResolvedValue(true);
    cancels.length = 0;
    frames.length = 0;
    restart.mockClear();
    vi.mocked(globalFetch).mockClear();
    vi.mocked(fetchNative).mockClear();
    vi.spyOn(location, "href", "get").mockReturnValue("https://app.example.test/plugins");
});

afterEach(async () => {
    await loadV3Plugins([]);
    vi.restoreAllMocks();
});

describe.each(["risuFetch", "nativeFetch"] as const)("plugin %s destination & per-host security", (method) => {
    const invoke = (api: CapturedApi, url: string, options?: Record<string, unknown>) =>
        Promise.resolve().then(() => api[method](url, options as any));

    it("blocks restricted local, private, metadata, and non-HTTP URLs without prompting when private-network access is off", async () => {
        const { api } = await startPlugin();
        const blockedUrls = [
            "http://127.0.0.1:8080/x",
            "http://169.254.169.254/latest/meta-data/",
            "http://metadata.google.internal/computeMetadata/v1/",
            "http://[::1]:3000/status",
            "file:///etc/passwd",
        ];
        for (const target of blockedUrls) {
            await expect(invoke(api, target), target).rejects.toThrow(/blocked|unsupported|protocol|invalid/i);
        }

        vi.spyOn(location, "href", "get").mockReturnValue("http://localhost:6001/page");
        await expect(invoke(api, "/api/secret")).rejects.toThrow(/blocked/i);

        expect(confirm).not.toHaveBeenCalled();
        expect(globalFetch).not.toHaveBeenCalled();
        expect(fetchNative).not.toHaveBeenCalled();
    });

    it("prompts once per (plugin, host), denies cleanly on cancel, caches approval, and revokes on reset", async () => {
        const { api, plugin } = await startPlugin("script-consent");
        const deniedUrl = "https://denied.example.com/data";
        const allowedUrl = "https://api.example.com/v1/chat";
        const secondHostUrl = "https://cdn.example.net/asset";

        confirm.mockResolvedValueOnce(false);
        await expect(invoke(api, deniedUrl)).rejects.toThrow(/denied/i);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm).toHaveBeenLastCalledWith(language.pluginFetchConsent(plugin.name, "denied.example.com"));
        // Subsequent call to the denied host within the same page load stays denied without re-prompting.
        await expect(invoke(api, deniedUrl)).rejects.toThrow(/denied/i);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(globalFetch).not.toHaveBeenCalled();
        expect(fetchNative).not.toHaveBeenCalled();

        // Concurrent calls to the same ungranted host share a single prompt.
        let releasePrompt!: (ok: boolean) => void;
        let markOpened!: () => void;
        const promptOpened = new Promise<void>((resolve) => {
            markOpened = resolve;
        });
        confirm.mockImplementationOnce(
            () =>
                new Promise<boolean>((resolve) => {
                    releasePrompt = resolve;
                    markOpened();
                }),
        );
        const first = invoke(api, allowedUrl, { pluginFetch: false });
        const second = invoke(api, allowedUrl);
        await promptOpened;
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(confirm).toHaveBeenLastCalledWith(language.pluginFetchConsent(plugin.name, "api.example.com"));
        releasePrompt(true);
        await Promise.all([first, second]);

        // Repeat call to the approved host reuses the saved grant without prompting.
        await invoke(api, "https://api.example.com/other");
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(fake.data("pluginPermissions", "main")?.grants).toMatchObject({
            "h(script-consent)_fetch_api.example.com": true,
        });

        // A distinct host triggers its own prompt.
        confirm.mockResolvedValueOnce(true);
        await invoke(api, secondHostUrl);
        expect(confirm).toHaveBeenCalledTimes(3);
        expect(confirm).toHaveBeenLastCalledWith(language.pluginFetchConsent(plugin.name, "cdn.example.net"));

        if (method === "risuFetch") {
            expect(vi.mocked(globalFetch).mock.calls[0][1]).toMatchObject({ pluginFetch: true });
        }

        // Resetting permissions revokes host grants so the next request prompts again.
        await resetPluginPermissions(plugin.name, plugin.script);
        expect(fake.data("pluginPermissions", "main")?.grants).not.toHaveProperty(
            "h(script-consent)_fetch_api.example.com",
        );
        confirm.mockResolvedValueOnce(false);
        await expect(invoke(api, allowedUrl)).rejects.toThrow(/denied/i);
        expect(confirm).toHaveBeenCalledTimes(4);
    });

    it("keeps a No for a server across a reload of the plugin and saves it", async () => {
        const { api, plugin } = await startPlugin("script-refused-host");
        confirm.mockResolvedValue(false);
        await expect(invoke(api, "https://denied.example.com/data")).rejects.toThrow(/denied/i);
        await loadV3Plugins([]);
        await executePluginV3(plugin as any);
        await expect(invoke(captured.api!, "https://denied.example.com/other")).rejects.toThrow(/denied/i);
        expect(confirm).toHaveBeenCalledTimes(1);
        await vi.waitFor(() =>
            expect(fake.data("pluginPermissions", "main")).toEqual({
                grants: {},
                lastGrantTime: {},
                refused: { "h(script-refused-host)_fetch_denied.example.com": true },
            }),
        );
    });

    it("holds a hook 20 seconds for a question about a server, then refuses until a Yes", async () => {
        const { api } = await startPlugin("script-hook-server");
        let answer!: (allowed: boolean) => void;
        confirm.mockImplementation((message) =>
            message.includes("hook.example.com")
                ? new Promise<boolean>((resolve) => (answer = resolve))
                : Promise.resolve(true),
        );
        await api.addRisuReplacer("beforeRequest", () => invoke(api, "https://hook.example.com/data"));
        const [hook] = pluginHooks.replacerbeforeRequest;
        const run = () => Promise.resolve(hook([], "model") as unknown);
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        try {
            const refused = vi.fn();
            void run().catch((error: Error) => refused(error.message));
            await vi.advanceTimersByTimeAsync(19_999);
            expect(refused).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(refused).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/denied.*hook\.example\.com/));
            answer(true);
            await vi.advanceTimersByTimeAsync(0);
            await run();
            expect(method === "risuFetch" ? globalFetch : fetchNative).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it("enforces silent host permission checks on chat plugin instances", async () => {
        const plugin = {
            name: `chat-fetch-${++counter}`,
            version: "3.0" as const,
            script: "chat-script",
            chatInstances: true,
            instanceLocalKeys: ["k"],
        };
        installFlatDatabase({ characters: [], plugins: [plugin] });
        fake.set("pluginPermissions", "main", {
            grants: { "h(chat-script)_fetch_allowed.example.com": true },
            lastGrantTime: {},
        });
        await loadPluginPermissions();

        captured.api = null;
        await executePluginV3(plugin as any);
        const mainInstance = getV3PluginInstance(plugin.name)!;
        const chatInstance = startChatInstance(mainInstance, { chaId: "c", chatId: "chat-1" });
        const chatApi = captured.api!;
        try {
            await expect(invoke(chatApi, "https://ungranted.example.com/x")).rejects.toThrow(/denied/i);
            await invoke(chatApi, "https://allowed.example.com/ok");
            expect(confirm).not.toHaveBeenCalled();
            expect(method === "risuFetch" ? globalFetch : fetchNative).toHaveBeenCalledTimes(1);
        } finally {
            await disposeChatInstance(chatInstance);
        }
    });

    it("permits restricted hosts once allowPluginPrivateNetwork is enabled and per-host consent is granted", async () => {
        const { api, plugin } = await startPlugin("priv-script");
        await setAllowPluginPrivateNetwork(true);
        confirm.mockResolvedValueOnce(true);

        await invoke(api, "http://127.0.0.1:8080/health");
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm).toHaveBeenLastCalledWith(language.pluginFetchConsent(plugin.name, "127.0.0.1"));
        expect(method === "risuFetch" ? globalFetch : fetchNative).toHaveBeenCalledTimes(1);
    });
});

/** Saves grants as an earlier page or version of the app left them, and reads them. */
async function allowed(...keys: string[]) {
    fake.set("pluginPermissions", "main", {
        grants: Object.fromEntries(keys.map((key) => [key, true])),
        lastGrantTime: {},
    });
    await loadPluginPermissions();
}
const asked = () => confirm.mock.calls.map(([question]) => question);

describe("files in what a plugin shows in the app", () => {
    const host = "pictures.example.com";
    // The page would request it as soon as it is there.
    const address = `https://${host}/a.png?text=secret`;
    const picture = `<img src="${address}">`;
    const panels = () => chatPanelStore.map(({ html }) => html);
    let answer: (allowed: boolean) => void;

    /** The question about the server stays open until `answer`. The one about a panel's styles gets a Yes. */
    function askAboutServer() {
        confirm.mockImplementation(async (question) =>
            question.includes(host) ? new Promise<boolean>((resolve) => (answer = resolve)) : true,
        );
    }

    it.each([
        ["picture", picture],
        ["picture in two sizes", `<img srcset="${address} 2x">`],
        ["poster", `<video poster="${address}"></video>`],
        ["SVG picture", `<svg><image href="${address}"></image></svg>`],
        ["style attribute", `<p style="background: url(${address})">panel</p>`],
        ["style element", `<style>p { background: url(${address}) }</style><p>panel</p>`],
    ])("stay closed in a panel until a Yes, and the panel shows at once (%s)", async (what, content) => {
        askAboutServer();
        const { api, plugin } = await startPlugin(`script-panel ${what}`);
        await api.setChatPanel(content);
        expect(panels()).toEqual([expect.not.stringContaining("secret")]);
        await vi.waitFor(() => expect(asked()).toContain(language.pluginFetchConsent(plugin.name, host)));

        answer(true);
        await vi.waitFor(() => expect(panels()).toEqual([expect.stringContaining(address)]));
        // Open from now on, and in every later start of the script.
        await api.setChatPanel(content + "again");
        expect(panels()).toEqual([expect.stringContaining(address)]);
        expect(asked().filter((question) => question.includes(host))).toHaveLength(1);
        expect(restart).not.toHaveBeenCalled();
    });

    it("open in the latest panel alone, however often it changed while the question was open", async () => {
        askAboutServer();
        const { api } = await startPlugin("script-panel-changes");
        for (let i = 0; i < 9; i++) api.setChatPanel(`${picture}<p>${i}</p>`);
        api.setChatPanel(picture, { id: "removed" });
        api.setChatPanel(null, { id: "removed" });
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        answer(true);
        await vi.waitFor(() => expect(panels()).toEqual([`${picture}<p>8</p>`]));
        await vi.dynamicImportSettled();
        expect(panels()).toEqual([`${picture}<p>8</p>`]);
    });

    it("stay closed after a No, which is not asked again", async () => {
        confirm.mockResolvedValue(false);
        const { api } = await startPlugin("script-panel-refused");
        api.setChatPanel(picture);
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        await vi.dynamicImportSettled();
        api.setChatPanel(`${picture}again`);
        api.registerButton({ name: "Button", icon: address, iconType: "img" }, () => {});
        await vi.dynamicImportSettled();
        expect(panels()).toEqual([expect.not.stringContaining("secret")]);
        expect(additionalFloatingActionButtons).toMatchObject([{ iconType: "none" }]);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("come up as an icon after a Yes, and their button is there at once", async () => {
        askAboutServer();
        const { api } = await startPlugin("script-icons");
        const icons = [
            { name: "Picture", icon: address, iconType: "img" as const },
            { name: "Markup", icon: `<img src="${address}" width="20">`, iconType: "html" as const },
        ];
        for (const { name, icon, iconType } of icons) {
            api.registerSetting(name, () => {}, icon, iconType);
            api.registerButton({ name, icon, iconType }, () => {});
        }
        const menus = [additionalSettingsMenu, additionalFloatingActionButtons];
        for (const menu of menus) {
            expect(menu).toMatchObject(icons.map(({ name }) => ({ name, iconType: "none" })));
        }
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        answer(true);
        await vi.waitFor(() => {
            for (const menu of menus) expect(menu).toMatchObject(icons);
        });
    });

    it("load without a question from an allowed server, the font servers and the app itself", async () => {
        await allowed(`h(script-panel-allowed)_fetch_${host}`);
        const { api } = await startPlugin("script-panel-allowed");
        const own = `<img src="/api/asset/a.png"><img src="data:image/png;base64,AAAA"><p style="src: url(https://fonts.gstatic.com/a.woff2)">x</p>`;
        api.setChatPanel(own);
        expect(panels()).toEqual([own]);
        const icons = [
            ["Text", "x", "html"],
            ["Own", "blob:https://app.example.test/1", "img"],
            ["Allowed", address, "img"],
        ] as const;
        for (const [name, icon, iconType] of icons) api.registerSetting(name, () => {}, icon, iconType);
        api.setChatPanel(picture);
        await vi.waitFor(() => expect(panels()).toEqual([picture]));
        expect(additionalSettingsMenu).toMatchObject(icons.map(([name, icon, iconType]) => ({ name, icon, iconType })));
        expect(confirm).not.toHaveBeenCalled();
    });

    it("stay closed without a question when no answer could allow their server", async () => {
        const { api } = await startPlugin("script-panel-blocked");
        const addresses = ["https://risuai.net/a.png?text=secret", "http://192.168.0.9/a.png?text=secret"];
        api.setChatPanel(addresses.map((src) => `<img src="${src}">`).join(""));
        for (const icon of addresses) api.registerSetting("Setting", () => {}, icon, "img");
        await vi.dynamicImportSettled();
        expect(panels()).toEqual([expect.not.stringContaining("secret")]);
        expect(additionalSettingsMenu).toMatchObject([{ iconType: "none" }, { iconType: "none" }]);
        expect(confirm).not.toHaveBeenCalled();
    });
});

describe("files in a plugin's window", () => {
    it("may come from the servers allowed for its script, but not from private, blocked or unnameable ones", async () => {
        const script = "h(script-files)";
        const servers = ["cdn.example.com", "192.168.0.9", "2001:db8::1", "sionyw.com", "a.sionyw.com", "a b"];
        await allowed(...servers.map((host) => `${script}_fetch_${host}`), `${script}_db`, "h(x)_fetch_x.example.com");
        const { plugin } = await startPlugin("script-files");
        const chat = startChatInstance(getV3PluginInstance(plugin.name)!, { chaId: "c", chatId: "chat" });
        await disposeChatInstance(chat);
        expect(frames.map((frame) => frame.servers)).toEqual([["cdn.example.com"], ["cdn.example.com"]]);

        await setAllowPluginPrivateNetwork(true);
        expect(restart).not.toHaveBeenCalled();
        await loadV3Plugins([plugin as any]);
        expect(frames.at(-1)!.servers).toEqual(["cdn.example.com", "192.168.0.9"]);
        // Its frame would go on loading from there.
        await setAllowPluginPrivateNetwork(false);
        expect(restart).toHaveBeenCalledTimes(1);
        await loadV3Plugins([plugin as any]);
        await setAllowPluginPrivateNetwork(true);
        await setAllowPluginPrivateNetwork(false);
        expect(restart).toHaveBeenCalledTimes(1);
    });

    it("start in list order with their servers, and without any when the script cannot be hashed", async () => {
        await allowed("h(slow)_fetch_slow.example.com", "h(fast)_fetch_fast.example.com");
        const digest = vi.mocked(hasher).getMockImplementation()!;
        onTestFinished(() => void vi.mocked(hasher).mockImplementation(digest));
        vi.mocked(hasher).mockImplementation(async (bytes) => {
            const hash = await digest(bytes);
            if (hash === "h(broken)") throw new Error("no digest");
            if (hash === "h(slow)") for (let turn = 0; turn < 20; turn++) await Promise.resolve();
            return hash;
        });
        const plugins = ["slow", "fast", "broken"].map((script) => ({ name: script, version: "3.0" as const, script }));
        await loadV3Plugins(plugins as any);
        expect(frames.map((frame) => frame.servers)).toEqual([["slow.example.com"], ["fast.example.com"], []]);
    });

    it("bring up the question for a new server once, and a restart when no plugin window or question is open", async () => {
        const { api, plugin } = await startPlugin("script-new-server");
        await executePluginV3({ name: "other-window", version: "3.0", script: "other" } as any);
        const other = captured.api!;
        const [frame] = frames;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        onTestFinished(() => void vi.useRealTimers());
        api.showContainer();
        frame.refuse("https://cdn.example.com");
        frame.refuse("https://cdn.example.com:8443");
        await vi.waitFor(() =>
            expect(alertToast).toHaveBeenCalledExactlyOnceWith(
                language.pluginFilesLater.replace("{host}", "cdn.example.com"),
            ),
        );
        expect(asked()).toEqual([language.pluginFetchConsent(plugin.name, "cdn.example.com")]);

        // What the plugin saves as it closes its window comes first, and another plugin's window stays open.
        other.showContainer();
        api.hideContainer();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(restart).not.toHaveBeenCalled();
        let answer!: (allowed: boolean) => void;
        confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
        frame.refuse("https://refused.example.com");
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
        other.hideContainer();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(restart).not.toHaveBeenCalled();
        // A window opened while plugins still work would close with a restart that waited for them.
        const busy = Object.assign(getV3PluginInstance(plugin.name)!.host, { isIdle: (): boolean => false });
        answer(false);
        await vi.advanceTimersByTimeAsync(60_000);
        busy.isIdle = () => true;
        expect(restart).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(restart).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(restart).toHaveBeenCalledTimes(1);

        // The next frame may load from the new server alone, and the No is not asked again.
        await loadV3Plugins([plugin as any]);
        expect(frames.at(-1)!.servers).toEqual(["cdn.example.com"]);
        frames.at(-1)!.refuse("https://refused.example.com");
        // A file its own server sends elsewhere is refused too. A new frame would not change that.
        frames.at(-1)!.refuse("https://cdn.example.com");
        await vi.advanceTimersByTimeAsync(60_000);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(restart).toHaveBeenCalledTimes(1);
    });

    it("ask at most five times in a page load, and never for a server that no answer could allow", async () => {
        confirm.mockResolvedValue(false);
        const { plugin } = await startPlugin("script-many-servers");
        const chat = startChatInstance(getV3PluginInstance(plugin.name)!, { chaId: "c", chatId: "chat" });
        const [frame, chatFrame] = frames;
        chatFrame.refuse("https://chat.example.com");
        await disposeChatInstance(chat);
        for (const origin of [
            location.origin,
            "http://192.168.0.9",
            "https://risuai.net",
            "https://[2001:db8::1]",
            "ftp://files.example.com",
            "not an address",
            7,
        ]) {
            frame.refuse(origin);
        }
        const hosts = Array.from({ length: 7 }, (_, i) => `s${i}.example.com`);
        for (const host of hosts) frame.refuse(`https://${host}`);
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(5));
        await vi.dynamicImportSettled();
        expect(asked()).toEqual(hosts.slice(0, 5).map((host) => language.pluginFetchConsent(plugin.name, host)));
        expect(restart).not.toHaveBeenCalled();
    });
});
