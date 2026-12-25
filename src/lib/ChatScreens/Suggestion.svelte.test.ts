// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `Suggestion.svelte` over the real chat module, selection, and local send registry
// (`ui-theming.md`, "Other UI"): opened while no send runs, it requests suggestions for the selected
// chat when it has none stored. A reservation it sees begin in a loaded chat with a complete binding
// keeps the stored suggestions, hidden while it runs; at its end, unchanged prompt inputs cost no
// write and no request, also across selection changes and remounts, and changed inputs clear once
// and request after that clear is saved. A reservation without that record clears at its start, or
// when its chat loads. Requests follow their own chat's selection; a send without a chat requests
// for the selected chat when it ends. `requestChatData` records the prompt and answers when the
// test says.

const mocks = vi.hoisted(() => ({
    subModel: "gpt-test",
    requests: [] as { chat: string; prompt: string; signal: AbortSignal | null; answer: (result: string) => void }[],
    realParseMarkdown: undefined as typeof import("src/ts/parser/parser.svelte").ParseMarkdown | undefined,
}));

vi.mock("src/ts/process/request/request", () => ({
    requestChatData: vi.fn(
        (arg: { formated: { content: string }[] }, _mode: string, signal: AbortSignal | null) =>
            new Promise((resolve) => {
                mocks.requests.push({
                    // The prompt lists the chat's last messages: "User:hello from <chat>,...".
                    chat: /hello from (\w+)/.exec(arg.formated[1].content)?.[1] ?? "?",
                    prompt: arg.formated[1].content,
                    signal,
                    answer: (result: string) => resolve({ type: "success", result }),
                });
            }),
    ),
}));
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/plugins/plugins.svelte", async () =>
    (await import("src/ts/plugins/tests/pluginsMock")).createPluginLoaderMock(),
);
vi.mock("src/ts/model/modellist", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/model/modellist")>()),
    getModelInfoForMode: vi.fn(() => ({ id: mocks.subModel })),
}));
vi.mock("src/ts/parser/parser.svelte", async (importOriginal) => {
    const actual = await importOriginal<typeof import("src/ts/parser/parser.svelte")>();
    mocks.realParseMarkdown = actual.ParseMarkdown;
    return {
        ...actual,
        ParseMarkdown: vi.fn(async (text: string) => text),
    };
});
vi.mock("src/ts/translator/translator", () => ({ translate: vi.fn(async (text: string) => text) }));
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

import { language } from "src/lang";
import { normalizeModelPreset, normalizeModelProfile, normalizePreset } from "../../../shared/presets.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { alertConfirm, alertError, alertNormal } from "src/ts/alert";
import { allowCssImportHost, resetCssImportTrustState } from "src/ts/parser/cssImportTrust.svelte";
import { ParseMarkdown } from "src/ts/parser/parser.svelte";
import { loadPluginForNow, setPluginOffHere } from "src/ts/plugins/devicePlugins";
import { pluginFixture } from "src/ts/plugins/tests/pluginsMock";
import { replaceGenerations } from "src/ts/process/generationProgress.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { requestChatData } from "src/ts/process/request/request";
import { updateCharacter } from "src/ts/storage/characterStore.svelte";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import { chatBinding } from "src/ts/storage/chatBinding.svelte";
import { findChat, selectChat, setChatMeta, type ChatRef } from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { activePreset, settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { defaultAutoSuggestPrompt } from "src/ts/storage/defaultPrompts";
import { replacePlaceholders } from "src/ts/util";
import { translate } from "src/ts/translator/translator";
import Suggestion from "./Suggestion.svelte";

const chatK: ChatRef = { chaId: "c", chatId: "k" };
const chatN: ChatRef = { chaId: "c", chatId: "n" };
const mounted: ReturnType<typeof mount>[] = [];
const releases: (() => void)[] = [];
let target: HTMLElement;

const message = (chatId: string, role: "user" | "char", data: string) => ({ chatId, role, data });
/** The chats the requests so far were for, in order. */
const requested = () => mocks.requests.map((request) => request.chat);
const stored = (ref: ChatRef) => findChat(ref)?.suggestMessages;
const buttons = () => target.querySelectorAll("button").length;
const creating = () => target.textContent?.includes(language.creatingSuggestions) ?? false;

/** A send of `ref` (null: without a chat) begun on the registry, released at the test's end at the latest. */
function send(ref: ChatRef | null) {
    const release = beginLocalSend(ref);
    expect(release).not.toBeNull();
    releases.push(release!);
    return () => {
        release!();
        flushSync();
    };
}
function select(ref: ChatRef) {
    selectChat(ref.chaId, ref.chatId);
    flushSync();
}
function open(messageInput = vi.fn()) {
    mounted.push(mount(Suggestion, { target, props: { send: vi.fn(), messageInput } }));
    flushSync();
}
/** Answers the request at `index` and lets its result land. */
async function answer(index: number, result = "- one\n- two") {
    mocks.requests[index].answer(result);
    for (let i = 0; i < 5; i++) {
        await Promise.resolve();
    }
    flushSync();
}

beforeEach(() => {
    mocks.subModel = "gpt-test";
    mocks.requests.length = 0;
    vi.mocked(ParseMarkdown)
        .mockReset()
        .mockImplementation(async (text) => text);
    vi.mocked(translate)
        .mockReset()
        .mockImplementation(async (text) => text);
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "c",
                type: "character",
                name: "C",
                chatPage: 0,
                chats: [
                    { id: "k", name: "K", note: "", localLore: [], message: [message("k1", "user", "hello from k")] },
                    { id: "n", name: "N", note: "", localLore: [], message: [message("n1", "user", "hello from n")] },
                ],
            },
        ],
    } as any);
    selectCharacter("c");
    select(chatK);
    // No translator: the controls are the refresh button and two buttons per suggestion.
    settings.memoryTranslateMedia.translator = "";
    target = document.createElement("div");
    document.body.appendChild(target);
});

