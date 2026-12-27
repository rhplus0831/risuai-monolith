// @vitest-environment happy-dom

import { expect, it, vi } from "vitest";
import { language } from "src/lang";
import {
    attachments,
    flushSync,
    holdHook,
    holdUploads,
    mountHookComposer,
    pastePicture,
    pickHeldTextFile,
    selectChat,
    sentTexts,
    settle,
    setupComposerTests,
    until,
} from "./tests/defaultChatScreenHarness";

// Sends while files are still on their way into the composer.

const { io, transcript, authFetch, tts } = await vi.hoisted(async () =>
    (await import("./tests/defaultChatScreenHarness")).createComposerMocks(vi),
);

vi.mock("src/ts/process/tts", () => tts);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: io.confirm,
        alertError: io.alertError,
        alertToast: io.alertToast,
    }),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch }),
);
vi.mock("src/ts/util", async (original) => ({
    ...(await original<typeof import("src/ts/util")>()),
    selectMultipleFileHandles: io.selectFiles,
}));
vi.mock("src/ts/plugins/plugins.svelte", async () =>
    (await import("src/ts/plugins/tests/pluginsMock")).createPluginLoaderMock(),
);

setupComposerTests(io, transcript);

type Composer = Awaited<ReturnType<typeof mountHookComposer>>;
/** The chat that is open after mounting. */
const open = { chaId: "c", chatId: "a" };

const pressSend = (ui: Composer) => ui.click(ui.target.querySelector(".button-icon-send"));
const attachmentStatus = (ui: Composer) =>
    ui.target.querySelector("[data-composer-attachment-status]")?.textContent?.trim() ?? "";

it.each(["button", "Enter", "Continue", "Send Draft", "Enter in the Draft"] as const)(
    "sends once, with the picture that was still uploading at the press (%s)",
    async (way) => {
        const draft = way === "Send Draft" || way === "Enter in the Draft";
        const ui = await mountHookComposer(draft ? {} : { configureChat: () => {} });
        const uploads = await holdUploads();
        pastePicture(ui);
        await until(() => uploads.length === 1);
        ui.type("Look at this.");
        if (draft) ui.enter(ui.draft()!, "Look at this, please.");
        if (way === "Continue") ui.menu();
        const press = async () => {
            if (way === "button") pressSend(ui);
            else if (way === "Enter") ui.sendKey();
            else if (way === "Continue") ui.click(ui.menuItem(language.continueResponse));
            else if (way === "Send Draft") ui.click(ui.sendDraft());
            else ui.sendKey(ui.draft()!);
            await settle();
        };
        await press();
        expect(sentTexts()).toEqual([]);
        await press();
        expect(sentTexts()).toEqual([]);
        expect(ui.input().value).toBe("Look at this.");

        uploads[0].resolve("photo");
        await until(() => sentTexts().length > 0);
        await settle();
        expect(sentTexts()).toEqual([`${draft ? "Look at this, please." : "Look at this."}{{inlayed::photo}}`]);
        expect(ui.boxes()).toEqual(["", "", ""]);
        expect(attachments(ui)).toBe(0);
    },
);

it.each(["Send", "Draft hook"] as const)("waits for a text file that is still being read (%s)", async (way) => {
    const ui = await mountHookComposer(way === "Draft hook" ? {} : { configureChat: () => {} });
    io.createJob.mockImplementation(() => new Promise(() => {}));
    const hook = holdHook();
    const read = await pickHeldTextFile(ui);
    ui.type("What does it say?");
    pressSend(ui);
    await settle();
    expect(sentTexts()).toEqual([]);
    expect(io.runInputHook).not.toHaveBeenCalled();

    read();
    const withFile = expect.stringMatching(/^What does it say\?\{\{file::notes\.txt::[^}]+\}\}$/);
    if (way === "Send") {
        await until(() => sentTexts().length > 0);
        expect(sentTexts()).toEqual([withFile]);
        return;
    }
    await until(() => io.runInputHook.mock.calls.length > 0);
    expect(io.runInputHook.mock.calls.map(([, run]) => run.content)).toEqual([withFile]);
    hook.resolve("What does the file say?");
    await until(() => ui.draft()!.value === "What does the file say?");
});

