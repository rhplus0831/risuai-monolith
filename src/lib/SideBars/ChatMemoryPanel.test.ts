// @vitest-environment happy-dom
import { normalizeModelPreset, normalizeModelProfiles } from "../../../shared/presets.ts";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreBackedServer } from "src/ts/storage/tests/storeBackedServer";

const transport = vi.hoisted(() => ({ server: null as StoreBackedServer | null }));
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: (path, init) => transport.server!.fetch(path, init),
    }),
);
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());

import * as chats from "src/ts/storage/chatStore.svelte";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { initializeRecords } from "src/ts/storage/records.svelte";
import { reconcileSelection } from "src/ts/storage/settingsViews.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import ChatMemoryPanel from "./ChatMemoryPanel.svelte";

const ref = { chaId: "c", chatId: "k" };
let instance: ReturnType<typeof mount> | undefined;
let release: (() => void) | undefined;

beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const server = (transport.server = await StoreBackedServer.create());
    const characters = server.kind("characters");
    server.store.applyChanges({
        ops: [
            {
                kind: characters,
                id: "c",
                baseRevision: null,
                data: { chaId: "c", name: "C", type: "character", supaMemory: true, supaMemoryOnCount: 4 },
            },
        ],
        chats: ["k", "sibling"].map((id) => ({
            characterId: "c",
            chatId: id,
            baseRevision: null,
            ops: [
                {
                    op: "create",
                    chat: {
                        id,
                        name: id,
                        note: "",
                        localLore: [],
                        message: [],
                        memoryEnabled: false,
                        memoryTrimAck: 4,
                    },
                },
            ],
        })),
    });
    const read = server.store.readKinds([characters], { chatSummaries: true });
    initializeRecords({ characters: read.kinds.characters.map((row) => row.data) });
    reconcileSelection();
    selectCharacter(null);
    chats.seedChats(read.chatSummaries!, read.chatOrders!);
    chats.assembleChats(characterList(), read.chatSummaries!, read.chatOrders!);
});

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    release?.();
    release = undefined;
    document.body.replaceChildren();
    transport.server?.close();
    transport.server = null;
    vi.clearAllTimers();
    vi.useRealTimers();
});

describe("ChatMemoryPanel", () => {
    it.each(["loaded", "unloaded"])(
        "switches a %s chat and persists acknowledgement removal without changing its owner or sibling",
        async (state) => {
            const server = transport.server!;
            const owner = server.store.get(server.kind("characters"), "c");
            if (state === "loaded") {
                release = chats.pinChat(ref);
                await chats.loadChat(ref);
                expect(chats.findChat(ref)).toBeDefined();
            } else expect(chats.findChat(ref)).toBeUndefined();
            const target = document.createElement("div");
            document.body.appendChild(target);
            instance = mount(ChatMemoryPanel, { target, props: { chatRef: ref } });
            flushSync();
            const checkbox = target.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
            expect(checkbox.checked).toBe(false);
            const persist = () => {
                const work = chats.takeChatWork(new Set());
                const result = server.store.applyChanges({ chats: work.groups, chatOrders: work.orders });
                chats.ackChatWork(work, result.chats, result.chatOrders);
                return server.store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats[0].data;
            };
            checkbox.click();
            flushSync();
            expect(checkbox.checked).toBe(true);
            expect(chats.chatEntry(ref)).toHaveProperty("memoryEnabled", true);
            expect(chats.chatEntry(ref)).not.toHaveProperty("memoryTrimAck");
            const on = persist();
            expect(on).toHaveProperty("memoryEnabled", true);
            expect(on).not.toHaveProperty("memoryTrimAck");
            checkbox.click();
            flushSync();
            expect(checkbox.checked).toBe(false);
            expect(persist()).toHaveProperty("memoryEnabled", false);
            expect(chats.chatEntry(ref)).toHaveProperty("memoryEnabled", false);
            if (state === "unloaded") expect(chats.findChat(ref)).toBeUndefined();
            else expect(chats.findChat(ref)).not.toHaveProperty("memoryTrimAck");
            expect(chats.chatEntry({ chaId: "c", chatId: "sibling" })).toMatchObject({
                memoryEnabled: false,
                memoryTrimAck: 4,
            });
            expect(server.store.get(server.kind("characters"), "c")).toEqual(owner);
            expect(characterList()[0]).toMatchObject({ supaMemory: true, supaMemoryOnCount: 4 });
        },
    );
});

