// Shared fakes and their behavior are documented in transformClientHarness.ts.
import {
    setupTransformClientTests,
    key,
    ok,
    defaultHandler,
    char,
    settledFlag,
    deferred,
    flush,
    type Reply,
    type Handler,
} from "./transformClientHarness";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { flushSync } from "svelte";
import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import { CharEmotion } from "../../stores.svelte";
import * as diagnostics from "../../diagnostics/collector";
import * as recovery from "../displayTransformRecovery.svelte";
import * as transformResults from "../transformResults";
import {
    captureTransform,
    rerenderMessage,
    resetTransformEffects,
    serverProcessScript,
    type CapturedTransform,
} from "../transformClient";
import { createProbe } from "../../storage/tests/reactiveProbe.svelte";
import { lockSource } from "./transformReactive.svelte";

const mocks = await vi.hoisted(async () => {
    const { createTransformClientMocks } = await import("./transformClientHarness");
    return createTransformClientMocks();
});
const { state } = mocks;

vi.mock("src/lang", mocks.language);
vi.mock("../../alert", mocks.alert);
vi.mock("../../network/generationJobs", mocks.generationJobs);
vi.mock("../../plugins/apiV3/pluginContext", mocks.pluginContext);
vi.mock("../../plugins/pluginHooks", mocks.pluginHooks);
vi.mock("../../globalApi.svelte", mocks.globalApi);
vi.mock("../../storage/chatStore.svelte", mocks.chatStore);
vi.mock("../../stores.svelte", mocks.stores);
vi.mock("../../storage/settingsViews.svelte", mocks.settingsViews);
vi.mock("../../storage/serverAuth", mocks.serverAuth);
vi.mock("../../storage/resourceClient", mocks.resourceClient);
vi.mock("../../storage/records.svelte", mocks.records);

const { newChat, transformPosts, continuePosts, frames, epochMismatch, setResourceEpoch } =
    await setupTransformClientTests(state);

describe("captureTransform", () => {
    it("answers null for a chat the server has not stored, and without a preset, model preset, or persona", () => {
        const ref = newChat();
        state.held.delete(key(ref));
        expect(captureTransform(0)).toBeNull();
        state.held.add(key(ref));
        state.preset = undefined;
        expect(captureTransform(0)).toBeNull();
        state.preset = "preset-1";
        state.modelPreset = undefined;
        expect(captureTransform(0)).toBeNull();
        state.modelPreset = "model-1";
        state.persona = undefined;
        expect(captureTransform(0)).toBeNull();
        state.current = null;
        state.persona = "persona-1";
        expect(captureTransform(0)).toBeNull();
    });

    it("captures the chat, the message id at the index, both presets, the chat's persona (as the selected one too), and the lock", () => {
        const ref = newChat();
        state.bound = "persona-bound";
        state.locked.add(`${key(ref)}/m1`);
        const captured = captureTransform(1)!;
        // A chat's render has one persona: `selectedPersonaId` carries it too.
        expect(captured.context).toEqual({
            characterId: ref.chaId,
            chatId: ref.chatId,
            presetId: "preset-1",
            modelPresetId: "model-1",
            personaId: "persona-bound",
            selectedPersonaId: "persona-bound",
        });
        expect(captured.messageId).toBe("m1");
        expect(captured.locked).toBe(true);
        expect(captured.noCache).toBe(false);
        expect(captured.pluginContext).toEqual({
            chatRef: ref,
            presetId: "preset-1",
            modelPresetId: "model-1",
            personaId: "persona-bound",
        });
        const greeting = captureTransform(-1)!;
        expect(greeting.messageId).toBeUndefined();
        expect(greeting.locked).toBe(false);
    });

    it("takes a given plugin context's chat and hands the context to the handlers, but renders with the chat's display ids, not the context's", () => {
        const selected = newChat();
        const other = newChat();
        state.current = selected;
        // A job callback's context carries the job's ids (a `presetChain` pick): the render is the chat's
        // (the display rule), here the tab's for a chat without a binding.
        const pluginContext = {
            chatRef: other,
            presetId: "preset-hook",
            modelPresetId: "model-hook",
            personaId: "persona-hook",
        };
        const captured = captureTransform(0, { pluginContext })!;
        expect(captured.chatRef).toEqual(other);
        expect(captured.context).toMatchObject({
            characterId: other.chaId,
            chatId: other.chatId,
            presetId: "preset-1",
            modelPresetId: "model-1",
            personaId: "persona-1",
            selectedPersonaId: "persona-1",
        });
        expect(captured.pluginContext).toBe(pluginContext);
    });

    it("renders with the display rule: a bound id whose record exists, else the tab's (an unset or deleted binding falls back per field)", () => {
        const ref = newChat();
        state.boundPreset = "preset-bound";
        state.boundModel = "model-gone";
        state.bound = "persona-bound";
        expect(captureTransform(0)!.context).toMatchObject({
            presetId: "preset-bound",
            modelPresetId: "model-1",
            personaId: "persona-bound",
            selectedPersonaId: "persona-bound",
        });
        // The bound persona deleted meanwhile: the tab's persona renders, as before the binding.
        state.records.personas = [{ id: "persona-1" }];
        expect(captureTransform(0)!.context).toMatchObject({ personaId: "persona-1", selectedPersonaId: "persona-1" });
        state.records.personas = [{ id: "persona-1" }, { id: "persona-bound" }];
        // Without a tab fallback for an unbound field there is no context.
        state.boundPreset = undefined;
        state.preset = undefined;
        expect(captureTransform(0)).toBeNull();
        expect(ref).toBeTruthy();
    });

    it("does not make a reactive computation depend on the lock state (a lock change elsewhere re-renders no row)", () => {
        const ref = newChat();
        const capturing = createProbe(() => captureTransform(0)?.messageId);
        // The control: the same lock reader read directly is tracked.
        const control = createProbe(() => lockSource.version);
        expect(capturing.seen).toEqual(["m0"]);
        lockSource.version += 1;
        flushSync();
        lockSource.version += 1;
        flushSync();
        expect(control.seen).toHaveLength(3);
        expect(capturing.seen).toEqual(["m0"]);
        capturing.dispose();
        control.dispose();
        expect(ref).toBeTruthy();
    });
});