describe("suggestion translation ownership", () => {
    function translations(messages: string[]) {
        const pending = new Map(
            messages.map((text) => {
                let resolve!: (text: string) => void;
                const promise = new Promise<string>((done) => (resolve = done));
                return [text, { promise, resolve }] as const;
            }),
        );
        vi.mocked(translate).mockImplementation((text) => pending.get(text)!.promise);
        settings.memoryTranslateMedia.translator = "en";
        return (text: string, result: string) => pending.get(text)!.resolve(result);
    }

    async function settle() {
        // Translation and the labels' async markdown each publish in a microtask.
        for (let i = 0; i < 5; i++) await Promise.resolve();
        flushSync();
    }

    const labels = () =>
        [...target.querySelectorAll("button")].map((button) => button.textContent?.trim()).filter(Boolean);

    /** The arguments after the text, of a translation that the chat's automatic translation asks for. */
    const automatic = [false, undefined, undefined, true];

    it("translates the five default options together and keeps each label with its suggestion", async () => {
        const messages = ["One", "Two", "Three", "Four", "Five"];
        settings.memoryTranslateMedia.translator = "en";
        vi.mocked(translate).mockImplementation(async (text) => text.toUpperCase().replaceAll("\n", "\r\n"));
        setChatMeta(chatK, { suggestMessages: messages, autoTranslate: true });
        const input = vi.fn();
        open(input);
        await settle();
        expect(labels()).toEqual(messages.map((text) => text.toUpperCase()));
        expect(translate).toHaveBeenCalledTimes(1);
        expect(stored(chatK)).toEqual(messages);
        [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === "FOUR")!.click();
        expect(input).toHaveBeenCalledWith("Four");
    });

    it.each([
        ["protected", "{{img::icon}}"],
        ["multiline", "two\nlines"],
        ["oversized", "x".repeat(5000)],
    ])("keeps a %s suggestion intact", async (_kind, text) => {
        settings.memoryTranslateMedia.translator = "en";
        setChatMeta(chatK, { suggestMessages: ["First", text], autoTranslate: true });
        open();
        await settle();
        expect(vi.mocked(translate).mock.calls).toEqual([
            ["First", ...automatic],
            [text, ...automatic],
        ]);
    });

    it("sends no suggestion to a translator once Translator Language is Disabled with their translation shown", async () => {
        settings.memoryTranslateMedia.translator = "en";
        setChatMeta(chatK, { suggestMessages: ["One", "Two"] });
        open();
        target.querySelector<HTMLButtonElement>("button:has(.lucide-languages)")!.click();
        flushSync();
        await settle();
        expect(translate).toHaveBeenCalledOnce();

        // The toggle hides with the language, so nobody could turn the translation off again.
        settings.memoryTranslateMedia.translator = "";
        flushSync();
        expect(target.querySelector(".lucide-languages")).toBeNull();
        setChatMeta(chatK, { suggestMessages: ["Three", "Four"] });
        flushSync();
        await settle();
        expect(translate).toHaveBeenCalledOnce();
        expect(labels()).toEqual(["Three", "Four"]);
    });

    it("asks for a translation that was cut off again only when its button turns the translation on", async () => {
        settings.memoryTranslateMedia.translator = "en";
        setChatMeta(chatK, { suggestMessages: ["One"], autoTranslate: true });
        open();
        await settle();
        const press = async () => {
            target.querySelector<HTMLButtonElement>("button:has(.lucide-languages)")!.click();
            flushSync();
            await settle();
        };
        const askedAutomatically = () => vi.mocked(translate).mock.calls.map((call) => call[4]);
        expect(askedAutomatically()).toEqual([true]);
        await press();
        await press();
        expect(askedAutomatically()).toEqual([true, false]);
        // That press was for that list.
        setChatMeta(chatK, { suggestMessages: ["Two"] });
        flushSync();
        await settle();
        expect(askedAutomatically()).toEqual([true, false, true]);
    });

    it("keeps a previous chat's pending translation out of the selected chat's labels", async () => {
        const first = "[1] A first\n[2] A second";
        const second = "[1] B first\n[2] B second";
        const resolve = translations([first, second]);
        setChatMeta(chatK, { suggestMessages: ["A first", "A second"], autoTranslate: true });
        setChatMeta(chatN, { suggestMessages: ["B first", "B second"], autoTranslate: true });
        open();
        await settle();
        expect(translate).toHaveBeenCalledWith(first, ...automatic);

        select(chatN);
        await settle();
        expect(labels()).toEqual(["B first", "B second"]);
        resolve(first, "[1] Translated A first\n[2] Translated A second");
        await settle();
        expect(labels()).toEqual(["B first", "B second"]);
        resolve(second, "[1] Translated B first\n[2] Translated B second");
        await settle();
        expect(labels()).toEqual(["Translated B first", "Translated B second"]);
    });

    it("lets a replacement suggestion list supersede its pending translation without mixing lists", async () => {
        const previous = "[1] Old first\n[2] Old second";
        const next = "[1] New first\n[2] New second";
        const resolve = translations([previous, "Old first", "Old second", next]);
        setChatMeta(chatK, { suggestMessages: ["Old first", "Old second"], autoTranslate: true });
        open();
        await settle();
        resolve(previous, "[2] Translated old second\n[1] Translated old first");
        await settle();
        resolve("Old first", "Translated old first");
        await settle();
        expect(translate).toHaveBeenCalledWith("Old second", ...automatic);

        setChatMeta(chatK, { suggestMessages: ["New first", "New second"] });
        flushSync();
        await settle();
        resolve(next, "[1] Translated new first\n[2] Translated new second");
        await settle();
        expect(labels()).toEqual(["Translated new first", "Translated new second"]);

        resolve("Old second", "Translated old second");
        await settle();
        expect(labels()).toEqual(["Translated new first", "Translated new second"]);
    });

    it("refreshes rendered suggestion styles on local approval and remote revocation without changing source or selection", async () => {
        vi.spyOn(performance, "now").mockReturnValue(0);
        vi.mocked(ParseMarkdown).mockImplementation(mocks.realParseMarkdown!);
        const imported = '@import "https://suggest.example/a.css";';
        setChatMeta(chatK, {
            suggestMessages: [
                `<style>${imported}.suggest-probe{color:red}</style>\n\n<span class="suggest-probe">Reply</span>`,
            ],
        });
        open();

        const styleText = () =>
            Array.from(target.querySelectorAll("style"))
                .map((style) => style.textContent ?? "")
                .join("\n");
        const until = async (ready: () => boolean) => {
            for (let round = 0; round < 50; round++) {
                flushSync();
                if (ready()) return;
                await Promise.resolve();
            }
            flushSync();
            expect(ready()).toBe(true);
        };

        await until(() => target.querySelector(".x-risu-suggest-probe")?.textContent === "Reply");
        expect(styleText()).toContain(".x-risu-suggest-probe");
        expect(styleText()).not.toContain(imported);

        allowCssImportHost("suggest.example");
        await until(() => styleText().includes(imported));
        expect(styleText()).toContain(imported);

        settings.ui.allowedCssImportHosts = [];
        await until(() => !styleText().includes(imported) && styleText().includes(".x-risu-suggest-probe"));
        expect(styleText()).not.toContain(imported);
    });

    it("loads a suggestion's pictures from approved servers only, whatever the card may load", async () => {
        vi.mocked(ParseMarkdown).mockImplementation(mocks.realParseMarkdown!);
        updateCharacter("c", { remoteMedia: { allowed: ["card.example"], refused: [] } });
        allowCssImportHost("approved.example");
        const pictures = ["approved", "card"].map((name) => `<img alt="${name}" src="https://${name}.example/a.png">`);
        setChatMeta(chatK, { suggestMessages: [pictures.join("")] });
        open();
        await vi.waitFor(() => expect(target.querySelectorAll("img")).toHaveLength(2));
        const source = (name: string) => target.querySelector(`img[alt="${name}"]`)!.getAttribute("src");
        expect(source("approved")).toBe("https://approved.example/a.png");
        expect(source("card")).toMatch(/^data:image\/svg\+xml;held=/);
    });
});