it.each(["loaded", "unloaded"])(
    "stores explicit modes, unsets to Not set, and warns only while memory is enabled without a mode (%s chat)",
    async (state) => {
        const { language } = await import("src/lang");
        const server = transport.server!;
        if (state === "loaded") {
            release = chats.pinChat(ref);
            await chats.loadChat(ref);
        }
        const target = document.createElement("div");
        document.body.appendChild(target);
        instance = mount(ChatMemoryPanel, { target, props: { chatRef: ref } });
        flushSync();
        const checkbox = target.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
        const select = target.querySelector("select")!;
        expect([...select.options].map(({ value }) => value)).toEqual(["", "hypaV3", "structuredMemory"]);
        expect(select.options[0].textContent).toBe(language.chatBinding.unset);
        expect(select.value).toBe("");
        expect(select.getAttribute("aria-invalid")).toBeNull();
        expect(target.querySelector("[data-chat-memory-mode-required]")).toBeNull();

        // Turning memory on while mode is unset surfaces the required-mode warning.
        checkbox.click();
        flushSync();
        expect(select.getAttribute("aria-invalid")).toBe("true");
        expect(target.querySelector("[data-chat-memory-mode-required]")?.textContent?.trim()).toBe(
            language.chatMemory.modeRequiredHint,
        );

        for (const mode of ["structuredMemory", "hypaV3", ""]) {
            select.value = mode;
            select.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
            const work = chats.takeChatWork(new Set());
            const result = server.store.applyChanges({ chats: work.groups, chatOrders: work.orders });
            chats.ackChatWork(work, result.chats, result.chatOrders);
            const saved = server.chat("c", "k")!.data;
            expect(select.value).toBe(mode);
            if (mode === "") {
                expect(chats.chatEntry(ref)).not.toHaveProperty("memoryMode");
                expect(saved).not.toHaveProperty("memoryMode");
                expect(work.groups[0].ops).toEqual([{ op: "meta", set: {}, unset: ["memoryMode"] }]);
                expect(select.getAttribute("aria-invalid")).toBe("true");
                expect(target.querySelector("[data-chat-memory-mode-required]")).not.toBeNull();
            } else {
                expect(chats.chatEntry(ref)).toHaveProperty("memoryMode", mode);
                expect(saved).toHaveProperty("memoryMode", mode);
                expect(select.getAttribute("aria-invalid")).toBeNull();
                expect(target.querySelector("[data-chat-memory-mode-required]")).toBeNull();
            }
        }
        // Disabling memory clears the warning even while mode stays unset.
        checkbox.click();
        flushSync();
        expect(select.getAttribute("aria-invalid")).toBeNull();
        expect(target.querySelector("[data-chat-memory-mode-required]")).toBeNull();
        if (state === "unloaded") expect(chats.findChat(ref)).toBeUndefined();
        else expect(chats.findChat(ref)).not.toHaveProperty("memoryMode");
        expect(server.chat("c", "sibling")!.data).not.toHaveProperty("memoryMode");
    },
);

it.each(["loaded", "unloaded"])(
    "selects, clears and preserves a deleted memory preset for a %s chat",
    async (state) => {
        const { createHypaV3Preset } = await import("../../../shared/hypaV3Presets.ts");
        const { settings } = await import("src/ts/storage/settingsViews.svelte");
        const { language } = await import("src/lang");
        settings.hypaV3Presets.items = [
            createHypaV3Preset("Settings preset", {}, "default"),
            createHypaV3Preset("Chat preset", {}, "personal"),
        ];
        settings.hypaV3Presets.selectedId = "default";
        const server = transport.server!;
        if (state === "loaded") {
            release = chats.pinChat(ref);
            await chats.loadChat(ref);
        }
        const target = document.createElement("div");
        document.body.append(target);
        instance = mount(ChatMemoryPanel, { target, props: { chatRef: ref } });
        flushSync();
        const select = [...target.querySelectorAll("select")].find((control) =>
            [...control.options].some((option) => option.textContent === "Chat preset"),
        )!;
        const persist = () => {
            const work = chats.takeChatWork(new Set());
            const result = server.store.applyChanges({ chats: work.groups, chatOrders: work.orders });
            chats.ackChatWork(work, result.chats, result.chatOrders);
            return server.chat("c", "k")!.data;
        };
        const choose = (label: string) => {
            select.value = [...select.options].find((option) => option.textContent === label)!.value;
            select.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
        };
        const defaultLabel = language.chatMemory.defaultPreset("Settings preset");
        expect([...select.options].map((option) => option.textContent)).toEqual([
            defaultLabel,
            "Settings preset",
            "Chat preset",
        ]);
        expect(select.selectedIndex).toBe(0);
        choose("Chat preset");
        expect(persist()).toHaveProperty("memoryPresetId", "personal");
        expect(chats.chatEntry(ref)).toHaveProperty("memoryPresetId", "personal");
        choose(defaultLabel);
        expect(persist()).not.toHaveProperty("memoryPresetId");
        expect(chats.chatEntry(ref)).not.toHaveProperty("memoryPresetId");
        choose("Chat preset");
        persist();
        settings.hypaV3Presets.items = settings.hypaV3Presets.items.filter(({ id }) => id !== "personal");
        flushSync();
        // Svelte reselects after the option list changes in a MutationObserver callback.
        await Promise.resolve();
        flushSync();
        expect(select.options[select.selectedIndex].textContent).toBe(language.chatMemory.deletedPreset("personal"));
        expect(select.options[0].textContent).toBe(defaultLabel);
        expect(persist()).toHaveProperty("memoryPresetId", "personal");
        expect(chats.chatEntry(ref)).toHaveProperty("memoryPresetId", "personal");
        expect(settings.hypaV3Presets.selectedId).toBe("default");
        expect(server.chat("c", "sibling")!.data).not.toHaveProperty("memoryPresetId");
        if (state === "unloaded") expect(chats.findChat(ref)).toBeUndefined();
        else expect(chats.findChat(ref)).toHaveProperty("memoryPresetId", "personal");
    },
);

