// @vitest-environment node
import { createHash, createPublicKey } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, onTestFinished, vi } from "vitest";
import * as hostConfig from "./headlessHostConfig.mjs";

// Run the CLI entry point with a fake clock and mocked I/O.
const source = readFileSync(new URL("./headlessHost.mjs", import.meta.url), "utf8");
const body = source.slice(source.indexOf("const windows = ")).replace('await import("playwright-core")', "driver");
const listenerKey = createPublicKey({
    key: Buffer.from("MCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=", "base64"),
    format: "der",
    type: "spki",
});

function connectedSocket(event: string) {
    const socket = Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} });
    queueMicrotask(() => socket.emit(event));
    return socket;
}

function createPage(pluginsOff: boolean) {
    let lockScreenVisible = true;
    let busy = false;
    let feed = "true";
    let serverUpdate: { build: string; click: ReturnType<typeof vi.fn<() => Promise<void>>> } | null = null;
    let navigateFrame: (() => void) | null = null;
    const screen = {
        getAttribute: (name: string) => {
            if (name === "data-dialogs") return "false";
            return null;
        },
        evaluate: () => ({ feed, pluginsOff, busy, commands: [] }),
        dispose() {},
    };
    const updateButton = {
        click: async () => {
            await serverUpdate?.click();
        },
        dispose() {},
    };
    const updateElement = {
        getAttribute: async (name: string) =>
            name === "data-server-update-notice" ? (serverUpdate?.build ?? null) : null,
        $: async (selector: string) =>
            serverUpdate && selector === "[data-server-update-reload] button" ? updateButton : null,
        dispose() {},
    };
    return Object.assign(new EventEmitter(), {
        isClosed: () => false,
        $: (selector: string) => {
            if (lockScreenVisible && selector === "[data-remote-host-screen]") return screen;
            if (serverUpdate && selector === "[data-server-update-notice]") return updateElement;
            return null;
        },
        hideLockScreen() {
            lockScreenVisible = false;
        },
        setBusy(next: boolean) {
            busy = next;
        },
        setFeed(next: boolean) {
            feed = next ? "true" : "false";
        },
        setServerUpdate(build: string | null, onReload = vi.fn(async () => {})) {
            serverUpdate = build ? { build, click: onReload } : null;
            return onReload;
        },
        setNavigator(listener: () => void) {
            navigateFrame = listener;
        },
        navigateSameTab() {
            navigateFrame?.();
        },
        async close() {},
        goto: vi.fn(async (_url: string, _options: { waitUntil: string; timeout: number }) => {}),
    });
}

function createContext(pluginsOff: boolean) {
    let page: ReturnType<typeof createPage> | undefined;
    return Object.assign(new EventEmitter(), {
        close: vi.fn(async () => {}),
        browser: vi.fn<() => (EventEmitter & { close(): Promise<void> }) | undefined>(),
        setDefaultTimeout() {},
        addInitScript() {},
        pages: () => (page ? [page] : []),
        newCDPSession: async (target: ReturnType<typeof createPage>) => {
            const session = Object.assign(new EventEmitter(), { send() {} });
            target.setNavigator(() => session.emit("Page.frameNavigated", { frame: {} }));
            return session;
        },
        newPage: vi.fn(async () => (page = createPage(pluginsOff))),
    });
}