it.each(["picture", "text file"] as const)(
    "runs slash commands at the press, without the %s on its way",
    async (kind) => {
        const ui = await mountHookComposer({ configureChat: () => {} });
        const { findChat } = await import("src/ts/storage/chatStore.svelte");
        const uploads = await holdUploads();
        const read = kind === "text file" ? await pickHeldTextFile(ui) : undefined;
        if (!read) pastePicture(ui);
        ui.type("/setvar key=hp 10 | /cut -1");
        pressSend(ui);
        await settle();
        expect(findChat(open)!.message.map((message) => message.data)).toEqual(["earlier question"]);
        expect(findChat(open)!.scriptstate).toEqual({ $hp: "10" });
        expect(ui.input().value).toBe("");

        if (read) read();
        else uploads[0].resolve("photo");
        await settle();
        expect(attachments(ui)).toBe(read ? 0 : 1);
        expect(ui.input().value).toMatch(read ? /^\{\{file::notes\.txt::[^}]+\}\}$/ : /^$/);
        expect(findChat(open)!.message).toHaveLength(1);
        expect(sentTexts()).toEqual([]);
    },
);

it("waits for the picture with a line whose unknown command makes it a message", async () => {
    const ui = await mountHookComposer({ configureChat: () => {} });
    const uploads = await holdUploads();
    pastePicture(ui);
    ui.type("/setvar key=hp 10 | /wave");
    pressSend(ui);
    await settle();
    expect(sentTexts()).toEqual([]);
    uploads[0].resolve("photo");
    await until(() => sentTexts().length > 0);
    expect(sentTexts()).toEqual(["/setvar key=hp 10 | /wave{{inlayed::photo}}"]);
});

it("says that a waiting Draft was not sent when a slash command from the main box ran meanwhile", async () => {
    const ui = await mountHookComposer();
    const uploads = await holdUploads();
    pastePicture(ui);
    ui.type("/setvar key=hp 10");
    ui.enter(ui.draft()!, "Look at this.");
    ui.click(ui.sendDraft());
    ui.sendKey();
    await settle();
    expect(ui.boxes()).toEqual(["", "Look at this.", ""]);
    expect(io.alertToast).toHaveBeenCalledExactlyOnceWith(language.waitingSendEnded(false));
    uploads[0].resolve("photo");
    await settle();
    expect(sentTexts()).toEqual([]);
});

it.each(["an edit", "another chat", "another persona", "another picture", "a removed attachment"] as const)(
    "keeps the message when the person made a change while the picture was uploading (%s)",
    async (change) => {
        const ui = await mountHookComposer({ configureChat: () => {} });
        const uploads = await holdUploads();
        pastePicture(ui, "first.png");
        await until(() => uploads.length === 1);
        if (change === "a removed attachment") {
            uploads[0].resolve("first");
            await until(() => attachments(ui) === 1);
            pastePicture(ui, "second.png");
            await until(() => uploads.length === 2);
        }
        ui.type("Look at this.");
        pressSend(ui);
        await settle();
        expect(sentTexts()).toEqual([]);
        if (change === "an edit") ui.type("Look at this, please.");
        else if (change === "another chat") {
            selectChat("c", "b");
            flushSync();
            await until(() => ui.input().value === "B from a previous page");
        } else if (change === "another persona") {
            const { chatBindingPatch } = await import("src/ts/storage/chatBinding.svelte");
            ui.settings.personas = [
                ...ui.settings.personas,
                { id: "other", name: "Other", personaPrompt: "", icon: "" },
            ];
            chatBindingPatch({ chaId: "c", chatId: "a" }, { personaId: "other" });
            flushSync();
        } else if (change === "another picture") {
            pastePicture(ui, "second.png");
            await until(() => uploads.length === 2);
        } else ui.click(ui.target.querySelector(`button[aria-label="${language.removeAttachment}"]`));

        for (const [i, upload] of uploads.entries()) upload.resolve(["first", "second"][i]);
        await settle();
        if (change === "another chat") {
            expect(attachments(ui)).toBe(0);
            selectChat("c", "a");
            flushSync();
        }
        await settle();
        expect(sentTexts()).toEqual([]);
        // The person knows about a change of their own to the message.
        const told = change === "another chat" || change === "another persona";
        expect(io.alertToast.mock.calls).toEqual(told ? [[language.waitingSendEnded(false)]] : []);

        pressSend(ui);
        await until(() => sentTexts().length > 0);
        const files = change === "a removed attachment" ? ["second"] : uploads.map((_, i) => ["first", "second"][i]);
        expect(sentTexts()).toEqual([
            `${change === "an edit" ? "Look at this, please." : "Look at this."}${files.map((id) => `{{inlayed::${id}}}`).join("")}`,
        ]);
    },
);

