// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import * as notifications from "../../../shared/notifications.ts";
import {
    callbacks,
    CHUNK_DELAY_MS,
    createPromptTailHarness,
    notices,
    PUSH_ENDPOINT,
    regex,
    SLOW,
    streamedTexts,
    texts,
} from "./promptTailHarness.ts";
import { waitFor } from "./testSupport.ts";

// The tail of a reply inside a send job (`server/src/prompt/runner.ts` `runSpeaker` and `runSend`,
// `server/src/prompt/postProcess.ts`, `server/src/prompt/scripts.ts` `editoutput`), end to end on a
// listening server with the default runner, the real worker pool (Lua and the regex scripts), the
// production bindings, the job channel over the owner socket, a fake OpenAI-compatible provider that
// answers one scripted reply per request, and a fake embedding server. Pinned against the tab's
// `sendChatInner` (`src/ts/process/index.svelte.ts`) with the approved differences: on the streaming
// path `editoutput` once on the completed text (Lua `editOutput`, the plugin hook as a callback, the
// regex) while the chunks stream raw, the output trigger, the `chatOutput` callback with the reply's
// id and speaker, the `tts` notice with the raw result, the `notification` notice, the timings and
// the final write; the non-streaming continue's single `editoutput` call on the combined message; auto-continue as a continue
// round of the same reply with `igp` once on the terminal reply (a prompt that is not ChatML an error
// notice); the cap of 8 rounds with the terminal tail after it; a trigger's resend with `igp` only on
// the last reply; a trigger that removes the reply ending the turn; a trigger's rewrite of the reply
// under its generation with the stream's last chunk claimed by every later write; the inlay rewrites
// (the emotion tag, image commands through `generateImage` callbacks one after the other, a failed
// one removed, the open ones kept when the wait ends early); the `imggen` callback of the image view; the submodel emotion mode (the four-message
// request, the biases from the history trimmed to four, exact/contained/no-match, a failed request
// shown and the turn ended before the timing write); the embedding emotion mode (the recency penalty
// on the trimmed history, the dot-product ranking); a cached empty `editoutput` result computed again
// with its `@@emo` effect; the route's bound on `context.client.emotions`.

const harness = createPromptTailHarness();
const { api, bodies, clientSetText, job, providerState, pushes, readChat, seedCharacter, subscribePush, withSettings } =
    harness;

const v = (value: string) => ({ value, valueType: "value" });
const ef = (type: string, fields: Record<string, unknown> = {}, indent = 0) => ({ type, indent, ...fields });
const trig = (type: string, effect: unknown[]) => ({
    comment: type,
    type,
    conditions: [],
    effect,
    lowLevelAccess: true,
});
const lua = (code: string) => trig("manual", [{ type: "triggerlua", code }]);
/** An output trigger that replaces the text of the message at `index`. */
const rewriteTrigger = (index: string, value: string) =>
    trig("output", [ef("v2ModifyChat", { indexType: "value", index, valueType: "value", value })]);

const indexOf = (events: any[], predicate: (event: any) => boolean) => events.findIndex(predicate);
/**
 * The job chat's events (the job's hydration of its chat): whole `resource` events (the callback
 * barrier) and `chatPatch` events (every other job chat event). Both carry `streaming`.
 */
const chatRecords = (events: any[]) =>
    events.filter((e) => (e.type === "resource" && e.kind === "chats") || e.type === "chatPatch");
/**
 * The stored text of message `id` as a job chat event carries it: the whole copy's row, or the
 * patch's row (undefined when the patch does not carry that message).
 */
const storedText = (event: any, id: string): string | undefined =>
    event.type === "resource"
        ? event.data.message.find((entry: any) => entry.chatId === id)?.data
        : event.messages?.find((row: any) => row.message.chatId === id)?.message.data;

