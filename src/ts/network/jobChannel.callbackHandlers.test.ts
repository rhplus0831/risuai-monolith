import { beforeEach, describe, expect, it, vi } from "vitest";
import { createChannelHub } from "../../../server/src/jobs/channel.ts";
import { MAX_PROVIDER_TEXT_CHARS, type GenerationChannelEvent } from "../../../shared/jobs.ts";
import type { ChatOutputListener } from "../plugins/pluginHooks";
import type { ChannelTransport } from "./jobChannel";
import {
    EPOCH,
    callback,
    cancel,
    channel,
    characterStore,
    deferred,
    drainReports,
    failed,
    hookContext,
    hooks,
    notice,
    pump,
    records,
    send,
    setupJobChannelTests,
    stores,
    targets,
    transport,
    tx,
    withCharacter,
    type Channel,
    type Hooks,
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

describe("the reply tail's callbacks", () => {
    it("chatOutput reports the visible owner's index and treats an archived owner or speaker as gone", async () => {
        records.insertCharacterRecords([
            { chaId: "g", type: "group" },
            { chaId: "b", type: "character" },
        ]);
        for (const chaId of ["g", "b"]) {
            deps.chats[chaId] = { chats: [{ id: `chat-${chaId}`, message: [{ chatId: "reply" }] }] };
        }
        const listener = vi.fn();
        hooks.chatOutput.add(listener);
        for (const [id, chaId, speakerId] of [
            ["visible", "b", "c"],
            ["archived-owner", "g", "c"],
            ["archived-speaker", "b", "g"],
        ]) {
            send(
                callback(
                    id,
                    "chatOutput",
                    { messageId: "reply", speakerId },
                    {
                        targets: { ...targets, chatRef: { chaId, chatId: `chat-${chaId}` } },
                    },
                ),
            );
            await pump();
        }
        const gone = failed("hook", "The chat the output listeners run for is gone");
        expect
            .soft(tx.answers)
            .toEqual([{ type: "answer", id: "visible", outcome: "answered", value: true }, gone, gone]);
        expect(listener).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                char: expect.objectContaining({ chaId: "c" }),
                chat: expect.objectContaining({ id: "chat-b" }),
                characterIndex: 1,
            }),
        );
    });

    it("runs an owner's chatOutput under the job targets while another chat is selected", async () => {
        const selection = await import("../storage/selection.svelte");
        await withCharacter(
            { chaId: "elsewhere", type: "character" },
            { chats: [{ id: "other-chat", message: [] }] },
            async () => {
                selection.selectCharacter("elsewhere");
                const listener = vi.fn();
                hooks.chatOutput.add(listener);
                send(callback("worker-output", "chatOutput", { messageId: "m2", speakerId: "c" }), "J", {
                    ...tx,
                    viewing: () => false,
                });
                await pump();
                expect(listener).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({
                        char: expect.objectContaining({ chaId: "c" }),
                        chat: { id: "k", message: [{ chatId: "m1" }, { chatId: "m2" }] },
                        chatIndex: 0,
                        messageIndex: 1,
                    }),
                );
                const { chatOutputArguments } = await import("../plugins/pluginHooks");
                expect(chatOutputArguments.has(listener.mock.calls[0][0])).toBe(true);
                expect(deps.contexts).toEqual([hookContext("worker-output")]);
                expect(tx.answers).toEqual([{ type: "answer", id: "worker-output", outcome: "answered", value: true }]);
                expect(selection.selection.characterId).toBe("elsewhere");
            },
        );
    });

    it("chatOutput runs the live listener set in order with fresh copies and indices, logs a throw, and answers true", async () => {
        const messages = deps.chats.c.chats[0].message!;
        characterStore.updateCharacter("c", { tags: ["live"] });
        const calls: { name: string; ids: string[]; tag: string; messageIndex: number; chatIndex: number }[] = [];
        const listener =
            (name: string, effect?: ChatOutputListener): ChatOutputListener =>
            (arg) => {
                const { char, chat, messageIndex, chatIndex } = arg;
                const ids = chat.message.map(({ chatId }: { chatId: string }) => chatId);
                calls.push({ name, ids, tag: char.tags[0], messageIndex, chatIndex });
                return effect?.(arg);
            };
        const failure = new Error("listener broke");
        const second = listener("second");
        const first = listener("first", ({ chat, char }) => {
            hooks.chatOutput.delete(second);
            hooks.chatOutput.add(
                listener("throws", () => {
                    throw failure;
                }),
            );
            hooks.chatOutput.add(listener("third"));

            // Only the live insertion should reach later listeners and move the reply index.
            chat.message[0].chatId = "private message";
            char.tags[0] = "private tag";
            messages.unshift({ chatId: "m0" });
        });
        hooks.chatOutput.add(first);
        hooks.chatOutput.add(second);
        send(callback("out", "chatOutput", { messageId: "m2", speakerId: "c" }));
        await pump();

        const later = { ids: ["m0", "m1", "m2"], tag: "live", messageIndex: 2, chatIndex: 0 };
        expect(calls).toEqual([
            { name: "first", ids: ["m1", "m2"], tag: "live", messageIndex: 1, chatIndex: 0 },
            { name: "throws", ...later },
            { name: "third", ...later },
        ]);
        expect(messages.map(({ chatId }) => chatId)).toEqual(later.ids);
        expect(characterStore.findCharacter("c")).toMatchObject({ tags: ["live"] });
        expect(console.error).toHaveBeenCalledWith(failure);
        expect(tx.answers).toEqual([{ type: "answer", id: "out", outcome: "answered", value: true }]);
        expect(deps.contexts).toEqual([hookContext("out"), hookContext("out"), hookContext("out")]);

        // A speaker the tab no longer has fails the callback as a hook failure.
        send(callback("gone", "chatOutput", { messageId: "m2", speakerId: "nobody" }));
        await pump();
        expect(tx.answers[1]).toEqual(failed("hook", "The chat the output listeners run for is gone"));
    });

    // The listeners a server job skipped while the tab was away (`done.skipped`) run late for each
    // reply, under the chat's captured context (no callback), each entry's failure logged.
    it("replaySkippedListeners waits for the plugins' startup, then runs the listeners of every skipped chatOutput entry in order with the chat's captured context, logs a gone speaker, and runs nothing with no listener or no context", async () => {
        const calls: { messageIndex: number; chatIndex: number }[] = [];
        // A boot resume reaches the replay before the guests registered: the listener is registered
        // only once the startup wait resolves.
        deps.pluginsStarted.mockImplementationOnce(async () => {
            hooks.chatOutput.add((arg: unknown) => {
                const { messageIndex, chatIndex } = arg as { messageIndex: number; chatIndex: number };
                calls.push({ messageIndex, chatIndex });
            });
        });
        const ref = { chaId: "c", chatId: "k" };
        const done = (skipped: unknown[]) =>
            ({ type: "done", epoch: EPOCH, revision: null, skipped }) as Parameters<
                Channel["replaySkippedListeners"]
            >[1];
        await channel.replaySkippedListeners(
            ref,
            done([
                { name: "editoutput" },
                { name: "chatOutput", payload: { messageId: "m2", speakerId: "c" } },
                { name: "chatOutput", payload: { messageId: "m1", speakerId: "nobody" } },
                { name: "chatOutput", payload: { messageId: "m1", speakerId: "c" } },
            ]),
        );
        expect(calls).toEqual([
            { messageIndex: 1, chatIndex: 0 },
            { messageIndex: 0, chatIndex: 0 },
        ]);
        // The chat's own context, with no callback to attribute an aux request to.
        expect(deps.contexts).toEqual([
            { ...targets, chatRef: ref },
            { ...targets, chatRef: ref },
        ]);
        expect(deps.captured).toHaveBeenCalledExactlyOnceWith(ref);
        expect(deps.pluginsStarted).toHaveBeenCalledTimes(1);
        expect(console.error).toHaveBeenCalledWith("[Channel]", expect.objectContaining({ failure: "hook" }));
        expect(tx.answers).toEqual([]);

        // No context for the chat (it is not listed): nothing runs.
        calls.length = 0;
        deps.captured.mockReturnValue(undefined);
        await channel.replaySkippedListeners(
            ref,
            done([{ name: "chatOutput", payload: { messageId: "m2", speakerId: "c" } }]),
        );
        expect(calls).toEqual([]);

        // No listener registered, or nothing skipped: the context is not even captured, and with
        // nothing skipped the startup is not even waited for (one wait: the no-listener case).
        deps.captured.mockClear();
        deps.pluginsStarted.mockClear();
        hooks.chatOutput.clear();
        await channel.replaySkippedListeners(
            ref,
            done([{ name: "chatOutput", payload: { messageId: "m2", speakerId: "c" } }]),
        );
        await channel.replaySkippedListeners(ref, done([{ name: "editoutput" }]));
        await channel.replaySkippedListeners(ref, { type: "done", epoch: EPOCH, revision: null });
        expect(deps.captured).not.toHaveBeenCalled();
        expect(deps.pluginsStarted).toHaveBeenCalledTimes(1);
    });

    it("imggen runs stableDiff for the job's chat with a check that throws once the callback is cancelled, and answers whether an image was shown", async () => {
        deps.stableDiff.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        send(callback("i1", "imggen", { characterId: "c", text: "user: hi \n" }));
        await pump();
        send(callback("i2", "imggen", { characterId: "c", text: "user: hi \n" }));
        await pump();
        expect(tx.answers).toEqual([
            { type: "answer", id: "i1", outcome: "answered", value: true },
            { type: "answer", id: "i2", outcome: "answered", value: false },
        ]);
        expect(deps.stableDiff).toHaveBeenCalledTimes(2);
        const [char, text, target] = deps.stableDiff.mock.calls[0];
        // The character's record wrapper, as the tab's own path hands it over.
        expect(char).toBe(characterStore.characterList()[0]);
        expect(text).toBe("user: hi \n");
        expect(target).toMatchObject({ chatRef: targets.chatRef, pluginContext: targets });
        expect(() => target.check!()).not.toThrow();
        // Cancelled while the prompt request runs: the check throws, no image is asked for, no answer goes out.
        const prompting = deferred<void>();
        let thrown: unknown = null;
        deps.stableDiff.mockImplementationOnce(async (_char, _text, options) => {
            await prompting.promise;
            try {
                options.check?.();
            } catch (error) {
                thrown = error;
                throw error;
            }
            return true;
        });
        send(callback("i3", "imggen", { characterId: "c", text: "t" }));
        await pump();
        send(cancel("i3"));
        prompting.resolve();
        await pump();
        expect(thrown).toMatchObject({ message: "The server cancelled this callback" });
        expect(tx.answers).toHaveLength(2);
        // A character the tab no longer has is a hook failure.
        send(callback("i4", "imggen", { characterId: "nobody", text: "t" }));
        await pump();
        expect(tx.answers[2]).toEqual(failed("hook", "The character to generate for is gone"));
        expect(deps.stableDiff).toHaveBeenCalledTimes(3);
    });

    it("cancelling a pending imggen callback aborts its image request and sends no answer for a late result", async () => {
        const image = deferred<boolean>();
        deps.stableDiff.mockReturnValueOnce(image.promise);
        send(callback("image", "imggen", { characterId: "c", text: "user: draw a tree" }));
        await pump();
        try {
            expect(deps.stableDiff).toHaveBeenCalledTimes(1);
            const signal = deps.stableDiff.mock.calls[0][2].signal;
            expect(signal).toBeInstanceOf(AbortSignal);
            expect(signal?.aborted).toBe(false);

            send(cancel("image"));
            expect(signal?.aborted).toBe(true);
        } finally {
            // The image service may finish even after it receives the abort.
            image.resolve(true);
            await pump();
        }
        expect(tx.answers).toEqual([]);
    });

    it("cancelling a pending generateImage callback aborts its image request and neither writes nor answers a late image", async () => {
        const image = deferred<string>();
        deps.generateAIImage.mockReturnValueOnce(image.promise);
        deps.writeInlayImage.mockResolvedValue("late-inlay");
        send(callback("image", "generateImage", { characterId: "c", prompt: "a tree", negative: "fog" }));
        await pump();
        try {
            expect(deps.generateAIImage).toHaveBeenCalledTimes(1);
            const signal = deps.generateAIImage.mock.calls[0][4]?.signal;
            expect(signal).toBeInstanceOf(AbortSignal);
            expect(signal?.aborted).toBe(false);

            send(cancel("image"));
            expect(signal?.aborted).toBe(true);
        } finally {
            image.resolve("data:image/png;base64,bGF0ZQ==");
            await pump();
        }
        expect(deps.writeInlayImage).not.toHaveBeenCalled();
        expect(tx.answers).toEqual([]);
    });

    it("forwards NovelAI character prompts and an explicit coordinate override to image generation", async () => {
        const characters = [{ prompt: "(fox)", negative: "(fog)", position: { x: 0.6, y: 0.4 } }];
        deps.generateAIImage.mockResolvedValue("data:image/png;base64,bGF0ZQ==");
        deps.writeInlayImage.mockResolvedValue("inlay");

        send(
            callback("nai-image", "generateImage", {
                characterId: "c",
                prompt: "a tree",
                negative: "fog",
                orientation: "portrait",
                characters,
                use_coords: false,
            }),
        );
        await pump();

        expect(deps.generateAIImage).toHaveBeenCalledExactlyOnceWith(
            "a tree",
            expect.objectContaining({ chaId: "c" }),
            "fog",
            "inlay",
            { signal: expect.any(AbortSignal), orientation: "portrait", characters, use_coords: false },
        );
    });

    it("names generated inlays only when the callback supplies a valid name", async () => {
        // 200 UTF-16 code units (each emoji is two), the longest name the tab keeps.
        const name = "🌳".repeat(100);
        deps.generateAIImage.mockResolvedValue("data:image/png;base64,bGF0ZQ==");
        deps.writeInlayImage.mockResolvedValue("inlay");

        for (const [id, nameFields] of Object.entries({
            valid: { name },
            missing: {},
            empty: { name: "" },
            nonString: { name: { text: "My picture" } },
            overlong: { name: name + "!" },
        })) {
            send(callback(id, "generateImage", { characterId: "c", prompt: "a tree", negative: "fog", ...nameFields }));
            await pump();
        }

        expect(deps.writeInlayImage.mock.calls.map(([, options]) => options?.name)).toStrictEqual([
            name,
            undefined,
            undefined,
            undefined,
            undefined,
        ]);
    });

    it("recentEmotions lists the last five emotions shown for the chat's character", () => {
        const shown = (names: string[]) => names.map((name, i) => [name, `${name}.png`, i] as [string, string, number]);
        stores.CharEmotion.set({ c: shown(["a", "b", "c", "d", "e", "f"]), d: shown(["x"]), other: shown(["z"]) });
        expect(channel.recentEmotions("c")).toEqual({ c: ["b", "c", "d", "e", "f"] });
        expect(channel.recentEmotions("unknown")).toEqual({});
    });
});

