import { flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import { selectMultipleFile } from "src/ts/util";
import { promptConvertion } from "src/ts/process/prompt";
import ToolConversion from "./ToolConversion.svelte";

vi.mock("src/ts/util", async (original) => ({
    ...(await original<typeof import("src/ts/util")>()),
    selectMultipleFile: vi.fn(),
}));
vi.mock("src/ts/process/prompt", async (original) => ({
    ...(await original<typeof import("src/ts/process/prompt")>()),
    promptConvertion: vi.fn(),
}));

it("removes the selected prompt file from the list and conversion input", async () => {
    vi.useFakeTimers();
    const target = document.body.appendChild(document.createElement("div"));
    const component = mount(ToolConversion, { target });
    onTestFinished(async () => {
        await unmount(component);
        target.remove();
        vi.useRealTimers();
    });
    const content = JSON.stringify({ story_string: "Story", chat_start: "Begin" });
    const data = new TextEncoder().encode(content);
    vi.mocked(selectMultipleFile).mockResolvedValueOnce([
        { name: "keep.json", data },
        { name: "remove.json", data },
    ]);
    const buttons = (label: string) =>
        [...target.querySelectorAll("button")].filter((node) => node.textContent?.trim() === label);
    flushSync();
    buttons("Add")[0].click();
    expect(selectMultipleFile).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(target.textContent).toContain("remove.json");
    buttons("Delete")[1].click();
    flushSync();
    buttons("Run")[0].click();
    expect.soft(target.textContent).not.toContain("remove.json");
    expect(promptConvertion).toHaveBeenCalledExactlyOnceWith([{ name: "keep.json", content, type: "STCONTEXT" }]);
});
