// @vitest-environment happy-dom

import type { Chat } from "../../../shared/database";
import { expect, it, onTestFinished, vi } from "vitest";
import { language } from "src/lang";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";
import {
    a,
    attachHookAudio,
    attachments,
    b,
    createPosts,
    drive,
    flushSync,
    holdHook,
    holdUploads,
    loreJobs,
    mount,
    mountComposer,
    mountHookComposer,
    pastePicture,
    selectChat,
    sentTexts,
    settle,
    setupComposerTests,
    tick,
    unmount,
    until,
    useHttpCreation,
} from "./tests/defaultChatScreenHarness";

const { io, transcript, authFetch, tts } = await vi.hoisted(async () =>
    (await import("./tests/defaultChatScreenHarness")).createComposerMocks(vi),
);

vi.mock("src/ts/process/tts", () => tts);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: io.confirm,
        alertError: io.alertError,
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

async function reverseComposer(provider: "google" | "deepl" = "google", main = "Older translation") {
    const ui = await mountComposer();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { globalFetchFromResponse } = await import("src/ts/tests/globalApiMock");
    const replies: ReturnType<typeof deferred<Response>>[] = [];
    vi.spyOn(await import("src/ts/globalApi.svelte"), "globalFetch").mockImplementation((url, arg) => {
        const result = deferred<Response>();
        replies.push(result);
        return globalFetchFromResponse(() => result.promise, url, arg);
    });
    io.createJob.mockImplementation(() => new Promise(() => {}));
    ui.type(main);
    settings.ui.sendWithEnter = true;
    settings.memoryTranslateMedia.useAutoTranslateInput = true;
    settings.memoryTranslateMedia.translatorType = provider;
    flushSync();
    const box = ui.target.querySelector<HTMLTextAreaElement>("#messageInputTranslate")!;
    box.value = "새 초안";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    const press = async (target: "main" | "button" | "translation" = "translation") => {
        if (target === "button") ui.click(ui.target.querySelector(".button-icon-send"));
        else {
            const field =
                target === "main"
                    ? ui.input()
                    : ui.target.querySelector<HTMLTextAreaElement>("#messageInputTranslate")!;
            field.focus();
            field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        }
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
    };
    const finish = async () => {
        replies
            .at(-1)!
            .resolve(
                Response.json(provider === "deepl" ? { translations: [{ text: "New draft" }] } : [[["New draft"]]]),
            );
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
    };
    return { ui, settings, box, press, finish, replies };
}

it.each(["waiting", "in flight", "button", "main"] as const)(
    "sends the pending reverse translation once (%s)",
    async (stage) => {
        const { ui, box, press, finish, replies } = await reverseComposer();
        if (stage === "in flight") await vi.advanceTimersByTimeAsync(300);
        const target = stage === "button" || stage === "main" ? stage : "translation";
        await press(target);
        expect([ui.input().value, box.value]).toEqual(["Older translation", "새 초안"]);
        await press(target);
        expect(replies).toHaveLength(1);
        expect([ui.input().value, box.value]).toEqual(["Older translation", "새 초안"]);
        expect(io.createJob).not.toHaveBeenCalled();
        await finish();
        await until(() => io.createJob.mock.calls.length > 0);
        expect(io.createJob.mock.calls.map(([job]) => job.context.input)).toEqual(["New draft"]);
        expect([ui.input().value, box.value]).toEqual(["", ""]);
    },
);

it("spins the translation box's icon once its translation has run 300 ms and says when a send waits for it; a newer edit and a chat switch clear both", async () => {
    const { ui, box, press, replies } = await reverseComposer();
    const icon = (name: string) => box.parentElement!.querySelector(`label svg.lucide-${name}`);
    const status = () => box.parentElement!.querySelector("[data-composer-translation-status]")!.textContent!.trim();
    await vi.advanceTimersByTimeAsync(300);
    expect(replies).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(299);
    flushSync();
    expect(icon("languages")).not.toBeNull();
    expect(icon("loader-circle")).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    flushSync();
    expect(icon("loader-circle")).not.toBeNull();
    expect(status()).toBe("");
    await press();
    expect(status()).toBe(language.translationStatus.sendsAfterTranslation);
    expect(io.createJob).not.toHaveBeenCalled();

    // A newer edit supersedes the run and its send: nothing shows during the new debounce.
    box.value = "더 새로운 초안";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(icon("loader-circle")).toBeNull();
    expect(status()).toBe("");
    replies[0].resolve(Response.json([[["Superseded"]]]));
    await vi.advanceTimersByTimeAsync(600);
    flushSync();
    expect(replies).toHaveLength(2);
    expect(icon("loader-circle")).not.toBeNull();
    await press();
    expect(status()).toBe(language.translationStatus.sendsAfterTranslation);

    selectChat("c", "b");
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    const switched = ui.target.querySelector<HTMLTextAreaElement>("#messageInputTranslate")!;
    expect(switched.parentElement!.querySelector("label svg.lucide-loader-circle")).toBeNull();
    expect(switched.parentElement!.querySelector("[data-composer-translation-status]")!.textContent!.trim()).toBe("");
    replies[1].resolve(Response.json([[["Too late"]]]));
    await vi.advanceTimersByTimeAsync(600);
    expect(io.createJob).not.toHaveBeenCalled();
});

it.each(["send", "already translated", "attachment", "text file", "bot only", "off", "changed language"] as const)(
    "passes the matching input original only for user messages that would auto-translate (%s)",
    async (stage) => {
        const ui = await mountComposer({
            configureChat(chat) {
                chat.autoTranslate = stage !== "off";
                chat.translateBotOnly = stage === "bot only";
            },
        });
        const { settings } = await import("src/ts/storage/settingsViews.svelte");
        const requests = vi
            .spyOn(await import("src/ts/process/request/request"), "requestChatData")
            .mockResolvedValue({ type: "success", result: "hi you" });
        io.createJob.mockImplementation(() => new Promise(() => {}));
        Object.assign(settings.memoryTranslateMedia, {
            useAutoTranslateInput: true,
            translatorType: "llm",
            translator: "ko",
            llmTranslationTarget: "message",
        });
        flushSync();
        const box = ui.target.querySelector<HTMLTextAreaElement>("#messageInputTranslate")!;
        const original = `  안녕 ${stage}  `;
        box.value = original;
        box.dispatchEvent(new Event("input", { bubbles: true }));
        const file = stage === "text file" ? await attachTextFile(ui) : "";
        if (stage !== "send") {
            await vi.advanceTimersByTimeAsync(1500);
            await until(() => ui.input().value === "hi you" + file);
        }
        if (stage === "changed language") settings.memoryTranslateMedia.translator = "ja";
        const tag = stage === "attachment" ? `{{inlayed::${(await attachHookAudio(ui))[0]}}}` : file;
        ui.click(ui.target.querySelector(".button-icon-send"));
        await until(() => io.createJob.mock.calls.length > 0);
        expect(requests).toHaveBeenCalledOnce();
        const context = io.createJob.mock.calls[0][0].context;
        expect(context.input).toBe("hi you" + tag);
        if (stage === "send" || stage === "already translated" || stage === "attachment" || stage === "text file")
            expect(context.inputOriginal).toBe(original + tag);
        else expect(context).not.toHaveProperty("inputOriginal");
    },
);

it.each(["pending", "failed", "main edit"])(
    "revisits an untranslated draft without resuming a send (%s)",
    async (stage) => {
        const { ui, press, finish, replies } = await reverseComposer();
        await press();
        if (stage === "failed") {
            replies[0].resolve(Response.json({}, { status: 400 }));
            await vi.advanceTimersByTimeAsync(0);
            expect(io.alertError).toHaveBeenCalledOnce();
        }
        selectChat("c", "b");
        flushSync();
        await until(() => ui.input().value === "B from a previous page");
        if (stage !== "failed") await finish();
        ui.type("Different chat");
        selectChat("c", "a");
        flushSync();
        await vi.advanceTimersByTimeAsync(300);
        expect(ui.input().value).toBe("Older translation");
        expect(replies).toHaveLength(1);
        expect(io.createJob).not.toHaveBeenCalled();
        if (stage === "main edit") {
            ui.type("Deliberate main edit");
            await press("main");
            expect(replies).toHaveLength(1);
        } else {
            await press();
            expect(replies).toHaveLength(2);
            expect(io.createJob).not.toHaveBeenCalled();
            await finish();
        }
        await until(() => io.createJob.mock.calls.length > 0);
        expect(io.createJob.mock.calls.map(([job]) => job.context.input)).toEqual([
            stage === "main edit" ? "Deliberate main edit" : "New draft",
        ]);
    },
);

it.each(["in flight", "failed"])(
    "retries an unfinished reverse draft only on explicit Send after remount (%s)",
    async (stage) => {
        const { ui, press, finish, replies } = await reverseComposer();
        await press();
        if (stage === "failed") {
            replies[0].resolve(Response.json({}, { status: 400 }));
            await vi.advanceTimersByTimeAsync(0);
            expect(io.alertError).toHaveBeenCalledOnce();
        }
        await ui.remount();
        if (stage === "in flight") await finish();
        await until(() => ui.input().value === "Older translation");
        const box = ui.target.querySelector<HTMLTextAreaElement>("#messageInputTranslate")!;
        await vi.advanceTimersByTimeAsync(300);
        expect(box.value).toBe("새 초안");
        expect(replies).toHaveLength(1);
        expect(io.createJob).not.toHaveBeenCalled();
        await press();
        expect(replies).toHaveLength(2);
        expect(io.createJob).not.toHaveBeenCalled();
        await finish();
        await until(() => io.createJob.mock.calls.length > 0);
        expect(io.createJob.mock.calls.map(([job]) => job.context.input)).toEqual(["New draft"]);
    },
);

async function attachTextFile(ui: Awaited<ReturnType<typeof mountComposer>>) {
    io.selectFiles.mockResolvedValue([new File(["Rain falls at dusk."], "notes.txt")]);
    ui.menu();
    ui.click(ui.menuItem(language.postFile));
    await until(() => ui.input().value.startsWith("{{file::notes.txt::"));
    return ui.input().value;
}

it("keeps a TXT file already in the main box when entering a reverse draft", async () => {
    const { ui, box, press, finish } = await reverseComposer("google", "");
    box.value = "";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    const marker = await attachTextFile(ui);
    box.value = "새 질문";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await press();
    await finish();
    await until(() => io.createJob.mock.calls.length > 0);
    expect(io.createJob.mock.calls.map(([job]) => job.context.input)).toEqual(["New draft" + marker]);
});

it.each(["before Send", "after Send", "then remount"])(
    "keeps a TXT file picked during reverse translation (%s)",
    async (stage) => {
        const { ui, press, finish, replies } = await reverseComposer("google", "");
        if (stage === "after Send") await press();
        else await vi.advanceTimersByTimeAsync(300);
        const marker = await attachTextFile(ui);
        if (stage === "then remount") {
            await ui.remount();
            await until(() => ui.input().value === marker);
        }
        await finish();
        expect(io.createJob).not.toHaveBeenCalled();
        await press("button");
        expect(replies).toHaveLength(stage === "then remount" ? 2 : 1);
        if (stage === "then remount") await finish();
        await until(() => io.createJob.mock.calls.length > 0);
        expect(io.createJob.mock.calls.map(([job]) => job.context.input)).toEqual(["New draft" + marker]);
    },
);

it.each(["same reply", "new user turn"])("checks Continue after reverse translation (%s)", async (stage) => {
    const { ui, box, finish } = await reverseComposer("deepl");
    await vi.advanceTimersByTimeAsync(1500);
    ui.menu();
    ui.click(ui.menuItem(language.continueResponse));
    await vi.advanceTimersByTimeAsync(0);
    expect(io.createJob).not.toHaveBeenCalled();
    expect(box.value).toBe("새 초안");
    if (stage === "new user turn") {
        const { appendMessage } = await import("src/ts/storage/chatStore.svelte");
        appendMessage({ chaId: "c", chatId: "a" }, { role: "user", data: "A later turn" });
        flushSync();
        expect((ui.menuItem(language.continueResponse) as HTMLButtonElement).disabled).toBe(true);
        await finish();
        expect(ui.input().value).toBe("New draft");
        expect(io.createJob).not.toHaveBeenCalled();
        return;
    }
    await finish();
    await until(() => io.createJob.mock.calls.length > 0);
    expect(io.createJob.mock.calls.map(([job]) => [job.kind, job.context.input])).toEqual([["continue", "New draft"]]);
});

