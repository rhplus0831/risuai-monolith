// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/tokenizer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/tokenizer")>()),
    countTokens: vi.fn(async () => 0),
}));
vi.mock("src/lib/SideBars/LoreBook/LoreBookSetting.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Scripts/RegexList.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Scripts/TriggerList.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Toggles.svelte", () => ({ default: () => {} }));
vi.mock("src/ts/storage/characterVersions.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/storage/characterVersions.svelte")>()),
    activateCharacterVersion: vi.fn(),
    deleteCharacterVersion: vi.fn(),
    effectiveCharacterState: vi.fn(),
    extractVersionAsCharacter: vi.fn(),
}));

import type { CharacterVersionMeta } from "../../../shared/characterVersions.ts";
import { normalizeCharacter } from "../../../shared/characters.ts";
import type { ChatRecord } from "../../../shared/chats.ts";
import { language } from "src/lang";
import { alertConfirm, alertInput, alertSelect } from "src/ts/alert";
import { characterSnapshot, selectedCharacter, updateCharacter } from "src/ts/storage/characterStore.svelte";
import {
    activateCharacterVersion,
    deleteCharacterVersion,
    effectiveCharacterState,
    extractVersionAsCharacter,
} from "src/ts/storage/characterVersions.svelte";
import { assembleChats, findChat, selectChat, setChatMeta, trashedChatList } from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { CharConfigSubMenu } from "src/ts/stores.svelte";
import CharConfig from "./CharConfig.svelte";

const chaId = "guide";
const privateId = "private-guide";
const canal = { id: "canal", label: "Canal draft", characterVersion: "", createdAt: 1 } satisfies CharacterVersionMeta;
const river = {
    id: "river",
    label: "River edition",
    characterVersion: "",
    createdAt: 2,
} satisfies CharacterVersionMeta;
const bay = { id: "bay", label: "Bay edition", characterVersion: "", createdAt: 3 } satisfies CharacterVersionMeta;
const strings = language.characterVersions;

let target: HTMLDivElement;
let instance: ReturnType<typeof mount> | undefined;

function chat(id: string, versionId?: string, trashedAt: number | null = null): ChatRecord {
    return {
        id,
        characterId: chaId,
        revision: "r1",
        trashedAt,
        data: {
            id,
            name: id,
            note: "",
            localLore: [],
            message: [],
            ...(versionId === undefined ? {} : { characterVersionId: versionId }),
        },
    };
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    const owner = normalizeCharacter({
        chaId,
        type: "character",
        name: "Travel guide",
        characterVersion: "Current edition",
        versions: [canal, river, bay],
    });
    const chats = [
        chat("latest"),
        chat("canal-chat", "canal"),
        chat("retired-river-chat", "river", 4),
        chat("missing-card-chat", "deleted-card"),
    ];
    installFlatDatabase({
        characters: [
            owner,
            { chaId: "other", type: "character", name: "Other guide" },
            normalizeCharacter({ chaId: privateId, type: "character", name: "Private guide", license: "private" }),
        ],
    });
    assembleChats([owner], chats, [{ characterId: chaId, revision: "o1", ids: chats.map((entry) => entry.id) }]);
    selectCharacter(chaId);
    selectChat(chaId, "latest");
    CharConfigSubMenu.set(6);
    vi.mocked(effectiveCharacterState).mockImplementation(() => ({
        state: "ready",
        character: selectedCharacter()!,
        versionId: canal.id,
    }));
});

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    target?.remove();
    selectCharacter(null);
    CharConfigSubMenu.set(0);
    vi.useRealTimers();
});

function render() {
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(CharConfig, { target });
    flushSync();
}

function findButton(scope: ParentNode, label: string) {
    return [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === label,
    )!;
}

const row = (id: string) => target.querySelector<HTMLElement>(`[data-char-config-version="${id}"]`)!;

async function settle() {
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
}

it("shows a read-only notice for the open chat's snapshot and for a deleted snapshot", () => {
    render();
    const notice = () => target.querySelector("[data-char-config-version-notice]");
    expect(notice()).toBeNull();

    selectChat(chaId, "canal-chat");
    flushSync();
    expect(notice()?.textContent).toContain('This chat uses version "Canal draft"');
    expect(notice()?.textContent).toContain("Edits here change the main version");
    expect(notice()?.querySelector("button, input, textarea, select")).toBeNull();

    selectChat(chaId, "missing-card-chat");
    flushSync();
    expect(notice()?.textContent ?? "").toContain("The version this chat uses was deleted");
});

function selectAlternateGreeting(chatId: string) {
    const head = selectedCharacter()!;
    if (head.type !== "character") throw new Error("Expected a character");
    head.alternateGreetings = ["At the dock"];
    selectChat(chaId, chatId);
    setChatMeta({ chaId, chatId }, { fmIndex: 0 });
    return head;
}

