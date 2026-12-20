import { flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import { selectMultipleFile } from "src/ts/util";
import { promptConvertion } from "src/ts/process/prompt";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import ToolConversion from "./ToolConversion.svelte";

vi.mock("src/ts/util", async (original) => ({
    ...(await original<typeof import("src/ts/util")>()),
    selectMultipleFile: vi.fn(),
}));
vi.mock("src/ts/process/prompt", async (original) => ({
    ...(await original<typeof import("src/ts/process/prompt")>()),
    promptConvertion: vi.fn(),
}));

/** Mounts the tool and adds `files` through its "Add" button. */
async function openTool(files: { name: string; content: string }[]) {
    vi.useFakeTimers();
    const target = document.body.appendChild(document.createElement("div"));
    const component = mount(ToolConversion, { target });
    onTestFinished(async () => {
        await unmount(component);
        target.remove();
        vi.clearAllMocks();
        vi.useRealTimers();
    });
    vi.mocked(selectMultipleFile).mockResolvedValueOnce(
        files.map(({ name, content }) => ({ name, data: new TextEncoder().encode(content) })),
    );
    const buttons = (label: string) =>
        [...target.querySelectorAll("button")].filter((node) => node.textContent?.trim() === label);
    flushSync();
    buttons("Add")[0].click();
    expect(selectMultipleFile).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    return { target, buttons };
}

it("removes the selected prompt file from the list and conversion input", async () => {
    const content = JSON.stringify({ story_string: "Story", chat_start: "Begin" });
    const { target, buttons } = await openTool([
        { name: "keep.json", content },
        { name: "remove.json", content },
    ]);
    expect(target.textContent).toContain("remove.json");
    buttons("Delete")[1].click();
    flushSync();
    buttons("Run")[0].click();
    expect.soft(target.textContent).not.toContain("remove.json");
    expect(promptConvertion).toHaveBeenCalledExactlyOnceWith([{ name: "keep.json", content, type: "STCONTEXT" }]);
});

it.each([
    ["missing", undefined],
    ["not a list", "temp, top_p"],
])("creates the presets with unset samplers when a parameters file's sampler list is %s", async (_state, samplers) => {
    const real = await vi.importActual<typeof import("src/ts/process/prompt")>("src/ts/process/prompt");
    vi.mocked(promptConvertion).mockImplementationOnce(real.promptConvertion);
    installFlatDatabase({ botPresets: [{ id: "own", name: "Own" }] });
    const before = { presets: settings.presets.length, modelPresets: settings.modelPresets.length };
    const content = JSON.stringify({ temp: 0.7, rep_pen: 1.1, top_p: 0.9, min_length: 0, samplers });
    const { target, buttons } = await openTool([{ name: "parameters.json", content }]);
    expect(target.textContent).toContain("PARAMETERS");

    buttons("Run")[0].click();

    expect(settings.presets).toHaveLength(before.presets + 1);
    expect(settings.modelPresets).toHaveLength(before.modelPresets + 1);
    expect(settings.presets.at(-1)).toMatchObject({ temperature: -1000, top_p: -1000, repetition_penalty: -1000 });
});
