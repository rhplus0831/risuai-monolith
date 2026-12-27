import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The home screen's logo and version line, over fixed versions. The Realm screen, asset loading
// and the application-wide stores are isolated.
const COMMIT = "a9fa6f8c5d0e1f2a3b4c5d6e7f8091a2b3c4d5e6";
const build = vi.hoisted(() => ({ info: { commit: null as string | null }, id: "unknown" }));

vi.mock("../../../version.json", () => ({ default: { version: "not shown", metatron: "9.8" } }));
vi.mock("src/ts/buildInfo", () => ({
    get buildInfo() {
        return build.info;
    },
    get buildId() {
        return build.id;
    },
}));
vi.mock("./Realm/RealmMain.svelte", () => ({ default: () => {} }));
vi.mock("src/ts/characters", () => ({ getCharImage: vi.fn(async () => "/avatar.png"), changeChar: vi.fn() }));
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({ getVersionString: () => "1234.5.67" }),
);
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/util", () => ({ sleep: vi.fn() }));
vi.mock("src/ts/stores.svelte", async () => {
    const { writable } = await import("svelte/store");
    return (await import("src/ts/tests/storesMock")).createStoresMock({
        gridOpenStore: writable(false),
        OpenRealmStore: writable(false),
    });
});

import { language } from "src/lang";
import { alertConfirm, alertNormal } from "src/ts/alert";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import MainMenu from "./MainMenu.svelte";

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLDivElement;

beforeEach(() => {
    build.info = { commit: COMMIT };
    build.id = "2026.10.26 · a9fa6f8c5";
    target = document.createElement("div");
    document.body.appendChild(target);
    installFlatDatabaseWithChats({ characters: [] });
});

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    target.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.mocked(alertConfirm).mockReset();
    vi.mocked(alertNormal).mockReset();
});

async function versionButton() {
    instance = mount(MainMenu, { target });
    flushSync();
    await tick();
    return target.querySelector<HTMLButtonElement>(`button[title="${language.versionCopy}"]`)!;
}

it.each([
    [11, 24, "santa.png"],
    [3, 13, "birthday.png"],
    [0, 1, "sun.webp"],
] as const)(
    "resolves the seasonal logo from the site root while leaving settings (%i, %i)",
    async (month, day, file) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, month, day));
        await versionButton();
        const logo = target.querySelector<HTMLImageElement>("h2 img")!;
        const path = (image: HTMLImageElement) =>
            new URL(image.getAttribute("src")!, "https://local/settings/model").pathname;
        expect(path(logo)).toBe("/" + file);
        if (file === "santa.png") {
            for (let i = 0; i < 5; i++) logo.click();
            flushSync();
            expect(path(target.querySelector<HTMLImageElement>("#minigame-div img")!)).toBe("/santa.png");
        }
    },
);

it.each(["cn", "zh-Hant"])("shows the mid-autumn logo for the %s UI language", async (language) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 8, 16));
    installFlatDatabaseWithChats({ characters: [], language });
    await versionButton();
    expect(target.querySelector("h2")?.textContent).toContain("🐉Risuai🐉");
});

it("shows the upstream and fork versions on one line, without the build id", async () => {
    const button = await versionButton();
    expect(button.textContent?.trim()).toBe("v1234.5.67/Monolith-9.8");
    expect(target.textContent).not.toContain(build.id);
});

it.each([
    ["the build id and the full commit", COMMIT, "2026.10.26 · a9fa6f8c5", `(2026.10.26 · a9fa6f8c5, ${COMMIT})`],
    ["an unknown build", null, "unknown", "(unknown)"],
])("copies the version line with %s", async (_name, commit, id, suffix) => {
    build.info = { commit };
    build.id = id;
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    vi.mocked(alertConfirm).mockResolvedValue(true);
    (await versionButton()).click();
    await vi.waitFor(() => expect(alertNormal).toHaveBeenCalledWith(language.clipboardSuccess));
    expect(alertConfirm).toHaveBeenCalledWith(language.versionCopyConfirm);
    expect(writeText).toHaveBeenCalledWith(`v1234.5.67/Monolith-9.8 ${suffix}`);
});

it("copies nothing until the confirmation is accepted, nor after it is declined", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    let resolve!: (accepted: boolean) => void;
    const answer = new Promise<boolean>((done) => (resolve = done));
    vi.mocked(alertConfirm).mockReturnValue(answer);
    (await versionButton()).click();
    await tick();
    expect(alertConfirm).toHaveBeenCalledTimes(1);
    expect(writeText).not.toHaveBeenCalled();
    resolve(false);
    await answer;
    await tick();
    expect(writeText).not.toHaveBeenCalled();
    expect(alertNormal).not.toHaveBeenCalled();
});
