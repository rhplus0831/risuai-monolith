// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type GenerationEvent, NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import type { ChangeFeedEvent } from "../data/changeFeed.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { LLMFormat } from "../../../shared/llm.ts";
import { sumFigures } from "../../../shared/llm/usage.ts";
import { messageFigures } from "../../../shared/rerollCandidates.ts";
import { DICE_TOOLS } from "../mcp/dice.ts";
import { MAX_JOB_TOOL_CALLS } from "../mcp/jobTools.ts";
import { trimUntilPunctuation } from "../prompt/runner.ts";
import * as resourceStores from "../data/resourceStore.ts";
import type { ChatGroup, ChatOp } from "../../../shared/chats.ts";
import type { requestDataResponse } from "../llm/request.ts";
import { sse } from "./llmRequestsHarness.ts";
import {
    deferred,
    cleanupOnce,
    providerState,
    socketOpen,
    bodies,
    runnerStore,
    runnerTokens,
    runnerFeed,
    server,
    transformers,
    epoch,
    presetId,
    profileId,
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
    type JobOptions,
    job,
    streamedTexts,
    notices,
} from "./promptRunnerHarness.ts";

it("keeps whitespace after the last complete sentence", () => {
    const complete = "  Done。\t\n  ";
    const reply = complete + "unfinished" + " \t\u00a0".repeat(64);
    expect(trimUntilPunctuation(reply)).toBe(complete);
    expect(trimUntilPunctuation(complete)).toBe(complete);
    expect(trimUntilPunctuation(" \tpart one\npart two ")).toBe(" \t");
    expect(trimUntilPunctuation(" \u3000\n")).toBe(" \u3000\n");
    expect(trimUntilPunctuation("No end")).toBe("");
    expect(trimUntilPunctuation("e\u0301\nunfinished")).toBe("e\u0301\n");
});

// A send as a server job end to end (`server/src/prompt/runner.ts`): Half Streaming, reply stream
// response checks, and in-place reply candidates.

