// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/storage/characterVersions.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/storage/characterVersions.svelte")>()),
    effectiveCharacterState: vi.fn(),
    loadCharacterVersion: vi.fn(),
    resolveEffectiveCharacter: vi.fn(),
}));
vi.mock("src/ts/storage/chatStore.svelte", async (importOriginal) => {
    const actual = await importOriginal<typeof import("src/ts/storage/chatStore.svelte")>();
    return { ...actual, setChatMeta: vi.fn(actual.setChatMeta) };
});

import type { CharacterVersion, CharacterVersionMeta } from "../../../shared/characterVersions.ts";
import { normalizeCharacter } from "../../../shared/characters.ts";
import type { ChatLoreOverride, character, loreBook } from "../../../shared/database.ts";
import { language } from "src/lang";
import { alertConfirm, alertError } from "src/ts/alert";
import { characterList } from "src/ts/storage/characterStore.svelte";
import {
    effectiveCharacterState,
    loadCharacterVersion,
    resolveEffectiveCharacter,
} from "src/ts/storage/characterVersions.svelte";
import { findChat, setChatMeta } from "src/ts/storage/chatStore.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import ChatBindingPanel from "./ChatBindingPanel.svelte";

const ref = { chaId: "guide", chatId: "journey" };
const earlier = {
    id: "harbor",
    label: "Harbor pilot",
    characterVersion: "",
    createdAt: 1,
} satisfies CharacterVersionMeta;
const deletedId = "deleted-card";
const sharedGreeting = "Welcome aboard.";

function lore(id: string, comment: string): loreBook {
    return {
        id,
        comment,
        key: id,
        secondkey: "",
        content: "Original",
        insertorder: 0,
        mode: "normal",
        alwaysActive: false,
        selective: false,
    };
}

const map = lore("map", "Map of the bay");
const lantern = lore("lantern", "Lantern signals");
const editedMap = { entry: { ...map, content: "Use the eastern channel." }, off: false } satisfies ChatLoreOverride;
const mutedLantern = { entry: lantern, off: true } satisfies ChatLoreOverride;
const snapshot: CharacterVersion = {
    id: earlier.id,
    characterId: ref.chaId,
    label: earlier.label,
    createdAt: earlier.createdAt,
    card: normalizeCharacter({
        firstMessage: "Welcome to the harbor.",
        alternateGreetings: ["Prepare to dock.", sharedGreeting],
        globalLore: [map],
    } as character),
};

let target: HTMLDivElement;
let instance: ReturnType<typeof mount> | undefined;

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.mocked(loadCharacterVersion).mockResolvedValue(snapshot);
    vi.mocked(effectiveCharacterState).mockImplementation(() => ({
        state: "ready",
        character: characterList().find((entry) => entry?.chaId === ref.chaId)!,
        versionId: earlier.id,
    }));
});

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    target?.remove();
    vi.useRealTimers();
});

function render({
    versions = [earlier],
    pin,
    overrides = [],
}: { versions?: CharacterVersionMeta[]; pin?: string; overrides?: ChatLoreOverride[] } = {}) {
    installFlatDatabaseWithChats({
        characters: [
            {
                ...normalizeCharacter({
                    type: "character",
                    chaId: ref.chaId,
                    name: "Guide",
                    // Guessing that a deleted pin used the head would change the index even when switching to the head.
                    firstMessage: pin === deletedId ? sharedGreeting : "Welcome to the coast.",
                    alternateGreetings: [sharedGreeting],
                    globalLore: [map, lantern],
                    versions,
                }),
                chats: [
                    {
                        id: ref.chatId,
                        name: "Journey",
                        note: "",
                        localLore: [],
                        message: [],
                        fmIndex: 0,
                        loreOverrides: overrides,
                        ...(pin === undefined ? {} : { characterVersionId: pin }),
                    },
                ],
            },
        ],
    });
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(ChatBindingPanel, { target, props: { chatRef: ref } });
    flushSync();
}

const row = () => target.querySelector<HTMLButtonElement>("[data-chat-binding-version]");
const picker = () => target.querySelector("[data-chat-binding-version-picker]");
function choose(label: string) {
    [...picker()!.querySelectorAll("button")]
        .find((button) => button.querySelector("span")?.textContent?.trim() === label)!
        .click();
}

/** A confirmation the test answers when it chooses. */
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

async function settle() {
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
}

it("omits the Character version row for an unpinned chat without stored versions", () => {
    render({ versions: [] });

    expect(target.querySelector("[data-chat-binding-panel]")).not.toBeNull();
    expect(row()).toBeNull();
    expect(target.textContent).not.toContain("Character version");
});

