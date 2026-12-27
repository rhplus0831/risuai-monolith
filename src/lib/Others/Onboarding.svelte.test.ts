// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { allowCssImportHost, resetCssImportTrustState } from "src/ts/parser/cssImportTrust.svelte";
import { createOnboarding, createOnboardingQuestion } from "src/ts/onboarding";
import { findCharacter, selectedCharacter } from "src/ts/storage/characterStore.svelte";
import { findChat, forgetCharacter, selectChat } from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import OnboardingEditor from "../SideBars/OnboardingEditor.svelte";
import OnboardingFloatingButton from "./OnboardingFloatingButton.svelte";
import OnboardingModal from "./OnboardingModal.svelte";

const handles = vi.hoisted(() => ({
    safeMode: null as unknown as ReturnType<typeof writable<boolean>>,
    reloadGui: null as unknown as ReturnType<typeof writable<number>>,
    colorScheme: null as unknown as ReturnType<typeof writable<"dark" | "light">>,
    modalStore: { open: false },
}));

vi.mock("src/ts/storage/database.svelte", () => ({ appVer: "2026.12.242" }));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/gui/colorscheme", () => {
    const store = writable<"dark" | "light">("dark");
    handles.colorScheme = store;
    return { ColorSchemeTypeStore: store };
});
vi.mock("src/ts/stores.svelte", async () => {
    const safeMode = writable(false);
    const reloadGui = writable(0);
    handles.safeMode = safeMode;
    handles.reloadGui = reloadGui;
    handles.modalStore.open = false;
    return (await import("src/ts/tests/storesMock")).createStoresMock({
        SafeModeStore: safeMode,
        ReloadGUIPointer: reloadGui,
        onboardingModalStore: handles.modalStore,
    });
});

const mounted: ReturnType<typeof mount>[] = [];
let target: HTMLElement;
const ref = { chaId: "c1", chatId: "chat-1" };

function install(onboarding: object, scriptstate: Record<string, string> = {}) {
    installFlatDatabaseWithChats({
        username: "Alice",
        globalChatVariables: {},
        templateDefaultVariables: "",
        characters: [
            {
                type: "character",
                chaId: "c1",
                name: "Guide",
                firstMessage: "Hello",
                defaultVariables: "",
                emotionImages: [],
                additionalAssets: [],
                chatPage: 0,
                onboarding,
                chats: [
                    {
                        id: "chat-1",
                        name: "Chat 1",
                        note: "",
                        localLore: [],
                        fmIndex: -1,
                        scriptstate: { ...scriptstate },
                        message: [],
                    },
                ],
            },
        ],
    });
    selectCharacter("c1");
    selectChat("c1", "chat-1");
}

async function waitFor(predicate: () => boolean) {
    for (let i = 0; i < 40; i++) {
        flushSync();
        if (predicate()) return;
        await Promise.resolve();
    }
    flushSync();
    expect(predicate()).toBe(true);
}

beforeEach(() => {
    handles.safeMode.set(false);
    handles.reloadGui.set(0);
    handles.colorScheme.set("dark");
    handles.modalStore.open = true;
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    for (const instance of mounted.splice(0)) await unmount(instance);
    forgetCharacter("c1", { discard: true });
    document.body.innerHTML = "";
    handles.safeMode.set(false);
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    vi.restoreAllMocks();
});