type Context = ReturnType<typeof createContext>;
function runHost({
    pluginsOff = false,
    tlsAuthorized,
    launch,
}: { pluginsOff?: boolean; tlsAuthorized?: boolean; launch?: Promise<Context> } = {}) {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const lines: string[] = [];
    const processStub = Object.assign(new EventEmitter(), {
        platform: "linux",
        env: { RISU_CHROME: "/test/browser" },
        stdout: { write: (_: string, done: () => void) => done() },
        exit: vi.fn(),
    });
    onTestFinished(() => {
        processStub.emit("SIGTERM");
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    const context = createContext(pluginsOff);
    const launchPersistentContext = vi
        .fn<(profileDir: string, options: { ignoreHTTPSErrors: boolean; args?: string[] }) => Promise<typeof context>>()
        .mockResolvedValue(context);
    if (launch) launchPersistentContext.mockReturnValueOnce(launch);
    runInNewContext(body, {
        ...hostConfig,
        createHash,
        rootDir: "/test",
        driver: { chromium: { launchPersistentContext } },
        process: processStub,
        URL,
        Date,
        setTimeout,
        clearTimeout,
        console: { log: (line: string) => lines.push(line) },
        mkdir: async () => {},
        existsSync: () => true,
        net: { connect: () => connectedSocket("connect") },
        tls: {
            connect: () =>
                Object.assign(connectedSocket(tlsAuthorized === undefined ? "end" : "secureConnect"), {
                    authorized: tlsAuthorized,
                    getPeerX509Certificate: () => ({ publicKey: listenerKey }),
                }),
        },
    });
    return {
        context,
        lines,
        launchPersistentContext,
        stop: () => processStub.emit("SIGTERM"),
        exit: processStub.exit,
        currentPage() {
            const [page] = context.pages();
            if (!page) throw new Error("Headless host has not opened a page");
            return page;
        },
    };
}

it.each([
    { listener: "HTTP", scheme: "http", tlsAuthorized: undefined, expectedArgs: [] },
    { listener: "verified HTTPS", scheme: "https", tlsAuthorized: true, expectedArgs: [] },
    {
        listener: "unverified HTTPS",
        scheme: "https",
        tlsAuthorized: false,
        expectedArgs: ["--ignore-certificate-errors-spki-list=BuP9j9opu2CrWVV95h7bCuzbIxE0vjDnW0Vfjht5L6k="],
    },
])("scopes certificate exceptions for $listener", async ({ scheme, tlsAuthorized, expectedArgs }) => {
    const host = runHost({ tlsAuthorized });
    await vi.advanceTimersByTimeAsync(0);

    expect(host.lines).toContainEqual(expect.stringContaining(` at ${scheme}://127.0.0.1:6001/`));
    const [, options] = host.launchPersistentContext.mock.calls[0];
    const certificateArgs = (options.args ?? []).filter(
        (arg) => arg.startsWith("--ignore-certificate-errors") || arg.startsWith("--allow-insecure-localhost"),
    );
    expect({ ignoreHTTPSErrors: options.ignoreHTTPSErrors, certificateArgs }).toEqual({
        ignoreHTTPSErrors: false,
        certificateArgs: expectedArgs,
    });
});

it("waits for a pending launch and its context close before exiting on SIGTERM", async () => {
    const launch = Promise.withResolvers<Context>();
    const close = Promise.withResolvers<void>();
    const host = runHost({ launch: launch.promise });
    host.context.close.mockReturnValue(close.promise);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.launchPersistentContext).toHaveBeenCalledTimes(1);

    host.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.exit).not.toHaveBeenCalled();
    launch.resolve(host.context);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.context.close).toHaveBeenCalledTimes(1);
    expect(host.exit).not.toHaveBeenCalled();

    close.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.exit).toHaveBeenCalledExactlyOnceWith(0);
});

it("waits for the browser to close on SIGTERM if closing its context fails", async () => {
    const fallback = Promise.withResolvers<void>();
    const close = vi.fn(() => fallback.promise);
    const host = runHost();
    host.context.browser.mockReturnValue(Object.assign(new EventEmitter(), { close }));
    host.context.close.mockRejectedValue(new Error("context close failed"));
    await vi.advanceTimersByTimeAsync(0);

    host.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.context.close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(host.exit).not.toHaveBeenCalled();
    fallback.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.exit).toHaveBeenCalledExactlyOnceWith(0);
});

