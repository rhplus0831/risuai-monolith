import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    callback,
    cancel,
    channel,
    deferred,
    hooks,
    notice,
    pump,
    question,
    remoteHost,
    send,
    setupJobChannelTests,
    stores,
    tx,
} from "./tests/jobChannelHarness";

const mocks = await vi.hoisted(async () => {
    const { createJobChannelMocks } = await import("./tests/jobChannelMocks");
    return createJobChannelMocks(vi);
});
const { deps } = mocks;

vi.mock("../storage/resourceSync.svelte", mocks.resourceSync);
vi.mock("../storage/chatStore.svelte", mocks.chatStore);
vi.mock("../stores.svelte", mocks.stores);
vi.mock("../storage/serverAuth", mocks.serverAuth);
vi.mock("../storage/resourceClient", mocks.resourceClient);
vi.mock("../plugins/apiV3/pluginContext", mocks.pluginContext);
vi.mock("../process/mcp/pluginmcp", mocks.pluginMcp);
vi.mock("../plugins/plugins.svelte", mocks.plugins);
vi.mock("../util", mocks.util);
vi.mock("../storage/database.svelte", mocks.database);
vi.mock("../process/tts", mocks.tts);
vi.mock("./pushNotifications", mocks.pushNotifications);
vi.mock("../translator/storedTranslation.svelte", mocks.storedTranslation);
vi.mock("../process/stableDiff", mocks.stableDiff);
vi.mock("../process/files/inlays", mocks.inlays);
vi.mock("../model/modellist", mocks.modelList);

setupJobChannelTests(deps);

const alert = () => get(stores.alertStore);
/** The user answers the shown dialog the way `AlertComp` does. */
const userAnswers = (msg: string) => stores.alertStore.answer(msg);