it("sends after the upload even if the keyboard reports the same text once more after the press", async () => {
    const ui = await mountHookComposer({ configureChat: () => {} });
    const uploads = await holdUploads();
    pastePicture(ui);
    await until(() => uploads.length === 1);
    ui.type("Look at this.");
    pressSend(ui);
    await settle();
    ui.type("Look at this.");
    await settle();
    uploads[0].resolve("photo");
    await until(() => attachments(ui) === 1 || sentTexts().length > 0);
    await settle();
    expect(sentTexts()).toEqual(["Look at this.{{inlayed::photo}}"]);
    expect(ui.input().value).toBe("");
});

it.each(["edits", "discards"] as const)("ends a waiting Send Draft when the person %s the Draft", async (change) => {
    const ui = await mountHookComposer();
    const uploads = await holdUploads();
    pastePicture(ui);
    ui.enter(ui.draft()!, "Look at this.");
    ui.click(ui.sendDraft());
    await settle();
    if (change === "edits") ui.enter(ui.draft()!, "Look at this, please.");
    else {
        io.confirm.mockResolvedValueOnce(true);
        ui.click(ui.target.querySelector(`button[aria-label="${language.inputHooks.discardDraft}"]`));
        await settle();
    }
    expect(ui.draft()!.value).toBe(change === "edits" ? "Look at this, please." : "");
    uploads[0].resolve("photo");
    await until(() => attachments(ui) === 1);
    await settle();
    expect(sentTexts()).toEqual([]);
    expect(io.alertToast).not.toHaveBeenCalled();
});

/** What ends a waiting send without a change to the message by the person. */
const ends = {
    "the chat screen closes": (ui: Composer) => ui.remount(),
    "Auto Translate Input is switched off": (ui: Composer) => {
        ui.settings.memoryTranslateMedia.useAutoTranslateInput = false;
    },
    "the chat is deleted": async () => {
        const { acceptRemoteChat } = await import("src/ts/storage/chatStore.svelte");
        acceptRemoteChat({ characterId: open.chaId, id: open.chatId, revision: null, data: null });
    },
    "the chat's stored text comes back": (ui: Composer) => until(() => ui.input().value === "B from a previous page"),
    "a Draft hook is chosen before a text file is in": async () => {
        const { setChatMeta } = await import("src/ts/storage/chatStore.svelte");
        setChatMeta(open, { draftHookId: "draft-hook" });
    },
    "the reply to continue is deleted": async () => {
        const { removeMessagesUnasked } = await import("src/ts/storage/chatStore.svelte");
        removeMessagesUnasked(open, ["a-answer"]);
    },
};