it("keeps page error frame positions while redacting script URLs", async () => {
    const host = runHost();
    await vi.advanceTimersByTimeAsync(0);

    const app = "http://127.0.0.1:6001";
    host.currentPage().emit("pageerror", {
        message: "render failed",
        stack: [
            "Error: render failed",
            `    at render (${app}/src/chat.js?session=fixture#entry:12:34)`,
            "    at eval (eval at setup (https://user:pass@cdn.example.test/private.js?v=2:5:6), <anonymous>:7:8)",
            `    at ${app}/src/app.js:90:1`,
        ].join("\n"),
    });

    expect(host.lines.at(-1)?.replace(/^\S+ /, "")).toBe(
        `Page error: Error: render failed at render (${app}/src/chat.js[redacted]:12:34) ` +
            "at eval (eval at setup (https://cdn.example.test/[redacted]:5:6), <anonymous>:7:8) " +
            `at ${app}/src/app.js:90:1`,
    );
});

it("logs the page error message when no stack is available", async () => {
    const host = runHost();
    await vi.advanceTimersByTimeAsync(0);

    host.currentPage().emit("pageerror", { message: "render failed" });

    expect(host.lines.at(-1)).toMatch(/ Page error: render failed$/);
});

it("backs off through repeated crashes and resets after a full minute ready", async () => {
    const host = runHost();
    await vi.advanceTimersByTimeAsync(1_000);

    const waits = [];
    for (let cycle = 0; cycle < 8; cycle++) {
        expect(host.lines.at(-1)).toContain("Feed up");
        host.currentPage().emit("crash");
        const wait = Number(host.lines.at(-1)?.match(/Restart in (\d+) s: page crashed$/)?.[1]);
        expect(wait).toBeGreaterThan(0);
        waits.push(wait);
        await vi.advanceTimersByTimeAsync(wait * 1_000 + 1_000);
    }
    expect(waits).toEqual([5, 10, 20, 40, 80, 160, 300, 300]);

    await vi.advanceTimersByTimeAsync(59_000);
    host.currentPage().emit("crash");
    expect(host.lines.at(-1)).toContain("Restart in 5 s: page crashed");
});

it("keeps the crash backoff when the lock screen disappears before a ready minute", async () => {
    const host = runHost();
    await vi.advanceTimersByTimeAsync(0);
    host.currentPage().emit("crash");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(host.lines.at(-1)).toContain("Feed up");

    const replacement = host.currentPage();
    await vi.advanceTimersByTimeAsync(50_000);
    replacement.hideLockScreen();
    await vi.advanceTimersByTimeAsync(12_000);
    replacement.emit("crash");

    expect(host.lines.at(-1)).toContain("Restart in 10 s: page crashed");
});

it("lets a live plugins-off page settle before reloading it", async () => {
    const host = runHost({ pluginsOff: true });
    await vi.advanceTimersByTimeAsync(0);
    const originalPage = host.currentPage();

    await vi.advanceTimersByTimeAsync(10_999);
    expect(host.currentPage()).toBe(originalPage);
    await vi.advanceTimersByTimeAsync(1);
    expect(host.currentPage()).not.toBe(originalPage);
});

it("replaces a crashed plugins-off page on the crash deadline", async () => {
    const host = runHost({ pluginsOff: true });
    await vi.advanceTimersByTimeAsync(1_000);
    const original = host.currentPage();
    expect(host.lines).toContainEqual(expect.stringContaining("Restart in 11 s:"));

    original.emit("crash");
    await vi.advanceTimersByTimeAsync(4_999);
    expect(host.currentPage()).toBe(original);
    await vi.advanceTimersByTimeAsync(1);
    expect(host.currentPage()).not.toBe(original);
    expect(host.currentPage().goto).toHaveBeenCalledTimes(1);
});

it("launches a replacement context and navigates when the first context closes", async () => {
    const host = runHost();
    await vi.advanceTimersByTimeAsync(0);
    const replacement = createContext(false);
    host.launchPersistentContext.mockResolvedValueOnce(replacement);
    host.context.newPage.mockRejectedValue(new Error("context closed"));
    host.context.emit("close");

    await vi.advanceTimersByTimeAsync(4_999);
    expect(host.launchPersistentContext).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(host.launchPersistentContext).toHaveBeenCalledTimes(2);
    expect(replacement.pages()[0]?.goto).toHaveBeenCalledExactlyOnceWith(
        "http://127.0.0.1:6001/",
        expect.objectContaining({ waitUntil: "commit" }),
    );
});

