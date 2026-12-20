// @vitest-environment happy-dom
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

type HostApi = Record<string, (...args: any[]) => any>;
const captured = vi.hoisted(() => ({ api: null as HostApi | null }));

// Only the sandbox transport is replaced; listeners are registered through the real host API.
vi.mock("./factory", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./factory")>()),
    SandboxHost: class {
        constructor(api: HostApi) {
            captured.api = api;
        }
        run() {}
        terminate() {}
    },
}));
vi.mock("./permissionStore", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./permissionStore")>()),
    hasPermissionGrant: () => true,
    recordPermissionGrants: vi.fn(async () => undefined),
}));
vi.mock("src/ts/process/serverCommands", async () =>
    (await import("src/ts/process/tests/serverCommandsMock")).createServerCommandsMock(),
);

import { acknowledgeTerminalNotice, alertTerminal } from "src/ts/alert";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import {
    additionalChatMenu,
    additionalFloatingActionButtons,
    additionalHamburgerMenu,
    additionalSettingsMenu,
} from "src/ts/stores.svelte";
import type { RisuPlugin } from "../../../../shared/plugins.ts";
import {
    createPluginInstanceRecord,
    executePluginV3,
    loadV3Plugins,
    makeRisuaiAPIV3,
    runInstanceUnloadCallbacks,
} from "./v3.svelte";

const pluginEntry = (name: string): RisuPlugin => ({
    name,
    script: "",
    version: "3.0",
    arguments: {},
    realArg: {},
    customLink: [],
    argMeta: {},
    allowedIPC: [name],
});

async function startPlugin(name: string) {
    const entry = pluginEntry(name);
    installFlatDatabaseWithChats({ characters: [], plugins: [entry] });
    await executePluginV3(entry);
    const api = captured.api!;
    return { api, root: await api.getRootDocument() };
}

const dispatch = (type: string, key: string) =>
    document.body.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
/** Longer than any delay a key delivery gets. */
const passKeyDelay = () => vi.advanceTimersByTimeAsync(100);

afterEach(async () => {
    vi.useFakeTimers();
    await loadV3Plugins([]);
    acknowledgeTerminalNotice();
    document.body.replaceChildren();
    vi.useRealTimers();
});

describe("a guest callback that rejects", () => {
    it.each(["click listener", "key listener", "channel listener"])(
        "leaves no unhandled rejection: %s",
        async (kind) => {
            const unhandled: unknown[] = [];
            const record = (reason: unknown) => unhandled.push(reason);
            process.on("unhandledRejection", record);
            onTestFinished(() => void process.off("unhandledRejection", record));
            vi.spyOn(console, "error").mockImplementation(() => {});
            onTestFinished(() => void vi.restoreAllMocks());
            const { api, root } = await startPlugin("rejecting");
            let calls = 0;
            // No `vi.fn` here: it handles the promises its implementation returns.
            const callback = () => {
                calls++;
                return Promise.reject(new Error("the guest callback failed"));
            };

            vi.useFakeTimers();
            if (kind === "channel listener") {
                api.addPluginChannelListener("news", callback);
                api.postPluginChannelMessage("rejecting", "news", "hello");
            } else if (kind === "key listener") {
                await root.addEventListener("keydown", callback);
                dispatch("keydown", "a");
                await passKeyDelay();
            } else {
                await root.addEventListener("click", callback);
                document.body.click();
            }
            expect(calls).toBe(1);
            // Node reports an unhandled rejection before the next turn of the event loop.
            await setImmediate();
            expect(unhandled).toEqual([]);
        },
    );
});