it.each(Object.keys(ends) as (keyof typeof ends)[])("says that a waiting message was not sent when %s", async (end) => {
    const ui = await mountHookComposer({ configureChat: () => {} });
    const uploads = await holdUploads();
    if (end === "Auto Translate Input is switched off")
        Object.assign(ui.settings.memoryTranslateMedia, {
            useAutoTranslateInput: true,
            translatorType: "google",
            translator: "ko",
        });
    if (end === "the chat's stored text comes back") selectChat("c", "b");
    flushSync();
    const read = end === "a Draft hook is chosen before a text file is in" ? await pickHeldTextFile(ui) : undefined;
    if (!read) pastePicture(ui);
    if (end !== "the chat's stored text comes back") ui.enter(ui.input(), "Look at this.");
    if (end === "the reply to continue is deleted") {
        ui.menu();
        ui.click(ui.menuItem(language.continueResponse));
    } else pressSend(ui);
    await settle();
    expect(io.alertToast).not.toHaveBeenCalled();

    await ends[end](ui);
    flushSync();
    await settle();
    if (read) read();
    else uploads[0].resolve("photo");
    await settle();
    expect(sentTexts()).toEqual([]);
    expect(io.alertToast).toHaveBeenCalledExactlyOnceWith(language.waitingSendEnded(end === "the chat is deleted"));
});

it("says how many files are on their way and whether a send waits, only in their chat and not for a quick upload", async () => {
    const ui = await mountHookComposer({ configureChat: () => {} });
    const uploads = await holdUploads();
    pastePicture(ui, "quick.png");
    await until(() => uploads.length === 1);
    uploads[0].resolve("quick");
    await until(() => attachments(ui) === 1);
    await settle(300);
    expect(attachmentStatus(ui)).toBe("");

    pastePicture(ui, "first.png");
    await settle(299);
    expect(attachmentStatus(ui)).toBe("");
    await settle(1);
    expect(attachmentStatus(ui)).toBe(language.attachingFiles(1, false));
    expect(ui.target.querySelector("[data-composer-attachment-status]")!.getAttribute("role")).toBe("status");
    pastePicture(ui, "second.png");
    expect(attachmentStatus(ui)).toBe(language.attachingFiles(2, false));
    pressSend(ui);
    expect(attachmentStatus(ui)).toBe(language.attachingFiles(2, true));
    ui.type("An edit ends the send.");
    expect(attachmentStatus(ui)).toBe(language.attachingFiles(2, false));

    selectChat("c", "b");
    flushSync();
    await until(() => ui.input().value === "B from a previous page");
    await settle(300);
    expect(attachmentStatus(ui)).toBe("");
    pressSend(ui);
    await until(() => sentTexts().length > 0);
    expect(sentTexts()).toEqual(["B from a previous page"]);

    selectChat("c", "a");
    flushSync();
    await settle(300);
    expect(attachmentStatus(ui)).toBe(language.attachingFiles(2, false));
    uploads[1].resolve("first");
    await until(() => attachments(ui) === 2);
    expect(attachmentStatus(ui)).toBe(language.attachingFiles(1, false));
    uploads[2].resolve("second");
    await until(() => attachments(ui) === 3);
    expect(attachmentStatus(ui)).toBe("");
});

it("says that the files come before sending only for a press that sends, not for one that makes a Draft", async () => {
    const ui = await mountHookComposer();
    const uploads = await holdUploads();
    pastePicture(ui);
    await until(() => uploads.length === 1);
    ui.enter(ui.input(), "Look at this.");
    ui.enter(ui.draft()!, "Look at this, please.");
    await settle(300);
    const press = {
        "Create Draft": () => pressSend(ui),
        "Send Draft": () => ui.click(ui.sendDraft()),
        Continue: () => {
            ui.menu();
            ui.click(ui.menuItem(language.continueResponse));
        },
    };
    for (const [way, sends] of [
        ["Create Draft", false],
        ["Send Draft", true],
        ["Create Draft", false],
        ["Continue", true],
    ] as const) {
        press[way]();
        expect(attachmentStatus(ui)).toBe(language.attachingFiles(1, sends));
    }
    // Without text there is nothing to make a Draft of.
    ui.enter(ui.input(), "");
    pressSend(ui);
    expect(attachmentStatus(ui)).toBe(language.attachingFiles(1, true));
});

