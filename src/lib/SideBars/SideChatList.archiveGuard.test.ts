// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Post-await archive guards for `SideChatList.svelte`: when a character becomes an archived group
// while the chat options dialog or chat copy source load is pending (or before clicking New Chat),
// no chat or copy is created.

const alerts = vi.hoisted(() => ({
    nextOption: null as (() => Promise<number>) | null,
}));

vi.mock("sortablejs/modular/sortable.core.esm.js", () => ({
    default: class Sortable {
        destroy() {}
        option() {}
        static create() {
            return new Sortable();
        }
    },
}));

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertChatOptions: vi.fn(async () => (alerts.nextOption ? await alerts.nextOption() : NaN)),
    }),
);
vi.mock("src/ts/characters", () => ({
    importChat: vi.fn(),
    exportChat: vi.fn(),
    exportAllChats: vi.fn(),
    createBlankChar: vi.fn(),
    getCharImage: vi.fn(),
}));
vi.mock("src/ts/process/modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: vi.fn(() => []),
    getModuleLorebooks: vi.fn(() => []),
    getModuleAssets: vi.fn(() => []),
}));
vi.mock("src/ts/parser/parser.svelte", () => ({ risuChatParser: vi.fn((text: string) => text) }));
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        createChatCopyName: (name: string, type: string) => `${name} (${type})`,
    }),
);

import { normalizeModelPreset, normalizeModelProfile } from "../../../shared/presets.ts";
import { language } from "src/lang";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { applyRawCharacter } from "src/ts/storage/records.svelte";
import { selectCharacter, selectModelPreset, selectPersona, selectPreset } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { memoPanelOpen } from "src/ts/stores.svelte";
import SideChatList from "./SideChatList.svelte";

const mounted: ReturnType<typeof mount>[] = [];

async function flushAsync() {
    for (let i = 0; i < 6; i++) {
        await Promise.resolve();
        await tick();
    }
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

function archiveCharacter(chaId: string) {
    applyRawCharacter(chaId, {
        chaId,
        type: "group",
        name: "Archived C",
        characters: [],
        chatPage: 0,
    });
}

function renderSide(chaId: string) {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const chara = characterList().find((entry) => entry?.chaId === chaId)!;
    mounted.push(mount(SideChatList, { target, props: { chara } }));
    flushSync();
    const newChat = () =>
        [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === language.newChat)!;
    const options = (name: string) => {
        const row = [...target.querySelectorAll<HTMLButtonElement>("[data-risu-chat-idx]")].find((entry) =>
            entry.textContent?.includes(name),
        )!;
        return [...row.querySelectorAll<HTMLElement>('[role="button"]')][0];
    };
    return { target, newChat, options };
}

describe("SideChatList archive guards across awaits", () => {
    beforeEach(() => {
        alerts.nextOption = null;
        memoPanelOpen.set(false);
        sessionStorage.clear();
        localStorage.clear();
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "c",
                    type: "character",
                    name: "C",
                    firstMessage: "Hello",
                    chatPage: 0,
                    chats: [
                        {
                            id: "k",
                            name: "Chat K",
                            note: "",
                            localLore: [],
                            message: [{ role: "char", data: "hi", chatId: "m-k" }],
                            modelPresetId: "m1",
                            promptPresetId: "p1",
                            bindedPersona: "u1",
                        },
                    ],
                },
            ],
            botPresets: [{ id: "p1", name: "Prompt One" }],
            modelPresets: [normalizeModelPreset({ name: "Model One", mainSlot: { profileId: "gpt" } }, { id: "m1" })],
            modelProfiles: [normalizeModelProfile({ id: "gpt", name: "GPT", modelId: "gpt4o" })],
            personas: [{ id: "u1", name: "Ann", icon: "", note: "", personaPrompt: "" }],
        } as any);
        selectPreset("p1");
        selectModelPreset("m1");
        selectPersona("u1");
        selectCharacter(null);
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
        document.body.replaceChildren();
    });

    it.each([
        { label: "full copy", option: 0 },
        { label: "settings copy", option: 1 },
    ])(
        "refuses $label when the owner becomes an archived group while the options dialog is open",
        async ({ option }) => {
            const dialog = deferred<number>();
            alerts.nextOption = () => dialog.promise;

            const side = renderSide("c");
            side.options("Chat K").click();
            archiveCharacter("c");
            dialog.resolve(option);
            await flushAsync();

            expect(chatStore.chatList("c").map((entry) => entry.id)).toEqual(["k"]);
        },
    );

    it.each([
        { label: "full copy", option: 0 },
        { label: "settings copy", option: 1 },
    ])("refuses $label when the owner becomes an archived group while loading the copy source", async ({ option }) => {
        alerts.nextOption = async () => option;
        const load = deferred<Awaited<ReturnType<typeof chatStore.ensureChatLoaded>>>();
        const read = vi
            .spyOn(chatStore, option === 0 ? "ensureChatLoaded" : "ensureChatWindowLoaded")
            .mockReturnValueOnce(load.promise);
        const ref = { chaId: "c", chatId: "k" };

        const side = renderSide("c");
        side.options("Chat K").click();
        await flushAsync();
        expect(read).toHaveBeenCalledExactlyOnceWith(ref);
        expect(chatStore.hasChatPin(ref)).toBe(true);

        archiveCharacter("c");
        load.resolve(chatStore.findChat(ref));
        await flushAsync();

        expect(chatStore.hasChatPin(ref)).toBe(false);
        expect(chatStore.chatList("c").map((entry) => entry.id)).toEqual(["k"]);
    });

    it("refuses New Chat when the live owner became an archived group after mount", () => {
        const side = renderSide("c");
        archiveCharacter("c");
        side.newChat().click();
        flushSync();

        expect(chatStore.chatList("c").map((entry) => entry.id)).toEqual(["k"]);
    });
});
