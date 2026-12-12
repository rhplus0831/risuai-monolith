import { flushSync, mount, tick, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import { language } from "src/lang";
import { registeredHooks } from "src/ts/network/jobChannel";
import { loadedV3Runtime } from "src/ts/plugins/apiV3/runtime";
import { auxRequestRefusal, localSendRefusal, setPluginOffHere } from "src/ts/plugins/devicePlugins";
import { loadPluginsForBoot } from "src/ts/plugins/plugins.svelte";
import { pluginFixture } from "src/ts/plugins/tests/pluginsMock";
import { beginSafeBoot } from "src/ts/safeBoot";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import PluginSettings from "./PluginSettings.svelte";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

it("disables temporary loading and keeps device refusals when safe boot switches plugins off", async () => {
    history.replaceState(null, "", "/?safe=plugins");
    beginSafeBoot();
    history.replaceState(null, "", "/");
    installFlatDatabase({ characters: [], plugins: [pluginFixture("notes", { neededForAuxRequests: true })] });
    await setPluginOffHere("notes", true);
    await loadPluginsForBoot();
    const target = document.createElement("div");
    document.body.append(target);
    const instance = mount(PluginSettings, { target });
    try {
        flushSync();
        const copy = language.devicePlugins;
        expect(target.textContent).toContain(language.safeBootPluginsOff);
        expect(target.textContent).toContain(copy.bannerOff("notes", 1));
        expect(target.textContent).toContain(copy.bannerAux("notes", 1));
        const button = [...target.querySelectorAll("button")].find(
            (btn) => btn.textContent?.trim() === copy.loadForNow,
        )!;
        expect.soft(button.disabled).toBe(true);
        button.click();
        await vi.dynamicImportSettled();
        await tick();

        expect(loadedV3Runtime()).toBeUndefined();
        expect(JSON.parse(localStorage.getItem("risu-plugins-off-here")!)).toBe('["notes"]');
        expect(target.textContent).not.toContain(copy.loadedForNow);
        expect(target.textContent).toContain(copy.bannerOff("notes", 1));
        expect(localSendRefusal()).toContain("notes");
        expect(auxRequestRefusal()).toContain("notes");
        expect((await registeredHooks()).pluginsWithheld).toBe(true);

        // The switches that persist beyond this page still work.
        const auxiliary = [...target.querySelectorAll("label")].find(
            (label) => label.textContent?.trim() === copy.neededForAuxRequests,
        );
        auxiliary!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
        flushSync();
        expect(auxRequestRefusal()).toBeNull();
        expect(localSendRefusal()).toContain("notes");
        expect(loadedV3Runtime()).toBeUndefined();
    } finally {
        await unmount(instance);
        target.remove();
        await setPluginOffHere("notes", false);
    }
});
