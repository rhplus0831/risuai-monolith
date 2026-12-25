// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import path from "node:path";
import { flushSync, mount, unmount, type Component } from "svelte";
import { writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The root component keeps every form's submit in the app. Its own screens are stubs. The places that show an
// author's markup (creator notes, a card's background, a plugin's icon) are real, with the real sanitizer.

vi.mock("src/ts/storage/database.svelte", () => ({ appVer: "1234.5.67" }));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock({}));
vi.mock("src/ts/characterCards", async () =>
    (await import("src/ts/tests/bootMocks")).createBootMock("characterCards", {
        showRealmInfoStore: writable(null),
    }),
);
vi.mock("src/ts/network/remoteHost", () => ({ hostMode: writable(false) }));
vi.mock("src/ts/parser/transformClient", async () =>
    (await import("src/ts/tests/bootMocks")).createBootMock("transformClient", {
        captureTransform: (() => ({
            chatRef: null,
        })) as unknown as typeof import("src/ts/parser/transformClient").captureTransform,
        serverProcessScript: vi.fn(async (_char, data) => ({ data, emoChanged: false })),
    }),
);
vi.mock("src/ts/process/modules", async () =>
    (await import("src/ts/tests/bootMocks")).createBootMock("modules", {
        getModuleLorebooks: vi.fn(() => []),
        getModuleAssets: vi.fn(() => []),
    }),
);
for (const screen of [
    "./lib/SideBars/Sidebar.svelte",
    "./lib/ChatScreens/ChatScreen.svelte",
    "./lib/Others/AlertComp.svelte",
    "./lib/Others/HandoffStatus.svelte",
    "./lib/Others/ReloadNotice.svelte",
    "./lib/UI/RefusedDataBanner.svelte",
    "./lib/Others/TerminalNotice.svelte",
    "./lib/Others/PushPrompt.svelte",
    "./lib/Others/SavePopupIcon.svelte",
    "./lib/Others/HypaV3Progress.svelte",
    "./lib/Others/GenerationProgressWindow.svelte",
    "./lib/UI/PopupList.svelte",
]) {
    vi.doMock(screen, () => ({ default: () => {} }));
}

import BackgroundDom from "./lib/ChatScreens/BackgroundDom.svelte";
import PluginDefinedIcon from "./lib/Others/PluginDefinedIcon.svelte";
import MultiLangDisplay from "./lib/UI/GUI/MultiLangDisplay.svelte";
import { forgetCharacter, selectChat } from "./ts/storage/chatStore.svelte";
import { selectCharacter } from "./ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "./ts/storage/tests/installFlatDatabase";

const ref = { chaId: "c1", chatId: "chat-1" };
const mounted: ReturnType<typeof mount>[] = [];
let target: HTMLElement;

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    installFlatDatabaseWithChats({ characters: [] });
    const { default: App } = await import("./App.svelte");
    target = document.createElement("div");
    document.body.append(target);
    mounted.push(mount(App, { target }));
    flushSync();
});

afterEach(async () => {
    for (const instance of mounted.splice(0).reverse()) await unmount(instance);
    forgetCharacter(ref.chaId, { discard: true });
    document.body.replaceChildren();
    vi.useRealTimers();
});

/** The form of `markup`, shown in one of the places that render an author's markup. */
const surfaces: Record<string, (markup: string) => void> = {
    "creator notes": (markup) => show(MultiLangDisplay, { value: markup, markdown: true }),
    "a card's background": (markup) => {
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: ref.chaId,
                    type: "character",
                    name: "C1",
                    backgroundHTML: markup,
                    customscript: [],
                    chatPage: 0,
                    chats: [{ id: ref.chatId, name: "Chat 1", note: "", localLore: [], message: [] }],
                },
            ],
        });
        selectCharacter(ref.chaId);
        selectChat(ref.chaId, ref.chatId);
        show(BackgroundDom, {});
    },
    "a plugin's icon": (markup) => show(PluginDefinedIcon, { ico: { iconType: "html", icon: markup } }),
};

function show(component: Component<any>, props: Record<string, unknown>) {
    mounted.push(mount(component, { target, props }));
}

async function shownForm() {
    for (let round = 0; round < 50 && !target.querySelector("form"); round++) {
        flushSync();
        await vi.advanceTimersByTimeAsync(0);
    }
    return target.querySelector("form")!;
}

/** Whether the browser would carry out the submit of `form`, pressed on its button. */
function submits(form: HTMLFormElement) {
    return form.dispatchEvent(
        new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: form.querySelector("button") }),
    );
}

describe("a form in content from a card or a plugin", () => {
    it.each(Object.keys(surfaces))("cannot send what is typed into it or leave the app: %s", async (place) => {
        surfaces[place](
            '<form action="https://forms.example/collect"><input name="typed"><button>Send</button></form>',
        );
        const form = await shownForm();
        expect(form.getAttribute("action")).toBe("https://forms.example/collect");
        const heard = vi.fn();
        form.addEventListener("submit", heard);

        expect(submits(form)).toBe(false);
        // The event still arrives: a message's risu-form and the app's own forms work with it.
        expect(heard).toHaveBeenCalledOnce();
    });

    it("cannot hide its address behind a field named like a part of the form", async () => {
        surfaces["creator notes"](
            '<form action="https://forms.example/collect"><input name="getAttribute"><input id="method"><button>Send</button></form>',
        );
        expect(submits(await shownForm())).toBe(false);
    });

    it("can still close a dialog, which sends nothing", async () => {
        surfaces["creator notes"](
            '<dialog open><p>Read me first</p><form method="DIALOG"><button>Close</button></form></dialog>',
        );
        const form = await shownForm();
        expect(form.closest("dialog")).not.toBeNull();
        expect(submits(form)).toBe(true);

        // The pressed button's own method counts, as in the browser.
        form.querySelector("button")!.setAttribute("formmethod", "post");
        expect(submits(form)).toBe(false);
        form.setAttribute("method", "get");
        form.querySelector("button")!.setAttribute("formmethod", "dialog");
        expect(submits(form)).toBe(true);
    });
});

describe("a link in content from a card", () => {
    it("is not looked up before it is opened: a server name can carry text too", () => {
        const page = readFileSync(path.resolve(import.meta.dirname, "../index.html"), "utf8");
        const { head } = new DOMParser().parseFromString(page, "text/html");
        const lookups = head.querySelector('meta[http-equiv="x-dns-prefetch-control"]');
        expect(lookups?.getAttribute("content")).toBe("off");
    });
});
