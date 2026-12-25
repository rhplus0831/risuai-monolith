import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { FakeResourceServer } from "src/ts/storage/tests/fakeResourceServer";
import * as client from "src/ts/storage/resourceClient";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";

type CapturedApi = {
    addRisuReplacer: (name: string, func: () => unknown) => Promise<void>;
    risuFetch: (url: string, options?: Record<string, unknown>) => Promise<unknown>;
    nativeFetch: (url: string, options?: RequestInit) => Promise<Response>;
};

const { server, captured, confirm, cancels } = vi.hoisted(() => ({
    server: { current: null as FakeResourceServer | null },
    captured: { api: null as CapturedApi | null },
    confirm: vi.fn(async (_msg: string) => true),
    cancels: [] as ReturnType<typeof vi.fn>[],
}));

vi.mock("./factory", () => ({
    hostCallSignal: () => undefined,
    SandboxHost: class {
        startup = Promise.resolve("ready");
        constructor(api: CapturedApi) {
            captured.api = api;
        }
        run() {}
        dispose() {}
        terminate() {}
    },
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

import { fetchNative, globalFetch } from "src/ts/globalApi.svelte";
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
