import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveSendKeyMode, type SendKeyMode } from "../../../shared/database.ts";
import { createInputTranslation, handleComposerKeydown, type InputTranslationField } from "./inputTranslation.svelte";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

function draft(experimental: boolean) {
    const state = {
        text: { main: "Main draft", translation: "번역 초안" },
        files: [] as string[],
        enabled: true,
        chatKey: "character\u0000chat-a",
    };
    const translations: ReturnType<typeof deferred<string>>[] = [];
    const translate = vi.fn((_text: string, _reverse: boolean, _signal: AbortSignal, _failure: { failed: boolean }) => {
        const result = deferred<string>();
        translations.push(result);
        return result.promise;
    });
    const setText = vi.fn((field: InputTranslationField, text: string) => (state.text[field] = text));
    const onSendEnded = vi.fn();
    const runner = createInputTranslation({
        translate,
        onSendEnded,
        isExperimental: () => experimental,
        enabled: () => state.enabled,
        getText: (field) => state.text[field],
        setText,
        getChatKey: () => state.chatKey,
        getSubmission: () => JSON.stringify([state.text, state.files]),
    });
    const finishDebounce = () => vi.advanceTimersByTimeAsync(experimental ? 1500 : 300);
    return { state, runner, translate, setText, onSendEnded, translations, finishDebounce };
}

const translatingModes = [
    { experimental: false, reverse: false },
    { experimental: false, reverse: true },
    { experimental: true, reverse: true },
];

