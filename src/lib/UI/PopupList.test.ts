import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import { popupStore } from "src/ts/stores.svelte";
import PopupList from "./PopupList.svelte";

it("closes the menu on a click only while mounted, leaving no listener when unmounted before the deferral", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const target = document.body.appendChild(document.createElement("div"));
    let host: ReturnType<typeof mount> | undefined;
    onTestFinished(async () => {
        if (host) await unmount(host);
        popupStore.children = null;
        popupStore.openId = 0;
        target.remove();
        vi.clearAllTimers();
        vi.useRealTimers();
    });
    const openMenu = (openId: number) => {
        popupStore.children = createRawSnippet(() => ({ render: () => `<p>Menu ${openId}</p>` }));
        popupStore.openId = openId;
    };

    openMenu(1);
    host = mount(PopupList, { target });
    flushSync();
    await unmount(host);
    host = undefined;
    await vi.runAllTimersAsync();

    // No host is mounted, so only a leftover listener could clear this menu.
    openMenu(2);
    document.body.click();
    expect(popupStore.children).not.toBeNull();
    expect(popupStore.openId).toBe(2);

    host = mount(PopupList, { target });
    flushSync();
    await vi.runAllTimersAsync();
    expect(target.textContent).toContain("Menu 2");
    document.body.click();
    flushSync();
    expect(popupStore.children).toBeNull();
    expect(popupStore.openId).toBe(0);
    expect(target.textContent).not.toContain("Menu 2");
});