describe("notices and questions", () => {
    it("applies display notices for viewers and refuses their callbacks without running a hook", async () => {
        const viewer = { ...tx, viewing: () => true };
        const listener = vi.fn();
        hooks.chatOutput.add(listener);
        vi.spyOn(console, "warn").mockImplementation(() => {});
        send(notice("reloadDisplay"), "J", viewer);
        await pump();
        expect(get(stores.ReloadGUIPointer)).toBe(1);
        send(notice("updateGUI"), "J", viewer);
        await pump();
        expect(get(stores.ReloadGUIPointer)).toBe(2);
        send(callback("viewer-output", "chatOutput", { messageId: "m2", speakerId: "c" }), "J", viewer);
        await pump();
        expect(tx.answers).toEqual([
            expect.objectContaining({ type: "answer", id: "viewer-output", outcome: "failed", failure: "protocol" }),
        ]);
        expect(listener).not.toHaveBeenCalled();
        expect(deps.contexts).toEqual([]);
    });

    it("localizes candidate notices in Korean and keeps the server message for unknown codes", async () => {
        const locale = await import("../../lang");
        await locale.changeLanguage("ko");
        try {
            for (const [code, expected] of [
                ["rerollCandidateDropped", "메시지의 저장 한도를 지키기 위해 오래된 응답 후보를 삭제했습니다."],
                ["rerollCandidateTooLarge", "이 응답은 너무 커서 후보로 저장할 수 없습니다."],
                [
                    "scriptstateCheckpointSkipped",
                    "채팅 변수가 너무 커서 체크포인트를 저장할 수 없습니다. 이번 리롤에서는 변수를 복원하지 않습니다.",
                ],
            ]) {
                send(notice("alertToast", { code, message: "English fallback" }));
                expect(alert()).toMatchObject({ type: "toast", msg: expected });
                send(notice("alertClear"));
            }
            send(notice("alertToast", { code: "futureCode", message: "Future server message" }));
            expect(alert()).toMatchObject({ type: "toast", msg: "Future server message" });
        } finally {
            await locale.changeLanguage("en");
        }
    });

    it("drops an ended job's queued statuses, keeps its modal notices, and clears only the status it still owns", async () => {
        // Watch every published value: a stale toast that was immediately cleared must still fail.
        const seen: string[] = [];
        const unsubscribe = stores.alertStore.subscribe((value) => seen.push(value.msg));
        try {
            for (const blocker of ["question", "modal"] as const) {
                if (blocker === "question") {
                    send(question("blocker"), "blocker-job");
                } else {
                    send(notice("alertNormal", { message: "blocker modal" }), "blocker-job");
                }
                for (const kind of ["alertNormal", "alertError", "alertMd"] as const) {
                    send(notice(kind, { message: `kept ${kind}` }), "ended");
                }
                for (const kind of ["alertWait", "alertToast", "alertClear"] as const) {
                    send(notice(kind, { message: `stale ${kind}` }), "ended");
                }
                channel.endJobChannel("ended");
                userAnswers("yes");
                await pump();
                for (const [kind, type] of [
                    ["alertNormal", "normal"],
                    ["alertError", "error"],
                    ["alertMd", "markdown"],
                ]) {
                    expect(alert()).toMatchObject({ type, msg: `kept ${kind}` });
                    if (kind === "alertMd") {
                        // Installed after the last modal: a stale queued clear must not remove it.
                        stores.alertStore.set({ type: "wait", msg: "newer local status" });
                    }
                    userAnswers("");
                    await pump();
                }
                expect(alert()).toEqual({ type: "wait", msg: "newer local status" });
                expect(seen).not.toContain("stale alertWait");
                expect(seen).not.toContain("stale alertToast");
                channel.endJobChannel("blocker-job");
            }

            for (const [kind, type] of [
                ["alertWait", "wait"],
                ["alertToast", "toast"],
            ] as const) {
                send(notice(kind, { message: "owned status" }), "owner");
                expect(alert()).toEqual({ type, msg: "owned status" });
                channel.endJobChannel("owner");
                expect(alert().type).toBe("none");
            }
            // Equal text and type still belong to different writers.
            send(notice("alertWait", { message: "same status" }), "old");
            send(notice("alertWait", { message: "same status" }), "new");
            channel.endJobChannel("old");
            expect(alert()).toEqual({ type: "wait", msg: "same status" });
            channel.endJobChannel("new");
            expect(alert().type).toBe("none");
        } finally {
            unsubscribe();
        }
    });

    it("shows a question, answers it with the alert's raw value, and holds a toast, a modal notice, and the next question behind it", async () => {
        send(question("q1"));
        expect(alert()).toMatchObject({ type: "ask", msg: "q q1" });
        send(notice("alertToast", { message: "toast" }));
        send(notice("alertNormal", { message: "modal" }));
        send(question("q2", "alertInput", { message: "name?", defaultValue: "d" }));
        await pump();
        // Nothing replaced the question in the shared store.
        expect(alert()).toMatchObject({ type: "ask", msg: "q q1" });
        expect(tx.answers).toEqual([]);
        userAnswers("yes");
        await pump();
        expect(tx.answers).toEqual([{ type: "answer", id: "q1", outcome: "answered", value: true }]);
        // The toast is not awaited; the modal notice is, then the next question.
        expect(alert()).toMatchObject({ type: "normal", msg: "modal" });
        userAnswers("");
        await pump();
        expect(alert()).toMatchObject({ type: "input", msg: "name?", defaultValue: "d" });
        userAnswers("typed");
        await pump();
        expect(tx.answers[1]).toEqual({ type: "answer", id: "q2", outcome: "answered", value: "typed" });
        // The other kinds: a selection's index, a refusal, a character, a module (its own poller).
        send(question("q3", "alertSelect", { options: ["x", "y"], display: "pick" }));
        expect(alert()).toMatchObject({ type: "select", msg: "__DISPLAY__pick||x||y" });
        userAnswers("1");
        await pump();
        send(question("q4", "alertConfirm", { message: "sure?" }));
        userAnswers("no");
        await pump();
        send(question("q5", "alertSelectChar", {}));
        expect(alert().type).toBe("selectChar");
        userAnswers("chaId-1");
        await pump();
        send(question("q6", "alertModuleSelect", {}));
        expect(alert().type).toBe("selectModule");
        userAnswers("module-1");
        await pump(50);
        expect(tx.answers.slice(2).map((answer) => [answer.id, (answer as { value: unknown }).value])).toEqual([
            ["q3", "1"],
            ["q4", false],
            ["q5", "chaId-1"],
            ["q6", "module-1"],
        ]);
    });

    it("shows the memoryTrim question as a localized selection and answers only a button's choice", async () => {
        // The mocked `language` is the dispatcher's own instance: the strings it shows.
        const { language } = await import("../../lang");
        Object.assign(language, {
            memoryTrimWarning: "memory is off",
            memoryTrimEnable: "turn on",
            memoryTrimOnce: "once",
            memoryTrimIgnore: "ignore",
        });
        send(question("q1", "memoryTrim", {}));
        expect(alert()).toMatchObject({ type: "select", msg: "__DISPLAY__memory is off||turn on||once||ignore" });
        userAnswers("0");
        await pump();
        send(question("q2", "memoryTrim", {}));
        userAnswers("1");
        await pump();
        send(question("q3", "memoryTrim", {}));
        userAnswers("2");
        await pump();
        // Not a button: a closed alert, an index out of range, a choice name typed in.
        send(question("q4", "memoryTrim", {}));
        userAnswers("");
        await pump();
        send(question("q5", "memoryTrim", {}));
        userAnswers("3");
        await pump();
        send(question("q6", "memoryTrim", {}));
        userAnswers("memory");
        await pump();
        expect(tx.answers).toEqual([
            { type: "answer", id: "q1", outcome: "answered", value: "memory" },
            { type: "answer", id: "q2", outcome: "answered", value: "once" },
            { type: "answer", id: "q3", outcome: "answered", value: "ignore" },
            { type: "answer", id: "q4", outcome: "answered", value: null },
            { type: "answer", id: "q5", outcome: "answered", value: null },
            { type: "answer", id: "q6", outcome: "answered", value: null },
        ]);
    });

    it("shows the memoryGap question with its counts and the last task error, answers only a button's choice, and keeps a pipe in the error text off the button separator", async () => {
        const { language } = await import("../../lang");
        Object.assign(language, {
            hypaV3Progress: {
                gapQuestion: (tokens: number, calls: number) => `gap ${tokens} tokens, ${calls} calls.`,
                gapLastError: (error: string) => `last error: ${error}`,
                gapGenerate: "now",
                gapContinue: "later",
            },
        });
        send(question("q1", "memoryGap", { gapTokens: 1200, plannedCalls: 3 }));
        expect(alert()).toMatchObject({ type: "select", msg: "__DISPLAY__gap 1200 tokens, 3 calls.||now||later" });
        userAnswers("0");
        await pump();
        send(question("q2", "memoryGap", { gapTokens: 1200, plannedCalls: 3, lastTaskError: "" }));
        expect(alert().msg).toBe("__DISPLAY__gap 1200 tokens, 3 calls.||now||later");
        userAnswers("1");
        await pump();
        // Not a button: a closed alert, an index out of range, a choice name typed in.
        send(question("q3", "memoryGap", { gapTokens: 1, plannedCalls: 1 }));
        userAnswers("");
        await pump();
        send(question("q4", "memoryGap", { gapTokens: 1, plannedCalls: 1 }));
        userAnswers("2");
        await pump();
        send(question("q5", "memoryGap", { gapTokens: 1, plannedCalls: 1 }));
        userAnswers("generate");
        await pump();
        // The dialog splits the whole text on `||`: the error's pipes (a run and a trailing one) are
        // shown as broken bars, so the two buttons keep their indices.
        send(question("q6", "memoryGap", { gapTokens: 50, plannedCalls: 2, lastTaskError: "a||b|||c|" }));
        expect(alert().msg).toBe("__DISPLAY__gap 50 tokens, 2 calls. last error: a¦¦b¦¦¦c¦||now||later");
        expect(alert().msg.substring(11).split("||")).toHaveLength(3);
        userAnswers("1");
        await pump();
        expect(tx.answers).toEqual([
            { type: "answer", id: "q1", outcome: "answered", value: "generate" },
            { type: "answer", id: "q2", outcome: "answered", value: "continue" },
            { type: "answer", id: "q3", outcome: "answered", value: null },
            { type: "answer", id: "q4", outcome: "answered", value: null },
            { type: "answer", id: "q5", outcome: "answered", value: null },
            { type: "answer", id: "q6", outcome: "answered", value: "continue" },
        ]);
    });

    it("shows a toast at once while idle, awaits a modal notice before a later question, and applies the other effects directly", async () => {
        send(notice("alertToast", { message: "now" }));
        expect(alert()).toMatchObject({ type: "toast", msg: "now" });
        send(notice("alertWait", { message: "working" }));
        expect(alert()).toMatchObject({ type: "wait", msg: "working" });
        send(notice("alertClear"));
        expect(alert().type).toBe("none");
        send(notice("alertError", { message: "oops" }));
        send(question("q1"));
        expect(alert()).toMatchObject({ type: "error", msg: "oops" });
        await pump();
        expect(alert().type).toBe("error");
        userAnswers("");
        await pump();
        expect(alert()).toMatchObject({ type: "ask", msg: "q q1" });
        send(cancel("q1"));

        send(notice("reloadDisplay"));
        send(notice("updateGUI"));
        expect(get(stores.ReloadGUIPointer)).toBe(2);
        // A chat reload names the message; only the chat the screen shows is bumped.
        send(notice("reloadChat", { chaId: "c", chatId: "k", messageId: "m2" }));
        send(notice("reloadChat", { chaId: "c", chatId: "other", messageId: "m2" }));
        send(notice("reloadChat", { chaId: "c", chatId: "k", messageId: "gone" }));
        expect(get(stores.ReloadChatPointer)).toEqual({ "m:m2": 1 });
        send(notice("emotion", { chaId: "c", name: "joy", image: "img" }));
        expect(get(stores.CharEmotion).c).toEqual([["joy", "img", expect.any(Number)]]);
        send(notice("progress", { open: true, miniMsg: "a", msg: "b", subMsg: "c" }));
        expect(get(stores.hypaV3ProgressStore)).toEqual({ open: true, miniMsg: "a", msg: "b", subMsg: "c" });
        send(notice("tts", { chaId: "c", text: "hello" }));
        send(notice("tts", { chaId: "nope", text: "hello" }));
        await pump();
        expect(deps.sayTTS).toHaveBeenCalledTimes(1);
        expect(deps.sayTTS.mock.calls[0][1]).toBe("hello");
    });

    it("host mode skips speech and completion notifications while still applying display notices", async () => {
        const { settings } = await import("../storage/settingsViews.svelte");
        settings.ui.notification = true;
        const completion = {
            chaId: "c",
            chatId: "k",
            title: "Risuai",
            body: "Ann's message has been processed.",
            url: "/chat/c/k",
            tag: "risuai-chat-completion",
        };
        remoteHost.hostMode.set(true);
        send(notice("tts", { chaId: "c", text: "hello" }));
        send(notice("notification", completion));
        send(notice("reloadDisplay"));
        await vi.dynamicImportSettled();
        await pump();
        expect(deps.sayTTS).not.toHaveBeenCalled();
        expect(deps.showCompletion).not.toHaveBeenCalled();
        expect(get(stores.ReloadGUIPointer)).toBe(1);

        remoteHost.hostMode.set(false);
        send(notice("tts", { chaId: "c", text: "hello" }));
        send(notice("notification", completion));
        await vi.dynamicImportSettled();
        await pump();
        expect(deps.sayTTS).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chaId: "c" }), "hello");
        expect(deps.showCompletion).toHaveBeenCalledExactlyOnceWith(completion);
    });

    it("a notification notice shows the server's completion text through pushNotifications while the setting is on, and nothing asks for the permission here", async () => {
        const { settings } = await import("../storage/settingsViews.svelte");
        const payload = {
            chaId: "c",
            chatId: "k",
            title: "Risuai",
            body: "Ann's message has been processed.",
            url: "/chat/c/k",
            tag: "risuai-chat-completion",
        };
        settings.ui.notification = false;
        send(notice("notification", payload));
        await pump();
        expect(deps.showCompletion).not.toHaveBeenCalled();
        settings.ui.notification = true;
        send(notice("notification", payload));
        await pump();
        expect(deps.showCompletion).toHaveBeenCalledTimes(1);
        expect(deps.showCompletion).toHaveBeenCalledWith(payload);
        expect(typeof Notification).toBe("undefined");
    });

    it("a translating notice starts following the named messages, with a reporter whose failures queue behind a question like an alertError notice; a malformed payload is dropped", async () => {
        send(notice("translating", { chaId: "c", chatId: "k", messageIds: ["m1", "m2"] }));
        await pump();
        expect(deps.followTranslations).toHaveBeenCalledTimes(1);
        const [ref, ids, follow] = deps.followTranslations.mock.calls[0];
        expect(ref).toEqual({ chaId: "c", chatId: "k" });
        expect(ids).toEqual(["m1", "m2"]);
        // The next send asks a question; the translation fails meanwhile: the question stays, and the
        // failure shows after its answer, which is the user's.
        send(question("q1", "alertConfirm", { message: "sure?" }), "J2");
        expect(alert()).toMatchObject({ type: "ask", msg: "sure?" });
        follow.report("translation broke");
        await pump();
        expect(alert()).toMatchObject({ type: "ask", msg: "sure?" });
        expect(tx.answers).toEqual([]);
        userAnswers("yes");
        await pump();
        expect(tx.answers).toEqual([{ type: "answer", id: "q1", outcome: "answered", value: true }]);
        expect(alert()).toMatchObject({ type: "error", msg: "translation broke" });
        userAnswers("");
        await pump();
        expect(alert().type).toBe("none");
        // Idle: the report shows at once, as a modal notice does.
        follow.report("again");
        await pump();
        expect(alert()).toMatchObject({ type: "error", msg: "again" });
        userAnswers("");
        await pump();

        for (const payload of [
            { chaId: "c", chatId: "k", messageIds: ["m1", 2] },
            { chaId: 1, chatId: "k", messageIds: ["m1"] },
            { chaId: "c", chatId: "k", messageIds: "m1" },
            { chaId: "c", messageIds: ["m1"] },
        ]) {
            send(notice("translating", payload));
        }
        await pump();
        expect(deps.followTranslations).toHaveBeenCalledTimes(1);
    });

    it("drops a cancelled queued question, removes only the dialog the showing one owns, releases the queue, and never sends its late result", async () => {
        send(question("q1"));
        send(question("q2"));
        send(cancel("q2"));
        send(cancel("q1"));
        expect(alert().type).toBe("none");
        await pump();
        expect(tx.answers).toEqual([]);
        // A local status set while the question shows does not replace it; the cancel removes the
        // question's own dialog, and the status set after it shows then.
        send(question("q3"));
        expect(alert()).toMatchObject({ type: "ask", msg: "q q3" });
        stores.alertStore.set({ type: "wait", msg: "local" });
        expect(alert()).toMatchObject({ type: "ask", msg: "q q3" });
        send(cancel("q3"));
        await pump();
        expect(alert()).toMatchObject({ type: "wait", msg: "local" });
        send(question("q4"));
        await pump();
        expect(alert()).toMatchObject({ type: "ask", msg: "q q4" });
        // q3's dialog closed with "" when cancelled and its result was dropped; only q4 is answered.
        userAnswers("yes");
        await pump();
        expect(tx.answers).toEqual([{ type: "answer", id: "q4", outcome: "answered", value: true }]);
        // A cancelled question delivered again stays dropped; an answered one is answered from the cache.
        send(question("q3", "alertConfirm", { message: "q q3" }, { replay: true }));
        send(question("q4", "alertConfirm", { message: "q q4" }, { replay: true }));
        expect(alert().type).toBe("none");
        expect(tx.answers).toHaveLength(2);
        expect(tx.answers[1].id).toBe("q4");
        // A replay this page never saw is presented; a duplicate while it waits is not shown twice.
        send(question("q5", "alertConfirm", { message: "q q5" }, { replay: true }));
        send(question("q5", "alertConfirm", { message: "q q5" }, { replay: true }));
        expect(alert()).toMatchObject({ type: "ask", msg: "q q5" });
        userAnswers("no");
        await pump();
        expect(tx.answers.map((answer) => answer.id)).toEqual(["q4", "q4", "q5"]);
    });

    it("closes the showing question and drops the queued ones of a job that ended, keeping another job's", async () => {
        send(question("q1"));
        send(question("q2"));
        send(question("k1", "alertConfirm", { message: "other job" }), "K");
        channel.endJobChannel("J");
        expect(alert().type).toBe("none");
        await pump();
        expect(alert()).toMatchObject({ type: "ask", msg: "other job" });
        userAnswers("yes");
        await pump();
        expect(tx.answers).toEqual([{ type: "answer", id: "k1", outcome: "answered", value: true }]);
        // The ended job's question delivered again (its cancel was lost) is not reopened.
        send(question("q1"));
        expect(alert().type).toBe("none");
    });

    it("a local alert shown during a job question does not replace it, and a job's dialog waits behind local ones", async () => {
        send(question("q1"));
        expect(alert()).toMatchObject({ type: "ask", msg: "q q1" });
        // A local dialog and a local status while the question shows: the question stays.
        const local = stores.alertStore.open({ type: "normal", msg: "local notice" });
        stores.alertStore.set({ type: "wait", msg: "local wait" });
        await pump();
        expect(alert()).toMatchObject({ type: "ask", msg: "q q1" });
        expect(tx.answers).toEqual([]);
        userAnswers("yes");
        await pump();
        expect(tx.answers).toEqual([{ type: "answer", id: "q1", outcome: "answered", value: true }]);
        // The local dialog follows; a question asked meanwhile waits behind it, and a status set
        // after that question shows once every dialog closed.
        expect(alert()).toMatchObject({ type: "normal", msg: "local notice" });
        send(question("q2"));
        stores.alertStore.set({ type: "toast", msg: "copied" });
        await pump();
        expect(alert()).toMatchObject({ type: "normal", msg: "local notice" });
        userAnswers("");
        await expect(local.closed).resolves.toBe("");
        await pump();
        expect(alert()).toMatchObject({ type: "ask", msg: "q q2" });
        userAnswers("no");
        await pump();
        expect(tx.answers[1]).toEqual({ type: "answer", id: "q2", outcome: "answered", value: false });
        expect(alert()).toEqual({ type: "toast", msg: "copied" });
    });

    it("a cancelled question whose dialog waits behind a local one resolves nothing and leaves no waiter; the job's end does the same", async () => {
        const local = stores.alertStore.open({ type: "normal", msg: "local notice" });
        send(question("q1"));
        send(question("q2"));
        expect(alert()).toMatchObject({ type: "normal", msg: "local notice" });
        send(cancel("q1"));
        await pump();
        // The queue moved on to q2 (queued behind the local dialog too); q1's dialog is gone.
        expect(alert()).toMatchObject({ type: "normal", msg: "local notice" });
        expect(tx.answers).toEqual([]);
        channel.endJobChannel("J");
        await pump();
        expect(tx.answers).toEqual([]);
        userAnswers("");
        await expect(local.closed).resolves.toBe("");
        await pump();
        // Nothing of the ended job shows, and nothing waits: the queue is idle.
        expect(alert()).toEqual({ type: "none", msg: "" });
        expect(stores.alertStore.hasDialogs()).toBe(false);
        let idle = false;
        void stores.alertStore.idle().then(() => {
            idle = true;
        });
        await pump();
        expect(idle).toBe(true);
        // A later job's question shows: the UI queue was released.
        send(question("k1", "alertConfirm", { message: "later" }), "K");
        await pump();
        expect(alert()).toMatchObject({ type: "ask", msg: "later" });
        userAnswers("yes");
        await pump();
        expect(tx.answers).toEqual([{ type: "answer", id: "k1", outcome: "answered", value: true }]);
    });

    it("keeps the remembered requests bounded: the oldest cancelled ones are forgotten, the recent ones stay suppressed", async () => {
        for (let index = 0; index < 505; index += 1) {
            send(question(`c${index}`));
            send(cancel(`c${index}`));
        }
        channel.endJobChannel("J");
        await pump();
        expect(alert().type).toBe("none");
        send(question("c5"));
        await pump();
        expect(alert().type).toBe("none");
        send(question("c4"));
        await pump();
        expect(alert()).toMatchObject({ type: "ask", msg: "q c4" });
    });
});