describe("Half Streaming", () => {
    let providers: Record<string, unknown>;
    let profile: Record<string, unknown>;
    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        providers = (await single("providers")).data;
        profile = (await single("modelProfiles")).data.find((entry: any) => entry.id === profileId);
        await patchProviders({
            useStreaming: false,
            halfStreaming: true,
            autoContinueChat: false,
            removeIncompleteResponse: false,
            inlayErrorResponse: false,
            presetChain: "",
        });
    });
    afterEach(async () => {
        await patchProviders(providers);
        await patchPreset("modelProfiles", profileId, profile);
        vi.useRealTimers();
    });

    /**
     * Hold provider completion independently of the job's clock. `jobId` comes from the job's own `accepted`;
     * `acceptance` is the reply's, awaited only when the reply has a row while it streams (`rowWhileStreaming`:
     * a continue's or a reroll's, or a reply that is not quiet). A quiet new reply has none.
     */
    async function heldStream(
        chaId: string,
        kind = "send",
        extra = {},
        options: JobOptions = {},
        rowWhileStreaming = kind !== "send",
    ) {
        let controller!: ReadableStreamDefaultController<Record<string, string>>;
        const stream = new ReadableStream<Record<string, string>>({
            start(value) {
                controller = value;
            },
        });
        const requested = deferred<void>();
        const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementationOnce(async () => {
            await socketOpen;
            requested.resolve();
            return { type: "streaming", result: stream };
        });
        const started = deferred<string>();
        const accepted = deferred<Extract<GenerationEvent, { type: "accepted" }>>();
        const pending = job(kind, chaId, extra, {
            ...options,
            streamedRows: true,
            onEvent(event) {
                options.onEvent?.(event);
                if (event.type === "accepted") started.resolve(event.jobId);
                if (event.type === "accepted" && event.messageId) accepted.resolve(event);
            },
        });
        const close = () => {
            try {
                controller.close();
            } catch {
                // An abort or read failure may already have closed the stream.
            }
        };
        onTestFinished(async () => {
            close();
            await pending;
            upstream.mockRestore();
        });
        const [jobId, acceptance] = await Promise.all([
            started.promise,
            rowWhileStreaming ? accepted.promise : undefined,
            requested.promise,
        ]);
        return { controller, upstream, pending, jobId, acceptance, close };
    }

    it.each([
        { useStreaming: false, halfStreaming: true, quiet: true, modelId: "reverse_proxy" },
        { useStreaming: true, halfStreaming: true, quiet: false, modelId: "reverse_proxy" },
        { useStreaming: true, halfStreaming: false, quiet: false, modelId: "reverse_proxy" },
        { useStreaming: false, halfStreaming: false, quiet: false, modelId: "pluginmodel:::own-stream" },
    ])(
        "meters and completes a stream with Response Streaming=$useStreaming and Half Streaming=$halfStreaming; quiet=$quiet",
        async ({ useStreaming, halfStreaming, quiet, modelId }) => {
            await patchProviders({ useStreaming, halfStreaming });
            await patchPreset("modelProfiles", profileId, { modelId });
            const chaId = await seedCharacter({ name: "Ann", messages: [{ role: "user", chatId: "u", data: "q" }] });
            const callbacks: Extract<GenerationEvent, { type: "callback" }>[] = [];
            const h = await heldStream(
                chaId,
                "send",
                {},
                {
                    hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"] },
                    answerCallback(event) {
                        callbacks.push(event);
                        return { outcome: "answered", value: "Processed whole reply." };
                    },
                },
                !quiet,
            );
            const request = h.upstream.mock.calls[0][0].arg;
            if (quiet) expect(request.forceStreaming).toBe(true);
            else expect(request).not.toHaveProperty("forceStreaming");
            if (!quiet) expect(h.acceptance).toMatchObject({ text: "", seq: 0 });
            const initial = await readChat(chaId);
            // A quiet new reply has no row while it streams: no client shows an empty reply.
            expect(initial.data.message.at(-1)).toMatchObject(quiet ? { chatId: "u" } : { role: "char", data: "" });
            const since = Date.now();
            const count = vi.spyOn(runnerTokens, "countLocal");
            onTestFinished(() => count.mockRestore());
            h.controller.enqueue({ primary: "hello world" });
            await vi.advanceTimersByTimeAsync(3000);
            // A count crosses to the tokenizer worker, which answers outside the fake timers' microtask flush.
            expect(count).toHaveBeenCalled();
            await Promise.all(count.mock.results.map((result) => result.value));
            await vi.advanceTimersByTimeAsync(0);
            const output = server.context.generationJobs.generationSnapshot()[0].output;
            expect(output).toMatchObject({ since });
            expect(output!.tokens).toBeGreaterThan(0);
            const during = await readChat(chaId);
            if (quiet) {
                expect(during.revision).toBe(initial.revision);
                expect(during.data.message.at(-1)).toMatchObject({ chatId: "u" });
            } else {
                expect(during.revision).not.toBe(initial.revision);
                expect(during.data.message.at(-1).data).toBe("hello world");
            }
            h.controller.enqueue({ primary: "hello world. Completed." });
            h.close();
            const result = await h.pending;
            const reply = (await readChat(chaId)).data.message.at(-1);
            expect(reply).toMatchObject({ role: "char", data: "Processed whole reply." });
            expect(result.terminal).toMatchObject({ type: "done", messageId: h.acceptance?.messageId ?? reply.chatId });
            expect(callbacks).toHaveLength(1);
            expect(callbacks[0].payload).toEqual({ text: "hello world. Completed." });
            const chunks = streamedTexts(result.events);
            expect(chunks.map((chunk) => chunk.text)).toEqual(quiet ? [] : ["hello world", "hello world. Completed."]);
            const patches = result.events.filter((event) => event.type === "chatPatch");
            const sequences = patches.flatMap((event) => event.streaming.map((entry: { seq: number }) => entry.seq));
            expect(sequences.length).toBeGreaterThan(0);
            if (quiet) {
                expect(sequences.every((seq) => seq === 0)).toBe(true);
                expect(patches.flatMap((event) => event.messages ?? []).some((entry) => entry.streamed)).toBe(false);
                // The row first reaches the client with the whole raw reply, and no reply acceptance precedes it.
                const replyRows = patches
                    .flatMap((event) => event.messages ?? [])
                    .filter((entry) => entry.message?.chatId === reply.chatId);
                expect(replyRows[0].message.data).toBe("hello world. Completed.");
                expect(result.events.some((event) => event.type === "accepted" && event.messageId)).toBe(false);
            } else {
                expect(sequences).toContain(1);
                expect(
                    patches.flatMap((event) => event.messages ?? []).some((entry) => entry.streamed?.seq === 1),
                ).toBe(true);
            }
        },
    );

    it.each([
        { kind: "send", expected: "Partial reply." },
        { kind: "continue", expected: "Previous reply. Partial reply." },
        { kind: "reroll", expected: "Previous reply. " },
    ])("keeps the correct stored reply when a quiet $kind is aborted", async ({ kind, expected }) => {
        const candidates = [
            { id: "first", data: "First reply." },
            { id: "previous", data: "Previous reply. " },
        ];
        const chaId = await seedCharacter({
            name: "Ann",
            messages: [
                { role: "user", chatId: "u", data: "q" },
                ...(kind === "send"
                    ? []
                    : [{ role: "char", chatId: "r", data: "Previous reply. ", candidates, selected: 1 }]),
            ],
        });
        const h = await heldStream(chaId, kind, kind === "reroll" ? { rerollMessageId: "r" } : {});
        expect(h.upstream.mock.calls[0][0].arg.forceStreaming).toBe(true);
        if (kind === "send") expect(h.acceptance).toBeUndefined();
        else expect(h.acceptance).toMatchObject({ text: kind === "continue" ? "Previous reply. " : "", seq: 0 });
        h.controller.enqueue({ primary: "Partial reply." });
        await vi.advanceTimersByTimeAsync(0);
        const stopped = await api(`/api/generations/${h.jobId}?clientId=tab`, { method: "DELETE" });
        expect(stopped.status).toBe(200);
        const result = await h.pending;
        expect(result.terminal).toMatchObject({ type: "error", reason: "aborted", status: 499 });
        expect(streamedTexts(result.events)).toEqual([]);
        // A quiet new reply is never accepted; a continue or a reroll is, once, when its row is locked.
        const replyAcceptances = result.events.filter((event) => event.type === "accepted" && event.messageId);
        expect(replyAcceptances).toHaveLength(kind === "send" ? 0 : 1);
        const reply = (await readChat(chaId)).data.message.at(-1);
        expect(reply.data).toBe(expected);
        if (kind !== "send") expect(reply.chatId).toBe("r");
        if (kind === "reroll") expect(reply).toMatchObject({ candidates, selected: 1 });
        expect(await clientSetText(chaId, reply.chatId, expected)).toBe(200);
    });

    it("writes no reply row when a quiet send is stopped before any text arrives", async () => {
        const question = { role: "user", chatId: "u", data: "q" };
        const chaId = await seedCharacter({ name: "Ann", messages: [question] });
        const h = await heldStream(chaId);
        const stopped = await api(`/api/generations/${h.jobId}?clientId=tab`, { method: "DELETE" });
        expect(stopped.status).toBe(200);
        const result = await h.pending;
        expect(result.terminal).toMatchObject({ type: "error", reason: "aborted", status: 499 });
        expect((await readChat(chaId)).data.message).toMatchObject([question]);
        expect((await readChat(chaId)).data.message).toHaveLength(1);
    });

    it("trims an incomplete quiet reply before processing the completed stream", async () => {
        await patchProviders({ removeIncompleteResponse: true });
        const chaId = await seedCharacter({ name: "Ann" });
        const h = await heldStream(chaId);
        h.controller.enqueue({ primary: "A whole sentence. An unfinished tail" });
        h.close();
        const result = await h.pending;
        expect(result.terminal?.type).toBe("done");
        expect(streamedTexts(result.events)).toEqual([]);
        expect((await readChat(chaId)).data.message.at(-1).data).toBe("A whole sentence.");
    });

    it.each([
        {
            scenario: "punctuation-trimmed updates",
            removeIncompleteResponse: true,
            snapshots: [
                "Unfinished",
                "Unfinished tail",
                "First.",
                "First. unfinished",
                "First. Second.",
                "First. Second. unfinished tail",
            ],
        },
        {
            scenario: "identical and whitespace-only updates",
            removeIncompleteResponse: false,
            snapshots: ["", "", "First.", "First.", "First. \n", "First. Second.", "First. Second.  "],
        },
    ])(
        "skips $scenario without spending a chunk sequence or losing the completed reply",
        async ({ removeIncompleteResponse, snapshots }) => {
            await patchProviders({
                useStreaming: true,
                removeIncompleteResponse,
                // The punctuation-trimmed display is shorter than this minimum; response checks use raw text.
                minResponseLengthModel: removeIncompleteResponse ? 20 : 0,
            });
            const chaId = await seedCharacter({ name: "Ann" });
            const h = await heldStream(chaId, "send", {}, {}, true);
            // A deterministic tokenizer boundary makes the raw output estimate observable while the stream is held.
            const count = vi.spyOn(runnerTokens, "countLocal").mockImplementation(async (text) => text.length);
            onTestFinished(() => count.mockRestore());
            for (const [index, primary] of snapshots.entries()) {
                h.controller.enqueue({
                    __usage: JSON.stringify({ completion_tokens: index }),
                    primary,
                    alternative: index === snapshots.length - 1 ? "Last alternative." : "Earlier alternative.",
                });
                await vi.advanceTimersByTimeAsync(1000);
            }
            expect(
                server.context.generationJobs.generationSnapshot().find((entry) => entry.jobId === h.jobId)?.output
                    ?.tokens,
            ).toBe(snapshots.at(-1)!.length);
            h.close();
            const result = await h.pending;
            expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
            expect(streamedTexts(result.events).map(({ seq, text }) => ({ seq, text }))).toEqual([
                { seq: 1, text: "" },
                { seq: 2, text: "First." },
                { seq: 3, text: "First. Second." },
            ]);
            const reply = (await readChat(chaId)).data.message.at(-1);
            expect(reply.data).toBe("First. Second.");
            // The final provider update is suppressed on the wire, but still supplies the alternative sample.
            expect(reply.candidates.map((candidate: { data: string }) => candidate.data)).toEqual([
                "First. Second.",
                "Last alternative.",
            ]);
            const coverage = result.events
                .filter((event) => event.type === "chatPatch")
                .flatMap((event) => event.streaming);
            expect(coverage.at(-1)).toEqual({
                messageId: h.acceptance!.messageId,
                generationId: h.acceptance!.generationId,
                seq: 3,
            });
        },
    );

    it("sends shrinking display text, including an empty replacement, with contiguous chunk bases", async () => {
        await patchProviders({ useStreaming: true, removeIncompleteResponse: true });
        const chaId = await seedCharacter({ name: "Ann" });
        const h = await heldStream(chaId, "send", {}, {}, true);
        for (const primary of [
            "First. Second.",
            "First. Second.",
            "First. unfinished",
            "Unfinished",
            "Unfinished tail",
            "Done.",
        ]) {
            h.controller.enqueue({ primary });
        }
        h.close();
        const result = await h.pending;
        expect(result.terminal?.type).toBe("done");
        expect(streamedTexts(result.events).map(({ seq, text }) => ({ seq, text }))).toEqual([
            { seq: 1, text: "First. Second." },
            { seq: 2, text: "First." },
            { seq: 3, text: "" },
            { seq: 4, text: "Done." },
        ]);
        expect((await readChat(chaId)).data.message.at(-1).data).toBe("Done.");
    });

    describe("reply stream response checks", () => {
        beforeEach(async () => {
            await patchProviders({ minResponseLengthModel: 6, banCharacterset: ["Cyrl"], requestRetrys: 1 });
        });

        function stream(...snapshots: string[]): requestDataResponse {
            return {
                type: "streaming",
                result: new ReadableStream({
                    start(controller) {
                        for (const text of snapshots) controller.enqueue({ "0": text });
                        controller.close();
                    },
                }),
            };
        }

        function scriptReplies(...answers: requestDataResponse[]) {
            let attempts = 0;
            const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementation(async () => {
                await socketOpen;
                const answer = answers[attempts++];
                if (!answer) throw new Error(`Unexpected provider request ${attempts}`);
                return { ...answer, request: { id: `request-${attempts}`, providerCode: null } };
            });
            onTestFinished(() => upstream.mockRestore());
            return upstream;
        }

        const acceptances = (events: GenerationEvent[]) => events.filter((e) => e.type === "accepted" && e.messageId);
        const question = { role: "user", chatId: "u", data: "Question." };
        const shortError = "The model's answer was shorter than the minimum (3 < 6)";

        it("stores a completed reply and succeeds when a banned script setting is invalid", async () => {
            await patchProviders({ banCharacterset: ["NotAScript"] });
            const chaId = await seedCharacter({ name: "Ann" });
            const upstream = scriptReplies(stream("Saved reply."));
            const { terminal } = await job("send", chaId);
            expect(texts(await readChat(chaId))).toEqual(["char:Saved reply."]);
            expect(terminal).toMatchObject({ type: "done" });
            expect(upstream).toHaveBeenCalledTimes(1);
        });

        it.each([
            { rejected: "No.", cause: "is too short" },
            { rejected: "Привет", cause: "contains a banned script" },
        ])("retries a quiet reply that $cause and stores one row for the second answer", async ({ rejected }) => {
            const chaId = await seedCharacter({ name: "Ann" });
            const upstream = scriptReplies(stream(rejected), stream("Second answer."));
            const { terminal, events } = await job("send", chaId);
            expect(upstream).toHaveBeenCalledTimes(2);
            const rows = (await readChat(chaId)).data.message;
            expect(rows).toMatchObject([{ role: "char", data: "Second answer." }]);
            expect(terminal).toMatchObject({ type: "done", messageId: rows[0].chatId });
            expect(acceptances(events)).toEqual([]);
            expect(events.filter((e) => e.type === "retry" && e.retry !== null)).toMatchObject([{ retry: 1 }]);
            expect(streamedTexts(events)).toEqual([]);
        });

        it("stores the last rejected quiet reply and names its request after exhausting the reply's own budget", async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            const failure = { type: "fail", result: "temporary failure" } as const;
            // Each request uses its outer retry before delivering a stream to the reply check.
            const upstream = scriptReplies(failure, stream("?"), failure, stream("No."));
            const { terminal } = await job("send", chaId);
            expect(terminal).toMatchObject({
                type: "error",
                stage: "request",
                requestId: "request-4",
                message: shortError,
            });
            expect(texts(await readChat(chaId))).toEqual(["char:No."]);
            expect(upstream).toHaveBeenCalledTimes(4);
        });

        it("writes no quiet reply row when stopped after the rejected output estimate clears", async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            const h = await heldStream(chaId);
            h.upstream.mockResolvedValue({ type: "fail", result: "Unexpected second request", noRetry: true });
            // Let the first output count publish, then end the stream. Stop synchronously on its removal,
            // before another request can dispatch.
            await vi.advanceTimersByTimeAsync(1000);
            let metered = false;
            const unsubscribe = runnerFeed.subscribe((event) => {
                if (event.type !== "generation" || event.jobId !== h.jobId || event.state !== "running") return;
                if (event.output) {
                    metered = true;
                    h.close();
                } else if (metered && !event.retry) {
                    server.context.generationJobs.abort(event.jobId, "tab");
                }
            });
            onTestFinished(unsubscribe);
            h.controller.enqueue({ primary: "No." });
            const { terminal, events } = await h.pending;
            expect(terminal).toMatchObject({ type: "error", reason: "aborted" });
            expect(h.upstream).toHaveBeenCalledTimes(1);
            expect(streamedTexts(events)).toEqual([]);
            expect((await readChat(chaId)).data.message).toEqual([]);
        });

        it("appends the reply and runs editoutput at its row's index when a quiet retry answers buffered", async () => {
            const chaId = await seedCharacter({
                name: "Ann",
                messages: [question],
                customscript: [
                    {
                        comment: "Show the row index",
                        type: "editoutput",
                        in: "answer",
                        out: "answer at row {{chatindex}}",
                    },
                ],
            });
            const upstream = scriptReplies(stream("No."), { type: "success", result: "Buffered answer." });
            const { terminal, events } = await job("send", chaId);
            const rows = (await readChat(chaId)).data.message;
            expect(rows).toMatchObject([question, { role: "char", data: "Buffered answer at row 1." }]);
            expect(acceptances(events)).toEqual([]);
            expect(terminal).toMatchObject({ type: "done", messageId: rows[1].chatId });
            expect(upstream).toHaveBeenCalledTimes(2);
        });

        it.each([
            {
                inlay: false,
                outcome: "fails the send and writes no row",
                rows: [],
                expected: { type: "error", stage: "request", requestId: "request-2", message: "upstream failed" },
            },
            {
                inlay: true,
                outcome: "appends the error as the reply and stops",
                rows: [{ role: "char", data: "```risuerror\nupstream failed\n```" }],
                expected: { type: "done", stopped: true },
            },
        ])(
            "a failed quiet retry $outcome with inlayErrorResponse=$inlay",
            async ({ inlay, expected, rows: stored }) => {
                await patchProviders({ inlayErrorResponse: inlay });
                const chaId = await seedCharacter({ name: "Ann" });
                const upstream = scriptReplies(stream("No."), {
                    type: "fail",
                    result: "upstream failed",
                    noRetry: true,
                });
                const { terminal, events } = await job("send", chaId);
                expect(terminal).toMatchObject(expected);
                const rows = (await readChat(chaId)).data.message;
                expect(rows).toHaveLength(stored.length);
                expect(rows).toMatchObject(stored);
                expect(acceptances(events)).toEqual([]);
                expect(upstream).toHaveBeenCalledTimes(2);
            },
        );

        it("keeps the shown text of a short full stream and fails without a retry or an inlaid error", async () => {
            await patchProviders({ useStreaming: true, inlayErrorResponse: true });
            const chaId = await seedCharacter({ name: "Ann" });
            const upstream = scriptReplies(stream("Long enough.", "No."));
            const { terminal, events } = await job("send", chaId);
            expect(terminal).toMatchObject({
                type: "error",
                stage: "request",
                requestId: "request-1",
                message: shortError,
            });
            expect(streamedTexts(events).map((chunk) => chunk.text)).toEqual(["Long enough.", "No."]);
            expect(texts(await readChat(chaId))).toEqual(["char:No."]);
            expect(upstream).toHaveBeenCalledTimes(1);
        });

        it("fails a reply job at the request stage and stores only text received before the Responses error", async () => {
            const providerUrl = "https://reply-provider.example.test/v1/responses";
            const partial = "Here is what happened.";
            const error = { message: "Provider interrupted the reply" };
            await patchProviders({ useStreaming: true, inlayErrorResponse: true });
            await patchPreset("modelProfiles", profileId, {
                forceReplaceUrl: providerUrl,
                customAPIFormat: LLMFormat.OpenAIResponseAPI,
            });
            const realFetch = globalThis.fetch;
            const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
                if (String(input) !== providerUrl) return realFetch(input, init);
                await socketOpen;
                return sse([
                    JSON.stringify({ type: "response.output_text.delta", delta: partial }),
                    JSON.stringify({ type: "response.failed", response: { error } }),
                ]);
            });
            onTestFinished(() => upstream.mockRestore());

            const chaId = await seedCharacter({ name: "Ann" });
            const { terminal, events } = await job("send", chaId);
            expect(terminal).toMatchObject({
                type: "error",
                stage: "request",
                requestId: expect.any(String),
                message: JSON.stringify(error),
            });
            expect(streamedTexts(events).map(({ text }) => text)).toEqual([partial]);
            expect(texts(await readChat(chaId))).toEqual([`char:${partial}`]);
            expect(upstream.mock.calls.filter(([url]) => String(url) === providerUrl)).toHaveLength(1);
        });

        it("restores the selected candidate when a full-stream reroll is too short", async () => {
            await patchProviders({ useStreaming: true });
            const previous = {
                role: "char",
                chatId: "r",
                data: "Selected reply.",
                selected: 1,
                candidates: [
                    { id: "a", data: "First reply." },
                    { id: "b", data: "Selected reply." },
                ],
            };
            const chaId = await seedCharacter({ name: "Ann", messages: [question, previous] });
            const upstream = scriptReplies(stream("No."));
            const { terminal } = await job("reroll", chaId, { rerollMessageId: "r" });
            expect(terminal).toMatchObject({
                type: "error",
                stage: "request",
                requestId: "request-1",
                message: shortError,
            });
            expect((await readChat(chaId)).data.message).toMatchObject([question, previous]);
            expect(upstream).toHaveBeenCalledTimes(1);
        });

        it.each([
            { suffix: "!", outcome: "accepts a short addition", expected: { type: "done", messageId: "r" } },
            {
                suffix: "x",
                outcome: "rejects a banned script in the addition",
                expected: {
                    type: "error",
                    stage: "request",
                    requestId: "request-1",
                    message: "The model answered in a banned script (Latn)",
                },
            },
        ])("a full-stream continuation $outcome", async ({ suffix, expected }) => {
            await patchProviders({ useStreaming: true, banCharacterset: ["Latn"] });
            const chaId = await seedCharacter({
                name: "Ann",
                messages: [question, { role: "char", chatId: "r", data: "Hi" }],
            });
            const upstream = scriptReplies(stream(suffix));
            const { terminal } = await job("continue", chaId);
            expect(terminal).toMatchObject(expected);
            expect((await readChat(chaId)).data.message).toMatchObject([
                question,
                { chatId: "r", data: "Hi" + suffix },
            ]);
            expect(upstream).toHaveBeenCalledTimes(1);
        });
    });

    it.each([false, true])(
        "keeps a buffered Claude reply on the buffered path with Half Streaming=%s",
        async (halfStreaming) => {
            await patchProviders({ halfStreaming });
            await patchPreset("modelProfiles", profileId, { customAPIFormat: LLMFormat.Anthropic });
            const modules = await single("modules");
            const saved = await batch({
                ops: [
                    {
                        kind: "modules",
                        id: "main",
                        baseRevision: modules.revision ?? null,
                        data: [
                            ...(modules.data ?? []),
                            { id: "half-streaming-dice", name: "Dice", mcp: { url: "internal:dice" } },
                        ],
                    },
                ],
            });
            expect(saved.status).toBe(200);
            onTestFinished(async () => {
                const current = await single("modules");
                await batch({
                    ops: [
                        {
                            kind: "modules",
                            id: "main",
                            baseRevision: current.revision,
                            ...(modules.revision ? { data: modules.data } : { delete: true }),
                        },
                    ],
                });
            });
            const chaId = await seedCharacter({ name: "Ann", chat: { modules: ["half-streaming-dice"] } });
            const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementationOnce(async () => {
                await socketOpen;
                return { type: "success", result: "Buffered reply." };
            });
            const count = vi.spyOn(runnerTokens, "countLocal");
            onTestFinished(() => {
                upstream.mockRestore();
                count.mockRestore();
            });
            const callbacks: Extract<GenerationEvent, { type: "callback" }>[] = [];
            const result = await job(
                "send",
                chaId,
                {},
                {
                    hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"] },
                    answerCallback(event) {
                        callbacks.push(event);
                        return { outcome: "answered", value: "Processed reply." };
                    },
                },
            );
            const request = upstream.mock.calls[0][0];
            if (halfStreaming) expect(request.arg.forceStreaming).toBe(true);
            else expect(request.arg).not.toHaveProperty("forceStreaming");
            expect(request.tools.descriptors.map((tool) => tool.name)).toEqual(DICE_TOOLS.map((tool) => tool.name));
            expect(result.terminal?.type).toBe("done");
            expect(callbacks).toHaveLength(1);
            expect(callbacks[0].payload).toEqual({ text: "Buffered reply." });
            expect((await readChat(chaId)).data.message.at(-1).data).toBe("Processed reply.");
            expect(result.events.filter((event) => event.type === "accepted" && event.messageId)).toEqual([]);
            expect(streamedTexts(result.events)).toEqual([]);
            expect(count).not.toHaveBeenCalled();
        },
    );

    it.each([
        { kind: "previewPrompt", format: LLMFormat.OpenAICompatible },
        { kind: "send", format: LLMFormat.OobaLegacy },
    ])("never forces streaming for $kind with reply format $format", async ({ kind, format }) => {
        await patchPreset("modelProfiles", profileId, { customAPIFormat: format });
        const chaId = await seedCharacter({ name: "Ann" });
        const before = await readChat(chaId);
        const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementationOnce(async () => {
            await socketOpen;
            return { type: "success", result: "Buffered reply." };
        });
        onTestFinished(() => upstream.mockRestore());
        const result = await job(kind, chaId);
        expect(result.terminal?.type).toBe("done");
        expect(upstream).toHaveBeenCalledTimes(1);
        expect(upstream.mock.calls[0][0].arg).not.toHaveProperty("forceStreaming");
        if (kind === "previewPrompt") expect((await readChat(chaId)).data.message).toEqual(before.data.message);
        else expect((await readChat(chaId)).data.message.at(-1).data).toBe("Buffered reply.");
    });
});