it("can return a deleted pin to Latest even when no stored versions remain", async () => {
    vi.mocked(resolveEffectiveCharacter).mockResolvedValue({ missingVersionId: deletedId });
    render({ versions: [], pin: deletedId, overrides: [editedMap] });
    expect(row()).not.toBeNull();
    expect(row()!.textContent).toContain("Deleted");
    row()!.click();
    flushSync();
    choose("Latest version");
    await settle();

    expect(findChat(ref)).not.toHaveProperty("characterVersionId");
    expect(findChat(ref)).toMatchObject({ fmIndex: 0, loreOverrides: [editedMap] });
    expect(row()).toBeNull();
});

it.each(["version list", "snapshot cache"])(
    "keeps the greeting and overrides if the %s reports deletion during confirmation",
    async (changed) => {
        render({ overrides: [editedMap, mutedLantern] });
        row()!.click();
        flushSync();
        const accept = deferred<boolean>();
        vi.mocked(alertConfirm).mockReturnValueOnce(accept.promise);
        choose("Harbor pilot");
        await settle();
        expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Lantern signals"));

        if (changed === "version list") {
            const head = characterList().find((entry) => entry?.chaId === ref.chaId)!;
            if (head.type !== "character") throw new Error("Expected a character");
            head.versions = [];
            flushSync();
            expect(row()).toBeNull();
        } else {
            // The deletion can reach the cache before the updated owner has loaded.
            vi.mocked(loadCharacterVersion).mockResolvedValue(null);
        }
        accept.resolve(true);
        await settle();

        expect(setChatMeta).not.toHaveBeenCalled();
        expect(findChat(ref)).not.toHaveProperty("characterVersionId");
        expect(findChat(ref)).toMatchObject({ fmIndex: 0, loreOverrides: [editedMap, mutedLantern] });
        expect(alertError).toHaveBeenCalledWith(language.characterVersions.versionDeleted);
    },
);

it("switches Latest version to a named snapshot, preserving the greeting and pruning only with consent in one write", async () => {
    render({ overrides: [editedMap, mutedLantern] });
    expect(row()?.textContent).toContain("Character version");
    expect(row()?.textContent).toContain("Latest version");
    expect(picker()).toBeNull();
    row()!.click();
    flushSync();

    const decline = deferred<boolean>();
    vi.mocked(alertConfirm).mockReturnValueOnce(decline.promise);
    choose("Harbor pilot");
    await settle();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Lantern signals"));
    expect(setChatMeta).not.toHaveBeenCalled();

    decline.resolve(false);
    await settle();
    expect(setChatMeta).not.toHaveBeenCalled();
    expect(row()?.textContent).toContain("Latest version");
    expect(findChat(ref)).toMatchObject({ fmIndex: 0, loreOverrides: [editedMap, mutedLantern] });

    const accept = deferred<boolean>();
    vi.mocked(alertConfirm).mockReturnValueOnce(accept.promise);
    if (!picker()) {
        row()!.click();
        flushSync();
    }
    choose("Harbor pilot");
    await settle();
    expect(setChatMeta).not.toHaveBeenCalled();

    accept.resolve(true);
    await settle();
    // The greeting is alternate 0 on the head and alternate 1 on Harbor pilot.
    expect(setChatMeta).toHaveBeenCalledExactlyOnceWith(
        ref,
        { characterVersionId: "harbor", fmIndex: 1, loreOverrides: [editedMap] },
        [],
    );
    expect(row()?.textContent).toContain("Harbor pilot");
});

it.each([
    { destination: "Latest version", expectedPin: undefined },
    { destination: "Harbor pilot", expectedPin: "harbor" },
])(
    "shows a deleted pin in red and can switch to $destination without changing the greeting index",
    async ({ destination, expectedPin }) => {
        vi.mocked(resolveEffectiveCharacter).mockResolvedValue({ missingVersionId: deletedId });
        render({ pin: deletedId });

        expect(row()?.textContent).toContain("Character version");
        const deleted = [...row()!.querySelectorAll("span")].find((span) => span.textContent?.trim() === "Deleted");
        expect(deleted?.classList.contains("text-draculared")).toBe(true);
        row()!.click();
        flushSync();
        choose(destination);
        await settle();

        expect(setChatMeta).toHaveBeenCalledTimes(1);
        const chat = findChat(ref)!;
        expect(chat.fmIndex).toBe(0);
        if (expectedPin === undefined) {
            expect(chat).not.toHaveProperty("characterVersionId");
        } else {
            expect(chat.characterVersionId).toBe(expectedPin);
        }
        expect(row()?.textContent).toContain(destination);
    },
);