describe("the HypaV3 progress overlay", () => {
    // The overlay is owned by the job whose `progress` notice opened it. Another job's closing notice
    // does not close it; the owner's does, and so does the owner's end (an abort closes the channel
    // before the server's closing notice can arrive). A job that ends while another owns the overlay
    // leaves it open.
    const progress = (open: boolean, msg: string) => notice("progress", { open, miniMsg: "", msg, subMsg: "" });
    const overlay = () => get(stores.hypaV3ProgressStore);
    const closed = { open: false, miniMsg: "", msg: "", subMsg: "" };

    it("ignores another job's closing notice while the opening job's overlay shows, and closes on the owner's", () => {
        send(progress(true, "A works"), "A");
        send(progress(true, "B works"), "B");
        expect(overlay()).toMatchObject({ open: true, msg: "B works" });
        send(progress(false, "A done"), "A");
        expect(overlay()).toMatchObject({ open: true, msg: "B works" });
        send(progress(false, ""), "B");
        expect(overlay()).toEqual(closed);
        // Nothing owns it now: a closing notice of any job applies, an opening one takes it.
        send(progress(false, "late"), "A");
        expect(overlay()).toMatchObject({ open: false, msg: "late" });
        send(progress(true, "A again"), "A");
        expect(overlay()).toMatchObject({ open: true, msg: "A again" });
    });

    it("closes the overlay when the owning job ends without a closing notice, and keeps it when another job ends", () => {
        send(progress(true, "A works"), "A");
        send(progress(true, "B works"), "B");
        channel.endJobChannel("A");
        expect(overlay()).toMatchObject({ open: true, msg: "B works" });
        channel.endJobChannel("B");
        expect(overlay()).toEqual(closed);
        // A preview job owns it the same way.
        send(progress(true, "preview works"), "P");
        channel.endJobChannel("P");
        expect(overlay()).toEqual(closed);
        // The ended owner's late closing notice changes nothing.
        send(progress(true, "C works"), "C");
        send(progress(false, ""), "B");
        expect(overlay()).toMatchObject({ open: true, msg: "C works" });
    });

    it("remembers a legacy value with the job that wrote it, and drops that memory only at the job's end", () => {
        send(progress(true, "A works"), "A");
        expect(overlay()).toMatchObject({ open: true, msg: "A works" });
        const legacy = get(stores.memoryProgressStore).legacy;
        expect(legacy?.jobId).toBe("A");
        // The exact object the legacy store holds: `legacyProgressShown` compares identities.
        expect(legacy?.value).toBe(overlay());
        send(progress(true, "B works"), "B");
        expect(get(stores.memoryProgressStore).legacy).toEqual({ value: overlay(), jobId: "B" });
        channel.endJobChannel("A");
        expect(get(stores.memoryProgressStore).legacy?.jobId).toBe("B");
        channel.endJobChannel("B");
        expect(get(stores.memoryProgressStore).legacy).toBeNull();
        expect(overlay()).toEqual(closed);
    });
});

