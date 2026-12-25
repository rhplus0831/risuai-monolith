// @vitest-environment happy-dom

import { flushSync, mount, unmount, untrack } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("src/ts/storage/database.svelte", () => ({ appVer: "1234.5.67" }));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock({}));
vi.mock("src/ts/parser/transformClient", async () =>
    (await import("src/ts/tests/bootMocks")).createBootMock("transformClient", {
        captureTransform: (() => ({
            chatRef: untrack(currentChatRef),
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
vi.mock("src/ts/alert", async (original) => ({
    ...(await original<typeof import("src/ts/alert")>()),
    alertError: vi.fn(),
}));

import { allowCssImportHost, resetCssImportTrustState } from "src/ts/parser/cssImportTrust.svelte";
import { mediaQuestion } from "src/ts/parser/remoteMediaTrust.svelte";
import { serverProcessScript } from "src/ts/parser/transformClient";
import { pluginHooks } from "src/ts/plugins/pluginHooks";
import { updateCharacter } from "src/ts/storage/characterStore.svelte";
import {
    appendMessage,
    currentChatRef,
    forgetCharacter,
    heldChatRevision,
    hydrateChatPatch,
    removeMessagesUnasked,
    selectChat,
} from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { chatWindowFixture } from "src/ts/storage/tests/chatWindowFixture";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import BackgroundDom from "./BackgroundDom.svelte";

const mounted: ReturnType<typeof mount>[] = [];
let target: HTMLElement;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(performance, "now").mockReturnValue(0);
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    for (const instance of mounted.splice(0)) await unmount(instance);
    forgetCharacter(ref.chaId, { discard: true });
    document.body.innerHTML = "";
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    vi.mocked(serverProcessScript).mockReset();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

async function until(ready: () => boolean) {
    for (let round = 0; round < 50; round++) {
        flushSync();
        if (ready()) return;
        await vi.advanceTimersByTimeAsync(0);
    }
    flushSync();
    expect(ready()).toBe(true);
}

const styleText = () =>
    Array.from(target.querySelectorAll("style"))
        .map((style) => style.textContent ?? "")
        .join("\n");

const ref = { chaId: "c1", chatId: "chat-1" };

function installBackground(backgroundHTML: string, scripted = false) {
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                type: "character",
                name: "C1",
                backgroundHTML,
                customscript: scripted
                    ? [{ type: "editdisplay", in: "C1", out: "{{lastmessageid}}", comment: "" }]
                    : [],
                chatPage: 0,
                chats: [
                    {
                        id: ref.chatId,
                        name: "Chat 1",
                        note: "",
                        localLore: [],
                        message: [
                            { chatId: "m1", role: "user", data: "Hello" },
                            { chatId: "m2", role: "char", data: "Hi" },
                        ],
                    },
                    { id: "chat-2", name: "Chat 2", note: "", localLore: [], message: [] },
                ],
            },
        ],
    });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
}

async function settle() {
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
}

function holdNextTransform() {
    const gate = deferred();
    vi.mocked(serverProcessScript).mockImplementationOnce(async (_char, data) => {
        await gate.promise;
        return { data, emoChanged: false };
    });
    return gate.resolve;
}

describe("BackgroundDom refreshes", () => {
    it("does not repeat a display transform for a character name when the transcript grows and shrinks", async () => {
        installBackground("<span>{{char}}</span>");
        mounted.push(mount(BackgroundDom, { target }));
        await until(() => target.querySelector("span")?.textContent === "C1");
        const ids = appendMessage(ref, { role: "user", data: "Next" });
        await settle();
        removeMessagesUnasked(ref, ids);
        await settle();
        expect(target.querySelector("span")?.textContent).toBe("C1");
        expect(serverProcessScript).toHaveBeenCalledTimes(1);
    });

    it("refreshes a static expansion for a display hook registered after mount", async () => {
        installBackground("<span>{{char}}</span>");
        mounted.push(mount(BackgroundDom, { target }));
        await until(() => target.querySelector("span")?.textContent === "C1");
        const hook = (text: string) => text;
        pluginHooks.editdisplay.add(hook);
        try {
            appendMessage(ref, { role: "user", data: "Next" });
            await settle();
            expect(serverProcessScript).toHaveBeenCalledTimes(2);
        } finally {
            pluginHooks.editdisplay.delete(hook);
        }
    });

    it("keeps the same media node through appends and deletions, including while a display script runs", async () => {
        installBackground("<audio></audio><span>{{char}}</span>", true);
        mounted.push(mount(BackgroundDom, { target }));
        await until(() => target.querySelector("span")?.textContent === "C1");
        const audio = target.querySelector("audio");
        expect(audio).not.toBeNull();
        const release = holdNextTransform();
        const ids = appendMessage(ref, { role: "user", data: "Next" });
        await settle();
        expect(target.querySelector("audio")).toBe(audio);
        release();
        await settle();
        expect(target.querySelector("audio")).toBe(audio);
        removeMessagesUnasked(ref, ids);
        await settle();
        expect(target.querySelector("audio")).toBe(audio);
        expect(serverProcessScript).toHaveBeenCalledTimes(3);
    });

    it("keeps an unchanged background mounted across text checkpoints in a partial tail", async () => {
        installBackground("<span>{{char}}</span>");
        const window = chatWindowFixture(ref);
        window.stored.message.unshift({ chatId: "older", role: "char", data: "Earlier" });
        await window.page(1, 2);
        mounted.push(mount(BackgroundDom, { target }));
        await until(() => target.querySelector("span")?.textContent === "C1");
        const span = target.querySelector("span");
        const baseRevision = heldChatRevision(ref)!;
        expect(
            hydrateChatPatch({
                characterId: ref.chaId,
                id: ref.chatId,
                baseRevision,
                revision: baseRevision.replace(/:1$/, ":2"),
                count: 3,
                messages: [{ after: "m1", message: { chatId: "m2", role: "char", data: "Hi again" } }],
            }),
        ).toBe("applied");
        await settle();
        expect(target.querySelector("span")).toBe(span);
        expect(window.fullReads()).toBe(0);
    });

    it("updates history-dependent markup and ignores late answers after switching chats", async () => {
        installBackground("<span>{{lastmessageid}}</span>");
        mounted.push(mount(BackgroundDom, { target }));
        await until(() => target.querySelector("span")?.textContent === "1");
        appendMessage(ref, { role: "user", data: "Next" });
        await until(() => target.querySelector("span")?.textContent === "2");
        const releaseOld = holdNextTransform();
        appendMessage(ref, { role: "char", data: "Reply" });
        await settle();
        expect(target.querySelector("span")?.textContent).toBe("2");
        const releaseNew = holdNextTransform();
        selectChat(ref.chaId, "chat-2");
        await settle();
        expect(target.querySelector("span")).toBeNull();
        releaseNew();
        await until(() => target.querySelector("span")?.textContent === "-1");
        releaseOld();
        await settle();
        expect(target.querySelector("span")?.textContent).toBe("-1");
    });
});

describe("BackgroundDom and media from other servers", () => {
    it("requests nothing until the person agreed to the server, and stops when the answer is withdrawn", async () => {
        const url = "https://bg.example/a.webp";
        installBackground(
            `<img src="${url}?chat={{lastmessage}}"><p style="background:url(${url})">{{char}}</p><style>.a{background:url(${url})}</style>`,
        );
        mounted.push(mount(BackgroundDom, { target }));
        await until(() => target.querySelector("p")?.textContent === "C1");
        const open = () => target.innerHTML.split("https://bg.example/").length - 1;
        expect(open()).toBe(0);
        expect(mediaQuestion(ref.chaId)).toEqual([{ server: "bg.example", href: `${url}?chat=Hi` }]);

        updateCharacter(ref.chaId, { remoteMedia: { allowed: ["bg.example"], refused: [] } });
        await settle();
        expect(target.querySelector("img")!.getAttribute("src")).toBe(`${url}?chat=Hi`);
        expect(open()).toBe(3);
        expect(mediaQuestion(ref.chaId)).toEqual([]);

        updateCharacter(ref.chaId, { remoteMedia: { allowed: [], refused: ["bg.example"] } });
        await settle();
        expect(open()).toBe(0);
        expect(serverProcessScript).toHaveBeenCalledTimes(1);
    });
});

describe("BackgroundDom CSS @import policy reactivity", () => {
    it("refreshes rendered styles on local approval and remote revocation without changing source or selection", async () => {
        const imported = '@import "https://bg.example/theme.css";';
        installBackground(`<style>${imported}.bg-probe{color:red}</style><div class="bg-probe">Backdrop</div>`);

        mounted.push(mount(BackgroundDom, { target }));
        await until(() => target.querySelector(".x-risu-bg-probe")?.textContent === "Backdrop");
        expect(styleText()).toContain(".x-risu-bg-probe");
        expect(styleText()).not.toContain(imported);

        allowCssImportHost("bg.example");
        await until(() => styleText().includes(imported));
        expect(styleText()).toContain(imported);

        const release = holdNextTransform();
        settings.ui.allowedCssImportHosts = [];
        await settle();
        expect(styleText()).not.toContain(imported);
        release();
        await until(() => !styleText().includes(imported) && styleText().includes(".x-risu-bg-probe"));
        expect(styleText()).not.toContain(imported);
    });
});