it.each(["switch chat", "change persona", "add attachment"])(
    "drops a deferred send after a user change (%s)",
    async (stage) => {
        const { ui, settings, box, press, finish } = await reverseComposer();
        await press();
        if (stage === "switch chat") {
            selectChat("c", "b");
            flushSync();
            await until(() => ui.input().value === "B from a previous page");
        } else if (stage === "change persona") {
            settings.personas = [...settings.personas, { id: "other", name: "Other", personaPrompt: "", icon: "" }];
            const { chatBindingPatch } = await import("src/ts/storage/chatBinding.svelte");
            chatBindingPatch({ chaId: "c", chatId: "a" }, { personaId: "other" });
            flushSync();
        } else await attachHookAudio(ui);
        await finish();
        expect(ui.input().value).toBe(stage === "switch chat" ? "B from a previous page" : "New draft");
        if (stage !== "switch chat") expect(box.value).toBe("새 초안");
        expect(io.createJob).not.toHaveBeenCalled();
    },
);

it("keeps newer typing and refuses a second Send while a slash pipeline waits, appending its message once", async () => {
    const ui = await mountComposer();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    settings.ui.sendWithEnter = true;
    const finishes: (() => void)[] = [];
    io.speak.mockImplementation(() => new Promise<void>((resolve) => finishes.push(resolve)));
    ui.type("/speak Hello | /send Next");
    ui.click(ui.target.querySelector(".button-icon-send"));
    await until(() => finishes.length === 1);
    // Submit the same pending command again through the composer's keyboard entry point.
    ui.input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await drive(Promise.resolve());
    expect.soft(io.speak).toHaveBeenCalledTimes(1);
    expect.soft(io.alertError).toHaveBeenCalledWith(language.chatGenerating);
    ui.type("Newer draft typed while speech waits");
    finishes.forEach((finish) => finish());
    await drive(Promise.resolve());
    const { findChat } = await import("src/ts/storage/chatStore.svelte");
    expect
        .soft(findChat({ chaId: "c", chatId: "a" })!.message.filter((message) => message.data === "Next"))
        .toHaveLength(1);
    expect(ui.input().value).toBe("Newer draft typed while speech waits");
});

it.each([
    ["/multisend clear|||hello", 1],
    ['/multisend "clear|||hello"', 1],
    ["/multisend|||hello", 1],
    ["/multisend|/send hello", 1],
    ["/multisend", 2],
    ["/multisend a|/multisend b", 1],
    ["/multisend a|||b|/nosuchcommand", 1],
] as const)("consumes %j with one removal notice per submission (%i total)", async (line, submissions) => {
    const ui = await mountComposer();
    const { alertNormal } = await import("src/ts/alert");
    const { findChat } = await import("src/ts/storage/chatStore.svelte");
    const { isLocalSend } = await import("src/ts/process/localSends");
    const ref = { chaId: "c", chatId: "a" };
    const messages = JSON.parse(JSON.stringify(findChat(ref)!.message));
    io.createJob.mockImplementation(() => new Promise(() => {}));
    for (let attempt = 0; attempt < submissions; attempt++) {
        vi.mocked(alertNormal).mockClear();
        ui.type(line);
        ui.click(ui.target.querySelector(".button-icon-send"));
        await until(() => io.createJob.mock.calls.length > 0 || (!isLocalSend(ref) && ui.input().value === ""));
        expect(io.createJob.mock.calls.map(([job]) => job.context.input)).toEqual([]);
        expect(findChat(ref)!.message).toEqual(messages);
        expect(ui.input().value).toBe("");
        expect(alertNormal).toHaveBeenCalledExactlyOnceWith(language.multisendRemoved);
    }
});

it("appends a literal pipe in /send text", async () => {
    const ui = await mountComposer();
    const { findChat } = await import("src/ts/storage/chatStore.svelte");
    const chat = () => findChat({ chaId: "c", chatId: "a" })!;
    const before = chat().message.length;
    ui.type("/send a|b");
    ui.click(ui.target.querySelector(".button-icon-send"));
    await until(() => chat().message.length > before);
    expect(chat().message.slice(before)).toMatchObject([{ role: "user", data: "a|b" }]);
    expect(io.createJob).not.toHaveBeenCalled();
});

it("releases a failed or cancelled slash command's reservation so another command can run", async () => {
    const ui = await mountComposer();
    const { isLocalSend } = await import("src/ts/process/localSends");
    const ref = { chaId: "c", chatId: "a" };
    let fail!: (error: Error) => void;
    io.speak.mockImplementation(
        () =>
            new Promise<void>((_resolve, reject) => {
                fail = reject;
            }),
    );
    ui.type("/speak fails");
    ui.click(ui.target.querySelector(".button-icon-send"));
    await until(() => io.speak.mock.calls.length === 1);
    expect(isLocalSend(ref)).toBe(true);
    const error = new Error("speech failed");
    fail(error);
    await until(() => io.alertError.mock.calls.length === 1);
    expect(io.alertError).toHaveBeenCalledWith(error);
    expect(isLocalSend(ref)).toBe(false);
    expect(ui.input().value).toBe("/speak fails");
    // The alert mock returns the empty answer used when the input dialog is cancelled.
    ui.type("/input cancelled");
    ui.click(ui.target.querySelector(".button-icon-send"));
    expect(isLocalSend(ref)).toBe(true);
    await until(() => !isLocalSend(ref));
    expect(ui.input().value).toBe("");
    ui.type("/send After cancellation");
    ui.click(ui.target.querySelector(".button-icon-send"));
    await until(() => !isLocalSend(ref));
    const { findChat } = await import("src/ts/storage/chatStore.svelte");
    expect(findChat(ref)!.message.at(-1)?.data).toBe("After cancellation");
});

it.each(["loadFailed", "gone"] as const)(
    "keeps a typed command in the box when the chat's character version is not available (%s)",
    async (notice) => {
        let available = false;
        const ui = await mountComposer({
            configureChat(chat) {
                chat.characterVersionId = "v1";
            },
            configureCharacter(head) {
                head.versions = [{ id: "v1", label: "Earlier", createdAt: 1 }];
                if (notice === "gone") return;
                io.server!.set("characterVersions", "v1", { characterId: "c", card: { ...head, name: "Earlier" } });
                const fetch = io.server!.fetch;
                vi.spyOn(io.server!, "fetch").mockImplementation(async (path, init) =>
                    !available && path === "/api/resources/read" && String(init?.body).includes("characterVersions")
                        ? Response.json({ error: "offline" }, { status: 503 })
                        : fetch(path, init),
                );
            },
        });
        const { isLocalSend } = await import("src/ts/process/localSends");
        const { findChat } = await import("src/ts/storage/chatStore.svelte");
        const ref = { chaId: "c", chatId: "a" };
        const before = findChat(ref)!.message.map((message) => message.data);
        const send = () => ui.click(ui.target.querySelector(".button-icon-send"));
        ui.type("/send hello");
        send();
        await until(() => !isLocalSend(ref));
        expect(ui.input().value).toBe("/send hello");
        expect(io.alertError.mock.calls).toEqual([[new Error(language.characterVersions[notice])]]);
        expect(findChat(ref)!.message.map((message) => message.data)).toEqual(before);
        if (notice === "gone") return;

        available = true;
        send();
        await until(() => !isLocalSend(ref));
        expect(ui.input().value).toBe("");
        expect(findChat(ref)!.message.map((message) => message.data)).toEqual([...before, "hello"]);
        expect(io.alertError).toHaveBeenCalledOnce();
    },
);

it.each(["picker", "paste"] as const)(
    "forwards the composer's captured chat to a file send from %s",
    async (source) => {
        const ui = await mountComposer();
        const multisend = await import("src/ts/process/files/multisend");
        const postFile = vi.spyOn(multisend, "postChatFile").mockResolvedValue([]);
        const ref = { chaId: "c", chatId: "a" };
        if (source === "picker") {
            ui.menu();
            ui.click(ui.menuItem(language.postFile));
            expect(postFile).toHaveBeenCalledExactlyOnceWith("", ref, expect.anything());
        } else {
            const file = pastePicture(ui, "pasted.png");
            expect(postFile).toHaveBeenCalledExactlyOnceWith(file, ref, expect.anything());
        }
        await tick();
        expect(io.createJob).not.toHaveBeenCalled();
    },
);

it.each(["picture first", "translation first", "forward translation"] as const)(
    "sends once a translation and a picture are both in (%s)",
    async (order) => {
        const { ui, press, finish } = await reverseComposer();
        const uploads = await holdUploads();
        if (order === "forward translation") ui.type("Look at this.");
        pastePicture(ui);
        await until(() => uploads.length === 1);
        await vi.advanceTimersByTimeAsync(300);
        await press("button");
        const upload = async () => uploads[0].resolve("photo");
        const [first, second] = order === "picture first" ? [upload, finish] : [finish, upload];
        await first();
        await settle();
        expect(sentTexts()).toEqual([]);
        await second();
        await settle();
        const text = order === "forward translation" ? "Look at this." : "New draft";
        expect(sentTexts()).toEqual([`${text}{{inlayed::photo}}`]);
    },
);

it("keeps both boxes when the translation fails while a picture is uploading", async () => {
    const { ui, box, press, replies } = await reverseComposer();
    const uploads = await holdUploads();
    pastePicture(ui);
    await until(() => uploads.length === 1);
    await press("button");
    replies[0].resolve(Response.json({}, { status: 400 }));
    await until(() => io.alertError.mock.calls.length > 0);
    uploads[0].resolve("photo");
    await until(() => attachments(ui) === 1);
    await settle();
    expect(sentTexts()).toEqual([]);
    expect([ui.input().value, box.value]).toEqual(["Older translation", "새 초안"]);
});

it.each(["missing", "missing bytes", "failed"])(
    "keeps an attachment removable when its preview is %s",
    async (outcome) => {
        const ui = await mountComposer();
        const inlays = await import("src/ts/process/files/inlays");
        const read = vi.spyOn(inlays, "getInlayMedia");
        if (outcome === "missing") read.mockResolvedValue(null);
        else if (outcome === "missing bytes") {
            read.mockResolvedValue({ type: "image", asset: "assets/missing.png" });
            vi.spyOn(inlays, "getInlayObjectUrl").mockResolvedValue(null);
        } else read.mockRejectedValue(new Error("Preview failed"));
        vi.spyOn(await import("src/ts/process/files/multisend"), "postChatFile").mockResolvedValue([
            { type: "asset", data: "unavailable" },
        ]);
        ui.type("Keep my text");
        ui.menu();
        ui.click(ui.menuItem(language.postFile));
        await drive(Promise.resolve());
        expect(read).toHaveBeenCalledWith("unavailable");
        const remove = ui.target.querySelector(`button[aria-label="${language.removeAttachment}"]`);
        expect(remove?.parentElement?.textContent).toContain(language.attachmentPreviewUnavailable);
        ui.click(remove);
        ui.hide();
        expect(await drive(ui.journal.readComposer(a))).toMatchObject({ input: "Keep my text", files: [] });
    },
);