it("clicks the server update reload button once settled and idle", async () => {
    const host = runHost();
    await vi.advanceTimersByTimeAsync(0);
    const page = host.currentPage();
    const click = page.setServerUpdate("2026.12.07 · abcdef123");

    // Ready at 0 ms; safe-boot settle window is 11_000 ms.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(click).not.toHaveBeenCalled();
    expect(host.lines).toContainEqual(
        expect.stringContaining("Server update available (2026.12.07 · abcdef123); waiting to reload"),
    );

    await vi.advanceTimersByTimeAsync(1_000);
    expect(click).toHaveBeenCalledTimes(1);
    expect(host.lines).toContainEqual(expect.stringContaining("Reloading for server update: 2026.12.07 · abcdef123"));
});

it("waits while busy before clicking the server update reload button", async () => {
    const host = runHost();
    await vi.advanceTimersByTimeAsync(0);
    const page = host.currentPage();
    page.setBusy(true);
    const click = page.setServerUpdate("2026.12.07 · abcdef123");

    await vi.advanceTimersByTimeAsync(12_000);
    expect(click).not.toHaveBeenCalled();
    expect(
        host.lines.filter((line) =>
            line.includes("Server update available (2026.12.07 · abcdef123); waiting to reload"),
        ),
    ).toHaveLength(1);

    page.setBusy(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(click).toHaveBeenCalledTimes(1);
});

it("retries an update if an unload warning cancelled the click after the idle check", async () => {
    const host = runHost();
    await vi.advanceTimersByTimeAsync(0);
    const page = host.currentPage();
    const click = page.setServerUpdate("build-2");
    await vi.advanceTimersByTimeAsync(11_000);
    expect(click).toHaveBeenCalledTimes(1);

    page.setBusy(true);
    page.emit("dialog", { type: () => "beforeunload", message: () => "", dismiss: async () => {} });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(click).toHaveBeenCalledTimes(1);

    page.setBusy(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(click).toHaveBeenCalledTimes(2);
});

it("skips repeating automatic reload for the same build, but reloads for a newer build or after a clean feed", async () => {
    const host = runHost();
    await vi.advanceTimersByTimeAsync(0);
    const page = host.currentPage();
    const click = vi.fn(async () => {
        page.navigateSameTab();
    });
    page.setServerUpdate("build-2", click);

    await vi.advanceTimersByTimeAsync(11_000);
    expect(click).toHaveBeenCalledTimes(1);

    // The same build's banner remains after the tab navigated: do not loop.
    await vi.advanceTimersByTimeAsync(12_000);
    expect(click).toHaveBeenCalledTimes(1);
    expect(
        host.lines.filter((line) => line.includes("Server update build-2 still pending after reload; skipping")),
    ).toHaveLength(1);

    // A different server build triggers one new reload.
    page.setServerUpdate("build-3", click);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(click).toHaveBeenCalledTimes(2);

    // Clearing the banner while the feed is connected resets the guard so build-3 can be retried later.
    page.setServerUpdate(null);
    await vi.advanceTimersByTimeAsync(1_000);
    page.setServerUpdate("build-3", click);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(click).toHaveBeenCalledTimes(3);
});

it("does not reload for a server update on a settled idle page with plugins off", async () => {
    const host = runHost({ pluginsOff: true });
    await vi.advanceTimersByTimeAsync(0);
    // Two crashes delay the next plugins-off restart to 20 s, past the 11 s settle window.
    for (const delay of [5_000, 10_000]) {
        host.currentPage().emit("crash");
        await vi.advanceTimersByTimeAsync(delay);
    }
    const page = host.currentPage();
    const click = page.setServerUpdate("build-2");

    await vi.advanceTimersByTimeAsync(11_000);
    expect(host.currentPage()).toBe(page);
    expect(click).not.toHaveBeenCalled();
});
