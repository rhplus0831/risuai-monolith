import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, expect, it, vi } from "vitest";
import { clientName } from "src/ts/network/handoff";
import DeviceNameInput from "./DeviceNameInput.svelte";

const original = get(clientName);
let instance: ReturnType<typeof mount> | undefined;

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    clientName.set(original);
    vi.useRealTimers();
});

function render() {
    vi.useFakeTimers();
    clientName.set("Tablet");
    const target = document.createElement("div");
    instance = mount(DeviceNameInput, { target });
    flushSync();
    const input = target.querySelector("input")!;
    function type(value: string) {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    }
    return { input, type };
}

it("publishes one name for a burst of edits and flushes on change or unmount", async () => {
    const { input, type } = render();
    const names: string[] = [];
    const unsubscribe = clientName.subscribe((name) => names.push(name));
    try {
        for (const name of ["D", "De", "Des", "Desk"]) type(name);
        vi.advanceTimersByTime(500);
        expect(names).toEqual(["Tablet", "Desk"]);
        type("Office");
        input.dispatchEvent(new Event("change", { bubbles: true }));
        expect(get(clientName)).toBe("Office");
        type("Kitchen");
        await unmount(instance!);
        instance = undefined;
        expect(get(clientName)).toBe("Kitchen");
        vi.advanceTimersByTime(500);
        expect(names).toEqual(["Tablet", "Desk", "Office", "Kitchen"]);
    } finally {
        unsubscribe();
    }
});

it("flushes a pending name when the page is hidden", () => {
    const { type } = render();
    type("Kitchen");
    window.dispatchEvent(new Event("pagehide"));
    expect(get(clientName)).toBe("Kitchen");
});

it("does not overwrite a newer name from another tab with a queued edit", () => {
    const { input, type } = render();
    type("Desk");
    clientName.set("Kitchen");
    flushSync();
    vi.advanceTimersByTime(500);
    expect(input.value).toBe("Kitchen");
    expect(get(clientName)).toBe("Kitchen");
});