it("journals screen sends, restores on switch, flushes on hide, and tracks attachments", async () => {
    const { target, input, type, click, menuItem, menu, hide, journal } = await mountComposer();

    const encode = vi.spyOn(FileReader.prototype, "readAsDataURL");
    async function attach() {
        // Await the upload itself before driving UI timers; hashing the media has no time budget.
        const written = new Promise<void>((resolve) => {
            io.inlayWritten = resolve;
        });
        click(menuItem(language.postFile));
        await written;
        await until(() => target.querySelector("audio") !== null);
        io.inlayWritten = null;
    }

    type("A to send");
    menu();
    io.selectFiles.mockResolvedValue([new File([new Uint8Array([1, 2, 3])], "voice.mp3")]);
    await attach();
    const preview = () => target.querySelector("audio source")?.getAttribute("src");
    const firstUrl = preview();
    expect.soft(firstUrl).toMatch(/^blob:/);
    hide();
    const attached = await drive(journal.readComposer(a));
    expect(attached).toMatchObject({ input: "A to send", files: [expect.any(String)] });
    click(target.querySelector("audio")!.parentElement!.querySelector("button"));
    hide();
    expect(await drive(journal.readComposer(a))).toMatchObject({ input: "A to send", translate: "", files: [] });
    // Add again so the send must hand off both text and its queued attachment.
    menu();
    await attach();
    hide();
    const sendFiles = (await drive(journal.readComposer(a)))!.files;
    expect(sendFiles).toHaveLength(1);
    expect(encode).not.toHaveBeenCalled();
    expect(preview()).toBe(firstUrl);
    let refuse!: (error: Error) => void;
    io.createJob.mockImplementationOnce(
        () =>
            new Promise((_, reject) => {
                refuse = reject;
            }),
    );
    click(target.querySelector(".button-icon-send"));
    await until(() => io.createJob.mock.calls.length === 1);
    const request = io.createJob.mock.calls[0][0];
    expect(request.context.userMessageId).toEqual(expect.any(String));
    expect(request.requestId).toEqual(expect.any(String));
    expect(request.context.input).toBe(`A to send{{inlayed::${sendFiles[0]}}}`);
    expect(input().value).toBe("");
    expect(await drive(journal.readComposer(a))).toBeNull();
    expect(await drive(journal.readComposerSend(a))).toEqual({
        state: "sending",
        input: "A to send",
        translate: "",
        files: sendFiles,
        userMessageId: request.context.userMessageId,
        requestId: request.requestId,
        requestEpoch: io.server!.epoch,
    });

    selectChat("c", "b");
    flushSync();
    await until(() => input().value === "B from a previous page");
    type("B edited before hide");
    hide();
    expect(await drive(journal.readComposer(b))).toMatchObject({
        input: "B edited before hide",
        translate: "",
        files: [],
    });
    refuse(new Error("response lost"));
    await tick();
    await vi.advanceTimersByTimeAsync(1);
    selectChat("c", "a");
    flushSync();
    // In-page recovery takes precedence over the journal's pre-consumption fields.
    await until(() => input().value === `A to send{{inlayed::${sendFiles[0]}}}`);
    expect(target.querySelector("audio")).toBeNull();
    expect(io.createJob).toHaveBeenCalledTimes(1);
    hide();
    // The create had no answer: the recovered row keeps the attempt's request id for its retry.
    expect(await drive(journal.readComposerSend(a))).toBeNull();
    expect(await drive(journal.readComposer(a))).toMatchObject({
        input: `A to send{{inlayed::${sendFiles[0]}}}`,
        translate: "",
        files: [],
        userMessageId: request.context.userMessageId,
        requestId: request.requestId,
        requestEpoch: io.server!.epoch,
    });
});

it("keeps an unanswered send's text and request id across a reload after a follow-up is typed and cleared", async () => {
    const { target, input, type, click, journal } = await mountComposer();
    const text = "Long original message that has not reached the server";
    type(text);
    io.createJob.mockImplementationOnce(() => new Promise(() => {}));
    click(target.querySelector(".button-icon-send"));
    await until(() => io.createJob.mock.calls.length === 1);
    const request = io.createJob.mock.calls[0][0];
    expect(input().disabled).toBe(false);
    type("A possible follow-up");
    await vi.advanceTimersByTimeAsync(600);
    expect(await drive(journal.readComposer(a))).toMatchObject({ input: "A possible follow-up" });
    type("");
    await vi.advanceTimersByTimeAsync(600);
    expect(await drive(journal.readComposer(a))).toBeNull();
    expect(await drive(journal.readComposerSend(a))).toMatchObject({
        input: text,
        userMessageId: request.context.userMessageId,
        requestId: request.requestId,
    });

    const reloaded = await mountComposer({ reload: true });
    await until(() => reloaded.input().value === text);
    expect(await drive(reloaded.journal.readComposer(a))).toMatchObject({
        input: text,
        userMessageId: request.context.userMessageId,
        requestId: request.requestId,
    });
});

it("offers a displaced failed send after reload and applies it once", async () => {
    const ui = await mountComposer();
    const original = "First message to recover";
    let refuse!: (error: Error) => void;
    io.createJob.mockImplementationOnce(
        () =>
            new Promise((_, reject) => {
                refuse = reject;
            }),
    );
    ui.type(original);
    ui.click(ui.target.querySelector(".button-icon-send"));
    await until(() => io.createJob.mock.calls.length === 1);
    const next = "Newer message that lands";
    ui.type(next);
    const { GenerationCreateError } = await import("src/ts/network/generationJobs");
    refuse(new GenerationCreateError(new Error("create refused"), false));
    const ref = { chaId: "c", chatId: "a" };
    const { isChatBusy } = await import("src/ts/process/chatStatus.svelte");
    await until(() => !isChatBusy(ref));
    const jobs = await loreJobs();
    ui.click(ui.target.querySelector(".button-icon-send"));
    await jobs.finish(0, { stop: false });
    expect(jobs.chat.findChat(ref)?.message.at(-1)?.data).toBe(next);

    const reloaded = await mountComposer({ reload: true });
    const { recoverJournal } = await import("src/ts/storage/journalRecovery");
    const { recoveryDrafts } = await import("src/ts/storage/recoveryDrafts.svelte");
    const { default: ReloadNotice } = await import("../Others/ReloadNotice.svelte");
    const notice = mount(ReloadNotice, { target: reloaded.target });
    try {
        await drive(recoverJournal());
        const button = (label: string) =>
            [...reloaded.target.querySelectorAll("button")].find((node) => node.textContent.trim() === label);
        const review = button(language.recoveryDrafts.review);
        expect(review).toBeDefined();
        reloaded.click(review!);
        await until(() => button(language.apply)?.disabled === false);
        expect(reloaded.target.querySelector('[role="dialog"] li')?.textContent).toContain(original);
        reloaded.type("Another edit");
        reloaded.click(button(language.apply)!);
        await until(() => io.alertError.mock.calls.length === 1);
        expect(reloaded.input().value).toBe("Another edit");
        reloaded.type("");
        await until(() => button(language.apply)?.disabled === false);
        reloaded.click(button(language.apply)!);
        await until(() => !recoveryDrafts.isOpen);
        expect(reloaded.input().value).toBe(original);
        expect(await drive(reloaded.journal.readComposer(a))).toMatchObject({ input: original });
        expect(await drive(reloaded.journal.listDrafts())).toEqual([]);
        expect(button(language.recoveryDrafts.review)).toBeUndefined();
    } finally {
        await unmount(notice);
    }
});

it("journals Continue's text and message id without a request id, including after an uncertain outcome", async () => {
    const { target, input, type, click, menu, menuItem, journal } = await mountComposer();
    await useHttpCreation();
    const text = "continue with this input";
    type(text);
    io.generationFetch.mockRejectedValue(new TypeError("create answer lost"));
    menu();
    click(menuItem(language.continueResponse));
    await until(() => createPosts().length === 1);
    const post = createPosts()[0];
    expect(post.requestId).toEqual(expect.any(String));
    expect(post.context.userMessageId).toEqual(expect.any(String));
    expect(await drive(journal.readComposerSend(a))).toEqual({
        state: "sending",
        input: text,
        translate: "",
        files: [],
        userMessageId: post.context.userMessageId,
    });
    expect(await drive(journal.readComposer(a))).toBeNull();
    await vi.advanceTimersByTimeAsync(7000);
    await until(() => input().value === text && target.querySelector(".button-icon-send") !== null);
    window.dispatchEvent(new Event("pagehide"));
    expect(await drive(journal.readComposer(a))).toMatchObject({
        input: text,
        translate: "",
        files: [],
        userMessageId: post.context.userMessageId,
    });
});

/** Runs the hook over a Draft typed by hand: says yes to the question and waits for the run to start. */
async function rerunHook(press: () => void) {
    const runs = io.runInputHook.mock.calls.length;
    io.confirm.mockResolvedValueOnce(true);
    press();
    await until(() => io.runInputHook.mock.calls.length > runs);
}

it("disables the side-menu actions and keeps draft Enter quiet while the chat generates", async () => {
    const ui = await mountHookComposer();
    const { followedJobs } = await import("src/ts/process/serverCommands");
    const sends = vi
        .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
        .mockImplementation(async (_index, arg) => {
            arg?.onEnd?.({ settled: true, outcome: "refused", requestUncertain: false, blockedChats: [] });
            return false;
        });
    ui.settings.ui.sideMenuRerollButton = true;
    ui.enter(ui.draft()!, "Draft to send");
    ui.menu();
    const menuActions = [language.continueResponse, language.reroll].map((label) => ({
        label,
        button: () => ui.menuItem(label) as HTMLButtonElement,
    }));
    for (const { label, button } of menuActions) expect(button().disabled, label).not.toBe(true);
    expect(ui.sendDraft().disabled).toBe(false);

    followedJobs.set(new Map([["reply", a]]));
    flushSync();
    for (const { label, button } of menuActions) {
        expect.soft(button().disabled, label).toBe(true);
        ui.click(button());
    }
    expect.soft(io.alertError, "side-menu clicks").not.toHaveBeenCalled();
    io.alertError.mockClear();
    expect(ui.sendDraft().disabled).toBe(true);
    ui.click(ui.sendDraft());
    ui.sendKey(ui.draft()!);
    expect.soft(io.alertError, "draft Enter").not.toHaveBeenCalled();
    expect(sends).not.toHaveBeenCalled();
    expect(io.createJob).not.toHaveBeenCalled();
    expect(ui.draft()!.value).toBe("Draft to send");

    followedJobs.set(new Map());
    flushSync();
    for (const { label, button } of menuActions) expect.soft(button().disabled, label).toBe(false);
    expect(ui.sendDraft().disabled).toBe(false);
    ui.sendKey(ui.draft()!);
    await until(() => sends.mock.calls.length === 1);
    expect(sends.mock.calls[0][1]).toMatchObject({ input: "Draft to send" });
});

it("runs the currently chosen hook without sending, preserves main text, and reloads the resulting draft", async () => {
    const ui = await mountHookComposer();
    const { findChat } = await import("src/ts/storage/chatStore.svelte");
    const before = JSON.parse(JSON.stringify(findChat({ chaId: "c", chatId: "a" })));
    expect(ui.draft()).not.toBeNull();
    expect(ui.sendDraft().disabled).toBe(true);
    ui.type("original main");
    ui.enter(ui.draft()!, "previous draft");
    // Lookup happens at Send, so edits to the selected hook after mount take effect.
    ui.settings.inputHooks[0].prompt = "Updated prompt";
    const pending = holdHook();
    await rerunHook(() => ui.click(ui.target.querySelector(".button-icon-send")));
    expect(io.runInputHook).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: "draft-hook", prompt: "Updated prompt" }),
        expect.objectContaining({
            ref: { chaId: "c", chatId: "a" },
            content: "original main",
            draft: "previous draft",
            signal: expect.any(AbortSignal),
        }),
    );
    expect(ui.boxes()).toEqual(["original main", "previous draft", ""]);
    expect(ui.input().readOnly).toBe(false);
    expect(ui.draft()!.readOnly).toBe(false);
    expect(ui.target.querySelector('[role="status"]')?.textContent).toBe(language.inputHooks.runningDraft);
    pending.resolve("converted draft");
    await until(() => ui.target.querySelector('[aria-labelledby="cancel"]') === null);
    expect(ui.boxes()).toEqual(["original main", "converted draft", ""]);
    expect(io.createJob).not.toHaveBeenCalled();
    expect(findChat({ chaId: "c", chatId: "a" })).toEqual(before);
    ui.hide();
    expect(await drive(ui.journal.readComposer(a))).toMatchObject({
        input: "original main",
        draft: "converted draft",
        translate: "",
        files: [],
    });
    const reloaded = await mountHookComposer({ reload: true, configureChat: () => {} });
    await until(() => reloaded.input().value === "original main");
    expect(reloaded.draft()!.value).toBe("converted draft");
    expect(io.alertError).not.toHaveBeenCalled();
});

type HookComposer = Awaited<ReturnType<typeof mountHookComposer>>;
/** The Draft card's wrapper, which carries `hidden` while there is nothing to review. */
const draftCard = (ui: HookComposer) => ui.draft()!.closest("section")!.parentElement!;
const draftCardShown = (ui: HookComposer) => !draftCard(ui).classList.contains("hidden");
const hookStopped = (ui: HookComposer) => until(() => ui.target.querySelector('[aria-labelledby="cancel"]') === null);