describe("the selectedChat callback", () => {
    it("answers the chat this tab has selected for a character (its chatPage), or null for a character or chat it does not have", async () => {
        await withCharacter(
            { chaId: "o", type: "character" },
            { chatPage: 1, chats: [{ id: "o1" }, { id: "o2" }] },
            () =>
                withCharacter({ chaId: "e", type: "character" }, { chatPage: 0, chats: [] }, async () => {
                    send(callback("s1", "selectedChat", { characterId: "c" }));
                    await pump();
                    send(callback("s2", "selectedChat", { characterId: "o" }));
                    await pump();
                    send(callback("s3", "selectedChat", { characterId: "e" }));
                    await pump();
                    send(callback("s4", "selectedChat", { characterId: "nobody" }));
                    await pump();
                }),
        );
        expect(tx.answers).toEqual([
            { type: "answer", id: "s1", outcome: "answered", value: { chatId: "k" } },
            { type: "answer", id: "s2", outcome: "answered", value: { chatId: "o2" } },
            { type: "answer", id: "s3", outcome: "answered", value: null },
            { type: "answer", id: "s4", outcome: "answered", value: null },
        ]);
    });
});

describe("the provider callback", () => {
    beforeEach(() => {
        // The 50 ms chunk interval reads the clock: faked with the timers here.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    });
    type Provider = Parameters<Hooks["pluginHooks"]["providers"]["set"]>[1];
    const argument = { prompt_chat: [{ role: "user", content: "hi" }], mode: "model", bias: [], max_tokens: 10 };
    const provider = (id: string) => callback(id, "provider", { name: "p", argument });
    /** Every message the follow's transport took: chunks and answers, in order. */
    const sent = () => tx.answers as unknown as ({ type: string; id: string } & Record<string, unknown>)[];
    const chunk = (id: string, text: string) => ({ type: "chunk", id, text });
    const answers = () => sent().filter((message) => message.type === "answer");
    /** A stream the test feeds (`push`) that records its cancellation. */
    function source<T>() {
        let controller!: ReadableStreamDefaultController<T>;
        const cancelled: unknown[] = [];
        const stream = new ReadableStream<T>({
            start(c) {
                controller = c;
            },
            cancel(reason) {
                cancelled.push(reason ?? "cancelled");
            },
        });
        return { stream, push: (value: T) => controller.enqueue(value), close: () => controller.close(), cancelled };
    }
    /** A provider's byte stream (the tab's own path decodes it as `Response.text()` does). */
    const bytes = (stream: ReadableStream<Uint8Array>) => stream as unknown as ReadableStream<string>;

    /** Both channel endpoints over JSON frames; delivery can drop chunks without notifying the tab. */
    async function providerRoundTrip() {
        const events: GenerationChannelEvent[] = [];
        const frames: string[] = [];
        const chunks: string[] = [];
        const delivery = { dropChunks: false, disconnected: false };
        const hub = createChannelHub({ now: () => 1_000 });
        const link = hub.open({
            jobId: "J",
            clientId: "tab",
            epoch: EPOCH,
            targets,
            hooks: await channel.registeredHooks(),
            hydrate: () => [],
            ownerAttached: () => !delivery.disconnected,
            send: (event) => {
                events.push(JSON.parse(JSON.stringify(event)));
                return true;
            },
        });
        const connect = () => ({
            send(message: Parameters<ChannelTransport["send"]>[0]) {
                const frame = JSON.stringify(message);
                frames.push(frame);
                if (delivery.disconnected) return false;
                if (!delivery.dropChunks || message.type !== "chunk") link.handleMessage(JSON.parse(frame));
                return true;
            },
        });
        const pending = link.channel.callback(
            "provider",
            { name: "p", argument },
            { onChunk: (text) => chunks.push(text) },
        );
        const event = events[0];
        if (event.type !== "callback") throw new Error("Expected the provider callback");
        return { link, events, frames, chunks, delivery, connect, pending, event };
    }

    it("sends 1,200 updates in linear JSON bytes and reconstructs cumulative text on the server", async () => {
        const text = source<string>();
        hooks.providers.set("p", async () => ({ success: true, content: text.stream }));
        const h = await providerRoundTrip();
        expect(h.event.chunks).toBe("append");
        channel.handleChannelEvent("J", h.event, h.connect());
        await pump(0);
        const updates = Array.from({ length: 1_200 }, (_, index) => String(index).padStart(64, "x"));
        for (const update of updates) {
            text.push(update);
            await pump(50);
        }
        text.close();
        await pump(0);

        const frames = h.frames.map((frame) => JSON.parse(frame));
        const chunks = frames.filter((frame) => frame.type === "chunk");
        const payloadBytes = 1_200 * 64;
        const wireBytes = h.frames.reduce((sum, frame) => sum + new TextEncoder().encode(frame).byteLength, 0);
        // A UUID, sequence and JSON keys fit in 128 bytes per frame, including the empty announcement and answer.
        expect(wireBytes).toBeLessThanOrEqual(payloadBytes + (1_200 + 2) * 128);
        expect(chunks).toHaveLength(1_201);
        expect(chunks.map((frame) => frame.append).join("")).toBe(updates.join(""));
        expect(chunks.every((frame) => !Object.hasOwn(frame, "text"))).toBe(true);
        expect(chunks.map((frame) => frame.seq)).toEqual(Array.from({ length: 1_201 }, (_, index) => index + 1));
        expect(frames.at(-1)).toEqual({
            type: "answer",
            id: h.event.id,
            outcome: "answered",
            value: { success: true, streamed: true, seq: 1_201 },
        });
        let cumulative = "";
        expect(h.chunks).toEqual(["", ...updates.map((update) => (cumulative += update))]);
        expect(await h.pending).toEqual({ outcome: "answered", value: { success: true, streamed: true, seq: 1_201 } });
        expect(h.events.filter((event) => event.type === "chunkResync")).toEqual([]);
        channel.endJobChannel("J");
    });

    it("forwards noRetry strictly when true on failed non-stream and buffered failed stream provider answers", async () => {
        const cases: Array<{
            label: string;
            result: { success: boolean; content: string | ReadableStream<string>; noRetry?: unknown };
            expected: Record<string, unknown>;
        }> = [
            {
                label: "failed text with noRetry: true",
                result: { success: false, content: "invalid", noRetry: true },
                expected: { success: false, content: "invalid", noRetry: true },
            },
            {
                label: "failed text without noRetry",
                result: { success: false, content: "retry me" },
                expected: { success: false, content: "retry me" },
            },
            {
                label: "failed text with non-boolean noRetry",
                result: { success: false, content: "retry me", noRetry: "yes" },
                expected: { success: false, content: "retry me" },
            },
            {
                label: "succeeded text ignores noRetry: true",
                result: { success: true, content: "ok", noRetry: true },
                expected: { success: true, content: "ok" },
            },
            {
                label: "failed stream with noRetry: true",
                result: {
                    success: false,
                    content: new ReadableStream<string>({
                        start(controller) {
                            controller.enqueue("stream ");
                            controller.enqueue("error");
                            controller.close();
                        },
                    }),
                    noRetry: true,
                },
                expected: { success: false, content: "stream error", noRetry: true },
            },
            {
                label: "failed stream without noRetry",
                result: {
                    success: false,
                    content: new ReadableStream<string>({
                        start(controller) {
                            controller.enqueue("transient");
                            controller.close();
                        },
                    }),
                },
                expected: { success: false, content: "transient" },
            },
        ];

        for (const [index, entry] of cases.entries()) {
            hooks.providers.set("p", async () => entry.result as Awaited<ReturnType<Provider>>);
            tx.answers.length = 0;
            channel.handleChannelEvent("J", provider(`nr-${index}`), tx);
            await pump(0);
            expect(answers(), entry.label).toEqual([
                { type: "answer", id: `nr-${index}`, outcome: "answered", value: entry.expected },
            ]);
        }
        channel.endJobChannel("J");
    });

    it("sends snapshots after a failed send, a replaced transport, a callback replay, and an owner resync", async () => {
        const text = source<string>();
        const run = vi.fn(async () => ({ success: true, content: text.stream }));
        hooks.providers.set("p", run);
        const event = { ...provider("recover"), chunks: "append" as const };
        send(event);
        await pump(0);
        expect(sent()).toEqual([{ type: "chunk", id: event.id, seq: 1, append: "" }]);

        tx.send.mockImplementationOnce((message) => {
            tx.answers.push(message);
            return false;
        });
        text.push("Hello");
        await pump(50);
        expect(sent().at(-1)).toEqual({ type: "chunk", id: event.id, seq: 2, append: "Hello" });
        text.push(" world");
        await pump(50);
        expect(sent().at(-1)).toEqual({ type: "chunk", id: event.id, seq: 3, text: "Hello world" });

        const replacement = transport();
        send(notice("reloadDisplay"), "J", replacement);
        text.push("!");
        await pump(50);
        expect(replacement.answers).toEqual([{ type: "chunk", id: event.id, seq: 4, text: "Hello world!" }]);
        send({ ...event, replay: true }, "J", replacement);
        expect(replacement.answers.at(-1)).toEqual({ type: "chunk", id: event.id, seq: 5, text: "Hello world!" });
        send({ type: "chunkResync", epoch: EPOCH, id: event.id }, "J", replacement);
        expect(replacement.answers.at(-1)).toEqual({ type: "chunk", id: event.id, seq: 6, text: "Hello world!" });
        text.push(" Again.");
        await pump(50);
        expect(replacement.answers.at(-1)).toEqual({ type: "chunk", id: event.id, seq: 7, append: " Again." });
        text.close();
        await pump(0);
        expect(replacement.answers.at(-1)).toEqual({
            type: "answer",
            id: event.id,
            outcome: "answered",
            value: { success: true, streamed: true, seq: 7 },
        });
        expect(run).toHaveBeenCalledTimes(1);
        channel.endJobChannel("J");
    });

    it("keeps sending provider appends to the owner after a viewer asks for resync", async () => {
        const text = source<string>();
        hooks.providers.set("p", async () => ({ success: true, content: text.stream }));
        const event = { ...provider("owner-stream"), chunks: "append" as const };
        send(event);
        await pump(0);
        text.push("First");
        await pump(50);
        expect(sent().at(-1)).toEqual({ type: "chunk", id: event.id, seq: 2, append: "First" });

        const viewer = { ...transport(), viewing: () => true };
        send({ type: "chunkResync", epoch: EPOCH, id: event.id }, "J", viewer);
        text.push(" chunk");
        await pump(50);
        expect(viewer.send).not.toHaveBeenCalled();
        expect(sent().at(-1)).toEqual({ type: "chunk", id: event.id, seq: 3, append: " chunk" });
        text.close();
        await pump(0);
        channel.endJobChannel("J");
    });

    it.each(["chunk loss", "detach"])("replays a finished stream before its answer after %s", async (loss) => {
        const jobs = await import("./generationJobs");
        const text = source<string>();
        const run = vi.fn(async () => ({ success: true, content: text.stream }));
        hooks.providers.set("p", run);
        const h = await providerRoundTrip();
        jobs.applyGenerationEvent("J", targets.chatRef, h.event, h.connect());
        await pump(0);
        text.push("Hello");
        await pump(50);
        h.delivery.dropChunks = loss === "chunk loss";
        h.delivery.disconnected = loss === "detach";
        text.push(" world");
        text.close();
        await pump(0);
        let settled = false;
        void h.pending.then(() => {
            settled = true;
        });
        await pump(0);
        expect(settled).toBe(false);
        expect(h.chunks).toEqual(["", "Hello"]);
        expect(text.stream.locked).toBe(false);
        if (h.delivery.disconnected) {
            // Both the last chunk and the answer failed to leave the tab before the follow gave up.
            jobs.detachGenerationJob("J");
            await pump(0);
        } else {
            // The answer arrived but the resync request was lost.
            expect(h.events.at(-1)).toEqual({ type: "chunkResync", epoch: EPOCH, id: h.event.id });
        }

        h.delivery.disconnected = false;
        h.delivery.dropChunks = false;
        h.link.handleAttach();
        const replay = h.events.at(-1)!;
        expect(replay).toMatchObject({ type: "callback", id: h.event.id, replay: true, chunks: "append" });
        h.frames.length = 0;
        jobs.applyGenerationEvent("J", targets.chatRef, replay, h.connect());
        await pump(0);
        expect(h.frames.map((frame) => JSON.parse(frame))).toEqual([
            { type: "chunk", id: h.event.id, seq: 3, text: "Hello world" },
            { type: "answer", id: h.event.id, outcome: "answered", value: { success: true, streamed: true, seq: 3 } },
        ]);
        expect(await h.pending).toEqual({ outcome: "answered", value: { success: true, streamed: true, seq: 3 } });
        expect(h.chunks).toEqual(["", "Hello", "Hello world"]);
        // Once the job ends, even a late replay must send neither the text nor the answer.
        h.frames.length = 0;
        jobs.applyGenerationEvent("J", targets.chatRef, { type: "done", epoch: EPOCH, revision: null });
        jobs.applyGenerationEvent("J", targets.chatRef, replay, h.connect());
        await pump(0);
        expect(h.frames).toEqual([]);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it("drops the detached stream's snapshot when the next callback arrives for another job", async () => {
        const text = source<string>();
        hooks.providers.set("p", async () => ({ success: true, content: text.stream }));
        send({ ...provider("prior"), chunks: "append" });
        await pump(0);
        text.push("Done");
        text.close();
        await pump(0);
        channel.endJobChannel("J", "detach");

        const resync = { type: "chunkResync", epoch: EPOCH, id: "prior" } as const;
        const reconnected = transport();
        send(resync, "J", reconnected);
        expect(reconnected.answers).toEqual([{ type: "chunk", id: "prior", seq: 2, text: "Done" }]);

        send({ ...callback("next"), jobId: "K" }, "K");
        await pump(0);
        send(resync, "J", reconnected);
        expect(reconnected.answers).toHaveLength(1);
    });

    it("calls the provider with the server's argument, the job's targets, and an abort signal; a text answers `{ success, content }`, no answer `{ none: true }`; a throw, a text over the cap, and an unloaded provider are hook failures", async () => {
        const seen: { arg: unknown; signal: AbortSignal | undefined }[] = [];
        let impl: Provider = async () => ({ success: true, content: "hello" });
        hooks.providers.set("p", (arg, signal) => {
            seen.push({ arg, signal });
            return impl(arg, signal);
        });
        send(provider("t1"));
        await pump(1);
        expect(seen).toEqual([{ arg: argument, signal: expect.any(AbortSignal) }]);
        expect(deps.contexts.at(-1)).toEqual(hookContext("t1"));
        expect(sent()).toEqual([
            { type: "answer", id: "t1", outcome: "answered", value: { success: true, content: "hello" } },
        ]);
        impl = async () => ({ success: false, content: "the plugin says no" });
        send(provider("t2"));
        await pump(1);
        expect(sent()[1]).toEqual({
            type: "answer",
            id: "t2",
            outcome: "answered",
            value: { success: false, content: "the plugin says no" },
        });
        impl = (async () => undefined) as unknown as Provider;
        send(provider("t3"));
        await pump(1);
        expect(sent()[2]).toEqual({ type: "answer", id: "t3", outcome: "answered", value: { none: true } });
        impl = async () => {
            throw new Error("plugin broke");
        };
        send(provider("t4"));
        await pump(1);
        expect(sent()[3]).toEqual(failed("hook", "plugin broke"));
        impl = async () => ({ success: true, content: "x".repeat(MAX_PROVIDER_TEXT_CHARS + 1) });
        send(provider("t5"));
        await pump(1);
        expect(sent()[4]).toEqual(failed("hook", "The provider's text is too long"));
        impl = async () => ({ success: true, content: "x".repeat(MAX_PROVIDER_TEXT_CHARS) });
        send(provider("t6"));
        await pump(1);
        expect((sent()[5].value as { content: string }).content).toHaveLength(MAX_PROVIDER_TEXT_CHARS);
        hooks.providers.delete("p");
        send(provider("t7"));
        await pump(1);
        expect(sent()[6]).toEqual(failed("hook", "The plugin provider p is not loaded any more"));
        expect(seen).toHaveLength(6);
        // Every callback settled its mutation scope (the barrier before, the scoped flush after).
        expect(deps.flush).toHaveBeenCalledTimes(14);
    });

    it("sends cumulative snapshots and an unsequenced success without an append offer, then releases the stream", async () => {
        const text = source<string>();
        hooks.providers.set("p", async () => ({ success: true, content: text.stream }));
        send(provider("s"));
        await pump(1);
        expect(sent()).toEqual([chunk("s", "")]);
        text.push("Hel");
        await pump(1);
        text.push("lo");
        await pump(1);
        // Within the interval: the text waits for it, then goes out whether or not more arrives.
        expect(sent()).toHaveLength(1);
        await pump(49);
        expect(sent()).toEqual([chunk("s", ""), chunk("s", "Hello")]);
        text.push(" wor");
        await pump(1);
        text.push("ld");
        await pump(1);
        expect(sent()).toHaveLength(2);
        text.close();
        await pump(1);
        expect(sent()).toEqual([
            chunk("s", ""),
            chunk("s", "Hello"),
            chunk("s", "Hello world"),
            { type: "answer", id: "s", outcome: "answered", value: { success: true, streamed: true } },
        ]);
        expect(text.stream.locked).toBe(false);
        expect(text.cancelled).toEqual([]);
        // An empty stream: the first chunk and the answer.
        const empty = source<string>();
        hooks.providers.set("p", async () => ({ success: true, content: empty.stream }));
        send(provider("s2"));
        await pump(1);
        empty.close();
        await pump(1);
        expect(sent().slice(4)).toEqual([
            chunk("s2", ""),
            { type: "answer", id: "s2", outcome: "answered", value: { success: true, streamed: true } },
        ]);
        expect(empty.stream.locked).toBe(false);
    });

    it("reads a failed stream whole into the answer, decoding bytes as the tab's own path does (split and incomplete UTF-8), and fails either stream kind over the cap, cancelling its source", async () => {
        const failing = source<Uint8Array>();
        hooks.providers.set("p", async () => ({ success: false, content: bytes(failing.stream) }));
        send(provider("f"));
        await pump(1);
        failing.push(new Uint8Array([0x61, 0xe2]));
        failing.push(new Uint8Array([0x82, 0xac, 0xe2, 0x82]));
        failing.close();
        await pump(1);
        expect(sent()).toEqual([
            { type: "answer", id: "f", outcome: "answered", value: { success: false, content: "a€�" } },
        ]);
        expect(failing.stream.locked).toBe(false);
        expect(failing.cancelled).toEqual([]);
        // A successful byte stream decodes the same way, the pending sequence flushed at the end.
        const okBytes = source<Uint8Array>();
        hooks.providers.set("p", async () => ({ success: true, content: bytes(okBytes.stream) }));
        send(provider("f1"));
        await pump(1);
        okBytes.push(new Uint8Array([0xe2, 0x82]));
        okBytes.close();
        await pump(1);
        expect(sent().slice(1)).toEqual([
            chunk("f1", ""),
            chunk("f1", "�"),
            { type: "answer", id: "f1", outcome: "answered", value: { success: true, streamed: true } },
        ]);
        // A failed stream over the cap: a hook failure, the source cancelled, the reader released.
        const big = source<string>();
        hooks.providers.set("p", async () => ({ success: false, content: big.stream }));
        send(provider("f2"));
        await pump(1);
        big.push("x".repeat(MAX_PROVIDER_TEXT_CHARS));
        big.push("x");
        await pump(1);
        expect(sent().at(-1)).toEqual(failed("hook", "The provider's text is too long"));
        expect(big.cancelled).toHaveLength(1);
        expect(big.stream.locked).toBe(false);
        // A successful stream over the cap likewise; the chunks sent so far stay within the cap.
        const bigOk = source<string>();
        hooks.providers.set("p", async () => ({ success: true, content: bigOk.stream }));
        send(provider("f3"));
        await pump(1);
        bigOk.push("x".repeat(MAX_PROVIDER_TEXT_CHARS));
        await pump(60);
        expect(sent().at(-1)?.text).toHaveLength(MAX_PROVIDER_TEXT_CHARS);
        bigOk.push("x");
        await pump(1);
        expect(sent().at(-1)).toEqual(failed("hook", "The provider's text is too long"));
        expect(bigOk.cancelled).toHaveLength(1);
        expect(bigOk.stream.locked).toBe(false);
    });

    it("a cancel during the stream aborts the provider's signal, cancels the stream, answers nothing, and releases the reader; so does the job's end; a stream returned after the cancel is cancelled too", async () => {
        const slow = source<string>();
        let signal!: AbortSignal;
        hooks.providers.set("p", async (_arg, abort) => {
            signal = abort!;
            return { success: true, content: slow.stream };
        });
        send(provider("c1"));
        await pump(1);
        slow.push("a");
        await pump(1);
        send(cancel("c1"));
        await pump(1);
        expect(signal.aborted).toBe(true);
        expect(slow.cancelled).toHaveLength(1);
        expect(slow.stream.locked).toBe(false);
        expect(answers()).toEqual([]);
        expect(channel.liveChannelCallTargets({ jobId: "J", callbackId: "c1" })).toBeNull();
        // The cancelled provider is over: the server's lane is told so.
        expect(drainReports()).toEqual([["J", "c1"]]);
        // A late chunk timer never fires a send after the cancel.
        await pump(60);
        expect(sent()).toEqual([chunk("c1", "")]);

        const second = source<string>();
        hooks.providers.set("p", async (_arg, abort) => {
            signal = abort!;
            return { success: true, content: second.stream };
        });
        send(provider("c2"));
        await pump(1);
        channel.endJobChannel("J");
        await pump(1);
        expect(signal.aborted).toBe(true);
        expect(second.cancelled).toHaveLength(1);
        expect(second.stream.locked).toBe(false);
        expect(answers()).toEqual([]);

        // A provider that ignores its signal and returns a stream after the cancel.
        const late = source<string>();
        const returning = deferred<void>();
        hooks.providers.set("p", async () => {
            await returning.promise;
            return { success: true, content: late.stream };
        });
        send(provider("c3"));
        await pump(1);
        send(cancel("c3"));
        await pump(1);
        returning.resolve();
        await pump(1);
        expect(late.cancelled).toHaveLength(1);
        expect(late.stream.locked).toBe(false);
        expect(answers()).toEqual([]);
        // A failed stream: cancelled on the server's cancel as well.
        const failing = source<Uint8Array>();
        hooks.providers.set("p", async () => ({ success: false, content: bytes(failing.stream) }));
        send(provider("c4"));
        await pump(1);
        send(cancel("c4"));
        await pump(1);
        expect(failing.cancelled).toHaveLength(1);
        expect(failing.stream.locked).toBe(false);
        expect(answers()).toEqual([]);
        // The lane is free: the next callback runs and answers.
        hooks.providers.set("p", async () => ({ success: true, content: "fresh" }));
        send(provider("c5"));
        await pump(1);
        expect(answers()).toEqual([
            { type: "answer", id: "c5", outcome: "answered", value: { success: true, content: "fresh" } },
        ]);
        expect(channel.liveChannelCallTargets({ jobId: "J", callbackId: "c5" })).toBeNull();
        expect(drainReports()).toEqual([
            ["J", "c1"],
            ["J", "c2"],
            ["J", "c3"],
            ["J", "c4"],
        ]);
    });
});