it.each(["latest", "canal-chat"])("keeps the selected greeting in %s when deleting a main-card asset", (chatId) => {
    const head = selectAlternateGreeting(chatId);
    head.additionalAssets = [["Beacon", "assets/beacon.png", "png"]];
    CharConfigSubMenu.set(1);
    render();
    findButton(target, language.additionalAssets).click();
    flushSync();

    const asset = [...target.querySelectorAll("input")].find((input) => input.value === "Beacon")!;
    asset.closest("tr")!.querySelector("button")!.click();
    flushSync();

    expect(head.additionalAssets).toEqual([]);
    expect(findChat({ chaId, chatId })?.fmIndex).toBe(0);
});

it.each([
    { chatId: "latest", expectedIndex: -1 },
    { chatId: "canal-chat", expectedIndex: 0 },
    { chatId: "missing-card-chat", expectedIndex: 0 },
])(
    "deleting a main-card greeting resets $chatId only when it follows the main card",
    async ({ chatId, expectedIndex }) => {
        const head = selectAlternateGreeting(chatId);
        CharConfigSubMenu.set(2);
        render();

        const greeting = [...target.querySelectorAll("textarea")].find((input) => input.value === "At the dock")!;
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        [...greeting.closest("tr")!.querySelectorAll("button")].at(-1)!.click();
        await settle();

        expect(head.alternateGreetings).toEqual([]);
        expect(findChat({ chaId, chatId })?.fmIndex).toBe(expectedIndex);
    },
);

it("shows the restricted editor for a private head and restores Display on return", () => {
    CharConfigSubMenu.set(1);
    render();
    const heading = () => target.querySelector("h2")?.textContent;
    expect(heading()).toBe(language.characterDisplay);

    expect(() => flushSync(() => selectCharacter(privateId))).not.toThrow();
    expect(target.textContent).toContain(language.customNotificationMessage);
    expect(target.querySelector('[placeholder="Character Name"]')).toBeNull();
    expect(heading()).not.toBe(language.characterDisplay);
    expect(get(CharConfigSubMenu)).toBe(1);

    // Private heads show a reduced toolbar with only tabs 0 and 6; tab 6 exposes only remove.
    const tabButtons = target.querySelectorAll("div.flex.mb-2 > button");
    expect(tabButtons).toHaveLength(2);
    tabButtons[1].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flushSync();
    expect(get(CharConfigSubMenu)).toBe(6);
    expect(target.textContent).toContain(language.removeCharacter);
    expect(target.textContent).not.toContain(language.exportCharacter);
    expect(target.textContent).not.toContain("Merge into another character…");
    expect(target.querySelector("[data-char-config-version-history]")).toBeNull();

    // Switching back to a non-allowed tab keeps tab 0 without mutating the store.
    CharConfigSubMenu.set(1);
    flushSync();
    expect(target.textContent).toContain(language.customNotificationMessage);
    expect(get(CharConfigSubMenu)).toBe(1);

    flushSync(() => selectCharacter(chaId));
    expect(heading()).toBe(language.characterDisplay);
});

it("lists the servers a card asked about, a private one too, and asks again about a removed one", () => {
    const answers = () => characterSnapshot(privateId)!.remoteMedia;
    const rows = () => [...target.querySelectorAll("li")].map((row) => row.textContent.replace(/\s+/g, " ").trim());
    const removeLast = () => flushSync(() => [...target.querySelectorAll<HTMLElement>("li button")].at(-1)!.click());
    CharConfigSubMenu.set(0);
    selectCharacter(privateId);
    render();
    expect(rows()).toEqual([]);

    updateCharacter(privateId, { remoteMedia: { allowed: ["a.example"], refused: ["b.example"], quiet: true } });
    flushSync();
    const { allowed, blocked, remove, listTitle } = language.remoteMedia;
    expect(target.textContent).toContain(listTitle);
    expect(rows()).toEqual([`a.example ${allowed} ${remove}`, `b.example ${blocked} ${remove}`]);

    removeLast();
    expect(rows()).toEqual([`a.example ${allowed} ${remove}`]);
    expect(answers()).toEqual({ allowed: ["a.example"], refused: [] });
    removeLast();
    expect(target.textContent).not.toContain(listTitle);
    expect(answers()).toEqual({ allowed: [], refused: [] });
});

it("keeps Display and shows the notice for a private snapshot pinned to a regular head", () => {
    const snapshot = { ...characterSnapshot(chaId)!, name: "Private snapshot", license: "private" };
    vi.mocked(effectiveCharacterState).mockReturnValue({ state: "ready", character: snapshot, versionId: canal.id });
    CharConfigSubMenu.set(1);
    render();

    flushSync(() => selectChat(chaId, "canal-chat"));

    expect(target.querySelector("[data-char-config-version-notice]")?.textContent).toContain(canal.label);
    expect(target.querySelector("h2")?.textContent).toBe(language.characterDisplay);
    expect(get(CharConfigSubMenu)).toBe(1);
});

it("opens the merge dialog from the share tab with the character being edited as the source", () => {
    render();
    findButton(target, "Merge into another character…").click();
    flushSync();

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector("h2")?.textContent).toBe("Merge as a new version");
    expect(dialog?.querySelector("[data-merge-source-name]")?.textContent).toBe("Travel guide");
});