describe("the streaming tail", () => {
    it(
        "runs editoutput once on the completed text (Lua, the plugin hook, the regex) while the chunks stream raw, then the trigger, the listeners, TTS, the notification, the timings, and the final write",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                customscript: [regex("greet", "Hello", "Howdy")],
                triggerscript: [
                    lua(`listenEdit('editOutput', function(id, data) return data .. ' [lua]' end)`),
                    trig("output", [ef("v2SetVar", { var: "seen", operator: "=", ...v("yes") })]),
                ],
            });
            await withSettings({ ttsAutoSpeech: true, notification: true }, async () => {
                providerState.answers = [{ chunks: ["Hel", "lo", " there"], paced: true }];
                const before = bodies.length;
                // A browser registered for Web Push (`routes/push.ts`): the completion reaches it too.
                pushes.length = 0;
                await subscribePush();
                const { events, terminal } = await job(
                    "send",
                    chaId,
                    {},
                    {
                        hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"], chatOutput: true },
                        answerCallback: (event) =>
                            event.name === "editoutput"
                                ? { outcome: "answered", value: `${event.payload.text} [plugin]` }
                                : { outcome: "answered", value: true },
                    },
                );
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(bodies.length).toBe(before + 1);
                const chat = await readChat(chaId);
                const reply = chat.data.message[1];
                // Lua first, then the plugin hook on the completed text, then the regex on the hook's answer.
                expect(texts(chat)).toEqual(["user:q", "char:Howdy there [lua] [plugin]"]);
                expect(chat.data.scriptstate?.$seen).toBe("yes");
                // The chunks are the raw text so far; the plugin hook ran once, on the completed text.
                const chunks = events.filter((event) => event.type === "chunk");
                const streamed = streamedTexts(events);
                // A chunk event for each paced chunk: the raw text so far, never an edited one (the stream's end
                // may send the final text once more).
                expect(streamed.slice(0, 3)).toEqual(["Hel", "Hello", "Hello there"]);
                expect(streamed.at(-1)).toBe("Hello there");
                expect(streamed.every((text) => !text.includes("[lua]"))).toBe(true);
                expect(callbacks(events, "editoutput").map((event) => event.payload)).toEqual([
                    { text: "Hello there [lua]" },
                ]);
                // The listeners get the reply's id and the speaker, after the edit hook; TTS carries the
                // raw result (the tab's `result`); the notification never carries the reply: the
                // server's sentence for the chat, and the same text goes out as Web Push to the
                // registered browser.
                expect(callbacks(events, "chatOutput").map((event) => event.payload)).toEqual([
                    { messageId: reply.chatId, speakerId: chaId },
                ]);
                expect(notices(events, "tts").map((event) => event.payload)).toEqual([{ chaId, text: "Hello there" }]);
                const notification = {
                    chaId,
                    chatId: "k",
                    title: "Risuai",
                    body: "Ann's message has been processed.",
                    url: `/chat/${chaId}/k`,
                    tag: notifications.completionNotificationTag(chaId, "k"),
                };
                expect(notices(events, "notification").map((event) => event.payload)).toEqual([notification]);
                await waitFor(() => pushes.length === 1);
                expect(pushes[0].endpoint).toBe(PUSH_ENDPOINT);
                expect(JSON.parse(pushes[0].payload)).toEqual({
                    title: notification.title,
                    body: notification.body,
                    url: notification.url,
                    tag: notification.tag,
                    icon: "/logo_192.png",
                    badge: "/logo_192.png",
                    revision: chat.revision,
                });
                expect(pushes[0].payload).not.toContain("Hello there");
                const editAt = indexOf(events, (e) => e.type === "callback" && e.name === "editoutput");
                const listenersAt = indexOf(events, (e) => e.type === "callback" && e.name === "chatOutput");
                const ttsAt = indexOf(events, (e) => e.type === "notice" && e.kind === "tts");
                const notificationAt = indexOf(events, (e) => e.type === "notice" && e.kind === "notification");
                expect(indexOf(events, (e) => e === chunks.at(-1))).toBeLessThan(editAt);
                expect(editAt).toBeLessThan(listenersAt);
                expect(listenersAt).toBeLessThan(ttsAt);
                expect(ttsAt).toBeLessThan(notificationAt);
                // The timings are written onto the reply, and the lock is released by the final write.
                expect(reply.generationInfo.stageTiming.stage3).toBeGreaterThanOrEqual(CHUNK_DELAY_MS);
                expect(terminal).toMatchObject({ messageId: reply.chatId });
                expect(await clientSetText(chaId, reply.chatId, "edited by the tab")).toBe(200);
                const removed = await api("/api/push/subscription", {
                    method: "DELETE",
                    body: JSON.stringify({ endpoint: PUSH_ENDPOINT }),
                });
                expect(removed.status).toBe(204);
            });
        },
        SLOW,
    );

    it(
        "a trigger's rewrite of the reply is written under its generation, every write after the stream claims its last chunk, and the listeners see the rewritten reply",
        async () => {
            const chaId = await seedCharacter({ name: "Ann", triggerscript: [rewriteTrigger("1", "Rewritten.")] });
            await withSettings({ ttsAutoSpeech: true }, async () => {
                providerState.answers = [{ chunks: ["Raw", " text"] }];
                const { events, terminal } = await job(
                    "send",
                    chaId,
                    {},
                    { hooks: { ...NO_GENERATION_HOOKS, chatOutput: true } },
                );
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                const chat = await readChat(chaId);
                const reply = chat.data.message[1];
                expect(texts(chat)).toEqual(["user:q", "char:Rewritten."]);
                expect(callbacks(events, "chatOutput").map((event) => event.payload)).toEqual([
                    { messageId: reply.chatId, speakerId: chaId },
                ]);
                // TTS reads the tab's `result` (the stream's last value), not the stored reply.
                expect(notices(events, "tts").map((event) => event.payload.text)).toEqual(["Raw text"]);
                // After the last chunk, every hydration that still lists the reply as streaming claims
                // that chunk, so a tab never puts streamed text over the processed write.
                const chunks = events.filter((event) => event.type === "chunk");
                const lastSeq = chunks.at(-1).seq;
                const after = events.slice(indexOf(events, (e) => e === chunks.at(-1)) + 1);
                const claims = chatRecords(after)
                    .flatMap((event) => event.streaming as { messageId: string; seq: number }[])
                    .filter((entry) => entry.messageId === reply.chatId)
                    .map((entry) => entry.seq);
                expect(claims.length).toBeGreaterThanOrEqual(2);
                expect(claims.every((seq) => seq === lastSeq)).toBe(true);
                // The rewritten reply reaches the tab as stored (a patch carries the reply's row on
                // every event: the job began its generation).
                expect(chatRecords(after).some((event) => storedText(event, reply.chatId) === "Rewritten.")).toBe(true);
                expect(await clientSetText(chaId, reply.chatId, "edited by the tab")).toBe(200);
            });
        },
        SLOW,
    );

    it(
        "a trigger that removes the reply ends the turn: no listeners, no TTS, no auto-continue, no igp, done without a message",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                triggerscript: [
                    trig("output", [ef("v2CutChat", { startType: "value", start: "0", endType: "value", end: "1" })]),
                ],
            });
            await withSettings(
                {
                    ttsAutoSpeech: true,
                    autoContinueChat: true,
                    igpPrompt: "<|im_start|>user<|im_sep|>Add a tag<|im_end|>",
                },
                async () => {
                    providerState.answers = [{ chunks: ["No end"] }];
                    const before = bodies.length;
                    const { events, terminal } = await job(
                        "send",
                        chaId,
                        {},
                        { hooks: { ...NO_GENERATION_HOOKS, chatOutput: true } },
                    );
                    expect(terminal).toEqual(expect.objectContaining({ type: "done" }));
                    expect((terminal as any).messageId).toBeUndefined();
                    expect((terminal as any).stopped).toBeUndefined();
                    expect(texts(await readChat(chaId))).toEqual(["user:q"]);
                    expect(callbacks(events, "chatOutput")).toHaveLength(0);
                    expect(notices(events, "tts")).toHaveLength(0);
                    expect(bodies.length).toBe(before + 1);
                },
            );
        },
        SLOW,
    );
});

