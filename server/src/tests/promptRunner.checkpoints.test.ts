// @vitest-environment node
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { ChatGroup, ChatRecord } from "../../../shared/chats.ts";
import { parseContextReport } from "../../../shared/contextReport.ts";
import {
    job,
    patchProviders,
    readChat,
    runPromptJob,
    runnerFeed,
    runnerStore,
    seedCharacter,
    server,
    socketOpen,
    streamedTexts,
} from "./promptRunnerHarness.ts";

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    onTestFinished(() => {
        vi.useRealTimers();
    });
});

const question = { role: "user", chatId: "u", data: "Question." };

function provideReply(stream: boolean, text = "Reply.") {
    const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementationOnce(async () => {
        await socketOpen;
        vi.setSystemTime(Date.now() + 17);
        if (!stream) return { type: "success", result: text };
        return {
            type: "streaming",
            result: new ReadableStream<Record<string, string>>({
                start(controller) {
                    controller.enqueue({ "0": text });
                    controller.close();
                },
            }),
        };
    });
    onTestFinished(() => upstream.mockRestore());
}

it.each([
    { mode: "typed input", context: { input: "Cross the bridge.", userMessageId: "cross" } },
    { mode: "a reply only", context: {} },
])("a send with $mode clears saved suggestions on its first append without a tab", async ({ context }) => {
    const messages = [question, { role: "char", chatId: "r", data: "You see a bridge." }];
    const chaId = await seedCharacter({
        name: "Ann",
        messages,
        chat: { suggestMessages: ["Ask about the bridge."] },
    });
    let firstAppend: ChatRecord | undefined;
    let announcedRevision: string | null = null;
    onTestFinished(
        runnerFeed.subscribe((event) => {
            if (firstAppend || event.type !== "change") return;
            const change = event.changes.chats.find((chat) => chat.characterId === chaId && chat.id === "k");
            if (!change) return;
            const stored = runnerStore.readChatSource(chaId, "k");
            if (!stored.data || stored.data.message.length <= messages.length) return;
            firstAppend = stored;
            announcedRevision = change.revision;
        }),
    );
    provideReply(true, "The bridge collapses.");
    expect(await runPromptJob("send", chaId, context)).toMatchObject({ type: "done" });
    const added = context.input
        ? { role: "user", chatId: context.userMessageId, data: context.input }
        : { role: "char", chatId: expect.any(String) };
    expect(firstAppend).toMatchObject({
        revision: announcedRevision,
        data: { message: [...messages, added], suggestMessages: [] },
    });

    const tail = runnerStore.readRefs([], {
        chatWindows: [{ characterId: chaId, id: "k", limit: 30, omitHeavyMeta: true }],
    }).chatWindows![0].data!;
    expect(tail.message.at(-1)).toMatchObject({ role: "char", data: "The bridge collapses." });
    expect(tail.suggestMessages).toEqual([]);
});

it("keeps suggestions and the chat revision across a prompt preview", async () => {
    const suggestMessages = ["Ask about the bridge."];
    // A previous assembly already saved the first kept prompt entry.
    const chaId = await seedCharacter({
        name: "Ann",
        messages: [question],
        chat: { suggestMessages, lastMemory: "NewChat" },
    });
    const revision = runnerStore.chatRevision(chaId, "k");
    expect(await runPromptJob("preview", chaId)).toMatchObject({ type: "done" });
    expect(await readChat(chaId)).toMatchObject({ revision, data: { suggestMessages } });
});

it.each([
    { mode: "buffered", useStreaming: false, halfStreaming: false },
    { mode: "streamed", useStreaming: true, halfStreaming: false },
    { mode: "quiet", useStreaming: false, halfStreaming: true },
])("finalizes the $mode reply with timings and emits job updates", async ({ useStreaming, halfStreaming }) => {
    await patchProviders({ useStreaming, halfStreaming });
    const chaId = await seedCharacter({ name: "Ann", messages: [question] });
    provideReply(useStreaming || halfStreaming);

    const { events, terminal } = await job("send", chaId);
    const chat = await readChat(chaId);
    const reply = chat.data.message.at(-1);
    expect(terminal).toMatchObject({ type: "done", messageId: reply.chatId, revision: chat.revision });
    expect(reply).toMatchObject({ data: "Reply.", generationInfo: { stageTiming: { stage3: 17 } } });

    expect(streamedTexts(events).map((chunk) => chunk.text)).toEqual(useStreaming ? ["Reply."] : []);
    const patches = events.filter((event) => event.type === "chatPatch");
    expect(patches.at(-1)).toMatchObject({ revision: chat.revision, streaming: [] });
});

it("claims a completed stream even when punctuation trimming leaves the stored text unchanged", async () => {
    await patchProviders({ useStreaming: true, removeIncompleteResponse: true });
    const chaId = await seedCharacter({ name: "Ann", messages: [question] });
    provideReply(true, "unfinished");
    const { events, terminal } = await job("send", chaId);
    expect(terminal).toMatchObject({ type: "done" });
    const claims = events.filter((event) => event.type === "chatPatch").flatMap((event) => event.streaming);
    expect(claims.at(-1)).toMatchObject({ seq: 1 });
    expect((await readChat(chaId)).data.message.at(-1).data).toBe("");
});

it("retains the current context report and timings when retrying a streamed Continue's final write", async () => {
    await patchProviders({ useStreaming: true });
    const chaId = await seedCharacter({
        name: "Ann",
        messages: [question, { role: "char", chatId: "r", data: "Earlier. " }],
    });
    provideReply(true);
    const apply = runnerStore.applyChanges;
    let attempts = 0;
    const writes = vi.spyOn(runnerStore, "applyChanges").mockImplementation((changes, options) => {
        const groups = (changes.chats ?? []) as ChatGroup[];
        if (groups.some((group) => group.ops.some((op) => op.op === "setMessage" && op.generation?.final))) {
            if (++attempts === 1) throw new Error("Could not close reply");
        }
        return apply(changes, options);
    });
    onTestFinished(() => writes.mockRestore());

    const { terminal } = await job("continue", chaId, { continueMessageId: "r" });
    expect(terminal).toMatchObject({ type: "error", message: "Could not close reply" });
    expect(attempts).toBe(2);
    const reply = (await readChat(chaId)).data.message.at(-1);
    expect(reply).toMatchObject({ data: "Earlier. Reply.", generationInfo: { stageTiming: { stage3: 17 } } });
    expect(parseContextReport(reply.generationInfo.context)).toMatchObject({ maxContext: 4000 });
});

it("skips the memoryTrim question when memoryTrimAck matches the owner's supaMemoryOnCount", async () => {
    await patchProviders({ useStreaming: false, halfStreaming: false });
    const chaId = await seedCharacter({
        name: "Ann",
        extra: { supaMemory: false, supaMemoryOnCount: 3 },
        chat: { memoryMode: "hypaV3", memoryEnabled: false, memoryTrimAck: 3 },
        messages: [{ role: "char", chatId: "old", data: " word".repeat(4100) }, question],
    });
    provideReply(false);

    const { events, terminal } = await job("send", chaId);
    expect(terminal).toMatchObject({ type: "done" });
    expect(events.filter((event) => event.type === "question" && event.kind === "memoryTrim")).toEqual([]);
    expect((await readChat(chaId)).data).toMatchObject({ lastMemory: "u", memoryTrimAck: 3 });
});