describe("shared transform subscribers", () => {
    const send = (
        ref: { chaId: string },
        source: string,
        signal?: AbortSignal,
        captured = captureTransform(0)!,
        type = "simple",
    ) => serverProcessScript(char(ref.chaId, type), source, "editdisplay", 0, {}, captured, "message", signal);

    it("withdraws queued targets only after their last subscriber leaves, including an empty batch", async () => {
        const ref = newChat();
        const leaving = new AbortController();
        const removed = [new AbortController(), new AbortController()];
        const first = settledFlag(send(ref, "kept", leaving.signal));
        const kept = send(ref, "kept");
        const withdrawn = removed.map((controller) => settledFlag(send(ref, "removed", controller.signal)));
        leaving.abort();
        removed.forEach((controller) => controller.abort());
        await vi.advanceTimersByTimeAsync(0);
        expect(first).toEqual({ done: true, value: { data: "kept", emoChanged: false } });
        expect(withdrawn.map((call) => call.value)).toEqual([
            { data: "removed", emoChanged: false },
            { data: "removed", emoChanged: false },
        ]);
        expect(state.calls).toHaveLength(0);

        frames.forEach((frame) => frame(0));
        await flush();
        expect(await kept).toEqual({ data: "<kept>", emoChanged: false });
        expect(transformPosts()).toHaveLength(1);
        expect(transformPosts()[0].body.targets.map((target: any) => target.source)).toEqual(["kept"]);

        const last = new AbortController();
        const empty = settledFlag(send(ref, "empty batch", last.signal));
        last.abort();
        await flush();
        expect(empty).toEqual({ done: true, value: { data: "empty batch", emoChanged: false } });
        expect(transformPosts()).toHaveLength(1);
        expect(state.toasts).toEqual([]);
    });

    it("keeps a dispatched operation joinable and delivers its answer to a subscriber without a signal", async () => {
        const ref = newChat();
        const answer = deferred<Reply>();
        state.handler = () => answer.promise;
        const controller = new AbortController();
        const leaving = settledFlag(send(ref, "shared", controller.signal, captureTransform(0)!, "character"));
        await flush();
        const remaining = settledFlag(send(ref, "shared"));
        await flush();
        controller.abort();
        await vi.advanceTimersByTimeAsync(0);
        expect(leaving).toEqual({ done: true, value: { data: "shared", emoChanged: false } });
        expect(remaining.done).toBe(false);
        expect(transformPosts()).toHaveLength(1);
        expect(transformPosts()[0].signal.aborted).toBe(false);

        answer.resolve({
            body: {
                results: [
                    ok(transformPosts()[0].body.targets[0].id, "real answer", {
                        emotions: [{ name: "happy", image: "happy.png" }],
                    }),
                ],
            },
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(remaining).toEqual({ done: true, value: { data: "real answer", emoChanged: false } });
        // Only the departed character caller could have applied this emotion.
        expect(get(CharEmotion)).toEqual({});
        expect(state.toasts).toEqual([]);
    });

    it.each([
        { joiner: false, observed: [63], label: "only the surviving caller" },
        { joiner: true, observed: [0, 63], label: "the survivor and a returning subscriber" },
    ])("runs hooks and uploads text for $label after 63 of 64 callers abort", async ({ joiner, observed }) => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        const firstAnswer = deferred<Reply>();
        const hook = vi.fn((text: string) => `${text}+plugin`);
        state.hooks.editdisplay.add(hook);
        state.handler = (path, body) =>
            path === "/api/transform"
                ? firstAnswer.promise
                : {
                      body: {
                          results: body.texts
                              .filter((entry: any) => "text" in entry)
                              .map((entry: any) => ok(entry.id, `post(${entry.text})`)),
                      },
                  };
        const controllers = Array.from({ length: 64 }, () => new AbortController());
        const callers = controllers.map((controller, i) =>
            settledFlag(send(ref, `row${i}`, controller.signal, captured)),
        );
        await flush();
        expect(transformPosts()).toHaveLength(1);
        const first = transformPosts()[0];
        expect(first.body.targets.map((target: any) => target.source)).toEqual(
            Array.from({ length: 64 }, (_, i) => `row${i}`),
        );
        const aborted = vi.fn();
        first.signal.addEventListener("abort", aborted);
        controllers.slice(0, 63).forEach((controller) => controller.abort());
        await vi.advanceTimersByTimeAsync(0);
        expect(callers.slice(0, 63)).toEqual(
            Array.from({ length: 63 }, (_, i) => ({ done: true, value: { data: `row${i}`, emoChanged: false } })),
        );
        expect(callers[63].done).toBe(false);
        expect(first.signal.aborted).toBe(false);
        expect(hook).not.toHaveBeenCalled();
        const returning = joiner ? settledFlag(send(ref, "row0", undefined, captured)) : undefined;

        firstAnswer.resolve({
            body: {
                results: [],
                snapshotId: "departures",
                pending: first.body.targets.map((target: any) => ({ id: target.id, text: `pre(${target.source})` })),
            },
        });
        await flush();
        expect(transformPosts()).toHaveLength(1);
        expect(hook).toHaveBeenCalledTimes(observed.length);
        expect(hook.mock.calls).toEqual(expect.arrayContaining(observed.map((i) => [`pre(row${i})`])));
        expect(continuePosts()).toHaveLength(1);
        expect(continuePosts()[0].body).toEqual({
            clientId: "client-1",
            snapshotId: "departures",
            texts: expect.arrayContaining(
                first.body.targets.map((target: any, i: number) =>
                    observed.includes(i)
                        ? { id: target.id, text: `pre(row${i})+plugin` }
                        : { id: target.id, cancelled: true },
                ),
            ),
        });
        expect(continuePosts()[0].body.texts).toHaveLength(64);
        expect(callers[63]).toEqual({ done: true, value: { data: "post(pre(row63)+plugin)", emoChanged: false } });
        if (joiner) {
            expect(returning).toEqual({ done: true, value: { data: "post(pre(row0)+plugin)", emoChanged: false } });
        }
        expect(state.calls.every((call) => !call.signal.aborted)).toBe(true);
        expect(aborted).not.toHaveBeenCalled();
        expect(state.toasts).toEqual([]);
    });

    it.each(["request", "plugin handler"] as const)(
        "cancels a chunk waiting for its %s only when all open targets lose their subscribers, without failure effects",
        async (waitingFor) => {
            const ref = newChat();
            const read = vi.spyOn(transformResults, "getTransformResult");
            const failed = vi.spyOn(recovery, "markDisplayTransformFailed");
            const event = vi.spyOn(diagnostics, "recordClientEvent");
            const hook = vi.fn((text: string): unknown => text);
            state.hooks.editdisplay.add(hook);
            const seeded = [send(ref, "a"), send(ref, "b")];
            await flush();
            await Promise.all(seeded);
            // A retained answer is read back after its replacement, so each identity is listed once.
            const identities = [
                ...new Map(read.mock.calls.map(([identity, source]) => [identity, { identity, source }])).values(),
            ];
            const cached = identities.map(({ identity, source }) =>
                transformResults.getTransformResult(identity, source),
            );
            expect(cached.map((entry) => entry?.text)).toEqual(["post(pre(a))", "post(pre(b))"]);
            state.calls.length = 0;
            hook.mockClear();
            const held = deferred<string>();
            if (waitingFor === "request") {
                state.handler = (_path, _body, signal) =>
                    new Promise((_resolve, reject) => {
                        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
                    });
            } else {
                hook.mockImplementation(() => held.promise);
            }
            const controllers = [new AbortController(), new AbortController()];
            const calls = controllers.map((controller, index) =>
                settledFlag(send(ref, index ? "b" : "a", controller.signal)),
            );
            await flush();
            expect(transformPosts()).toHaveLength(1);
            expect(transformPosts()[0].body.targets).toHaveLength(2);
            const signal = transformPosts()[0].signal;
            controllers[0].abort();
            await vi.advanceTimersByTimeAsync(0);
            expect(calls[0]).toEqual({ done: true, value: { data: "a", emoChanged: false } });
            expect(calls[1].done).toBe(false);
            expect(signal.aborted).toBe(false);
            controllers[1].abort();
            expect(signal.aborted).toBe(true);
            held.resolve("late plugin answer");
            await vi.advanceTimersByTimeAsync(0);
            expect(calls[1]).toEqual({ done: true, value: { data: "b", emoChanged: false } });
            expect(hook).toHaveBeenCalledTimes(waitingFor === "request" ? 0 : 2);
            // A first call that never answered left no snapshot; an answered one is released, every target cancelled.
            expect(continuePosts().map((call) => call.body.texts)).toEqual(
                waitingFor === "request"
                    ? []
                    : [transformPosts()[0].body.targets.map((target: any) => ({ id: target.id, cancelled: true }))],
            );
            expect(state.toasts).toEqual([]);
            expect(failed).not.toHaveBeenCalled();
            expect(event).not.toHaveBeenCalledWith(expect.objectContaining({ notice: "transformFailed" }));
            expect(
                identities.map(({ identity, source }) => transformResults.getTransformResult(identity, source)),
            ).toEqual(cached);
            const round = recovery.displayTransformRetryRound.version;
            await vi.advanceTimersByTimeAsync(60_000);
            expect(recovery.displayTransformRetryRound.version).toBe(round);
            expect(state.toasts).toEqual([]);
        },
    );

    it("lets a replacement stay joinable when the cancelled request settles later", async () => {
        const ref = newChat();
        const old = deferred<Reply>();
        const replacement = deferred<Reply>();
        state.handler = () => (transformPosts().length === 1 ? old.promise : replacement.promise);
        const controllers = [new AbortController(), new AbortController()];
        const abandoned = controllers.map((controller) => settledFlag(send(ref, "same input", controller.signal)));
        await flush();
        controllers.forEach((controller) => controller.abort());
        await vi.advanceTimersByTimeAsync(0);
        expect(abandoned.map((call) => call.value)).toEqual([
            { data: "same input", emoChanged: false },
            { data: "same input", emoChanged: false },
        ]);
        expect(transformPosts()[0].signal.aborted).toBe(true);
        const third = settledFlag(send(ref, "same input"));
        await flush();
        expect(transformPosts()).toHaveLength(2);
        // Model the aborted transport's rejection being delivered after its replacement was dispatched.
        old.reject(transformPosts()[0].signal.reason);
        await vi.advanceTimersByTimeAsync(0);
        const fourth = settledFlag(send(ref, "same input"));
        await flush();
        expect(transformPosts()).toHaveLength(2);
        replacement.resolve({ body: { results: [ok(transformPosts()[1].body.targets[0].id, "replacement answer")] } });
        await vi.advanceTimersByTimeAsync(0);
        expect([third.value, fourth.value]).toEqual([
            { data: "replacement answer", emoChanged: false },
            { data: "replacement answer", emoChanged: false },
        ]);
        expect(state.toasts).toEqual([]);
    });

    it("makes separate requests for identical inputs captured under different plugin contexts", async () => {
        const ref = newChat();
        const held = deferred<void>();
        state.handler = async (path, body) => {
            await held.promise;
            return defaultHandler(path, body);
        };
        const first = captureTransform(0)!;
        const other = captureTransform(0, { pluginContext: { ...first.pluginContext!, owner: "other plugin owner" } })!;
        expect(other.context).toEqual(first.context);
        const calls = [send(ref, "same input", undefined, first)];
        await flush();
        calls.push(send(ref, "same input", undefined, other));
        await flush();
        expect(transformPosts()).toHaveLength(2);
        expect(transformPosts().map((call) => call.body.targets.length)).toEqual([1, 1]);
        held.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(await Promise.all(calls)).toEqual([
            { data: "<same input>", emoChanged: false },
            { data: "<same input>", emoChanged: false },
        ]);
    });
});

describe("batching and splitting", () => {
    it.each([400, 413])("splits a %s refusal of an escaped JSON body and sends both halves", async (status) => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        const sources = ["left", "right"].map((name) => "\u0000".repeat(200) + name);
        state.handler = (path, body) =>
            Buffer.byteLength(JSON.stringify(body)) > 2_000
                ? { status, body: { error: "Request body too large" } }
                : defaultHandler(path, body);
        const calls = sources.map((source) =>
            serverProcessScript(char(ref.chaId), source, "editdisplay", 0, {}, captured, "message"),
        );
        await flush();
        expect((await Promise.all(calls)).map(({ data }) => data)).toEqual(sources.map((source) => `<${source}>`));
        expect(transformPosts().map(({ body }) => body.targets.map((target: any) => target.source))).toEqual([
            sources,
            [sources[0]],
            [sources[1]],
        ]);
        expect(state.toasts).toEqual([]);
    });

    it("bisects repeated refusals down to permanent singletons with one toast", async () => {
        const ref = newChat(4);
        const failed = vi.spyOn(recovery, "markDisplayTransformFailed");
        const sources = ["a", "b", "c", "d"];
        state.handler = () => ({ status: 413, body: { error: "Still too large" } });
        const calls = sources.map((source, i) =>
            serverProcessScript(char(ref.chaId), source, "editdisplay", i, {}, captureTransform(i)!, "message"),
        );
        await flush();
        expect((await Promise.all(calls)).map(({ data }) => data)).toEqual(sources);
        expect(
            transformPosts()
                .map(({ body }) => body.targets.length)
                .sort(),
        ).toEqual([1, 1, 1, 1, 2, 2, 4]);
        expect(
            transformPosts()
                .filter(({ body }) => body.targets.length === 1)
                .map(({ body }) => body.targets[0].source)
                .sort(),
        ).toEqual(sources);
        expect(failed).not.toHaveBeenCalled();
        expect(state.toasts).toEqual(["Render failed: Still too large"]);
    });

    it("separates transient scope failures while retaining the batch's cached success", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        const reason = "The render's texts are over the limit of one request";
        state.handler = (path, body) => {
            if (body.targets.length === 3)
                return {
                    body: {
                        results: body.targets.map((target: any) =>
                            target.source === "cached"
                                ? ok(target.id, "cached answer", { cached: true })
                                : { id: target.id, ok: false, error: reason },
                        ),
                    },
                };
            if (body.targets[0].source === "large")
                return {
                    body: { results: [{ id: body.targets[0].id, ok: false, error: reason, permanent: true }] },
                };
            return defaultHandler(path, body);
        };
        const calls = ["normal", "large", "cached"].map((source) =>
            serverProcessScript(char(ref.chaId), source, "editdisplay", 0, {}, captured, "message"),
        );
        await flush();
        expect((await Promise.all(calls)).map(({ data }) => data)).toEqual(["<normal>", "large", "cached answer"]);
        expect(transformPosts().map(({ body }) => body.targets.map((target: any) => target.source))).toEqual([
            ["normal", "large", "cached"],
            ["normal"],
            ["large"],
        ]);
        expect(state.toasts).toEqual([`Render failed: ${reason}`]);
    });

    it("batches a frame's calls into one request, shares identical targets, and maps the target kinds", async () => {
        const ref = newChat();
        const captured = captureTransform(1)!;
        const greeting = captureTransform(-1)!;
        const a = serverProcessScript(
            char(ref.chaId),
            "A",
            "editdisplay",
            1,
            { chatRole: "char" },
            captured,
            "message",
        );
        const b = serverProcessScript(
            char(ref.chaId),
            "A",
            "editdisplay",
            1,
            { chatRole: "char" },
            captured,
            "message",
        );
        const c = serverProcessScript(
            char(ref.chaId),
            "G",
            "editdisplay",
            -1,
            { firstmsg: true, chatRole: null },
            greeting,
            "message",
        );
        const d = serverProcessScript(char(ref.chaId), "B", "editdisplay", 1, {}, captured, "background");
        const e = serverProcessScript(char(ref.chaId), "T", "editdisplay", 1, {}, captured, "translation");
        await flush();
        expect(await Promise.all([a, b, c, d, e])).toEqual([
            { data: "<A>", emoChanged: false },
            { data: "<A>", emoChanged: false },
            { data: "<G>", emoChanged: false },
            { data: "<B>", emoChanged: false },
            { data: "<T>", emoChanged: false },
        ]);
        expect(transformPosts()).toHaveLength(1);
        const { body, headers } = transformPosts()[0];
        expect(headers["x-resource-epoch"]).toBe("epoch-1");
        expect(body).toMatchObject({ clientId: "client-1", mode: "editdisplay", context: captured.context });
        expect(body.handlers).toBeUndefined();
        expect(
            body.targets.map((t: any) => [t.kind, t.messageId, t.chatIndex, t.source, t.cbsConditions, t.sourceId]),
        ).toEqual([
            ["message", "m1", 1, "A", { chatRole: "char" }, ref.chaId],
            // A null condition is not sent; the greeting has no message id.
            ["text", undefined, -1, "G", { firstmsg: true }, ref.chaId],
            ["background", undefined, 1, "B", {}, ref.chaId],
            ["translation", undefined, 1, "T", {}, ref.chaId],
        ]);
        expect(new Set(body.targets.map((t: any) => t.id)).size).toBe(4);
        expect(state.toasts).toEqual([]);
    });

    it("keeps targets with different indexes or conditions apart, and separates contexts and modes into requests", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        state.preset = "preset-2";
        const otherPreset = captureTransform(0)!;
        const calls = [
            serverProcessScript(char(ref.chaId), "X", "editdisplay", 0, {}, captured, "message"),
            serverProcessScript(char(ref.chaId), "X", "editdisplay", 2, {}, captured, "text"),
            serverProcessScript(char(ref.chaId), "X", "editdisplay", 0, { chatRole: "user" }, captured, "message"),
            serverProcessScript(char(ref.chaId), "X", "editdisplay", 0, {}, otherPreset, "message"),
            serverProcessScript(char(ref.chaId), "X", "editprocess", 0, {}, captured, "message"),
        ];
        await flush();
        await Promise.all(calls);
        const posts = transformPosts();
        expect(posts.map((p) => [p.body.mode, p.body.context.presetId, p.body.targets.length])).toEqual([
            ["editdisplay", "preset-1", 3],
            ["editdisplay", "preset-2", 1],
            ["editprocess", "preset-1", 1],
        ]);
    });

    it("dispatches on the next frame when frames run, once (the timer is cancelled)", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        const call = serverProcessScript(char(ref.chaId), "F", "editdisplay", 0, {}, captured, "message");
        expect(frames).toHaveLength(1);
        frames[0](0);
        await vi.advanceTimersByTimeAsync(0);
        expect(transformPosts()).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(50);
        expect(transformPosts()).toHaveLength(1);
        expect(await call).toEqual({ data: "<F>", emoChanged: false });
    });

    it("splits 65 targets into 64 and 1, and answers all", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        const calls = Array.from({ length: 65 }, (_, i) =>
            serverProcessScript(char(ref.chaId), `t${i}`, "editdisplay", 0, {}, captured, "message"),
        );
        await flush();
        const answers = await Promise.all(calls);
        expect(transformPosts().map((p) => p.body.targets.length)).toEqual([64, 1]);
        expect(answers.map((a) => a.data)).toEqual(Array.from({ length: 65 }, (_, i) => `<t${i}>`));
    });

    it("splits at 4 MiB of UTF-8 and fails a text over 512 KiB alone, without a request, with one toast", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        // 174,762 three-byte characters plus two ASCII digits fill exactly 512 KiB.
        const texts = Array.from({ length: 10 }, (_, i) => "한".repeat(174_762) + String(i).padStart(2, "0"));
        const overByOne = "한".repeat(174_763);
        const over = serverProcessScript(char(ref.chaId), overByOne, "editdisplay", 0, {}, captured, "message");
        const calls = texts.map((text) =>
            serverProcessScript(char(ref.chaId), text, "editdisplay", 0, {}, captured, "message"),
        );
        await flush();
        expect(await over).toEqual({ data: overByOne, emoChanged: false });
        expect((await Promise.all(calls)).map((answer) => answer.data)).toEqual(texts.map((text) => `<${text}>`));
        const sizes = transformPosts().map(({ body }) =>
            body.targets.map(({ source }: { source: string }) => Buffer.byteLength(source, "utf8")),
        );
        expect(sizes).toEqual([Array(8).fill(512 * 1024), Array(2).fill(512 * 1024)]);
        expect(state.toasts).toEqual(["Render failed: The text is too long to render"]);
    });

    it("answers a failed target with its own text and keeps the others, with one toast", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        state.handler = (_path, body) => ({
            body: {
                results: body.targets.map((t: any) =>
                    t.source === "bad" ? { id: t.id, ok: false, error: "Lua budget exceeded" } : ok(t.id, "fine"),
                ),
            },
        });
        const bad = serverProcessScript(char(ref.chaId), "bad", "editdisplay", 0, {}, captured, "message");
        const good = serverProcessScript(char(ref.chaId), "good", "editdisplay", 0, {}, captured, "message");
        const bad2 = serverProcessScript(char(ref.chaId), "bad", "editdisplay", 2, {}, captured, "text");
        await flush();
        expect((await bad).data).toBe("bad");
        expect((await bad2).data).toBe("bad");
        expect((await good).data).toBe("fine");
        expect(state.toasts).toEqual(["Render failed: Lua budget exceeded"]);
    });

    it("answers every target raw on a failed request, one toast for the batch across its chunks", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        state.handler = () => ({ status: 500, body: { error: "Boom" } });
        const calls = Array.from({ length: 65 }, (_, i) =>
            serverProcessScript(char(ref.chaId), `t${i}`, "editdisplay", 0, {}, captured, "message"),
        );
        await flush();
        const answers = await Promise.all(calls);
        expect(answers.map((a) => a.data)).toEqual(Array.from({ length: 65 }, (_, i) => `t${i}`));
        expect(transformPosts()).toHaveLength(2);
        expect(state.toasts).toEqual(["Render failed: Boom"]);
    });

    it("answers raw with the localized reason when the server refuses a bound id this tab no longer matches (409 chatBindingMismatch)", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        state.handler = () => ({ status: 409, body: { error: "chatBindingMismatch" } });
        const call = serverProcessScript(char(ref.chaId), "M", "editdisplay", 0, {}, captured, "message");
        await flush();
        expect((await call).data).toBe("M");
        expect(state.toasts).toEqual(["Render failed: binding changed"]);
        expect(state.epochs).toEqual([]);
    });

    it("resends a render the server refused for the binding once the chat's own unsaved change is acknowledged", async () => {
        // The tab bound the chat and rendered before its save went out: the server still holds the older ids.
        const ref = newChat();
        state.unacked.add(key(ref));
        const event = vi.spyOn(diagnostics, "recordClientEvent");
        const failed = vi.spyOn(recovery, "markDisplayTransformFailed");
        // A greeting (no message id): nothing retries it later.
        const captured = captureTransform(-1)!;
        state.handler = (path, body) =>
            state.unacked.has(key(ref))
                ? { status: 409, body: { error: "chatBindingMismatch" } }
                : defaultHandler(path, body);
        const call = serverProcessScript(char(ref.chaId), "G", "editdisplay", -1, {}, captured, "message");
        const view = settledFlag(call);
        await flush();
        expect(transformPosts()).toHaveLength(1);
        expect(view.done).toBe(false);
        await vi.advanceTimersByTimeAsync(400);
        expect(transformPosts()).toHaveLength(1);
        state.unacked.delete(key(ref));
        await vi.advanceTimersByTimeAsync(100);
        expect((await call).data).toBe("<G>");
        expect(transformPosts()).toHaveLength(2);
        expect(transformPosts()[1].body).toEqual(transformPosts()[0].body);
        expect(state.toasts).toEqual([]);
        expect(event).not.toHaveBeenCalledWith(expect.objectContaining({ notice: "transformFailed" }));
        expect(failed).not.toHaveBeenCalled();
    });

    it("keeps permits through the resent snapshot's expiry while retaining the original render deadline", async () => {
        const refs = [newChat(), newChat(), newChat()];
        for (const ref of refs) state.unacked.add(key(ref));
        state.hooks.editdisplay.add((text) => text);
        state.handler = (path, body, signal) => {
            if (path !== "/api/transform" || body.targets[0].source !== "retry") return defaultHandler(path, body);
            if (state.unacked.size > 0) return { status: 409, body: { error: "chatBindingMismatch" } };
            const response = new Response(null, { status: 200 });
            vi.spyOn(response, "json").mockImplementation(
                () =>
                    new Promise((_resolve, reject) => {
                        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
                    }),
            );
            return response;
        };
        const render = (ref: { chaId: string }, text: string) =>
            serverProcessScript(char(ref.chaId), text, "editdisplay", -1, {}, captureTransform(-1)!, "message");
        const start = Date.now();
        const advanceTo = (ms: number) => vi.advanceTimersByTimeAsync(start + ms - Date.now());
        const renders = refs.map((ref) => {
            state.current = ref;
            return settledFlag(render(ref, "retry"));
        });
        await advanceTo(1_000);
        expect(transformPosts()).toHaveLength(3);
        state.unacked.clear();
        await advanceTo(27_900);
        expect(transformPosts()).toHaveLength(6);
        expect(renders.every((render) => !render.done)).toBe(true);
        await advanceTo(28_100);
        expect(renders.map((render) => render.value?.data)).toEqual(["retry", "retry", "retry"]);

        const queued = settledFlag(render(newChat(), "next"));
        // The original 30 s TTL plus the transit margin has passed, while the retry's is still running.
        await advanceTo(31_100);
        expect(transformPosts()).toHaveLength(6);
        await advanceTo(32_100);
        expect(queued.value?.data).toBe("post(pre(next))");
    });

    it("reports the binding refusal when the resent render is refused again, without a third request", async () => {
        const ref = newChat();
        state.unacked.add(key(ref));
        const captured = captureTransform(0)!;
        state.handler = () => ({ status: 409, body: { error: "chatBindingMismatch" } });
        const call = serverProcessScript(char(ref.chaId), "M2", "editdisplay", 0, {}, captured, "message");
        await flush();
        state.unacked.delete(key(ref));
        await vi.advanceTimersByTimeAsync(100);
        expect((await call).data).toBe("M2");
        expect(transformPosts()).toHaveLength(2);
        expect(state.toasts).toEqual(["Render failed: binding changed"]);
    });

    it("stops waiting for the chat's save at the render's deadline and reports the binding refusal", async () => {
        const ref = newChat();
        state.unacked.add(key(ref));
        const captured = captureTransform(0)!;
        state.handler = () => ({ status: 409, body: { error: "chatBindingMismatch" } });
        const call = serverProcessScript(char(ref.chaId), "M3", "editdisplay", 0, {}, captured, "message");
        const view = settledFlag(call);
        await flush();
        await vi.advanceTimersByTimeAsync(27_000);
        expect(view.done).toBe(false);
        await vi.advanceTimersByTimeAsync(2_000);
        expect((await call).data).toBe("M3");
        expect(transformPosts()).toHaveLength(1);
        expect(state.toasts).toEqual(["Render failed: binding changed"]);
    });

    it("hands a 412 EpochMismatch to the epoch handler and answers raw", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        state.handler = () => ({ status: 412, body: { error: "EpochMismatch", epoch: "epoch-2" } });
        const call = serverProcessScript(char(ref.chaId), "E", "editdisplay", 0, {}, captured, "message");
        await flush();
        expect((await call).data).toBe("E");
        expect(state.epochs).toEqual(["epoch-2"]);
    });

    it("answers a target the server left out as failed (exactly once), and ignores duplicates and unknown ids", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        state.handler = (_path, body) => {
            const [first] = body.targets;
            return { body: { results: [ok(first.id, "one"), ok(first.id, "again"), ok("unknown", "x")] } };
        };
        const a = serverProcessScript(char(ref.chaId), "a", "editdisplay", 0, {}, captured, "message");
        const b = serverProcessScript(char(ref.chaId), "b", "editdisplay", 0, {}, captured, "message");
        await flush();
        expect((await a).data).toBe("one");
        expect((await b).data).toBe("b");
        expect(state.toasts).toEqual(["Render failed: The render did not answer"]);
    });

    it("skips a locked message: the text as it came in, no request", async () => {
        const ref = newChat();
        state.locked.add(`${key(ref)}/m0`);
        const captured = captureTransform(0)!;
        const call = serverProcessScript(char(ref.chaId), "raw", "editdisplay", 0, {}, captured, "message");
        await flush();
        expect(await call).toEqual({ data: "raw", emoChanged: false });
        expect(state.calls).toHaveLength(0);
    });
});