afterEach(async () => {
    for (const release of releases.splice(0)) {
        release();
    }
    flushSync();
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    replaceGenerations([]);
    chatStore.releaseFeedLocks();
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe("suggestions when this device withholds a plugin", () => {
    const pluginName = "notes";
    const displayName = "Reading Notes";
    const refusal = () => language.devicePlugins.auxRequestRefused(displayName, 1);
    const suggestionText = () => target.textContent?.trim();

    async function withholdNotes() {
        settings.plugins = [pluginFixture(pluginName, { displayName, neededForAuxRequests: true })];
        await setPluginOffHere(pluginName, true);
    }

    function expectNoDialog() {
        expect(alertConfirm).not.toHaveBeenCalled();
        expect(alertError).not.toHaveBeenCalled();
        expect(alertNormal).not.toHaveBeenCalled();
        expect(target.querySelector('dialog, [role="dialog"], [role="alertdialog"]')).toBeNull();
    }

    beforeEach(() => vi.clearAllMocks());

    afterEach(async () => {
        await setPluginOffHere(pluginName, false);
        localStorage.removeItem("risu-plugins-off-here");
    });

    it("shows one refusal line without a request or dialog and resumes after a temporary load", async () => {
        await withholdNotes();
        open();
        expect(requestChatData).not.toHaveBeenCalled();
        expect(suggestionText()).toBe(refusal());
        expectNoDialog();

        await loadPluginForNow(pluginName);
        await tick();
        expect(suggestionText()).toBe("");
        expect(requestChatData).not.toHaveBeenCalled();

        send(chatK)();
        expect(requested()).toEqual(["k"]);
        await answer(0, "- A new reply");
        expect(suggestionText()).toBe("A new reply");
    });

    it("drops the refusal when changing chats and when the plugin is no longer needed", async () => {
        await withholdNotes();
        open();
        expect(suggestionText()).toBe(refusal());

        select(chatN);
        expect(suggestionText()).toBe("");
        select(chatK);
        expect(suggestionText()).toBe("");

        send(chatK)();
        expect(suggestionText()).toBe(refusal());
        expect(requestChatData).not.toHaveBeenCalled();

        settings.plugins[0].neededForAuxRequests = false;
        flushSync();
        expect(suggestionText()).toBe("");
        send(chatK)();
        expect(requested()).toEqual(["k"]);
        await answer(0);
    });

    it("shows the same list again after a refused reroll once the plugin is loaded", async () => {
        setChatMeta(chatK, { suggestMessages: ["Cross the bridge"] });
        await withholdNotes();
        open();
        await tick();
        expect(suggestionText()).toBe("Cross the bridge");

        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        target.querySelector<HTMLButtonElement>("button")!.click();
        await tick();
        await tick();
        expect(suggestionText()).toBe(refusal());

        await loadPluginForNow(pluginName);
        await tick();
        await tick();
        expect(suggestionText()).toBe("Cross the bridge");
        expect(stored(chatK)).toEqual(["Cross the bridge"]);
        expect(requestChatData).not.toHaveBeenCalled();
    });

    it("makes an ordinary request with an empty device list and leaves its failure silent", async () => {
        settings.plugins = [pluginFixture(pluginName, { displayName, neededForAuxRequests: true })];
        vi.mocked(requestChatData).mockResolvedValueOnce({ type: "fail", result: "The provider was unavailable." });
        open();
        expect(requestChatData).toHaveBeenCalledOnce();
        await tick();
        expect(suggestionText()).toBe("");
        expect(buttons()).toBe(1);
        expectNoDialog();
    });
});

describe("Suggestion's requests follow the local sends per chat", () => {
    it.each([
        ["gpt-test", [{ role: "user", content: "User:hello from k,User:Go on." }]],
        [
            "mancer",
            [
                { role: "user", content: "hello from k" },
                { role: "user", content: "Go on." },
            ],
        ],
    ])("sends %s a message without the comment and the hidden key it keeps", (model, rows) => {
        mocks.subModel = model;
        chatStore.appendMessage(chatK, message("k2", "user", "Go on{{comment::note to self}}{{hidden_key::dragon}}."));
        open();
        expect(vi.mocked(requestChatData).mock.lastCall![0].formated.slice(1)).toEqual(rows);
    });

    it.each(["gpt-test", "mancer"])("omits stored reasoning from the last ten turns sent to %s", (model) => {
        mocks.subModel = model;
        const data = Array.from({ length: 10 }, (_, i) => `<Thoughts>Step ${i}\nDetails</Thoughts>Reply ${i}`);
        data.forEach((text, i) => chatStore.appendMessage(chatK, message(`r${i}`, "char", text)));
        open();
        const rows = vi.mocked(requestChatData).mock.lastCall![0].formated.slice(1);
        expect(
            rows
                .map(({ content }) => content)
                .join("")
                .match(/<Thoughts>/g) ?? [],
        ).toHaveLength(0);
        const replies = data.map((_, i) => `Reply ${i}`);
        expect(rows).toEqual(
            model === "mancer"
                ? replies.map((content) => ({ role: "assistant", content }))
                : [{ role: "user", content: replies.map((text) => `C:${text}`).join(",") }],
        );
        expect(
            findChat(chatK)!
                .message.slice(-10)
                .map((row) => row.data),
        ).toEqual(data);
    });

    it("opened while no send runs, requests for the selected chat and shows the result stored on it", async () => {
        open();
        expect(requested()).toEqual(["k"]);
        expect(creating()).toBe(true);
        expect(buttons()).toBe(0);

        await answer(0);
        expect(stored(chatK)).toEqual(["one", "two"]);
        expect(stored(chatN)).toBeUndefined();
        expect(creating()).toBe(false);
        // The refresh button and two buttons per suggestion.
        expect(buttons()).toBe(5);
    });

    it.each(["stored list", "transcript tail"] as const)(
        "discards suggestions when the %s changes during the request",
        async (changed) => {
            const revision = (n: number) => `00000000-0000-4000-8000-000000000001:1:${n}`;
            chatStore.seedChats(
                [chatK, chatN].map(({ chaId, chatId }) => ({ characterId: chaId, id: chatId, revision: revision(1) })),
                [{ characterId: chatK.chaId, ids: [chatK.chatId, chatN.chatId], revision: revision(1) }],
            );
            // The fixture's chat defaults have already reached storage when the request starts.
            const work = chatStore.takeChatWork(new Set());
            chatStore.ackChatWork(
                work,
                work.groups.map(({ characterId, chatId }) => ({ characterId, id: chatId, revision: revision(1) })),
                [],
            );
            const saves = vi.spyOn(chatStore, "setChatMeta");
            open();
            expect(requested()).toEqual(["k"]);
            if (changed === "stored list") {
                const held = findChat(chatK)!;
                expect(
                    chatStore.hydrateChat({
                        characterId: chatK.chaId,
                        id: chatK.chatId,
                        revision: revision(2),
                        data: { ...JSON.parse(JSON.stringify(held)), suggestMessages: ["Fresh suggestion"] },
                    }),
                ).toBe(true);
            } else {
                chatStore.appendMessage(chatK, message("next", "char", "The conversation moved on"));
            }
            flushSync();
            expect(mocks.requests[0].signal?.aborted).toBe(false);

            await answer(0, "- Stale suggestion");

            expect.soft(stored(chatK)).toEqual(changed === "stored list" ? ["Fresh suggestion"] : undefined);
            expect.soft(target.textContent).not.toContain("Stale suggestion");
            expect(saves).not.toHaveBeenCalledWith(
                chatK,
                expect.objectContaining({ suggestMessages: expect.anything() }),
            );
        },
    );

    it("an answer without suggestions writes nothing over a chat that has none, and clears one that has", async () => {
        open();
        await answer(0, "no list here");
        expect(stored(chatK)).toBeUndefined();

        setChatMeta(chatK, { suggestMessages: ["old"] });
        flushSync();
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        (target.querySelector("button") as HTMLButtonElement).click();
        await Promise.resolve();
        flushSync();
        await answer(1, "no list here");
        expect(stored(chatK)).toEqual([]);
    });

    it.each(["success", "fail"] as const)(
        "stores and shows no suggestion of an answer cut off at a token limit (%s), and names the setting without asking again",
        async (type) => {
            vi.mocked(requestChatData).mockClear();
            vi.mocked(requestChatData).mockResolvedValueOnce({ type, result: "- one\n- tw", endReason: "length" });
            chatStore.appendMessage(chatK, message("k2", "char", `A ${type} that is cut off`));
            open();
            await tick();
            await tick();
            const expectCutOff = () => {
                expect(target.textContent?.trim()).toBe(language.suggestionsCutOff);
                expect(stored(chatK) ?? []).toEqual([]);
                expect(buttons()).toBe(1);
                expect(requestChatData).toHaveBeenCalledOnce();
            };
            expectCutOff();
            // The same request would be paid for and cut off again.
            send(chatK)();
            expectCutOff();
            await unmount(mounted.pop()!);
            open();
            expectCutOff();
            await unmount(mounted.pop()!);
            select(chatN);
            select(chatK);
            open();
            expectCutOff();
        },
    );

    it.each(["a reply", "a raised limit", "a press"] as const)(
        "requests suggestions that were cut off again after %s",
        async (reason) => {
            settings.presets = [normalizePreset({ id: "p", name: "Prompt" })];
            vi.mocked(requestChatData).mockResolvedValueOnce({ type: "success", result: "- on", endReason: "length" });
            chatStore.appendMessage(chatK, message("k2", "char", `Cut off before ${reason}`));
            open();
            await tick();
            await tick();
            expect(target.textContent).toContain(language.suggestionsCutOff);
            expect(requested()).toEqual([]);
            if (reason === "a press") {
                vi.mocked(alertConfirm).mockResolvedValueOnce(true);
                target.querySelector("button")!.click();
                await tick();
                flushSync();
            } else {
                const end = send(chatK);
                if (reason === "a reply") chatStore.appendMessage(chatK, message("k3", "char", "The next reply"));
                else activePreset.maxResponse += 100;
                end();
            }
            expect(requested()).toEqual(["k"]);
            await answer(0);
            expect(stored(chatK)).toEqual(["one", "two"]);
            expect(target.textContent).not.toContain(language.suggestionsCutOff);
        },
    );

    it("shows suggestions that another device stored for the chat in place of the line about its own cut off ones", async () => {
        vi.mocked(requestChatData).mockResolvedValueOnce({ type: "success", result: "- on", endReason: "length" });
        chatStore.appendMessage(chatK, message("k2", "char", "Cut off here, whole on the phone"));
        open();
        await tick();
        await tick();
        expect(target.textContent).toContain(language.suggestionsCutOff);

        setChatMeta(chatK, { suggestMessages: ["Cross the bridge"] });
        flushSync();
        await tick();
        await tick();
        expect(target.textContent).toContain("Cross the bridge");
        expect(target.textContent).not.toContain(language.suggestionsCutOff);
    });

    it("names the setting when a press replaced the shown suggestions and its answer was cut off", async () => {
        chatStore.appendMessage(chatK, message("k2", "char", "Cut off after a press"));
        setChatMeta(chatK, { suggestMessages: ["Older"] });
        open();
        vi.mocked(requestChatData).mockResolvedValueOnce({ type: "success", result: "- on", endReason: "length" });
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        target.querySelector("button")!.click();
        for (let i = 0; i < 5; i++) await tick();
        flushSync();
        expect(target.textContent?.trim()).toBe(language.suggestionsCutOff);
        expect(stored(chatK)).toEqual(["Older"]);
    });

    it("opened while the selected chat sends, waits for that send's end to request", () => {
        const end = send(chatK);
        open();
        expect(requested()).toEqual([]);
        expect(buttons()).toBe(0);

        end();
        expect(requested()).toEqual(["k"]);
    });

    it("opened while another chat sends, requests nothing until that chat is selected after its send", () => {
        const end = send(chatN);
        open();
        expect(requested()).toEqual([]);
        // The selected chat is not sending: its controls show.
        expect(buttons()).toBe(1);

        end();
        expect(requested()).toEqual([]);
        select(chatN);
        expect(requested()).toEqual(["n"]);
        // A chat selected without a queued request gets none.
        select(chatK);
        expect(requested()).toEqual(["n"]);
    });

    it("opened while a send without a chat runs, requests for the selected chat when it ends", () => {
        const end = send(null);
        open();
        expect(requested()).toEqual([]);
        expect(buttons()).toBe(1);

        end();
        expect(requested()).toEqual(["k"]);
    });

    it.each([
        { first: "the selected chat", order: [chatK, chatN] },
        { first: "the background chat", order: [chatN, chatK] },
    ])("with two sends ending, $first first, each end requests or queues for its own chat", async ({ order }) => {
        open();
        await answer(0);
        setChatMeta(chatN, { suggestMessages: ["kept"] });
        expect(stored(chatK)).toEqual(["one", "two"]);

        // Each start clears its own chat's suggestions only.
        const ends = new Map<ChatRef, () => void>([[chatK, send(chatK)]]);
        flushSync();
        expect(stored(chatK)).toEqual([]);
        expect(stored(chatN)).toEqual(["kept"]);
        expect(buttons()).toBe(0);
        ends.set(chatN, send(chatN));
        flushSync();
        expect(stored(chatN)).toEqual([]);
        expect(requested()).toEqual(["k"]);

        ends.get(order[0])!();
        ends.get(order[1])!();
        // The selected chat's end requested for it, whether or not the other send was still running.
        expect(requested()).toEqual(["k", "k"]);
        expect(buttons()).toBe(0);
        expect(creating()).toBe(true);
        // The background chat's end queued it: selected, it requests for itself.
        select(chatN);
        expect(requested()).toEqual(["k", "k", "n"]);
    });

    it("a send's start cancels the running request for its chat, whose late answer is dropped", async () => {
        open();
        expect(requested()).toEqual(["k"]);
        const end = send(chatK);
        flushSync();
        expect(mocks.requests[0].signal?.aborted).toBe(true);
        expect(creating()).toBe(false);

        await answer(0);
        // The start stored the empty list; the cancelled request's answer did not land.
        expect(stored(chatK)).toEqual([]);
        end();
        expect(requested()).toEqual(["k", "k"]);
        await answer(1, "- late");
        expect(stored(chatK)).toEqual(["late"]);
    });

    it("another chat's send start leaves the selected chat's request and suggestions alone", async () => {
        open();
        const end = send(chatN);
        flushSync();
        expect(mocks.requests[0].signal?.aborted).toBe(false);
        await answer(0);
        expect(stored(chatK)).toEqual(["one", "two"]);
        expect(buttons()).toBe(5);
        end();
        expect(requested()).toEqual(["k"]);
    });
});

describe("suggestions across reservations with complete chat bindings", () => {
    const revision = (n: number) => `00000000-0000-4000-8000-000000000001:1:${n}`;
    const binding = (id: string) => ({ modelPresetId: `m-${id}`, promptPresetId: `p-${id}`, bindedPersona: `u-${id}` });
    const oldSuggestions = ["Keep exploring", "Ask about the bridge"];

    function ack(work: ReturnType<typeof chatStore.takeChatWork>, n: number) {
        chatStore.ackChatWork(
            work,
            work.groups.map(({ characterId, chatId }) => ({ characterId, id: chatId, revision: revision(n) })),
            [],
        );
        flushSync();
    }

    async function settle() {
        for (let i = 0; i < 5; i++) await Promise.resolve();
        flushSync();
    }

    beforeEach(() => {
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "c",
                    type: "character",
                    name: "C",
                    chats: ["k", "n"].map((id) => ({
                        id,
                        name: id.toUpperCase(),
                        note: "",
                        localLore: [],
                        message: [message(`${id}1`, "user", `hello from ${id}`)],
                        ...binding(id),
                        suggestMessages: id === "k" ? [...oldSuggestions] : ["N's suggestion"],
                    })),
                },
            ],
            botPresets: ["k", "n"].map((id) =>
                normalizePreset({
                    id: `p-${id}`,
                    name: `Prompt ${id}`,
                    autoSuggestPrompt: `Suggest a reply for ${id}.`,
                }),
            ),
            modelPresets: ["k", "n"].map((id) =>
                normalizeModelPreset(
                    {
                        name: `Model ${id}`,
                        mainSlot: { profileId: `f-${id}` },
                        subSlot: { profileId: `f-${id}` },
                    },
                    { id: `m-${id}` },
                ),
            ),
            modelProfiles: ["k", "n"].map((id) =>
                normalizeModelProfile({
                    id: `f-${id}`,
                    name: `Profile ${id}`,
                    modelId: "gpt4o",
                }),
            ),
            personas: ["k", "n"].map((id) => ({ id: `u-${id}`, name: `User ${id}`, icon: "", personaPrompt: "" })),
        });
        select(chatK);
        settings.memoryTranslateMedia.translator = "";
        chatStore.seedChats(
            [chatK, chatN].map(({ chaId, chatId }) => ({ characterId: chaId, id: chatId, revision: revision(1) })),
            [{ characterId: "c", ids: ["k", "n"], revision: revision(1) }],
        );
        ack(chatStore.takeChatWork(new Set()), 1);
        for (const ref of [chatK, chatN]) {
            expect(chatBinding(ref)?.ok).toBe(true);
            expect(chatStore.chatHasUnackedWork(ref)).toBe(false);
        }
    });

    const observeSuggestionWrites = () => {
        const writes = vi.spyOn(chatStore, "setChatMeta");
        return () => writes.mock.calls.filter(([, patch]) => Object.hasOwn(patch, "suggestMessages"));
    };

    function requestAfterReply() {
        open();
        const end = send(chatK);
        chatStore.appendMessage(chatK, message("k2", "char", "The bridge opens."));
        end();
        ack(chatStore.takeChatWork(new Set()), 2);
        expect(requested()).toEqual(["k"]);
        expect(creating()).toBe(true);
    }

    it.each(["before a lock", "during streaming", "before the feed arrives"])(
        "waits for the completed reply when another tab opens the chat %s",
        async (phase) => {
            const data = JSON.parse(JSON.stringify(findChat(chatK)));
            data.suggestMessages = [];
            if (phase !== "before a lock") data.message.push(message("k2", "char", "The bridge"));
            const hydrate = (n: number) =>
                expect(
                    chatStore.hydrateChat({
                        characterId: "c",
                        id: "k",
                        revision: revision(n),
                        data: structuredClone(data),
                    }),
                ).toBe(true);
            hydrate(2);
            if (phase === "before the feed arrives") open();
            if (phase === "before a lock") {
                replaceGenerations([
                    { jobId: "j", characterId: "c", chatId: "k", clientId: "other", kind: "send", startedAt: 1, at: 2 },
                ]);
            } else {
                chatStore.noteRemoteStreaming([
                    { characterId: "c", id: "k", streaming: [{ messageId: "k2", generationId: "g", seq: 1 }] },
                ]);
            }
            if (phase !== "before the feed arrives") open();
            flushSync();
            if (mocks.requests.length) await answer(0, "- Ask about the bridge");
            expect(stored(chatK)).toEqual([]);
            const started = phase === "before the feed arrives" ? 1 : 0;
            expect(requested()).toHaveLength(started);
            chatStore.markChatStale(chatK);
            replaceGenerations([]);
            chatStore.releaseFeedLocks();
            flushSync();
            expect(requested()).toHaveLength(started);
            data.message[1] = message("k2", "char", "The bridge collapses.");
            hydrate(3);
            flushSync();
            expect(requested()).toHaveLength(started + 1);
            expect(mocks.requests[started].prompt).toContain("The bridge collapses.");
            await answer(started, "- Find another crossing");
            expect(stored(chatK)).toEqual(["Find another crossing"]);
        },
    );

    it("uses the default system prompt with separate chat turns when the mancer preset prompt is empty", () => {
        mocks.subModel = "mancer";
        activePreset.autoSuggestPrompt = "";
        expect(activePreset.autoSuggestPrompt).toBe("");
        requestAfterReply();
        expect(vi.mocked(requestChatData).mock.lastCall?.[0].formated).toEqual([
            { role: "system", content: replacePlaceholders(defaultAutoSuggestPrompt, "C") },
            { role: "user", content: "hello from k" },
            { role: "assistant", content: "The bridge opens." },
        ]);
    });

    it("keeps the answer when a stored translation advances the chat revision during the request", async () => {
        requestAfterReply();
        const data = JSON.parse(JSON.stringify(findChat(chatK)));
        data.message[1].translation = {
            text: "Le pont s'ouvre.",
            sourceHash: translationSourceHash("The bridge opens."),
            targetLanguage: "fr",
            translatedAt: 1,
        };
        expect(chatStore.hydrateChat({ characterId: "c", id: "k", revision: revision(3), data })).toBe(true);
        flushSync();
        await answer(0, "- Cross the bridge");

        expect(stored(chatK)).toEqual(["Cross the bridge"]);
        expect(target.textContent).toContain("Cross the bridge");
        expect(findChat(chatK)?.message[1].translation).toEqual(data.message[1].translation);
        expect(requested()).toEqual(["k"]);
    });

    it("drops a late answer when a different chat reuses the same IDs and prompt inputs", async () => {
        requestAfterReply();
        const data = JSON.parse(JSON.stringify(findChat(chatK)));
        const replacement = "00000000-0000-4000-8000-000000000001:2:1";
        expect(chatStore.hydrateChat({ characterId: "c", id: "k", revision: replacement, data })).toBe(true);
        flushSync();
        const writes = observeSuggestionWrites();
        await answer(0, "- Late suggestion");
        expect(writes()).toEqual([]);
        expect(stored(chatK)).toEqual([]);
    });

    it.each(["earlier row", "prompt", "stored list"])(
        "drops an answer when the %s changes without moving the revision or tail id",
        async (change) => {
            requestAfterReply();
            if (change === "earlier row") chatStore.setMessageText(chatK, "k1", "Stay here.");
            else if (change === "prompt") activePreset.autoSuggestPrompt = "Suggest a cautious reply.";
            else setChatMeta(chatK, { suggestMessages: ["A newer suggestion"] });
            flushSync();
            await answer(0, "- Stale suggestion");
            expect(stored(chatK)).toEqual(change === "stored list" ? ["A newer suggestion"] : []);
            expect(target.textContent).not.toContain("Stale suggestion");
            expect(requested()).toEqual(["k"]);
        },
    );

    it("drops an answer that settles during a switch and stops after one empty replacement", async () => {
        requestAfterReply();
        mocks.requests[0].answer("- Cancelled");
        selectChat("c", "n");
        await settle();
        expect(stored(chatN)).toEqual(["N's suggestion"]);
        expect(stored(chatK)).toEqual([]);
        select(chatK);
        expect(requested()).toEqual(["k", "k"]);
        await answer(1, "No suggestions");
        select(chatN);
        select(chatK);
        expect(requested()).toEqual(["k", "k"]);
    });

    it.each(["stays mounted", "remounts in the other chat"])(
        "resumes a cancelled request once on return when the strip %s",
        async (lifecycle) => {
            requestAfterReply();
            select(chatN);
            if (lifecycle === "remounts in the other chat") {
                await unmount(mounted.pop()!);
                open();
            }
            expect(mocks.requests[0].signal?.aborted).toBe(true);
            expect(requested()).toEqual(["k"]);
            select(chatK);
            expect(requested()).toEqual(["k", "k"]);
            await answer(0, "- Cancelled");
            expect(creating()).toBe(true);
            expect(stored(chatK)).toEqual([]);
            await answer(1, "- Cross the bridge");
            expect(target.textContent).toContain("Cross the bridge");
            expect(stored(chatK)).toEqual(["Cross the bridge"]);
            expect(stored(chatN)).toEqual(["N's suggestion"]);
            select(chatN);
            select(chatK);
            expect(requested()).toEqual(["k", "k"]);
        },
    );

    it("consumes a queued request without asking when another answer arrived while away", async () => {
        requestAfterReply();
        select(chatN);
        setChatMeta(chatK, { suggestMessages: ["Already answered"] });
        await answer(0, "- Cancelled");
        expect(stored(chatN)).toEqual(["N's suggestion"]);
        select(chatK);
        await settle();
        expect(target.textContent).toContain("Already answered");
        expect(requested()).toEqual(["k"]);
    });

    it.each(["stays selected", "switches chats", "remounts while reserved", "ends while unmounted"] as const)(
        "keeps suggestions without writes or requests when an unchanged reservation %s",
        async (lifecycle) => {
            const writes = observeSuggestionWrites();
            open();
            const end = send(chatK);
            flushSync();
            expect(stored(chatK)).toEqual(oldSuggestions);
            expect(buttons()).toBe(0);

            setChatMeta(chatK, {
                oocLog: {
                    question: {
                        id: "question",
                        segment: "segment",
                        anchorMessageId: "k1",
                        question: "What does the bridge look like?",
                        answer: "Stone.",
                        time: 1,
                    },
                },
            });
            ack(chatStore.takeChatWork(new Set()), 2);
            expect(stored(chatK)).toEqual(oldSuggestions);

            if (lifecycle === "switches chats") {
                select(chatN);
                await settle();
                expect(target.textContent).toContain("N's suggestion");
                select(chatK);
                expect(buttons()).toBe(0);
                // Also settle while another binding is selected: compare K's inputs, not N's.
                select(chatN);
            } else if (lifecycle === "remounts while reserved" || lifecycle === "ends while unmounted") {
                await unmount(mounted.pop()!);
                if (lifecycle === "remounts while reserved") {
                    open();
                    expect(stored(chatK)).toEqual(oldSuggestions);
                    expect(buttons()).toBe(0);
                }
            }

            end();
            if (lifecycle === "ends while unmounted") open();
            if (lifecycle === "switches chats") select(chatK);
            await settle();
            expect(stored(chatK)).toEqual(oldSuggestions);
            expect(stored(chatN)).toEqual(["N's suggestion"]);
            expect(target.textContent).toContain("Keep exploring");
            expect(target.textContent).toContain("Ask about the bridge");
            expect(requested()).toEqual([]);
            expect(writes()).toEqual([]);
        },
    );

    it.each(["an appended message", "a changed suggestion prompt"] as const)(
        "clears once after %s during a reservation and stores fresh suggestions after the clear is saved",
        async (change) => {
            const writes = observeSuggestionWrites();
            open();
            const end = send(chatK);
            flushSync();
            expect(stored(chatK)).toEqual(oldSuggestions);
            expect(writes()).toEqual([]);
            if (change === "an appended message") {
                chatStore.appendMessage(chatK, message("k2", "char", "The bridge opens."));
            } else {
                activePreset.autoSuggestPrompt = "Suggest a cautious reply.";
            }
            flushSync();
            expect(requested()).toEqual([]);
            end();
            expect(stored(chatK)).toEqual([]);
            expect(writes()).toEqual([[chatK, { suggestMessages: [] }]]);
            expect(requested()).toEqual([]);

            const clear = chatStore.takeChatWork(new Set());
            await settle();
            // The clear must settle before the next request starts.
            expect(requested()).toEqual([]);
            ack(clear, 2);
            expect(requested()).toEqual(["k"]);
            if (change === "an appended message") expect(mocks.requests[0].prompt).toContain("C:The bridge opens.");
            else
                expect(vi.mocked(requestChatData).mock.lastCall?.[0].formated[0].content).toBe(
                    "Suggest a cautious reply.",
                );
            await answer(0, "- Cross the bridge\n- Wait here");
            expect(stored(chatK)).toEqual(["Cross the bridge", "Wait here"]);
            expect(target.textContent).toContain("Cross the bridge");
            expect(target.textContent).toContain("Wait here");
            expect(writes()).toEqual([
                [chatK, { suggestMessages: [] }],
                [chatK, { suggestMessages: ["Cross the bridge", "Wait here"] }],
            ]);
            expect(requested()).toEqual(["k"]);
        },
    );

    it("clears a background chat on load when its reservation began before it was loaded", async () => {
        const background = JSON.parse(JSON.stringify(findChat(chatN)!));
        chatStore.assembleChats(
            [{ chaId: "c" }],
            [
                {
                    characterId: "c",
                    id: "k",
                    revision: revision(1),
                    data: JSON.parse(JSON.stringify(findChat(chatK)!)),
                    trashedAt: null,
                },
                {
                    characterId: "c",
                    id: "n",
                    revision: revision(1),
                    name: "N",
                    fmIndex: 0,
                    ...binding("n"),
                },
            ],
            [{ characterId: "c", ids: ["k", "n"], revision: revision(1) }],
        );
        select(chatK);
        expect(findChat(chatN)).toBeUndefined();
        expect(chatBinding(chatN)?.ok).toBe(true);
        const writes = observeSuggestionWrites();
        open();
        const end = send(chatN);
        flushSync();
        expect(writes()).toEqual([]);
        const client = await import("src/ts/storage/resourceClient");
        vi.spyOn(client, "readRefs").mockResolvedValueOnce({
            epoch: "00000000-0000-4000-8000-000000000001",
            items: [],
            chats: [{ characterId: "c", id: "n", revision: revision(1), data: background, trashedAt: null }],
        });
        const releasePin = chatStore.pinChat(chatN);
        releases.push(releasePin);
        expect(await chatStore.ensureFullChatLoaded(chatN)).toBeDefined();
        flushSync();
        expect(stored(chatN)).toEqual([]);
        expect(stored(chatK)).toEqual(oldSuggestions);
        expect(writes()).toEqual([[chatN, { suggestMessages: [] }]]);
        expect(requested()).toEqual([]);
        end();
    });
});

