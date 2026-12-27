// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The browser log panel: the switch shows and sets the log's state; the stored count is read on open
// and after each action; Download writes the formatted entries (or says the log is empty); Clear deletes
// them; a failed read or clear shows a fixed notice. The debug output switch shows and sets its own state.

const deps = vi.hoisted(() => ({
    enabled: false,
    debugEnabled: false,
    setDebugLogEnabled: vi.fn<(on: boolean) => void>(),
    setBrowserLogEnabled: vi.fn<(on: boolean) => void>(),
    browserLogCount: vi.fn<() => Promise<number | null>>(),
    readBrowserLog: vi.fn<() => Promise<unknown[]>>(),
    clearBrowserLog: vi.fn<() => Promise<void>>(),
    downloadFile: vi.fn<(name: string, data: string) => Promise<void>>(),
}));
vi.mock("src/ts/diagnostics/browserLog", () => ({
    isBrowserLogEnabled: () => deps.enabled,
    setBrowserLogEnabled: (on: boolean) => {
        deps.setBrowserLogEnabled(on);
        deps.enabled = on;
    },
    browserLogCount: () => deps.browserLogCount(),
    readBrowserLog: () => deps.readBrowserLog(),
    clearBrowserLog: () => deps.clearBrowserLog(),
    formatBrowserLog: (entries: unknown[]) => `formatted ${entries.length}`,
}));
vi.mock("src/ts/diagnostics/debugLog", () => ({
    isDebugLogEnabled: () => deps.debugEnabled,
    setDebugLogEnabled: (on: boolean) => {
        deps.setDebugLogEnabled(on);
        deps.debugEnabled = on;
    },
}));
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        downloadFile: (name: string, data: string) => deps.downloadFile(name, data),
    }),
);

import { language } from "src/lang";
import BrowserLogPanel from "./BrowserLogPanel.svelte";

const settle = async () => {
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
};

let target: HTMLElement;
const mounted: object[] = [];
beforeEach(() => {
    vi.useFakeTimers();
    deps.enabled = false;
    deps.debugEnabled = false;
    for (const mock of [
        deps.setDebugLogEnabled,
        deps.setBrowserLogEnabled,
        deps.browserLogCount,
        deps.readBrowserLog,
        deps.clearBrowserLog,
        deps.downloadFile,
    ]) {
        mock.mockReset();
    }
    deps.browserLogCount.mockResolvedValue(2);
    deps.readBrowserLog.mockResolvedValue([{}, {}]);
    deps.clearBrowserLog.mockResolvedValue();
    deps.downloadFile.mockResolvedValue();
    target = document.createElement("div");
    document.body.appendChild(target);
});
afterEach(async () => {
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    target.remove();
    vi.useRealTimers();
});

async function open() {
    mounted.push(mount(BrowserLogPanel, { target }));
    await settle();
    const button = (label: string) =>
        [...target.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
    return {
        checkbox: () => target.querySelector<HTMLInputElement>("input[type=checkbox]")!,
        debugCheckbox: () => target.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[1],
        download: () => button(language.browserLogDownload),
        clear: () => button(language.browserLogClear),
        text: () => target.textContent ?? "",
    };
}

describe("BrowserLogPanel", () => {
    it("shows the switch's state and the stored count on open", async () => {
        deps.enabled = true;
        const view = await open();
        expect(view.checkbox().checked).toBe(true);
        expect(view.text()).toContain(language.browserLogCount.replace("{{count}}", "2"));
    });

    it("turns the log on from the switch and rereads the count", async () => {
        const view = await open();
        expect(view.checkbox().checked).toBe(false);
        deps.browserLogCount.mockResolvedValue(0);
        view.checkbox().click();
        await settle();
        expect(deps.setBrowserLogEnabled).toHaveBeenCalledExactlyOnceWith(true);
        expect(view.checkbox().checked).toBe(true);
        expect(view.text()).toContain(language.browserLogCount.replace("{{count}}", "0"));
    });

    it("turns debug output on from its own switch without touching the browser log", async () => {
        const view = await open();
        expect(view.debugCheckbox().checked).toBe(false);
        view.debugCheckbox().click();
        await settle();
        expect(deps.setDebugLogEnabled).toHaveBeenCalledExactlyOnceWith(true);
        expect(deps.setBrowserLogEnabled).not.toHaveBeenCalled();
        expect(view.debugCheckbox().checked).toBe(true);
        expect(view.checkbox().checked).toBe(false);
        expect(view.text()).toContain(language.debugLogDesc);
    });

    it("downloads the formatted entries", async () => {
        const view = await open();
        view.download().click();
        await settle();
        expect(deps.downloadFile).toHaveBeenCalledOnce();
        const [name, data] = deps.downloadFile.mock.calls[0];
        expect(name).toMatch(/^monolith-browser-log-\d{8}T\d+Z\.txt$/);
        expect(data).toBe("formatted 2");
    });

    it("says the log is empty instead of downloading nothing", async () => {
        deps.readBrowserLog.mockResolvedValue([]);
        const view = await open();
        view.download().click();
        await settle();
        expect(deps.downloadFile).not.toHaveBeenCalled();
        expect(view.text()).toContain(language.browserLogEmpty);
    });

    it("clears the log and shows the new count", async () => {
        const view = await open();
        deps.browserLogCount.mockResolvedValue(0);
        view.clear().click();
        await settle();
        expect(deps.clearBrowserLog).toHaveBeenCalledOnce();
        expect(view.text()).toContain(language.browserLogCount.replace("{{count}}", "0"));
    });

    it("shows the failure notice, not an empty log, when the entries cannot be read", async () => {
        deps.readBrowserLog.mockRejectedValue(new Error("SecurityError"));
        const view = await open();
        view.download().click();
        await settle();
        expect(deps.downloadFile).not.toHaveBeenCalled();
        expect(view.text()).toContain(language.browserLogFailed);
        expect(view.text()).not.toContain(language.browserLogEmpty);
    });

    it("shows a notice when clearing fails and when the count cannot be read", async () => {
        deps.clearBrowserLog.mockRejectedValue(new Error("blocked"));
        deps.browserLogCount.mockResolvedValue(null);
        const view = await open();
        expect(view.text()).toContain(language.browserLogCountUnavailable);
        view.clear().click();
        await settle();
        expect(view.text()).toContain(language.browserLogFailed);
    });
});