it("promises to send after the translation only without a Draft hook, which makes a Draft of it", async () => {
    const ui = await mountHookComposer();
    await holdUploads();
    vi.spyOn(await import("src/ts/globalApi.svelte"), "globalFetch").mockReturnValue(new Promise(() => {}));
    Object.assign(ui.settings.memoryTranslateMedia, {
        useAutoTranslateInput: true,
        translatorType: "google",
        translator: "ko",
    });
    flushSync();
    pastePicture(ui);
    const box = ui.translation()!;
    box.value = "강을 바라본다.";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(700);
    const lines = () => [
        ui.target.querySelector("[data-composer-translation-status]")!.textContent!.trim(),
        attachmentStatus(ui),
    ];
    ui.sendKey(box);
    expect(lines()).toEqual(["", language.attachingFiles(1, false)]);

    const { setChatMeta } = await import("src/ts/storage/chatStore.svelte");
    setChatMeta(open, {}, ["draftHookId"]);
    flushSync();
    ui.sendKey(box);
    expect(lines()).toEqual([language.translationStatus.sendsAfterTranslation, language.attachingFiles(1, true)]);
});

it.each(["a file on its way", "text whose translation is still to come"] as const)(
    "offers no Continue with %s where it would offer none once that is in the box",
    async (coming) => {
        const ui = await mountHookComposer({
            configureChat: (chat) => {
                chat.message.push({ role: "user", data: "switched off", chatId: "a-off", disabled: true });
            },
        });
        const uploads = await holdUploads();
        if (coming !== "a file on its way") {
            Object.assign(ui.settings.memoryTranslateMedia, { useAutoTranslateInput: true, translator: "ko" });
            flushSync();
        }
        ui.menu();
        const offered = () => !(ui.menuItem(language.continueResponse) as HTMLButtonElement).disabled;
        expect(offered()).toBe(true);
        if (coming === "a file on its way") pastePicture(ui);
        else ui.enter(ui.translation()!, "강을 바라본다.");
        expect(offered()).toBe(false);

        if (coming === "a file on its way") {
            await until(() => uploads.length === 1);
            uploads[0].resolve("photo");
            await until(() => attachments(ui) === 1);
        } else ui.enter(ui.input(), "I look at the river.");
        expect(offered()).toBe(false);
    },
);

it("asks before the page closes for as long as a message waits for its file", async () => {
    const ui = await mountHookComposer({ configureChat: () => {} });
    const { unloadWarning } = await import("src/ts/storage/resourceSync.svelte");
    const uploads = await holdUploads();
    pastePicture(ui);
    ui.type("Look at this.");
    // The text itself is stored after a moment, so it needs no question.
    await until(() => !unloadWarning.active);
    pressSend(ui);
    await settle(1000);
    expect(unloadWarning.active).toBe(true);
    ui.type("Look at this, please.");
    await until(() => !unloadWarning.active);

    pressSend(ui);
    expect(unloadWarning.active).toBe(true);
    selectChat("c", "b");
    flushSync();
    expect(unloadWarning.active).toBe(false);
    uploads[0].resolve("photo");
    await settle();
});

it.each(["fails", "has an unsupported type"] as const)(
    "keeps the message when its picture %s, names the picture and does not send after a later one",
    async (outcome) => {
        const ui = await mountHookComposer({ configureChat: () => {} });
        const uploads = await holdUploads();
        pastePicture(ui, "map.png");
        await until(() => uploads.length === 1);
        ui.type("Look at this.");
        pressSend(ui);
        await settle();
        expect(sentTexts()).toEqual([]);
        // `postInlayAsset` answers null for a type that nobody handles.
        uploads[0].resolve(outcome === "fails" ? Promise.reject(new Error("Connection lost")) : (null as never));
        await settle();
        const reason = outcome === "fails" ? "Connection lost" : language.attachmentUnsupported;
        expect(io.alertError.mock.calls).toEqual([[language.attachmentFailed("map.png", reason)]]);
        expect(sentTexts()).toEqual([]);
        expect(ui.input().value).toBe("Look at this.");

        pastePicture(ui, "map.png");
        await until(() => uploads.length === 2);
        uploads[1].resolve("map");
        await until(() => attachments(ui) === 1);
        await settle();
        expect(sentTexts()).toEqual([]);
        pressSend(ui);
        await until(() => sentTexts().length > 0);
        expect(sentTexts()).toEqual(["Look at this.{{inlayed::map}}"]);
    },
);

