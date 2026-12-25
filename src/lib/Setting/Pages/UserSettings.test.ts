// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock(),
);
vi.mock("src/ts/storage/resourceClient", async () =>
    (await import("src/ts/storage/tests/resourceClientMock")).createResourceClientMock(),
);
vi.mock(
    "src/ts/drive/backuplocal",
    () =>
        ({
            LoadLocalBackup: vi.fn<typeof import("src/ts/drive/backuplocal").LoadLocalBackup>(),
            SaveLocalBackup: vi.fn(),
            SavePartialLocalBackup: vi.fn(),
            SaveUpstreamLocalBackup: vi.fn(),
            readFirstRecordName: vi.fn(),
            upstreamBackupFileName: vi.fn(),
            backupRefusedNote: vi.fn<typeof import("src/ts/drive/backuplocal").backupRefusedNote>(),
        }) satisfies typeof import("src/ts/drive/backuplocal"),
);
vi.mock("src/ts/storage/exportAsDataset", () => ({ exportAsDataset: vi.fn() }));
vi.mock("src/ts/process/modules", () => ({ moduleUpdate: vi.fn(), getModules: () => [] }));
vi.mock("src/ts/parser/parser.svelte", () => ({ risuChatParser: (text: string) => text }));
vi.mock("src/ts/parser/transformClient", () => ({ resetTransformEffects: vi.fn() }));
vi.mock("src/ts/process/index.svelte", () => ({}));

import { language } from "src/lang";
import { alertConfirm } from "src/ts/alert";
import { currentJump, finishJump, jumpVersion } from "src/ts/setting/settingJump.svelte";
import { restoreBackup } from "src/ts/storage/resourceClient";
import { SettingsMenuIndex, settingsOpen } from "src/ts/stores.svelte";
import UserSettings from "./UserSettings.svelte";

let target: HTMLDivElement;
let mounted: ReturnType<typeof mount> | undefined;

beforeEach(() => {
    vi.clearAllMocks();
    finishJump(jumpVersion());
    SettingsMenuIndex.set(-1);
    settingsOpen.set(false);
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    if (mounted) await unmount(mounted);
    mounted = undefined;
    target.remove();
    finishJump(jumpVersion());
    SettingsMenuIndex.set(-1);
    settingsOpen.set(false);
});

it("opens Storage's snapshots section from Backups without confirming or restoring", async () => {
    mounted = mount(UserSettings, { target });
    flushSync();
    const link = [...target.querySelectorAll<HTMLElement>("a, button")].find(
        (element) => element.textContent?.trim() === language.storagePage.snapshots.backupsLink,
    );
    expect(link, "Backups snapshots link").toBeDefined();

    link!.click();
    await tick();

    expect(get(settingsOpen)).toBe(true);
    expect(get(SettingsMenuIndex)).toBe(23);
    expect(currentJump()).toMatchObject({
        kind: "section",
        id: "storage.snapshots",
        menu: 23,
        sectionId: "storage.snapshots",
        available: true,
    });
    expect(alertConfirm).not.toHaveBeenCalled();
    expect(restoreBackup).not.toHaveBeenCalled();
});

/** Presses the page's button with this label, and returns the question it asks first. */
async function questionOf(label: string): Promise<string> {
    mounted = mount(UserSettings, { target });
    flushSync();
    const button = [...target.querySelectorAll("button")].find((element) => element.textContent?.trim() === label);
    expect(button, label).toBeDefined();
    button!.click();
    await tick();
    expect(alertConfirm).toHaveBeenCalledTimes(1);
    return vi.mocked(alertConfirm).mock.calls[0][0];
}

it.each([
    ["saving", language.saveBackupLocal],
    ["saving a partial one", language.savePartialLocalBackup],
    ["loading", language.loadBackupLocal],
])(
    "says before %s that a local backup has no API keys and that loading it clears the server's",
    async (_action, label) => {
        const question = await questionOf(label);
        expect(question).toMatch(/has no API keys/);
        expect(question).toMatch(/clears the API keys on the server/);
    },
);

it("says before loading that a RisuAI backup brings its own API keys", async () => {
    expect(await questionOf(language.loadBackupLocal)).toMatch(
        /RisuAI backup replaces the API keys with the ones it holds/,
    );
});

it.each([language.saveBackupLocal, language.savePartialLocalBackup])(
    "%s: says that other parts of the file can still hold keys",
    async (label) => {
        expect(await questionOf(label)).toMatch(/can still hold keys, such as .*plugin settings and data/);
    },
);

it("does not call a RisuAI-compatible backup key-free, since it can hold the keys", async () => {
    expect(await questionOf(language.upstreamExport.button)).not.toMatch(/API keys/);
});