describe("a delayed key event", () => {
    it("reaches a once listener once, and no listener that was removed while the key waited", async () => {
        const { root } = await startPlugin("removed-listeners");
        const delivered: string[] = [];
        const listen = (label: string, options?: AddEventListenerOptions): Promise<string> =>
            root.addEventListener(
                "keydown",
                (event: KeyboardEvent) => delivered.push(`${label} ${event.key}`),
                options,
            );
        vi.useFakeTimers();
        await listen("kept");
        await listen("once", { once: true });
        const removed = [await listen("removed"), await listen("removed once", { once: true })];
        dispatch("keydown", "a");
        for (const id of removed) root.removeEventListener("keydown", id);
        dispatch("keydown", "b");
        await passKeyDelay();
        expect(delivered.sort()).toEqual(["kept a", "kept b", "once a"]);
    });

    it("reaches no plugin once the plugins began unloading, even through a listener added after that", async () => {
        const { api, root } = await startPlugin("unloading");
        const delivered: string[] = [];
        const listen = () =>
            root.addEventListener("keydown", (event: KeyboardEvent) => delivered.push(event.key)) as Promise<string>;
        let finishCleanup!: () => void;
        const cleanup = new Promise<void>((resolve) => (finishCleanup = resolve));
        const onUnload = vi.fn(() => cleanup);
        api.onUnload(onUnload);
        vi.useFakeTimers();
        await listen();
        dispatch("keydown", "a");
        await passKeyDelay();
        expect(delivered).toEqual(["a"]);

        dispatch("keydown", "b");
        const unloading = loadV3Plugins([]);
        expect(onUnload).toHaveBeenCalledTimes(1);
        await listen();
        dispatch("keydown", "c");
        await passKeyDelay();
        expect(delivered).toEqual(["a"]);

        finishCleanup();
        await unloading;
        dispatch("keydown", "d");
        await passKeyDelay();
        expect(delivered).toEqual(["a"]);
    });
});

it.each([
    { part: "settings entry", menu: additionalSettingsMenu, location: undefined },
    { part: "action button", menu: additionalFloatingActionButtons, location: "action" },
    { part: "hamburger button", menu: additionalHamburgerMenu, location: "hamburger" },
    { part: "chat button", menu: additionalChatMenu, location: "chat" },
] as const)(
    "unloading an instance leaves the $part another one registered under its id",
    async ({ menu, location }) => {
        installFlatDatabaseWithChats({ characters: [] });
        const start = (name: string) => {
            const entry = pluginEntry(name);
            const record = createPluginInstanceRecord();
            onTestFinished(async () => void (await runInstanceUnloadCallbacks(record)));
            const api: HostApi = makeRisuaiAPIV3(document.createElement("iframe"), entry, entry, record);
            const register = (id: string) =>
                location
                    ? api.registerButton({ name, icon: "", iconType: "none", location, id }, () => {})
                    : api.registerSetting(name, () => {}, "", "none", id);
            return { record, register };
        };
        const entries = () => menu.map(({ id, name }) => `${id}: ${name}`);
        const first = start("first");
        const second = start("second");
        first.register("own");
        first.register("shared");
        second.register("shared");
        expect(entries()).toEqual(["own: first", "shared: second"]);

        await runInstanceUnloadCallbacks(first.record);
        expect(entries()).toEqual(["shared: second"]);
        await runInstanceUnloadCallbacks(second.record);
        expect(entries()).toEqual([]);
    },
);

// Keep this case last: the notice's latch holds until the page reloads, so later keys reach no plugin.
it("withholds acknowledgement keypress and keyup and all later keys from capture and bubbling plugin listeners", async () => {
    const { root } = await startPlugin("terminal-key-listeners");
    const delivered: string[] = [];
    const registrations: { type: string; id: string; capture: boolean }[] = [];
    for (const type of ["keydown", "keypress", "keyup"]) {
        for (const capture of [true, false]) {
            const id = await root.addEventListener(
                type,
                (event: KeyboardEvent) => delivered.push(`${type}:${capture}:${event.key}`),
                capture,
            );
            registrations.push({ type, id, capture });
        }
    }
    vi.useFakeTimers();
    try {
        for (const type of ["keydown", "keypress", "keyup"]) dispatch(type, "a");
        await vi.advanceTimersByTimeAsync(100);
        expect(delivered.sort()).toEqual(
            [
                "keydown:true:a",
                "keydown:false:a",
                "keypress:true:a",
                "keypress:false:a",
                "keyup:true:a",
                "keyup:false:a",
            ].sort(),
        );
        delivered.length = 0;

        // These still wait for their delivery when the notice comes up.
        for (const type of ["keydown", "keypress", "keyup"]) dispatch(type, "w");
        const notice = alertTerminal("Restored; reload required");
        for (const type of ["keydown", "keypress", "keyup"]) dispatch(type, "s");
        dispatch("keydown", "Enter");
        acknowledgeTerminalNotice();
        await notice;
        dispatch("keypress", "Enter");
        dispatch("keyup", "Enter");
        // The document is still the restored page: even a fresh stroke stays gated until reload.
        for (const type of ["keydown", "keypress", "keyup"]) dispatch(type, "b");
        await vi.advanceTimersByTimeAsync(100);
        expect(delivered).toEqual([]);
    } finally {
        for (const { type, id, capture } of registrations) root.removeEventListener(type, id, capture);
    }
});