it("waits for the picture of a pick whose PO file cannot be read", async () => {
    const ui = await mountHookComposer({ configureChat: () => {} });
    const uploads = await holdUploads();
    const po = new File([""], "lines.po");
    vi.spyOn(po, "arrayBuffer").mockRejectedValue(new Error("Read failed"));
    io.selectFiles.mockResolvedValueOnce([po, new File([new Uint8Array([1])], "map.png")]);
    ui.menu();
    ui.click(ui.menuItem(language.postFile));
    await until(() => uploads.length === 1);
    expect(io.alertError.mock.calls).toEqual([[language.attachmentFailed("lines.po", "Read failed")]]);
    ui.type("Look at this.");
    pressSend(ui);
    await settle();
    expect(sentTexts()).toEqual([]);
    uploads[0].resolve("map");
    await until(() => sentTexts().length > 0);
    expect(sentTexts()).toEqual(["Look at this.{{inlayed::map}}"]);
});

it.each(["before", "after"] as const)(
    "keeps a message that was sent %s a later file of its pick failed until a dialog has named that file",
    async (order) => {
        const ui = await mountHookComposer({ configureChat: () => {} });
        const uploads = await holdUploads();
        const names = ["first.png", "second.png", "third.png"];
        io.selectFiles.mockResolvedValueOnce(names.map((name) => new File([new Uint8Array([1])], name)));
        ui.menu();
        ui.click(ui.menuItem(language.postFile));
        ui.type("Look at these.");
        const fail = async (i: number) => {
            await until(() => uploads.length === i + 1);
            uploads[i].resolve(Promise.reject(new Error("Connection lost")));
            await until(() => uploads.length === i + 2);
        };
        const failed = (name: string) => [language.attachmentFailed(name, "Connection lost")];
        await fail(0);
        expect(io.alertError.mock.calls).toEqual([failed("first.png")]);
        if (order === "before") pressSend(ui);
        await fail(1);
        if (order === "after") pressSend(ui);
        await settle(300);
        expect(attachmentStatus(ui)).toBe(language.attachingFiles(2, true));
        expect(io.alertError).toHaveBeenCalledOnce();

        uploads[2].resolve("third");
        await until(() => attachments(ui) === 1);
        expect(io.alertError.mock.calls).toEqual([failed("first.png"), failed("second.png")]);
        expect(sentTexts()).toEqual([]);
        expect(ui.input().value).toBe("Look at these.");
        pressSend(ui);
        await until(() => sentTexts().length > 0);
        expect(sentTexts()).toEqual(["Look at these.{{inlayed::third}}"]);
    },
);

it("sends without a picture whose upload hangs once the person removes it", async () => {
    const ui = await mountHookComposer({ configureChat: () => {} });
    const uploads = await holdUploads();
    pastePicture(ui);
    await until(() => uploads.length === 1);
    ui.type("Look at this.");
    pressSend(ui);
    await settle(300);
    expect(sentTexts()).toEqual([]);
    const status = ui.target.querySelector("[data-composer-attachment-status]");
    ui.click(status!.parentElement!.querySelector(`button[aria-label="${language.removeAttachment}"]`));
    await settle();
    expect(attachmentStatus(ui)).toBe("");
    expect(sentTexts()).toEqual([]);
    pressSend(ui);
    await until(() => sentTexts().length > 0);
    expect(sentTexts()).toEqual(["Look at this."]);

    uploads[0].resolve("photo");
    await settle();
    expect(attachments(ui)).toBe(0);
    expect(io.alertError).not.toHaveBeenCalled();
});