describe("the non-streaming tail", () => {
    it("rejects a before-request hook answer that is not a message list", async () => {
        const chaId = await seedCharacter({ name: "Ann" });
        await withSettings({ useStreaming: false }, async () => {
            const before = bodies.length;
            const { events, terminal } = await job(
                "send",
                chaId,
                {},
                {
                    hooks: { ...NO_GENERATION_HOOKS, replacers: { beforeRequest: true, afterRequest: false } },
                    answerCallback: () => ({ outcome: "answered", value: {} }),
                },
            );
            expect(callbacks(events, "replacerbeforeRequest")).toHaveLength(1);
            expect(terminal).toMatchObject({
                type: "error",
                stage: "script",
                message: "The replacerbeforeRequest answer is not a message list",
            });
            expect(bodies).toHaveLength(before);
        });
    });

    it("fails the reply when a registered after-request hook answers null", async () => {
        const chaId = await seedCharacter({ name: "Ann" });
        await withSettings({ useStreaming: false }, async () => {
            providerState.answers = [{ chunks: ["Provider reply."] }];
            const { events, terminal } = await job(
                "send",
                chaId,
                {},
                {
                    hooks: { ...NO_GENERATION_HOOKS, replacers: { beforeRequest: false, afterRequest: true } },
                    answerCallback: () => ({ outcome: "answered", value: null }),
                },
            );
            expect(callbacks(events, "replacerafterRequest")).toMatchObject([{ payload: { text: "Provider reply." } }]);
            expect(terminal).toMatchObject({
                type: "error",
                stage: "script",
                message: "The replacerafterRequest hook failed",
            });
            expect(texts(await readChat(chaId))).toEqual(["user:q"]);
        });
    });

    it(
        "a continue runs editoutput once on the continued message plus the new text, stores the result, and keeps the reply open through the tail",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                messages: [
                    { role: "user", data: "q", chatId: "u1" },
                    { role: "char", data: "Again.", chatId: "r1" },
                ],
                customscript: [regex("more", "More", "MORE")],
                triggerscript: [
                    lua(`listenEdit('editOutput', function(id, data)
                        setChatVar(id, 'edits', tostring((tonumber(getChatVar(id, 'edits')) or 0) + 1))
                        return data
                    end)`),
                ],
            });
            await withSettings({ useStreaming: false, ttsAutoSpeech: true }, async () => {
                providerState.answers = [{ chunks: [" More text."] }];
                const { events, terminal } = await job(
                    "continue",
                    chaId,
                    {},
                    {
                        hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"], chatOutput: true },
                        answerCallback: (event) =>
                            event.name === "editoutput"
                                ? { outcome: "answered", value: event.payload.text }
                                : { outcome: "answered", value: true },
                    },
                );
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(events.filter((event) => event.type === "chunk")).toHaveLength(0);
                // Buffered continue runs `editoutput` once on the combined completed message, matching streaming.
                expect(callbacks(events, "editoutput").map((event) => event.payload.text)).toEqual([
                    "Again. More text.",
                ]);
                const chat = await readChat(chaId);
                expect(chat.data.scriptstate?.$edits).toBe("1");
                expect(texts(chat)).toEqual(["user:q", "char:Again. MORE text."]);
                expect(chat.data.message[1].chatId).toBe("r1");
                expect(callbacks(events, "chatOutput").map((event) => event.payload)).toEqual([
                    { messageId: "r1", speakerId: chaId },
                ]);
                // The non-streaming `result` is the processed text.
                expect(notices(events, "tts").map((event) => event.payload.text)).toEqual(["Again. MORE text."]);
                expect(terminal).toMatchObject({ messageId: "r1" });
                expect((terminal as any).alternatives).toBeUndefined();
                expect(await clientSetText(chaId, "r1", "edited by the tab")).toBe(200);
            });
        },
        SLOW,
    );
});