it("lists newest versions first, counts trashed chats, and only enables deletion for an unused version", async () => {
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    vi.mocked(deleteCharacterVersion).mockResolvedValueOnce({ characterId: chaId, revision: "r2" });
    render();

    expect(trashedChatList(chaId).map((entry) => entry.id)).toEqual(["retired-river-chat"]);
    expect(target.querySelector("h2")?.textContent).toBe("Version history");
    const entries = [...target.querySelectorAll<HTMLElement>("[data-char-config-version]")];
    expect(entries.map((entry) => entry.dataset.charConfigVersion)).toEqual(["bay", "river", "canal"]);
    expect(row("bay").textContent).toContain("Used by 0 chats");
    expect(row("river").textContent).toContain("Used by 1 chat");
    expect(row("canal").textContent).toContain("Used by 1 chat");

    const trashedUse = findButton(row("river"), "Delete");
    expect(trashedUse.disabled).toBe(true);
    expect(findButton(row("canal"), "Delete").disabled).toBe(true);
    trashedUse.click();
    expect(deleteCharacterVersion).not.toHaveBeenCalled();

    const unused = findButton(row("bay"), "Delete");
    expect(unused.disabled).toBe(false);
    unused.click();
    await settle();
    expect(deleteCharacterVersion).toHaveBeenCalledExactlyOnceWith({ characterId: "guide", versionId: "bay" });
});

it("clones the chosen snapshot as a separate character", async () => {
    vi.mocked(extractVersionAsCharacter).mockResolvedValueOnce("cloned-guide");
    render();

    findButton(row("canal"), "Clone as separate character").click();
    await settle();

    expect(extractVersionAsCharacter).toHaveBeenCalledExactlyOnceWith("guide", "canal");
});

it.each([
    { choice: "keep existing chats on the current card", selectedOption: "0", pinUnpinnedChats: true },
    { choice: "move existing chats to the promoted version", selectedOption: "1", pinUnpinnedChats: false },
])("makes a snapshot the main version and can $choice", async ({ selectedOption, pinUnpinnedChats }) => {
    selectedCharacter()!.additionalData!.character_version = "  Edited edition  ";
    vi.mocked(alertSelect).mockResolvedValueOnce(selectedOption);
    vi.mocked(alertInput).mockResolvedValueOnce("Before promotion");
    vi.mocked(activateCharacterVersion).mockResolvedValueOnce({
        characterId: chaId,
        revision: "r2",
        version: { id: "saved-head", label: "Before promotion", characterVersion: "Current edition", createdAt: 4 },
    });
    render();

    findButton(row("river"), "Make main version").click();
    await settle();

    expect(alertSelect).toHaveBeenCalledExactlyOnceWith(
        [strings.activateKeepChats, strings.activateMoveChats],
        expect.stringContaining("River edition"),
    );
    expect(alertInput).toHaveBeenCalledExactlyOnceWith(strings.activateLabel, undefined, "Edited edition");
    expect(activateCharacterVersion).toHaveBeenCalledExactlyOnceWith({
        characterId: "guide",
        versionId: "river",
        snapshotLabel: "Before promotion",
        pinUnpinnedChats,
    });
});

it.each([false, true])("asks again when an override changes during activation (confirm %s)", async (confirm) => {
    vi.mocked(alertSelect).mockResolvedValueOnce("1");
    vi.mocked(alertInput).mockResolvedValueOnce("Before promotion");
    vi.mocked(alertConfirm).mockResolvedValueOnce(true).mockResolvedValueOnce(confirm);
    const chats = [{ chatId: "latest", name: "Port", entries: [{ id: "bell", name: "Bell" }] }];
    vi.mocked(activateCharacterVersion)
        .mockResolvedValueOnce({ error: "chatLoreOverrideOrphaned", chats, pruneToken: "first" })
        .mockResolvedValueOnce({ error: "chatLoreOverrideOrphaned", chats, pruneToken: "second" });
    if (confirm) {
        vi.mocked(activateCharacterVersion).mockResolvedValueOnce({ characterId: chaId, revision: "r2", version: bay });
    }
    render();
    findButton(row("river"), "Make main version").click();
    await settle();

    expect(alertConfirm).toHaveBeenCalledTimes(2);
    expect(alertConfirm).toHaveBeenNthCalledWith(1, expect.stringContaining("Port: Bell"));
    expect(alertConfirm).toHaveBeenNthCalledWith(2, expect.stringContaining("overrides changed"));
    expect(activateCharacterVersion).toHaveBeenNthCalledWith(2, expect.objectContaining({ pruneToken: "first" }));
    expect(activateCharacterVersion).toHaveBeenCalledTimes(confirm ? 3 : 2);
    if (confirm) {
        expect(activateCharacterVersion).toHaveBeenLastCalledWith(expect.objectContaining({ pruneToken: "second" }));
    }
});