describe("plugin handlers (the two calls)", () => {
    it("releases a refused continuation's snapshot before restarting both smaller requests", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        const hook = vi.fn<(text: string) => string>((text) => `${text}+plugin`);
        state.hooks.editdisplay.add(hook);
        let releaseCleanup!: (reply: Reply) => void;
        const cleanup = new Promise<Reply>((resolve) => {
            releaseCleanup = resolve;
        });
        state.handler = (path, body) => {
            if (path === "/api/transform")
                return {
                    body: {
                        results: [],
                        snapshotId: body.targets.length === 2 ? "original" : body.targets[0].source,
                        pending: body.targets.map((target: any) => ({ id: target.id, text: `pre(${target.source})` })),
                    },
                };
            if (body.snapshotId === "original")
                return body.texts.every((text: any) => text.cancelled)
                    ? cleanup
                    : { status: 400, body: { error: "Continuation texts too large" } };
            return defaultHandler(path, body);
        };
        const calls = ["left", "right"].map((source) =>
            serverProcessScript(char(ref.chaId), source, "editdisplay", 0, {}, captured, "message"),
        );
        await flush();
        expect(continuePosts().map(({ body }) => body)).toEqual([
            {
                clientId: "client-1",
                snapshotId: "original",
                texts: transformPosts()[0].body.targets.map((target: any) => ({
                    id: target.id,
                    text: `pre(${target.source})+plugin`,
                })),
            },
            {
                clientId: "client-1",
                snapshotId: "original",
                texts: transformPosts()[0].body.targets.map((target: any) => ({ id: target.id, cancelled: true })),
            },
        ]);
        expect(transformPosts()).toHaveLength(1);
        releaseCleanup({ body: { results: [] } });
        await vi.advanceTimersByTimeAsync(0);
        expect((await Promise.all(calls)).map(({ data }) => data)).toEqual([
            "post(pre(left)+plugin)",
            "post(pre(right)+plugin)",
        ]);
        expect(transformPosts().map(({ body }) => body.targets.map((target: any) => target.source))).toEqual([
            ["left", "right"],
            ["left"],
            ["right"],
        ]);
        expect(hook.mock.calls.map(([text]) => text)).toEqual(["pre(left)", "pre(right)", "pre(left)", "pre(right)"]);
        expect(state.toasts).toEqual([]);
    });

    it("transforms all 320 targets without evicting snapshots while plugin hooks hold five chunks", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        const snapshots = new Map<string, string>();
        const evicted: string[] = [];
        const expired: string[] = [];
        let nextSnapshot = 0;
        let releaseHooks!: () => void;
        const held = new Promise<void>((resolve) => (releaseHooks = resolve));
        const hook = vi.fn(async (text: string) => {
            await held;
            return `${text}+plugin`;
        });
        state.hooks.editdisplay.add(hook);
        state.handler = (path, body) => {
            if (path === "/api/transform") {
                const snapshotId = `snapshot-${++nextSnapshot}`;
                snapshots.set(snapshotId, body.clientId);
                const own = [...snapshots].filter(([, clientId]) => clientId === body.clientId);
                if (own.length > 4) {
                    snapshots.delete(own[0][0]);
                    evicted.push(own[0][0]);
                }
                return {
                    body: {
                        results: [],
                        snapshotId,
                        pending: body.targets.map((target: any) => ({ id: target.id, text: `pre(${target.source})` })),
                    },
                };
            }
            if (snapshots.get(body.snapshotId) !== body.clientId) {
                expired.push(body.snapshotId);
                return { status: 409, body: { error: "SnapshotExpired" } };
            }
            snapshots.delete(body.snapshotId);
            return defaultHandler(path, body);
        };
        const callers = Array.from({ length: 320 }, (_, i) =>
            settledFlag(serverProcessScript(char(ref.chaId), `row${i}`, "editdisplay", 0, {}, captured, "message")),
        );
        await flush();
        try {
            const admitted = transformPosts().length;
            expect(admitted).toBeGreaterThan(0);
            expect(admitted).toBeLessThanOrEqual(4);
            expect(hook).toHaveBeenCalledTimes(admitted * 64);
            expect(continuePosts()).toHaveLength(0);
            expect(callers.every((caller) => !caller.done)).toBe(true);
        } finally {
            releaseHooks();
            await flush();
        }
        expect(transformPosts().map((call) => call.body.targets.length)).toEqual([64, 64, 64, 64, 64]);
        expect(continuePosts()).toHaveLength(5);
        expect(hook).toHaveBeenCalledTimes(320);
        expect(callers).toEqual(
            Array.from({ length: 320 }, (_, i) => ({
                done: true,
                value: { data: `post(pre(row${i})+plugin)`, emoChanged: false },
            })),
        );
        expect(evicted).toEqual([]);
        expect(expired).toEqual([]);
        expect(snapshots.size).toBe(0);
        expect(state.toasts).toEqual([]);
    });

    it("sends a bounded handler-set id that changes with the ordered hook list", async () => {
        const ref = newChat();
        const ids: string[] = [];
        const send = async () => {
            const call = serverProcessScript(
                char(ref.chaId),
                "h",
                "editdisplay",
                0,
                {},
                captureTransform(0)!,
                "message",
            );
            await flush();
            await call;
            ids.push(transformPosts().at(-1)!.body.handlers);
        };
        const first = (text: string) => text + "1";
        const second = (text: string) => text + "2";
        state.hooks.editdisplay.add(first);
        await send();
        await send();
        state.hooks.editdisplay.add(second);
        await send();
        state.hooks.editdisplay.delete(first);
        state.hooks.editdisplay.add(first);
        await send();
        for (let i = 0; i < 100; i++) {
            state.hooks.editdisplay.add((text: string) => text + i);
        }
        await send();
        expect(ids[0]).toMatch(/^[0-9a-f-]{36}:editdisplay:\d+$/);
        expect(ids[1]).toBe(ids[0]);
        expect(new Set([ids[0], ids[2], ids[3], ids[4]]).size).toBe(4);
        expect(Math.max(...ids.map((id) => id.length))).toBeLessThanOrEqual(256);
    });

    it("runs each pending text's handlers in order with the captured plugin context, then sends the second call", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        state.hooks.editdisplay.add((text) => `${text}+1`);
        state.hooks.editdisplay.add(async (text) => `${text}+2`);
        state.hooks.editdisplay.add(() => undefined);
        const call = serverProcessScript(char(ref.chaId), "S", "editdisplay", 0, {}, captured, "message");
        await flush();
        expect(await call).toEqual({ data: "post(pre(S)+1+2)", emoChanged: false });
        expect(continuePosts()).toHaveLength(1);
        expect(continuePosts()[0].body).toEqual({
            clientId: "client-1",
            snapshotId: "snap-1",
            texts: [{ id: transformPosts()[0].body.targets[0].id, text: "pre(S)+1+2" }],
        });
        // The continuation is read-only: the captured context with the transform purpose.
        const context = { ...captured.pluginContext, purpose: "transform" };
        expect(state.hookContexts).toEqual([context, context, context]);
    });

    it("keeps a handler result that is the word `expired`, and fails only the target whose handler threw", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        state.hooks.editdisplay.add((text) => {
            if (text === "pre(throw)") {
                throw new Error("hook failed");
            }
            return text === "pre(word)" ? "expired" : text;
        });
        const word = serverProcessScript(char(ref.chaId), "word", "editdisplay", 0, {}, captured, "message");
        const thrown = serverProcessScript(char(ref.chaId), "throw", "editdisplay", 0, {}, captured, "message");
        await flush();
        expect((await word).data).toBe("post(expired)");
        expect((await thrown).data).toBe("throw");
        const texts = continuePosts()[0].body.texts;
        expect(texts.map((t: any) => ("error" in t ? `error:${t.error}` : t.text))).toEqual([
            "expired",
            "error:hook failed",
        ]);
        expect(state.toasts).toEqual(["Render failed: hook failed"]);
    });

    it("answers a phase-1 result at once while another target's handler is still running", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        let release: (text: string) => void = () => {};
        state.hooks.editdisplay.add((text) => new Promise<string>((resolve) => (release = () => resolve(text))));
        state.handler = (path, body) =>
            path === "/api/transform"
                ? {
                      body: {
                          results: [ok(body.targets[0].id, "cached", { cached: true })],
                          snapshotId: "snap-1",
                          pending: [{ id: body.targets[1].id, text: "pre" }],
                      },
                  }
                : defaultHandler(path, body);
        const cached = settledFlag(
            serverProcessScript(char(ref.chaId), "c", "editdisplay", 0, {}, captured, "message"),
        );
        const pending = settledFlag(
            serverProcessScript(char(ref.chaId), "p", "editdisplay", 0, {}, captured, "message"),
        );
        await flush();
        expect(cached).toEqual({ done: true, value: { data: "cached", emoChanged: false } });
        expect(pending.done).toBe(false);
        release("pre");
        await vi.advanceTimersByTimeAsync(0);
        expect(pending).toEqual({ done: true, value: { data: "post(pre)", emoChanged: false } });
    });

    it("fails a hung handler's target at the handler deadline, sends the healthy text, and starts no later handler", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        let releaseHung: (text: string) => void = () => {};
        const laterCalls: string[] = [];
        state.hooks.editdisplay.add((text) =>
            text === "pre(hung)" ? new Promise<string>((resolve) => (releaseHung = resolve)) : text,
        );
        state.hooks.editdisplay.add((text) => {
            laterCalls.push(text);
            return `${text}!`;
        });
        const hung = settledFlag(
            serverProcessScript(char(ref.chaId), "hung", "editdisplay", 0, {}, captured, "message"),
        );
        const healthy = settledFlag(
            serverProcessScript(char(ref.chaId), "ok", "editdisplay", 0, {}, captured, "message"),
        );
        await flush();
        expect(continuePosts()).toHaveLength(0);
        // The handlers end 23 s after the chunk began (28 s, less the 5 s kept for the second call).
        await vi.advanceTimersByTimeAsync(22_900);
        expect(continuePosts()).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(200);
        expect(continuePosts()).toHaveLength(1);
        expect(continuePosts()[0].body.texts.map((t: any) => ("error" in t ? `error:${t.error}` : t.text))).toEqual([
            "error:A plugin handler took too long",
            "pre(ok)!",
        ]);
        expect(hung).toEqual({ done: true, value: { data: "hung", emoChanged: false } });
        expect(healthy).toEqual({ done: true, value: { data: "post(pre(ok)!)", emoChanged: false } });
        releaseHung("late");
        await vi.advanceTimersByTimeAsync(0);
        expect(laterCalls).toEqual(["pre(ok)"]);
        expect(state.toasts).toEqual(["Render failed: A plugin handler took too long"]);
    });

    it("runs no handler when the first call answers after the handler deadline, and releases its snapshot", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        let hookCalls = 0;
        state.hooks.editdisplay.add((text) => {
            hookCalls += 1;
            return text;
        });
        state.handler = (path, body) =>
            path !== "/api/transform"
                ? { body: { results: [] } }
                : new Promise((resolve) =>
                      setTimeout(
                          () =>
                              resolve({
                                  body: {
                                      results: [ok(body.targets[0].id, "cached", { cached: true })],
                                      snapshotId: "snap-1",
                                      pending: [{ id: body.targets[1].id, text: "pre" }],
                                  },
                              }),
                          24_000,
                      ),
                  );
        const cached = serverProcessScript(char(ref.chaId), "c", "editdisplay", 0, {}, captured, "message");
        const pending = serverProcessScript(char(ref.chaId), "p", "editdisplay", 0, {}, captured, "message");
        await flush();
        await vi.advanceTimersByTimeAsync(24_100);
        expect((await cached).data).toBe("cached");
        expect((await pending).data).toBe("p");
        expect(hookCalls).toBe(0);
        expect(continuePosts().map((call) => call.body)).toEqual([
            {
                clientId: "client-1",
                snapshotId: "snap-1",
                texts: [{ id: transformPosts()[0].body.targets[1].id, cancelled: true }],
            },
        ]);
        expect(state.toasts).toEqual(["Render failed: The render took too long"]);
    });

    it("settles every caller within the chunk's 28 s when the request never answers (authentication or body stalled)", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        state.handler = (_path, _body, signal) =>
            new Promise((_resolve, reject) => {
                signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
            });
        const calls = ["a", "b"].map((text) =>
            settledFlag(serverProcessScript(char(ref.chaId), text, "editdisplay", 0, {}, captured, "message")),
        );
        await flush();
        await vi.advanceTimersByTimeAsync(27_900);
        expect(calls.map((c) => c.done)).toEqual([false, false]);
        await vi.advanceTimersByTimeAsync(200);
        expect(calls.map((c) => c.value?.data)).toEqual(["a", "b"]);
        expect(transformPosts()[0].signal.aborted).toBe(true);
        expect(state.toasts).toEqual(["Render failed: The render took too long"]);
    });
});