describe("OnboardingModal", () => {
    it("stages form answers, enforces required questions, and writes through chatStore on Done", () => {
        const q1 = {
            ...createOnboardingQuestion(),
            title: "Class",
            varName: "class",
            required: true,
            options: [
                { label: "Warrior", value: "warrior" },
                { label: "Mage", value: "mage" },
            ],
        };
        const q2 = {
            ...createOnboardingQuestion(),
            title: "Traits",
            type: "multiple" as const,
            varName: "traits",
            options: [
                { label: "Bold", value: "bold" },
                { label: "Calm", value: "calm" },
            ],
        };
        install({ ...createOnboarding(), questions: [q1, q2] });

        const onclose = vi.fn();
        mounted.push(mount(OnboardingModal, { target, props: { onclose } }));
        flushSync();

        const doneButton = Array.from(target.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === language.onboardingDone,
        )!;
        doneButton.click();
        flushSync();
        expect(target.textContent).toContain(language.onboardingRequiredMissing);
        expect(onclose).not.toHaveBeenCalled();

        Array.from(target.querySelectorAll("button"))
            .find((b) => b.textContent?.trim() === "Mage")!
            .click();
        Array.from(target.querySelectorAll("button"))
            .find((b) => b.textContent?.trim() === "Bold")!
            .click();
        flushSync();

        expect(findChat(ref)?.scriptstate).toEqual({});
        doneButton.click();
        flushSync();

        expect(findChat(ref)?.scriptstate).toEqual({ $class: "mage", $traits: '["bold"]' });
        expect(findChat(ref)?.onboardingDone).toBe(true);
        expect(onclose).toHaveBeenCalledTimes(1);
    });

    it("leaves variables untouched on Skip and marks onboardingDone through chatStore", () => {
        const q1 = {
            ...createOnboardingQuestion(),
            title: "Class",
            varName: "class",
            options: [{ label: "Mage", value: "mage" }],
        };
        install({ ...createOnboarding(), questions: [q1] });

        mounted.push(mount(OnboardingModal, { target }));
        flushSync();

        Array.from(target.querySelectorAll("button"))
            .find((b) => b.textContent?.trim() === "Mage")!
            .click();
        Array.from(target.querySelectorAll("button"))
            .find((b) => b.textContent?.trim() === language.onboardingSkip)!
            .click();
        flushSync();

        expect(findChat(ref)?.scriptstate).toEqual({});
        expect(findChat(ref)?.onboardingDone).toBe(true);
        expect(handles.modalStore.open).toBe(false);
    });

    it("handles HTML variable clicks, toggle mode, custom actions, live CBS, and light/dark prose-invert", async () => {
        install(
            {
                ...createOnboarding(),
                mode: "html",
                fullCustomHTML: true,
                html: `
                    <style>@import url("https://css.example/theme.css"); .opt.selected { color: red; }</style>
                    <div class="opt" risu-change-var-name="traits" risu-change-var-value="brave" risu-change-var-mode="toggle">Brave</div>
                    <input type="text" risu-change-var-name="alias" />
                    <span class="readout">{{getvar::traits}}|{{getvar::alias}}</span>
                    <button risu-onboarding-action="done">Finish Custom</button>
                `,
            },
            { $alias: "Hero" },
        );

        const onclose = vi.fn();
        mounted.push(mount(OnboardingModal, { target, props: { onclose } }));
        await waitFor(() => !!target.querySelector(".x-risu-readout")?.textContent?.includes("Hero"));

        // Custom close action hides the default floating footer in fullCustom mode.
        expect(target.textContent).not.toContain(language.onboardingSkip);

        const opt = target.querySelector(".x-risu-opt") as HTMLElement;
        opt.click();
        await waitFor(() => findChat(ref)?.scriptstate?.$traits === '["brave"]');
        await waitFor(() => target.querySelector(".x-risu-readout")?.textContent === '["brave"]|Hero');
        expect(target.querySelector(".x-risu-opt")?.classList.contains("x-risu-selected")).toBe(true);

        const input = target.querySelector("input") as HTMLInputElement;
        expect(input.value).toBe("Hero");
        input.value = "Legend";
        input.dispatchEvent(new Event("change", { bubbles: true }));
        await waitFor(() => !!target.querySelector(".x-risu-readout")?.textContent?.includes("Legend"));

        // Granting an @import host triggers a re-render.
        allowCssImportHost("css.example");
        await waitFor(() =>
            Array.from(target.querySelectorAll("style")).some((s) => s.textContent?.includes("css.example")),
        );

        (target.querySelector('[risu-onboarding-action="done"]') as HTMLButtonElement).click();
        flushSync();
        expect(findChat(ref)?.onboardingDone).toBe(true);
        expect(onclose).toHaveBeenCalledTimes(1);
    });

    it("toggles prose-invert correctly for 'dark' vs 'light' ColorSchemeTypeStore", async () => {
        install({ ...createOnboarding(), mode: "html", html: "<p>Hello</p>" });
        handles.colorScheme.set("light");
        mounted.push(mount(OnboardingModal, { target }));
        await waitFor(() => !!target.querySelector(".chattext p"));

        expect(target.querySelector(".chattext")?.classList.contains("prose-invert")).toBe(false);
        handles.colorScheme.set("dark");
        flushSync();
        expect(target.querySelector(".chattext")?.classList.contains("prose-invert")).toBe(true);
    });

    it("hides custom HTML and disables fullCustom framing while SafeModeStore is enabled", () => {
        handles.safeMode.set(true);
        install({
            ...createOnboarding(),
            mode: "html",
            fullCustomHTML: true,
            html: "<p>Untrusted</p>",
        });

        mounted.push(mount(OnboardingModal, { target }));
        flushSync();

        expect(target.textContent).toContain(language.onboardingSafeModeDisabled);
        expect(target.textContent).not.toContain("Untrusted");
        expect(target.textContent).toContain(language.onboardingDone);
    });

    it("keeps chat untouched in preview mode", async () => {
        install({
            ...createOnboarding(),
            mode: "html",
            html: `<div class="opt" risu-change-var-name="route" risu-change-var-value="a">A</div>`,
        });
        mounted.push(mount(OnboardingModal, { target, props: { preview: true } }));
        await waitFor(() => !!target.querySelector(".x-risu-opt"));

        (target.querySelector(".x-risu-opt") as HTMLElement).click();
        flushSync();
        expect(findChat(ref)?.scriptstate).toEqual({});
        expect(target.textContent).toContain(language.preview);
    });

    it("handles required text questions named constructor, toString, and __proto__", () => {
        const names = ["constructor", "toString", "__proto__"];
        const questions = names.map((varName) => ({
            ...createOnboardingQuestion(),
            title: varName,
            varName,
            type: "text" as const,
            required: true,
        }));
        install({ ...createOnboarding(), questions });

        const onclose = vi.fn();
        mounted.push(mount(OnboardingModal, { target, props: { onclose } }));
        flushSync();

        const doneButton = Array.from(target.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === language.onboardingDone,
        )!;
        doneButton.click();
        flushSync();
        expect(target.textContent).toContain(language.onboardingRequiredMissing);
        expect(onclose).not.toHaveBeenCalled();

        const inputs = Array.from(target.querySelectorAll("input[type='text']")) as HTMLInputElement[];
        expect(inputs).toHaveLength(3);
        names.forEach((name, i) => {
            inputs[i].value = `val-${name}`;
            inputs[i].dispatchEvent(new Event("input", { bubbles: true }));
        });
        flushSync();

        doneButton.click();
        flushSync();
        expect(findChat(ref)?.scriptstate).toEqual({
            $constructor: "val-constructor",
            $toString: "val-toString",
            $__proto__: "val-__proto__",
        });
        expect(findChat(ref)?.onboardingDone).toBe(true);
        expect(onclose).toHaveBeenCalledTimes(1);
    });
});