describe("usage and cost of a reply made by several requests", () => {
    /** What the provider answers next: its text or a roll of the dice, and the prompt tokens and price it reports for it. */
    let answers: { text: string; roll?: boolean; tokens?: number; usd?: number }[] = [];
    /** The figures of `calls` requests with 10 answer tokens each, as the provider of this suite reports them. */
    const figures = (tokens: number, usd: number, calls = 1) => ({
        usage: {
            inputTokens: tokens,
            uncachedInputTokens: tokens,
            cacheReadTokens: 0,
            outputTokens: 10 * calls,
            totalTokens: tokens + 10 * calls,
            calls,
            source: "provider" as const,
            cacheReadReported: true,
            providerCostUsd: usd,
        },
        cost: { totalUsd: usd, inputUsd: 0, cacheReadUsd: 0, outputUsd: 0, pricingSource: "provider" as const },
    });
    const seed = (extra: Partial<Parameters<typeof seedCharacter>[0]> = {}) =>
        seedCharacter({
            name: "Paid",
            messages: [
                { role: "user", chatId: "u", data: "Question." },
                {
                    role: "char",
                    chatId: "r",
                    data: "First part.",
                    generationInfo: { model: "old", requestId: "first", ...figures(100, 0.01) },
                },
            ],
            ...extra,
        });
    const lastInfo = async (chaId: string) => (await readChat(chaId)).data.message.at(-1).generationInfo;
    let providers: Record<string, unknown>;
    beforeEach(async () => {
        providers = (await single("providers")).data;
        await patchProviders({
            useStreaming: true,
            halfStreaming: false,
            autoContinueChat: false,
            inlayErrorResponse: false,
            banCharacterset: ["Cyrl"],
            requestRetrys: 0,
        });
        providerState.respond = ({ body, seq }) => {
            const { text, roll, tokens, usd } = answers.shift()!;
            const usage = tokens !== undefined && {
                prompt_tokens: tokens,
                completion_tokens: 10,
                total_tokens: tokens + 10,
                prompt_tokens_details: { cached_tokens: 0 },
                cost: usd,
            };
            const call = { name: "rollDice", arguments: '{"notation":"1d1"}' };
            const answer = {
                content: text,
                ...(roll && { tool_calls: [{ index: 0, id: `roll-${seq}`, type: "function", function: call }] }),
            };
            if (!body.stream) {
                return { json: { choices: [{ message: { role: "assistant", ...answer } }], ...(usage && { usage }) } };
            }
            const frames = [{ choices: [{ delta: answer }] }, ...(usage ? [{ choices: [], usage }] : [])];
            return { sse: [...frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`), "data: [DONE]\n\n"] };
        };
    });
    afterEach(async () => {
        providerState.respond = null;
        await patchProviders(providers);
    });

    it.each([true, false])("adds a Continue to what the reply already holds (streaming: %s)", async (useStreaming) => {
        await patchProviders({ useStreaming });
        const chaId = await seed();
        answers = [{ text: " Second part.", tokens: 200, usd: 0.02 }, { text: " Third part." }];
        expect((await job("continue", chaId)).terminal).toMatchObject({ type: "done" });
        const info = await lastInfo(chaId);
        expect(info).toMatchObject(figures(300, 0.03, 2));
        expect(info.requestId).not.toBe("first");
        // A request without reported figures takes nothing away.
        expect((await job("continue", chaId)).terminal).toMatchObject({ type: "done" });
        expect(texts(await readChat(chaId)).at(-1)).toBe("char:First part. Second part. Third part.");
        expect(await lastInfo(chaId)).toMatchObject(figures(300, 0.03, 2));
    });

    it.each([true, false])(
        "counts every auto-continue round, also one that fails after it was paid (streaming: %s)",
        async (useStreaming) => {
            await patchProviders({ useStreaming, autoContinueChat: true });
            const chaId = await seed({ messages: [{ role: "user", chatId: "u", data: "Question." }] });
            answers = [
                { text: "Not finished", tokens: 100, usd: 0.01 },
                { text: " and still not", tokens: 200, usd: 0.02 },
                { text: " Привет.", tokens: 400, usd: 0.04 },
            ];
            const { terminal } = await job("send", chaId);
            expect(terminal).toMatchObject({ type: "error", stage: "request" });
            expect(answers).toEqual([]);
            const info = await lastInfo(chaId);
            expect(info).toMatchObject(figures(700, 0.07, 3));
            expect(info.requestId).toEqual(expect.any(String));
        },
    );

    it.each([
        ["whole", { useStreaming: false }],
        ["quietly streamed", { useStreaming: false, halfStreaming: true }],
    ])("counts a %s answer that was dropped and asked for again", async (_name, settings) => {
        await patchProviders({ ...settings, requestRetrys: 1 });
        const chaId = await seed({ messages: [{ role: "user", chatId: "u", data: "Question." }] });
        answers = [
            { text: "Привет.", tokens: 100, usd: 0.01 },
            { text: "Hello.", tokens: 200, usd: 0.02 },
        ];
        expect((await job("send", chaId)).terminal).toMatchObject({ type: "done" });
        expect(texts(await readChat(chaId)).at(-1)).toBe("char:Hello.");
        expect(await lastInfo(chaId)).toMatchObject(figures(300, 0.03, 2));
    });

    it("keeps the figures of a reply whose emotion picture is chosen by another request", async () => {
        const chaId = await seed({
            messages: [{ role: "user", chatId: "u", data: "Question." }],
            extra: { viewScreen: "emotion", emotionImages: [["happy", "assets/happy.png"]] },
        });
        answers = [
            { text: "Hello.", tokens: 100, usd: 0.01 },
            { text: "happy", tokens: 5, usd: 0.001 },
        ];
        expect((await job("send", chaId)).terminal).toMatchObject({ type: "done" });
        expect(answers).toEqual([]);
        expect(await lastInfo(chaId)).toMatchObject({ ...figures(100, 0.01), requestId: expect.any(String) });
    });

    /** What the whole chat has cost, versions and discarded replies included. */
    const paid = async (chaId: string) => sumFigures((await readChat(chaId)).data.message.flatMap(messageFigures));

    it.each([true, false])(
        "keeps what failed rerolls had cost with the reply that comes back (streaming: %s)",
        async (useStreaming) => {
            await patchProviders({ useStreaming });
            const chaId = await seed();
            for (const calls of [1, 2]) {
                answers = [{ text: "Привет.", tokens: 400, usd: 0.04 }];
                const { terminal } = await job("reroll", chaId, { rerollMessageId: "r" });
                expect(terminal).toMatchObject({ type: "error", stage: "request" });
                expect((await readChat(chaId)).data.message.at(-1)).toMatchObject({
                    data: "First part.",
                    generationInfo: { requestId: "first", ...figures(100, 0.01) },
                    discarded: figures(400 * calls, 0.04 * calls, calls),
                });
            }
            answers = [{ text: "Hello.", tokens: 200, usd: 0.02 }];
            expect((await job("reroll", chaId, { rerollMessageId: "r" })).terminal).toMatchObject({ type: "done" });
            expect(await lastInfo(chaId)).toMatchObject(figures(200, 0.02));
            expect(await paid(chaId)).toEqual(figures(1100, 0.11, 4));
        },
    );

    it.each([
        ["send", true],
        ["send", false],
        ["continue", true],
        ["continue", false],
    ])(
        "stores the figures of a %s with its raw text, before a script can hang (streaming: %s)",
        async (kind, streams) => {
            await patchProviders({ useStreaming: streams });
            const chaId = await seed();
            answers = [{ text: " More.", tokens: 400, usd: 0.04 }];
            // What the server holds at this point is what a restart in the middle of the script leaves.
            let stored: Record<string, any> | undefined;
            await job(kind, chaId, kind === "send" ? { input: "Hi", userMessageId: "u2" } : {}, {
                hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"] },
                answerCallback: async (event) => {
                    stored = (await readChat(chaId)).data.message.at(-1);
                    return { outcome: "answered", value: event.payload.text };
                },
            });
            const continued = kind === "continue";
            expect(stored!.data).toBe(continued ? "First part. More." : "More.");
            expect(stored!.generationInfo).toMatchObject(continued ? figures(500, 0.05, 2) : figures(400, 0.04));
            expect(await paid(chaId)).toEqual(figures(500, 0.05, 2));
        },
    );

    it("counts a failed request of a typed Continue once when its error is saved as a message", async () => {
        await patchProviders({ useStreaming: false, inlayErrorResponse: true });
        const chaId = await seed();
        answers = [{ text: "Привет.", tokens: 400, usd: 0.04 }];
        await job("continue", chaId, { input: "I say", userMessageId: "typed" });
        const [, , typed, error] = (await readChat(chaId)).data.message;
        expect(typed).toMatchObject({ chatId: "typed", data: "I say", generationInfo: figures(400, 0.04) });
        expect(error.data).toContain("risuerror");
        expect(await paid(chaId)).toEqual(figures(500, 0.05, 2));
    });

    it("counts the failed requests of an empty Send whose error is added to the earlier reply", async () => {
        await patchProviders({ useStreaming: false, inlayErrorResponse: true });
        const chaId = await seed();
        const [, before] = (await readChat(chaId)).data.message;
        for (const calls of [1, 2]) {
            answers = [{ text: "Привет.", tokens: 400, usd: 0.04 }];
            expect((await job("send", chaId)).terminal).toMatchObject({ type: "done" });
            const [, reply, ...rest] = (await readChat(chaId)).data.message;
            expect(rest).toEqual([]);
            expect(reply).toEqual({
                ...before,
                data: expect.stringMatching(/^First part\.\n```risuerror/),
                discarded: figures(400 * calls, 0.04 * calls, calls),
            });
        }
    });

    it.each([
        ["a quietly streamed Send", "send", { halfStreaming: true }],
        ["a typed Continue", "continue", {}],
        ["a Send whose error is saved as a message", "send", { inlayErrorResponse: true }],
    ])("lists each refused request of %s once in the overview of costs", async (_name, kind, settings) => {
        await patchProviders({ useStreaming: false, requestRetrys: 1, ...settings });
        const chaId = await seed({ messages: [{ role: "user", chatId: "u", data: "Question." }] });
        answers = [
            { text: "Привет.", tokens: 300, usd: 0.03 },
            { text: "Привет.", tokens: 400, usd: 0.04 },
        ];
        await job(kind, chaId, { input: "I say", userMessageId: "typed" });
        const { items, totals } = (await api(`/api/prompt-snapshots/chat/${chaId}/k`)).body;
        const rows = items.map(({ usage, cost }: ReturnType<typeof figures>) => [usage.inputTokens, cost.totalUsd]);
        expect(rows.sort()).toEqual([
            [300, 0.03],
            [400, 0.04],
        ]);
        expect(totals).toMatchObject({ inputTokens: 700, totalUsd: 0.07 });
    });

    /** A chat that may roll dice. */
    const withDice = async () => {
        const { data } = await single("modules");
        const write = async (next: unknown) => {
            const { revision } = await single("modules");
            const op = { kind: "modules", id: "main", baseRevision: revision ?? null, data: next };
            expect((await batch({ ops: [op] })).status).toBe(200);
        };
        onTestFinished(() => write(data ?? []));
        await write([...(data ?? []), { id: "paid-dice", name: "Dice", mcp: { url: "internal:dice" } }]);
        return { chat: { modules: ["paid-dice"] } };
    };

    it.each([
        ["continue", true],
        ["continue", false],
        ["reroll", true],
        ["reroll", false],
    ])("counts what a stopped %s had used before its tool call was answered (streaming: %s)", async (kind, streams) => {
        await patchProviders({ useStreaming: streams });
        const chaId = await seed(await withDice());
        answers = [
            { text: "", roll: true, tokens: 400, usd: 0.04 },
            { text: "Never read.", tokens: 800, usd: 0.08 },
        ];
        let jobId = "";
        providerState.onRequest = async () => {
            if (answers.length === 1) await api(`/api/generations/${jobId}?clientId=tab`, { method: "DELETE" });
        };
        onTestFinished(() => void (providerState.onRequest = null));
        const { terminal } = await job(kind, chaId, kind === "reroll" ? { rerollMessageId: "r" } : {}, {
            onEvent: (event: any) => (jobId ||= event.jobId ?? ""),
        });
        expect(terminal).toMatchObject({ type: "error", reason: "aborted" });
        expect(await paid(chaId)).toEqual(figures(500, 0.05, 2));
    });

    describe.each([
        {
            name: "Claude",
            customAPIFormat: LLMFormat.Anthropic,
            events: [
                { type: "message_start", message: { usage: { input_tokens: 400, output_tokens: 1 } } },
                { type: "content_block_delta", delta: { type: "text_delta", text: " And then" } },
            ],
        },
        {
            name: "Gemini",
            customAPIFormat: LLMFormat.GoogleCloud,
            events: [
                {
                    candidates: [{ content: { parts: [{ text: " And then" }] } }],
                    usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 1, totalTokenCount: 401 },
                },
            ],
        },
    ])("stopped while $name writes", ({ customAPIFormat, events }) => {
        beforeEach(async () => {
            const profile = (await single("modelProfiles")).data.find((entry: any) => entry.id === profileId);
            onTestFinished(() => patchPreset("modelProfiles", profileId, { customAPIFormat: profile.customAPIFormat }));
            await patchPreset("modelProfiles", profileId, { customAPIFormat });
            providerState.respond = () => ({
                sse: events.map((event) => `data: ${JSON.stringify(event)}\n\n`),
                unfinished: true,
            });
        });

        it("counts what the answer had used in a first reply", async () => {
            const chaId = await seed({ messages: [{ role: "user", chatId: "u", data: "Question." }] });
            const { terminal } = await job("send", chaId, {}, { abortAfterChunks: 1 });
            expect(terminal).toMatchObject({ type: "error", reason: "aborted" });
            expect(texts(await readChat(chaId)).at(-1)).toBe("char:And then");
            expect((await lastInfo(chaId)).usage).toMatchObject({ inputTokens: 400, outputTokens: 1, calls: 1 });
            const { items, totals } = (await api(`/api/prompt-snapshots/chat/${chaId}/k`)).body;
            expect(items.map((item: any) => item.usage?.inputTokens)).toEqual([400]);
            expect(totals.inputTokens).toBe(400);
        });

        it.each(["continue", "reroll"])("counts it beside what the reply held for a %s", async (kind) => {
            const chaId = await seed();
            await job(kind, chaId, kind === "reroll" ? { rerollMessageId: "r" } : {}, { abortAfterChunks: 1 });
            expect((await paid(chaId)).usage).toMatchObject({ inputTokens: 500, outputTokens: 11, calls: 2 });
        });
    });

    it("counts what a reply had used when its tool calls reach the job's limit", async () => {
        await patchProviders({ useStreaming: false });
        const chaId = await seed(await withDice());
        const rolls = MAX_JOB_TOOL_CALLS + 1;
        answers = Array.from({ length: rolls + 1 }, () => ({ text: "", roll: true, tokens: 10, usd: 0.125 }));
        const { terminal } = await job("continue", chaId);
        expect(terminal).toMatchObject({ type: "error" });
        expect(answers).toHaveLength(1);
        expect(await paid(chaId)).toEqual(figures(100 + 10 * rolls, 0.01 + 0.125 * rolls, 1 + rolls));
    });

    it("gives a reroll that ends before its request none of the previous version's figures", async () => {
        const profile = (await single("modelProfiles")).data.find((entry: any) => entry.id === profileId);
        onTestFinished(() => patchPreset("modelProfiles", profileId, { maxContext: profile.maxContext }));
        await patchPreset("modelProfiles", profileId, { maxContext: 100 });
        await patchProviders({ inlayErrorResponse: true });
        const chaId = await seed({
            messages: [
                { role: "user", chatId: "u", data: "A question longer than the context. ".repeat(50) },
                { role: "char", chatId: "r", data: "First part.", generationInfo: figures(100, 0.01) },
            ],
        });
        expect((await job("reroll", chaId, { rerollMessageId: "r" })).terminal).toMatchObject({ type: "done" });
        const reply = (await readChat(chaId)).data.message.at(-1);
        expect(reply.data).toContain("risuerror");
        expect(reply.candidates[0].generationInfo).toEqual(figures(100, 0.01));
        expect(await paid(chaId)).toEqual(figures(100, 0.01));
    });

    it.each([
        ["streamed", { useStreaming: true }],
        ["whole", { useStreaming: false }],
        ["quietly streamed", { useStreaming: false, halfStreaming: true }],
    ])("gives the first %s reply of a rerolled turn what the removed replies had cost", async (_name, settings) => {
        await patchProviders(settings);
        const chaId = await seed({
            messages: [
                { role: "char", chatId: "earlier", data: "Earlier.", generationInfo: figures(1, 0.125) },
                { role: "user", chatId: "u", data: "Question." },
                {
                    role: "char",
                    chatId: "a",
                    saying: "somebody else",
                    data: "First.",
                    candidates: [
                        { id: "old", data: "Older.", generationInfo: figures(20, 0.25) },
                        { id: "shown", data: "First." },
                    ],
                    selected: 1,
                    generationInfo: figures(100, 0.5),
                    discarded: figures(40, 1),
                },
                { role: "char", chatId: "b", data: "Second.", generationInfo: figures(200, 2) },
            ],
        });
        answers = [
            { text: "Hello.", tokens: 400, usd: 4 },
            { text: "Hello again.", tokens: 800, usd: 8 },
        ];
        expect((await job("reroll", chaId)).terminal).toMatchObject({ type: "done" });
        const [, , reply, ...rest] = (await readChat(chaId)).data.message;
        expect(rest).toEqual([]);
        expect(reply).toMatchObject({
            data: "Hello.",
            generationInfo: figures(400, 4),
            discarded: figures(360, 3.75, 4),
        });
        expect((await job("reroll", chaId)).terminal).toMatchObject({ type: "done" });
        expect(await paid(chaId)).toEqual(figures(1561, 15.875, 7));
        // The next turn replaces nothing.
        answers = [{ text: "Next.", tokens: 5, usd: 0.005 }];
        await job("send", chaId, { input: "More.", userMessageId: "u2" });
        expect((await readChat(chaId)).data.message.at(-1)).not.toHaveProperty("discarded");
    });
});