describe("Re-render (the cache bypass)", () => {
    const send = async (ref: { chaId: string }, captured: CapturedTransform, text = "r") => {
        const call = serverProcessScript(char(ref.chaId), text, "editdisplay", 0, {}, captured, "message");
        await flush();
        await call;
        return transformPosts().at(-1)!.body.targets.at(-1);
    };

    it("bypasses the cache for the first render sent after a Re-render, and only that one", async () => {
        const ref = newChat();
        expect((await send(ref, captureTransform(0)!)).noCache).toBeUndefined();
        rerenderMessage(ref, "m0");
        expect((await send(ref, captureTransform(0)!)).noCache).toBe(true);
        expect((await send(ref, captureTransform(0)!)).noCache).toBeUndefined();
        // Another message of the chat is not affected.
        rerenderMessage(ref, "m1");
        expect((await send(ref, captureTransform(0)!)).noCache).toBeUndefined();
    });

    it("an older render still in flight cannot take a newer Re-render's bypass", async () => {
        const ref = newChat();
        const old = captureTransform(0)!;
        rerenderMessage(ref, "m0");
        const fresh = captureTransform(0)!;
        expect((await send(ref, old, "old")).noCache).toBeUndefined();
        expect((await send(ref, fresh, "new")).noCache).toBe(true);
    });

    it("a locked or unused capture leaves the bypass for the next render that is sent", async () => {
        const ref = newChat();
        rerenderMessage(ref, "m0");
        captureTransform(0);
        state.locked.add(`${key(ref)}/m0`);
        const locked = captureTransform(0)!;
        await serverProcessScript(char(ref.chaId), "x", "editdisplay", 0, {}, locked, "message");
        expect(state.calls).toHaveLength(0);
        state.locked.clear();
        expect((await send(ref, captureTransform(0)!)).noCache).toBe(true);
    });

    it("every stage of the render that took the bypass skips the cache too", async () => {
        const ref = newChat();
        rerenderMessage(ref, "m0");
        const captured = captureTransform(0)!;
        const pretranslate = serverProcessScript(char(ref.chaId), "one", "editdisplay", 0, {}, captured, "message");
        const translation = serverProcessScript(char(ref.chaId), "two", "editdisplay", 0, {}, captured, "translation");
        await flush();
        await Promise.all([pretranslate, translation]);
        expect(transformPosts()[0].body.targets.map((t: any) => t.noCache)).toEqual([true, true]);
        expect(captured.noCache).toBe(true);
    });
});