it("displays the Draft card only with text to review, a running hook or its focused box", async () => {
    const ui = await mountHookComposer();
    expect(draftCardShown(ui)).toBe(false);
    ui.type("original main");
    expect(draftCardShown(ui)).toBe(false);

    let pending = holdHook();
    ui.sendKey();
    expect(draftCardShown(ui)).toBe(true);
    expect(ui.draft()!.placeholder).toBe(language.inputHooks.runningDraft);
    pending.reject(new Error("hook provider failed"));
    await hookStopped(ui);
    expect(draftCardShown(ui)).toBe(false);

    pending = holdHook();
    ui.sendKey();
    pending.resolve("converted draft");
    await hookStopped(ui);
    expect(draftCardShown(ui)).toBe(true);
    expect(draftCard(ui).querySelector("label")!.textContent.trim()).toBe(`${language.inputHooks.draft} · Rewrite`);
    expect(ui.draft()!.placeholder).toBe(language.inputHooks.draftPlaceholder);

    // The finished Draft took focus: emptying it keeps the card under the caret until focus leaves.
    expect(document.activeElement).toBe(ui.draft());
    ui.enter(ui.draft()!, "");
    expect(draftCardShown(ui)).toBe(true);
    ui.draft()!.blur();
    flushSync();
    expect(draftCardShown(ui)).toBe(false);
});

/** Makes the screen treat the device as touch-first (`isMobileDevice`) for the rest of the test. */
function useCoarsePointer() {
    const matchMedia = window.matchMedia.bind(window);
    const coarse = vi
        .spyOn(window, "matchMedia")
        .mockImplementation((query) =>
            query === "(pointer: coarse)" ? ({ matches: true } as MediaQueryList) : matchMedia(query),
        );
    onTestFinished(() => coarse.mockRestore());
}

it.each([false, true])(
    "hides the card once the Draft is sent and hands focus to the main box (touch device: %s)",
    async (touch) => {
        const ui = await mountHookComposer();
        if (touch) useCoarsePointer();
        ui.type("original main");
        const pending = holdHook();
        ui.click(ui.target.querySelector(".button-icon-send"));
        pending.resolve("converted draft");
        await hookStopped(ui);
        // A desktop moved the caret into the Draft; a touch device left the keyboard closed.
        expect(document.activeElement).toBe(touch ? document.body : ui.draft());

        io.createJob.mockImplementationOnce(() => new Promise(() => {}));
        if (touch) ui.click(ui.sendDraft());
        else ui.sendKey(ui.draft()!);
        await until(() => io.createJob.mock.calls.length === 1);
        expect(io.createJob.mock.calls[0][0].context.input).toBe("converted draft");
        expect(document.activeElement).toBe(touch ? document.body : ui.input());
        expect(draftCardShown(ui)).toBe(false);
    },
);

it.each([
    { from: "the main box", touch: false, moves: true },
    { from: "nothing", touch: false, moves: true },
    { from: "another field", touch: false, moves: false },
    { from: "the main box", touch: true, moves: true },
    { from: "nothing", touch: true, moves: false },
] as const)(
    "decides whether a finished Draft takes focus from $from (touch device: $touch)",
    async ({ from, touch, moves }) => {
        const ui = await mountHookComposer();
        const other = document.createElement("input");
        document.body.append(other);
        onTestFinished(() => other.remove());
        if (touch) useCoarsePointer();
        ui.type("original main");
        const holder = from === "the main box" ? ui.input() : from === "another field" ? other : null;
        holder?.focus();
        const before = document.activeElement;
        const pending = holdHook();
        // The button sends under every send-key mode, including a touch device's.
        ui.click(ui.target.querySelector(".button-icon-send"));
        pending.resolve("converted draft");
        await hookStopped(ui);
        expect(ui.draft()!.value).toBe("converted draft");
        expect(document.activeElement).toBe(moves ? ui.draft() : before);
    },
);

it("names the hook's run on the main Send, recreates the Draft from the card and discards it", async () => {
    const ui = await mountHookComposer();
    const send = () => ui.target.querySelector<HTMLButtonElement>(".button-icon-send")!;
    const cardAction = (label: string) =>
        draftCard(ui).querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const { makeDraft, remakeDraft, discardDraft } = language.inputHooks;

    // Empty text and a command line keep the ordinary send path, so the button stays Send.
    for (const ordinary of ["", "/comment command text"]) {
        ui.type(ordinary);
        expect(send().getAttribute("aria-label"), ordinary).toBeNull();
        expect(send().textContent.trim(), ordinary).toBe("");
    }
    ui.type("original main");
    expect(send().getAttribute("aria-label")).toBe(makeDraft);
    expect(send().textContent.trim()).toBe(makeDraft);

    let pending = holdHook();
    ui.click(send());
    pending.resolve("first draft");
    await hookStopped(ui);
    // With a Draft to review, the card's Send Draft is the labeled action.
    expect(send().getAttribute("aria-label")).toBe(remakeDraft);
    expect(send().textContent.trim()).toBe("");

    ui.type("");
    expect(cardAction(remakeDraft).disabled).toBe(true);
    ui.type("original main");
    ui.enter(ui.draft()!, "edited draft");
    pending = holdHook();
    await rerunHook(() => ui.click(cardAction(remakeDraft)));
    expect(io.runInputHook).toHaveBeenCalledTimes(2);
    expect(io.runInputHook).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "draft-hook" }),
        expect.objectContaining({ content: "original main", draft: "edited draft" }),
    );
    expect(cardAction(remakeDraft).disabled).toBe(true);
    expect(cardAction(discardDraft).disabled).toBe(true);
    pending.resolve("second draft");
    await hookStopped(ui);
    expect(ui.boxes()).toEqual(["original main", "second draft", ""]);

    ui.click(cardAction(discardDraft));
    expect(ui.boxes()).toEqual(["original main", "", ""]);
    expect(document.activeElement).toBe(ui.input());
    expect(draftCardShown(ui)).toBe(false);
    ui.hide();
    // The journal row keeps the main text and drops the discarded Draft.
    const saved = await drive(ui.journal.readComposer(a));
    expect(saved).toMatchObject({ input: "original main" });
    expect(saved?.draft ?? "").toBe("");
    expect(io.createJob).not.toHaveBeenCalled();
    expect(io.alertError).not.toHaveBeenCalled();
});

/** A composer over "original main" whose Draft hook just wrote "first draft"; its later runs write "second draft". */
async function draftedComposer() {
    const ui = await mountHookComposer();
    ui.type("original main");
    const pending = holdHook();
    ui.sendKey();
    pending.resolve("first draft");
    await hookStopped(ui);
    io.runInputHook.mockResolvedValue("second draft");
    const cardAction = (label: string) => draftCard(ui).querySelector(`button[aria-label="${label}"]`);
    return { ...ui, cardAction };
}

it.each(["main Send", "Recreate Draft", "Discard Draft"] as const)(
    "asks before %s drops a Draft edited by hand and keeps it on no",
    async (action) => {
        const { remakeDraft, discardDraft, remakeDraftConfirm, discardDraftConfirm } = language.inputHooks;
        const ui = await draftedComposer();
        const discards = action === "Discard Draft";
        const press = () =>
            ui.click(
                action === "main Send"
                    ? ui.target.querySelector(".button-icon-send")
                    : ui.cardAction(discards ? discardDraft : remakeDraft),
            );
        ui.enter(ui.draft()!, "first draft in my words");
        press();
        await vi.advanceTimersByTimeAsync(20);
        flushSync();
        expect(ui.boxes()).toEqual(["original main", "first draft in my words", ""]);
        expect(io.runInputHook).toHaveBeenCalledTimes(1);
        expect(io.confirm).toHaveBeenCalledExactlyOnceWith(discards ? discardDraftConfirm : remakeDraftConfirm);

        io.confirm.mockResolvedValueOnce(true);
        press();
        const left = discards ? "" : "second draft";
        await until(() => ui.draft()!.value === left);
        expect(ui.boxes()).toEqual(["original main", left, ""]);
        expect(io.confirm).toHaveBeenCalledTimes(2);
        expect(io.createJob).not.toHaveBeenCalled();
        expect(io.alertError).not.toHaveBeenCalled();
    },
);

it.each([
    "the screen was left and reopened",
    "a page reload",
    "Apply brought it back",
    "its Send was lost with the page",
])("remakes and discards an untouched Draft at once, also after %s", async (way) => {
    const drafted = await draftedComposer();
    let ui: Awaited<ReturnType<typeof mountHookComposer>> = drafted;
    if (way === "its Send was lost with the page") {
        io.createJob.mockImplementationOnce(() => new Promise(() => {}));
        drafted.click(drafted.sendDraft());
        await until(() => io.createJob.mock.calls.length === 1);
    }
    if (way === "the screen was left and reopened") await drafted.remount();
    else {
        drafted.hide();
        const stored = await drive(drafted.journal.readComposer(a));
        ui = await mountHookComposer({ reload: true });
        io.runInputHook.mockResolvedValue("second draft");
        if (way === "Apply brought it back") {
            await until(() => ui.draft()?.value === "first draft");
            ui.enter(ui.input(), "");
            ui.enter(ui.draft()!, "");
            await drive(ui.journal.fileComposer(a, stored!, Date.now()));
            const [entry] = await drive(ui.journal.listDrafts());
            const { applyRecoveryDraft } = await import("src/ts/storage/journalRecovery");
            await drive(applyRecoveryDraft(entry));
        }
    }
    await until(() => ui.draft()?.value === "first draft");
    const press = (label: string) => ui.click(draftCard(ui).querySelector(`button[aria-label="${label}"]`));
    press(language.inputHooks.remakeDraft);
    await until(() => ui.draft()!.value === "second draft");
    press(language.inputHooks.discardDraft);
    expect(ui.boxes()).toEqual(["original main", "", ""]);
    expect(io.confirm).not.toHaveBeenCalled();
});

it("asks about an edited Draft after a page reload and drops a yes given after the chat was switched", async () => {
    const drafted = await draftedComposer();
    drafted.enter(drafted.draft()!, "first draft in my words");
    drafted.hide();
    await drive(drafted.journal.readComposer(a));
    const ui = await mountHookComposer({ reload: true });
    await until(() => ui.draft()?.value === "first draft in my words");
    let answer!: (yes: boolean) => void;
    io.confirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    ui.click(draftCard(ui).querySelector(`button[aria-label="${language.inputHooks.discardDraft}"]`));
    expect(ui.draft()!.value).toBe("first draft in my words");
    selectChat("c", "b");
    flushSync();
    answer(true);
    await drive(Promise.resolve());
    selectChat("c", "a");
    flushSync();
    expect(ui.boxes()).toEqual(["original main", "first draft in my words", ""]);
});

/** An edited Draft whose question is open while an attached text file is still being read. */
async function askedDraft(action: "discardDraft" | "remakeDraft") {
    const ui = await draftedComposer();
    const file = deferred<Awaited<ReturnType<typeof import("src/ts/process/files/multisend").postChatFile>>>();
    vi.spyOn(await import("src/ts/process/files/multisend"), "postChatFile").mockReturnValue(file.promise);
    ui.menu();
    ui.click(ui.menuItem(language.postFile));
    ui.enter(ui.draft()!, "first draft in my words");
    const answer = deferred<boolean>();
    io.confirm.mockReturnValueOnce(answer.promise);
    ui.click(ui.cardAction(language.inputHooks[action]));
    expect(io.confirm).toHaveBeenCalledExactlyOnceWith(language.inputHooks[`${action}Confirm`]);
    return {
        ...ui,
        fileArrives: async () => {
            file.resolve([{ type: "text", name: "notes.txt", data: "Buy milk" }]);
            await drive(Promise.resolve());
        },
        yes: async () => {
            answer.resolve(true);
            await drive(Promise.resolve());
        },
    };
}

it("discards the Draft on a yes although a text file reached the main box during the question", async () => {
    const ui = await askedDraft("discardDraft");
    await ui.fileArrives();
    await ui.yes();
    expect(ui.boxes()).toEqual(["original main{{file::notes.txt::Buy milk}}", "", ""]);
});

it("keeps a Draft typed after the question on a yes", async () => {
    const ui = await askedDraft("discardDraft");
    ui.enter(ui.draft()!, "typed after the question");
    await ui.yes();
    expect(ui.boxes()).toEqual(["original main", "typed after the question", ""]);
});

it("runs no hook on a yes when the main box changed during the question, as the result would be dropped", async () => {
    const ui = await askedDraft("remakeDraft");
    await ui.fileArrives();
    await ui.yes();
    expect(io.runInputHook).toHaveBeenCalledTimes(1);
    expect(ui.boxes()).toEqual(["original main{{file::notes.txt::Buy milk}}", "first draft in my words", ""]);
});

