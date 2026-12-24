import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { additionalSettingsMenu } from "src/ts/stores.svelte";
import { SandboxHost } from "./factory";
import {
    disposeChatInstance,
    executePluginV3,
    getV3PluginInstance,
    loadV3Plugins,
    startChatInstance,
} from "./v3.svelte";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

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
    vi.spyOn(HTMLIFrameElement.prototype, "srcdoc", "set").mockImplementation(() => {});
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