describe("input translation", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("restarts the quiet period on each edit and clears an empty source immediately", async () => {
        for (const { experimental, reverse } of translatingModes) {
            const h = draft(experimental);
            const source = reverse ? "translation" : "main";
            const destination = reverse ? "main" : "translation";
            const delay = experimental ? 1500 : 300;
            const pending = h.runner.run(reverse);
            await vi.advanceTimersByTimeAsync(delay - 1);
            h.state.text[source] += "!";
            const newer = h.runner.run(reverse);
            await vi.advanceTimersByTimeAsync(delay - 1);
            expect(h.translate).not.toHaveBeenCalled();
            h.state.text[source] = "";
            await h.runner.run(reverse);
            expect(h.state.text[destination]).toBe("");
            expect(vi.getTimerCount()).toBe(0);
            await Promise.all([pending, newer]);
        }
    });

    it("drops an older result when a newer overlapping run finishes first", async () => {
        for (const { experimental, reverse } of translatingModes) {
            const h = draft(experimental);
            const destination = reverse ? "main" : "translation";
            const original = h.state.text[destination];
            const a = h.runner.run(reverse);
            await h.finishDebounce();
            const b = h.runner.run(reverse);
            await h.finishDebounce();

            // Repeating a translation may produce the text already in the destination. That must
            // still supersede A, independently of the source/destination equality checks.
            h.translations[1].resolve(original);
            await b;
            expect(h.setText).toHaveBeenCalledExactlyOnceWith(destination, original);
            h.translations[0].resolve("Obsolete result A");
            await a;
            expect(h.state.text[destination]).toBe(original);
            expect(h.setText).toHaveBeenCalledTimes(1);
        }
    });

    type Draft = ReturnType<typeof draft>;
    const dropConditions: {
        reason: string;
        change: (h: Draft, source: InputTranslationField, destination: InputTranslationField) => void;
    }[] = [
        { reason: "the source text changes", change: (h, source) => (h.state.text[source] = "Newer source") },
        { reason: "the source is cleared", change: (h, source) => (h.state.text[source] = "") },
        {
            reason: "a suggestion replaces the destination",
            change: (h, _source, destination) => (h.state.text[destination] = "Copied suggestion"),
        },
        {
            reason: "the destination is cleared",
            change: (h, _source, destination) => (h.state.text[destination] = ""),
        },
        { reason: "the chat changes", change: (h) => (h.state.chatKey = "character\u0000chat-b") },
        { reason: "the runner is invalidated", change: (h) => h.runner.invalidate() },
        { reason: "input translation is turned off", change: (h) => (h.state.enabled = false) },
        {
            reason: "the destination is composing",
            change: (h, _source, destination) => h.runner.compositionStart(destination),
        },
    ];

    it.each(dropConditions)("drops work when $reason, including during the debounce", async ({ change }) => {
        const stages = [
            ...translatingModes.map((mode) => ({ ...mode, duringDebounce: false })),
            ...translatingModes.map((mode) => ({ ...mode, duringDebounce: true })),
        ];
        for (const { experimental, reverse, duringDebounce } of stages) {
            const h = draft(experimental);
            const source = reverse ? "translation" : "main";
            const destination = reverse ? "main" : "translation";
            const pending = h.runner.run(reverse);
            if (!duringDebounce) await h.finishDebounce();
            const send = vi.fn();
            if (reverse && !duringDebounce) h.runner.sendTranslated(send);
            change(h, source, destination);
            const expectedDraft = { ...h.state.text };

            if (duringDebounce) {
                await h.finishDebounce();
                expect(h.translate).not.toHaveBeenCalled();
            } else {
                h.translations[0].resolve("Late translation");
            }
            await pending;
            expect(send).not.toHaveBeenCalled();
            expect(h.setText).not.toHaveBeenCalled();
            expect(h.state.text).toEqual(expectedDraft);
        }
    });

    it("publishes to the destination of an unchanged draft after composition ends", async () => {
        for (const { experimental, reverse } of translatingModes) {
            const h = draft(experimental);
            const source = reverse ? "translation" : "main";
            const destination = reverse ? "main" : "translation";
            const sourceText = h.state.text[source];
            h.runner.compositionStart(destination);
            h.runner.compositionEnd(destination);
            const pending = h.runner.run(reverse);
            expect(h.setText).not.toHaveBeenCalled();
            expect(h.translate).not.toHaveBeenCalled();
            await h.finishDebounce();
            expect(h.translate).toHaveBeenCalledExactlyOnceWith(
                sourceText,
                reverse,
                expect.any(AbortSignal),
                expect.anything(),
            );
            h.translations[0].resolve("Current translation");
            await pending;
            expect(h.state.text[source]).toBe(sourceText);
            expect(h.state.text[destination]).toBe("Current translation");
            expect(h.setText).toHaveBeenCalledExactlyOnceWith(destination, "Current translation");
        }
    });

    it("reports the current run's provider request, not its debounce, and a send waiting for it; a superseded run's late answer leaves the newer state", async () => {
        const h = draft(false);
        const state = () => [h.runner.running, h.runner.sendWaiting];
        expect(state()).toEqual([false, false]);
        const first = h.runner.run(true);
        expect(state()).toEqual([false, false]);
        await h.finishDebounce();
        expect(state()).toEqual([true, false]);
        const send = vi.fn();
        h.runner.sendTranslated(send);
        expect(state()).toEqual([true, true]);

        h.state.text.translation = "더 새로운 초안";
        const second = h.runner.run(true);
        expect(state()).toEqual([false, false]);
        await h.finishDebounce();
        expect(state()).toEqual([true, false]);
        h.translations[0].resolve("Superseded");
        await first;
        expect(state()).toEqual([true, false]);

        h.runner.sendTranslated(send);
        expect(state()).toEqual([true, true]);
        // An attachment added meanwhile withdraws the send; the translation goes on.
        const fields = {
            get input() {
                return h.state.text.main;
            },
            set input(text: string) {
                h.state.text.main = text;
            },
            translate: h.state.text.translation,
        };
        h.runner.appendFile(h.state.chatKey, fields, "[f]");
        expect(state()).toEqual([true, false]);
        h.runner.sendTranslated(send);
        h.translations[1].resolve("Newest draft");
        await second;
        expect(send).toHaveBeenCalledOnce();
        expect(h.state.text.main).toBe("Newest draft[f]");
        expect(state()).toEqual([false, false]);
    });

    /** `settles`: the state clears only once the provider request itself ends. */
    type Exit = { exit: string; settles?: true; end: (h: Draft) => unknown };
    it.each<Exit>([
        { exit: "cancel (a chat switch or the screen's destroy)", end: (h) => h.runner.cancel() },
        { exit: "invalidate", end: (h) => h.runner.invalidate() },
        {
            exit: "consume of the sent translation box",
            end: (h) => h.runner.consume({ input: "", translate: "번역 초안" }, { input: "x", translate: "번역 초안" }),
        },
        { exit: "a provider error", settles: true, end: (h) => h.translations[0].reject(new Error("provider down")) },
    ])("clears the running and waiting state on $exit without sending", async ({ settles, end }) => {
        const h = draft(false);
        const pending = h.runner.run(true);
        await h.finishDebounce();
        const send = vi.fn();
        h.runner.sendTranslated(send);
        expect([h.runner.running, h.runner.sendWaiting]).toEqual([true, true]);
        end(h);
        // Withdrawn at once, while the provider request is still open.
        if (!settles) expect([h.runner.running, h.runner.sendWaiting]).toEqual([false, false]);
        h.translations[0].resolve("Late translation");
        await pending;
        expect([h.runner.running, h.runner.sendWaiting]).toEqual([false, false]);
        expect(send).not.toHaveBeenCalled();
    });

    it.each<{ end: string; told: boolean; finish: (h: Draft) => void }>([
        { end: "that is empty", told: true, finish: (h) => h.translations[0].resolve("") },
        {
            end: "that arrives while the main box is composing",
            told: true,
            finish: (h) => {
                h.runner.compositionStart("main");
                h.translations[0].resolve("Translated");
            },
        },
        {
            end: "whose failure the translator showed",
            told: false,
            finish: (h) => {
                h.translate.mock.calls[0][3].failed = true;
                h.translations[0].resolve("번역 초안");
            },
        },
        { end: "that throws", told: false, finish: (h) => h.translations[0].reject(new Error("provider down")) },
    ])("ends the waiting send after a translation $end, with a notice: $told", async ({ told, finish }) => {
        const h = draft(false);
        const pending = h.runner.run(true);
        await h.finishDebounce();
        const send = vi.fn();
        h.runner.sendTranslated(send);
        finish(h);
        await pending;
        expect(send).not.toHaveBeenCalled();
        expect(h.onSendEnded).toHaveBeenCalledTimes(told ? 1 : 0);
        expect(h.runner.sendHeld).toBe(false);
    });

    /** A file on its way into the open chat's composer. `land` ends its upload. */
    function upload(h: Draft) {
        const file = deferred<string>();
        const attached = h.runner.attach(
            h.state.chatKey,
            (wait) => {
                wait.expect(1);
                return file.promise;
            },
            (id) => (h.state.files = [...h.state.files, id]),
        );
        return { ...file, attached };
    }

    it("sends what the last press asked for, once every awaited file is in", async () => {
        const h = draft(false);
        const [first, second] = [upload(h), upload(h)];
        const [message, reviewedDraft] = [vi.fn(), vi.fn()];
        h.runner.sendTranslated(message);
        h.runner.sendTranslated(reviewedDraft, false);
        second.resolve("second");
        await second.attached;
        expect(reviewedDraft).not.toHaveBeenCalled();
        first.resolve("first");
        await first.attached;
        expect(reviewedDraft).toHaveBeenCalledOnce();
        expect(message).not.toHaveBeenCalled();
        expect(h.state.files).toEqual(["second", "first"]);
    });

    it("drops a send that waits for its translation when a later press has nothing to wait for", async () => {
        const h = draft(false);
        const pending = h.runner.run(true);
        await h.finishDebounce();
        const [message, reviewedDraft] = [vi.fn(), vi.fn()];
        h.runner.sendTranslated(message);
        h.runner.sendTranslated(reviewedDraft, false);
        expect(reviewedDraft).toHaveBeenCalledOnce();
        h.translations[0].resolve("Translated");
        await pending;
        expect(message).not.toHaveBeenCalled();
    });

    it("neither ends a waiting send nor translates again when an input event leaves the text as it was", async () => {
        for (const { experimental, reverse } of translatingModes) {
            const h = draft(experimental);
            const file = upload(h);
            const pending = h.runner.run(reverse);
            await h.finishDebounce();
            const send = vi.fn();
            h.runner.sendTranslated(send);
            const repeat = async () => {
                void h.runner.run(reverse);
                await h.finishDebounce();
                expect(h.translate).toHaveBeenCalledOnce();
            };
            await repeat();
            h.translations[0].resolve("Translated");
            await pending;
            expect(h.state.text[reverse ? "main" : "translation"]).toBe("Translated");
            await repeat();
            file.resolve("file");
            await file.attached;
            expect(send).toHaveBeenCalledOnce();
        }
    });

    it("retries a failed translation for the press that replaces a waiting Send Draft", async () => {
        const h = draft(false);
        const file = upload(h);
        const failing = h.runner.run(true);
        await h.finishDebounce();
        h.translations[0].reject(new Error("provider down"));
        await failing;
        const [reviewedDraft, message] = [vi.fn(), vi.fn()];
        h.runner.sendTranslated(reviewedDraft, false);
        h.runner.sendTranslated(message);
        await h.finishDebounce();
        expect(h.translate).toHaveBeenCalledTimes(2);
        file.resolve("file");
        await file.attached;
        expect(message).not.toHaveBeenCalled();
        h.translations[1].resolve("Translated");
        await vi.waitFor(() => expect(message).toHaveBeenCalledOnce());
        expect(h.state.text.main).toBe("Translated");
        expect(reviewedDraft).not.toHaveBeenCalled();
    });

    it.each([
        { press: "the text that has just gone out", more: "", notices: 0 },
        { press: "more text", more: " and more", notices: 1 },
    ])("an earlier send going out ends a waiting press for $press, with $notices notices", ({ more, notices }) => {
        const h = draft(false);
        const text = h.state.text;
        text.translation = "";
        const sent = { input: text.main, translate: "" };
        text.main += more;
        upload(h);
        h.runner.sendTranslated(vi.fn(), false);
        const fields = {
            get input() {
                return text.main;
            },
            set input(value: string) {
                text.main = value;
            },
            translate: "",
        };
        h.runner.consume(fields, sent);
        expect(text.main).toBe(more && sent.input + more);
        expect(h.runner.sendHeld).toBe(false);
        expect(h.onSendEnded).toHaveBeenCalledTimes(notices);
    });

    it("holds back a slash command for the translation that fills the main box, but for no file", async () => {
        const h = draft(false);
        const command = () => h.state.text.main.startsWith("/");
        const press = () => {
            const send = vi.fn(() => h.state.text.main);
            h.runner.sendTranslated(send, true, command);
            return send;
        };
        const file = upload(h);
        h.state.text.main = "/cut -1";
        expect(press()).toHaveBeenCalledOnce();

        // The translation replaces the command, and the message then waits for the file.
        const message = h.runner.run(true);
        await h.finishDebounce();
        const send = press();
        expect(send).not.toHaveBeenCalled();
        h.translations[0].resolve("Hello");
        await message;
        expect(send).not.toHaveBeenCalled();
        file.resolve("file");
        await file.attached;
        expect(send).toHaveReturnedWith("Hello");

        // A translation can also bring a command.
        const later = upload(h);
        h.state.text.translation = "/cut -2";
        const translated = h.runner.run(true);
        await h.finishDebounce();
        const run = press();
        h.translations[1].resolve("/cut -2");
        await translated;
        expect(run).toHaveReturnedWith("/cut -2");
        later.resolve("later");
        await later.attached;
        expect(run).toHaveBeenCalledOnce();
    });

    it("ends the send when loading a file throws, and holds back no later one", async () => {
        const h = draft(false);
        const file = upload(h);
        const send = vi.fn();
        h.runner.sendTranslated(send);
        file.reject(new Error("Reading the pick failed"));
        await expect(file.attached).rejects.toThrow("Reading the pick failed");
        expect(send).not.toHaveBeenCalled();
        h.runner.sendTranslated(send);
        expect(send).toHaveBeenCalledOnce();
    });

    it("experimental forward input only clears the translation field and preserves an IME draft", async () => {
        const h = draft(true);
        h.runner.compositionStart("translation");
        const composing = h.runner.run(false);
        expect(vi.getTimerCount()).toBe(0);
        expect(h.translate).not.toHaveBeenCalled();
        await composing;
        expect(h.state.text).toEqual({ main: "Main draft", translation: "번역 초안" });
        expect(h.setText).not.toHaveBeenCalled();
        h.runner.compositionEnd("translation");
        const pending = h.runner.run(false);
        expect(vi.getTimerCount()).toBe(0);
        expect(h.translate).not.toHaveBeenCalled();
        await pending;
        expect(h.state.text).toEqual({ main: "Main draft", translation: "" });
        expect(h.setText).toHaveBeenCalledExactlyOnceWith("translation", "");
    });
});