describe("isolated reply alternatives", () => {
    let providers: Record<string, unknown>;
    let media: Record<string, unknown>;
    beforeEach(async () => {
        providers = (await single("providers")).data;
        media = (await single("memoryTranslateMedia")).data;
        await patchProviders({
            useStreaming: false,
            halfStreaming: false,
            removeIncompleteResponse: false,
            autoContinueChat: false,
            autoContinueMinTokens: 0,
            presetChain: "",
        });
    });
    afterEach(async () => {
        await patchProviders(providers);
        await patchSection("memoryTranslateMedia", media);
    });

    function samples(streaming: boolean, extra = true) {
        const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementationOnce(async () => {
            await socketOpen;
            return streaming
                ? {
                      type: "streaming",
                      result: new ReadableStream<Record<string, string>>({
                          start(controller) {
                              controller.enqueue({
                                  "0": "raw A",
                                  ...(extra ? { "1": "raw B" } : {}),
                                  __usage: JSON.stringify({ completion_tokens: 2 }),
                              });
                              controller.enqueue({ __usage: JSON.stringify({ completion_tokens: 3 }) });
                              controller.close();
                          },
                      }),
                  }
                : {
                      type: "multiline",
                      result: [
                          ["char", "raw A"],
                          ["char", "raw B"],
                      ],
                  };
        });
        onTestFinished(() => upstream.mockRestore());
    }

    it("keeps a single streamed reply without candidates when the provider includes usage", async () => {
        const chaId = await seedCharacter({
            name: "Stream usage",
            messages: [{ role: "user", chatId: "u", data: "Question." }],
        });
        samples(true, false);
        const result = await job("send", chaId);
        expect(result.terminal?.type).toBe("done");
        const reply = (await readChat(chaId)).data.message.at(-1);
        expect(reply.data).toBe("raw A");
        expect(reply.candidates).toBeUndefined();
    });

    it("transforms both completed stream candidates exactly once and persists the alternative as text only", async () => {
        const chaId = await seedCharacter({
            name: "Stream alternatives",
            messages: [{ role: "user", chatId: "u", data: "Question." }],
            customscript: [
                // A second evaluation would expose itself by matching the already edited text.
                { comment: "detect repeated transformation", in: "^edited", out: "twice", type: "editoutput" },
                { comment: "rewrite output", in: "raw", out: "edited", type: "editoutput" },
            ],
        });
        samples(true);
        const result = await job("send", chaId);
        expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
        const reply = (await readChat(chaId)).data.message.at(-1);
        expect(reply).toMatchObject({ data: "edited A", selected: 0 });
        expect(reply.candidates.map((candidate: { data: string }) => candidate.data)).toEqual(["edited A", "edited B"]);
        expect(reply.candidates[1]).toEqual({ id: expect.any(String), data: "edited B" });
    });

    it("keeps a comment and a hidden key in the selected reply and in its alternatives", async () => {
        const chaId = await seedCharacter({
            name: "Notes",
            messages: [{ role: "user", chatId: "u", data: "Question." }],
        });
        const replies = ["A{{comment::note}}.", "B{{hidden_key::dragon}}."];
        const upstream = vi.spyOn(server.context.llmRequests, "runInJob").mockImplementationOnce(async () => {
            await socketOpen;
            return { type: "multiline", result: replies.map((text) => ["char", text] as ["char", string]) };
        });
        onTestFinished(() => upstream.mockRestore());
        const result = await job("send", chaId);
        expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
        const reply = (await readChat(chaId)).data.message.at(-1);
        expect(reply.data).toBe(replies[0]);
        expect(reply.candidates.map((candidate: { data: string }) => candidate.data)).toEqual(replies);
    });

    it("evaluates buffered alternatives with private Lua variables and notices while only the selected reply runs output effects", async () => {
        await patchSection("memoryTranslateMedia", { ttsAutoSpeech: true });
        const chaId = await seedCharacter({
            name: "Private alternatives",
            messages: [{ role: "user", chatId: "u", data: "Question." }],
            chat: { scriptstate: { $candidate: "before", $outputs: "0" } },
            triggerscript: [
                trig("manual", [
                    {
                        type: "triggerlua",
                        code: `listenEdit("editOutput", function(id, data)
                    setChatVar(id, "candidate", data)
                    alertNormal(id, data)
                    return "edited " .. string.sub(getChatVar(id, "candidate"), 5)
                end)`,
                    },
                ]),
                trig("output", [
                    ef("v2SetVar", { var: "outputs", operator: "+=", ...v("1") }),
                    ef("v2Command", v("/echo selected output")),
                ]),
            ],
        });
        samples(false);
        const writes = vi.spyOn(runnerStore, "applyChanges");
        onTestFinished(() => writes.mockRestore());
        const result = await job("send", chaId);
        expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
        const chat = (await readChat(chaId)).data;
        const reply = chat.message.at(-1);
        expect(chat.scriptstate).toEqual({ $candidate: "raw A", $outputs: "1" });
        expect(reply).toMatchObject({
            data: "edited A",
            selected: 0,
            scriptstateCheckpoint: {
                before: { $candidate: "before", $outputs: "0" },
                after: { $candidate: "raw A", $outputs: "1" },
            },
        });
        expect(reply.candidates[1]).toEqual({ id: expect.any(String), data: "edited B" });
        expect(notices(result.events, "alertNormal").map((event) => event.payload.message)).toEqual([
            "raw A",
            "selected output",
        ]);
        expect(notices(result.events, "tts").map((event) => event.payload.text)).toEqual(["edited A"]);
        const metadata = writes.mock.calls
            .flatMap(([changes]) => (changes.chats ?? []) as ChatGroup[])
            .filter((group) => group.characterId === chaId)
            .flatMap((group) => group.ops.filter((op) => op.op === "meta"));
        expect(JSON.stringify(metadata)).toContain("raw A");
        expect(JSON.stringify(metadata)).not.toContain("raw B");
    });

    it.each([false, true])(
        "omits extra candidates with a notice when a browser editoutput hook is registered (streaming=%s)",
        async (streaming) => {
            const chaId = await seedCharacter({
                name: "Plugin alternatives",
                messages: [{ role: "user", chatId: "u", data: "Question." }],
            });
            samples(streaming);
            const callback = vi.fn((event) => ({
                outcome: "answered",
                value: event.payload.text.replace("raw", "plugin"),
            }));
            const result = await job(
                "send",
                chaId,
                {},
                {
                    hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"] },
                    answerCallback: callback,
                },
            );
            expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
            expect(callback).toHaveBeenCalledTimes(1);
            expect(callback.mock.calls[0][0]).toMatchObject({ name: "editoutput", payload: { text: "raw A" } });
            const reply = (await readChat(chaId)).data.message.at(-1);
            expect(reply.data).toBe("plugin A");
            expect(reply.candidates).toBeUndefined();
            expect(notices(result.events, "alertToast").map((event) => event.payload.message)).toEqual([
                "Extra reply candidates were omitted because a browser plugin editoutput hook is registered.",
            ]);
        },
    );
});