it("attaches dropped media on the chat input bar without bubbling, while ignoring internal and non-media drops", async () => {
    const ui = await mountHookComposer({ configureChat: () => {} });
    const uploads = await holdUploads();
    const inputBar = ui.input().parentElement!;
    const parentDrop = vi.fn();
    ui.target.addEventListener("drop", parentDrop);

    const dropEvent = (type: string, dataTransfer: Partial<DataTransfer>) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
        inputBar.dispatchEvent(event);
        flushSync();
        return event;
    };

    // Internal drag is ignored even if it also carries image files.
    const png = new File(["png"], "photo.png", { type: "image/png" });
    const internal = dropEvent("drop", {
        types: ["application/x-risu-sidebar-drag", "Files"],
        files: [png] as unknown as FileList,
        items: [{ kind: "file", type: "image/png" }] as unknown as DataTransferItemList,
    });
    expect(internal.defaultPrevented).toBe(false);
    expect(parentDrop).toHaveBeenCalledOnce();
    expect(uploads).toHaveLength(0);

    // Non-media file falls through to the parent drop handler.
    parentDrop.mockClear();
    const txt = new File(["hello"], "notes.txt", { type: "text/plain" });
    const nonMedia = dropEvent("drop", {
        types: ["Files"],
        files: [txt] as unknown as FileList,
        items: [{ kind: "file", type: "text/plain" }] as unknown as DataTransferItemList,
    });
    expect(nonMedia.defaultPrevented).toBe(false);
    expect(parentDrop).toHaveBeenCalledOnce();
    expect(uploads).toHaveLength(0);

    // Media drag highlights the input bar, and drop stops propagation and attaches via attachFiles.
    parentDrop.mockClear();
    const dragEnter = dropEvent("dragenter", {
        types: ["Files"],
        items: [{ kind: "file", type: "image/png" }] as unknown as DataTransferItemList,
    });
    expect(dragEnter.defaultPrevented).toBe(true);
    expect(inputBar.className).toContain("outline-dashed");

    const mediaDrop = dropEvent("drop", {
        types: ["Files"],
        files: [png] as unknown as FileList,
        items: [{ kind: "file", type: "image/png" }] as unknown as DataTransferItemList,
    });
    expect(mediaDrop.defaultPrevented).toBe(true);
    expect(parentDrop).not.toHaveBeenCalled();
    expect(inputBar.className).not.toContain("outline-dashed");
    await until(() => uploads.length === 1);
    uploads[0].resolve("dropped-photo");
    await until(() => attachments(ui) === 1);
});

it("waits for every dropped file in order before a pending send resumes", async () => {
    const ui = await mountHookComposer({ configureChat: () => {} });
    const uploads = await holdUploads();
    const inputBar = ui.input().parentElement!;
    const fileA = new File(["a"], "first.png", { type: "image/png" });
    const fileB = new File(["b"], "second.png", { type: "image/png" });

    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
        value: {
            types: ["Files"],
            files: [fileA, fileB] as unknown as FileList,
            items: [
                { kind: "file", type: "image/png" },
                { kind: "file", type: "image/png" },
            ] as unknown as DataTransferItemList,
        },
    });
    inputBar.dispatchEvent(event);
    flushSync();

    await until(() => uploads.length === 1);
    ui.type("Both files.");
    pressSend(ui);
    await settle();
    expect(sentTexts()).toEqual([]);

    // Resolving the first file starts the second without resuming Send early.
    uploads[0].resolve("first-id");
    await until(() => uploads.length === 2);
    await settle();
    expect(sentTexts()).toEqual([]);
    expect(attachments(ui)).toBe(0);

    uploads[1].resolve("second-id");
    await until(() => sentTexts().length > 0);
    expect(sentTexts()).toEqual(["Both files.{{inlayed::first-id}}{{inlayed::second-id}}"]);
    expect(attachments(ui)).toBe(0);
});