it.each(["loaded", "unloaded"])(
    "selects, clears and preserves a deleted memory connection for the %s chat",
    async (state) => {
        const { settings } = await import("src/ts/storage/settingsViews.svelte");
        const { language } = await import("src/lang");
        settings.modelProfiles = normalizeModelProfiles([
            { id: "default", name: "Main connection", modelId: "gpt-4o" },
            { id: "personal", name: "Chat connection", modelId: "gpt-4o-mini" },
        ]);
        const server = transport.server!;
        if (state === "loaded") {
            release = chats.pinChat(ref);
            await chats.loadChat(ref);
        }
        const target = document.createElement("div");
        document.body.append(target);
        instance = mount(ChatMemoryPanel, { target, props: { chatRef: ref } });
        flushSync();
        const select = [...target.querySelectorAll("select")].find((control) =>
            [...control.options].some((option) => option.textContent === "Chat connection"),
        )!;
        const persist = () => {
            const work = chats.takeChatWork(new Set());
            const result = server.store.applyChanges({ chats: work.groups, chatOrders: work.orders });
            chats.ackChatWork(work, result.chats, result.chatOrders);
            return server.chat("c", "k")!.data;
        };
        const choose = (label: string) => {
            select.value = [...select.options].find((option) => option.textContent === label)!.value;
            select.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
        };
        const defaultLabel = language.chatMemory.defaultConnection;
        expect([...select.options].map((option) => option.textContent)).toEqual([
            defaultLabel,
            "Main connection",
            "Chat connection",
        ]);
        expect(select.selectedIndex).toBe(0);
        choose("Chat connection");
        expect(persist()).toHaveProperty("memoryProfileId", "personal");
        expect(chats.chatEntry(ref)).toHaveProperty("memoryProfileId", "personal");
        choose(defaultLabel);
        expect(persist()).not.toHaveProperty("memoryProfileId");
        expect(chats.chatEntry(ref)).not.toHaveProperty("memoryProfileId");
        choose("Chat connection");
        persist();
        settings.modelProfiles = settings.modelProfiles.filter(({ id }) => id !== "personal");
        flushSync();
        // Svelte reselects after the option list changes in a MutationObserver callback.
        await Promise.resolve();
        flushSync();
        expect(select.selectedOptions[0]?.textContent).toBe(language.chatMemory.deletedConnection("personal"));
        expect(select.options[0].textContent).toBe(defaultLabel);
        expect(persist()).toHaveProperty("memoryProfileId", "personal");
        expect(chats.chatEntry(ref)).toHaveProperty("memoryProfileId", "personal");
        expect(server.chat("c", "sibling")!.data).not.toHaveProperty("memoryProfileId");
        if (state === "unloaded") expect(chats.findChat(ref)).toBeUndefined();
        else expect(chats.findChat(ref)).toHaveProperty("memoryProfileId", "personal");
    },
);

it("shows a muted fallback notice when a chat memory connection override can fall back to the model preset", async () => {
    const { settings, activeModelPreset } = await import("src/ts/storage/settingsViews.svelte");
    const { setSubFallbackSlot } = await import("src/ts/storage/collectionStore.svelte");
    const { language } = await import("src/lang");
    settings.modelPresets = [normalizeModelPreset({ id: "mp-default", name: "Default" })];
    settings.modelProfiles = normalizeModelProfiles([
        { id: "default", name: "Main connection", modelId: "gpt-4o" },
        { id: "personal", name: "Chat connection", modelId: "gpt-4o-mini" },
        { id: "backup", name: "Fast Backup", modelId: "gpt-5.5" },
    ]);
    const target = document.createElement("div");
    document.body.append(target);
    instance = mount(ChatMemoryPanel, { target, props: { chatRef: ref } });
    flushSync();

    // No notice before a direct override or fallback is configured.
    expect(target.querySelector("[data-chat-memory-fallback-notice]")).toBeNull();
    setSubFallbackSlot(activeModelPreset.id, "backup");
    flushSync();
    // Still hidden while the chat inherits the model preset's memory slot.
    expect(target.querySelector("[data-chat-memory-fallback-notice]")).toBeNull();

    const select = [...target.querySelectorAll("select")].find((control) =>
        [...control.options].some((option) => option.textContent === "Chat connection"),
    )!;
    select.value = "profile:personal";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(target.querySelector("[data-chat-memory-fallback-notice]")?.textContent?.trim()).toBe(
        language.modelProfiles.overrideFallbackNotice("Fast Backup"),
    );

    // Selecting the same profile as the fallback hides the notice (no self-fallback).
    select.value = "profile:backup";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(target.querySelector("[data-chat-memory-fallback-notice]")).toBeNull();
});