it.each(["empty", "failure", "abort"] as const)(
    "keeps both boxes on a hook %s and reports only the required alert",
    async (outcome) => {
        const ui = await mountHookComposer();
        ui.type("original main");
        ui.enter(ui.draft()!, "existing draft");
        ui.settings.memoryTranslateMedia.useAutoTranslateInput = true;
        flushSync();
        ui.enter(ui.translation()!, "existing translation");
        const files = await attachHookAudio(ui);
        const pending = holdHook();
        await rerunHook(() => ui.sendKey());
        if (outcome === "empty") pending.resolve(" \n ");
        if (outcome === "failure") pending.reject(new Error("hook provider failed"));
        if (outcome === "abort") {
            const signal = io.runInputHook.mock.calls[0][1].signal;
            ui.click(ui.target.querySelector('[aria-labelledby="cancel"]'));
            expect(signal.aborted).toBe(true);
            pending.reject(new DOMException("aborted", "AbortError"));
        }
        await until(() => ui.target.querySelector('[aria-labelledby="cancel"]') === null);
        expect(ui.boxes()).toEqual(["original main", "existing draft", "existing translation"]);
        ui.hide();
        expect(await drive(ui.journal.readComposer(a))).toMatchObject({
            input: "original main",
            draft: "existing draft",
            translate: "existing translation",
            files,
        });
        expect(ui.target.querySelector("audio")).not.toBeNull();
        expect(io.createJob).not.toHaveBeenCalled();
        if (outcome === "abort") expect(io.alertError).not.toHaveBeenCalled();
        else
            expect(io.alertError).toHaveBeenCalledExactlyOnceWith(
                outcome === "empty" ? language.errors.emptyText : "hook provider failed",
            );
    },
);

it.each(["main", "draft", "chat"] as const)(
    "silently drops hook results and failures after the %s changes, even when restored",
    async (changed) => {
        const ui = await mountHookComposer();
        ui.type("original main");
        ui.enter(ui.draft()!, "existing draft");
        for (const outcome of ["success", "failure"] as const) {
            const pending = holdHook();
            await rerunHook(() => ui.sendKey());
            if (changed === "chat") {
                selectChat("c", "b");
                flushSync();
                selectChat("c", "a");
                flushSync();
            } else {
                const node = changed === "main" ? ui.input() : ui.draft()!;
                const original = node.value;
                ui.enter(node, "edited meanwhile");
                ui.enter(node, original);
            }
            if (outcome === "success") pending.resolve("outdated result");
            else pending.reject(new Error("outdated error"));
            await until(() => ui.target.querySelector('[aria-labelledby="cancel"]') === null);
            expect(ui.boxes()).toEqual(["original main", "existing draft", ""]);
            expect(io.alertError).not.toHaveBeenCalled();
        }
        expect(io.createJob).not.toHaveBeenCalled();
    },
);

it("accepts a hook result after only the translation box changes", async () => {
    const ui = await mountHookComposer();
    ui.type("original main");
    ui.settings.memoryTranslateMedia.useAutoTranslateInput = true;
    flushSync();
    const pending = holdHook();
    ui.sendKey();
    ui.enter(ui.translation()!, "translation edited meanwhile");
    pending.resolve("converted draft");
    await until(() => ui.target.querySelector('[aria-labelledby="cancel"]') === null);
    expect(ui.boxes()).toEqual(["original main", "converted draft", "translation edited meanwhile"]);
    expect(io.alertError).not.toHaveBeenCalled();
    expect(io.createJob).not.toHaveBeenCalled();
});

