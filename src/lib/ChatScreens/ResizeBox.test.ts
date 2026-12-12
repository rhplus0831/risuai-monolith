import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { expect, it, vi } from "vitest";
import { ViewBoxsize } from "src/ts/stores.svelte";
import ResizeBox from "./ResizeBox.svelte";

vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());

it("captures only the resizing pointer and leaves window touch scrolling alone", async ({ onTestFinished }) => {
    const listeners = vi.spyOn(window, "addEventListener");
    const target = document.createElement("div");
    document.body.append(target);
    const instance = mount(ResizeBox, { target });
    onTestFinished(async () => {
        listeners.mockRestore();
        await unmount(instance);
        target.remove();
    });
    flushSync();
    expect(listeners.mock.calls.filter(([type]) => type === "touchmove")).toHaveLength(0);
    const handle = target.querySelector<HTMLElement>(".resize-handle")!;
    Object.defineProperties(handle.parentElement!, { clientWidth: { value: 200 }, clientHeight: { value: 100 } });
    handle.setPointerCapture = vi.fn();
    const send = (type: string, clientX: number, pointerId = 1) =>
        handle.dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerType: "touch", pointerId, clientX, clientY: clientX }),
        );
    send("pointerdown", 40);
    expect(handle.setPointerCapture).toHaveBeenCalledWith(1);
    send("pointermove", 10);
    expect(get(ViewBoxsize)).toEqual({ width: 230, height: 130 });
    send("pointermove", 5, 2);
    expect(get(ViewBoxsize)).toEqual({ width: 230, height: 130 });
    send("pointercancel", 10);
    send("pointermove", 0);
    expect(get(ViewBoxsize)).toEqual({ width: 230, height: 130 });
});
