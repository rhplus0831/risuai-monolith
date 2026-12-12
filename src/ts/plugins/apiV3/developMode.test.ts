import { afterEach, expect, it, vi } from "vitest";
import { importPlugin } from "../plugins.svelte";
import { hotReloadPluginFiles } from "./developMode";

vi.mock("../plugins.svelte", () => ({ importPlugin: vi.fn() }));
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/util", () => ({ sleep: (delay: number) => new Promise((resolve) => setTimeout(resolve, delay)) }));

afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it("polls each distinct file once even when the picker returns another handle to the same entry", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    let lastModified = 1;
    const handle = (id: string) => ({
        id,
        isSameEntry: async (other: { id: string }) => other.id === id,
        getFile: vi.fn(async () => ({ name: "same-name.js", lastModified, text: async () => id })),
    });
    const files = [handle("first"), handle("first"), handle("second")];
    const picks = [...files];
    vi.stubGlobal("showOpenFilePicker", async () => [picks.shift()]);
    files.forEach(() => void hotReloadPluginFiles());
    await vi.advanceTimersByTimeAsync(0);
    lastModified++;
    await vi.advanceTimersByTimeAsync(500);
    expect(files.map((file) => file.getFile.mock.calls.length)).toEqual([2, 0, 2]);
    expect(vi.mocked(importPlugin).mock.calls.map(([code]) => code)).toEqual(["first", "second", "first", "second"]);
});