describe("rounds", () => {
    it("finishes a tiktoken special-token reply and IGP without an auto-continue round", async () => {
        const chaId = await seedCharacter({ name: "Ann" });
        await withSettings(
            {
                useStreaming: false,
                autoContinueChat: true,
                autoContinueMinTokens: 1000,
                igpPrompt: "<|im_start|>user<|im_sep|>Add a tag<|im_end|>",
            },
            async () => {
                providerState.answers = [{ chunks: ["Hello <|endoftext|> unfinished"] }, { chunks: [" #tag."] }];
                const before = bodies.length;
                const { terminal, events } = await job("send", chaId);
                expect(terminal).toMatchObject({ type: "done" });
                const reply = (await readChat(chaId)).data.message.at(-1);
                expect(reply.data).toBe("Hello <|endoftext|> unfinished #tag.");
                expect(terminal).toMatchObject({ messageId: reply.chatId });
                expect(bodies.slice(before)).toHaveLength(2);
                expect(bodies[before + 1].messages).toEqual([{ role: "user", content: "Add a tag" }]);
                expect(events.filter((event) => event.type === "accepted" && event.messageId)).toEqual([]);
            },
        );
    });

    it("fails the reply tail on an unrelated tokenizer error", async () => {
        const chaId = await seedCharacter({ name: "Ann" });
        const { runnerTokens } = harness;
        const count = runnerTokens.count.bind(runnerTokens);
        const failure = vi
            .spyOn(runnerTokens, "count")
            .mockImplementation((text, scope, signal) =>
                text === "Ordinary unfinished"
                    ? Promise.reject(new Error("tokenizer loader failed"))
                    : count(text, scope, signal),
            );
        try {
            await withSettings(
                {
                    useStreaming: false,
                    autoContinueChat: true,
                    igpPrompt: "<|im_start|>user<|im_sep|>Add a tag<|im_end|>",
                },
                async () => {
                    providerState.answers = [{ chunks: ["Ordinary unfinished"] }];
                    const before = bodies.length;
                    const { terminal } = await job("send", chaId);
                    expect(terminal).toMatchObject({
                        type: "error",
                        stage: "tail",
                        message: "tokenizer loader failed",
                    });
                    expect(bodies.slice(before)).toHaveLength(1);
                },
            );
        } finally {
            failure.mockRestore();
        }
    });

    it(
        "auto-continue is a continue round of the same reply; igp runs once, on the terminal reply, and appends the answer",
        async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            await withSettings(
                { autoContinueChat: true, igpPrompt: "<|im_start|>user<|im_sep|>Add a tag<|im_end|>" },
                async () => {
                    providerState.answers = [
                        { chunks: ["Hello there"] },
                        { chunks: [" friend."] },
                        { chunks: [" #tag"] },
                    ];
                    const before = bodies.length;
                    const { events, terminal } = await job("send", chaId);
                    expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                    const chat = await readChat(chaId);
                    expect(texts(chat)).toEqual(["user:q", "char:Hello there friend. #tag"]);
                    const reply = chat.data.message[1];
                    expect(terminal).toMatchObject({ messageId: reply.chatId });
                    // Three requests: the send, the continue, igp (the ChatML prompt, in the aux mode).
                    const sent = bodies.slice(before);
                    expect(sent).toHaveLength(3);
                    expect(sent[2].messages).toEqual([{ role: "user", content: "Add a tag" }]);
                    expect(sent[2].stream).toBeFalsy();
                    // The continue round takes the reply over: an `accepted` with its text so far.
                    expect(
                        events
                            .filter((event) => event.type === "accepted" && event.messageId)
                            .map((event) => [event.messageId, event.text]),
                    ).toEqual([
                        [reply.chatId, ""],
                        [reply.chatId, "Hello there"],
                    ]);
                    expect(notices(events, "alertToast")).toHaveLength(0);
                    expect(await clientSetText(chaId, reply.chatId, "edited by the tab")).toBe(200);
                },
            );
        },
        SLOW,
    );

    it.each([
        { name: "a streaming", useStreaming: true },
        { name: "a non-streaming", useStreaming: false },
    ])(
        "autoContinueMinTokens counts each token of the reply once with $name model",
        async ({ useStreaming }) => {
            const chaId = await seedCharacter({ name: "Ann" });
            await withSettings({ useStreaming, autoContinueMinTokens: 8 }, async () => {
                // Every word is one token: the reply holds 3, 6, then 9 tokens, so the third round is the last.
                providerState.answers = [
                    { chunks: ["one two three"] },
                    { chunks: [" four five six"] },
                    { chunks: [" seven eight nine"] },
                ];
                const before = bodies.length;
                const { terminal } = await job("send", chaId);
                providerState.answers = [];
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(bodies.length).toBe(before + 3);
                expect(texts(await readChat(chaId))).toEqual([
                    "user:q",
                    "char:one two three four five six seven eight nine",
                ]);
            });
        },
        SLOW,
    );

    it(
        "a continue round whose request fails ends the job as that request's failure (the round's own request stage and id), with the first round's text stored",
        async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            await withSettings({ autoContinueChat: true }, async () => {
                // The request layer retries a 500: every attempt of the round fails.
                providerState.answers = [
                    { chunks: ["Hello there"] },
                    ...Array.from({ length: 6 }, () => ({ chunks: [], status: 500 })),
                ];
                const before = bodies.length;
                const { body, terminal } = await job("send", chaId);
                providerState.answers = [];
                expect(terminal, JSON.stringify(terminal)).toMatchObject({
                    type: "error",
                    status: 500,
                    reason: "failed",
                    stage: "request",
                });
                // The send, then the continue round's attempts (the request layer retries a 500).
                expect(bodies.length).toBeGreaterThanOrEqual(before + 2);
                const rows = (await api(`/api/request-history?jobId=${encodeURIComponent(body.jobId)}`)).body.items as {
                    id: string;
                    status: string;
                }[];
                expect(rows.filter((row) => row.status === "success")).toHaveLength(1);
                const errored = rows.filter((row) => row.status === "error");
                expect(errored.length).toBeGreaterThanOrEqual(1);
                // Newest first: the last attempt is the one the event names.
                expect((terminal as any).requestId).toBe(errored[0].id);
                const chat = await readChat(chaId);
                expect(texts(chat)).toEqual(["user:q", "char:Hello there"]);
                expect(await clientSetText(chaId, chat.data.message[1].chatId, "edited by the tab")).toBe(200);
            });
        },
        SLOW,
    );

    it(
        "an igp prompt that is not ChatML is an error notice and no request",
        async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            await withSettings({ igpPrompt: "plain text" }, async () => {
                providerState.answers = [{ chunks: ["Fine."] }];
                const before = bodies.length;
                const { events, terminal } = await job("send", chaId);
                expect(terminal?.type).toBe("done");
                expect(bodies.length).toBe(before + 1);
                expect(notices(events, "alertError").map((event) => event.payload.message)).toEqual([
                    "The IGP prompt is not ChatML",
                ]);
                expect(texts(await readChat(chaId))).toEqual(["user:q", "char:Fine."]);
            });
        },
        SLOW,
    );

    it(
        "an igp answer cut off at a token limit is an error notice with the setting to raise, while a cut reply stays as it is",
        async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            const igpPrompt = "<|im_start|>user<|im_sep|>Add a tag<|im_end|>";
            await withSettings({ useStreaming: false, igpPrompt }, async () => {
                providerState.answers = [
                    { chunks: ["A long st"], finishReason: "length" },
                    { chunks: [" #ta"], finishReason: "length" },
                ];
                const before = bodies.length;
                const { events, terminal } = await job("send", chaId);
                expect(terminal?.type).toBe("done");
                expect(bodies.length).toBe(before + 2);
                expect(texts(await readChat(chaId))).toEqual(["user:q", "char:A long st"]);
                expect(notices(events, "alertError").map((event) => event.payload.message)).toEqual([
                    'The answer to the IGP Prompt was cut off at the output limit, so it was not added to the reply. Raise "Max Response Size" in the prompt preset.',
                ]);
            });
        },
        SLOW,
    );

    it(
        "the cap: after 8 rounds the requested round is suppressed with one toast, and the terminal tail runs on the reply as it stands",
        async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            await withSettings({ autoContinueChat: true, notification: true }, async () => {
                providerState.fallback = { chunks: [" more"] };
                const before = bodies.length;
                const { events, terminal } = await job("send", chaId);
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(bodies.length).toBe(before + 9);
                const chat = await readChat(chaId);
                expect(texts(chat)).toEqual(["user:q", `char:${Array(9).fill("more").join(" ")}`]);
                expect(notices(events, "alertToast").map((event) => event.payload.message)).toEqual([
                    "Auto-continue and resend stopped after 8 rounds",
                ]);
                // The terminal tail ran once, after the cap.
                expect(notices(events, "notification")).toHaveLength(1);
                expect(terminal).toMatchObject({ messageId: chat.data.message[1].chatId });
                expect(await clientSetText(chaId, chat.data.message[1].chatId, "edited by the tab")).toBe(200);
            });
        },
        SLOW,
    );

    it(
        "a trigger's sendAIprompt is a fresh send of the same speaker; igp runs only on the last reply",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                triggerscript: [
                    trig("output", [
                        ef("v2If", { source: "resent", condition: "!=", targetType: "value", target: "1" }),
                        ef("v2SetVar", { var: "resent", operator: "=", ...v("1") }, 1),
                        ef("v2SendAIprompt", {}, 1),
                        ef("v2EndIndent", { endOfLoop: false }, 1),
                    ]),
                ],
            });
            await withSettings({ igpPrompt: "<|im_start|>user<|im_sep|>Add a tag<|im_end|>" }, async () => {
                providerState.answers = [{ chunks: ["First."] }, { chunks: ["Second."] }, { chunks: [" #tag"] }];
                const before = bodies.length;
                const { terminal } = await job("send", chaId);
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(bodies.length).toBe(before + 3);
                const chat = await readChat(chaId);
                expect(texts(chat)).toEqual(["user:q", "char:First.", "char:Second. #tag"]);
                expect(chat.data.message[1].chatId).not.toBe(chat.data.message[2].chatId);
                expect(terminal).toMatchObject({ messageId: chat.data.message[2].chatId });
                expect(await clientSetText(chaId, chat.data.message[1].chatId, "edited by the tab")).toBe(200);
            });
        },
        SLOW,
    );

    it(
        "an empty editoutput result is computed again on every round with its @@emo effect (the tab's cache condition)",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                customscript: [regex("emo", "x", "@@emo happy"), regex("blank", "x", "")],
                extra: { viewScreen: "emotion", emotionImages: [["happy", "happy.png"]] },
            });
            await withSettings({ autoContinueChat: true, emotionProcesser: "submodel" }, async () => {
                providerState.fallback = { chunks: ["x"] };
                const before = bodies.length;
                const { events, terminal } = await job("send", chaId);
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                // Nine rounds of "x" at the same reply index, each with its emotion effect; the regex
                // emotion counts as shown, so the terminal round makes no emotion-mode request.
                expect(bodies.length).toBe(before + 9);
                expect(notices(events, "emotion").map((event) => event.payload)).toEqual(
                    Array(9).fill({ chaId, name: "happy", image: "happy.png" }),
                );
                expect(texts(await readChat(chaId))).toEqual(["user:q", "char:"]);
            });
        },
        SLOW,
    );
});