describe("OnboardingFloatingButton", () => {
    it("falls back to the default button when SafeModeStore is enabled and re-renders live CBS otherwise", async () => {
        install(
            {
                ...createOnboarding(),
                mode: "html",
                floatingButton: true,
                floatingButtonHTML: `<span class="badge">{{getvar::stage}}</span>`,
            },
            { $stage: "Intro" },
        );
        const char = findCharacter("c1")!;
        if (char.type !== "character") throw new Error("expected character");
        const onclick = vi.fn();

        mounted.push(
            mount(OnboardingFloatingButton, {
                target,
                props: { char, onboarding: char.onboarding!, chatRef: ref, onclick },
            }),
        );
        await waitFor(() => target.querySelector(".x-risu-badge")?.textContent === "Intro");

        (target.querySelector('[role="button"]') as HTMLElement).dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
        expect(onclick).toHaveBeenCalledTimes(1);

        handles.safeMode.set(true);
        flushSync();
        expect(target.querySelector(".x-risu-badge")).toBeNull();
        expect(target.querySelector("button")).not.toBeNull();
    });
});

describe("OnboardingEditor", () => {
    it("edits the head character onboarding definition", () => {
        install(createOnboarding());
        mounted.push(mount(OnboardingEditor, { target }));
        flushSync();

        const addQuestion = Array.from(target.querySelectorAll("button")).find((b) =>
            b.textContent?.includes(language.onboardingAddQuestion),
        )!;
        addQuestion.click();
        flushSync();

        const head = selectedCharacter();
        expect(head?.type === "character" && head.onboarding?.questions).toHaveLength(1);
    });
});