it("cancels the entire dropped batch when removed during the first or second upload", async () => {
    const ui = await mountHookComposer({ configureChat: () => {} });
    const uploads = await holdUploads();
    const inputBar = ui.input().parentElement!;
    const fileA = new File(["a"], "first.png", { type: "image/png" });
    const fileB = new File(["b"], "second.png", { type: "image/png" });
    const dropBatch = () => {
        const event = new Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", {
            value: {
                types: ["Files"],
                files: [fileA, fileB] as unknown as FileList,
                items: [
                    { kind: "file", type: "image/png" },
                    { kind: "file", type: "image/png" },
                ] as unknown as DataTransferItemList,
            },
        });
        inputBar.dispatchEvent(event);
        flushSync();
    };
    const cancelAttachments = async () => {
        await settle(300);
        const status = ui.target.querySelector("[data-composer-attachment-status]");
        ui.click(status!.parentElement!.querySelector(`button[aria-label="${language.removeAttachment}"]`));
        await settle();
    };

    // Cancel while the first file is still uploading: the second file never starts.
    dropBatch();
    await until(() => uploads.length === 1);
    await cancelAttachments();
    uploads[0].resolve("first-id");
    await settle();
    expect(uploads).toHaveLength(1);
    expect(attachments(ui)).toBe(0);
    expect(sentTexts()).toEqual([]);

    // Cancel after the first file resolves while the second is pending: the first is discarded too.
    dropBatch();
    await until(() => uploads.length === 2);
    uploads[1].resolve("second-a-id");
    await until(() => uploads.length === 3);
    await cancelAttachments();
    uploads[2].resolve("second-b-id");
    await settle();
    expect(attachments(ui)).toBe(0);
    expect(sentTexts()).toEqual([]);
});

it("consumes external media drops on an incomplete-binding composer without uploading or bubbling, while non-media bubbles", async () => {
    const ui = await mountHookComposer({ configureChat: () => {} });
    const { setChatMeta } = await import("src/ts/storage/chatStore.svelte");
    setChatMeta(open, { modelPresetId: "missing-preset" });
    flushSync();
    expect(ui.input().readOnly).toBe(true);

    const uploads = await holdUploads();
    const inputBar = ui.input().parentElement!;
    const parentDrop = vi.fn();
    ui.target.addEventListener("drop", parentDrop);
    const dispatch = (type: string, dataTransfer: Partial<DataTransfer>) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
        inputBar.dispatchEvent(event);
        flushSync();
        return event;
    };

    const png = new File(["png"], "photo.png", { type: "image/png" });
    const overTransfer: Partial<DataTransfer> = {
        types: ["Files"],
        items: [{ kind: "file", type: "image/png" }] as unknown as DataTransferItemList,
        dropEffect: "copy",
    };
    const dragOver = dispatch("dragover", overTransfer);
    expect(dragOver.defaultPrevented).toBe(true);
    expect(overTransfer.dropEffect).toBe("none");
    expect(inputBar.className).not.toContain("outline-dashed");

    const mediaDrop = dispatch("drop", {
        types: ["Files"],
        files: [png] as unknown as FileList,
        items: [{ kind: "file", type: "image/png" }] as unknown as DataTransferItemList,
    });
    expect(mediaDrop.defaultPrevented).toBe(true);
    expect(parentDrop).not.toHaveBeenCalled();
    expect(uploads).toHaveLength(0);

    const txt = new File(["hello"], "notes.txt", { type: "text/plain" });
    const nonMedia = dispatch("drop", {
        types: ["Files"],
        files: [txt] as unknown as FileList,
        items: [{ kind: "file", type: "text/plain" }] as unknown as DataTransferItemList,
    });
    expect(nonMedia.defaultPrevented).toBe(false);
    expect(parentDrop).toHaveBeenCalledOnce();
});