it("refuses another Send, reroll and Send Draft while a hook runs", async () => {
    const ui = await mountHookComposer({
        configureChat: (chat) => {
            chat.draftHookId = "draft-hook";
        },
    });
    ui.type("original main");
    ui.enter(ui.draft()!, "existing draft");
    const pending = holdHook();
    await rerunHook(() => ui.sendKey());
    ui.sendKey();
    expect(ui.sendDraft().disabled).toBe(true);
    ui.sendKey(ui.draft()!);
    ui.input().dispatchEvent(
        new KeyboardEvent("keydown", { key: "m", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    await drive(Promise.resolve());
    expect(io.runInputHook).toHaveBeenCalledTimes(1);
    expect(io.createJob).not.toHaveBeenCalled();
    expect(ui.boxes()).toEqual(["original main", "existing draft", ""]);
    ui.click(ui.target.querySelector('[aria-labelledby="cancel"]'));
    pending.resolve("ignored after Stop");
    await until(() => ui.target.querySelector('[aria-labelledby="cancel"]') === null);
});

it.each(["Continue", "slash command", "empty main", "playground", "missing hook"] as const)(
    "keeps the existing send path for %s",
    async (kind) => {
        const ui = await mountHookComposer({
            characterId: kind === "playground" ? "§playground" : "c",
            configureChat: (chat) => {
                chat.draftHookId = kind === "missing hook" ? "deleted-hook" : "draft-hook";
            },
        });
        const input = kind === "empty main" ? "" : kind === "slash command" ? "/comment command text" : "ordinary main";
        ui.type(input);
        io.createJob.mockImplementationOnce(() => new Promise(() => {}));
        if (kind === "Continue") {
            ui.menu();
            ui.click(ui.menuItem(language.continueResponse));
        } else ui.sendKey();
        if (kind === "slash command") {
            await until(() => ui.input().value === "");
            const { findChat } = await import("src/ts/storage/chatStore.svelte");
            expect(findChat({ chaId: "c", chatId: "a" })!.message.at(-1)!.data).toBe(
                "earlier answer<Comment>\ncommand text\n</Comment>",
            );
            expect(io.createJob).not.toHaveBeenCalled();
        } else {
            await until(() => io.createJob.mock.calls.length === 1);
            expect(io.createJob.mock.calls[0][0].context.input ?? "").toBe(input);
            expect(ui.input().value).toBe("");
        }
        expect(io.runInputHook).not.toHaveBeenCalled();
        if (kind === "playground" || kind === "missing hook") expect(ui.draft()).toBeNull();
    },
);

it("enables the draft Send button after a slash command releases its reservation", async () => {
    const ui = await mountHookComposer();
    const { isLocalSend } = await import("src/ts/process/localSends");
    const ref = { chaId: "c", chatId: "a" };
    let finish!: () => void;
    io.speak.mockImplementationOnce(
        () =>
            new Promise<void>((resolve) => {
                finish = resolve;
            }),
    );
    ui.type("/speak hello");
    ui.sendKey();
    await until(() => io.speak.mock.calls.length === 1);
    const reviewed = "reviewed while waiting";
    ui.enter(ui.draft()!, reviewed);
    expect(ui.sendDraft().disabled).toBe(true);

    finish();
    await until(() => !isLocalSend(ref) && ui.input().value === "");
    expect(ui.sendDraft().disabled).toBe(false);

    io.createJob.mockImplementationOnce(() => new Promise(() => {}));
    ui.click(ui.sendDraft());
    await until(() => io.createJob.mock.calls.length > 0);
    expect(io.createJob).toHaveBeenCalledTimes(1);
    expect(io.createJob.mock.calls[0][0].context.input).toBe(reviewed);
});

it("keeps one reviewed message when a legacy send is confirmed after composer restore", async () => {
    const { journal } = await mountComposer();
    selectChat("c", "b");
    flushSync();
    const userMessageId = "legacy-message";
    const reviewed = "Same reviewed text";
    const saved = { input: "First original", draft: reviewed, translate: "", files: [], sent: "draft" as const };
    expect(await drive(journal.putComposerSend(a, { ...saved, state: "sending", userMessageId }))).toBe("written");
    expect(await drive(journal.putComposer(a, { ...saved, input: "Newer original", userMessageId }))).toBe("written");

    const reloaded = await mountHookComposer({ reload: true });
    await until(() => reloaded.draft()?.value === reviewed);
    expect(reloaded.input().value).toBe("Newer original");
    const jobs = await loreJobs();
    const ref = { chaId: "c", chatId: "a" };
    const current = JSON.parse(JSON.stringify(jobs.chat.findChat(ref))) as Chat;
    current.message.push({ role: "user", data: reviewed, chatId: userMessageId });
    jobs.chat.acceptRemoteChat({
        characterId: ref.chaId,
        id: ref.chatId,
        revision: `${io.server!.epoch}:1:1`,
        data: current,
    });
    flushSync();
    expect(jobs.chat.heldMessageById(ref, userMessageId)?.role).toBe("user");

    reloaded.click(reloaded.sendDraft());
    await jobs.finish(0, { stop: false });
    expect(
        jobs.chat.findChat(ref)?.message.filter((message) => message.role === "user" && message.data === reviewed),
    ).toEqual([{ role: "user", data: reviewed, chatId: userMessageId }]);
});

it("applies displaced draft text without its deleted attachment and sends with fresh ids", async () => {
    const ui = await mountHookComposer();
    const restored = {
        input: "First original",
        draft: "Same reviewed text",
        translate: "First translation",
        files: [],
    };
    ui.settings.memoryTranslateMedia.useAutoTranslateInput = true;
    flushSync();
    ui.enter(ui.input(), restored.input);
    ui.enter(ui.draft()!, restored.draft);
    ui.enter(ui.translation()!, restored.translate);
    const [file] = await attachHookAudio(ui);
    const { GenerationCreateError } = await import("src/ts/network/generationJobs");
    let refuse!: (error: Error) => void;
    io.createJob.mockImplementationOnce(
        () =>
            new Promise((_, reject) => {
                refuse = reject;
            }),
    );
    ui.click(ui.sendDraft());
    await until(() => io.createJob.mock.calls.length === 1);
    ui.enter(ui.input(), "Newer original");
    ui.enter(ui.draft()!, restored.draft);
    refuse(new GenerationCreateError(new Error("create refused"), false));
    await until(() => !ui.sendDraft().disabled);

    io.createJob.mockRejectedValueOnce(new GenerationCreateError(new Error("create answer lost"), true));
    ui.click(ui.sendDraft());
    await until(() => ui.input().value === "Newer original");
    const newer = io.createJob.mock.calls[1][0];
    expect(await drive(ui.journal.readComposer(a))).toMatchObject({
        input: "Newer original",
        userMessageId: newer.context.userMessageId,
        requestId: newer.requestId,
    });
    const [entry] = await drive(ui.journal.listDrafts());
    expect(entry).toMatchObject({ scope: "composer", value: { ...restored, files: [file] } });

    const { removeInlayAsset } = await import("src/ts/process/files/inlays");
    await drive(removeInlayAsset(file));
    ui.enter(ui.input(), "");
    ui.enter(ui.draft()!, "");
    const { applyRecoveryDraft } = await import("src/ts/storage/journalRecovery");
    await drive(applyRecoveryDraft(entry));
    expect(ui.boxes()).toEqual([restored.input, restored.draft, restored.translate]);
    expect(await drive(ui.journal.readComposer(a))).toMatchObject(restored);

    io.createJob.mockRejectedValueOnce(new GenerationCreateError(new Error("create refused"), false));
    ui.click(ui.sendDraft());
    await until(() => io.createJob.mock.calls.length === 3);
    const retry = io.createJob.mock.calls[2][0];
    expect(retry.context.input).toBe(newer.context.input);
    expect(retry.context.userMessageId).not.toBe(newer.context.userMessageId);
    expect(retry.requestId).not.toBe(newer.requestId);
    await until(() => ui.input().value === restored.input);
});

it("reads the current raw original and Translation mode at every Send Draft retry", async () => {
    const ui = await mountHookComposer();
    const raw = "  원문\n 그대로  ";
    const revised = "  edited original\n  ";
    ui.enter(ui.input(), raw);
    ui.enter(ui.draft()!, "Reviewed draft");
    // Enable after mounting: the send must look up the current hook at the press.
    ui.settings.inputHooks = ui.settings.inputHooks.map((hook) => ({ ...hook, translation: true }));
    flushSync();
    let first: (typeof io.createJob.mock.calls)[number][0] | undefined;
    for (const [main, translation] of [
        [raw, true],
        [revised, true],
        [revised, false],
    ] as const) {
        ui.enter(ui.input(), main);
        ui.settings.inputHooks = ui.settings.inputHooks.map(({ translation: _old, ...hook }) =>
            translation ? { ...hook, translation: true as const } : hook,
        );
        flushSync();
        let reject!: (error: Error) => void;
        io.createJob.mockImplementationOnce(
            () =>
                new Promise((_, fail) => {
                    reject = fail;
                }),
        );
        const count = io.createJob.mock.calls.length;
        ui.click(ui.sendDraft());
        await until(() => io.createJob.mock.calls.length === count + 1);
        const request = io.createJob.mock.calls.at(-1)![0];
        expect(request.context.input).toBe("Reviewed draft");
        if (translation) expect(request.context.inputOriginal).toBe(main);
        else expect(request.context).not.toHaveProperty("inputOriginal");
        if (first) {
            expect(request.requestId).toBe(first.requestId);
            expect(request.context.userMessageId).toBe(first.context.userMessageId);
        } else first = request;
        reject(new Error("create answer lost"));
        await until(() => ui.input().value === main && ui.draft()?.value === "Reviewed draft");
        await drive(ui.journal.readComposer(a));
    }
    expect(io.runInputHook).not.toHaveBeenCalled();
});

it.each(["blank main", "ordinary Send"] as const)(
    "omits the original for %s even with Translation mode enabled",
    async (kind) => {
        const ui = await mountHookComposer(kind === "ordinary Send" ? { configureChat: () => {} } : {});
        ui.settings.inputHooks = ui.settings.inputHooks.map((hook) => ({ ...hook, translation: true }));
        ui.enter(ui.input(), kind === "blank main" ? " \n\t " : "Ordinary input");
        io.createJob.mockImplementationOnce(() => new Promise(() => {}));
        if (kind === "blank main") {
            ui.enter(ui.draft()!, "Reviewed draft");
            ui.click(ui.sendDraft());
        } else ui.sendKey();
        await until(() => io.createJob.mock.calls.length === 1);
        expect(io.createJob.mock.calls[0][0].context).toMatchObject({
            input: kind === "blank main" ? "Reviewed draft" : "Ordinary input",
        });
        expect(io.createJob.mock.calls[0][0].context).not.toHaveProperty("inputOriginal");
    },
);

it.each(["success", "failure"])(
    "sends the reviewed draft and keeps edits made while loading a pinned version (%s)",
    async (outcome) => {
        const version = "22222222-2333-4333-8444-555555555555";
        const gate = deferred();
        let reading = false;
        const ui = await mountHookComposer({
            configureChat(chat) {
                chat.draftHookId = "draft-hook";
                chat.characterVersionId = version;
            },
            configureCharacter(head) {
                const card = { ...head, name: "Earlier C" };
                head.versions = [{ id: version, label: "Earlier", createdAt: Date.now() }];
                io.server!.set("characterVersions", version, { characterId: "c", card });
                const fetch = io.server!.fetch;
                const read = vi.spyOn(io.server!, "fetch").mockImplementation(async (path, init) => {
                    if (path === "/api/resources/read" && String(init?.body).includes(version)) {
                        read.mockRestore();
                        reading = true;
                        await gate.promise;
                    }
                    return fetch(path, init);
                });
            },
        });
        await until(() => reading);
        const jobs = await loreJobs();
        const fail = deferred();
        if (outcome === "failure")
            io.createJob.mockImplementationOnce(async () => {
                await fail.promise;
                throw new Error("create answer lost");
            });
        ui.settings.inputHooks = ui.settings.inputHooks.map((hook) => ({ ...hook, translation: true }));
        ui.settings.memoryTranslateMedia.useAutoTranslateInput = true;
        flushSync();
        const fill = async (input: string, draft: string, translate: string) => {
            ui.enter(ui.input(), input);
            ui.enter(ui.draft()!, draft);
            ui.enter(ui.translation()!, translate);
            return { input, draft, translate, files: await attachHookAudio(ui) };
        };
        const saved = await fill("Original", "Reviewed draft", "Translation");
        ui.click(ui.sendDraft());
        ui.click(ui.target.querySelector("audio")!.parentElement!.querySelector("button"));
        const next = await fill("Next main", "Unfinished draft", "Next translation");
        expect(next.files).not.toEqual(saved.files);
        expect(io.createJob).not.toHaveBeenCalled();
        gate.resolve();
        await until(() => io.createJob.mock.calls.length === 1);
        const request = io.createJob.mock.calls[0][0];
        expect.soft(request.context).toMatchObject({
            input: `Reviewed draft{{inlayed::${saved.files[0]}}}`,
            inputOriginal: saved.input,
        });
        const sent = { ...saved, sent: "draft", userMessageId: request.context.userMessageId };
        expect.soft(await drive(ui.journal.readComposerSend(a))).toMatchObject(sent);
        if (outcome === "success") {
            await jobs.finish(0, { stop: false });
            expect(await drive(ui.journal.readComposerSend(a))).toBeNull();
        } else {
            fail.resolve();
            const { isChatBusy } = await import("src/ts/process/chatStatus.svelte");
            await until(() => !isChatBusy({ chaId: "c", chatId: "a" }));
            expect.soft(await drive(ui.journal.readComposerSend(a))).toMatchObject(sent);
        }
        expect.soft(ui.boxes()).toEqual([next.input, next.draft, next.translate]);
        ui.hide();
        expect(await drive(ui.journal.readComposer(a))).toMatchObject(next);
    },
);

it("sends the draft with attachments, clears all four parts, and restores a failed send for an unchanged retry", async () => {
    const ui = await mountHookComposer();
    ui.type("original main");
    ui.enter(ui.draft()!, "/draft text is not a command");
    ui.settings.memoryTranslateMedia.useAutoTranslateInput = true;
    flushSync();
    ui.enter(ui.translation()!, "translation");
    const files = await attachHookAudio(ui);
    const saved = { input: "original main", draft: "/draft text is not a command", translate: "translation", files };
    let refuse!: (error: Error) => void;
    io.createJob.mockImplementationOnce(
        () =>
            new Promise((_, reject) => {
                refuse = reject;
            }),
    );
    ui.click(ui.sendDraft());
    expect(ui.boxes()).toEqual(["", "", ""]);
    expect(ui.target.querySelector("audio")).toBeNull();
    await until(() => io.createJob.mock.calls.length === 1);
    const request = io.createJob.mock.calls[0][0];
    expect(request.context.input).toBe(`/draft text is not a command{{inlayed::${files[0]}}}`);
    expect(await drive(ui.journal.readComposerSend(a))).toEqual({
        ...saved,
        state: "sending",
        sent: "draft",
        userMessageId: request.context.userMessageId,
        requestId: request.requestId,
        requestEpoch: io.server!.epoch,
    });
    refuse(new Error("create answer lost"));
    await until(() => ui.input().value === "original main");
    expect(ui.boxes()).toEqual(["original main", "/draft text is not a command", "translation"]);
    await until(() => ui.target.querySelector("audio") !== null);
    expect(await drive(ui.journal.readComposer(a))).toMatchObject({
        ...saved,
        sent: "draft",
        userMessageId: request.context.userMessageId,
    });
    expect(await drive(ui.journal.readComposerSend(a))).toBeNull();
    io.createJob.mockImplementationOnce(() => new Promise(() => {}));
    ui.click(ui.sendDraft());
    await until(() => io.createJob.mock.calls.length === 2);
    expect(io.createJob.mock.calls[1][0].context).toMatchObject({
        input: request.context.input,
        userMessageId: request.context.userMessageId,
    });
    expect(io.createJob.mock.calls[1][0].requestId).toBe(request.requestId);
    expect(io.runInputHook).not.toHaveBeenCalled();
});

it.each(["draft", "translation", "attachments"] as const)(
    "keeps a failed draft send unplaced while newer %s occupy the composer, including after switching back",
    async (part) => {
        const ui = await mountHookComposer();
        ui.type("original main");
        ui.enter(ui.draft()!, "converted draft");
        ui.settings.memoryTranslateMedia.useAutoTranslateInput = true;
        flushSync();
        ui.enter(ui.translation()!, "original translation");
        const files = await attachHookAudio(ui);
        const saved = { input: "original main", draft: "converted draft", translate: "original translation", files };
        let refuse!: (error: Error) => void;
        io.createJob.mockImplementationOnce(
            () =>
                new Promise((_, reject) => {
                    refuse = reject;
                }),
        );
        ui.click(ui.sendDraft());
        await until(() => io.createJob.mock.calls.length === 1);
        if (part === "attachments") await attachHookAudio(ui);
        else ui.enter(part === "draft" ? ui.draft()! : ui.translation()!, "newer text");
        const newer = ui.boxes();
        refuse(new Error("send failed"));
        const { isChatBusy } = await import("src/ts/process/chatStatus.svelte");
        await until(() => !isChatBusy({ chaId: "c", chatId: "a" }));
        expect(ui.boxes()).toEqual(newer);
        expect(await drive(ui.journal.readComposerSend(a))).toMatchObject(saved);
        selectChat("c", "b");
        flushSync();
        selectChat("c", "a");
        flushSync();
        await drive(Promise.resolve());
        expect(ui.boxes()).toEqual(newer);
        expect(await drive(ui.journal.readComposerSend(a))).toMatchObject(saved);
        if (part === "attachments") {
            await until(() => ui.target.querySelector("audio") !== null);
            ui.click(ui.target.querySelector("audio")!.parentElement!.querySelector("button"));
        } else ui.enter(part === "draft" ? ui.draft()! : ui.translation()!, "");
        ui.hide();
        await drive(ui.journal.readComposer(a));
        selectChat("c", "b");
        flushSync();
        selectChat("c", "a");
        flushSync();
        await until(() => ui.input().value === "original main");
        expect(ui.boxes()).toEqual(["original main", "converted draft", "original translation"]);
        await until(() => ui.target.querySelector("audio") !== null);
        expect(await drive(ui.journal.readComposerSend(a))).toBeNull();
    },
);

async function withholdComposerPlugin() {
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { pluginFixture } = await import("src/ts/plugins/tests/pluginsMock");
    const device = await import("src/ts/plugins/devicePlugins");
    const remote = await import("src/ts/network/remoteSend");
    const { hostMode } = await import("src/ts/network/remoteHost");
    settings.plugins = [pluginFixture("notes")];
    await device.setPluginOffHere("notes", true);
    remote.remoteSend.set(false);
    hostMode.set(false);
    onTestFinished(async () => {
        await device.setPluginOffHere("notes", false);
        remote.remoteSend.set(false);
        hostMode.set(false);
    });
    return { device, remote, hostMode };
}

it.each(["Send", "draft Send"] as const)(
    "refuses %s before consuming text, translation or attachments or writing a send journal",
    async (action) => {
        const ui = await mountHookComposer({
            configureChat: (chat) => {
                if (action === "draft Send") chat.draftHookId = "draft-hook";
                chat.message[1].saying = "speaker-a";
                chat.message.push({
                    role: "char",
                    saying: "speaker-b",
                    chatId: "second-answer",
                    data: "second answer",
                });
            },
        });
        const chatStore = await import("src/ts/storage/chatStore.svelte");
        const ref = { chaId: "c", chatId: "a" };
        const originalMessages = JSON.parse(JSON.stringify(chatStore.findChat(ref)!.message));
        const pipeline = await import("src/ts/process/index.svelte");
        const seed = vi.spyOn(pipeline, "sendChat").mockImplementation(async (_index, arg) => {
            const chat = chatStore.findChat(ref)!;
            chatStore.replaceChat(ref, {
                ...chat,
                message: [
                    chat.message[0],
                    { role: "char", saying: "speaker-a", chatId: "new-first", data: "rerolled first" },
                    { role: "char", saying: "speaker-b", chatId: "new-second", data: "rerolled second" },
                ],
            });
            arg?.onEnd?.({ settled: true, outcome: "started", requestUncertain: false, blockedChats: [] });
            return true;
        });
        await drive(Promise.resolve(transcript.readProps()!.onReroll()));
        seed.mockRestore();
        ui.type("original main");
        if (action === "draft Send") ui.enter(ui.draft()!, "reviewed draft");
        ui.settings.memoryTranslateMedia.useAutoTranslateInput = true;
        flushSync();
        ui.enter(ui.translation()!, "translation draft");
        const files = await attachHookAudio(ui);
        await withholdComposerPlugin();
        const { findChat } = await import("src/ts/storage/chatStore.svelte");
        const before = JSON.parse(JSON.stringify(findChat({ chaId: "c", chatId: "a" })));
        const boxes = ui.boxes();
        const saved = await drive(ui.journal.readComposer(a));
        const journalWrite = vi.spyOn(ui.journal, "putComposerSend");
        if (action === "Send") ui.click(ui.target.querySelector(".button-icon-send"));
        else ui.click(ui.sendDraft());
        await until(() => io.alertError.mock.calls.length > 0);
        expect(ui.boxes()).toEqual(boxes);
        expect(ui.target.querySelector("audio")).not.toBeNull();
        expect(await drive(ui.journal.readComposer(a))).toEqual(saved);
        expect((await drive(ui.journal.readComposer(a)))!.files).toEqual(files);
        expect(await drive(ui.journal.readComposerSend(a))).toBeNull();
        expect(journalWrite).not.toHaveBeenCalled();
        expect(findChat({ chaId: "c", chatId: "a" })).toEqual(before);
        expect(io.createJob).not.toHaveBeenCalled();
        expect(io.alertError).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining("notes is turned off on this device"),
        );
        await drive(Promise.resolve(transcript.readProps()!.unReroll()));
        expect(chatStore.findChat(ref)!.message).toEqual(originalMessages);
    },
);

it("keeps an uncertain draft's retained ids across a refused edit and retry", async () => {
    const ui = await mountHookComposer();
    ui.type("original main");
    ui.enter(ui.draft()!, "reviewed draft");
    io.createJob.mockRejectedValueOnce(new Error("create answer lost"));
    ui.click(ui.sendDraft());
    await until(() => io.createJob.mock.calls.length === 1 && ui.draft()?.value === "reviewed draft");
    const first = io.createJob.mock.calls[0][0];
    const { device } = await withholdComposerPlugin();
    ui.enter(ui.draft()!, "edited draft that cannot be sent");
    io.alertError.mockClear();
    ui.click(ui.sendDraft());
    await until(() => io.alertError.mock.calls.length === 1);
    expect(ui.draft()!.value).toBe("edited draft that cannot be sent");
    expect(io.createJob).toHaveBeenCalledOnce();
    ui.enter(ui.draft()!, "reviewed draft");
    await device.setPluginOffHere("notes", false);
    io.createJob.mockRejectedValueOnce(new Error("retry answer lost"));
    ui.click(ui.sendDraft());
    await until(() => io.createJob.mock.calls.length === 2 && ui.draft()?.value === "reviewed draft");
    expect(io.createJob.mock.calls[1][0]).toMatchObject({
        requestId: first.requestId,
        context: { userMessageId: first.context.userMessageId },
    });
});

it.each(["Send", "empty Send", "empty Send with *says nothing*", "draft Send", "anchored Continue"] as const)(
    "relays %s while a plugin is withheld and a remote host can take it",
    async (action) => {
        const ui = await mountHookComposer(action === "draft Send" ? {} : { configureChat: () => {} });
        const { remote } = await withholdComposerPlugin();
        remote.remoteSend.set(true);
        const relay = vi
            .spyOn(remote, "sendChatRemotely")
            .mockResolvedValue({ ok: true, outcome: "started", settled: true });
        const sayNothing = action === "empty Send with *says nothing*";
        ui.settings.ui.useSayNothing = sayNothing;
        if (action === "draft Send") {
            ui.type("raw original");
            ui.enter(ui.draft()!, "reviewed draft");
        }
        if (action === "Send") ui.type("main text");
        if (sayNothing) {
            io.confirm.mockResolvedValueOnce(false);
            ui.click(ui.target.querySelector(".button-icon-send"));
            await until(() => io.confirm.mock.calls.length === 1);
            await drive(Promise.resolve());
            expect(io.confirm).toHaveBeenCalledWith(language.sayNothingConfirm);
            expect(relay).not.toHaveBeenCalled();
            expect(io.alertError).not.toHaveBeenCalled();
            io.confirm.mockResolvedValueOnce(true);
        }
        if (action === "anchored Continue") {
            ui.menu();
            ui.click(ui.menuItem(language.continueResponse));
        } else if (action === "draft Send") ui.click(ui.sendDraft());
        else ui.click(ui.target.querySelector(".button-icon-send"));
        await until(() => relay.mock.calls.length === 1);
        const arg = relay.mock.calls[0][0];
        expect(arg).toMatchObject({ target: { chaId: "c", chatId: "a" }, requestId: expect.any(String) });
        if (action === "anchored Continue")
            expect(arg).toMatchObject({ continue: true, continueMessageId: "a-answer" });
        else if (action === "empty Send" || sayNothing) {
            expect(arg.continue).toBe(false);
            expect(arg.input).toBeUndefined();
            expect(arg.userMessageId).toBeUndefined();
            expect(arg.continueMessageId).toBeUndefined();
            const { findChat } = await import("src/ts/storage/chatStore.svelte");
            const tail = findChat({ chaId: "c", chatId: "a" })!.message.at(-1)!;
            expect(tail).toMatchObject(sayNothing ? { role: "user", data: "*says nothing*" } : { chatId: "a-answer" });
        } else
            expect(arg).toMatchObject({
                input: action === "Send" ? "main text" : "reviewed draft",
                userMessageId: expect.any(String),
            });
        expect(io.createJob).not.toHaveBeenCalled();
        expect(io.alertError).not.toHaveBeenCalled();
    },
);

it("refuses an unanchored Continue behind a branch marker while a plugin is withheld and remote send is on", async () => {
    const ui = await mountHookComposer({
        configureChat: (chat) => {
            delete chat.message[1].chatId;
            chat.message.push({ role: "char", chatId: "branch", data: "Branch", isComment: true, disabled: true });
        },
    });
    const { remote } = await withholdComposerPlugin();
    remote.remoteSend.set(true);
    const relay = vi
        .spyOn(remote, "sendChatRemotely")
        .mockResolvedValue({ ok: true, outcome: "started", settled: true });
    const send = vi.spyOn(await import("src/ts/process/index.svelte"), "sendChat");
    ui.settings.ui.useSayNothing = false;
    ui.menu();
    ui.click(ui.menuItem(language.continueResponse));
    await until(() => io.alertError.mock.calls.length === 1);
    expect(io.alertError).toHaveBeenCalledWith(expect.stringContaining("notes is turned off on this device"));
    expect(send).not.toHaveBeenCalled();
    expect(relay).not.toHaveBeenCalled();
    expect(io.createJob).not.toHaveBeenCalled();
});

async function detachedDraftComposer() {
    const ui = await mountHookComposer({ renderTranscript: true, chatLoadInitialPages: 2 });
    const chat = await import("src/ts/storage/chatStore.svelte");
    const client = await import("src/ts/storage/resourceClient");
    const ref = { chaId: "c", chatId: "a" };
    const full = JSON.parse(JSON.stringify(chat.findChat(ref))) as Chat;
    const epoch = io.server!.epoch;
    const revision = `${epoch}:1:1`;
    chat.seedChats([{ characterId: "c", id: "a", revision }], []);
    const window = (tail: boolean) => ({
        epoch,
        items: [],
        chatWindows: [
            {
                characterId: "c",
                id: "a",
                revision,
                trashedAt: null,
                data: {
                    ...full,
                    message: tail ? [{ role: "char" as const, chatId: "latest", data: "Latest reply" }] : full.message,
                },
                startIndex: tail ? 99 : 0,
                totalMessages: 100,
                hasOlder: tail,
                hasNewer: !tail,
                omittedMeta: [],
                memoCount: 0,
                oocCount: 0,
            },
        ],
    });
    const read = vi.spyOn(client, "readRefs").mockResolvedValueOnce(window(false));
    await drive(chat.loadChatWindow(ref, { startIndex: 0, limit: 2 }));
    read.mockClear().mockImplementation(async (_refs, options) =>
        options?.chats?.length
            ? { epoch, items: [], chats: [{ characterId: "c", id: "a", revision, data: full, trashedAt: null }] }
            : window(true),
    );
    const fullLoad = vi.spyOn(chat, "ensureFullChatLoaded");
    return { ui, chat, ref, read, fullLoad, revision };
}

it.each(["held", "outside", "missing", "moved", "non-user"])(
    "checks a saved send by id without replacing the reader's window (%s)",
    async (outcome) => {
        const { ui, chat, ref, read, revision } = await detachedDraftComposer();
        const id = outcome === "held" ? "a-user" : "outside";
        const saved = { input: "My message", translate: "", files: [], userMessageId: id };
        await drive(ui.journal.putComposer(a, saved));
        const remove = vi.spyOn(ui.journal, "removeComposer");
        const original = read.getMockImplementation()!;
        read.mockImplementation(async (refs, options) => {
            if (!options?.chatRows) return original(refs, options);
            const target = { characterId: "c", id: "a", revision };
            const message = { role: outcome === "non-user" ? "char" : "user", data: saved.input, chatId: id };
            const rows = outcome === "missing" ? [] : [{ id, after: null, message }];
            return {
                epoch: io.server!.epoch,
                items: [],
                chatRows: [outcome === "moved" ? { ...target, moved: true } : { ...target, rows }],
            };
        });
        await ui.remount();
        await until(() => remove.mock.calls.length > 0 || ui.input().value !== "");
        expect.soft(read.mock.calls.flatMap(([, options]) => options?.chats ?? [])).toHaveLength(0);
        expect(read.mock.calls.flatMap(([, options]) => options?.chatRows ?? [])).toEqual(
            outcome === "held" ? [] : [{ characterId: "c", id: "a", revision, messageIds: [id], meta: [] }],
        );
        expect(chat.chatWindow(ref)).toMatchObject({ startIndex: 0, hasNewer: true });
        const landed = outcome === "held" || outcome === "outside";
        expect(ui.input().value).toBe(landed ? "" : saved.input);
        expect(await drive(ui.journal.readComposer(a))).toEqual(landed ? null : saved);
    },
);

it("runs the ordinary Draft hook from a detached window without moving the reader or completing history", async () => {
    const { ui, chat, ref, read, fullLoad } = await detachedDraftComposer();
    const before = JSON.parse(JSON.stringify({ body: chat.findChat(ref), window: chat.chatWindow(ref) }));
    const end = transcript.readProps!().windowEnd;
    const hook = holdHook();
    ui.type("Original to rewrite");
    ui.sendKey();
    await until(() => io.runInputHook.mock.calls.length === 1);
    hook.resolve("Rewritten draft");
    await until(() => ui.draft()?.value === "Rewritten draft");
    expect(ui.input().value).toBe("Original to rewrite");
    expect({ body: chat.findChat(ref), window: chat.chatWindow(ref) }).toEqual(before);
    expect(transcript.readProps!().windowEnd).toBe(end);
    expect(fullLoad).not.toHaveBeenCalled();
    expect(read.mock.calls.flatMap(([, options]) => options?.chats ?? [])).toEqual([]);
    expect(io.createJob).not.toHaveBeenCalled();
});

it("keeps a command that works from the chat's end in the box until that end was on screen", async () => {
    const { ui, chat, ref, read, revision } = await detachedDraftComposer();
    const data = JSON.parse(JSON.stringify(chat.findChat(ref))) as Chat;
    data.message.push({ role: "char", data: "Latest reply", chatId: "latest" });
    read.mockResolvedValue({
        epoch: io.server!.epoch,
        items: [],
        chats: [{ characterId: "c", id: "a", revision, data, trashedAt: null }],
    });
    const ids = () => chat.findChat(ref)!.message.map((message) => message.chatId);
    ui.type("/cut -1");
    ui.sendKey();
    await until(() => io.alertError.mock.calls.length > 0 || ui.input().value === "");
    expect.soft(ids()).toEqual(["a-user", "a-answer", "latest"]);
    expect(io.alertError.mock.calls).toEqual([[new Error(language.slashCommandEndNotShown)]]);
    expect(ui.input().value).toBe("/cut -1");

    ui.sendKey();
    await until(() => ui.input().value === "");
    expect(ids()).toEqual(["a-user", "a-answer"]);
    expect(io.alertError).toHaveBeenCalledOnce();
});

it("leaves the draft and attachments unsent when the screen remounts during the tail read", async () => {
    const { ui, chat, ref, read } = await detachedDraftComposer();
    const gate = deferred();
    const original = read.getMockImplementation()!;
    read.mockImplementationOnce(async (...args) => {
        await gate.promise;
        return original(...args);
    });
    io.createJob.mockImplementation(() => new Promise(() => {}));
    ui.type("Original main");
    ui.enter(ui.draft()!, "Reviewed draft");
    const files = await attachHookAudio(ui);
    ui.click(ui.sendDraft());
    await until(() => read.mock.calls.length > 0);
    await ui.remount();
    gate.resolve();
    await until(() => chat.chatWindow(ref)?.hasNewer === false);
    await until(() => ui.draft()?.value === "Reviewed draft" && ui.target.querySelector("audio") !== null);
    expect(ui.input().value).toBe("Original main");
    expect(await drive(ui.journal.readComposer(a))).toMatchObject({
        input: "Original main",
        draft: "Reviewed draft",
        files,
    });
    expect(await drive(ui.journal.readComposerSend(a))).toBeNull();
    expect(io.createJob).not.toHaveBeenCalled();
});

it.each(["empty Send", "Send Draft", "reverse edit during Send Draft"] as const)(
    "keeps concurrent composer edits and TXT attachments while waiting for the live tail (%s)",
    async (scenario) => {
        const { ui, chat, ref, read } = await detachedDraftComposer();
        const gate = deferred();
        const original = read.getMockImplementation()!;
        read.mockImplementationOnce(async (...args) => {
            await gate.promise;
            return original(...args);
        });
        Object.assign(ui.settings.memoryTranslateMedia, {
            useAutoTranslateInput: true,
            translatorType: "llm",
            translator: "ko",
        });
        vi.spyOn(await import("src/ts/process/request/request"), "requestChatData").mockResolvedValue({
            type: "success",
            result: "Next main",
        });
        const typeReverse = () => {
            const box = ui.translation()!;
            box.value = "새 초안";
            box.dispatchEvent(new Event("input", { bubbles: true }));
        };
        if (scenario === "reverse edit during Send Draft") {
            io.createJob.mockImplementation(() => new Promise(() => {}));
            ui.type("Original main");
            ui.enter(ui.draft()!, "Reviewed draft");
            ui.click(ui.sendDraft());
            await until(() => read.mock.calls.length > 0);
            typeReverse();
            gate.resolve();
            await until(() => io.createJob.mock.calls.length === 1);
            expect(io.createJob.mock.calls[0][0].context.input).toBe("Reviewed draft");
            await vi.advanceTimersByTimeAsync(1500);
            await until(() => ui.input().value === "Next main");
            expect(ui.boxes()).toEqual(["Next main", "", "새 초안"]);
            return;
        }
        const send = vi
            .spyOn(await import("src/ts/process/index.svelte"), "sendChat")
            .mockReturnValue(new Promise(() => {}));
        if (scenario === "empty Send") {
            ui.settings.ui.useSayNothing = true;
            io.confirm.mockResolvedValueOnce(true);
            ui.sendKey();
        } else {
            ui.enter(ui.draft()!, "Reviewed draft");
            ui.click(ui.sendDraft());
        }
        await until(() => read.mock.calls.length > 0);
        const marker = await attachTextFile(ui);
        gate.resolve();
        await until(() => send.mock.calls.length === 1);
        if (scenario === "empty Send") {
            expect(io.confirm).toHaveBeenCalledWith(language.sayNothingConfirm);
            expect(chat.findChat(ref)?.message.at(-1)?.data).toBe("*says nothing*");
        } else expect(send.mock.calls[0][1].input).toBe("Reviewed draft");
        expect(ui.input().value).toBe(marker);
        typeReverse();
        await vi.advanceTimersByTimeAsync(1500);
        await until(() => ui.input().value.includes("Next main"));
        expect(ui.input().value).toBe("Next main" + marker);
    },
);

it.each([false, true])(
    "sends a detached draft on a bounded tail and keeps newer edits: %s",
    async (editWhileWaiting) => {
        const { ui, chat, ref, read, fullLoad, revision } = await detachedDraftComposer();
        const gate = deferred();
        const original = read.getMockImplementation()!;
        read.mockImplementation(async (...args) => {
            await gate.promise;
            return original(...args);
        });
        io.createJob.mockImplementation(() => new Promise(() => {}));
        ui.type("Original main");
        ui.enter(ui.draft()!, "Reviewed draft");
        ui.click(ui.sendDraft());
        await until(() => read.mock.calls.length > 0);
        if (editWhileWaiting) {
            ui.type("New main while loading");
            ui.enter(ui.draft()!, "New draft while loading");
        }
        gate.resolve();
        await until(() => io.createJob.mock.calls.length === 1);
        expect(fullLoad).not.toHaveBeenCalled();
        expect(read.mock.calls.flatMap(([, options]) => options?.chats ?? [])).toEqual([]);
        expect(read.mock.calls.flatMap(([, options]) => options?.chatWindows ?? [])).toEqual([
            { characterId: "c", id: "a", limit: 80, omitMeta: [], metaIfNotRevision: revision },
        ]);
        expect(chat.chatWindow(ref)).toMatchObject({ startIndex: 99, hasOlder: true, hasNewer: false });
        expect(transcript.readProps!().windowEnd).toBeNull();
        expect.soft(io.createJob.mock.calls[0][0].context.input).toBe("Reviewed draft");
        expect
            .soft(ui.boxes())
            .toEqual(editWhileWaiting ? ["New main while loading", "New draft while loading", ""] : ["", "", ""]);
        expect(io.runInputHook).not.toHaveBeenCalled();
    },
);

function stubTextareaLayout(charsPerLine?: () => number) {
    const originalScrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight")!.get!;
    const scrollHeight = vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (
        this: Element,
    ) {
        if (!(this instanceof HTMLTextAreaElement)) return originalScrollHeight.call(this);
        if (this.closest(".hidden")) return 0;
        const limit = charsPerLine?.();
        const lines = this.value
            .split("\n")
            .reduce((total, line) => total + (limit ? Math.max(1, Math.ceil(line.length / limit)) : 1), 0);
        return 16 + Math.max(1, lines) * 28;
    });
    onTestFinished(() => scrollHeight.mockRestore());
    return { scrollHeight };
}

it("resizes the main and translation composers after journal restore, home navigation, and chat switches", async () => {
    stubTextareaLayout();
    const ui = await mountComposer();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { selectCharacter, selection } = await import("src/ts/storage/selection.svelte");
    settings.memoryTranslateMedia.useAutoTranslateInput = true;
    flushSync();

    const multiMain = "line 1\nline 2\nline 3";
    const multiTranslate = "번역 1\n번역 2\n번역 3";
    const translateBox = () => ui.target.querySelector<HTMLTextAreaElement>("#messageInputTranslate")!;
    const sendButton = () => ui.target.querySelector<HTMLButtonElement>(".button-icon-send")!;

    ui.type(multiMain);
    translateBox().value = multiTranslate;
    translateBox().dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(ui.input().style.height).toBe("100px");
    expect(translateBox().style.height).toBe("100px");

    // Returning from Settings/Grid unmounts the screen and restores drafts asynchronously from the journal.
    await ui.remount();
    await until(() => ui.input().value === multiMain && translateBox().value === multiTranslate);
    await tick();
    flushSync();
    expect(ui.input().style.height).toBe("100px");
    expect(sendButton().style.height).toBe("100px");
    expect(translateBox().style.height).toBe("100px");

    // Returning from Home remounts the textarea while `switchTo` restores the in-memory draft.
    selectCharacter(null);
    flushSync();
    expect(ui.target.querySelector("textarea.text-input-area")).toBeNull();
    selectCharacter("c");
    selection.chatOpen = true;
    flushSync();
    await tick();
    flushSync();
    expect(ui.input().value).toBe(multiMain);
    expect(ui.input().style.height).toBe("100px");
    expect(translateBox().value).toBe(multiTranslate);
    expect(translateBox().style.height).toBe("100px");

    // Closing the chat to `ClosedChatScreen` and reopening keeps the same `chatKey` while remounting the textarea.
    selection.chatOpen = false;
    flushSync();
    expect(ui.target.querySelector("textarea.text-input-area")).toBeNull();
    selection.chatOpen = true;
    flushSync();
    await tick();
    flushSync();
    expect(ui.input().value).toBe(multiMain);
    expect(ui.input().style.height).toBe("100px");
    expect(translateBox().value).toBe(multiTranslate);
    expect(translateBox().style.height).toBe("100px");

    // Switching between already-loaded chats keeps the textarea mounted; heights must follow each chat's draft.
    selectChat("c", "b");
    flushSync();
    await until(() => ui.input().value === "B from a previous page");
    await tick();
    flushSync();
    expect(ui.input().style.height).toBe("44px");
    expect(translateBox().style.height).toBe("44px");

    selectChat("c", "a");
    flushSync();
    await tick();
    flushSync();
    expect(ui.input().value).toBe(multiMain);
    expect(ui.input().style.height).toBe("100px");
    expect(translateBox().value).toBe(multiTranslate);
    expect(translateBox().style.height).toBe("100px");
});

it("resizes the main composer when a failed send is restored without new input", async () => {
    stubTextareaLayout();
    const ui = await mountComposer();
    const multiMain = "first line\nsecond line\nthird line";
    let refuse!: (error: Error) => void;
    io.createJob.mockImplementationOnce(
        () =>
            new Promise((_, reject) => {
                refuse = reject;
            }),
    );

    ui.type(multiMain);
    expect(ui.input().style.height).toBe("100px");
    ui.click(ui.target.querySelector(".button-icon-send"));
    await until(() => io.createJob.mock.calls.length === 1);
    await tick();
    flushSync();
    expect(ui.input().value).toBe("");
    expect(ui.input().style.height).toBe("44px");

    refuse(new Error("network down"));
    await until(() => ui.input().value === multiMain);
    await tick();
    flushSync();
    expect(ui.input().style.height).toBe("100px");
});

it("re-measures wrapped composer text when the textarea width changes", async () => {
    let width = 600;
    let charsPerLine = 30;
    const { scrollHeight } = stubTextareaLayout(() => charsPerLine);
    const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth")!.get!;
    const clientWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
        this: HTMLElement,
    ) {
        if (this instanceof HTMLTextAreaElement) return width;
        return originalClientWidth.call(this);
    });
    onTestFinished(() => clientWidth.mockRestore());

    const observers: { target: Element; callback: ResizeObserverCallback }[] = [];
    vi.stubGlobal(
        "ResizeObserver",
        class {
            callback: ResizeObserverCallback;
            constructor(callback: ResizeObserverCallback) {
                this.callback = callback;
            }
            observe(target: Element) {
                observers.push({ target, callback: this.callback });
            }
            unobserve() {}
            disconnect() {}
        },
    );
    onTestFinished(() => {
        vi.unstubAllGlobals();
    });

    const ui = await mountComposer();
    ui.type("a".repeat(25));
    await tick();
    flushSync();
    expect(ui.input().style.height).toBe("44px");

    width = 300;
    charsPerLine = 10;
    for (const entry of observers) {
        if (entry.target === ui.input()) entry.callback([], {} as ResizeObserver);
    }
    flushSync();
    expect(ui.input().style.height).toBe("100px");

    // A height-only ResizeObserver notification (unchanged width) must not re-measure or loop.
    scrollHeight.mockClear();
    for (const entry of observers) {
        if (entry.target === ui.input()) entry.callback([], {} as ResizeObserver);
    }
    expect(scrollHeight).not.toHaveBeenCalled();
});

