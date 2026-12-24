// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { alertConfirm } from "src/ts/alert";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import type { CustomModel } from "../../../../../shared/database.ts";
import { normalizeModelProfile } from "../../../../../shared/presets.ts";
import CustomModelsSettings from "./CustomModelsSettings.svelte";

const model = (id: string, name: string): CustomModel => ({
    id: `xcustom:::${id}`,
    internalId: `${id}-model`,
    url: `https://${id}.test/v1`,
    tokenizer: 0,
    format: 0,
    name,
    params: "temperature=0.7",
    flags: [],
});
const names = () => settings.customModels.map(({ name }) => name);
let target: HTMLDivElement;
let component: ReturnType<typeof mount>;

/** Presses the trash of the row with this name. */
function pressTrash(name: string) {
    const row = [...target.querySelectorAll("button")].find(
        (button) => button.querySelector(":scope > span")?.textContent === name,
    )!;
    row.querySelector<HTMLButtonElement>("button:has(.lucide-trash)")!.click();
    flushSync();
}

beforeEach(() => {
    vi.mocked(alertConfirm).mockReset();
    installFlatDatabase({
        characters: [],
        customModels: [model("harbor", "Harbor"), model("dock", "Dock")],
        modelProfiles: [
            normalizeModelProfile({ id: "p1", name: "Main connection", modelId: "xcustom:::harbor" }),
            normalizeModelProfile({ id: "p2", name: "Other connection", modelId: "gpt-5.5" }),
        ],
    });
    target = document.body.appendChild(document.createElement("div"));
    component = mount(CustomModelsSettings, { target, props: { noAccordion: true } });
    flushSync();
});

afterEach(async () => {
    await unmount(component);
    target.remove();
});

it.each([
    { answer: false, expected: ["Dock", "Harbor"] },
    { answer: true, expected: ["Dock"] },
])("asks before a definition is deleted and names the connections using it (answer: $answer)", async (row) => {
    let answer!: (confirmed: boolean) => void;
    vi.mocked(alertConfirm).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    pressTrash("Harbor");
    expect(names()).toEqual(["Harbor", "Dock"]);
    expect(alertConfirm).toHaveBeenCalledOnce();
    const question = vi.mocked(alertConfirm).mock.lastCall![0];
    expect(question).toContain("Harbor");
    expect(question).toContain("Main connection");
    expect(question).not.toContain("Other connection");

    // The list can be reordered elsewhere while the question is open.
    settings.customModels = settings.customModels.toReversed();
    answer(row.answer);
    await tick();
    expect(names()).toEqual(row.expected);
});

it("deletes a definition without any text at once", () => {
    target.querySelector<HTMLButtonElement>("button:has(> .lucide-plus)")!.click();
    flushSync();
    expect(names()).toEqual(["Harbor", "Dock", ""]);
    pressTrash("");
    expect(alertConfirm).not.toHaveBeenCalled();
    expect(names()).toEqual(["Harbor", "Dock"]);
});