describe("confirmed display results", () => {
    const full =
        (text: string, resultKey = text): Handler =>
        (_path, body) => ({
            body: { results: body.targets.map((target: any) => ok(target.id, text, { key: resultKey })) },
        });
    const same: Handler = (_path, body) => ({
        body: { results: [], same: body.targets.map((target: any) => ({ id: target.id, key: target.knownKey })) },
    });
    const send = (ref: { chaId: string }, captured = captureTransform(0)!, source = "raw", signal?: AbortSignal) =>
        serverProcessScript(char(ref.chaId, "simple"), source, "editdisplay", 0, {}, captured, "message", signal);
    async function complete(ref: { chaId: string }, source = "raw") {
        const pending = send(ref, captureTransform(0)!, source);
        await flush();
        return pending;
    }
    async function warm(ref: { chaId: string }, source = "raw") {
        state.handler = full("confirmed", "original-key");
        await complete(ref, source);
    }
    const lastTarget = () => transformPosts().at(-1)!.body.targets[0];
    const needsSource = (id: string) => ({ body: { results: [], needSource: [{ id }] } });

    it.each(["message", "background"] as const)(
        "sends a warm %s source in full after clearing the tab cache",
        async (kind) => {
            const ref = newChat();
            const source = "준비된 🙂 source";
            const index = kind === "message" ? 0 : -1;
            const render = async (expected = "confirmed") => {
                const result = serverProcessScript(
                    char(ref.chaId, "simple"),
                    source,
                    "editdisplay",
                    index,
                    {},
                    captureTransform(index)!,
                    kind,
                );
                await flush();
                expect((await result).data).toBe(expected);
                return lastTarget();
            };
            state.handler = full("confirmed", "result");
            expect((await render()).source).toBe(source);
            state.handler = same;
            const probe = await render();
            expect(probe).toMatchObject({
                knownKey: "result",
                sourceDigest: createHash("sha256").update(source, "utf8").digest("hex"),
            });
            expect(probe).not.toHaveProperty("source");

            transformResults.clearTransformResults();
            state.handler = full("updated", "replacement");
            const fresh = await render("updated");
            expect(fresh.source).toBe(source);
            expect(fresh).not.toHaveProperty("knownKey");
            expect(fresh).not.toHaveProperty("sourceDigest");
        },
    );

    it.each(["same", "needSource"] as const)(
        "confirms a non-simple background after A -> B -> A with a UTF-8 digest and handles %s",
        async (response) => {
            const a = newChat();
            const source = "<div>준비된 배경 🙂</div>\n";
            const knownKey = "a".repeat(64);
            const background = () =>
                serverProcessScript(
                    char(state.current!.chaId),
                    source,
                    "editdisplay",
                    -1,
                    {},
                    captureTransform(-1)!,
                    "background",
                );
            state.handler = full("first A", knownKey);
            const first = background();
            await flush();
            expect(await first).toEqual({ data: "first A", emoChanged: false });
            expect(lastTarget()).toMatchObject({ kind: "background", source });
            expect(lastTarget()).not.toHaveProperty("knownKey");
            expect(get(CharEmotion)).toEqual({});

            newChat();
            state.handler = full("B", "b".repeat(64));
            const other = background();
            await flush();
            expect(await other).toEqual({ data: "B", emoChanged: false });

            state.current = a;
            const held = deferred<Reply>();
            state.handler = () => held.promise;
            const answer = settledFlag(background());
            await flush();
            const probe = lastTarget();
            expect(probe).toEqual({
                id: expect.any(String),
                kind: "background",
                sourceId: a.chaId,
                chatIndex: -1,
                cbsConditions: {},
                knownKey,
                sourceDigest: createHash("sha256").update(source, "utf8").digest("hex"),
            });
            expect(answer.done).toBe(false);
            expect(get(CharEmotion)).toEqual({});
            const emotional: Handler = (_path, body) => ({
                body: {
                    results: body.targets.map((target: any) =>
                        ok(target.id, "fresh A", { key: knownKey, emotions: [{ name: "happy", image: "happy.png" }] }),
                    ),
                },
            });
            state.handler = emotional;
            held.resolve(
                response === "same"
                    ? { body: { results: [], same: [{ id: probe.id, key: knownKey }] } }
                    : needsSource(probe.id),
            );
            await flush();
            expect(continuePosts()).toEqual([]);
            expect(transformPosts()).toHaveLength(response === "same" ? 3 : 4);
            if (response === "same") {
                expect(answer.value).toEqual({ data: "first A", emoChanged: false });
                expect(get(CharEmotion)).toEqual({});
            } else {
                const { sourceDigest: _digest, ...original } = probe;
                expect(lastTarget()).toEqual({ ...original, source });
                expect(answer.value).toEqual({ data: "fresh A", emoChanged: true });
                const emotions = () => get(CharEmotion)[a.chaId]?.map(([name, image]) => [name, image]);
                expect(emotions()).toEqual([["happy", "happy.png"]]);
                // Zero emotions did not consume the key's effects; a later full answer applies them only once.
                const repeated = background();
                await flush();
                expect(await repeated).toEqual({ data: "fresh A", emoChanged: false });
                expect(emotions()).toEqual([["happy", "happy.png"]]);
                resetTransformEffects();
                const afterReset = background();
                await flush();
                expect(await afterReset).toEqual({ data: "fresh A", emoChanged: true });
                expect(emotions()).toEqual([
                    ["happy", "happy.png"],
                    ["happy", "happy.png"],
                ]);
            }
            expect(state.toasts).toEqual([]);
        },
    );

    it("sends a warm message's UTF-8 digest and uploads its source once on needSource using the original capture", async () => {
        const ref = newChat(150);
        const transcript = state.chats.get(key(ref))!.message;
        state.windowStarts.set(key(ref), 120);
        state.chats.get(key(ref))!.message = transcript.slice(120);
        const source = "준비된 🙂\n<prepared source>";
        await warm(ref, source);
        const held = deferred<Reply>();
        state.handler = () => held.promise;
        const answer = settledFlag(send(ref, captureTransform(0)!, source));
        await flush();
        const probe = lastTarget();
        expect(probe).toMatchObject({ messageId: "m120", chatIndex: 120 });
        expect(probe.sourceDigest).toBe(createHash("sha256").update(source, "utf8").digest("hex"));
        expect(probe).not.toHaveProperty("source");
        state.windowStarts.set(key(ref), 90);
        state.chats.get(key(ref))!.message = transcript.slice(90);
        state.handler = full("rendered", "replacement-key");
        held.resolve(needsSource(probe.id));
        await flush();
        expect(transformPosts()).toHaveLength(3);
        const { sourceDigest: _digest, ...original } = probe;
        expect(transformPosts()[2].body.targets).toEqual([{ ...original, source }]);
        expect(continuePosts()).toEqual([]);
        expect(answer.value).toEqual({ data: "rendered", emoChanged: false });
    });

    it.each(["Re-render", "tab cache reset", "last caller leaves"] as const)(
        "settles needSource quietly with the original text after %s without resending",
        async (withdrawal) => {
            const ref = newChat();
            await warm(ref);
            const held = deferred<Reply>();
            state.handler = () => held.promise;
            const controller = new AbortController();
            const answer = settledFlag(send(ref, captureTransform(0)!, "raw", controller.signal));
            await flush();
            expect(lastTarget()).toHaveProperty("sourceDigest");
            if (withdrawal === "Re-render") rerenderMessage(ref, "m0");
            else if (withdrawal === "tab cache reset") resetTransformEffects();
            else controller.abort();
            held.resolve(needsSource(lastTarget().id));
            await flush();
            expect(state.calls).toHaveLength(2);
            expect(answer.value).toEqual({ data: "raw", emoChanged: false });
            expect(state.toasts).toEqual([]);
        },
    );

    it("resends needSource before a sibling's handler completes and survives that sibling's failed continuation", async () => {
        const ref = newChat();
        const hook = deferred<string>();
        state.hooks.editdisplay.add(() => hook.promise);
        await warm(ref);
        const source = deferred<Reply>();
        state.handler = (path, body) => {
            if (path === "/api/transform/continue")
                return body.texts.every((text: any) => text.cancelled)
                    ? { body: { results: [] } }
                    : { status: 503, body: { error: "Sibling continuation failed" } };
            if (body.targets.length === 1) return source.promise;
            return {
                body: {
                    ...needsSource(body.targets[0].id).body,
                    snapshotId: "sibling",
                    pending: [{ id: body.targets[1].id, text: "pre(sibling)" }],
                },
            };
        };
        const answer = settledFlag(send(ref));
        const sibling = send(ref, captureTransform(1)!, "sibling");
        await flush();
        expect(transformPosts()).toHaveLength(3);
        const [probe, pending] = transformPosts()[1].body.targets;
        expect(continuePosts()).toEqual([]);
        hook.resolve("pre(sibling)+plugin");
        await sibling;
        expect(continuePosts()[0].body.texts).toEqual([{ id: pending.id, text: "pre(sibling)+plugin" }]);
        expect(answer.done).toBe(false);
        source.resolve({ body: { results: [ok(probe.id, "rendered(raw)")] } });
        await flush();
        expect(answer.value).toEqual({ data: "rendered(raw)", emoChanged: false });
    });

    it("confirms the same absolute message coordinates after an older page and full hydration", async () => {
        const ref = newChat(150);
        const transcript = state.chats.get(key(ref))!.message;
        const replies: { results: ReturnType<typeof ok>[]; same: { id: string; key: string }[] }[] = [];
        state.handler = (_path, body) => {
            const reply: (typeof replies)[number] = { results: [], same: [] };
            for (const target of body.targets) {
                // A warm row sends only its digest; its knownKey (`key:<source>`) still names the source.
                const resultKey = target.source === undefined ? target.knownKey : `key:${target.source}`;
                if (target.knownKey === resultKey) reply.same.push({ id: target.id, key: resultKey });
                else reply.results.push(ok(target.id, `display(${target.source})`, { key: resultKey }));
            }
            replies.push(reply);
            return { body: reply };
        };
        for (const start of [120, 90, 0]) {
            state.windowStarts.set(key(ref), start);
            state.chats.get(key(ref))!.message = transcript.slice(start);
            const calls = Array.from({ length: 30 }, (_, i) => {
                const local = 120 + i - start;
                return serverProcessScript(
                    char(ref.chaId, "simple"),
                    `row ${120 + i}`,
                    "editdisplay",
                    local,
                    {},
                    captureTransform(local)!,
                    "message",
                );
            });
            const greeting = serverProcessScript(
                char(ref.chaId, "simple"),
                "greeting",
                "editdisplay",
                -1,
                {},
                captureTransform(-1)!,
                "message",
            );
            await flush();
            expect((await Promise.all(calls)).map((answer) => answer.data)).toEqual(
                Array.from({ length: 30 }, (_, i) => `display(row ${120 + i})`),
            );
            expect((await greeting).data).toBe("display(greeting)");
            const targets = transformPosts().at(-1)!.body.targets;
            expect(targets.slice(0, 30)).toMatchObject(
                Array.from({ length: 30 }, (_, i) => ({
                    kind: "message",
                    messageId: `m${120 + i}`,
                    chatIndex: 120 + i,
                })),
            );
            expect(targets[30].chatIndex).toBe(-1);
            if (start === 120) {
                expect(replies[0].results).toHaveLength(31);
                expect(replies[0].same).toEqual([]);
            } else {
                const keys = replies[0].results.map((result) => result.key);
                expect(targets.map((target: any) => target.knownKey)).toEqual(keys);
                expect(replies.at(-1)).toEqual({
                    results: [],
                    same: targets.map((target: any, i: number) => ({
                        id: target.id,
                        key: keys[i],
                    })),
                });
            }
        }
        // A row's captured pair remains valid after its old local offset starts pointing at another row.
        const captured = captureTransform(29, { chatRef: ref, message: { messageId: "m149", chatIndex: 149 } })!;
        const answer = serverProcessScript(
            char(ref.chaId, "simple"),
            "row 149",
            "editdisplay",
            29,
            {},
            captured,
            "message",
        );
        await flush();
        expect((await answer).data).toBe("display(row 149)");
        expect(lastTarget()).toMatchObject({ messageId: "m149", chatIndex: 149, knownKey: "key:row 149" });
        expect(replies.at(-1)).toEqual({ results: [], same: [{ id: lastTarget().id, key: "key:row 149" }] });
    });

    it.each(["viewport", "browser language"] as const)(
        "sends knownKey after a %s change but waits before displaying the retained text",
        async (change) => {
            const ref = newChat();
            vi.spyOn(window, "innerWidth", "get").mockReturnValue(800);
            const height = vi.spyOn(window, "innerHeight", "get").mockReturnValue(600);
            const language = vi.spyOn(navigator, "language", "get").mockReturnValue("en");
            state.handler = full("confirmed", "original-key");
            await complete(ref);
            if (change === "viewport") height.mockReturnValue(900);
            else language.mockReturnValue("ko");
            let release!: () => void;
            const gate = new Promise<void>((resolve) => (release = resolve));
            state.handler = async (path, body) => {
                await gate;
                return same(path, body);
            };
            const captured = captureTransform(0)!;
            captured.onProvisional = vi.fn();
            const pending = settledFlag(send(ref, captured));
            await flush();
            expect(lastTarget().knownKey).toBe("original-key");
            expect(transformPosts().at(-1)!.body.client).toEqual({
                viewport: { width: 800, height: change === "viewport" ? 900 : 600 },
                browserLanguage: change === "browser language" ? "ko" : "en",
            });
            expect(pending.done).toBe(false);
            expect(captured.onProvisional).not.toHaveBeenCalled();
            release();
            await vi.advanceTimersByTimeAsync(0);
            expect(pending.value?.data).toBe("confirmed");
            const next = captureTransform(0)!;
            next.onProvisional = vi.fn();
            const provisional = settledFlag(send(ref, next));
            await vi.advanceTimersByTimeAsync(0);
            expect(provisional.value?.data).toBe("confirmed");
            await flush();
            expect(next.onProvisional).toHaveBeenCalledWith({ replaced: false, mixed: false });
        },
    );

    it("hands a correction to the next render only in the environment of its request", async () => {
        const ref = newChat();
        const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(800);
        const language = vi.spyOn(navigator, "language", "get").mockReturnValue("en");
        state.handler = full("confirmed", "original-key");
        await complete(ref);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        state.handler = async (path, body) => {
            await gate;
            return full("correction", "corrected-key")(path, body);
        };
        const captured = captureTransform(0)!;
        const onProvisional = vi.fn();
        captured.onProvisional = onProvisional;
        expect((await send(ref, captured)).data).toBe("confirmed");
        await flush();
        // The response arrives after resize; its handoff still belongs to the sent width, 800.
        width.mockReturnValue(900);
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(onProvisional).toHaveBeenCalledWith({ replaced: true, mixed: false, outcome: expect.any(Object) });
        const outcome = onProvisional.mock.calls[0][0].outcome;
        for (const environment of ["same", "viewport", "browser language"]) {
            width.mockReturnValue(environment === "viewport" ? 900 : 800);
            language.mockReturnValue(environment === "browser language" ? "ko" : "en");
            const next = captureTransform(0)!;
            next.onProvisional = vi.fn();
            next.provisionalOutcome = outcome;
            const before = transformPosts().length;
            state.handler = full("fresh", "fresh-key");
            const pending = settledFlag(send(ref, next));
            await vi.advanceTimersByTimeAsync(0);
            expect(pending.done).toBe(environment === "same");
            await flush();
            expect(transformPosts()).toHaveLength(before + (environment === "same" ? 0 : 1));
            expect(pending.value?.data).toBe(environment === "same" ? "correction" : "fresh");
        }
    });

    it("Re-render discards the message's source variants, bypasses both caches, and retains the new answer", async () => {
        const ref = newChat();
        state.handler = full("confirmed", "original-key");
        await complete(ref);
        await complete(ref, "earlier edit");
        state.handler = same;
        expect((await complete(ref)).data).toBe("confirmed");
        expect(lastTarget().knownKey).toBe("original-key");

        rerenderMessage(ref, "m0");
        state.handler = full("rerendered", "replacement-key");
        const replaced = settledFlag(send(ref));
        expect(replaced.done).toBe(false);
        await flush();
        expect(lastTarget()).toMatchObject({ noCache: true });
        expect(lastTarget().knownKey).toBeUndefined();
        expect(replaced.value?.data).toBe("rerendered");

        state.handler = same;
        expect((await complete(ref)).data).toBe("rerendered");
        expect(lastTarget().knownKey).toBe("replacement-key");
        expect(lastTarget().noCache).toBeUndefined();
        state.handler = full("other edit");
        await complete(ref, "earlier edit");
        expect(lastTarget().knownKey).toBeUndefined();
    });

    const fences = ["Re-render", "GUI reset", "epoch change", "live restore"] as const;
    for (const fence of fences) {
        it.each(["same", "full"] as const)(`ignores a late %s answer after ${fence}`, async (answer) => {
            const ref = newChat();
            state.handler = full("confirmed", "original-key");
            await complete(ref);
            // Setting the already loaded epoch must keep a remount's confirmed text.
            setResourceEpoch("epoch-1");
            let release!: () => void;
            const held = new Promise<void>((resolve) => (release = resolve));
            state.handler = async (path, body) => {
                await held;
                return (answer === "same" ? same : full("obsolete", "obsolete-key"))(path, body);
            };
            const captured = captureTransform(0)!;
            captured.onProvisional = vi.fn();
            const provisional = settledFlag(send(ref, captured));
            await vi.advanceTimersByTimeAsync(0);
            expect(provisional).toEqual({ done: true, value: { data: "confirmed", emoChanged: false } });
            await flush();
            expect(lastTarget().knownKey).toBe("original-key");

            if (fence === "Re-render") rerenderMessage(ref, "m0");
            else if (fence === "GUI reset") resetTransformEffects();
            else if (fence === "epoch change") setResourceEpoch("epoch-2");
            else {
                epochMismatch("restored-epoch");
                expect(state.epochs).toEqual(["restored-epoch"]);
            }
            release();
            await vi.advanceTimersByTimeAsync(0);
            expect(captured.onProvisional).not.toHaveBeenCalled();

            // A GUI reset keeps the confirmed entry; the other fences drop it.
            state.handler = full("fresh", "fresh-key");
            await complete(ref);
            expect(lastTarget().knownKey).toBe(fence === "GUI reset" ? "original-key" : undefined);
            expect(lastTarget().noCache).toBe(fence === "Re-render" ? true : undefined);
            state.handler = same;
            expect((await complete(ref)).data).toBe("fresh");
            expect(lastTarget().knownKey).toBe("fresh-key");
        });
    }

    it("waits for a full answer's emotions after a simple render and applies them once per key", async () => {
        const ref = newChat();
        const emotional: Handler = (_path, body) => ({
            body: {
                results: body.targets.map((target: any) =>
                    ok(target.id, "confirmed", {
                        key: "emotional-key",
                        emotions: [{ name: "happy", image: "happy.png" }],
                    }),
                ),
            },
        });
        state.handler = emotional;
        await complete(ref);
        expect(get(CharEmotion)).toEqual({});

        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        state.handler = async (path, body) => {
            await held;
            return emotional(path, body);
        };
        const captured = captureTransform(0)!;
        captured.onProvisional = vi.fn();
        const provisional = settledFlag(
            serverProcessScript(char(ref.chaId), "raw", "editdisplay", 0, {}, captured, "message"),
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(provisional).toEqual({ done: true, value: { data: "confirmed", emoChanged: false } });
        await flush();
        expect(lastTarget().knownKey).toBeUndefined();
        expect(get(CharEmotion)).toEqual({});
        release();
        await vi.advanceTimersByTimeAsync(0);
        const emotions = () => get(CharEmotion)[ref.chaId]?.map(([name, image]) => [name, image]);
        expect(emotions()).toEqual([["happy", "happy.png"]]);

        // Both a textless confirmation and a repeated full result leave the effects alone.
        for (const handler of [same, emotional]) {
            state.handler = handler;
            const pending = serverProcessScript(
                char(ref.chaId),
                "raw",
                "editdisplay",
                0,
                {},
                captureTransform(0)!,
                "message",
            );
            await flush();
            expect(lastTarget().knownKey).toBe("emotional-key");
            expect(await pending).toEqual({ data: "confirmed", emoChanged: false });
            expect(emotions()).toEqual([["happy", "happy.png"]]);
        }
    });
});

describe("emotion effects", () => {
    const emotional =
        (name: string, resultKey: string): Handler =>
        (_path, body) => ({
            body: {
                // A warm target sends only its digest; the emotions under test do not depend on the text.
                results: body.targets.map((t: any) =>
                    ok(t.id, t.source ?? "cached", { emotions: [{ name, image: `${name}.png` }], key: resultKey }),
                ),
            },
        });

    it("applies a result's emotions once per key, as the tab's process cache does, and again after a reset", async () => {
        const ref = newChat();
        state.handler = emotional("happy", "key-emo-1");
        const run = async () => {
            const call = serverProcessScript(
                char(ref.chaId),
                "e",
                "editprocess",
                0,
                {},
                captureTransform(0)!,
                "message",
            );
            await flush();
            return call;
        };
        expect((await run()).emoChanged).toBe(true);
        expect((get(CharEmotion) as any)[ref.chaId].map((e: any) => e.slice(0, 2))).toEqual([["happy", "happy.png"]]);
        expect((await run()).emoChanged).toBe(false);
        expect((get(CharEmotion) as any)[ref.chaId]).toHaveLength(1);
        resetTransformEffects();
        expect((await run()).emoChanged).toBe(true);
        expect((get(CharEmotion) as any)[ref.chaId]).toHaveLength(2);
    });

    it("keeps at most five emotions per character", async () => {
        const ref = newChat();
        for (let i = 0; i < 7; i++) {
            state.handler = emotional(`e${i}`, `key-trim-${i}`);
            const call = serverProcessScript(
                char(ref.chaId),
                `t${i}`,
                "editprocess",
                0,
                {},
                captureTransform(0)!,
                "message",
            );
            await flush();
            await call;
        }
        expect((get(CharEmotion) as any)[ref.chaId].map((e: any) => e[0])).toEqual(["e2", "e3", "e4", "e5", "e6"]);
    });

    it("applies none for a simple character argument", async () => {
        const ref = newChat();
        state.handler = emotional("sad", "key-simple");
        const call = serverProcessScript(
            char(ref.chaId, "simple"),
            "s",
            "editdisplay",
            0,
            {},
            captureTransform(0)!,
            "message",
        );
        await flush();
        expect((await call).emoChanged).toBe(false);
        expect(get(CharEmotion)).toEqual({});
    });

    it("applies none from an answer older than a Re-render of its message", async () => {
        const ref = newChat();
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => (release = resolve));
        const base = emotional("old", "key-old");
        state.handler = async (path, body) => {
            await gate;
            return base(path, body);
        };
        const old = serverProcessScript(char(ref.chaId), "o", "editdisplay", 0, {}, captureTransform(0)!, "message");
        await flush();
        rerenderMessage(ref, "m0");
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(await old).toEqual({ data: "o", emoChanged: false });
        expect(get(CharEmotion)).toEqual({});
    });
});