// With one line of text the block of the message box is 60 px high, and 24 px of chips stand over that.
it.each([
    ["bottom-center", 84, 0],
    ["bottom-center", 224, 140],
    ["bottom-right", 224, 140],
    ["bottom-left", 224, 140],
    ["floating-circle", 224, 140],
    // In the middle of what the box leaves free.
    ["right-center", 224, 70],
])("keeps the %s button to a new message above a fixed message box that is %i px high", async (style, height, lift) => {
    const offsetHeight = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
        this: HTMLElement,
    ) {
        return this.querySelector(".text-input-area") ? height : 24;
    });
    onTestFinished(() => offsetHeight.mockRestore());
    const ui = await mountComposer();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    settings.ui.newMessageButtonStyle = style;
    transcript.setNewMessage!(true);
    const button = () => {
        flushSync();
        return ui.target.querySelector<HTMLElement>("button.absolute.bg-blue-500");
    };
    const lifted = () => {
        const { marginTop, marginBottom } = button()!.style;
        return Number.parseFloat(marginBottom || "0") - Number.parseFloat(marginTop || "0");
    };
    // A message box that scrolls away with the transcript leaves the button where it is.
    expect(lifted()).toBe(0);
    settings.ui.fixedChatTextarea = true;
    expect(lifted()).toBe(lift);
    // The chat menu opens in the same place.
    ui.menu();
    expect(button()).toBeNull();
});
