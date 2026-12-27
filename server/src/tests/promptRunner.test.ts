// @vitest-environment node
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi, type MockInstance } from "vitest";
import { type GenerationEvent, NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import type { RequestInterception } from "../../../shared/llm/interception.ts";
import type { ChangeFeedEvent } from "../data/changeFeed.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { storedTranslation } from "../../../shared/translation/messageTranslation.ts";
import { parseContextReport } from "../../../shared/contextReport.ts";
import { tokenizerIdentityKey } from "../../../shared/tokenizerChoice.ts";
import { AIACCESS_TOOLS } from "../../../shared/mcp/aiaccess.ts";
import { LLMFormat, LLMTokenizer } from "../../../shared/llm.ts";
import type { MemoryEvent } from "../../../shared/structuredMemory.ts";
import { DICE_TOOLS } from "../mcp/dice.ts";
import * as jobTools from "../mcp/jobTools.ts";
import { createTokenizers } from "../prompt/tokenizers/index.ts";
import { createTokenCounter, GOOGLE_COUNT_MAX_CONCURRENT, type TokenCountScope } from "../prompt/tokens.ts";
import * as localModels from "../prompt/transformers.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import { UNHURRIED_SCRIPT_WORKERS } from "./unhurriedLimits.ts";
import {
    REPO_ROOT,
    SLOW,
    deferred,
    cleanupOnce,
    providerState,
    socketOpen,
    bodies,
    runnerStore,
    runnerTokens,
    runnerFeed,
    runPromptJob,
    rootDir,
    server,
    transformers,
    presetId,
    modelPresetId,
    profileId,
    personaId,
    api,
    single,
    batch,
    patchSection,
    patchProviders,
    patchPreset,
    v,
    ef,
    trig,
    overBudgetLore,
    rejectedLore,
    prepareLoreBudgetJob,
    seedCharacter,
    readChat,
    texts,
    clientSetText,
    job,
    streamedTexts,
    notices,
} from "./promptRunnerHarness.ts";

// A send as a server job end to end (`server/src/prompt/runner.ts` `runPromptJob`,
// `server/src/prompt/scripts.ts`, `server/src/jobs/runSetup.ts`) on a real listening server with the
// default runner, the real worker pool (the regex scripts task, Lua), the production bindings, the
// job channel, and a fake OpenAI-compatible provider (SSE and JSON). The input stage (the input
// trigger, `editinput` through the worker, the plugin hook as a callback, the user message under its
// id, the retry that skips it, the id of another role refused); the streamed reply (chunks,
// `accepted`, `done`, the stored raw text and its generation info, the job's timed stages and meters in
// its request history row, the lock released); a continue extending its message while a Lua `editRequest` write to it is refused; the
// checkpoint timer during a stalled stream and the text kept on abort; a non-streaming reply; a failing provider as the job's
// error or, with `inlayErrorResponse`, a stopped send; a start trigger's stop; the request trigger's
// effect limit ending the job before any provider call; `previewPrompt` and `preview`; `presetChain`
// (the input stage on the admitted preset, the pick for the prompt and later callbacks, a missing
// name's toast); and the route's `userMessageId` rule. The assembled prompt's parity is the golden in
// `assemble.test.ts`; the worker task's bounds are in `regexScriptsTask.test.ts`.

const inProcessBatch: typeof batch = (body) =>
    api("/api/resources/batch", { method: "POST", body: JSON.stringify(body) }, (url, init) =>
        server.app.request(url, init),
    );

/** The request history rows of a job, newest first (the error event names the failed one). */
const historyOf = async (jobId: string) =>
    (await api(`/api/request-history?jobId=${encodeURIComponent(jobId)}`)).body.items as {
        id: string;
        status: string;
        providerCode: string | null;
        source: string;
    }[];

it.each(["buffered", "streaming"] as const)(
    "stops an empty Continue targeting an existing user row before taking a lock or calling a %s provider",
    async (mode) => {
        const messages = [
            { role: "user", chatId: "question", data: "Question." },
            { role: "char", chatId: "reply", data: "Earlier reply." },
            { role: "user", chatId: "placeholder", data: "*says nothing*" },
        ];
        const chaId = await seedCharacter({ name: "Ann", messages }, inProcessBatch);
        const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementationOnce(async () =>
            mode === "buffered"
                ? { type: "success", result: " More." }
                : {
                      type: "streaming",
                      result: new ReadableStream<Record<string, string>>({
                          start(controller) {
                              controller.enqueue({ "0": " More." });
                              controller.close();
                          },
                      }),
                  },
        );
        onTestFinished(() => upstream.mockRestore());
        const locks = vi.fn();
        onTestFinished(
            runnerFeed.subscribe((event) => {
                if (event.type !== "change") return;
                for (const chat of event.streaming ?? []) {
                    if (chat.characterId === chaId && chat.streaming.length) locks(chat.streaming);
                }
            }),
        );

        const terminal = await runPromptJob("continue", chaId, { continueMessageId: "placeholder" });

        expect.soft(terminal).toMatchObject({ type: "done", stopped: true });
        expect.soft(upstream).not.toHaveBeenCalled();
        expect.soft(locks).not.toHaveBeenCalled();
        const chat = runnerStore.readRefs([], { chats: [{ characterId: chaId, id: "k" }] }).chats[0].data!;
        expect(chat.message.map(({ role, chatId, data }) => ({ role, chatId, data }))).toEqual(messages);
    },
);

const branchMarker = {
    role: "char",
    chatId: "marker",
    data: "{{specialcomment::branchedfrom::source::Source chat::reply::}}",
    isComment: true,
    disabled: true,
};

it.each([
    { target: "the branch marker", row: branchMarker, context: { continueMessageId: "marker" } },
    {
        target: "an enabled comment",
        row: { ...branchMarker, disabled: false },
        context: { continueMessageId: "marker" },
    },
    {
        target: "a disabled reply",
        row: { ...branchMarker, isComment: false },
        context: { continueMessageId: "marker" },
    },
    {
        target: "a reply before a history reset",
        row: { ...branchMarker, disabled: "allBefore" },
        context: { continueMessageId: "reply" },
    },
    { target: "a user turn behind a branch marker", row: { role: "user", chatId: "next", data: "Next." }, context: {} },
])("stops Continue targeting $target before generation", async ({ row, context }) => {
    const messages = [
        { role: "char", chatId: "reply", data: "Earlier reply." },
        row,
        { ...branchMarker, chatId: "last-marker" },
    ];
    const chaId = await seedCharacter({ name: "Ann", messages }, inProcessBatch);
    const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockResolvedValueOnce({
        type: "success",
        result: " More.",
    });
    onTestFinished(() => upstream.mockRestore());

    expect(await runPromptJob("continue", chaId, context)).toMatchObject({ type: "done", stopped: true });
    expect(upstream).not.toHaveBeenCalled();
    const chat = runnerStore.readRefs([], { chats: [{ characterId: chaId, id: "k" }] }).chats[0].data!;
    expect(chat.message).toMatchObject(messages);
});

it.each([
    { mode: "an explicit id despite a newer turn", context: { continueMessageId: "reply" }, disabled: false },
    { mode: "the last eligible turn", context: {}, disabled: true },
])("continues a branched reply using $mode and preserves the marker", async ({ context, disabled }) => {
    const messages = [
        { role: "char", chatId: "reply", data: "Before." },
        { role: "char", chatId: "newer", data: "Newer.", disabled },
        branchMarker,
    ];
    const chaId = await seedCharacter({ name: "Ann", messages }, inProcessBatch);
    const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockResolvedValueOnce({
        type: "success",
        result: " More.",
    });
    onTestFinished(() => upstream.mockRestore());

    expect(await runPromptJob("continue", chaId, context)).toMatchObject({ type: "done", messageId: "reply" });
    const chat = runnerStore.readRefs([], { chats: [{ characterId: chaId, id: "k" }] }).chats[0].data!;
    expect(chat.message).toMatchObject([{ ...messages[0], data: "Before. More." }, messages[1], branchMarker]);
});

it("inlays a failed Continue on the locked reply and leaves the branch marker intact", async () => {
    const reply = { role: "char", chatId: "reply", data: "Before." };
    const chaId = await seedCharacter({ name: "Ann", messages: [reply, branchMarker] }, inProcessBatch);
    const { inlayErrorResponse } = (await single("providers")).data;
    await patchProviders({ inlayErrorResponse: true });
    onTestFinished(() => patchProviders({ inlayErrorResponse }));
    const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockResolvedValueOnce({
        type: "fail",
        result: "Provider unavailable",
        noRetry: true,
    });
    onTestFinished(() => upstream.mockRestore());

    const terminal = await runPromptJob("continue", chaId, { continueMessageId: "reply" });
    expect(terminal).toMatchObject({ type: "done", stopped: true });
    const chat = runnerStore.readRefs([], { chats: [{ characterId: chaId, id: "k" }] }).chats[0].data!;
    expect(chat.message).toMatchObject([
        { ...reply, data: "Before.\n```risuerror\nProvider unavailable\n```" },
        branchMarker,
    ]);
});

it.each([
    { target: "an imported reply", role: "char", id: "reply", context: { continueMessageId: "reply" } },
    { target: "composer input", role: "user", id: "typed", context: { input: "Before.", userMessageId: "typed" } },
])("stores the current context report when streaming Continue extends $target", async ({ role, id, context }) => {
    const chaId = await seedCharacter(
        {
            name: "Ann",
            messages: [
                { role: "user", chatId: "question", data: "Question." },
                { role: "char", chatId: "reply", data: "Before." },
            ],
        },
        inProcessBatch,
    );
    const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockResolvedValueOnce({
        type: "streaming",
        result: new ReadableStream({
            start(controller) {
                controller.enqueue({ "0": " More." });
                controller.close();
            },
        }),
    });
    onTestFinished(() => upstream.mockRestore());

    expect(await runPromptJob("continue", chaId, context)).toMatchObject({ type: "done", messageId: id });
    const reply = runnerStore.readRefs([], { chats: [{ characterId: chaId, id: "k" }] }).chats[0].data!.message.at(-1)!;
    expect(reply).toMatchObject({ chatId: id, role, data: "Before. More." });
    expect(parseContextReport(reply.generationInfo?.context)).toMatchObject({ maxContext: 4000, maxResponse: 100 });
});

it("extends the user input submitted with a buffered Continue", async () => {
    const chaId = await seedCharacter({ name: "Ann" }, inProcessBatch);
    const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockResolvedValueOnce({
        type: "success",
        result: " More.",
    });
    onTestFinished(() => upstream.mockRestore());

    expect(await runPromptJob("continue", chaId, { input: "Before.", userMessageId: "typed" })).toMatchObject({
        type: "done",
        messageId: "typed",
    });
    const chat = runnerStore.readRefs([], { chats: [{ characterId: chaId, id: "k" }] }).chats[0].data!;
    expect(chat.message.map(({ chatId, data }) => [chatId, data])).toEqual([["typed", "Before. More."]]);
});

it.each([
    { mode: "buffered", target: "the typed input", id: "typed", role: "user", saying: undefined },
    { mode: "streamed", target: "the typed input", id: "typed", role: "user", saying: undefined },
    { mode: "buffered", target: "another speaker's reply", id: "reply", role: "char", saying: "other" },
    { mode: "streamed", target: "another speaker's reply", id: "reply", role: "char", saying: "other" },
])("keeps the role and speaker of $target that a $mode Continue extends", async ({ mode, id, role, saying }) => {
    const chaId = await seedCharacter(
        { name: "Ann", messages: [{ role: "char", chatId: "reply", data: "Before.", saying: "other" }] },
        inProcessBatch,
    );
    const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementation(async () =>
        mode === "buffered"
            ? { type: "success", result: " More." }
            : {
                  type: "streaming",
                  result: new ReadableStream<Record<string, string>>({
                      start(controller) {
                          controller.enqueue({ "0": " More." });
                          controller.close();
                      },
                  }),
              },
    );
    onTestFinished(() => upstream.mockRestore());
    const stored = () => runnerStore.readRefs([], { chats: [{ characterId: chaId, id: "k" }] }).chats[0];

    const typed = id === "typed" ? { input: "I said.", userMessageId: "typed" } : {};
    expect(await runPromptJob("continue", chaId, typed)).toMatchObject({ type: "done", messageId: id });
    const extended = stored().data!.message.at(-1)!;
    expect.soft([extended.role, extended.saying]).toEqual([role, saying]);

    if (id !== "typed") return expect(texts(stored())).toEqual(["char:Before. More."]);
    expect.soft(texts(stored())).toEqual(["char:Before.", "user:I said. More."]);
    // Regenerate takes replies away, never the row that holds the user's words.
    expect(await runPromptJob("reroll", chaId)).toMatchObject({ type: "done" });
    expect(texts(stored())).toEqual(["char:Before.", "user:I said. More.", "char:More."]);
});

const unfinished = "One sentence. An unfinished tail";
it.each([
    { answer: "nothing", samples: [""], stored: [unfinished] },
    { answer: "words without an end", samples: [" and then"], stored: [unfinished] },
    { answer: "a sentence and a half", samples: [" ends. And"], stored: [`${unfinished} ends.`] },
    { answer: "two samples", samples: [" ends. And", " and then"], stored: [`${unfinished} ends.`, unfinished] },
])(
    "keeps the whole text a Continue extends when Remove Incomplete Sentences is on and the model answers $answer",
    async ({ samples, stored }) => {
        const { useStreaming, removeIncompleteResponse, autoContinueChat } = (await single("providers")).data;
        // Auto Continue must not take the kept unfinished end for this answer's and ask again.
        await patchProviders({ useStreaming: false, removeIncompleteResponse: true, autoContinueChat: true });
        onTestFinished(() => patchProviders({ useStreaming, removeIncompleteResponse, autoContinueChat }));
        const chaId = await seedCharacter(
            { name: "Ann", messages: [{ role: "char", chatId: "reply", data: unfinished }] },
            inProcessBatch,
        );
        const upstream = vi
            .spyOn(server.context.llmRequests, "runInJob")
            .mockResolvedValue(
                samples.length === 1
                    ? { type: "success", result: samples[0] }
                    : { type: "multiline", result: samples.map((text) => ["char", text]) },
            );
        onTestFinished(() => upstream.mockRestore());

        expect(await runPromptJob("continue", chaId)).toMatchObject({ type: "done", messageId: "reply" });
        const chat = runnerStore.readRefs([], { chats: [{ characterId: chaId, id: "k" }] }).chats[0].data!;
        expect(chat.message).toHaveLength(1);
        const { data, candidates } = chat.message[0];
        expect(candidates?.map((candidate) => candidate.data) ?? [data]).toEqual(stored);
        expect(data).toBe(stored[0]);
        expect(upstream).toHaveBeenCalledTimes(1);
    },
);

it("previews a prompt with a null stored memory source and preserves the event", async () => {
    await patchPreset("presets", presetId, { promptSettings: { ignoreDynamicSlotPreference: true } });
    onTestFinished(() => patchPreset("presets", presetId, { promptSettings: {} }));
    const chaId = await seedCharacter(
        {
            name: "Ann",
            extra: { firstMessage: "" },
            chat: { memoryEnabled: true, memoryMode: "structuredMemory" },
            messages: [
                { role: "char", chatId: "opening", data: "The gate is open." },
                { role: "user", chatId: "question", data: "Continue." },
                { role: "char", chatId: "reply", data: "We enter." },
            ],
        },
        inProcessBatch,
    );
    const stored = memoryRecords(["gate"]).events[0];
    stored.sources = [null, { messageId: "opening" }] as unknown as MemoryEvent["sources"];
    writeMemory(runnerStore, chaId, "k", { events: [stored] });

    expect(await runPromptJob("preview", chaId)).toMatchObject({
        type: "done",
        result: { context: { memory: { kind: "structuredMemory" } } },
    });
    expect(runnerStore.memory.readRecord(chaId, "k", "events", stored.id)!.data.sources).toEqual([
        null,
        { messageId: "opening" },
    ]);
});

it.each(["preview", "memoryRecord"] as const)("%s abort removes the job's queued chat token count", async (kind) => {
    const text = "The harbor has a narrow entrance.";
    const record = kind === "memoryRecord";
    if (record) {
        const { data } = await single("hypaV3Presets");
        await patchSection("hypaV3Presets", {
            items: data.items.map((preset: { id: string; settings: object }) =>
                preset.id === data.selectedId
                    ? { ...preset, settings: { ...preset.settings, structured: { cadence: "tokens" } } }
                    : preset,
            ),
        });
        onTestFinished(() => patchSection("hypaV3Presets", data));
    }
    const characterId = await seedCharacter(
        {
            name: "Ann",
            extra: { firstMessage: "" },
            chat: { memoryEnabled: record, memoryMode: "structuredMemory" },
            messages: [
                { role: "user", chatId: "question", data: text },
                { role: "char", chatId: "reply", data: "We can pass." },
            ],
            // A request trigger keeps Record now inside the live job.
            triggerscript: record
                ? [
                      {
                          comment: "Writer request",
                          type: "request",
                          conditions: [],
                          effect: [
                              {
                                  type: "v2SetRequestState",
                                  indent: 0,
                                  index: "0",
                                  indexType: "value",
                                  value: "The writer's prompt",
                                  valueType: "value",
                              },
                          ],
                      },
                  ]
                : [],
        },
        inProcessBatch,
    );
    const scope: TokenCountScope = {
        aiModel: "gemini-3-flash-preview",
        currentPluginProvider: "",
        model: { tokenizer: LLMTokenizer.GoogleCloud, internalID: "gemini-3-flash-preview" },
        pluginTokenizer: "none",
        customTokenizer: "",
        googleClaudeTokenizing: true,
        googleAccessToken: "test-google-key",
        useTokenizerCaching: false,
    };
    const entered = deferred<void>();
    const release = deferred<void>();
    const fetchImpl = vi.fn<typeof fetch>(async () => {
        await release.promise;
        return Response.json({ totalTokens: 7 });
    });
    const tokenizers = createTokenizers({ rootDir: REPO_ROOT });
    const remote = createTokenCounter({ tokenizers, fetchImpl });
    const jobs = server.context.generationJobs;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const busy = Array.from({ length: GOOGLE_COUNT_MAX_CONCURRENT }, (_, i) => remote.count(`Busy ${i}`, scope));
    const count = vi.spyOn(runnerTokens, "count").mockImplementation(async (input, _scope, signal) => {
        if (input !== text) return input.length;
        const queued = remote.count(input, scope, signal);
        entered.resolve();
        return queued;
    });
    try {
        const admission = jobs.create(
            {
                ...(record ? { kind: "command", command: { type: "memoryRecord", messageId: "reply" } } : { kind }),
                clientId: "tab",
                context: {
                    characterId,
                    chatId: "k",
                    presetId,
                    modelPresetId,
                    personaId,
                    input: "",
                    chatRevision: runnerStore.chatRevision(characterId, "k")!,
                },
            },
            runnerStore.epoch(),
        );
        if (!admission.ok) throw new Error(JSON.stringify(admission));
        await vi.advanceTimersByTimeAsync(1);
        const done = jobs.drain();
        expect(
            await Promise.race([
                entered.promise.then(() => "counting"),
                done.then(() => jobs.status(admission.jobId, "tab")),
            ]),
        ).toBe("counting");
        expect(fetchImpl).toHaveBeenCalledTimes(GOOGLE_COUNT_MAX_CONCURRENT);
        expect(jobs.abort(admission.jobId, "tab")).toBe(true);
        release.resolve();
        await done;
        expect(jobs.status(admission.jobId, "tab")?.terminal).toMatchObject({ type: "error", reason: "aborted" });
        expect(fetchImpl).toHaveBeenCalledTimes(GOOGLE_COUNT_MAX_CONCURRENT);
    } finally {
        release.resolve();
        await Promise.allSettled(busy);
        await jobs.drain();
        count.mockRestore();
        await tokenizers.dispose();
        vi.useRealTimers();
    }
});

describe("a send", () => {
    it("stores whole legacy string snapshots on send and continue without character candidates", async () => {
        const profile = (await single("modelProfiles")).data.find((item: any) => item.id === profileId);
        await patchPreset("modelProfiles", profileId, { customAPIFormat: LLMFormat.OobaLegacy });
        const count = vi.spyOn(runnerTokens, "countLocal");
        try {
            for (const scenario of [
                { kind: "send", prefix: "", snapshots: ["Hello", "Hello world."] },
                { kind: "continue", prefix: "Prefix. ", snapshots: ["Hello", "Hello world."] },
                { kind: "send", prefix: "", snapshots: [""] },
            ]) {
                const chaId = await seedCharacter({
                    name: "Ann",
                    messages: [
                        { role: "user", data: "q", chatId: "u1" },
                        ...(scenario.prefix ? [{ role: "char", data: scenario.prefix, chatId: "r1" }] : []),
                    ],
                });
                const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementationOnce(async () => {
                    await socketOpen;
                    return {
                        type: "streaming",
                        result: new ReadableStream({
                            start(controller) {
                                for (const text of scenario.snapshots) controller.enqueue(text);
                                controller.close();
                            },
                        }),
                    } as never;
                });
                count.mockClear();
                try {
                    const { terminal, events } = await job(scenario.kind, chaId);
                    expect(terminal).toMatchObject({ type: "done" });
                    const reply = (await readChat(chaId)).data.message.at(-1);
                    expect(reply.data).toBe(scenario.prefix + scenario.snapshots.at(-1));
                    expect(reply.candidates ?? []).toEqual([]);
                    if (scenario.prefix) expect(reply.chatId).toBe("r1");
                    expect(streamedTexts(events).map((chunk) => chunk.text)).toEqual(
                        scenario.snapshots.map((text) => scenario.prefix + text),
                    );
                    if (scenario.snapshots[0]) expect(count.mock.calls[0][0]).toBe("Hello");
                } finally {
                    upstream.mockRestore();
                }
            }
        } finally {
            count.mockRestore();
            await patchPreset("modelProfiles", profileId, profile);
        }
    });

    it(
        "reports growing counts of the raw first stream value before trimming and without the continue prefix",
        async () => {
            const providers = (await single("providers")).data;
            await patchProviders({ removeIncompleteResponse: true, autoContinueChat: false });
            const chaId = await seedCharacter({
                name: "Ann",
                messages: [
                    { role: "user", data: "q", chatId: "u1" },
                    { role: "char", data: "Prefix. ", chatId: "r1" },
                ],
            });
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
            const since = Date.now();
            let controller!: ReadableStreamDefaultController<Record<string, string>>;
            const stream = new ReadableStream<Record<string, string>>({
                start(value) {
                    controller = value;
                },
            });
            const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementationOnce(async () => {
                await socketOpen;
                return { type: "streaming", result: stream };
            });
            const count = vi.spyOn(runnerTokens, "countLocal");
            const chunks = [deferred<void>(), deferred<void>(), deferred<void>()];
            let chunkIndex = 0;
            const published: ChangeFeedEvent[] = [];
            const unsubscribe = runnerFeed.subscribe((event) => {
                if (event.type === "generation") published.push(event);
            });
            const lastCount = deferred<number>();
            const pending = job("continue", chaId, {}, { onChunk: () => chunks[chunkIndex++].resolve() });
            try {
                controller.enqueue({ primary: "hello world", alternative: "This is another sample." });
                await chunks[0].promise;
                // A count crosses to the tokenizer worker, which answers outside the fake timers' microtask flush.
                await count.mock.results[0].value;
                await vi.advanceTimersByTimeAsync(0);
                expect(server.context.generationJobs.generationSnapshot()[0].output).toEqual({
                    tokens: 2,
                    since,
                    at: since,
                });
                controller.enqueue({ primary: "hello world. hello world", alternative: "Another sample grows too." });
                await chunks[1].promise;
                await vi.advanceTimersByTimeAsync(1000);
                await count.mock.results[1].value;
                await vi.advanceTimersByTimeAsync(0);
                expect(count.mock.calls.map(([text]) => text)).toEqual(["hello world", ". hello world"]);
                expect(count.mock.calls.map(([, scope]) => scope)).toEqual([
                    upstream.mock.calls[0][0].tokenScope,
                    upstream.mock.calls[0][0].tokenScope,
                ]);
                expect(server.context.generationJobs.generationSnapshot()[0].output).toEqual({
                    tokens: 5,
                    since,
                    at: since + 1000,
                    rate: 5,
                });
                // Finishing the reply must not wait for local telemetry still in flight.
                count.mockImplementationOnce(() => lastCount.promise);
                controller.enqueue({ primary: "hello world. hello world. unfinished" });
                await chunks[2].promise;
                await vi.advanceTimersByTimeAsync(1000);
                controller.close();
                const result = await pending;
                expect(result.terminal?.type).toBe("done");
                expect(streamedTexts(result.events).map((chunk) => chunk.text)).toEqual([
                    "Prefix.",
                    "Prefix. hello world.",
                    "Prefix. hello world. hello world.",
                ]);
                expect((await readChat(chaId)).data.message.at(-1).data).toBe("Prefix. hello world. hello world.");
                const before = [...published];
                lastCount.resolve(99);
                await vi.advanceTimersByTimeAsync(1000);
                expect(published).toEqual(before);
            } finally {
                try {
                    controller.close();
                } catch {
                    /* The stream may already be closed. */
                }
                lastCount.resolve(99);
                await pending;
                unsubscribe();
                count.mockRestore();
                upstream.mockRestore();
                vi.useRealTimers();
                await patchProviders({
                    removeIncompleteResponse: providers.removeIncompleteResponse ?? false,
                    autoContinueChat: providers.autoContinueChat ?? false,
                });
            }
        },
        SLOW,
    );

    it(
        "stores a buffered reply without counting or publishing output",
        async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
            const count = vi.spyOn(runnerTokens, "countLocal");
            const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementationOnce(async () => {
                await socketOpen;
                return { type: "success", result: "Buffered reply." };
            });
            const published: ChangeFeedEvent[] = [];
            const unsubscribe = runnerFeed.subscribe((event) => {
                if (event.type === "generation") published.push(event);
            });
            try {
                const result = await job("send", chaId);
                expect(result.terminal?.type).toBe("done");
                expect((await readChat(chaId)).data.message.at(-1).data).toBe("Buffered reply.");
                expect(count).not.toHaveBeenCalled();
                await vi.advanceTimersByTimeAsync(1000);
                expect(published.length).toBeGreaterThan(0);
                for (const event of published) expect(event).not.toHaveProperty("output");
            } finally {
                unsubscribe();
                count.mockRestore();
                upstream.mockRestore();
                vi.useRealTimers();
            }
        },
        SLOW,
    );

    it("keeps the user message but makes no request or lore flag write when the lore budget option ends assembly", async () => {
        await prepareLoreBudgetJob();
        const chaId = await seedCharacter({ name: "Ann", extra: overBudgetLore() });
        const before = bodies.length;
        const context = { input: "Question.", userMessageId: "u-budget" };
        const stopped = await job("send", chaId, { ...context, stopOverLoreBudget: true });
        expect(stopped.terminal).toMatchObject({
            type: "error",
            stage: "assembly",
            code: "loreOverBudget",
            lore: rejectedLore,
        });
        const chat = await readChat(chaId);
        expect(texts(chat)).toEqual(["user:Question."]);
        expect(chat.data.message[0].chatId).toBe("u-budget");
        expect(Object.keys(chat.data.scriptstate ?? {}).filter((key) => key.startsWith("$__internal_"))).toEqual([]);
        expect(bodies).toHaveLength(before);

        const ordinary = await job("send", chaId, context);
        expect(ordinary.terminal?.type, JSON.stringify(ordinary.terminal)).toBe("done");
        const replied = await readChat(chaId);
        expect(texts(replied)).toEqual(["user:Question.", "char:Reply."]);
        expect(bodies).toHaveLength(before + 1);
        expect(replied.data.message.at(-1).generationInfo.context.lore).toEqual({ ...rejectedLore, active: 0 });
        expect(replied.data.scriptstate).toMatchObject({ $__internal_ka_keep: "true", $__internal_da_dont: "true" });
    });

    it(
        "reconstructs a runner checkpoint from the raw stream but sends the editoutput rewrite whole at the same chunk",
        async () => {
            const chaId = await seedCharacter({ name: "Ann", messages: [{ role: "user", data: "q", chatId: "u1" }] });
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
            let controller!: ReadableStreamDefaultController<Record<string, string>>;
            const stream = new ReadableStream<Record<string, string>>({
                start(value) {
                    controller = value;
                },
            });
            const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementationOnce(async () => {
                await socketOpen;
                return { type: "streaming", result: stream };
            });
            const chunk = deferred<void>();
            const checkpoint = deferred<Extract<GenerationEvent, { type: "chatPatch" }>>();
            const pending = job(
                "send",
                chaId,
                {},
                {
                    streamedRows: true,
                    hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"] },
                    answerCallback: () => ({ outcome: "answered", value: "Processed reply" }),
                    onChunk: () => chunk.resolve(),
                    onEvent: (event) => {
                        if (event.type === "chatPatch" && event.streaming.some((entry) => entry.seq === 1)) {
                            checkpoint.resolve(event);
                        }
                    },
                },
            );
            const cleanup = cleanupOnce(() => {
                upstream.mockRestore();
                vi.useRealTimers();
            });
            try {
                controller.enqueue({ "0": "Raw reply" });
                await chunk.promise;
                await vi.advanceTimersByTimeAsync(3000);
                const raw = await checkpoint.promise;
                const { messageId, generationId } = raw.streaming[0];
                expect(raw.messages).toEqual([{ after: "u1", id: messageId, streamed: { generationId, seq: 1 } }]);
                controller.close();
                const result = await pending;
                expect(result.terminal?.type).toBe("done");
                const processed = result.events.find(
                    (event) =>
                        event.type === "chatPatch" &&
                        event.streaming.some(
                            (entry: { generationId: string; seq: number }) =>
                                entry.generationId === generationId && entry.seq === 1,
                        ) &&
                        event.messages?.some(
                            (entry: { message?: { data: string } }) => entry.message?.data === "Processed reply",
                        ),
                );
                expect(processed).toBeDefined();
                const initial = result.events.find(
                    (event) =>
                        event.type === "chatPatch" &&
                        event.messages?.some(
                            (entry: { message?: { chatId: string; data: string } }) =>
                                entry.message?.chatId === messageId && entry.message.data === "",
                        ),
                );
                const initialRow = initial.messages.find(
                    (entry: { message?: { chatId: string } }) => entry.message?.chatId === messageId,
                ).message;
                expect(processed.messages).toEqual([
                    { after: "u1", message: { ...initialRow, data: "Processed reply" } },
                ]);
                expect(processed.streaming).toEqual([{ messageId, generationId, seq: 1 }]);
            } finally {
                if (stream.locked) {
                    try {
                        controller.close();
                    } catch {
                        /* Already closed by the test. */
                    }
                }
                cleanup();
            }
        },
        SLOW,
    );

    it(
        "records the job tokenizer and counts images for the main profile and routed request model",
        async () => {
            const profile = (await single("modelProfiles")).data.find((item: any) => item.id === profileId);
            const quality = (await single("providers")).data.gptVisionQuality;
            // Replace only the provider request, after the real runner has assembled and counted.
            const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockResolvedValue({
                type: "success",
                result: "ok",
            });
            mkdirSync(path.join(rootDir, "save", "assets"), { recursive: true });
            writeFileSync(
                path.join(rootDir, "save", "assets", "token_image.png"),
                Buffer.from([0x89, 0x50, 0x4e, 0x47]),
            );
            const stored = await batch({
                ops: [
                    {
                        kind: "inlays",
                        id: "token-image",
                        baseRevision: null,
                        data: {
                            name: "token image",
                            ext: "png",
                            type: "image",
                            asset: "assets/token_image.png",
                            width: 1024,
                            height: 1024,
                        },
                    },
                ],
            });
            expect(stored.status).toBe(200);
            try {
                await patchProviders({ gptVisionQuality: "low" });
                for (const [modelId, expected] of [
                    ["gpt4om", 2833],
                    ["openrouter", 2833],
                    ["nanogpt", 308],
                ] as const) {
                    await patchPreset("modelProfiles", profileId, {
                        modelId,
                        maxContext: 10000,
                        openrouterRequestModel: "openai/gpt-4o-mini",
                        nanogptRequestModel: "openai/gpt-5.5",
                    });
                    const counts: number[] = [];
                    for (const suffix of ["", "{{inlay::token-image}} "]) {
                        const chaId = await seedCharacter({
                            name: "Image counter",
                            extra: { firstMessage: "", desc: "" },
                        });
                        const result = await job("send", chaId, { input: suffix + "photo", userMessageId: "photo" });
                        expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                        const info = (await readChat(chaId)).data.message.at(-1).generationInfo;
                        const { arg, tokenScope } = upstream.mock.calls.at(-1)![0];
                        expect(tokenScope.aiModel).toBe(modelId);
                        expect(parseContextReport(info.context)?.tokenScope).toBe(tokenizerIdentityKey(tokenScope));
                        counts.push(info.inputTokens);
                        const prompt = arg.formated;
                        expect(prompt.find((message) => message.memo === "photo")?.multimodals?.length ?? 0).toBe(
                            suffix ? 1 : 0,
                        );
                    }
                    // Identical text and message overhead: the difference is exactly one image's cost.
                    expect(counts[1] - counts[0], modelId).toBe(expected);
                }
            } finally {
                upstream.mockRestore();
                await patchPreset("modelProfiles", profileId, profile);
                await patchProviders({ gptVisionQuality: quality });
            }
        },
        SLOW,
    );

    it(
        "runs the input stage (the input trigger, editinput in the worker, the user message under its id), streams the raw reply while generating, and reports preparing then generating then finishing before done",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                triggerscript: [trig("input", [ef("v2SetVar", { var: "seen", operator: "=", ...v("yes") })])],
            });
            const release = deferred<void>();
            const firstChunk = deferred<void>();
            const stages: string[] = [];
            providerState.mode = {
                chunks: ["Hel", "lo ", "there."],
                delayMs: 0,
                holdBeforeChunk: { index: 1, until: release.promise },
            };
            const before = bodies.length;
            const pending = job(
                "send",
                chaId,
                { input: "hi you", userMessageId: "user-1" },
                {
                    observeStages: true,
                    onEvent: (event) => {
                        if (event.type === "stage") stages.push(event.stage);
                    },
                    onChunk: () => firstChunk.resolve(),
                },
            );
            const cleanup = cleanupOnce(() => release.resolve());
            try {
                await Promise.race([firstChunk.promise, pending]);
                // The second chunk and stream end are still held: the spinner remains generating.
                expect(stages.at(-1)).toBe("generating");
            } finally {
                cleanup();
                await pending;
            }
            const { events, terminal } = await pending;
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            // Exact wire order also rejects consecutive duplicate stages.
            expect(
                events
                    .filter((event) => event.type === "stage" || event.type === "done")
                    .map((event) => (event.type === "stage" ? event.stage : event.type)),
            ).toEqual(["preparing", "generating", "finishing", "done"]);
            // The job's request history row holds the same stages as spans, and what the job waited on
            // while preparing: the script workers (editinput) and the token counter.
            const timed = (await api(`/api/request-history/jobs/${(await pending).body.jobId}`)).body;
            expect(timed).toMatchObject({ kind: "send", status: "done", errorStage: null });
            expect(timed.requests).toBeGreaterThan(0);
            expect(timed.timing.spans.map((span: { stage: string | null }) => span.stage)).toEqual([
                null,
                "preparing",
                "generating",
                "finishing",
            ]);
            expect(timed.timing.spans[1].meters.scripts.calls).toBeGreaterThan(0);
            expect(timed.timing.spans[1].meters.tokens.calls).toBeGreaterThan(0);
            const chat = await readChat(chaId);
            expect(texts(chat)).toEqual(["user:hello you", "char:Hello there."]);
            const [user, reply] = chat.data.message;
            expect(user.chatId).toBe("user-1");
            expect(chat.data.scriptstate?.$seen).toBe("yes");
            expect(reply.saying).toBe(chaId);
            expect(reply.generationInfo).toMatchObject({ generationId: reply.chatId, model: "custom-m" });
            // The events: the bare accepted, the input stage's, the reply's, the chunks, one done.
            // The worker hold keeps preparing current until attach replays it and the bare accepted.
            const accepted = events.filter(
                (event) => event.type === "accepted" && (event.userMessageId || event.messageId),
            );
            expect(accepted.map((event) => [event.userMessageId, event.messageId, event.text])).toEqual([
                ["user-1", undefined, ""],
                [undefined, reply.chatId, ""],
            ]);
            // Each chunk rebuilds the whole text so far from its delta (the provider's events may coalesce on
            // the wire, and the parser re-sends the final text on `[DONE]`, as the client's does): growing,
            // numbered, whole.
            const chunks = streamedTexts(events);
            expect(chunks.length).toBeGreaterThanOrEqual(2);
            expect(chunks.map((event) => event.seq)).toEqual(chunks.map((_, i) => i + 1));
            for (let i = 1; i < chunks.length; i++) {
                expect(chunks[i].text.startsWith(chunks[i - 1].text)).toBe(true);
            }
            expect(chunks.at(-1)?.text).toBe("Hello there.");
            expect(
                chunks.every((event) => event.messageId === reply.chatId && event.generationId === reply.chatId),
            ).toBe(true);
            expect(terminal).toMatchObject({
                messageId: reply.chatId,
                revision: chat.revision,
            });
            expect((terminal as any).stopped).toBeUndefined();
            // The prompt the provider got holds the edited input; the reply's lock is released.
            expect(bodies.length).toBe(before + 1);
            expect(JSON.stringify(bodies.at(-1).messages)).toContain("hello you");
            expect(bodies.at(-1).model).toBe("m");
            expect(await clientSetText(chaId, reply.chatId, "edited by the tab")).toBe(200);
        },
        SLOW,
    );

    it("stores the original against the appended text after editinput and preserves it on a second job", async () => {
        await prepareLoreBudgetJob();
        const appendedAt = Date.now();
        for (const [input, data] of [
            ["Reviewed draft.", "Reviewed draft."],
            ["hi you", "hello you"],
        ]) {
            const chaId = await seedCharacter({ name: "Ann" });
            const inputOriginal = "  원문\n 그대로  ";
            const sent = await job("send", chaId, { input, userMessageId: "draft-user", inputOriginal });
            expect(sent.terminal?.type, JSON.stringify(sent.terminal)).toBe("done");
            const user = (await readChat(chaId)).data.message[0];
            expect(user).toMatchObject({ role: "user", chatId: "draft-user", data, time: appendedAt });
            expect(user.translation).toEqual({
                text: inputOriginal,
                sourceHash: translationSourceHash(data),
                targetLanguage: "original",
                translatedAt: appendedAt,
            });
            expect(storedTranslation(user)).toBe(inputOriginal);

            vi.setSystemTime(appendedAt + 1_000);
            const again = await job("send", chaId, {
                input: "Replacement draft",
                userMessageId: "draft-user",
                inputOriginal: "Replacement original",
            });
            expect(again.terminal?.type).toBe("done");
            const messages = (await readChat(chaId)).data.message;
            expect(messages.filter((message: { chatId: string }) => message.chatId === "draft-user")).toEqual([user]);
            vi.setSystemTime(appendedAt);
        }

        const plain = await seedCharacter({ name: "Ann" });
        expect((await job("send", plain, { input: "hi you", userMessageId: "plain-user" })).terminal?.type).toBe(
            "done",
        );
        const user = (await readChat(plain)).data.message[0];
        expect(user.data).toBe("hello you");
        expect(user).not.toHaveProperty("translation");
        expect(storedTranslation(user)).toBeNull();
    });

    it(
        "skips the input stage for a user message the chat already holds under the id, and refuses the id of another role",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                chat: { scriptstate: { $inputs: "0" } },
                triggerscript: [trig("input", [ef("v2SetVar", { var: "inputs", operator: "+=", ...v("1") })])],
            });
            const send = () =>
                job(
                    "send",
                    chaId,
                    { input: "hi", userMessageId: "user-1" },
                    {
                        hooks: { ...NO_GENERATION_HOOKS, scripts: ["editinput"] },
                        answerCallback: (event) => ({ outcome: "answered", value: event.payload.text }),
                    },
                );
            providerState.mode = { chunks: ["One."], delayMs: 0 };
            const first = await send();
            expect(first.terminal?.type).toBe("done");
            expect(first.events.filter((event) => event.type === "callback")).toMatchObject([
                { name: "editinput", payload: { text: "hi" } },
            ]);
            expect((await readChat(chaId)).data.scriptstate.$inputs).toBe("1");

            providerState.mode = { chunks: ["Two."], delayMs: 0 };
            const again = await send();
            expect(again.terminal?.type).toBe("done");
            expect(again.events.filter((event) => event.type === "callback")).toEqual([]);
            const chat = await readChat(chaId);
            expect(chat.data.scriptstate.$inputs).toBe("1");
            expect(texts(chat)).toEqual(["user:hello", "char:One.", "char:Two."]);
            expect(again.events.some((event) => event.type === "accepted" && event.userMessageId)).toBe(false);
            const replyId = chat.data.message[1].chatId;
            const clash = await job("send", chaId, { input: "hi", userMessageId: replyId });
            expect(clash.terminal).toMatchObject({
                type: "error",
                status: 409,
                message: /another message/,
                stage: "input",
            });
            expect("requestId" in clash.terminal!).toBe(false);
            expect(texts(await readChat(chaId))).toHaveLength(3);
        },
        SLOW,
    );

    it(
        "continue extends the last reply, refuses a Lua editRequest write to the locked message, and closes the generation",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                messages: [
                    { role: "user", data: "q", chatId: "u1" },
                    { role: "char", data: "Again.", chatId: "r1" },
                ],
                triggerscript: [
                    trig("manual", [
                        {
                            type: "triggerlua",
                            code: `listenEdit('editRequest', function(id, data) setChat(id, -1, 'EDITED') return data end)`,
                        },
                    ]),
                ],
            });
            providerState.mode = { chunks: [" More", " text."], delayMs: 40 };
            // The job's Lua runs share one budget from the pool's `createBudget` (the test server's size).
            const runs = vi.spyOn(server.context.scriptWorkers, "runLua");
            onTestFinished(() => runs.mockRestore());
            const { events, terminal } = await job("continue", chaId);
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            // The regex-script run (`runScripts`, a `runLua` without a budget) is not a Lua run of the job.
            const budgets = runs.mock.calls.map(([, run]) => run?.budget).filter((budget) => budget !== undefined);
            expect(budgets.length).toBeGreaterThan(0);
            expect(new Set(budgets).size).toBe(1);
            expect(budgets[0].totalMs).toBe(UNHURRIED_SCRIPT_WORKERS.luaBudgetMs);
            expect(
                events
                    .filter((event) => event.type === "accepted" && event.messageId)
                    .map((event) => [event.messageId, event.text]),
            ).toEqual([["r1", "Again."]]);
            // Each chunk rebuilds the whole text so far, the old reply included (its delta keeps the
            // accepted text). The provider's two events may still coalesce on the wire under load (as in
            // the send test above), so the chunks are checked as a growing sequence that ends with the
            // whole reply, not as an exact list.
            const chunks = streamedTexts(events).map((chunk) => chunk.text);
            const distinct = chunks.filter((text, i) => text !== chunks[i - 1]);
            expect(distinct.length).toBeGreaterThanOrEqual(1);
            expect(distinct.every((text) => text.startsWith("Again. More"))).toBe(true);
            for (let i = 1; i < distinct.length; i++) {
                expect(distinct[i].startsWith(distinct[i - 1])).toBe(true);
            }
            expect(distinct.at(-1)).toBe("Again. More text.");
            const chat = await readChat(chaId);
            expect(texts(chat)).toEqual(["user:q", "char:Again. More text."]);
            expect(chat.data.message[1].chatId).toBe("r1");
            expect(terminal).toMatchObject({ messageId: "r1" });
            // One provider sample: the terminal carries no samples and the reply keeps no candidates.
            expect((terminal as any).alternatives).toBeUndefined();
            expect(chat.data.message[1].candidates).toBeUndefined();
            expect(await clientSetText(chaId, "r1", "tab edit")).toBe(200);
        },
        SLOW,
    );

    it(
        "an abort while the provider stalls keeps the text so far and releases the lock",
        async () => {
            const chaId = await seedCharacter({ name: "Ann", messages: [{ role: "user", data: "q", chatId: "u1" }] });
            const stalled = deferred<void>();
            providerState.mode = {
                chunks: ["First.", " Never."],
                delayMs: 0,
                holdBeforeChunk: { index: 1, until: stalled.promise },
            };
            // The clock stands still, so no periodic checkpoint stores the text: the abort's write must.
            const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
            // The deadline the DELETE fixes is this server's configured grace, not the 5 s default: the
            // timers set while the registry aborts the job are captured.
            const jobs = server.context.generationJobs;
            const abort = jobs.abort;
            const deadlines: unknown[] = [];
            const abortSpy = vi.spyOn(jobs, "abort").mockImplementation((...args) => {
                const realSetTimeout = globalThis.setTimeout;
                const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
                    callback: (...rest: unknown[]) => void,
                    ms?: number,
                    ...rest: unknown[]
                ) => {
                    deadlines.push(ms);
                    return realSetTimeout(callback, ms, ...rest);
                }) as typeof setTimeout);
                try {
                    return abort.apply(jobs, args);
                } finally {
                    timers.mockRestore();
                }
            });
            const cleanup = cleanupOnce(() => {
                abortSpy.mockRestore();
                clock.mockRestore();
                stalled.resolve();
            });
            try {
                // The DELETE fires on the first chunk; the second is held, so the terminal comes
                // without waiting for the provider.
                const { events, terminal } = await job("send", chaId, {}, { abortAfterChunks: 1 });
                expect(terminal).toMatchObject({ type: "error", status: 499, reason: "aborted" });
                expect(deadlines).toContain(10 * 60_000);
                expect(streamedTexts(events).map((chunk) => chunk.text)).toEqual(["First."]);
                expect(events.filter((event) => event.type === "done")).toHaveLength(0);
                const chat = await readChat(chaId);
                expect(texts(chat)).toEqual(["user:q", "char:First."]);
                expect(await clientSetText(chaId, chat.data.message.at(-1).chatId, "tab edit")).toBe(200);
            } finally {
                cleanup();
            }
        },
        SLOW,
    );

    it(
        "writes the checkpoint 3 s into a stalled stream and stores the rest when the provider resumes",
        async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            const release = deferred<void>();
            const firstChunk = deferred<void>();
            providerState.mode = {
                chunks: ["First.", " Second."],
                delayMs: 0,
                holdBeforeChunk: { index: 1, until: release.promise },
            };
            // Keep the provider's timeouts live but freeze the stream clock throughout admission.
            vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
            const cleanup = cleanupOnce(() => {
                release.resolve();
                vi.useRealTimers();
            });
            const pending = job("send", chaId, {}, { onChunk: () => firstChunk.resolve() });
            try {
                await Promise.race([firstChunk.promise, pending]);
                await vi.advanceTimersByTimeAsync(2999);
                expect(texts(await readChat(chaId))).toEqual(["char:"]);
                await vi.advanceTimersByTimeAsync(1);
                expect(texts(await readChat(chaId))).toEqual(["char:First."]);
                release.resolve();
                expect((await pending).terminal?.type).toBe("done");
                expect(texts(await readChat(chaId))).toEqual(["char:First. Second."]);
            } finally {
                cleanup();
                await pending;
            }
        },
        SLOW,
    );

    it(
        "stores a non-streaming reply in one write",
        async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            await patchProviders({ useStreaming: false });
            try {
                providerState.mode = { chunks: ["Plain reply."], delayMs: 0 };
                const { events, terminal } = await job("send", chaId, { input: "hi", userMessageId: "u" });
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(events.filter((event) => event.type === "chunk")).toHaveLength(0);
                const chat = await readChat(chaId);
                expect(texts(chat)).toEqual(["user:hello", "char:Plain reply."]);
                expect(chat.data.message[1]).toMatchObject({ saying: chaId, chatId: (terminal as any).messageId });
                expect(await clientSetText(chaId, chat.data.message[1].chatId, "tab edit")).toBe(200);
            } finally {
                await patchProviders({ useStreaming: true });
            }
        },
        SLOW,
    );

    it(
        "a failing provider ends the job with its error, or writes it into the chat as a stopped send with inlayErrorResponse",
        async () => {
            const chaId = await seedCharacter({ name: "Ann", messages: [{ role: "user", data: "q", chatId: "u1" }] });
            providerState.mode = { chunks: [], delayMs: 0, status: 500 };
            const failed = await job("send", chaId);
            expect(failed.terminal).toMatchObject({ type: "error", status: 500, message: /upstream broke|500/ });
            expect(texts(await readChat(chaId))).toEqual(["user:q"]);
            // The error names where it failed: the request stage, the last attempt's history
            // row, and the provider's code, which the row holds too.
            const rows = await historyOf(failed.body.jobId);
            const errored = rows.filter((row) => row.status === "error");
            expect(errored.length).toBeGreaterThanOrEqual(1);
            expect(rows.every((row) => row.source === "send")).toBe(true);
            expect(failed.terminal).toMatchObject({
                stage: "request",
                requestId: errored[0].id,
                providerCode: "upstream_broke",
            });
            expect(errored[0].providerCode).toBe("upstream_broke");
            await patchProviders({ inlayErrorResponse: true });
            try {
                const inlaid = await job("send", chaId);
                expect(inlaid.terminal).toMatchObject({ type: "done", stopped: true });
                const chat = await readChat(chaId);
                expect(texts(chat)).toHaveLength(2);
                expect(chat.data.message[1].data).toMatch(/^```risuerror\n/);
                expect(chat.data.message[1].saying).toBe(chaId);
            } finally {
                await patchProviders({ inlayErrorResponse: false });
                providerState.mode = { chunks: ["x"], delayMs: 0 };
            }
        },
        SLOW,
    );

    it(
        "a start trigger's stop ends the send quietly as stopped, after the input stage, without a provider call",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                triggerscript: [trig("start", [ef("v2StopPromptSending")])],
            });
            const before = bodies.length;
            const { terminal } = await job("send", chaId, { input: "hi", userMessageId: "u" });
            expect(terminal).toMatchObject({ type: "done", stopped: true });
            expect(texts(await readChat(chaId))).toEqual(["user:hello"]);
            expect(bodies.length).toBe(before);
        },
        SLOW,
    );

    it("budgets the two offered tools, sends their listed schemas once, and leaves plain preview tool-free", async () => {
        const preset = (await single("presets")).data.find((item: any) => item.id === presetId);
        const profile = (await single("modelProfiles")).data.find((item: any) => item.id === profileId);
        const moduleRecord = await single("modules");
        const modules = moduleRecord.data ?? [];
        const providers = (await single("providers")).data;
        const tokenizers = createTokenizers({ rootDir: REPO_ROOT });
        const expectedTools = [...DICE_TOOLS, ...AIACCESS_TOOLS].map((tool) => ({
            type: "function",
            function: { name: tool.name, description: tool.description, parameters: structuredClone(tool.inputSchema) },
        }));
        // The adapter's schema form writes enum before description. JSON key order affects
        // the estimate even though either order describes the same function.
        const aiParameters = expectedTools[1].function.parameters as {
            properties: { model: { type: string; enum: string[]; description: string } };
        };
        aiParameters.properties.model = {
            type: "string",
            enum: ["normal", "lite"],
            description: aiParameters.properties.model.description,
        };
        // The reverse proxy's "tik" setting uses the o200k fallback, as the real request does.
        const schemaTokens = await tokenizers.count("o200k_base", JSON.stringify(expectedTools));
        const recent = "question";
        const old = "old ".repeat(80).trim();
        const recentTokens = (await tokenizers.count("o200k_base", recent)) + 3;
        const maxResponse = 100;
        const maxContext = schemaTokens + recentTokens + maxResponse;
        const create = jobTools.createJobTools;
        const lists: MockInstance<jobTools.JobTools["list"]>[] = [];
        const created = vi.spyOn(jobTools, "createJobTools").mockImplementation((deps) => {
            const tools = create(deps);
            lists.push(vi.spyOn(tools, "list"));
            return tools;
        });
        try {
            const current = await single("modules");
            expect(
                (
                    await batch({
                        ops: [
                            {
                                kind: "modules",
                                id: "main",
                                baseRevision: current.revision ?? null,
                                data: [
                                    ...modules,
                                    { id: "schema-dice", name: "Dice", mcp: { url: "internal:dice" } },
                                    { id: "schema-ai", name: "AI", mcp: { url: "internal:aiaccess" } },
                                ],
                            },
                        ],
                    })
                ).status,
            ).toBe(200);
            await patchPreset("modelProfiles", profileId, { maxContext });
            await patchPreset("presets", presetId, {
                maxResponse,
                regex: [],
                promptTemplate: [{ type: "chat", rangeStart: 0, rangeEnd: "end" }],
                promptSettings: { ...preset.promptSettings, trimStartNewChat: true, sendName: false },
            });
            await patchProviders({ useStreaming: false });
            const chaId = await seedCharacter({
                name: "Tools",
                extra: { firstMessage: "Hi!", desc: "" },
                chat: { modules: ["schema-dice", "schema-ai"] },
                messages: [
                    { role: "user", data: old, chatId: "old" },
                    { role: "user", data: recent, chatId: "recent" },
                ],
            });
            const before = bodies.length;
            const preview = await job("preview", chaId);
            expect(preview.terminal?.type, JSON.stringify(preview.terminal)).toBe("done");
            expect((preview.terminal as any).result.messages.map((entry: any) => entry.content)).toEqual([
                "Hi!",
                old,
                recent,
            ]);
            expect(lists.reduce((sum, list) => sum + list.mock.calls.length, 0)).toBe(0);
            expect(bodies).toHaveLength(before);

            const sent = await job("send", chaId);
            expect(sent.terminal?.type, JSON.stringify(sent.terminal)).toBe("done");
            expect(bodies.slice(before)).toHaveLength(1);
            expect(bodies.at(-1).tools).toEqual(expectedTools);
            expect(bodies.at(-1).messages).toEqual([{ role: "user", content: recent }]);
            expect(lists.reduce((sum, list) => sum + list.mock.calls.length, 0)).toBe(1);
            const listed = await lists.flatMap((list) => list.mock.results)[0].value;
            expect(listed.descriptors).toEqual([...DICE_TOOLS, ...AIACCESS_TOOLS]);
            const info = (await readChat(chaId)).data.message.at(-1).generationInfo;
            expect(parseContextReport(info.context)).toMatchObject({
                input: recentTokens,
                toolSchemas: schemaTokens,
                maxResponse,
                maxContext,
            });
            expect(info.inputTokens).toBe(recentTokens);
            expect(info.context.input + info.context.toolSchemas + maxResponse).toBe(maxContext);
        } finally {
            created.mockRestore();
            for (const list of lists) list.mockRestore();
            await tokenizers.dispose();
            await patchPreset("modelProfiles", profileId, profile);
            await patchPreset("presets", presetId, { ...preset, promptTemplate: preset.promptTemplate });
            await patchProviders({ useStreaming: providers.useStreaming });
            const current = await single("modules");
            await batch({
                ops: [
                    {
                        kind: "modules",
                        id: "main",
                        baseRevision: current.revision,
                        ...(moduleRecord.revision ? { data: modules } : { delete: true }),
                    },
                ],
            });
        }
    });

    it.each(["model", "memory"] as const)(
        "reserves only applicable %s interception rules in preview and the sent reply",
        async (ruleMode) => {
            const preset = (await single("presets")).data.find((item: any) => item.id === presetId);
            const profile = (await single("modelProfiles")).data.find((item: any) => item.id === profileId);
            const providers = (await single("providers")).data;
            const tokenizers = createTokenizers({ rootDir: REPO_ROOT });
            const start = "instruction ".repeat(160).trim();
            const end = "reminder ".repeat(80).trim();
            const old = "old ".repeat(80).trim();
            const recent = "question";
            // Count the literal request messages independently: o200k text plus three per message.
            const count = async (text: string) => (await tokenizers.count("o200k_base", text)) + 3;
            const insertedTokens = (await count(start)) + (await count(end));
            const recentTokens = await count(recent);
            const allHistoryTokens = (await count("Hi!")) + (await count(old)) + recentTokens;
            const maxResponse = 100;
            const maxContext = insertedTokens + recentTokens + maxResponse;
            const rules: RequestInterception[] = [
                {
                    id: "start",
                    enabled: true,
                    modes: [ruleMode],
                    position: "start",
                    prompt: { type: "plain", type2: "normal", role: "system", text: start },
                },
                {
                    id: "end",
                    enabled: true,
                    modes: [ruleMode],
                    position: "end",
                    prompt: { type: "plain", type2: "normal", role: "user", text: end },
                },
                {
                    id: "disabled",
                    enabled: false,
                    modes: ["model"],
                    position: "start",
                    prompt: { type: "plain", type2: "normal", role: "system", text: start.repeat(3) },
                },
                {
                    id: "blank",
                    enabled: true,
                    modes: ["model"],
                    position: "end",
                    prompt: { type: "plain", type2: "normal", role: "user", text: " \n\t " },
                },
            ];
            try {
                await patchPreset("modelProfiles", profileId, { maxContext });
                await patchPreset("presets", presetId, {
                    maxResponse,
                    regex: [],
                    promptTemplate: [{ type: "chat", rangeStart: 0, rangeEnd: "end" }],
                    promptSettings: { ...preset.promptSettings, trimStartNewChat: true, sendName: false },
                });
                await patchProviders({ useStreaming: false, requestInterceptions: rules });
                const chaId = await seedCharacter({
                    name: "Interceptions",
                    extra: { firstMessage: "Hi!", desc: "" },
                    messages: [
                        { role: "user", data: old, chatId: "old" },
                        { role: "user", data: recent, chatId: "recent" },
                    ],
                });
                const applicable = ruleMode === "model";
                const assembled = applicable
                    ? [{ role: "user", content: recent }]
                    : [
                          { role: "assistant", content: "Hi!" },
                          { role: "user", content: old },
                          { role: "user", content: recent },
                      ];
                const expectedInput = applicable ? recentTokens : allHistoryTokens;
                const before = bodies.length;
                const preview = await job("preview", chaId);
                expect(preview.terminal?.type, JSON.stringify(preview.terminal)).toBe("done");
                const result = (preview.terminal as any).result;
                expect(
                    result.messages.map(({ role, content }: { role: string; content: string }) => ({ role, content })),
                ).toEqual(assembled);
                expect(bodies).toHaveLength(before);

                const sent = await job("send", chaId);
                expect(sent.terminal?.type, JSON.stringify(sent.terminal)).toBe("done");
                expect(bodies.slice(before)).toHaveLength(1);
                expect(bodies.at(-1).messages).toEqual(
                    applicable
                        ? [{ role: "system", content: start }, ...assembled, { role: "user", content: end }]
                        : assembled,
                );
                const info = (await readChat(chaId)).data.message.at(-1).generationInfo;
                expect(info.inputTokens).toBe(expectedInput);
                expect(info.outputTokens).toBe(maxResponse);
                for (const context of [result.context, info.context]) {
                    expect(parseContextReport(context)).toMatchObject({
                        input: expectedInput,
                        maxContext,
                        maxResponse,
                    });
                    if (applicable) {
                        expect(context.interceptions).toBe(insertedTokens);
                        expect(context.input + context.interceptions + maxResponse).toBe(maxContext);
                    } else {
                        expect(context).not.toHaveProperty("interceptions");
                    }
                }
            } finally {
                await tokenizers.dispose();
                await patchPreset("modelProfiles", profileId, profile);
                await patchPreset("presets", presetId, { ...preset, promptTemplate: preset.promptTemplate });
                await patchProviders({
                    useStreaming: providers.useStreaming,
                    requestInterceptions: providers.requestInterceptions,
                });
            }
        },
    );

    it("sends unchanged prompt messages without request-trigger errors when the character and modules have no triggers", async () => {
        const chaId = await seedCharacter({
            name: "Ann",
            triggerscript: [],
            messages: [{ role: "user", data: "question", chatId: "u1" }],
        });
        const preset = (await single("presets")).data.find((item: any) => item.id === presetId);
        await patchPreset("presets", presetId, {
            promptSettings: { ...preset.promptSettings, trimStartNewChat: true },
        });
        await patchProviders({ useStreaming: false });
        const error = vi.mocked(console.error);
        error.mockClear();
        const before = bodies.length;
        try {
            const { terminal } = await job("send", chaId);
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(bodies.slice(before).map((body) => body.messages)).toEqual([
                [
                    { role: "system", content: "Main Ann\n\nDesc of Ann" },
                    { role: "assistant", content: "Hi from Ann" },
                    { role: "user", content: "question" },
                ],
            ]);
            expect(error).not.toHaveBeenCalled();
        } finally {
            await patchPreset("presets", presetId, { promptSettings: preset.promptSettings });
            await patchProviders({ useStreaming: true });
        }
    });

    it(
        "the request trigger's effect limit ends the job before any provider call",
        async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                triggerscript: [
                    trig("request", [
                        ef("v2Loop"),
                        ef("v2SetVar", { var: "spin", operator: "+=", ...v("1") }, 1),
                        ef("v2EndIndent", { endOfLoop: true }, 1),
                    ]),
                ],
            });
            const before = bodies.length;
            const { terminal } = await job("send", chaId, { input: "hi", userMessageId: "u" });
            expect(terminal).toMatchObject({
                type: "error",
                message: /more than 100000 trigger effects/,
                stage: "script",
            });
            expect("requestId" in terminal!).toBe(false);
            expect(bodies.length).toBe(before);
            // The input stage's message stays; no reply was appended.
            expect(texts(await readChat(chaId))).toEqual(["user:hello"]);
        },
        SLOW,
    );

    it("failed preview and previewPrompt jobs leave the chat untouched even with inlayErrorResponse enabled", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const providers = (await single("providers")).data;
        const profile = (await single("modelProfiles")).data.find((item: any) => item.id === profileId);
        try {
            await patchProviders({ inlayErrorResponse: true });
            await patchPreset("modelProfiles", profileId, { maxContext: 100 });
            const chaId = await seedCharacter({
                name: "Ann",
                messages: [{ role: "user", chatId: "u1", data: "A protected final question. ".repeat(200) }],
            });
            const before = await readChat(chaId);
            const requests = bodies.length;
            for (const kind of ["preview", "previewPrompt"]) {
                const result = await job(kind, chaId);
                expect(result.terminal, kind).toMatchObject({
                    type: "error",
                    message: expect.stringContaining("token"),
                });
                expect(await readChat(chaId)).toEqual(before);
            }
            expect(bodies).toHaveLength(requests);
        } finally {
            await patchProviders({ inlayErrorResponse: providers.inlayErrorResponse });
            await patchPreset("modelProfiles", profileId, { maxContext: profile.maxContext });
            vi.useRealTimers();
        }
    });

    it.each(["preview", "previewPrompt"])("returns a %s result despite the lore budget option", async (kind) => {
        await prepareLoreBudgetJob();
        const chaId = await seedCharacter({
            name: "Ann",
            messages: [{ role: "user", data: "q", chatId: "u1" }],
            extra: overBudgetLore(),
        });
        const before = bodies.length;
        const result = await job(kind, chaId, { stopOverLoreBudget: true });
        expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
        if (result.terminal?.type !== "done") throw new Error(JSON.stringify(result.terminal));
        const messages =
            kind === "preview"
                ? (result.terminal.result as { messages: { role: string; content: string }[] }).messages
                : JSON.parse(result.terminal.result as string).body.messages;
        expect(messages.at(-1)).toMatchObject({ role: "user", content: "q" });
        expect(bodies).toHaveLength(before);
        expect(texts(await readChat(chaId))).toEqual(["user:q"]);
    });

    it(
        "previewPrompt answers the provider body and preview the assembled messages, generating nothing",
        async () => {
            const chaId = await seedCharacter({ name: "Ann", messages: [{ role: "user", data: "q", chatId: "u1" }] });
            const before = bodies.length;
            const body = await job("previewPrompt", chaId, {}, { observeStages: true });
            expect(body.terminal?.type).toBe("done");
            expect(body.events.filter((event) => event.type === "stage").map((event) => event.stage)).toEqual([
                "preparing",
            ]);
            const parsed = JSON.parse((body.terminal as any).result);
            expect(parsed.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\/chat\/completions$/);
            expect(parsed.body.model).toBe("m");
            const preview = await job("preview", chaId, {}, { observeStages: true });
            expect(preview.terminal?.type).toBe("done");
            expect(preview.events.filter((event) => event.type === "stage").map((event) => event.stage)).toEqual([
                "preparing",
            ]);
            const formated = (preview.terminal as any).result.messages as { role: string; content: string }[];
            expect(formated[0]).toEqual({ role: "system", content: "Main Ann\n\nDesc of Ann" });
            expect(formated.at(-1)).toMatchObject({ role: "user", content: "q" });
            expect(bodies.length).toBe(before);
            expect(texts(await readChat(chaId))).toEqual(["user:q"]);
        },
        SLOW,
    );

    it(
        "presetChain runs the input stage on the admitted preset, uses the picked preset for the prompt and output hook, and toasts a missing name",
        async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            providerState.mode = { chunks: ["Picked."], delayMs: 0 };
            await patchProviders({ presetChain: "Alpha, Missing" }); // generationRandom is 0.
            try {
                const input = { input: "hi there", userMessageId: "u" };
                const { events, terminal } = await job("send", chaId, input, {
                    hooks: { ...NO_GENERATION_HOOKS, scripts: ["editinput", "editoutput"] },
                    answerCallback: (event) => ({ outcome: "answered", value: event.payload.text }),
                });
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                // The admitted preset's editinput regex ran (Alpha has none); the prompt is Alpha's.
                expect(texts(await readChat(chaId))).toEqual(["user:hello there", "char:Picked."]);
                expect(bodies.at(-1).messages[0].content).toBe("Alpha Ann");
                expect(events.filter((event) => event.type === "callback")).toMatchObject([
                    { name: "editinput", targets: { presetId } },
                    { name: "editoutput", targets: { presetId: "preset-alpha" } },
                ]);
                expect(events.map((event) => event.type)).not.toContain("preset");

                await patchProviders({ presetChain: "Missing" });
                const missing = await job("preview", chaId);
                expect(missing.terminal?.type).toBe("done");
                expect(notices(missing.events, "alertToast").map((event) => event.payload.message)).toEqual([
                    "Cannot find preset: Missing",
                ]);
                expect(((missing.terminal as any).result.messages as any[])[0].content).toMatch(/^Main Ann/);
            } finally {
                await patchProviders({ presetChain: "" });
            }
        },
        SLOW,
    );

    it(
        "runs the plugin editinput hook as a callback: an answer replaces the text before the regex, a hook failure ends the send",
        async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            providerState.mode = { chunks: ["Ok."], delayMs: 0 };
            const hooks = { ...NO_GENERATION_HOOKS, scripts: ["editinput" as const] };
            const callbacks: any[] = [];
            const answered = await job(
                "send",
                chaId,
                { input: "hi you", userMessageId: "u1" },
                {
                    hooks,
                    answerCallback: (event) => {
                        callbacks.push(event);
                        return { outcome: "answered", value: `plugin said ${event.payload.text}` };
                    },
                },
            );
            expect(answered.terminal?.type, JSON.stringify(answered.terminal)).toBe("done");
            expect(callbacks.map((event) => [event.name, event.payload])).toEqual([["editinput", { text: "hi you" }]]);
            expect(callbacks[0].targets).toMatchObject({ presetId, personaId, chatRef: { chaId, chatId: "k" } });
            expect(texts(await readChat(chaId))).toEqual(["user:plugin said hello you", "char:Ok."]);

            const failed = await job(
                "send",
                chaId,
                { input: "hi again", userMessageId: "u2" },
                { hooks, answerCallback: () => ({ outcome: "failed", failure: "hook", error: "plugin broke" }) },
            );
            expect(failed.terminal).toMatchObject({
                type: "error",
                status: 500,
                message: /plugin hook failed.*plugin broke/,
                stage: "script",
            });
            expect(texts(await readChat(chaId))).toHaveLength(2);
            // A failure of the callback itself (a barrier, a timeout, a disconnect) is latched as the
            // job's fatal failure: still the script's stage, not the input stage's.
            const barrier = await job(
                "send",
                chaId,
                { input: "hi once more", userMessageId: "u3" },
                {
                    hooks,
                    answerCallback: () => ({ outcome: "failed", failure: "barrier", error: "local changes discarded" }),
                },
            );
            expect(barrier.terminal).toMatchObject({
                type: "error",
                status: 500,
                message: /editinput callback failed \(barrier\)/,
                stage: "script",
            });
            expect("requestId" in barrier.terminal!).toBe(false);
            expect(texts(await readChat(chaId))).toHaveLength(2);
        },
        SLOW,
    );

    it(
        "a stream that breaks after its chunks ends the job as the request's failure, naming the request, with the text so far stored and the lock released",
        async () => {
            const chaId = await seedCharacter({ name: "Ann", messages: [{ role: "user", data: "q", chatId: "u1" }] });
            // The socket breaks only once the owner saw the first chunk: the runner read it before.
            const seen = deferred<void>();
            providerState.mode = {
                chunks: ["First.", " Never."],
                delayMs: 0,
                breakAfterChunks: 1,
                breakWhen: seen.promise,
            };
            // The clock stands still, so no periodic checkpoint stores the text: the failure's write must.
            const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
            const cleanup = cleanupOnce(() => {
                clock.mockRestore();
                seen.resolve();
                providerState.mode = { chunks: ["x"], delayMs: 0 };
            });
            try {
                const { body, events, terminal } = await job("send", chaId, {}, { onChunk: () => seen.resolve() });
                expect(terminal).toMatchObject({ type: "error", status: 500, reason: "failed", stage: "request" });
                const rows = await historyOf(body.jobId);
                const errored = rows.filter((row) => row.status === "error");
                expect(errored).toHaveLength(1);
                expect((terminal as any).requestId).toBe(errored[0].id);
                // No error event in the body: no code on the event nor on the row.
                expect("providerCode" in terminal!).toBe(false);
                expect(errored[0].providerCode).toBeNull();
                expect(streamedTexts(events).map((chunk) => chunk.text)).toEqual(["First."]);
                const chat = await readChat(chaId);
                expect(texts(chat)).toEqual(["user:q", "char:First."]);
                expect(await clientSetText(chaId, chat.data.message.at(-1).chatId, "tab edit")).toBe(200);
            } finally {
                cleanup();
            }
        },
        SLOW,
    );
});

describe("the final token recheck with a prompt template", () => {
    const diceId = "recheck-dice";
    const maxContext = 200;
    const maxResponse = 100;

    beforeEach(async () => {
        const preset = (await single("presets")).data.find((item: any) => item.id === presetId);
        const profile = (await single("modelProfiles")).data.find((item: any) => item.id === profileId);
        const providers = (await single("providers")).data;
        const modules = await single("modules");
        const previousMode = providerState.mode;
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        onTestFinished(async () => {
            vi.useRealTimers();
            providerState.mode = previousMode;
            await patchPreset("modelProfiles", profileId, profile);
            await patchPreset("presets", presetId, { ...preset, promptTemplate: preset.promptTemplate });
            await patchProviders(providers);
            const current = await single("modules");
            const restored = await batch({
                ops: [{ kind: "modules", id: "main", baseRevision: current.revision, data: modules.data ?? [] }],
            });
            expect(restored.status, JSON.stringify(restored.body)).toBe(200);
        });
        providerState.mode = { chunks: ["Reply."], delayMs: 0 };
        await patchProviders({ useStreaming: false, autoContinueChat: false, inlayErrorResponse: false });
        await patchPreset("modelProfiles", profileId, { maxContext });
        await patchPreset("presets", presetId, {
            maxResponse,
            regex: [],
            promptTemplate: [{ type: "chat", rangeStart: 0, rangeEnd: "end" }],
            promptSettings: { ...preset.promptSettings, trimStartNewChat: true, sendName: false },
        });
        const configured = await batch({
            ops: [
                {
                    kind: "modules",
                    id: "main",
                    baseRevision: modules.revision ?? null,
                    data: [...(modules.data ?? []), { id: diceId, name: "Dice", mcp: { url: "internal:dice" } }],
                },
            ],
        });
        expect(configured.status).toBe(200);
    });

    it("refuses a send one token over budget without losing its user row and sends the adjacent fitting turn intact", async () => {
        // With 100 reply tokens and 64 for the dice schema, 36 remain for history including 3 per message.
        const fitting = "detail ".repeat(33).trim();
        const overBudget = `${fitting} detail`;
        const character = { name: "Ann", extra: { firstMessage: "", desc: "" }, chat: { modules: [diceId] } };
        const before = bodies.length;

        const refusedChat = await seedCharacter(character);
        const refused = await job("send", refusedChat, { input: overBudget, userMessageId: "over" });
        expect(refused.terminal).toMatchObject({
            type: "error",
            stage: "assembly",
            message:
                "Error: The minimum required token is greater than the max context size.\n\n" +
                `At token rechecking. Required Tokens: ${maxContext + 1}`,
        });
        expect(bodies).toHaveLength(before);
        expect((await readChat(refusedChat)).data.message).toMatchObject([
            { role: "user", chatId: "over", data: overBudget },
        ]);

        const fittingChat = await seedCharacter(character);
        const sent = await job("send", fittingChat, { input: fitting, userMessageId: "fit" });
        expect(sent.terminal).toMatchObject({ type: "done" });
        expect(bodies.slice(before)).toEqual([
            expect.objectContaining({
                messages: [{ role: "user", content: fitting }],
                tools: [expect.objectContaining({ function: expect.objectContaining({ name: "rollDice" }) })],
            }),
        ]);
    });

    it("keeps the newest user turn and trailing reply when a Continue trims older history", async () => {
        // Put the recent exchange first so the recheck reaches the reply before the removable older turn.
        await patchPreset("presets", presetId, {
            promptTemplate: [
                { type: "chat", rangeStart: -2, rangeEnd: "end" },
                { type: "chat", rangeStart: 0, rangeEnd: -2 },
            ],
        });
        const question = "question";
        const reply = "answer";
        const chaId = await seedCharacter({
            name: "Ann",
            extra: { firstMessage: "", desc: "" },
            chat: { modules: [diceId] },
            messages: [
                { role: "user", chatId: "old", data: "detail ".repeat(28).trim() },
                { role: "user", chatId: "recent", data: question },
                { role: "char", chatId: "reply", data: reply },
            ],
        });
        const before = bodies.length;

        const { terminal } = await job("continue", chaId);

        expect(terminal).toMatchObject({ type: "done", messageId: "reply" });
        const sent = bodies.slice(before);
        expect(sent).toHaveLength(1);
        expect(sent[0].messages.filter(({ role }: { role: string }) => role !== "system")).toEqual([
            { role: "user", content: question },
            { role: "assistant", content: reply },
        ]);
    });
});

describe("the route", () => {
    it("accepts userMessageId only for send, continue, and reroll jobs", async () => {
        const chaId = await seedCharacter({ name: "Ann" });
        for (const kind of ["preview", "previewPrompt"]) {
            const res = await job(kind, chaId, { userMessageId: "u-x" });
            expect(res.status, kind).toBe(400);
            expect(res.body.error).toMatch(/userMessageId is only for send, continue, and reroll jobs/);
        }
        for (const userMessageId of ["", "x".repeat(600)]) {
            const bad = await job("send", chaId, { userMessageId });
            expect(bad.status).toBe(400);
            expect(bad.body.error).toMatch(/userMessageId must be an id/);
        }
    });
});

it.each(["buffered", "streaming"] as const)(
    "persists truncated generationInfo on %s length stop and clears it when Continue finishes naturally",
    async (mode) => {
        const chaId = await seedCharacter({
            name: "Ann",
            messages: [{ role: "user", chatId: "u1", data: "Tell a story." }],
        });
        const upstream = vi
            .spyOn(server.context.llmRequests, "runInJob")
            .mockImplementationOnce(async () =>
                mode === "buffered"
                    ? { type: "success", result: "Half a sen", endReason: "length" }
                    : {
                          type: "streaming",
                          result: new ReadableStream<Record<string, string>>({
                              start(controller) {
                                  controller.enqueue({ "0": "Half" });
                                  controller.enqueue({ "0": "Half a sen", __endReason: "length" });
                                  controller.close();
                              },
                          }),
                      },
            )
            .mockImplementationOnce(async () =>
                mode === "buffered"
                    ? { type: "success", result: "tence." }
                    : {
                          type: "streaming",
                          result: new ReadableStream<Record<string, string>>({
                              start(controller) {
                                  controller.enqueue({ "0": "tence." });
                                  controller.close();
                              },
                          }),
                      },
            );
        onTestFinished(() => upstream.mockRestore());

        const first = await runPromptJob("send", chaId);
        expect(first).toMatchObject({ type: "done" });
        const replyId = (await readChat(chaId)).data.message.at(-1).chatId;
        expect((await readChat(chaId)).data.message.at(-1).generationInfo).toMatchObject({
            stopReason: "length",
            truncated: true,
        });

        const continued = await runPromptJob("continue", chaId, { continueMessageId: replyId });
        expect(continued).toMatchObject({ type: "done" });
        const info = (await readChat(chaId)).data.message.at(-1).generationInfo;
        expect(info?.stopReason).toBeUndefined();
        expect(info?.truncated).toBeUndefined();
    },
);
