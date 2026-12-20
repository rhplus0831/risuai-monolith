// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import { language } from "src/lang";
import { alertNormal } from "src/ts/alert";
import { downloadFile } from "src/ts/globalApi.svelte";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import SettingsExportButtons from "./SettingsExportButtons.svelte";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

it.each([
    ["takes the copy", language.settingsExported],
    ["is missing (non-HTTPS origin)", language.settingsExportedNotCopied],
    ["refuses the write", language.settingsExportedNotCopied],
])("reports the bug-report export once its file is saved when the clipboard %s", async (clipboard, message) => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    installFlatDatabase({ characters: [] });
    if (clipboard === "takes the copy") {
        vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    } else if (clipboard === "refuses the write") {
        vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
    } else {
        vi.spyOn(navigator, "clipboard", "get").mockReturnValue(undefined as unknown as Clipboard);
    }
    const download = deferred();
    vi.mocked(downloadFile).mockReturnValueOnce(download.promise);
    const target = document.body.appendChild(document.createElement("div"));
    const instance = mount(SettingsExportButtons, { target });
    onTestFinished(async () => {
        await unmount(instance);
        target.remove();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });
    flushSync();

    [...target.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === language.exportSettingsForBugReport)!
        .click();
    await vi.advanceTimersByTimeAsync(0);
    expect(downloadFile).toHaveBeenCalledOnce();
    expect(alertNormal).not.toHaveBeenCalled();

    download.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(alertNormal).toHaveBeenCalledExactlyOnceWith(message);
});
