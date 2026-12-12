// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/characters", async () =>
    (await import("src/ts/tests/characterCatalogMock")).createCharacterCatalogMock(),
);
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/storage/characterVersions.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/storage/characterVersions.svelte")>()),
    mergeCharacterVersions: vi.fn(),
}));

import type {
    CharacterVersionMergeAnswer,
    CharacterVersionOrphanedOverrides,
} from "../../../shared/characterVersions.ts";
import { removeChar } from "src/ts/characters";
import { updateCharacter } from "src/ts/storage/characterStore.svelte";
import { mergeCharacterVersions } from "src/ts/storage/characterVersions.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import CharacterVersionMergeDialog from "./CharacterVersionMergeDialog.svelte";

const source = { chaId: "import", name: "Imported guide", type: "character" };
const harbor = { chaId: "harbor", name: "Harbor guide", type: "character", characterVersion: "  Release 2  " };
const inland = {
    chaId: "inland",
    name: "Inland guide",
    type: "character",
    characterVersion: "   ",
    versions: [
        { id: "draft", label: "Draft", characterVersion: "", createdAt: 1 },
        { id: "field", label: "Field notes", characterVersion: "", createdAt: 2 },
    ],
};
const orphaned: CharacterVersionOrphanedOverrides = {
    error: "chatLoreOverrideOrphaned",
    chats: [{ chatId: "crossing", name: "Morning crossing", entries: [{ id: "signals", name: "Lantern signals" }] }],
    pruneToken: "first",
};
const success = (label: string): CharacterVersionMergeAnswer => ({
    characterId: harbor.chaId,
    revision: "r2",
    version: { id: "previous", label, characterVersion: "Release 2", createdAt: 3 },
});

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLDivElement;

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    installFlatDatabase({
        characters: [
            source,
            harbor,
            inland,
            { chaId: "group", name: "Crew", type: "group" },
            { chaId: "trashed", name: "Retired guide", type: "character", trashTime: 1 },
        ],
    });
});

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    target?.remove();
    vi.useRealTimers();
});

function render() {
    const close = vi.fn();
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(CharacterVersionMergeDialog, { target, props: { sourceChaId: source.chaId, close } });
    flushSync();
    return close;
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const snapshotLabel = () => dialog().querySelector<HTMLInputElement>("[data-merge-label]")!;

function selectTarget(id: string) {
    dialog().querySelector<HTMLButtonElement>(`[data-merge-target="${id}"]`)!.click();
    flushSync();
}

function click(label: string) {
    [...dialog().querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!.click();
    flushSync();
}

async function settle() {
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
}

it("offers only eligible targets and names the saved card from its trimmed version or the next version number", () => {
    render();

    const targetIds = [...dialog().querySelectorAll<HTMLButtonElement>("[data-merge-target]")].map(
        (candidate) => candidate.dataset.mergeTarget,
    );
    expect(targetIds.sort()).toEqual(["harbor", "inland"]);

    selectTarget("harbor");
    expect(snapshotLabel().value).toBe("Release 2");
    selectTarget("inland");
    expect(snapshotLabel().value).toBe("v3");
});

it("shows the edited version and respects an explicitly cleared version", () => {
    render();
    flushSync(() => {
        updateCharacter("harbor", { additionalData: { character_version: "  Release 3  " } });
        updateCharacter("inland", { characterVersion: "Old", additionalData: { character_version: "" } });
    });
    expect(dialog().querySelector('[data-merge-target="harbor"]')?.textContent).toContain("Release 3");
    selectTarget("harbor");
    expect(snapshotLabel().value).toBe("Release 3");
    selectTarget("inland");
    expect(snapshotLabel().value).toBe("v3");
});

it("merges with the entered label and pins chats by default, then offers the existing trash action", async () => {
    vi.mocked(mergeCharacterVersions).mockResolvedValueOnce(success("Before import"));
    const close = render();
    selectTarget("harbor");
    const input = snapshotLabel();
    input.value = "Before import";
    input.dispatchEvent(new Event("input", { bubbles: true }));

    click("Merge");
    await settle();

    expect(mergeCharacterVersions).toHaveBeenCalledExactlyOnceWith({
        sourceChaId: "import",
        targetChaId: "harbor",
        snapshotLabel: "Before import",
        existingChatsMode: "pinPrevious",
    });
    expect(dialog().querySelector('[role="status"]')?.textContent).toContain("Before import");
    expect(removeChar).not.toHaveBeenCalled();

    // The mocked Character Trash action returns without moving the source, as it does after a decline.
    click("Move source to trash");
    await settle();
    expect(removeChar).toHaveBeenCalledExactlyOnceWith("import", "Imported guide");
    expect(close).not.toHaveBeenCalled();
    click("Keep and close");
    expect(close).toHaveBeenCalledTimes(1);
    expect(removeChar).toHaveBeenCalledTimes(1);
});

it.each([
    {
        action: "Remove overrides and move",
        retry: { existingChatsMode: "followLatest", pruneToken: "first" },
    },
    { action: "Keep chats on previous version", retry: { existingChatsMode: "pinPrevious" } },
])("offers $action after a merge would orphan a chat's lore overrides", async ({ action, retry }) => {
    vi.mocked(mergeCharacterVersions).mockResolvedValueOnce(orphaned).mockResolvedValueOnce(success("Release 2"));
    render();
    selectTarget("harbor");
    dialog().querySelector<HTMLInputElement>('input[type="radio"][value="followLatest"]')!.click();
    flushSync();
    click("Merge");
    await settle();

    const request = { sourceChaId: "import", targetChaId: "harbor", snapshotLabel: "Release 2" };
    expect(mergeCharacterVersions).toHaveBeenCalledExactlyOnceWith({ ...request, existingChatsMode: "followLatest" });
    expect(dialog().textContent).toContain("Morning crossing");
    expect(dialog().textContent).toContain("Lantern signals");
    expect(removeChar).not.toHaveBeenCalled();

    click(action);
    await settle();
    expect(mergeCharacterVersions).toHaveBeenCalledTimes(2);
    expect(mergeCharacterVersions).toHaveBeenLastCalledWith({ ...request, ...retry });
});

it("warns again when the overrides changed and submits only the newly confirmed preview", async () => {
    vi.mocked(mergeCharacterVersions)
        .mockResolvedValueOnce(orphaned)
        .mockResolvedValueOnce({
            ...orphaned,
            chats: [...orphaned.chats, { chatId: "port", name: "Port", entries: [{ id: "bell", name: "Bell" }] }],
            pruneToken: "second",
        })
        .mockResolvedValueOnce(success("Release 2"));
    render();
    selectTarget("harbor");
    dialog().querySelector<HTMLInputElement>('input[type="radio"][value="followLatest"]')!.click();
    flushSync();
    click("Merge");
    await settle();
    click("Remove overrides and move");
    await settle();

    expect(mergeCharacterVersions).toHaveBeenCalledTimes(2);
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("overrides changed");
    expect(dialog().textContent).toContain("Port");
    expect(dialog().textContent).toContain("Bell");
    click("Remove overrides and move");
    await settle();
    expect(mergeCharacterVersions).toHaveBeenLastCalledWith(expect.objectContaining({ pruneToken: "second" }));
    expect(dialog().querySelector('[role="status"]')).not.toBeNull();
});