it("resolves the device's send shortcut and falls back to the legacy setting independently", () => {
    const ui = { sendWithEnter: false, sendKeyDesktop: "ctrlEnter", sendKeyMobile: "buttonOnly" } as const;
    expect(resolveSendKeyMode(ui, false)).toBe("ctrlEnter");
    expect(resolveSendKeyMode(ui, true)).toBe("buttonOnly");
    expect(resolveSendKeyMode({ sendKeyMobile: "buttonOnly" }, false)).toBe("enter");
    expect(resolveSendKeyMode({ sendKeyDesktop: "ctrlEnter", sendWithEnter: false }, true)).toBe("shiftEnter");
    expect(resolveSendKeyMode({ sendWithEnter: true }, true)).toBe("enter");
});

describe.each([
    { device: "desktop", mobile: false },
    { device: "mobile", mobile: true },
])("$device composer keyboard shortcuts", ({ mobile }) => {
    const otherDevice = mobile ? { sendKeyDesktop: "buttonOnly" as const } : { sendKeyMobile: "buttonOnly" as const };

    it.each([
        ["enter", [true, true, true, false, false]],
        ["ctrlEnter", [false, true, true, false, false]],
        ["shiftEnter", [false, false, false, true, false]],
        ["buttonOnly", [false, false, false, false, false]],
    ] satisfies [SendKeyMode, boolean[]][])("handles %s outside IME composition", (mode, expected) => {
        const ui = mobile ? { ...otherDevice, sendKeyMobile: mode } : { ...otherDevice, sendKeyDesktop: mode };
        const sendKeyMode = resolveSendKeyMode(ui, mobile);
        const modifiers = [{}, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }];
        for (const [index, modifier] of modifiers.entries()) {
            for (const isComposing of [false, true]) {
                const event = new KeyboardEvent("keydown", {
                    key: "Enter",
                    cancelable: true,
                    isComposing,
                    ...modifier,
                });
                const options = { sendKeyMode, send: vi.fn(), reroll: vi.fn() };
                handleComposerKeydown(event, options);
                const sends = !isComposing && expected[index];
                expect(options.send).toHaveBeenCalledTimes(sends ? 1 : 0);
                expect(event.defaultPrevented).toBe(sends);
                expect(options.reroll).not.toHaveBeenCalled();
            }
        }
    });

    it.each([
        { signal: "isComposing", init: { isComposing: true } },
        { signal: "keyCode 229", init: { keyCode: 229 } },
    ])("ignores send and reroll during $signal without preventing default", ({ init }) => {
        for (const sendWithEnter of [true, false]) {
            const sendKeyMode = resolveSendKeyMode({ ...otherDevice, sendWithEnter }, mobile);
            for (const shortcut of [{ key: "Enter" }, { key: "Enter", shiftKey: true }, { key: "m", ctrlKey: true }]) {
                const event = new KeyboardEvent("keydown", { ...shortcut, ...init, cancelable: true });
                const preventDefault = vi.spyOn(event, "preventDefault");
                const options = { sendKeyMode, send: vi.fn(), reroll: vi.fn() };
                handleComposerKeydown(event, options);
                expect(options.send).not.toHaveBeenCalled();
                expect(options.reroll).not.toHaveBeenCalled();
                expect(preventDefault).not.toHaveBeenCalled();
                expect(event.defaultPrevented).toBe(false);
            }
        }
    });

    it("uses the legacy setting for Shift handling and keeps Ctrl+M outside composition", () => {
        for (const sendWithEnter of [true, false]) {
            const sendKeyMode = resolveSendKeyMode({ ...otherDevice, sendWithEnter }, mobile);
            for (const shiftKey of [false, true]) {
                const event = new KeyboardEvent("keydown", { key: "Enter", shiftKey, cancelable: true });
                const options = { sendKeyMode, send: vi.fn(), reroll: vi.fn() };
                handleComposerKeydown(event, options);
                const sends = sendWithEnter !== shiftKey;
                expect(options.send).toHaveBeenCalledTimes(sends ? 1 : 0);
                expect(options.reroll).not.toHaveBeenCalled();
                expect(event.defaultPrevented).toBe(sends);
            }
            const event = new KeyboardEvent("keydown", { key: "m", ctrlKey: true, cancelable: true });
            const options = { sendKeyMode, send: vi.fn(), reroll: vi.fn() };
            handleComposerKeydown(event, options);
            expect(options.send).not.toHaveBeenCalled();
            expect(options.reroll).toHaveBeenCalledTimes(1);
            expect(event.defaultPrevented).toBe(true);
        }
    });
});