// A restore during a send: a transform the server refuses with a 412 EpochMismatch answers its
// targets raw and shows no failure toast, on either call and across a batch's chunks, since the
// terminal restore notice tells the user. Any other failure still toasts.
describe("a request a restore refused (412 EpochMismatch)", () => {
    const refused: Reply = { status: 412, body: { error: "EpochMismatch", epoch: "epoch-2" } };

    it("answers every target raw on the first call, across the batch's chunks, with no toast", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        state.handler = () => refused;
        const calls = Array.from({ length: 65 }, (_, i) =>
            serverProcessScript(char(ref.chaId), `r${i}`, "editdisplay", 0, {}, captured, "message"),
        );
        await flush();
        const answers = await Promise.all(calls);
        expect(answers).toEqual(Array.from({ length: 65 }, (_, i) => ({ data: `r${i}`, emoChanged: false })));
        expect(transformPosts()).toHaveLength(2);
        expect(state.epochs).toEqual(["epoch-2", "epoch-2"]);
        expect(state.toasts).toEqual([]);
    });

    it("answers raw with no toast when the second call (after the plugin handlers) is refused", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        state.hooks.editdisplay.add((text) => `${text}+h`);
        state.handler = (path, body) => (path === "/api/transform/continue" ? refused : defaultHandler(path, body));
        const a = serverProcessScript(char(ref.chaId), "A", "editdisplay", 0, {}, captured, "message");
        const b = serverProcessScript(char(ref.chaId), "B", "editdisplay", 2, {}, captured, "text");
        await flush();
        expect(await a).toEqual({ data: "A", emoChanged: false });
        expect(await b).toEqual({ data: "B", emoChanged: false });
        expect(continuePosts()).toHaveLength(1);
        expect(state.epochs).toEqual(["epoch-2"]);
        expect(state.toasts).toEqual([]);
    });

    it("still toasts an ordinary failure of another batch sent alongside a refused one", async () => {
        const ref = newChat();
        const captured = captureTransform(0)!;
        state.handler = (_path, body) =>
            body.mode === "editdisplay" ? refused : { status: 500, body: { error: "Boom" } };
        const refusedCall = serverProcessScript(char(ref.chaId), "D", "editdisplay", 0, {}, captured, "message");
        const failedCall = serverProcessScript(char(ref.chaId), "P", "editprocess", 0, {}, captured, "message");
        await flush();
        expect((await refusedCall).data).toBe("D");
        expect((await failedCall).data).toBe("P");
        expect(transformPosts()).toHaveLength(2);
        expect(state.toasts).toEqual(["Render failed: Boom"]);
    });

    it("still toasts a later ordinary failure once a refused batch is done", async () => {
        const ref = newChat();
        state.handler = () => refused;
        const first = serverProcessScript(char(ref.chaId), "X", "editdisplay", 0, {}, captureTransform(0)!, "message");
        await flush();
        expect((await first).data).toBe("X");
        state.handler = () => ({ status: 503, body: { error: "Unavailable" } });
        const second = serverProcessScript(char(ref.chaId), "Y", "editdisplay", 0, {}, captureTransform(0)!, "message");
        await flush();
        expect((await second).data).toBe("Y");
        expect(state.toasts).toEqual(["Render failed: Unavailable"]);
    });
});