describe("the reroll confirmation", () => {
    // With no translator the refresh button is the first control.
    const refresh = () => target.querySelector<HTMLButtonElement>("button")!;
    const labels = () =>
        [...target.querySelectorAll("button")].map((button) => button.textContent?.trim()).filter(Boolean);
    async function settle() {
        for (let i = 0; i < 5; i++) {
            await Promise.resolve();
        }
        flushSync();
    }

    it("rerolls the chat it was opened for, not the one selected when it is answered", async () => {
        open();
        await answer(0);
        expect(stored(chatK)).toEqual(["one", "two"]);

        let decide!: (confirmed: boolean) => void;
        vi.mocked(alertConfirm).mockImplementationOnce(
            () =>
                new Promise<boolean>((resolve) => {
                    decide = resolve;
                }),
        );
        refresh().click();
        select(chatN);
        decide(true);
        await settle();
        // Neither chat was rerolled: K keeps its suggestions and N got no request.
        expect(requested()).toEqual(["k"]);
        expect(stored(chatK)).toEqual(["one", "two"]);

        // Answered on the chat it was opened for: that chat is rerolled.
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        refresh().click();
        await settle();
        expect(requested()).toEqual(["k", "n"]);
    });

    it("requests nothing and keeps the list when the character was replaced under the same ids during the dialog", async () => {
        setChatMeta(chatK, { suggestMessages: ["one", "two"] });
        open();
        let decide!: (confirmed: boolean) => void;
        vi.mocked(alertConfirm).mockReturnValueOnce(new Promise<boolean>((resolve) => (decide = resolve)));
        refresh().click();

        const data = JSON.parse(JSON.stringify(findChat(chatK)));
        const owner = chatStore.chatOwnerToken("c");
        chatStore.forgetCharacterChats("c");
        chatStore.assembleChats(
            [{ chaId: "c" }],
            [{ characterId: "c", id: "k", revision: "r1", trashedAt: null, data }],
            [{ characterId: "c", revision: "o1", ids: ["k"] }],
        );
        select(chatK);
        expect(chatStore.chatOwnerToken("c")).not.toBe(owner);
        decide(true);
        await settle();
        expect(requested()).toEqual([]);
        expect(stored(chatK)).toEqual(["one", "two"]);
        expect(labels()).toEqual(["one", "two"]);
    });

    it("keeps the list through rerolls that a running generation refuses, and an accepted one clears it", async () => {
        setChatMeta(chatK, { suggestMessages: ["one", "two"] });
        open();
        replaceGenerations([
            { jobId: "j", characterId: "c", chatId: "k", clientId: "other", kind: "send", startedAt: 1, at: 2 },
        ]);
        flushSync();
        // The second one finds the chat already waiting for the generation's end.
        for (let i = 0; i < 2; i++) {
            vi.mocked(alertConfirm).mockResolvedValueOnce(true);
            refresh().click();
            await settle();
            expect(requested()).toEqual([]);
            expect(labels()).toEqual(["one", "two"]);
        }
        replaceGenerations([]);
        flushSync();
        await settle();
        expect(requested()).toEqual([]);
        expect(labels()).toEqual(["one", "two"]);

        // A failed answer brings no new list, so what is shown after it is what the reroll left.
        vi.mocked(requestChatData).mockClear().mockResolvedValueOnce({ type: "fail", result: "Unavailable." });
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        refresh().click();
        await settle();
        expect(requestChatData).toHaveBeenCalledOnce();
        expect(creating()).toBe(false);
        expect(labels()).toEqual([]);
    });
});

