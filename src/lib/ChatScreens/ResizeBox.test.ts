import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { expect, it, onTestFinished, vi } from "vitest";
import { ViewBoxsize } from "src/ts/stores.svelte";
import ResizeBox from "./ResizeBox.svelte";

vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());

function mountPortrait(pointerType: string) {
    ViewBoxsize.set({ width: 200, height: 100 });
    const target = document.createElement("div");
    document.body.append(target);
    const instance = mount(ResizeBox, { target });
    onTestFinished(async () => {
        await unmount(instance);
        target.remove();
    });
    flushSync();
    const handle = target.querySelector<HTMLElement>(".resize-handle")!;
    const box = handle.parentElement!;
    Object.defineProperties(box, { clientWidth: { value: 200 }, clientHeight: { value: 100 } });
    handle.setPointerCapture = vi.fn();
    function send(type: string, clientX: number, clientY: number, pointerId = 1) {
        handle.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, pointerId, clientX, clientY }));
        flushSync();
    }
    return { box, handle, send };
}

it.each(["mouse", "touch"])("follows the bottom-left handle on each axis during a %s drag", (pointerType) => {
    const { box, send } = mountPortrait(pointerType);
    send("pointerdown", 40, 92);
    send("pointermove", 40, 122);
    expect(box.style.height).toBe("130px");
    expect(box.style.width).toBe("200px");
    send("pointermove", 40, 62);
    expect(box.style.height).toBe("70px");
    send("pointermove", 10, 62);
    expect(box.style.width).toBe("230px");
    expect(box.style.height).toBe("70px");
    send("pointerup", 10, 62);
    send("pointermove", 40, 92);
    expect(get(ViewBoxsize)).toEqual({ width: 230, height: 70 });
});

it("captures only the resizing pointer and leaves window touch scrolling alone", () => {
    const listeners = vi.spyOn(window, "addEventListener");
    onTestFinished(() => listeners.mockRestore());
    const { handle, send } = mountPortrait("touch");
    expect(listeners.mock.calls.filter(([type]) => type === "touchmove")).toHaveLength(0);
    send("pointerdown", 40, 40);
    expect(handle.setPointerCapture).toHaveBeenCalledWith(1);
    send("pointermove", 10, 10);
    expect(get(ViewBoxsize)).toEqual({ width: 230, height: 70 });
    send("pointermove", 5, 5, 2);
    expect(get(ViewBoxsize)).toEqual({ width: 230, height: 70 });
    send("pointercancel", 10, 10);
    send("pointermove", 0, 0);
    expect(get(ViewBoxsize)).toEqual({ width: 230, height: 70 });
});

it("ends a drag on lost capture and lets a different pointer resize", () => {
    const { send } = mountPortrait("touch");
    send("pointerdown", 40, 40);
    send("lostpointercapture", 40, 40);
    send("pointermove", 10, 10);
    expect(get(ViewBoxsize)).toEqual({ width: 200, height: 100 });

    send("pointerdown", 30, 30, 2);
    send("pointermove", 10, 40, 2);
    expect(get(ViewBoxsize)).toEqual({ width: 220, height: 110 });
});