describe("the memory progress map", () => {
    // One entry per job, from its `memoryProgress` notices: a newer run replaces the job's entry (and
    // moves it last), the same run keeps its stop state, a closing notice removes only its own run,
    // and the job's end removes its entry and chat; another job's notices never touch it.
    const chatRef = (chatId: string) => ({ chaId: "c", chatId });
    const memory = (payload: unknown) => notice("memoryProgress", payload);
    const open = (runId: string, chatId: string, extra: Record<string, unknown> = {}) =>
        memory({ chatRef: chatRef(chatId), runId, open: true, phase: "blocking", reason: null, ...extra });
    const close = (runId: string, chatId = "k") => memory({ chatRef: chatRef(chatId), runId, open: false });
    const state = () => get(stores.memoryProgressStore);
    const setStop = (jobId: string, stop: "idle" | "pending" | "requested" | "unavailable") =>
        stores.memoryProgressStore.update((held) => ({
            ...held,
            runs: { ...held.runs, [jobId]: { ...held.runs[jobId], stop } },
        }));

    it("keeps one entry per job, newest run last; another job's entry and end leave the first's alone", () => {
        send(open("r1", "k"), "A");
        expect(state().runs).toEqual({
            A: {
                chatRef: chatRef("k"),
                runId: "r1",
                open: true,
                phase: "blocking",
                reason: null,
                jobId: "A",
                stop: "idle",
            },
        });
        expect(state().chats).toEqual({ A: chatRef("k") });
        send(open("r2", "n", { phase: "initial", reason: "gap", done: 1, total: 3 }), "B");
        expect(Object.keys(state().runs)).toEqual(["A", "B"]);
        expect(state().runs.B).toMatchObject({ runId: "r2", phase: "initial", reason: "gap", done: 1, total: 3 });
        expect(state().runs.A).toMatchObject({ runId: "r1" });
        expect(state().runs.A).not.toHaveProperty("done");
        // A same-run update replaces the job's entry (so it is the newest) and keeps its stop state.
        setStop("A", "requested");
        send(open("r1", "k", { done: 2, total: 5 }), "A");
        expect(Object.keys(state().runs)).toEqual(["B", "A"]);
        expect(state().runs.A).toMatchObject({ runId: "r1", done: 2, total: 5, stop: "requested" });
        // A new run of the job starts idle.
        send(open("r9", "k"), "A");
        expect(state().runs.A).toMatchObject({ runId: "r9", stop: "idle" });
        channel.endJobChannel("B");
        expect(Object.keys(state().runs)).toEqual(["A"]);
        expect(state().chats).toEqual({ A: chatRef("k") });
        expect(state().runs.A).toMatchObject({ runId: "r9" });
        channel.endJobChannel("A");
        expect(state()).toEqual({ runs: {}, chats: {}, legacy: null });
    });

    it("a closing notice removes only its own run; the job's chat stays known after the close, until its end", () => {
        send(open("r1", "k"), "A");
        send(open("r2", "k"), "A");
        // A stale close of the replaced run.
        send(close("r1"), "A");
        expect(state().runs.A).toMatchObject({ runId: "r2" });
        send(close("r2"), "A");
        expect(state().runs).toEqual({});
        expect(state().chats).toEqual({ A: chatRef("k") });
        // A close for a job without an entry records its chat and removes nothing.
        send(open("r3", "n"), "B");
        send(close("r7", "k"), "Z");
        expect(Object.keys(state().runs)).toEqual(["B"]);
        expect(state().chats).toEqual({ A: chatRef("k"), B: chatRef("n"), Z: chatRef("k") });
        channel.endJobChannel("A");
        expect(state().chats).toEqual({ B: chatRef("n"), Z: chatRef("k") });
    });

    it("drops a malformed notice, and shows counts only as two finite numbers, a known reason, and a string text", () => {
        for (const payload of [
            null,
            "open",
            { chatRef: chatRef("k"), open: true, phase: "blocking", reason: null },
            { chatRef: { chaId: "c" }, runId: "r1", open: true, phase: "blocking", reason: null },
            { chatRef: "c/k", runId: "r1", open: true, phase: "blocking", reason: null },
            { chatRef: chatRef("k"), runId: "r1", open: "yes", phase: "blocking", reason: null },
            { chatRef: chatRef("k"), runId: "r1", open: true, phase: "summary", reason: null },
            { chatRef: chatRef("k"), runId: 7, open: true, phase: "blocking", reason: null },
        ]) {
            send(memory(payload), "A");
        }
        expect(state()).toEqual({ runs: {}, chats: {}, legacy: null });
        send(open("r1", "k", { done: "3", total: 4, reason: "weird", text: 5 }), "A");
        expect(state().runs.A).toEqual({
            chatRef: chatRef("k"),
            runId: "r1",
            open: true,
            phase: "blocking",
            reason: null,
            jobId: "A",
            stop: "idle",
        });
        send(open("r1", "k", { done: 2, total: NaN }), "A");
        expect(state().runs.A).not.toHaveProperty("done");
        send(open("r1", "k", { phase: "selection", done: 0, total: 4, reason: "pluginModel", text: "queue 1/4" }), "A");
        expect(state().runs.A).toMatchObject({
            phase: "selection",
            done: 0,
            total: 4,
            reason: "pluginModel",
            text: "queue 1/4",
        });
    });
});

