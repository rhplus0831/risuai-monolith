// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MinResponseLengthField } from "../../../shared/llm/responseChecks.ts";
import type { requestDataResponse } from "../llm/request.ts";
import { requestChatDataOuter, type OuterRequestDeps } from "../llm/outer.ts";
import { ProviderResponseError } from "../llm/shared.ts";

// A `banCharacterset` rejection in the outer request loop counts against `requestRetrys` and ends
// with a failure, and the loop yields a turn of the event loop before every attempt, so a model that
// answers at once (Echo with no delay) cannot hold the server's main thread. The first part drives
// `requestChatDataOuter` with finite attempt scripts (an unexpected extra attempt throws, so a lost
// budget fails instead of spinning). The second part reproduces the hang: a real send over the
// default runner with the Echo model and the `Latn` ban, in a child process the test kills after a
// timeout, since before the fix the job never yielded and no timer, stop, or test timeout could end
// it.

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const BANNED = "The model answered in a banned script (Latn)";

describe("requestChatDataOuter", () => {
    const latin: requestDataResponse = { type: "success", result: "blocked Latin text" };
    const clean: requestDataResponse = { type: "success", result: "한국어 답변" };

    /** Runs the loop over a fixed list of answers; a call past the list is a failure of the loop. */
    async function run(
        answers: requestDataResponse[],
        options: {
            mode?: Parameters<typeof requestChatDataOuter>[1];
            minimums?: Partial<Record<MinResponseLengthField, number>>;
            requestRetrys?: number;
            antiServerOverloads?: boolean;
            signal?: AbortSignal;
            onAttempt?: (index: number, arg: Parameters<OuterRequestDeps["attempt"]>[0]) => void;
            input?: Partial<Parameters<typeof requestChatDataOuter>[0]>;
            banCharacterset?: string[];
            afterRequest?: OuterRequestDeps["afterRequest"];
            beforeRequest?: OuterRequestDeps["beforeRequest"];
            reportRetry?: OuterRequestDeps["reportRetry"];
            resent?: OuterRequestDeps["resent"];
            fallbackProfileId?: OuterRequestDeps["fallbackProfileId"];
        } = {},
    ) {
        let attempts = 0;
        const mode = options.mode ?? "model";
        const result = await requestChatDataOuter({ formated: [], bias: {}, ...options.input }, mode, {
            db: {
                requestRetrys: options.requestRetrys ?? 2,
                antiServerOverloads: options.antiServerOverloads ?? false,
                banCharacterset: options.banCharacterset ?? ["Latn"],
                minResponseLengthModel: 0,
                minResponseLengthSubmodel: 0,
                minResponseLengthMemory: 0,
                minResponseLengthEmotion: 0,
                minResponseLengthOtherAx: 0,
                minResponseLengthTranslate: 0,
                ...options.minimums,
            },
            signal: options.signal ?? new AbortController().signal,
            afterRequest: options.afterRequest,
            beforeRequest: options.beforeRequest,
            reportRetry: options.reportRetry,
            resent: options.resent,
            fallbackProfileId: options.fallbackProfileId,
            attempt: async (arg) => {
                const index = attempts++;
                if (index >= answers.length) {
                    throw new Error(`attempt ${index + 1} past the ${answers.length} scripted answers`);
                }
                options.onAttempt?.(index, arg);
                return answers[index];
            },
        });
        return { result, attempts };
    }

    it("isolates hook edits across retries without mutating the original prompt", async () => {
        const message = {
            role: "user" as const,
            content: "\uE9B8prompt\uE9B9",
            attr: ["start"],
            thoughts: ["thought"],
            multimodals: [{ type: "image" as const, base64: "image" }],
        };
        const formated = [message];
        const { attempts } = await run([latin, clean], {
            input: { formated },
            beforeRequest: async (messages) => {
                const edited = messages[0];
                edited.content += "!";
                edited.attr!.push("hook");
                edited.thoughts![0] = "edited";
                edited.multimodals![0].base64 = "changed";
                return messages;
            },
            onAttempt: (index, arg) => {
                expect(arg.formated[0].content).toBe(index === 0 ? "{prompt}!" : "{prompt}!!");
                expect(arg.formated[0].attr).toHaveLength(index + 2);
            },
        });
        expect(attempts).toBe(2);
        expect(message.content).toBe("\uE9B8prompt\uE9B9");
        expect(message.attr).toEqual(["start"]);
        expect(message.thoughts).toEqual(["thought"]);
        expect(message.multimodals[0].base64).toBe("image");
    });

    it("ignores invalid script settings and still retries a valid banned buffered answer", async () => {
        expect(await run([clean], { banCharacterset: ["NotAScript"] })).toEqual({ result: clean, attempts: 1 });
        expect(await run([latin, clean], { banCharacterset: ["NotAScript", "Latn"], requestRetrys: 1 })).toEqual({
            result: clean,
            attempts: 2,
        });
    });

    it("hands on an answer cut off at the token limit without asking again or for the fallback connection", async () => {
        const cut: requestDataResponse = { type: "success", result: "Half a sen", endReason: "length" };
        const options = { requestRetrys: 3, fallbackProfileId: "fallback", banCharacterset: [] };
        expect(await run([cut], options)).toEqual({ result: cut, attempts: 1 });

        // A stream nobody asked for is read to its end, and its last snapshot says how it ended.
        const streamed = (...chunks: Record<string, string>[]): requestDataResponse => ({
            type: "streaming",
            result: new ReadableStream({
                start(controller) {
                    for (const chunk of chunks) controller.enqueue(chunk);
                    controller.close();
                },
            }),
        });
        expect(await run([streamed({ "0": "Half" }, { "0": "Half a sen", __endReason: "length" })], options)).toEqual({
            result: cut,
            attempts: 1,
        });
        expect(await run([streamed({ "0": "Half a sen" })], options)).toEqual({
            result: { type: "success", result: "Half a sen" },
            attempts: 1,
        });
    });

    it("asks again for a chat reply that failed at the token limit, but not for a text the app needs whole", async () => {
        // Thinking can use up the limit. Gemini and Claude then send no text, which their adapters call a failure.
        const empty: requestDataResponse = { type: "fail", result: "{}", endReason: "length" };
        const options = { requestRetrys: 1, fallbackProfileId: "fallback" };
        for (const mode of ["memory", "translate", "submodel", "emotion", "otherAx"] as const) {
            expect(await run([empty], { ...options, mode }), mode).toEqual({ result: empty, attempts: 1 });
        }
        const half: requestDataResponse = { type: "success", result: "요약의 반", endReason: "length" };
        expect(await run([half], { ...options, mode: "memory", minimums: { minResponseLengthMemory: 100 } })).toEqual({
            result: { ...half, type: "fail", result: expect.stringContaining("shorter than the minimum") },
            attempts: 1,
        });

        expect(await run([empty, empty, clean], options)).toEqual({ result: clean, attempts: 3 });
    });

    it("discards a success returned by an attempt that aborted the request", async () => {
        const controller = new AbortController();
        const afterRequest = vi.fn(async (text: string) => text);
        const { result } = await run([clean], {
            signal: controller.signal,
            onAttempt: () => controller.abort(),
            banCharacterset: [],
            afterRequest,
        });
        expect(result).toEqual({ type: "fail", result: "Aborted" });
        expect(afterRequest).not.toHaveBeenCalled();
    });

    it("cancels an escaped stream on abort before running the after-request hook", async () => {
        const controller = new AbortController();
        let markWaiting!: () => void;
        const waiting = new Promise<void>((resolve) => {
            markWaiting = resolve;
        });
        const cancel = vi.fn();
        const afterRequest = vi.fn(async (text: string) => text);
        const stream = new ReadableStream<Record<string, string>>(
            {
                start: (streamController) => streamController.enqueue({ "0": "Partial reply" }),
                pull: () => markWaiting(),
                cancel,
            },
            { highWaterMark: 0 },
        );
        const pending = run([{ type: "streaming", result: stream }], {
            signal: controller.signal,
            input: { escape: true },
            banCharacterset: [],
            afterRequest,
        });
        await waiting;
        controller.abort();
        expect((await pending).result).toEqual({ type: "fail", result: "Aborted" });
        expect(cancel).toHaveBeenCalledExactlyOnceWith(controller.signal.reason);
        expect(afterRequest).not.toHaveBeenCalled();
    });

    it("retries an escaped stream that errors and returns the next answer", async () => {
        const stream = new ReadableStream<Record<string, string>>({
            start: (controller) => controller.error(new Error("stream broke")),
        });
        expect(
            await run([{ type: "streaming", result: stream }, clean], {
                input: { escape: true },
                requestRetrys: 1,
                banCharacterset: [],
            }),
        ).toEqual({ result: clean, attempts: 2 });
    });

    it("allows an extra retry for server errors when overload protection is enabled", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setImmediate"] });
        try {
            const failure = { type: "fail", result: "server overloaded", failByServerError: true } as const;
            for (const [antiServerOverloads, attempts] of [
                [true, 3],
                [false, 2],
            ] as const) {
                const pending = run([failure, failure, failure], { requestRetrys: 1, antiServerOverloads });
                const checked = expect(pending).resolves.toEqual({ result: failure, attempts });
                await vi.runAllTimersAsync();
                await checked;
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it("reports a retry at the first dispatch only when the caller marks the request as re-sent", async () => {
        const events: string[] = [];
        for (const resent of [undefined, true] as const) {
            await run([clean], {
                resent,
                beforeRequest: async (messages) => {
                    events.push("prepare");
                    return messages;
                },
                reportRetry: () => events.push("retry"),
                onAttempt: () => events.push("dispatch"),
            });
        }
        expect(events).toEqual(["prepare", "dispatch", "prepare", "retry", "dispatch"]);
    });

    it("reports immediately before each resend after a failure or banned answer, but not on give-up", async () => {
        const events: string[] = [];
        const failed: requestDataResponse = { type: "fail", result: "upstream failed" };
        expect(
            await run([failed, latin, failed], {
                requestRetrys: 2,
                beforeRequest: async (messages) => {
                    events.push("prepare");
                    return messages;
                },
                onAttempt: (index) => events.push(`attempt ${index + 1}`),
                reportRetry: () => events.push("retry"),
            }),
        ).toEqual({ result: failed, attempts: 3 });
        expect(events).toEqual([
            "prepare",
            "attempt 1",
            "prepare",
            "retry",
            "attempt 2",
            "prepare",
            "retry",
            "attempt 3",
        ]);
    });

    it("reports nothing for a first success, noRetry failure, exhausted budget, or abort before a resend", async () => {
        const reports: string[] = [];
        const reportRetry = () => reports.push("retry");
        const failed: requestDataResponse = { type: "fail", result: "upstream failed" };
        const noRetry: requestDataResponse = { ...failed, noRetry: true };
        expect(await run([clean], { reportRetry })).toEqual({ result: clean, attempts: 1 });
        expect(await run([noRetry], { reportRetry })).toEqual({ result: noRetry, attempts: 1 });
        expect(await run([failed], { requestRetrys: 0, reportRetry })).toEqual({ result: failed, attempts: 1 });

        const stopped = new AbortController();
        stopped.abort();
        expect(await run([], { signal: stopped.signal, reportRetry })).toEqual({
            result: { type: "fail", result: "Aborted" },
            attempts: 0,
        });
        const betweenAttempts = new AbortController();
        expect(
            await run([failed], {
                signal: betweenAttempts.signal,
                onAttempt: () => {
                    setImmediate(() => betweenAttempts.abort());
                },
                reportRetry,
            }),
        ).toEqual({ result: { type: "fail", result: "Aborted" }, attempts: 1 });
        expect(reports).toEqual([]);
    });

    it("stops without retrying when a buffered stream errors with noRetry", async () => {
        const reports: string[] = [];
        const erroredStream = (): requestDataResponse => ({
            type: "streaming",
            result: new ReadableStream({
                start(controller) {
                    controller.enqueue({ "0": "partial text" });
                    controller.error(
                        new ProviderResponseError("Incomplete response: max_output_tokens\npartial text", {
                            noRetry: true,
                        }),
                    );
                },
            }),
        });
        const retryableStream = (): requestDataResponse => ({
            type: "streaming",
            result: new ReadableStream({
                start(controller) {
                    controller.error(new ProviderResponseError("transient stream drop"));
                },
            }),
        });

        // Escape forces `outer.ts` to buffer the stream; `noRetry` must survive buffering and halt retries.
        const permanent = await run([erroredStream()], {
            input: { escape: true, forceStreaming: true, useStreaming: true },
            banCharacterset: [],
            requestRetrys: 3,
            reportRetry: () => reports.push("retry"),
        });
        expect(permanent).toEqual({
            result: {
                type: "fail",
                result: "Incomplete response: max_output_tokens\npartial text",
                noRetry: true,
            },
            attempts: 1,
        });
        expect(reports).toEqual([]);

        // Without `noRetry`, buffering an errored stream still retries up to `requestRetrys`.
        const retried = await run([retryableStream(), { type: "success", result: "recovered" }], {
            input: { escape: true, forceStreaming: true, useStreaming: true },
            banCharacterset: [],
            requestRetrys: 2,
            reportRetry: () => reports.push("retry"),
        });
        expect(retried).toEqual({
            result: { type: "success", result: "recovered" },
            attempts: 2,
        });
        expect(reports).toEqual(["retry"]);
    });

    it("disables both streaming flags for an escape request even with forceStreaming and escapes its success", async () => {
        expect(
            await run([{ type: "success", result: "{{user}} (hello)" }], {
                input: { escape: true, forceStreaming: true, useStreaming: true },
                banCharacterset: [],
                onAttempt: (_index, arg) => {
                    expect(arg).toMatchObject({ forceStreaming: false, useStreaming: false });
                },
            }),
        ).toEqual({
            result: { type: "success", result: "\uE9B8\uE9B8user\uE9B9\uE9B9 \uE9BAhello\uE9BB" },
            attempts: 1,
        });
    });

    it("buffers an escape stream to its last snapshot and escapes before applying after-request replacers", async () => {
        const answer: requestDataResponse = {
            type: "streaming",
            result: new ReadableStream({
                start(controller) {
                    controller.enqueue({ "0": "{{user}} " });
                    controller.enqueue({ "0": "{{user}} (hello)" });
                    controller.close();
                },
            }),
        };
        const afterRequest = async (text: string) => text.replace("\uE9BAhello\uE9BB", "replaced");

        // Without escape the same stream passes straight through to a caller that asked for one, ready to read.
        for (const input of [{ useStreaming: true }, { forceStreaming: true }]) {
            const passthrough = await run([answer], { input, banCharacterset: [], afterRequest });
            expect(passthrough.result).toBe(answer);
            expect(passthrough.attempts).toBe(1);
        }

        expect(await run([answer], { input: { escape: true }, banCharacterset: [], afterRequest })).toEqual({
            result: { type: "success", result: "\uE9B8\uE9B8user\uE9B9\uE9B9 replaced" },
            attempts: 1,
        });
    });

    it("retries a short answer after escaping and replacement and returns the second answer intact", async () => {
        const answers: requestDataResponse[] = [
            { type: "success", result: "{{inlay::image}} (omit)" },
            { type: "success", result: " done " },
        ];
        expect(
            await run(answers, {
                mode: "memory",
                minimums: { minResponseLengthMemory: 4 },
                banCharacterset: [],
                requestRetrys: 1,
                input: { escape: true },
                afterRequest: async (text) => text.replace("\uE9BAomit\uE9BB", ""),
            }),
        ).toEqual({ result: { type: "success", result: " done " }, attempts: 2 });
    });

    it("returns the last length rejection with that attempt's metadata when short answers spend the retry budget", async () => {
        expect(
            await run(
                [
                    {
                        type: "success",
                        result: "",
                        request: { id: "first-request", providerCode: null },
                        model: "first-model",
                        special: { emotion: "neutral" },
                    },
                    {
                        type: "success",
                        result: "No.",
                        request: { id: "last-request", providerCode: null },
                        model: "last-model",
                        special: { emotion: "surprised" },
                    },
                ],
                {
                    minimums: { minResponseLengthModel: 6 },
                    requestRetrys: 1,
                    banCharacterset: [],
                },
            ),
        ).toEqual({
            result: {
                type: "fail",
                result: "The model's answer was shorter than the minimum (3 < 6)",
                request: { id: "last-request", providerCode: null },
                model: "last-model",
                special: { emotion: "surprised" },
            },
            attempts: 2,
        });
    });

    it("accepts an empty answer for a kind whose minimum is off", async () => {
        expect(
            await run([{ type: "success", result: "" }], {
                mode: "submodel",
                minimums: { minResponseLengthModel: 4 },
                requestRetrys: 0,
            }),
        ).toEqual({ result: { type: "success", result: "" }, attempts: 1 });
    });

    it("accepts a continuation shorter than its kind's minimum", async () => {
        expect(
            await run([{ type: "success", result: "!" }], {
                input: { continue: true },
                minimums: { minResponseLengthModel: 4 },
                requestRetrys: 0,
            }),
        ).toEqual({ result: { type: "success", result: "!" }, attempts: 1 });
    });

    it("returns a preview body even when its text is short and contains a banned script", async () => {
        expect(
            await run([{ type: "success", result: '{"body":"hi"}' }], {
                input: { previewBody: true },
                minimums: { minResponseLengthModel: 40 },
                banCharacterset: ["Latn"],
                requestRetrys: 0,
            }),
        ).toEqual({ result: { type: "success", result: '{"body":"hi"}' }, attempts: 1 });
    });

    it("a rejected answer with no retries left fails at once (requestRetrys 0)", async () => {
        expect(await run([latin], { requestRetrys: 0 })).toEqual({
            result: { type: "fail", result: BANNED },
            attempts: 1,
        });
    });

    it("rejections spend the budget: requestRetrys 2 allows three attempts", async () => {
        expect(await run([latin, latin, latin])).toEqual({ result: { type: "fail", result: BANNED }, attempts: 3 });
    });

    it("a clean answer after a rejection is returned", async () => {
        expect(await run([latin, clean], { requestRetrys: 1 })).toEqual({ result: clean, attempts: 2 });
    });

    it("rejections and failed attempts share one budget", async () => {
        const failed: requestDataResponse = { type: "fail", result: "upstream 400" };
        expect(await run([latin, failed, latin])).toEqual({ result: { type: "fail", result: BANNED }, attempts: 3 });
    });

    it("yields a turn of the event loop between attempts", async () => {
        let immediateRanAfter = -1;
        let attemptsSeen = 0;
        const { attempts } = await run([latin, clean], {
            onAttempt: (index) => {
                attemptsSeen = index + 1;
                if (index === 0) {
                    setImmediate(() => {
                        immediateRanAfter = attemptsSeen;
                    });
                }
            },
        });
        expect(attempts).toBe(2);
        // The immediate scheduled during the first attempt ran before the second one started.
        expect(immediateRanAfter).toBe(1);
    });

    it("falls back once with a fresh retry budget and clean prompt after primary exhausts retries or hits a provider noRetry error", async () => {
        const seenProfiles: (string | undefined)[] = [];
        const seenPrompts: string[] = [];
        const transientFail: requestDataResponse = { type: "fail", result: "503 busy" };
        const fallbackOk: requestDataResponse = { type: "success", result: "한국어 폴백", model: "fb-model" };

        const exhausted = await run([transientFail, transientFail, transientFail, fallbackOk], {
            mode: "memory",
            requestRetrys: 1,
            fallbackProfileId: "fb-mem",
            input: { formated: [{ role: "user", content: "hello" }], profileId: "primary-mem" },
            beforeRequest: async (messages) => [{ ...messages[0], content: `${messages[0].content}+hook` }],
            onAttempt: (_index, arg) => {
                seenProfiles.push(arg.profileId);
                seenPrompts.push(arg.formated[0].content);
            },
        });
        expect(exhausted).toEqual({ result: fallbackOk, attempts: 4 });
        expect(seenProfiles).toEqual(["primary-mem", "primary-mem", "fb-mem", "fb-mem"]);
        // Fallback starts from the unmutated base prompt instead of carrying the primary's double-hooked prompt.
        expect(seenPrompts).toEqual(["hello+hook", "hello+hook+hook", "hello+hook", "hello+hook+hook"]);

        // Provider noRetry (e.g. quota exceeded / 401) switches to fallback immediately without primary retries.
        const noRetryProfiles: (string | undefined)[] = [];
        const noRetryFallback = await run([{ type: "fail", result: "quota exceeded", noRetry: true }, fallbackOk], {
            mode: "memory",
            requestRetrys: 2,
            fallbackProfileId: "fb-mem",
            onAttempt: (_index, arg) => noRetryProfiles.push(arg.profileId),
        });
        expect(noRetryFallback).toEqual({ result: fallbackOk, attempts: 2 });
        expect(noRetryProfiles).toEqual([undefined, "fb-mem"]);

        // Structural/internal noFallback refusal, previewBody, and fallback's own exhaustion never loop again.
        expect(
            await run([{ type: "fail", result: "missing profile", noRetry: true, noFallback: true }], {
                mode: "memory",
                requestRetrys: 2,
                fallbackProfileId: "fb-mem",
            }),
        ).toEqual({
            result: { type: "fail", result: "missing profile", noRetry: true, noFallback: true },
            attempts: 1,
        });
        expect(
            await run([{ type: "fail", result: "preview failed", noRetry: true }], {
                mode: "memory",
                requestRetrys: 2,
                fallbackProfileId: "fb-mem",
                input: { previewBody: true },
            }),
        ).toEqual({
            result: { type: "fail", result: "preview failed", noRetry: true },
            attempts: 1,
        });
        expect(
            await run(
                [
                    { type: "fail", result: "primary down", noRetry: true },
                    { type: "fail", result: "fallback down", noRetry: true },
                ],
                {
                    mode: "memory",
                    requestRetrys: 2,
                    fallbackProfileId: "fb-mem",
                },
            ),
        ).toEqual({
            result: { type: "fail", result: "fallback down", noRetry: true },
            attempts: 2,
        });
    });

    it("an abort raised by a timer between attempts ends the loop before the next attempt", async () => {
        const controller = new AbortController();
        expect(
            await run([latin, clean], {
                signal: controller.signal,
                onAttempt: (index) => {
                    if (index === 0) {
                        setImmediate(() => controller.abort());
                    }
                },
            }),
        ).toEqual({ result: { type: "fail", result: "Aborted" }, attempts: 1 });
    });
});

describe("a send with the Echo model and a banned script", () => {
    // Made in a hook, not at collection, so a run that skips these cases leaves nothing behind.
    let dir = "";
    beforeAll(() => {
        dir = mkdtempSync(path.join(os.tmpdir(), "charset-retries-"));
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    type Report = {
        attempts: number;
        immediateRanAfter: number;
        attemptsAtStop: number | null;
        terminal: { type: string; reason?: string; status?: number; message?: string; stage?: string } | null;
    };

    /**
     * The hang reproduced over the real server, the default runner, the real character record,
     * and `POST /api/generations` with `kind: "send"`: the Echo model answers
     * "blocked Latin text" at once, and the providers ban `Latn`. The child counts the runner's
     * request attempts. Stop waits for the job ID and a turn after the first attempt. The parent
     * owns both the script and the server root so it can remove them even after killing a stuck child.
     */
    function runSend(mode: "budget" | "stop"): Report {
        const script = path.join(dir, `send-${mode}.mjs`);
        const rootDir = mkdtempSync(path.join(dir, `root-${mode}-`));
        const support = pathToFileURL(path.join(REPO_ROOT, "server/src/tests/testSupport.ts")).href;
        writeFileSync(
            script,
            [
                `import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";`,
                `import path from "node:path";`,
                `import { createResourceTestClient } from ${JSON.stringify(support)};`,
                `const REPO_ROOT = ${JSON.stringify(REPO_ROOT)};`,
                `const mode = ${JSON.stringify(mode)};`,
                `const rootDir = ${JSON.stringify(rootDir)};`,
                `mkdirSync(path.join(rootDir, "dist"), { recursive: true });`,
                `writeFileSync(path.join(rootDir, "dist/index.html"), "<html><head></head><body></body></html>");`,
                `mkdirSync(path.join(rootDir, "save/server"), { recursive: true });`,
                `writeFileSync(path.join(rootDir, "save/server/password"), "pw");`,
                `symlinkSync(path.join(REPO_ROOT, "public"), path.join(rootDir, "public"), "dir");`,
                `globalThis.fetch = async () => { throw new Error("Real outbound fetch forbidden"); };`,
                `console.log = () => {};`,
                `console.error = () => {};`,
                `console.warn = () => {};`,
                `const client = await createResourceTestClient({ rootDir });`,
                `const get = async (kind) => await (await client.get(kind, "main")).json();`,
                `const rows = {};`,
                `for (const kind of ["presets", "modelPresets", "modelProfiles", "personas", "providers"]) rows[kind] = await get(kind);`,
                `const presetId = rows.presets.data[0].id;`,
                `const modelPresetId = rows.modelPresets.data[0].id;`,
                `const profileId = rows.modelProfiles.data[0].id;`,
                `const personaId = rows.personas.data[0].id;`,
                `const required = async (response) => { if (response.status !== 200) throw new Error(response.status + ": " + (await response.text())); return response; };`,
                `await required(await client.json("/api/resources/batch", { ops: [`,
                `    { kind: "modelProfiles", id: "main", baseRevision: rows.modelProfiles.revision, data: rows.modelProfiles.data.map((p) => (p.id === profileId ? { ...p, modelId: "echo_model" } : p)) },`,
                `    { kind: "modelPresets", id: "main", baseRevision: rows.modelPresets.revision, data: rows.modelPresets.data.map((p) => (p.id === modelPresetId ? { ...p, mainSlot: { profileId }, subSlot: { profileId } } : p)) },`,
                `    { kind: "providers", id: "main", baseRevision: rows.providers.revision, data: { ...rows.providers.data, echoMessage: "blocked Latin text", echoDelay: 0, banCharacterset: ["Latn"], requestRetrys: mode === "budget" ? 2 : 10000, useStreaming: false } },`,
                `] }));`,
                `const blank = { exampleMessage: "", personality: "", scenario: "", bias: [], emotionImages: [], alternateGreetings: [], globalLore: [], systemPrompt: "", replaceGlobalNote: "", additionalAssets: [], viewScreen: "none", firstMessage: "", desc: "", lowLevelAccess: true, triggerscript: [], customscript: [] };`,
                `await required(await client.json("/api/resources/batch", {`,
                `    ops: [`,
                `        { kind: "characters", id: "speaker", baseRevision: null, data: { ...blank, chaId: "speaker", type: "character", name: "Speaker" } },`,
                `    ],`,
                `    chats: [{ characterId: "speaker", chatId: "k", baseRevision: null, ops: [{ op: "create", chat: { id: "k", name: "K", fmIndex: -1, promptPresetId: presetId, modelPresetId, bindedPersona: personaId, message: [{ chatId: "u0", role: "user", data: "Hello" }], scriptstate: {} } }] }],`,
                `}));`,
                `const before = (await (await required(await client.json("/api/resources/read", { chats: [{ characterId: "speaker", id: "k" }] }))).json()).chats[0];`,
                `let attempts = 0;`,
                `const { promise: firstTurn, resolve: recordTurn } = Promise.withResolvers();`,
                `let attemptsAtStop = null;`,
                `const realRun = client.context.llmRequests.runInJob;`,
                `client.context.llmRequests.runInJob = async (spec) => {`,
                `    attempts += 1;`,
                `    if (attempts === 1) setImmediate(() => recordTurn(attempts));`,
                `    return realRun(spec);`,
                `};`,
                `const created = await required(await client.json("/api/generations", { kind: "send", clientId: "charset-test", context: { characterId: "speaker", chatId: "k", presetId, modelPresetId, personaId, input: "", chatRevision: before.revision } }));`,
                `const { jobId } = await created.json();`,
                `const job = "/api/generations/" + jobId + "?clientId=charset-test";`,
                `const finished = client.context.generationJobs.drain();`,
                `const immediateRanAfter = await Promise.race([firstTurn, finished.then(() => -1)]);`,
                `if (mode === "stop") {`,
                `    attemptsAtStop = attempts;`,
                `    const stopped = await required(await client.request(job, { method: "DELETE" }));`,
                `    if (!(await stopped.json()).aborted) throw new Error("Stop did not abort the active send");`,
                `}`,
                `await finished;`,
                `const { terminal } = await (await required(await client.request(job))).json();`,
                `const { epoch, ...rest } = terminal ?? {};`,
                `process.stdout.write(JSON.stringify({ attempts, immediateRanAfter, attemptsAtStop, terminal: terminal ? rest : null }));`,
                `await client.close();`,
            ].join("\n"),
        );
        const run = spawnSync(process.execPath, [script], { encoding: "utf8", timeout: 60_000 });
        if (run.error) {
            throw run.error;
        }
        expect(run.status, run.stderr).toBe(0);
        return JSON.parse(run.stdout) as Report;
    }

    it(
        "ends with the request's failure once the retries are spent, yielding between attempts",
        { tags: ["slow"], timeout: 90_000 },
        () => {
            expect(runSend("budget")).toEqual({
                attempts: 3,
                immediateRanAfter: 1,
                attemptsAtStop: null,
                terminal: {
                    type: "error",
                    reason: "failed",
                    status: 500,
                    message: BANNED,
                    stage: "request",
                    requestId: expect.any(String),
                },
            });
        },
    );

    it("observes a stop on the next turn after the first Echo attempt", { tags: ["slow"], timeout: 90_000 }, () => {
        const report = runSend("stop");
        expect(report.terminal).toEqual({
            type: "error",
            reason: "aborted",
            status: 499,
            message: "The generation was aborted",
        });
        expect(report.immediateRanAfter).toBe(1);
        expect(report.attemptsAtStop).toBeGreaterThanOrEqual(1);
        // The stop ended the loop well inside its 10,000-attempt budget.
        expect(report.attempts).toBeLessThan(10_000);
        expect(report.attempts).toBeGreaterThanOrEqual(report.attemptsAtStop ?? 0);
    });
});
