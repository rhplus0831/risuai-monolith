// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("src/ts/storage/database.svelte", () => ({ appVer: "1234.5.67" }));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock({}));
vi.mock("src/ts/parser/transformClient", () => ({ captureTransform: () => null }));
vi.mock("src/ts/process/modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: vi.fn(() => []),
    getModuleLorebooks: vi.fn(() => []),
    getModuleAssets: vi.fn(() => []),
}));
vi.mock("src/ts/alert", async (original) => ({
    ...(await original<typeof import("src/ts/alert")>()),
    alertError: vi.fn(),
}));

import { allowCssImportHost, resetCssImportTrustState } from "src/ts/parser/cssImportTrust.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import BackgroundDom from "./BackgroundDom.svelte";

const mounted: ReturnType<typeof mount>[] = [];
let target: HTMLElement;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(performance, "now").mockReturnValue(0);
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    for (const instance of mounted.splice(0)) await unmount(instance);
    document.body.innerHTML = "";
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

async function until(ready: () => boolean) {
    for (let round = 0; round < 50; round++) {
        flushSync();
        if (ready()) return;
        await vi.advanceTimersByTimeAsync(0);
    }
    flushSync();
    expect(ready()).toBe(true);
}

const styleText = () =>
    Array.from(target.querySelectorAll("style"))
        .map((style) => style.textContent ?? "")
        .join("\n");

describe("BackgroundDom CSS @import policy reactivity", () => {
    it("refreshes rendered styles on local approval and remote revocation without changing source or selection", async () => {
        const imported = '@import "https://bg.example/theme.css";';
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "c1",
                    type: "character",
                    name: "C1",
                    backgroundHTML: `<style>${imported}.bg-probe{color:red}</style><div class="bg-probe">Backdrop</div>`,
                    chatPage: 0,
                    chats: [{ id: "chat-1", name: "Chat 1", note: "", localLore: [], message: [] }],
                },
            ],
        } as any);
        selectCharacter("c1");

        mounted.push(mount(BackgroundDom, { target }));
        await until(() => target.querySelector(".x-risu-bg-probe")?.textContent === "Backdrop");
        expect(styleText()).toContain(".x-risu-bg-probe");
        expect(styleText()).not.toContain(imported);

        allowCssImportHost("bg.example");
        await until(() => styleText().includes(imported));
        expect(styleText()).toContain(imported);

        settings.ui.allowedCssImportHosts = [];
        await until(() => !styleText().includes(imported) && styleText().includes(".x-risu-bg-probe"));
        expect(styleText()).not.toContain(imported);
    });
});