describe("inlays and the image view", () => {
    it(
        "the emotion inlay view rewrites the emotion tag",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                extra: { inlayViewScreen: true, viewScreen: "emotion", emotionImages: [["joy", "joy.png"]] },
            });
            providerState.answers = [{ chunks: ['Hi <Emotion="joy"> there.'] }];
            const { events, terminal } = await job("send", chaId);
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(texts(await readChat(chaId))).toEqual(["user:q", "char:Hi {{emotion::joy}} there."]);
            // The inlay view: no automatic emotion mode.
            expect(notices(events, "emotion")).toHaveLength(0);
        },
        SLOW,
    );

    it(
        "the image inlay view shows [Generating...] at once, asks one generateImage callback per command one after the other, and removes a command whose image failed",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                extra: {
                    inlayViewScreen: true,
                    viewScreen: "imggen",
                    newGenData: {
                        prompt: "best, {{slot}}",
                        negative: "neg",
                        instructions: "",
                        emotionInstructions: "",
                    },
                },
            });
            providerState.answers = [{ chunks: ['A <ImgGen="cat"> and {{ImgGen="dog"}} end.'] }];
            const placeholder = "A [Generating...] and [Generating...] end.";
            const asked: unknown[] = [];
            const { events, terminal } = await job(
                "send",
                chaId,
                {},
                {
                    answerCallback: async (event) => {
                        asked.push(event.payload);
                        if (event.payload.prompt === "best, cat") {
                            // Hold the first answer until a separate read sees both pending images.
                            expect(texts(await readChat(chaId))).toEqual(["user:q", `char:${placeholder}`]);
                            expect(asked).toHaveLength(1);
                            return { outcome: "answered", value: { id: "inlay-cat" } };
                        }
                        return { outcome: "failed", failure: "hook", error: "no image" };
                    },
                },
            );
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(callbacks(events).map((event) => event.name)).toEqual(["generateImage", "generateImage"]);
            expect(asked).toEqual([
                { prompt: "best, cat", negative: "neg", characterId: chaId },
                { prompt: "best, dog", negative: "neg", characterId: chaId },
            ]);
            const chat = await readChat(chaId);
            expect(texts(chat)).toEqual(["user:q", "char:A {{inlay::inlay-cat}} and  end."]);
            // The owner also saw the placeholders in a chat update.
            const generating = chatRecords(events).map((event) => storedText(event, chat.data.message[1].chatId));
            expect(generating).toContain(placeholder);
            expect(await clientSetText(chaId, chat.data.message[1].chatId, "edited by the tab")).toBe(200);
        },
        SLOW,
    );

    it.each([
        {
            name: "a streamed reply is stopped during the second one",
            useStreaming: true,
            stop: true,
            terminal: { reason: "aborted" },
        },
        {
            name: "a buffered reply is stopped during the second one",
            useStreaming: false,
            stop: true,
            terminal: { reason: "aborted" },
        },
        {
            name: "the second answer names a picture that is not stored",
            useStreaming: false,
            stop: false,
            terminal: { message: "The client answered an image inlay that is not stored" },
        },
    ])(
        "keeps the finished picture and the open image commands when $name",
        async ({ useStreaming, stop, terminal: expected }) => {
            const chaId = await seedCharacter({
                name: "Ann",
                extra: {
                    inlayViewScreen: true,
                    viewScreen: "imggen",
                    newGenData: { prompt: "{{slot}}", negative: "", instructions: "", emotionInstructions: "" },
                },
            });
            await withSettings({ useStreaming }, async () => {
                providerState.answers = [{ chunks: ['A <ImgGen="cat">, <ImgGen="bird"> and {{ImgGen="dog"}} end.'] }];
                const { terminal } = await job(
                    "send",
                    chaId,
                    {},
                    {
                        answerCallback: (event) => {
                            if (event.payload.prompt === "cat") {
                                return { outcome: "answered", value: { id: "inlay-cat" } };
                            }
                            const jobs = harness.generationJobs;
                            if (stop) jobs.abort(jobs.generationSnapshot()[0].jobId, "tab");
                            return { outcome: "answered", value: { id: "not-stored" } };
                        },
                    },
                );
                expect(terminal).toMatchObject({ type: "error", ...expected });
                expect(texts(await readChat(chaId))).toEqual([
                    "user:q",
                    'char:A {{inlay::inlay-cat}}, <ImgGen="bird"> and {{ImgGen="dog"}} end.',
                ]);
            });
        },
        SLOW,
    );

    // The channel reads the clock when an answer arrives, so moving the date stands for the wait.
    it.each([
        { taking: "over a minute", ms: 61_000, variable: "{{inlay::inlay-cat}}", shown: "{{inlay::inlay-cat}}" },
        { taking: "over five minutes", ms: 5 * 60_000 + 1, variable: "null", shown: "" },
    ])(
        "an output trigger's image and an image command, each taking $taking, become '$variable' and '$shown', and the send completes",
        async ({ ms, variable, shown }) => {
            const chaId = await seedCharacter({
                name: "Ann",
                triggerscript: [
                    trig("output", [
                        ef("v2ImgGen", { ...v("trigger"), negValue: "", negValueType: "value", outputVar: "img" }),
                    ]),
                ],
                extra: {
                    inlayViewScreen: true,
                    viewScreen: "imggen",
                    newGenData: { prompt: "{{slot}}", negative: "", instructions: "", emotionInstructions: "" },
                },
            });
            providerState.answers = [{ chunks: ['A <ImgGen="command"> end.'] }];
            vi.useFakeTimers({ toFake: ["Date"] });
            try {
                const { events, terminal } = await job(
                    "send",
                    chaId,
                    {},
                    {
                        answerCallback: () => {
                            vi.setSystemTime(Date.now() + ms);
                            return { outcome: "answered", value: { id: "inlay-cat" } };
                        },
                    },
                );
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(callbacks(events).map((event) => event.payload.prompt)).toEqual(["trigger", "command"]);
                const chat = await readChat(chaId);
                expect(chat.data.scriptstate?.$img).toBe(variable);
                expect(texts(chat)).toEqual(["user:q", `char:A ${shown} end.`]);
            } finally {
                vi.useRealTimers();
            }
        },
        SLOW,
    );

    it(
        "the image view asks an imggen callback with the last user message and the character messages after it; a failed one is logged and the send completes",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                messages: [
                    { role: "char", data: "Older.", chatId: "c0" },
                    { role: "user", data: "Show me", chatId: "u1" },
                    { role: "char", data: "Earlier\nreply.", chatId: "c1" },
                ],
                extra: {
                    viewScreen: "imggen",
                    newGenData: {
                        prompt: "best, {{slot}}",
                        negative: "neg",
                        instructions: "Describe.",
                        emotionInstructions: "",
                    },
                },
            });
            providerState.answers = [{ chunks: ["Pic."] }];
            const shown = await job(
                "send",
                chaId,
                {},
                { answerCallback: () => ({ outcome: "answered", value: true }) },
            );
            expect(shown.terminal?.type, JSON.stringify(shown.terminal)).toBe("done");
            expect(callbacks(shown.events).map((event) => [event.name, event.payload])).toEqual([
                [
                    "imggen",
                    { characterId: chaId, text: "user: Show me \ncharacter: Earlier reply. \ncharacter: Pic. \n" },
                ],
            ]);
            providerState.answers = [{ chunks: ["Again."] }];
            const failed = await job(
                "send",
                chaId,
                {},
                { answerCallback: () => ({ outcome: "failed", failure: "hook", error: "no provider" }) },
            );
            expect(failed.terminal?.type, JSON.stringify(failed.terminal)).toBe("done");
            const chat = await readChat(chaId);
            expect(texts(chat).slice(-2)).toEqual(["char:Pic.", "char:Again."]);
            expect(await clientSetText(chaId, chat.data.message.at(-1).chatId, "edited by the tab")).toBe(200);
        },
        SLOW,
    );
});