describe("the memory stop request", () => {
    // "Stop here and continue" for an initial run: one `POST /api/generations/:id/memory-stop` for the
    // captured job and run while it is the job's entry; the entry's stop state follows the request.
    const chatRef = { chaId: "c", chatId: "k" };
    const initial = (runId: string, jobId = "A") =>
        send(
            notice("memoryProgress", {
                chatRef,
                runId,
                open: true,
                phase: "initial",
                reason: "gap",
                done: 1,
                total: 4,
            }),
            jobId,
        );
    const state = () => get(stores.memoryProgressStore);
    const stopOf = (jobId = "A") => state().runs[jobId]?.stop;
    const answer = (status: number, body: string) =>
        new Response(body, { status, headers: { "content-type": "application/json" } });
    let generationClientId: () => string;

    beforeEach(async () => {
        const { language } = await import("../../lang");
        Object.assign(language, { hypaV3Progress: { stopFailed: (error: string) => `stop failed: ${error}` } });
        generationClientId = (await import("./generationJobs")).generationClientId;
    });

    it("posts once for the captured run and marks it requested; a second call while pending, a non-initial run, and an unknown run post nothing", async () => {
        initial("r1", "job/1");
        const response = deferred<Response>();
        deps.authFetch.mockReturnValue(response.promise);
        const first = channel.stopMemoryRun("job/1", "r1");
        expect(stopOf("job/1")).toBe("pending");
        await channel.stopMemoryRun("job/1", "r1");
        expect(deps.authFetch).toHaveBeenCalledTimes(1);
        expect(deps.authFetch.mock.calls[0][0]).toBe(
            `/api/generations/job%2F1/memory-stop?clientId=${encodeURIComponent(generationClientId())}`,
        );
        expect(deps.authFetch.mock.calls[0][1]).toEqual({
            method: "POST",
            cache: "no-store",
            headers: { "content-type": "application/json", "x-resource-epoch": "epoch-1" },
            body: JSON.stringify({ runId: "r1" }),
        });
        response.resolve(answer(200, JSON.stringify({ stopped: true })));
        await first;
        expect(stopOf("job/1")).toBe("requested");
        expect(alert().type).toBe("none");
        // The same run's next notice keeps the state; a further call posts nothing.
        initial("r1", "job/1");
        expect(stopOf("job/1")).toBe("requested");
        await channel.stopMemoryRun("job/1", "r1");
        // Only an initial run takes the control; a run that is not the job's entry is not asked for.
        send(notice("memoryProgress", { chatRef, runId: "r2", open: true, phase: "blocking", reason: null }), "B");
        await channel.stopMemoryRun("B", "r2");
        await channel.stopMemoryRun("job/1", "r0");
        await channel.stopMemoryRun("nobody", "r1");
        expect(deps.authFetch).toHaveBeenCalledTimes(1);
        expect(stopOf("B")).toBe("idle");
    });

    it("a 409 for an ended, absent, or replaced run and a 412 make the control unavailable without an alert; the 412 reports the epoch", async () => {
        for (const [index, error] of ["jobEnded", "noMemoryRun", "otherMemoryRun"].entries()) {
            const runId = `r${index}`;
            initial(runId);
            deps.authFetch.mockResolvedValueOnce(answer(409, JSON.stringify({ error })));
            await channel.stopMemoryRun("A", runId);
            expect(stopOf()).toBe("unavailable");
            // The same run's notices keep it unavailable; a further call posts nothing.
            initial(runId);
            await channel.stopMemoryRun("A", runId);
            expect(stopOf()).toBe("unavailable");
        }
        expect(deps.authFetch).toHaveBeenCalledTimes(3);
        initial("r4");
        expect(stopOf()).toBe("idle");
        deps.authFetch.mockResolvedValueOnce(answer(412, JSON.stringify({ error: "EpochMismatch", epoch: "other" })));
        await channel.stopMemoryRun("A", "r4");
        expect(deps.epochMismatch).toHaveBeenCalledWith("other");
        expect(stopOf()).toBe("unavailable");
        expect(alert().type).toBe("none");
    });

    it("another failure re-enables the control with an error alert: the body's error, a status fallback for a null, invalid, or errorless body, a thrown fetch, an unknown 409", async () => {
        initial("r1");
        const failures: [Response | Error, string][] = [
            [answer(500, JSON.stringify({ error: "boom" })), "boom"],
            [answer(500, "null"), "Request failed (500)"],
            [answer(404, "not json"), "Request failed (404)"],
            [answer(400, JSON.stringify({ problem: "x" })), "Request failed (400)"],
            [new Error("offline"), "offline"],
            [answer(409, JSON.stringify({ error: "weird" })), "weird"],
            [answer(412, JSON.stringify({ error: "other" })), "other"],
        ];
        for (const [outcome, text] of failures) {
            if (outcome instanceof Error) {
                deps.authFetch.mockRejectedValueOnce(outcome);
            } else {
                deps.authFetch.mockResolvedValueOnce(outcome);
            }
            await channel.stopMemoryRun("A", "r1");
            expect(stopOf()).toBe("idle");
            expect(alert()).toMatchObject({ type: "error", msg: `stop failed: ${text}` });
            userAnswers("");
            await pump();
        }
        expect(deps.epochMismatch).not.toHaveBeenCalled();
        expect(deps.authFetch).toHaveBeenCalledTimes(failures.length);
    });

    it("a late answer for a run that was replaced, closed, or whose job ended changes nothing and alerts nothing; a late 412 still reports the epoch", async () => {
        // Replaced: the newer run stays idle whatever the answer.
        initial("r1");
        let response = deferred<Response>();
        deps.authFetch.mockReturnValueOnce(response.promise);
        let pending = channel.stopMemoryRun("A", "r1");
        initial("r2");
        expect(stopOf()).toBe("idle");
        response.resolve(answer(200, "{}"));
        await pending;
        expect(stopOf()).toBe("idle");
        response = deferred<Response>();
        deps.authFetch.mockReturnValueOnce(response.promise);
        pending = channel.stopMemoryRun("A", "r2");
        initial("r3");
        response.resolve(answer(500, JSON.stringify({ error: "boom" })));
        await pending;
        expect(stopOf()).toBe("idle");
        expect(alert().type).toBe("none");
        // Closed: the entry is not recreated.
        response = deferred<Response>();
        deps.authFetch.mockReturnValueOnce(response.promise);
        pending = channel.stopMemoryRun("A", "r3");
        send(notice("memoryProgress", { chatRef, runId: "r3", open: false }), "A");
        response.resolve(answer(200, "{}"));
        await pending;
        expect(state().runs).toEqual({});
        // Ended: no alert, no entry; the epoch mismatch is still reported.
        initial("r4");
        response = deferred<Response>();
        deps.authFetch.mockReturnValueOnce(response.promise);
        pending = channel.stopMemoryRun("A", "r4");
        channel.endJobChannel("A");
        response.resolve(answer(412, JSON.stringify({ error: "EpochMismatch", epoch: "other" })));
        await pending;
        expect(state()).toEqual({ runs: {}, chats: {}, legacy: null });
        expect(deps.epochMismatch).toHaveBeenCalledWith("other");
        expect(alert().type).toBe("none");
    });
});