describe("suggestions from a window", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
    afterEach(() => vi.useRealTimers());
    const settleRead = async () => {
        await vi.advanceTimersByTimeAsync(0);
        await tick();
    };

    async function historicalSuggestions(
        rows = [
            message("old", "char", "Earlier context"),
            message("k1", "user", "hello from k"),
            message("tail", "char", "Authoritative reply"),
        ],
        start = 1,
        end = 2,
    ) {
        const chat = await import("src/ts/storage/chatStore.svelte");
        const client = await import("src/ts/storage/resourceClient");
        const epoch = "11111111-2222-4333-8444-555555555555";
        const revision = `${epoch}:1:2`;
        const full = { ...JSON.parse(JSON.stringify(findChat(chatK))), message: rows };
        chat.forgetCharacter("c");
        chat.assembleChats(
            [{ chaId: "c" }],
            [{ characterId: "c", id: "k", revision: `${epoch}:1:1`, data: full, trashedAt: null }],
            [{ characterId: "c", revision, ids: ["k"] }],
        );
        chat.seedChats([{ characterId: "c", id: "k", revision: `${epoch}:1:1` }], []);
        select(chatK);
        const page = (from: number, to: number, rev = revision, data = rows) => ({
            epoch,
            items: [],
            chatWindows: [
                {
                    characterId: "c",
                    id: "k",
                    revision: rev,
                    data: { ...full, message: data.slice(from, to) },
                    trashedAt: null,
                    totalMessages: data.length,
                    startIndex: from,
                    hasOlder: from > 0,
                    hasNewer: to < data.length,
                    omittedMeta: ["memos" as const],
                    memoCount: 0,
                    oocCount: 0,
                },
            ],
        });
        const read = vi.spyOn(client, "readRefs").mockResolvedValueOnce(page(start, end, `${epoch}:1:2`));
        expect(await chat.loadChatWindow(chatK, { startIndex: start, limit: end - start })).toBe(true);
        read.mockReset().mockResolvedValue(page(0, rows.length));
        const release = vi.fn();
        const pin = chat.pinChat;
        vi.spyOn(chat, "pinChat").mockImplementation((ref) => {
            release.mockImplementation(pin(ref));
            return release;
        });
        const held = JSON.parse(JSON.stringify(findChat(chatK)!.message));
        const window = JSON.parse(JSON.stringify(chat.chatWindow(chatK)));
        const unchanged = () => {
            expect(findChat(chatK)!.message).toEqual(held);
            expect(chat.chatWindow(chatK)).toEqual(window);
        };
        return { chat, read, page, full, epoch, revision, release, unchanged };
    }

    it("requests suggestions from detached tail rows and holds the chat pin through the answer", async () => {
        const h = await historicalSuggestions();
        let resolve!: () => void;
        const gate = new Promise<void>((done) => {
            resolve = done;
        });
        h.read.mockImplementationOnce(async () => {
            await gate;
            return h.page(0, 3);
        });
        open();
        expect(requested()).toEqual([]);
        expect(h.release).not.toHaveBeenCalled();
        resolve();
        await settleRead();
        expect(requested()).toEqual(["k"]);
        expect(mocks.requests[0]?.prompt).toBe("C:Earlier context,User:hello from k,C:Authoritative reply");
        expect(h.read).toHaveBeenCalledTimes(1);
        expect(h.read.mock.calls[0][1]?.chatWindows).toEqual([
            expect.objectContaining({ characterId: "c", id: "k", limit: 10, beforeIndex: undefined }),
        ]);
        h.unchanged();
        expect(h.release).not.toHaveBeenCalled();
        await answer(0, "- Follow the latest reply");
        expect(stored(chatK)).toEqual(["Follow the latest reply"]);
        expect(h.release).toHaveBeenCalledTimes(1);
    });

    it.each(["unchanged", "edited"])(
        "checks an %s detached tail after a refresh without asking the model again",
        async (change) => {
            const h = await historicalSuggestions();
            open();
            await settleRead();
            const refreshed = `${h.epoch}:1:3`;
            const rows = structuredClone(h.full.message);
            if (change === "edited") rows[2].data = "Revised reply";
            expect(h.chat.hydrateChatWindow(h.page(1, 2, refreshed, rows).chatWindows[0])).toBe("applied");
            h.read.mockResolvedValue(h.page(0, 3, refreshed, rows));
            await answer(0, "- Follow the latest reply");
            await settleRead();
            expect(stored(chatK)).toEqual(change === "edited" ? undefined : ["Follow the latest reply"]);
            expect(h.read).toHaveBeenCalledTimes(2);
            expect(requested()).toEqual(["k"]);
            expect(h.release).toHaveBeenCalledTimes(1);
        },
    );

    it.each(["ten held rows", "index zero"])("uses the true tail without a read with %s", async (reason) => {
        const rows = Array.from({ length: reason === "index zero" ? 3 : 14 }, (_, i) => ({
            ...message(`m${i}`, "char", `row ${i}`),
            disabled: i === 12,
            isComment: i === 13,
        }));
        const h = await historicalSuggestions(rows, reason === "index zero" ? 0 : 3, rows.length);
        open();
        await settleRead();
        expect(mocks.requests[0]?.prompt).toBe(
            reason === "index zero"
                ? "C:row 0,C:row 1,C:row 2"
                : "C:row 4,C:row 5,C:row 6,C:row 7,C:row 8,C:row 9,C:row 10,C:row 11,C:row 12,C:row 13",
        );
        expect(h.read).not.toHaveBeenCalled();
        h.unchanged();
    });

    it("restarts from the tail when a page revision changes and prompts from ten physical rows", async () => {
        const rows = Array.from({ length: 14 }, (_, i) => ({
            ...message(`m${i}`, "char", `row ${i}`),
            disabled: i === 12,
            isComment: i === 13,
        }));
        const h = await historicalSuggestions(rows, 12, 14);
        const changed = rows.map((row) => ({ ...row, data: `new ${row.data}` }));
        h.read
            .mockReset()
            .mockResolvedValueOnce(h.page(9, 14))
            .mockResolvedValueOnce(h.page(4, 9, `${h.epoch}:1:3`, changed))
            .mockResolvedValueOnce(h.page(9, 14, `${h.epoch}:1:3`, changed))
            .mockResolvedValueOnce(h.page(4, 9, `${h.epoch}:1:3`, changed));
        open();
        await settleRead();
        expect(mocks.requests[0]?.prompt).toBe(
            "C:new row 4,C:new row 5,C:new row 6,C:new row 7,C:new row 8,C:new row 9,C:new row 10,C:new row 11,C:new row 12,C:new row 13",
        );
        expect(h.read.mock.calls.map(([, options]) => options?.chatWindows?.[0]?.beforeIndex)).toEqual([
            undefined,
            9,
            undefined,
            9,
        ]);
        expect(h.read.mock.calls.every(([, options]) => !options?.chats?.length)).toBe(true);
        h.unchanged();
    });

    it.each(["local work", "unavailable reads", "moving revisions"])(
        "falls back to full history for %s",
        async (reason) => {
            const h = await historicalSuggestions();
            if (reason === "local work") setChatMeta(chatK, { note: "unsaved" });
            let pages = 0;
            h.read.mockImplementation(async (_refs, options) => {
                if (options?.chats?.length)
                    return {
                        epoch: h.epoch,
                        items: [],
                        chats: [{ characterId: "c", id: "k", revision: h.revision, data: h.full, trashedAt: null }],
                    };
                if (reason === "unavailable reads") throw new Error("offline");
                pages++;
                return h.page(
                    options?.chatWindows?.[0]?.beforeIndex === undefined ? 2 : 1,
                    options?.chatWindows?.[0]?.beforeIndex === undefined ? 3 : 2,
                    `${h.epoch}:1:${pages}`,
                );
            });
            const fullLoad = vi.spyOn(h.chat, "ensureFullChatLoaded");
            vi.spyOn(console, "error").mockImplementation(() => {});
            open();
            await settleRead();
            if (reason === "local work") {
                expect(fullLoad).toHaveBeenCalledWith(chatK);
                expect(requested()).toEqual([]);
                expect(h.read.mock.calls.some(([, options]) => options?.chats?.length)).toBe(true);
                h.unchanged();
                return;
            }
            expect(mocks.requests[0]?.prompt).toBe("C:Earlier context,User:hello from k,C:Authoritative reply");
            expect(h.read.mock.calls.some(([, options]) => options?.chats?.length)).toBe(true);
            expect(h.chat.chatWindow(chatK)).toBeUndefined();
        },
    );

    it.each(["unmount", "owner replacement", "send starts"] as const)(
        "does not request suggestions after %s during a detached read",
        async (change) => {
            const h = await historicalSuggestions();
            let resolve!: () => void;
            const gate = new Promise<void>((done) => {
                resolve = done;
            });
            h.read.mockImplementationOnce(async () => {
                await gate;
                return h.page(0, 3);
            });
            open();
            expect(requested()).toEqual([]);
            expect(h.release).not.toHaveBeenCalled();
            if (change === "unmount") await unmount(mounted.pop()!);
            else if (change === "owner replacement") h.chat.forgetCharacterChats("c");
            else send(chatK);
            resolve();
            await settleRead();
            expect(requested()).toEqual([]);
            expect(stored(chatK)).toEqual(change === "send starts" ? [] : undefined);
            expect(h.release).toHaveBeenCalledTimes(1);
        },
    );
});