describe("the emotion modes", () => {
    const EMOTIONS = [
        ["happy", "happy.png"],
        ["sad", "sad.png"],
        ["angry", "angry.png"],
        ["calm", "calm.png"],
        ["bored", "bored.png"],
    ];
    const history = (chaId: string, names: string[]) => ({ [chaId]: names });

    it(
        "the submodel mode: the four-message request with the biases from the history trimmed to four, the exact, contained, and no-match answers; a failed request is shown and ends the turn before the timing write",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                extra: { viewScreen: "emotion", emotionImages: EMOTIONS },
            });
            await withSettings({ emotionProcesser: "submodel" }, async () => {
                const five = ["happy", "sad", "angry", "calm", "bored"];
                providerState.answers = [{ chunks: ["Fine."] }, { chunks: ["Calm"] }];
                let before = bodies.length;
                const exact = await job("send", chaId, {}, { emotions: history(chaId, five) });
                expect(exact.terminal?.type, JSON.stringify(exact.terminal)).toBe("done");
                expect(bodies.length).toBe(before + 2);
                const request = bodies.at(-1);
                expect(request.max_tokens).toBe(30);
                expect(request.messages).toHaveLength(4);
                expect(request.messages[0].content).toMatch(/output only one word\.$/);
                expect(request.messages[3]).toEqual({ role: "user", content: "Fine." });
                // The oldest of five is dropped before scoring: its tokens keep the list's +10, the other
                // four take the penalties 5, 10, 15, 20.
                const biases = new Set(Object.values(request.logit_bias as Record<string, number>));
                expect([...biases].sort((a, b) => a - b)).toEqual([-10, -5, 0, 5, 10]);
                expect(notices(exact.events, "emotion").map((event) => event.payload)).toEqual([
                    { chaId, name: "calm", image: "calm.png" },
                ]);
                let chat = await readChat(chaId);
                // The mode ends the turn before the last generation-info write (the tab's early return).
                expect(chat.data.message.at(-1).generationInfo.stageTiming.stage3).toBe(0);
                expect(await clientSetText(chaId, chat.data.message.at(-1).chatId, "edited by the tab")).toBe(200);

                providerState.answers = [{ chunks: ["Fine."] }, { chunks: ["I feel rather SAD today"] }];
                const contained = await job("send", chaId, {}, { emotions: history(chaId, []) });
                expect(contained.terminal?.type).toBe("done");
                expect(notices(contained.events, "emotion").map((event) => event.payload.name)).toEqual(["sad"]);
                // No recent emotion: no penalty, every token at +10.
                expect(new Set(Object.values(bodies.at(-1).logit_bias as Record<string, number>))).toEqual(
                    new Set([10]),
                );

                providerState.answers = [{ chunks: ["Fine."] }, { chunks: ["nothing fits"] }];
                const none = await job("send", chaId);
                expect(none.terminal?.type).toBe("done");
                expect(notices(none.events, "emotion")).toHaveLength(0);
                expect(notices(none.events, "alertError")).toHaveLength(0);

                // The emotion request fails (its retries too): the error is shown, the send is done.
                providerState.answers = [{ chunks: ["Fine."] }];
                providerState.fallback = { chunks: [], status: 500 };
                before = bodies.length;
                const failed = await job("send", chaId);
                expect(failed.terminal?.type, JSON.stringify(failed.terminal)).toBe("done");
                expect(bodies.length).toBeGreaterThanOrEqual(before + 2);
                expect(notices(failed.events, "emotion")).toHaveLength(0);
                expect(notices(failed.events, "alertError")).toHaveLength(1);
                chat = await readChat(chaId);
                expect(texts(chat).at(-1)).toBe("char:Fine.");
                expect(await clientSetText(chaId, chat.data.message.at(-1).chatId, "edited by the tab")).toBe(200);
            });
        },
        SLOW,
    );

    it(
        "the emotion request and the image view get no comment and no hidden key, which the messages keep",
        async () => {
            const calls = "{{comment::note to self}}{{hidden_key::dragon}}";
            const messages = [{ role: "user", data: `Show me${calls}.`, chatId: "u" }];
            const kept = [`user:Show me${calls}.`, `char:Fine${calls}.`];
            await withSettings({ emotionProcesser: "submodel" }, async () => {
                const extra = { viewScreen: "emotion", emotionImages: EMOTIONS };
                const chaId = await seedCharacter({ name: "Ann", messages, extra });
                providerState.answers = [{ chunks: [`Fine${calls}.`] }, { chunks: ["calm"] }];
                const { terminal } = await job("send", chaId);
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(bodies.at(-1).messages[3]).toEqual({ role: "user", content: "Fine." });
                expect(texts(await readChat(chaId))).toEqual(kept);
            });
            const chaId = await seedCharacter({ name: "Ann", messages, extra: { viewScreen: "imggen" } });
            providerState.answers = [{ chunks: [`Fine${calls}.`] }];
            const { events } = await job(
                "send",
                chaId,
                {},
                { answerCallback: () => ({ outcome: "answered", value: true }) },
            );
            expect(callbacks(events).map((event) => event.payload.text)).toEqual([
                "user: Show me. \ncharacter: Fine. \n",
            ]);
            expect(texts(await readChat(chaId))).toEqual(kept);
        },
        SLOW,
    );

    it(
        "the embedding mode ranks by the dot product with the recency penalty on the history trimmed to four",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                extra: {
                    viewScreen: "emotion",
                    emotionImages: [
                        ["near", "near.png"],
                        ["mid", "mid.png"],
                        ["far", "far.png"],
                    ],
                },
            });
            await withSettings({ emotionProcesser: "embedding" }, async () => {
                providerState.answers = [{ chunks: ["Fine."] }];
                let before = bodies.length;
                const fresh = await job("send", chaId);
                expect(fresh.terminal?.type, JSON.stringify(fresh.terminal)).toBe("done");
                // No request of the provider for this mode.
                expect(bodies.length).toBe(before + 1);
                expect(notices(fresh.events, "emotion").map((event) => event.payload)).toEqual([
                    { chaId, name: "near", image: "near.png" },
                ]);
                // Five recent "near": the oldest is dropped, the four left cost 2+3+4+5 over 200 = 0.07,
                // so "near" (1 - 0.07 = 0.93) still beats "mid" (0.927). All five would cost 0.075.
                providerState.answers = [{ chunks: ["Fine."] }];
                const penalized = await job("send", chaId, {}, { emotions: history(chaId, Array(5).fill("near")) });
                expect(penalized.terminal?.type).toBe("done");
                expect(notices(penalized.events, "emotion").map((event) => event.payload.name)).toEqual(["near"]);
                expect(bodies.length).toBe(before + 2);
                const chat = await readChat(chaId);
                expect(chat.data.message.at(-1).generationInfo.stageTiming.stage3).toBe(0);
                expect(await clientSetText(chaId, chat.data.message.at(-1).chatId, "edited by the tab")).toBe(200);
            });
        },
        SLOW,
    );

    it("the route bounds context.client.emotions", async () => {
        const chaId = await seedCharacter({ name: "Ann" });
        const tooMany = await job("send", chaId, {}, { emotions: history(chaId, Array(6).fill("happy")) });
        expect(tooMany.status).toBe(400);
        expect(tooMany.body.error).toMatch(/context\.client\.emotions/);
        const notNames = await job("send", chaId, {}, { emotions: { [chaId]: [1] as unknown as string[] } });
        expect(notNames.status).toBe(400);
        const notAMap = await job("send", chaId, {}, { emotions: ["happy"] as unknown as Record<string, string[]> });
        expect(notAMap.status).toBe(400);
    });
});