describe("in-place reply candidates", () => {
    const oldInfo = { model: "old-model", generationId: "old-generation", inputTokens: 8, outputTokens: 2 };
    const oldPrompt = { promptName: "Old preset", promptToggles: [{ key: "tone", value: "quiet" }] };
    const oldTranslation = {
        text: "이전 응답",
        sourceHash: translationSourceHash("Previous reply."),
        targetLanguage: "ko",
        translatedAt: 1,
    };
    const baseline = { $x: "0", $edited: "0" };
    const after = { $x: "1", $edited: "1" };
    const carrier = (extra: Record<string, unknown> = {}) => ({
        role: "char",
        chatId: "r",
        data: "Previous reply.",
        name: "Kept name",
        disabled: false,
        isComment: false,
        generationInfo: { ...oldInfo, context: { report: "must not enter the candidate copy" } },
        promptInfo: { ...oldPrompt, promptText: [{ role: "system", content: "OLD FULL PROMPT" }] },
        translation: oldTranslation,
        scriptstateCheckpoint: { before: baseline, after },
        ...extra,
    });
    const setVar = (name: string, value: string) => ef("v2SetVar", { var: name, operator: "=", ...v(value) });
    const seed = (extra: Partial<Parameters<typeof seedCharacter>[0]> = {}) =>
        seedCharacter({
            name: "Candidate owner",
            messages: [{ role: "user", chatId: "u", data: "Question." }, carrier()],
            chat: { scriptstate: { ...after, $edited: "9" } },
            ...extra,
        });
    const edit = async (chaId: string, ops: ChatOp[]) => {
        const current = await readChat(chaId);
        const result = await batch({
            chats: [{ characterId: chaId, chatId: "k", baseRevision: current.revision, ops }],
        });
        expect(result.status, JSON.stringify(result.body)).toBe(200);
    };
    const storedCarrier = async (chaId: string) =>
        (await readChat(chaId)).data.message.find((entry: any) => entry.chatId === "r");
    const observeWrites = (expected?: { chaId: string; rollback: boolean }) => {
        const feed: Extract<ChangeFeedEvent, { type: "change" }>[] = [];
        const unsubscribe = runnerFeed.subscribe((event) => {
            if (event.type === "change") feed.push(event);
        });
        onTestFinished(unsubscribe);
        // Observe the real SQLite store's public acknowledgements without replacing its behavior.
        const writes = vi.spyOn(runnerStore, "applyChanges");
        onTestFinished(() => writes.mockRestore());
        return () => {
            const outcomes = writes.mock.results
                .filter((result) => result.type === "return")
                .flatMap((result) => result.value.chats.flatMap((chat: any) => chat.checkpoints ?? []));
            expect(outcomes.length).toBeGreaterThan(0);
            expect(
                outcomes.every((outcome) => outcome === "applied"),
                JSON.stringify(outcomes),
            ).toBe(true);
            if (expected) {
                const calls = writes.mock.calls
                    .map(([changes, options], index) => ({
                        groups: (changes.chats ?? []) as ChatGroup[],
                        options,
                        result: writes.mock.results[index],
                    }))
                    .filter(({ groups }) => groups.some((group) => group.characterId === expected.chaId));
                const begin = calls.find(({ groups }) =>
                    groups.some((group) => group.ops.some((op) => op.op === "begin" && op.id === "r")),
                )!;
                const final = calls.findLast(({ groups }) =>
                    groups.some((group) =>
                        group.ops.some(
                            (op) => op.op === "setMessage" && op.message.chatId === "r" && op.generation?.final,
                        ),
                    ),
                )!;
                const control = {
                    characterId: expected.chaId,
                    chatId: "k",
                    messageId: "r",
                    generationId: expect.any(String),
                };
                expect(begin.options).toMatchObject({
                    jobToken: expect.any(String),
                    changes: true,
                    committed: expect.any(Function),
                    rerollAttempt: { ...control, action: "begin" },
                });
                expect(final.options).toMatchObject({
                    jobToken: begin.options!.jobToken,
                    changes: true,
                    committed: expect.any(Function),
                    ...(expected.rollback ? { rerollAttempt: { ...control, action: "rollback" } } : {}),
                });
                for (const [call, revision, texts] of [
                    [begin, undefined, undefined],
                    [
                        final,
                        expected.rollback ? undefined : 1,
                        expected.rollback ? undefined : ["Previous reply.", "New reply."],
                    ],
                ] as const) {
                    expect(call.result.type).toBe("return");
                    const committedRevision = call.result.value.chats[0].revision;
                    const entry = feed
                        .flatMap((event) => event.changes.chats)
                        .find(
                            (chat) =>
                                chat.id === "k" &&
                                chat.characterId === expected.chaId &&
                                chat.revision === committedRevision,
                        )!;
                    expect(entry).toBeDefined();
                    const row = entry.patch?.messages?.find(
                        ({ message }) => (message as { chatId: string }).chatId === "r",
                    )?.message as { candidates?: { data: string }[]; candidatesRevision?: number } | undefined;
                    expect(row).toBeDefined();
                    expect(row!.candidatesRevision).toBe(revision);
                    expect(row!.candidates?.map((candidate) => candidate.data)).toEqual(texts);
                }
            }
        };
    };
    let providers: Record<string, unknown>;
    let preset: Record<string, unknown>;
    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-11-05T00:00:00Z"));
        providers = (await single("providers")).data;
        preset = (await single("presets")).data.find((entry: any) => entry.id === presetId);
        await patchProviders({
            useStreaming: true,
            autoContinueChat: false,
            inlayErrorResponse: false,
            presetChain: "",
            requestRetrys: 0,
        });
        providerState.mode = { chunks: ["New reply."], delayMs: 0 };
        providerState.onRequest = null;
        providerState.plainAnswer = null;
    });
    afterEach(async () => {
        providerState.onRequest = null;
        providerState.plainAnswer = null;
        await patchProviders(providers);
        await patchPreset("presets", presetId, preset);
        vi.useRealTimers();
    });

    it("sends raw in-place reroll checkpoints by stream reference and the completed candidates as a whole row", async () => {
        const chaId = await seed();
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
            "reroll",
            chaId,
            { rerollMessageId: "r" },
            {
                streamedRows: true,
                onChunk: () => chunk.resolve(),
                onEvent: (event) => {
                    if (
                        event.type === "chatPatch" &&
                        event.streaming.some((entry) => entry.messageId === "r" && entry.seq === 1)
                    )
                        checkpoint.resolve(event);
                },
            },
        );
        const cleanup = cleanupOnce(() => {
            upstream.mockRestore();
            vi.useRealTimers();
        });
        try {
            controller.enqueue({ "0": "New reply." });
            await chunk.promise;
            await vi.advanceTimersByTimeAsync(3000);
            const raw = await checkpoint.promise;
            const generationId = raw.streaming[0].generationId;
            expect(raw.messages).toEqual([{ after: "u", id: "r", streamed: { generationId, seq: 1 } }]);
            controller.close();
            const result = await pending;
            expect(result.terminal).toMatchObject({
                type: "done",
                epoch,
                messageId: "r",
                revision: (await readChat(chaId)).revision,
            });
            expect(result.terminal).not.toHaveProperty("alternatives");
            const patches = result.events.filter((event) => event.type === "chatPatch");
            const final = patches.findLast((event) => event.messages);
            expect(patches.slice(patches.indexOf(raw) + 1)).toEqual([final]);
            expect(final.streaming).toEqual([]);
            expect(final.messages).toHaveLength(1);
            expect(final.messages[0]).not.toHaveProperty("streamed");
            expect(final.messages[0]).toMatchObject({
                after: "u",
                message: {
                    chatId: "r",
                    data: "New reply.",
                    selected: 1,
                    candidatesRevision: 1,
                    candidates: [
                        { id: expect.any(String), data: "Previous reply." },
                        {
                            id: expect.any(String),
                            data: "New reply.",
                            generationInfo: { stageTiming: { stage3: 3000 } },
                        },
                    ],
                },
            });
            expect(final.messages[0].message).toEqual(await storedCarrier(chaId));
            const beginIndex = patches.findIndex((event) =>
                event.messages?.some(
                    (entry: { message?: { chatId: string; candidatesRevision?: number } }) =>
                        entry.message?.chatId === "r" && entry.message.candidatesRevision === undefined,
                ),
            );
            expect(beginIndex).toBeGreaterThanOrEqual(0);
            expect(patches[beginIndex].messages).toEqual([
                {
                    after: "u",
                    message: expect.objectContaining({
                        chatId: "r",
                        data: "",
                    }),
                },
            ]);
            expect(patches.indexOf(raw)).toBeGreaterThan(beginIndex);
        } finally {
            try {
                controller.close();
            } catch {
                /* Already closed by the test. */
            }
            cleanup();
            await pending;
        }
    });

    it("streams into the same reply, snapshots bounded metadata, restores unchanged variables before start, and refreshes the selected candidate on completion", async () => {
        const chaId = await seed({
            triggerscript: [trig("start", [setVar("seen", "{{getvar::x}}/{{getvar::edited}}"), setVar("x", "2")])],
        });
        await patchPreset("presets", presetId, { mainPrompt: "History {{history}} Characters {{charhistory}}" });
        const release = deferred<void>();
        const first = deferred<void>();
        const cleanup = cleanupOnce(() => release.resolve());
        providerState.mode = {
            chunks: ["New ", "reply."],
            delayMs: 0,
            holdBeforeChunk: { index: 1, until: release.promise },
        };
        const assertApplied = observeWrites({ chaId, rollback: false });
        const beforeRequests = bodies.length;
        const pending = job("reroll", chaId, { rerollMessageId: "r" }, { onChunk: () => first.resolve() });
        try {
            await Promise.race([first.promise, pending]);
            const during = await storedCarrier(chaId);
            expect(during.chatId).toBe("r");
            expect(during.candidatesRevision).toBeUndefined();
            expect(during.selected).toBeUndefined();
            expect(during.candidates).toBeUndefined();
            expect(await clientSetText(chaId, "r", "foreign edit")).toBe(409);
            const sent = JSON.stringify(bodies.slice(beforeRequests));
            expect(sent).toContain("Question.");
            expect(sent).not.toContain("Previous reply.");
            expect(sent).not.toContain("candidates");
            release.resolve();
            const { terminal, events } = await pending;
            expect(terminal, JSON.stringify(terminal)).toMatchObject({ type: "done", messageId: "r" });
            expect(streamedTexts(events).at(-1)).toMatchObject({ messageId: "r", text: "New reply." });
            const chat = await readChat(chaId);
            expect(texts(chat)).toEqual(["user:Question.", "char:New reply."]);
            const result = await storedCarrier(chaId);
            expect(result).toMatchObject({
                name: "Kept name",
                disabled: false,
                isComment: false,
                candidatesRevision: 1,
                selected: 1,
            });
            expect(result.candidates[0]).toEqual({
                id: expect.any(String),
                data: "Previous reply.",
                generationInfo: oldInfo,
                promptInfo: oldPrompt,
                translation: oldTranslation,
                scriptstateAfter: after,
            });
            expect(new Set(result.candidates.map((entry: any) => entry.id)).size).toBe(2);
            const { context: _context, ...info } = result.generationInfo;
            const { promptText: _text, ...prompt } = result.promptInfo;
            expect(info).toMatchObject({
                model: "custom-m",
                generationId: events.find((event) => event.type === "accepted" && event.messageId === "r").generationId,
            });
            expect(result.candidates[1]).toEqual({
                id: expect.any(String),
                data: "New reply.",
                generationInfo: info,
                promptInfo: prompt,
                scriptstateAfter: { $x: "2", $edited: "9", $seen: "0/9" },
            });
            expect(result.scriptstateCheckpoint).toEqual({
                before: baseline,
                after: { $x: "2", $edited: "9", $seen: "0/9" },
            });
            expect(result.translation).toBeUndefined();
            assertApplied();
            expect(await clientSetText(chaId, "r", "manual edit")).toBe(200);
        } finally {
            cleanup();
            await pending;
        }
    });

    it("preserves non-streaming carrier fields and excludes older candidates from ordinary CBS history", async () => {
        await patchProviders({ useStreaming: false });
        const chaId = await seed();
        const rerolled = await job("reroll", chaId, { rerollMessageId: "r" });
        expect(rerolled.terminal).toMatchObject({ type: "done", messageId: "r" });
        const reply = await storedCarrier(chaId);
        expect(reply).toMatchObject({
            name: "Kept name",
            disabled: false,
            isComment: false,
            selected: 1,
            scriptstateCheckpoint: { before: baseline },
        });
        expect(reply.candidates.map((entry: any) => entry.data)).toEqual(["Previous reply.", "New reply."]);
        await patchPreset("presets", presetId, { mainPrompt: "History {{history}} Characters {{charhistory}}" });
        const beforeRequests = bodies.length;
        const sent = await job("send", chaId, { input: "Next question", userMessageId: "u2" });
        expect(sent.terminal?.type).toBe("done");
        const prompt = JSON.stringify(bodies.slice(beforeRequests));
        expect(prompt).toContain("New reply.");
        expect(prompt).not.toContain("Previous reply.");
        expect(prompt).not.toContain("candidates");
        const old = await storedCarrier(chaId);
        expect(old.scriptstateCheckpoint).toBeUndefined();
        expect(old.candidates.map((entry: any) => entry.data)).toEqual(["Previous reply.", "New reply."]);
        expect(old.candidates.every((entry: any) => entry.scriptstateAfter === undefined)).toBe(true);
    });

    it("edits the second trailing comment read at index 2 by a Lua editRequest hook during an in-place reroll", async () => {
        await patchProviders({ useStreaming: false });
        const firstComment = { role: "char", chatId: "c1", data: "First comment.", isComment: true };
        const secondComment = { role: "char", chatId: "c2", data: "Second comment.", isComment: true };
        const chaId = await seed({
            messages: [{ role: "user", chatId: "u", data: "Question." }, carrier(), firstComment, secondComment],
            triggerscript: [
                trig("manual", [
                    {
                        type: "triggerlua",
                        code: `listenEdit("editRequest", function(id, data)
                            local comment = getChatData(id, 2)
                            setChat(id, 2, comment .. " edited")
                            return data
                        end)`,
                    },
                ]),
            ],
        });
        const result = await job("reroll", chaId, { rerollMessageId: "r" });
        expect(result.terminal, JSON.stringify(result.terminal)).toMatchObject({ type: "done", messageId: "r" });
        const stored = (await readChat(chaId)).data.message;
        expect(stored.map((message: { chatId: string }) => message.chatId)).toEqual(["u", "r", "c1", "c2"]);
        expect(stored.find((message: { chatId: string }) => message.chatId === "c1")).toEqual(firstComment);
        expect(stored.find((message: { chatId: string }) => message.chatId === "c2")).toEqual({
            ...secondComment,
            data: "Second comment. edited",
        });
        expect(stored.find((message: { chatId: string }) => message.chatId === "r")).toMatchObject({
            data: "New reply.",
        });
    });

    it("keeps trigger appends after the carrier, exposes the history view to Lua and CBS, and removes obsolete checkpoints on success and failure", async () => {
        for (const fail of [false, true]) {
            const chaId = await seed({
                triggerscript: [
                    trig("manual", [
                        {
                            type: "triggerlua",
                            code: `function onStart(id) addChat(id, "user", "Lua saw " .. tostring(getChatLength(id))) end`,
                        },
                    ]),
                    trig("start", [ef("v2Impersonate", { role: "user", ...v("Trigger appended") })]),
                ],
            });
            providerState.mode = fail
                ? { chunks: [], delayMs: 0, status: 400 }
                : { chunks: ["New reply."], delayMs: 0 };
            const assertApplied = observeWrites();
            const beforeRequests = bodies.length;
            const result = await job("reroll", chaId, { rerollMessageId: "r" });
            expect(result.terminal, JSON.stringify(result.terminal)).toMatchObject({ type: fail ? "error" : "done" });
            const chat = await readChat(chaId);
            expect(chat.data.message.map((entry: any) => entry.chatId).slice(0, 2)).toEqual(["u", "r"]);
            expect(chat.data.message.slice(2).map((entry: any) => entry.data)).toEqual([
                "Lua saw 1",
                "Trigger appended",
            ]);
            const prompt = JSON.stringify(bodies.slice(beforeRequests));
            expect(prompt).toContain("Lua saw 1");
            expect(prompt).not.toContain("Previous reply.");
            const reply = await storedCarrier(chaId);
            expect(reply.data).toBe(fail ? "Previous reply." : "New reply.");
            expect(reply.scriptstateCheckpoint).toBeUndefined();
            expect(reply.candidates?.some((entry: any) => entry.scriptstateAfter !== undefined) ?? false).toBe(false);
            if (!fail)
                expect(reply.candidates.map((entry: any) => entry.data)).toEqual(["Previous reply.", "New reply."]);
            assertApplied();
            expect(await clientSetText(chaId, "r", "after end")).toBe(200);
        }
    });

    it("restores the selected candidate when an in-place reroll exceeds the lore budget", async () => {
        await prepareLoreBudgetJob();
        const candidates = [
            { id: "a", data: "First" },
            { id: "b", data: "Previous reply." },
        ];
        const chaId = await seed({
            extra: overBudgetLore(),
            messages: [{ role: "user", chatId: "u", data: "Question." }, carrier({ candidates, selected: 1 })],
        });
        const before = bodies.length;
        const result = await job("reroll", chaId, { rerollMessageId: "r", stopOverLoreBudget: true });
        expect(result.terminal).toMatchObject({
            type: "error",
            stage: "assembly",
            code: "loreOverBudget",
            lore: rejectedLore,
        });
        const reply = await storedCarrier(chaId);
        expect(reply).toMatchObject({ data: "Previous reply.", selected: 1, candidates });
        expect(reply.candidates).toHaveLength(2);
        expect(bodies).toHaveLength(before);
    });

    it("preserves a hand-edited translation after a source edit and failed reroll", async () => {
        const translation = { ...oldTranslation, edited: true };
        const chaId = await seed({
            messages: [{ role: "user", chatId: "u", data: "Question." }, carrier({ translation })],
        });
        expect(await clientSetText(chaId, "r", "Edited reply.")).toBe(200);
        providerState.mode = { chunks: [], delayMs: 0, status: 400 };
        const result = await job("reroll", chaId, { rerollMessageId: "r" });
        expect(result.terminal).toMatchObject({ type: "error", reason: "failed" });
        expect(await storedCarrier(chaId)).toMatchObject({ data: "Edited reply.", translation });
    });

    it("restores the original row on stream abort and request failure while undoing only the attempt's variables", async () => {
        for (const failure of ["abort", "request"] as const) {
            const chaId = await seed({
                triggerscript: [trig("start", [setVar("x", "2"), setVar("introduced", "attempt")])],
            });
            const release = deferred<void>();
            const cleanup = cleanupOnce(() => release.resolve());
            providerState.mode =
                failure === "request"
                    ? { chunks: [], delayMs: 0, status: 400 }
                    : {
                          chunks: ["Partial", " must vanish"],
                          delayMs: 0,
                          holdBeforeChunk: { index: 1, until: release.promise },
                      };
            providerState.onRequest = async () => {
                expect(await clientSetText(chaId, "r", "foreign edit")).toBe(409);
                await edit(chaId, [{ op: "meta", merge: { scriptstate: { $edited: "external" } } }]);
            };
            const assertApplied = observeWrites({ chaId, rollback: true });
            try {
                const result = await job(
                    "reroll",
                    chaId,
                    { rerollMessageId: "r" },
                    failure === "abort" ? { abortAfterChunks: 1 } : {},
                );
                expect(result.terminal).toMatchObject({
                    type: "error",
                    reason: failure === "abort" ? "aborted" : "failed",
                });
                const reply = await storedCarrier(chaId);
                expect(reply).toMatchObject({
                    data: "Previous reply.",
                    generationInfo: oldInfo,
                    promptInfo: oldPrompt,
                    translation: oldTranslation,
                    scriptstateCheckpoint: { before: baseline, after },
                });
                expect(reply).toEqual(carrier());
                expect(reply.candidatesRevision).toBeUndefined();
                expect(reply.candidates).toBeUndefined();
                expect(reply.selected).toBeUndefined();
                expect((await readChat(chaId)).data.scriptstate).toEqual({ $x: "1", $edited: "external" });
                assertApplied();
                expect(await clientSetText(chaId, "r", "after rollback")).toBe(200);
            } finally {
                providerState.onRequest = null;
                cleanup();
            }
        }
    });

    it("keeps all prior candidates when an output trigger removes the carrier and targets inlaid errors through trailing comments", async () => {
        const chaId = await seed({
            messages: [
                { role: "user", chatId: "u", data: "Question." },
                carrier({
                    candidates: [
                        { id: "a", data: "First" },
                        { id: "b", data: "Previous reply." },
                    ],
                    selected: 1,
                }),
            ],
            triggerscript: [
                trig("output", [ef("v2CutChat", { startType: "value", start: "0", endType: "value", end: "1" })]),
            ],
        });
        const removed = await job("reroll", chaId, { rerollMessageId: "r" });
        expect(removed.terminal?.type).toBe("done");
        const restored = await storedCarrier(chaId);
        expect(restored).toMatchObject({ data: "Previous reply.", selected: 1 });
        expect(restored.candidates.map((entry: any) => [entry.id, entry.data])).toEqual([
            ["a", "First"],
            ["b", "Previous reply."],
        ]);
        await patchProviders({ inlayErrorResponse: true });
        for (const role of ["char", "user"]) {
            const id = await seed({
                messages: [
                    { role: "user", chatId: "u", data: "Question." },
                    carrier(),
                    { role, chatId: "comment", data: "Untouched comment", isComment: true },
                ],
            });
            providerState.mode = { chunks: [], delayMs: 0, status: 400 };
            const result = await job("reroll", id, { rerollMessageId: "r" });
            expect(result.terminal).toMatchObject({ type: "done", messageId: "r" });
            const chat = await readChat(id);
            expect(chat.data.message.map((entry: any) => entry.chatId)).toEqual(["u", "r", "comment"]);
            expect(chat.data.message[2].data).toBe("Untouched comment");
            const reply = chat.data.message[1];
            expect(reply.data).toContain("```risuerror");
            expect(reply.candidates[0].data).toBe("Previous reply.");
            expect(reply.candidates[reply.selected].data).toBe(reply.data);
        }
    });

    it.each(["an earlier checkpointed candidate", "a checkpointed candidate after text-only selection and reload"])(
        "restores the turn baseline before rerolling %s",
        async (scenario) => {
            const textOnly = scenario.includes("text-only");
            const chaId = await seed({
                messages: [
                    { role: "user", chatId: "u", data: "Question." },
                    carrier({
                        data: textOnly ? "A" : "B",
                        selected: textOnly ? 0 : 1,
                        candidates: [
                            { id: "A", data: "A", scriptstateAfter: { $x: "1" } },
                            { id: "B", data: "B", ...(textOnly ? {} : { scriptstateAfter: { $x: "2" } }) },
                        ],
                        scriptstateCheckpoint: { before: { $x: "0" }, after: { $x: textOnly ? "1" : "2" } },
                    }),
                ],
                chat: { scriptstate: { $x: textOnly ? "1" : "2" } },
                triggerscript: [trig("start", [setVar("seen", "{{getvar::x}}")])],
            });
            if (textOnly) {
                await edit(chaId, [
                    {
                        op: "selectCandidate",
                        messageId: "r",
                        candidateId: "B",
                        expect: { candidatesRevision: (await storedCarrier(chaId)).candidatesRevision },
                    },
                ]);
                // A fresh API read, as a reloaded tab obtains: no old in-memory baseline is reused.
                const reloaded = await readChat(chaId);
                expect(reloaded.data.message.at(-1).scriptstateCheckpoint).toEqual({ before: { $x: "0" } });
                expect(reloaded.data.scriptstate).toEqual({ $x: "1" });
            }
            await edit(chaId, [
                {
                    op: "selectCandidate",
                    messageId: "r",
                    candidateId: "A",
                    expect: { candidatesRevision: (await storedCarrier(chaId)).candidatesRevision },
                },
            ]);
            expect((await storedCarrier(chaId)).scriptstateCheckpoint).toEqual({
                before: { $x: "0" },
                after: { $x: "1" },
            });
            const result = await job("reroll", chaId, { rerollMessageId: "r" });
            expect(result.terminal, JSON.stringify(result.terminal)).toMatchObject({ type: "done", messageId: "r" });
            expect((await readChat(chaId)).data.scriptstate).toEqual({ $x: "0", $seen: "0" });
            expect((await storedCarrier(chaId)).scriptstateCheckpoint.before).toEqual({ $x: "0" });
        },
    );

    it("takes a missing baseline at reroll start, retains a text-only candidate baseline without restoring, and checkpoints a reply without generation metadata", async () => {
        for (const checkpoint of [undefined, { before: { $x: "baseline" } }]) {
            const chaId = await seed({
                messages: [
                    { role: "user", chatId: "u", data: "Question." },
                    carrier({
                        scriptstateCheckpoint: checkpoint,
                        ...(checkpoint
                            ? {
                                  candidates: [
                                      { id: "older", data: "Earlier", scriptstateAfter: baseline },
                                      { id: "text-only", data: "Previous reply." },
                                  ],
                                  selected: 1,
                                  generationInfo: undefined,
                                  promptInfo: undefined,
                                  translation: undefined,
                              }
                            : {}),
                    }),
                ],
                triggerscript: [trig("start", [setVar("seen", "{{getvar::x}}")])],
            });
            const result = await job("reroll", chaId, { rerollMessageId: "r" });
            expect(result.terminal?.type).toBe("done");
            const reply = await storedCarrier(chaId);
            expect(reply.scriptstateCheckpoint).toEqual({
                before: checkpoint?.before ?? { $x: "1", $edited: "9" },
                after: { $x: "1", $edited: "9", $seen: "1" },
            });
        }
        const chaId = await seedCharacter({
            name: "No generation info",
            extra: { viewScreen: "emotion", emotionImages: [] },
            chat: { scriptstate: { $base: "kept" } },
            triggerscript: [trig("input", [setVar("input", "kept")]), trig("start", [setVar("reply", "written")])],
        });
        const sent = await job("send", chaId, { input: "Question.", userMessageId: "u" });
        expect(sent.terminal?.type).toBe("done");
        const reply = (await readChat(chaId)).data.message.at(-1);
        expect(reply.scriptstateCheckpoint).toEqual({
            before: { $base: "kept", $input: "kept" },
            after: { $base: "kept", $input: "kept", $reply: "written" },
        });
        const withoutInfo = await seed({
            messages: [{ role: "user", chatId: "u", data: "Question." }, carrier({ generationInfo: undefined })],
            triggerscript: [trig("start", [setVar("x", "2"), ef("v2StopPromptSending")])],
        });
        const stopped = await job("continue", withoutInfo, { continueMessageId: "r" });
        expect(stopped.terminal).toMatchObject({ type: "done", stopped: true });
        const continued = await storedCarrier(withoutInfo);
        expect(continued.generationInfo).toBeUndefined();
        expect(continued.scriptstateCheckpoint).toEqual({ before: baseline, after: { $x: "2", $edited: "9" } });
    });

    it("persists extra provider samples as text-only candidates and bounds count, aggregate bytes, previous replies, and snapshots with coded notices", async () => {
        await patchProviders({ useStreaming: false, genTime: 3 });
        const profile = (await single("modelProfiles")).data.find((entry: any) => entry.id === profileId);
        await patchPreset("modelProfiles", profileId, { modelId: "gpt4om" });
        const fetchProvider = globalThis.fetch;
        const redirected = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
            const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            return fetchProvider(url.startsWith("https://api.openai.com/") ? profile.forceReplaceUrl : input, init);
        });
        onTestFinished(async () => {
            redirected.mockRestore();
            await patchPreset("modelProfiles", profileId, profile);
        });
        providerState.mode = { chunks: ["Selected sample."], samples: ["Second sample.", "Third sample."], delayMs: 0 };
        const chaId = await seedCharacter({
            name: "Samples",
            messages: [{ role: "user", chatId: "u", data: "Question." }],
            triggerscript: [
                {
                    ...trig("manual", [ef("v2Command", v("/send From command"))]),
                    comment: "commands",
                },
            ],
        });
        const sampled = await job("send", chaId);
        expect(sampled.terminal).toMatchObject({
            type: "done",
            epoch,
            revision: (await readChat(chaId)).revision,
            messageId: expect.any(String),
        });
        expect(sampled.terminal).not.toHaveProperty("alternatives");
        const reply = (await readChat(chaId)).data.message.at(-1);
        expect(reply.selected).toBe(0);
        expect(reply.candidates.map((entry: any) => entry.data)).toEqual([
            "Selected sample.",
            "Second sample.",
            "Third sample.",
        ]);
        expect(reply.candidates.slice(1)).toEqual([
            { id: expect.any(String), data: "Second sample." },
            { id: expect.any(String), data: "Third sample." },
        ]);
        expect(new Set(reply.candidates.map((entry: any) => entry.id)).size).toBe(3);
        const command = await job("command", chaId, {}, { command: { type: "manual", name: "commands" } });
        expect(command.terminal).toMatchObject({ type: "done", epoch, revision: (await readChat(chaId)).revision });
        expect(command.terminal).not.toHaveProperty("alternatives");
        // The next sampled reply, after the command's own message, takes the candidates and the checkpoint.
        const next = await job("send", chaId);
        expect(next.terminal).toMatchObject({
            type: "done",
            epoch,
            revision: (await readChat(chaId)).revision,
            messageId: expect.any(String),
        });
        expect(next.terminal).not.toHaveProperty("alternatives");
        const afterCommand = await readChat(chaId);
        expect(afterCommand.data.message.some((entry: any) => entry.data === "From command")).toBe(true);
        expect(afterCommand.data.message.at(-1).chatId).toBe((next.terminal as { messageId: string }).messageId);
        expect(afterCommand.data.message.at(-1).chatId).not.toBe(reply.chatId);
        const older = afterCommand.data.message.find((entry: any) => entry.chatId === reply.chatId);
        expect(older.scriptstateCheckpoint).toBeUndefined();
        expect(older.candidates.every((entry: any) => entry.scriptstateAfter === undefined)).toBe(true);
        expect(afterCommand.data.message.at(-1).candidates.map((entry: any) => entry.data)).toEqual([
            "Selected sample.",
            "Second sample.",
            "Third sample.",
        ]);
        redirected.mockRestore();
        await patchPreset("modelProfiles", profileId, profile);
        await patchProviders({ genTime: 1 });
        // Two-byte words, not one unbroken run of a letter: the tokenizer merges a run in quadratic time, and
        // the byte caps under test count the same either way. Ends in a letter: a reply loses a trailing space.
        const words = (letter: string, bytes: number) => `${letter} `.repeat(bytes / 2 - 1) + letter.repeat(2);
        for (const scenario of ["count", "total", "reply", "snapshot"] as const) {
            const candidates =
                scenario === "count"
                    ? Array.from({ length: 16 }, (_, i) => ({ id: String(i), data: `Old ${i}` }))
                    : scenario === "total"
                      ? Array.from({ length: 3 }, (_, i) => ({ id: String(i), data: String(i).repeat(50 * 1024) }))
                      : undefined;
            const previous =
                candidates?.at(-1)?.data ?? (scenario === "reply" ? words("X", 193 * 1024) : "Previous reply.");
            const id = await seed({
                messages: [
                    { role: "user", chatId: "u", data: "Question." },
                    carrier({
                        data: previous,
                        ...(candidates ? { candidates, selected: candidates.length - 1 } : {}),
                        ...(scenario === "snapshot" ? { scriptstateCheckpoint: undefined } : {}),
                    }),
                ],
                ...(scenario === "snapshot" ? { chat: { scriptstate: { $large: words("X", 65 * 1024) } } } : {}),
            });
            providerState.mode = { chunks: [scenario === "total" ? words("N", 100 * 1024) : "New reply."], delayMs: 0 };
            const result = await job("reroll", id, { rerollMessageId: "r" });
            expect(result.terminal, scenario + JSON.stringify(result.terminal)).toMatchObject({
                type: "done",
                messageId: "r",
            });
            const final = await storedCarrier(id);
            const code =
                scenario === "reply"
                    ? "rerollCandidateTooLarge"
                    : scenario === "snapshot"
                      ? "scriptstateCheckpointSkipped"
                      : "rerollCandidateDropped";
            expect(notices(result.events, "alertToast").filter((entry) => entry.payload.code === code)).toHaveLength(1);
            if (scenario === "count") {
                expect(final.candidates).toHaveLength(16);
                expect(final.candidates.map((entry: any) => entry.id).slice(0, 15)).toEqual(
                    Array.from({ length: 15 }, (_, i) => String(i + 1)),
                );
            }
            if (scenario === "total") {
                expect(final.candidates.map((entry: any) => entry.data)).toEqual([
                    "2".repeat(50 * 1024),
                    words("N", 100 * 1024),
                ]);
                expect(
                    Buffer.byteLength(
                        JSON.stringify({
                            candidates: final.candidates,
                            scriptstateCheckpoint: final.scriptstateCheckpoint,
                        }),
                    ),
                ).toBeLessThanOrEqual(192 * 1024);
            }
            if (scenario === "reply") expect(final.candidates).toBeUndefined();
            if (scenario === "snapshot") {
                expect(final.scriptstateCheckpoint).toBeUndefined();
                expect(final.candidates.every((entry: any) => entry.scriptstateAfter === undefined)).toBe(true);
                expect((await readChat(id)).data.scriptstate.$large).toHaveLength(65 * 1024);
            }
        }
    });

    it("validates reroll addressing and rejects a superseded carrier", async () => {
        const chaId = await seed();
        for (const kind of ["send", "continue", "preview", "previewPrompt"]) {
            const result = await job(kind, chaId, { rerollMessageId: "r" });
            expect(result.status, kind).toBe(400);
            expect(result.body.error).toContain("rerollMessageId");
        }
        await edit(chaId, [
            {
                op: "append",
                anchor: { end: true },
                messages: [{ role: "user", chatId: "newer", data: "Newer question" }],
            },
        ]);
        const old = await job("reroll", chaId, { rerollMessageId: "r" });
        expect(old.terminal).toMatchObject({ type: "error", reason: "failed" });
        expect((await storedCarrier(chaId)).data).toBe("Previous reply.");
        const legacy = await job("reroll", chaId);
        expect(legacy.terminal?.type).toBe("done");
        expect(texts(await readChat(chaId))).toEqual([
            "user:Question.",
            "char:Previous reply.",
            "user:Newer question",
            "char:New reply.",
        ]);
    });

    it("auto-continues the new candidate once and keeps it selected when the later request fails", async () => {
        const chaId = await seed();
        await patchProviders({ autoContinueChat: true });
        let calls = 0;
        providerState.onRequest = async () => {
            providerState.mode =
                ++calls === 1
                    ? { chunks: ["Unfinished new reply"], delayMs: 0 }
                    : { chunks: [], delayMs: 0, status: 400 };
        };
        const result = await job("reroll", chaId, { rerollMessageId: "r" });
        expect(result.terminal).toMatchObject({ type: "error", reason: "failed" });
        expect(calls).toBe(2);
        expect(
            result.events
                .filter((event) => event.type === "accepted" && event.messageId)
                .map((event) => [event.messageId, event.text]),
        ).toEqual([
            ["r", ""],
            ["r", "Unfinished new reply"],
        ]);
        const reply = await storedCarrier(chaId);
        expect(reply.data).toBe("Unfinished new reply");
        expect(reply.candidates.map((entry: any) => entry.data)).toEqual(["Previous reply.", "Unfinished new reply"]);
        expect(reply.selected).toBe(1);
        expect(await clientSetText(chaId, "r", "after later failure")).toBe(200);
    });

    it("omits the carrier from memory summarization as well as the provider prompt", async () => {
        const profile = (await single("modelProfiles")).data.find((entry: any) => entry.id === profileId);
        const hypaV3Presets = await single("hypaV3Presets");
        const setHypaV3BudgetMode = async (budgetMode: "ratio" | "tokens") => {
            const current = await single("hypaV3Presets");
            const res = await batch({
                ops: [
                    {
                        kind: "hypaV3Presets",
                        id: "main",
                        baseRevision: current.revision,
                        data: {
                            ...current.data,
                            items: current.data.items.map((item: any) =>
                                item.id === current.data.selectedId
                                    ? { ...item, settings: { ...item.settings, budgetMode } }
                                    : item,
                            ),
                        },
                    },
                ],
            });
            expect(res.status, JSON.stringify(res.body)).toBe(200);
        };
        try {
            await setHypaV3BudgetMode("ratio");
            await patchPreset("modelProfiles", profileId, { maxContext: 600 });
            const chaId = await seed({
                extra: { supaMemory: true, lowLevelAccess: true },
                triggerscript: [trig("request", [setVar("memoryInline", "1")])],
                chat: { memoryMode: "hypaV3" },
                messages: [
                    ...Array.from({ length: 8 }, (_, i) => ({
                        role: i % 2 === 0 ? "user" : "char",
                        chatId: `older-${i}`,
                        data: `History ${i}: ` + "The party explored the forest and discussed the journey. ".repeat(12),
                    })),
                    { role: "user", chatId: "u", data: "Question." },
                    carrier({ data: "CARRIER_SECRET " + "discarded reply ".repeat(200) }),
                ],
            });
            const beforeRequests = bodies.length;
            const result = await job("reroll", chaId, { rerollMessageId: "r" });
            expect(result.terminal, JSON.stringify(result.terminal)).toMatchObject({ type: "done", messageId: "r" });
            const sentBodies = bodies.slice(beforeRequests);
            expect(sentBodies.length).toBeGreaterThanOrEqual(2);
            expect(JSON.stringify(sentBodies)).toContain("History 0");
            expect(JSON.stringify(sentBodies)).not.toContain("CARRIER_SECRET");
            expect((await storedCarrier(chaId)).candidates[0].data).toContain("CARRIER_SECRET");
        } finally {
            const current = await single("hypaV3Presets");
            await batch({
                ops: [
                    {
                        kind: "hypaV3Presets",
                        id: "main",
                        baseRevision: current.revision,
                        data: hypaV3Presets.data,
                    },
                ],
            });
            await patchPreset("modelProfiles", profileId, profile);
        }
    });

    it("writes back a timed-out or maintenance-aborted attempt before releasing the carrier lock", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
        server.context.generationJobs.startGc();
        for (const reason of ["timeout", "maintenance"] as const) {
            const chaId = await seed({
                triggerscript: [trig("start", [setVar("x", "2"), setVar("introduced", "attempt")])],
            });
            const first = deferred<void>();
            const release = deferred<void>();
            const cleanup = cleanupOnce(() => release.resolve());
            providerState.mode = {
                chunks: ["Partial", " discarded"],
                delayMs: 0,
                holdBeforeChunk: { index: 1, until: release.promise },
            };
            const apply = runnerStore.applyChanges;
            let guarded = false;
            const writes = vi.spyOn(runnerStore, "applyChanges").mockImplementation((changes, options) => {
                if (options?.rerollAttempt?.action === "rollback") {
                    guarded = true;
                    try {
                        apply({
                            chats: [
                                {
                                    characterId: chaId,
                                    chatId: "k",
                                    baseRevision: runnerStore.chatRevision(chaId, "k"),
                                    ops: [{ op: "setText", id: "r", text: "edit while unwinding" }],
                                },
                            ],
                        });
                        throw new Error("the carrier was unlocked before write-back");
                    } catch (error) {
                        expect(error).toBeInstanceOf(resourceStores.ResourceBatchConflictError);
                        expect((error as resourceStores.ResourceBatchConflictError).conflicts).toEqual([
                            expect.objectContaining({ reason: "generating", messageIds: ["r"] }),
                        ]);
                    }
                }
                return apply(changes, options);
            });
            const pending = job("reroll", chaId, { rerollMessageId: "r" }, { onChunk: () => first.resolve() });
            try {
                await Promise.race([first.promise, pending]);
                if (reason === "timeout") {
                    vi.setSystemTime(Date.now() + 31 * 60_000);
                    await vi.advanceTimersByTimeAsync(30_000);
                } else {
                    await server.context.snapshots.withMaintenance(async () => {});
                }
                const result = await pending;
                expect(result.terminal).toMatchObject({ type: "error", reason });
                expect(guarded).toBe(true);
                const reply = await storedCarrier(chaId);
                expect(reply).toMatchObject({
                    data: "Previous reply.",
                    generationInfo: oldInfo,
                    promptInfo: oldPrompt,
                    translation: oldTranslation,
                });
                expect(reply.candidates).toBeUndefined();
                expect((await readChat(chaId)).data.scriptstate).toEqual({ $x: "1", $edited: "9" });
                expect(await clientSetText(chaId, "r", "after write-back")).toBe(200);
            } finally {
                writes.mockRestore();
                cleanup();
                await pending;
            }
        }
        vi.clearAllTimers();
    });
});
