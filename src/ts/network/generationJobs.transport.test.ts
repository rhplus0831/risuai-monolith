import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import { type GenerationHooks, NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import { RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import {
    client,
    deferred,
    EPOCH,
    FakeSocket,
    flush,
    microtasks,
    settled,
    setupGenerationJobsTests,
    startFollow,
    storedJobs,
    transport,
    type Client,
    type Transport,
} from "./tests/generationJobsHarness";

// The client transport's saved jobs, HTTP requests and errors, and WebSocket protocol, including
// authentication, handoff tickets, frame filtering, and supersession.

const mocks = await vi.hoisted(async () => {
    const { createGenerationJobsTransportMocks } = await import("./tests/generationJobsTransportMocks");
    return createGenerationJobsTransportMocks(vi);
});
const { stubs } = mocks;

vi.mock("../storage/serverAuth", mocks.serverAuth);
vi.mock("../alert", mocks.alert);
vi.mock("../storage/chatStore.svelte", mocks.chatStore);
vi.mock("../storage/resourceSync.svelte", mocks.resourceSync);
vi.mock("./jobChannel", mocks.jobChannel);
vi.mock("../diagnostics/collector", mocks.collector);
vi.mock("../diagnostics/trafficMeter", mocks.trafficMeter);

setupGenerationJobsTests(stubs);

const json = (status: number, body: unknown) => Response.json(body, { status });

describe("handoff transport", () => {
    it("posts a manual handoff for the named job with this tab, the chosen target and the loaded epoch", async () => {
        stubs.fetch.mockResolvedValue(Response.json({ offered: true }));
        expect(await transport.requestGenerationHandoff("job/one", "chosen-worker")).toBe("offered");
        expect(stubs.fetch).toHaveBeenCalledTimes(1);
        const [path, request] = stubs.fetch.mock.calls[0];
        expect(path).toBe("/api/generations/job%2Fone/handoff");
        expect(request?.method).toBe("POST");
        expect(new Headers(request?.headers).get(RESOURCE_EPOCH_HEADER)).toBe(EPOCH);
        expect(JSON.parse(String(request?.body))).toEqual({
            clientId: transport.generationClientId(),
            target: "chosen-worker",
        });
    });

    it("posts a takeover with this client, treats 409 and 404 as unavailable, and preserves handedOff on reads", async () => {
        const jobId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
        stubs.fetch.mockResolvedValueOnce(json(200, { ticket: "one-use / ticket" }));
        expect(await transport.takeoverGenerationJob(jobId)).toBe("one-use / ticket");
        const [path, request] = stubs.fetch.mock.calls.at(-1)!;
        expect(path).toBe(`/api/generations/${jobId}/takeover`);
        expect(request?.method).toBe("POST");
        expect(JSON.parse(String(request?.body))).toEqual({ clientId: transport.generationClientId() });
        for (const code of [409, 404]) {
            stubs.fetch.mockResolvedValueOnce(json(code, { error: "unavailable" }));
            expect(await transport.takeoverGenerationJob(jobId)).toBeNull();
        }
        stubs.fetch.mockResolvedValueOnce(json(200, { jobId, kind: "send", owned: true, handedOff: true }));
        expect(await transport.readChatGeneration({ chaId: "c", chatId: "k" })).toEqual({
            jobId,
            kind: "send",
            owned: true,
            handedOff: true,
        });
        stubs.fetch.mockResolvedValueOnce(
            json(200, {
                jobId,
                kind: "send",
                characterId: "c",
                chatId: "k",
                state: "running",
                epoch: EPOCH,
                handedOff: true,
            }),
        );
        expect(await transport.readGenerationJob(jobId)).toMatchObject({ jobId, handedOff: true });
        expect(FakeSocket.instances).toHaveLength(0);
    });

    it("reads an idle chat slot from 200 null and from an older server's 404", async () => {
        const ref = { chaId: "c", chatId: "k" };
        stubs.fetch.mockResolvedValueOnce(json(200, null));
        expect(await transport.readChatGeneration(ref)).toBeNull();
        stubs.fetch.mockResolvedValueOnce(json(404, { error: "idle" }));
        expect(await transport.readChatGeneration(ref)).toBeNull();
        stubs.fetch.mockResolvedValueOnce(json(200, { error: "idle" }));
        await expect(transport.readChatGeneration(ref)).rejects.toThrow();
    });

    it("attaches with the ticket, keeps queued viewer callbacks restricted after promotion and ignores unknown events", async () => {
        const ref = { chaId: "c", chatId: "k" };
        const dispatch = vi.fn<Parameters<Transport["followGenerationJob"]>[1]>((event) =>
            transport.applyGenerationEvent("worker", ref, event, follow),
        );
        const follow = startFollow("worker", dispatch, { ticket: "ticket / + ?" });
        expect(follow.viewing()).toBe(true);
        stubs.auth[0].resolve("jwt");
        await microtasks();
        const ws = FakeSocket.instances[0];
        expect(new URL(ws.url).searchParams.get("ticket")).toBe("ticket / + ?");
        ws.open();
        // Queue the callbacks and promotions in one turn, before the lazy dispatcher runs.
        const callbacks = [
            ["pending", { owner: "other", pending: true }, true],
            ["accepted", { owner: "self" }, false],
            ["viewer", { owner: "other" }, true],
            ["promoted", { owner: "self" }, false],
        ] as const;
        for (const [id, fields, viewing] of callbacks) {
            const handoff = { type: "handoff", epoch: EPOCH, ...fields } as const;
            ws.message(handoff);
            expect(dispatch).toHaveBeenLastCalledWith(handoff);
            expect(follow.viewing()).toBe(viewing);
            ws.message({ type: "callback", epoch: EPOCH, id });
        }
        await vi.dynamicImportSettled();
        await flush();
        expect(stubs.handleChannelEvent.mock.calls.map(([, event, channel]) => [event.id, channel.viewing()])).toEqual(
            callbacks.map(([id, , viewing]) => [id, viewing]),
        );

        ws.message({ type: "future-job-event", epoch: EPOCH, owner: "other", pending: true });
        await vi.advanceTimersByTimeAsync(0);
        expect(follow.viewing()).toBe(false);
        expect(stubs.handleChannelEvent).toHaveBeenCalledTimes(callbacks.length);
        expect(stubs.applyServerGeneration).not.toHaveBeenCalled();
        expect(stubs.endServerJob).not.toHaveBeenCalled();
        expect(ws.closeCalls).toBe(0);
        ws.message({ type: "done", epoch: EPOCH, revision: "e:1:2" });
        expect((await follow.closed).terminal?.type).toBe("done");
    });
});

describe("completion release transport", () => {
    const runEpoch = "66666666-7777-4888-8999-aaaaaaaaaaaa";

    it.each([
        { answer: { released: true }, released: true },
        { answer: { released: false }, released: false },
    ])("posts the request id and run epoch and returns $released for $answer", async ({ answer, released }) => {
        stubs.fetch.mockReset().mockResolvedValue(json(200, answer));
        expect(await transport.releaseCompletionHold("sender-request", runEpoch)).toBe(released);
        expect(stubs.fetch).toHaveBeenCalledTimes(1);
        const [path, request] = stubs.fetch.mock.calls[0];
        expect(path).toBe("/api/generations/completion-release");
        expect(request?.method).toBe("POST");
        expect(new Headers(request?.headers).get(RESOURCE_EPOCH_HEADER)).toBe(runEpoch);
        expect(JSON.parse(String(request?.body))).toEqual({ requestId: "sender-request" });
    });

    it("retries a completion release after a transport failure", async () => {
        stubs.fetch
            .mockReset()
            .mockRejectedValueOnce(new TypeError("connection lost"))
            .mockResolvedValue(json(200, { released: true }));
        const released = transport.releaseCompletionHold("sender-request", runEpoch);
        await vi.runAllTimersAsync();
        await expect(released).resolves.toBe(true);
        expect(stubs.fetch).toHaveBeenCalledTimes(2);
        for (const [path, request] of stubs.fetch.mock.calls) {
            expect(path).toBe("/api/generations/completion-release");
            expect(request?.method).toBe("POST");
            expect(new Headers(request?.headers).get(RESOURCE_EPOCH_HEADER)).toBe(runEpoch);
            expect(JSON.parse(String(request?.body))).toEqual({ requestId: "sender-request" });
        }
    });

    it.each([412, 500])("does not retry a completion release answered with HTTP %s", async (status) => {
        stubs.fetch
            .mockReset()
            .mockResolvedValueOnce(json(status, { error: "refused" }))
            .mockResolvedValue(json(200, { released: true }));
        const released = transport.releaseCompletionHold("sender-request", runEpoch);
        await vi.runAllTimersAsync();
        await expect(released).resolves.toBe(false);
        expect(stubs.fetch).toHaveBeenCalledTimes(1);
    });

    it("returns false without throwing after three unanswered completion releases", async () => {
        stubs.fetch.mockReset().mockRejectedValue(new TypeError("offline"));
        const released = transport.releaseCompletionHold("sender-request", runEpoch);
        const outcome = expect(released).resolves.toBe(false);
        await vi.runAllTimersAsync();
        await outcome;
        expect(stubs.fetch).toHaveBeenCalledTimes(3);
    });
});

describe("the tab's identity and saved jobs", () => {
    it("creates the client id once per tab and keeps it in sessionStorage", async () => {
        const id = transport.generationClientId();
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
        expect(transport.generationClientId()).toBe(id);
        expect(sessionStorage.getItem("risu-generation-client")).toBe(id);
        // A reload: the old page releases the id on pagehide before the next page claims it.
        window.dispatchEvent(new Event("pagehide"));
        vi.resetModules();
        const again: Transport = await import("./generationJobs");
        expect(again.generationClientId()).toBe(id);
    });

    it.each([
        ["copied live page", "generationClientId"],
        ["copied live page", "generationPluginWorkActive"],
        ["copied live page", "savedGenerationJobIds"],
        ["reload after pagehide", "savedGenerationJobIds"],
        ["discarded page", "savedGenerationJobIds"],
    ] as const)("isolates copied owners and preserves recovery on a %s reading %s first", async (page, firstRead) => {
        const originalStorage = sessionStorage;
        const originalId = transport.generationClientId();
        transport.rememberGenerationJob({ chaId: "c", chatId: "k" }, "active-job");
        const saved = { '["c","k"]': "active-job" };
        if (page === "reload after pagehide") window.dispatchEvent(new Event("pagehide"));

        // Each page gets its own session storage, copied by the browser before its scripts run.
        const values = new Map<string, string>();
        for (let i = 0; i < sessionStorage.length; i++) {
            const key = sessionStorage.key(i)!;
            values.set(key, sessionStorage.getItem(key)!);
        }
        const copiedStorage: Storage = {
            get length() {
                return values.size;
            },
            key: (index) => [...values.keys()][index] ?? null,
            getItem: (key) => values.get(key) ?? null,
            setItem: (key, value) => {
                values.set(key, value);
            },
            removeItem: (key) => {
                values.delete(key);
            },
            clear: () => values.clear(),
        };
        vi.stubGlobal("sessionStorage", copiedStorage);
        vi.stubGlobal("window", new EventTarget());
        const discarded = Object.getOwnPropertyDescriptor(document, "wasDiscarded");
        Object.defineProperty(document, "wasDiscarded", { configurable: true, value: page === "discarded page" });
        try {
            vi.resetModules();
            const next: Transport = await import("./generationJobs");
            const copied = page === "copied live page";
            const first = next[firstRead]();
            if (firstRead === "savedGenerationJobIds") expect(first).toEqual(copied ? [] : ["active-job"]);
            if (firstRead === "generationPluginWorkActive") expect(first).toBe(false);
            const nextId = next.generationClientId();
            if (copied) expect(nextId).not.toBe(originalId);
            else expect(nextId).toBe(originalId);
            expect(next.generationClientId()).toBe(nextId);
            expect(storedJobs(copiedStorage)).toEqual(copied ? {} : saved);
            expect(next.savedGenerationJobIds()).toEqual(copied ? [] : ["active-job"]);
            expect(transport.generationClientId()).toBe(originalId);
            expect(transport.savedGenerationJobIds()).toEqual(["active-job"]);
            expect(storedJobs(originalStorage)).toEqual(saved);
        } finally {
            if (discarded) Object.defineProperty(document, "wasDiscarded", discarded);
            else Reflect.deleteProperty(document, "wasDiscarded");
        }
    });

    it("keys saved jobs by a JSON pair, so ids with slashes never collide, and forgets a job by its id", () => {
        transport.rememberGenerationJob({ chaId: "a/b", chatId: "c" }, "j1");
        transport.rememberGenerationJob({ chaId: "a", chatId: "b/c" }, "j2");
        expect(storedJobs()).toEqual({ '["a/b","c"]': "j1", '["a","b/c"]': "j2" });
        transport.forgetGenerationJob("j1");
        expect(storedJobs()).toEqual({ '["a","b/c"]': "j2" });
        transport.forgetGenerationJob("nope");
        expect(storedJobs()).toEqual({ '["a","b/c"]': "j2" });
    });
});

describe("the requests", () => {
    const body = {
        kind: "send" as const,
        context: {
            characterId: "c",
            chatId: "k",
            presetId: null,
            modelPresetId: null,
            personaId: null,
            input: "",
            chatRevision: "r",
        },
    };

    it("keeps the completion hold from the context in the create body", async () => {
        stubs.fetch.mockReset().mockResolvedValue(json(200, { jobId: "held-job" }));
        await transport.createGenerationJob({ ...body, context: { ...body.context, completionHoldMs: 55_000 } });
        expect(stubs.fetch).toHaveBeenCalledTimes(1);
        const [path, request] = stubs.fetch.mock.calls[0];
        expect(path).toBe("/api/generations");
        expect(JSON.parse(String(request?.body)).context).toEqual({ ...body.context, completionHoldMs: 55_000 });
    });

    it.each([
        { status: 503, refusal: { error: "The server is not accepting generations now" }, uncertain: true },
        { status: 503, refusal: { error: "The server is shutting down" }, uncertain: true },
        { status: 409, refusal: { error: "chatBusy", jobId: "busy-job" }, uncertain: true },
        { status: 409, refusal: { error: "memoryRebuilding" }, uncertain: true },
        {
            status: 409,
            refusal: { error: "chatBindingIncomplete", problems: [{ field: "personaId", reason: "gone" }] },
            uncertain: true,
        },
        {
            status: 409,
            refusal: { error: "chatLoreOverrideOrphaned", entries: [{ id: "lost", name: "Lost entry" }] },
            uncertain: true,
        },
        { status: 409, refusal: { error: "requestCancelled" }, uncertain: false },
        { status: 409, refusal: { error: "requestIdReused" }, uncertain: false },
        { status: 409, refusal: { error: "stale" }, uncertain: false },
        { status: 409, refusal: { error: "chatBindingMismatch" }, uncertain: false },
        { status: 404, refusal: { error: "Chat not found" }, uncertain: false },
    ])(
        "keeps uncertainty=$uncertain after an unanswered create followed by $status $refusal.error",
        async ({ status, refusal, uncertain }) => {
            const auth = await import("../storage/serverAuth");
            vi.spyOn(auth, "authFetch").mockImplementation((path, init, options) => {
                options?.beforeDispatch?.();
                return stubs.fetch(path, init);
            });
            const first = deferred<Response>();
            stubs.fetch.mockImplementationOnce(() => first.promise).mockResolvedValueOnce(json(status, refusal));
            const result = transport
                .createGenerationJob({ ...body, requestId: "same-request", hooks: NO_GENERATION_HOOKS })
                .then(
                    () => undefined,
                    (error: unknown) => error,
                );
            await vi.advanceTimersByTimeAsync(0);
            expect(stubs.fetch).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(11_000);
            expect(stubs.fetch).toHaveBeenCalledTimes(2);
            const error = await result;
            const cause = error instanceof transport.GenerationCreateError ? error.cause : error;
            expect(error).toBeInstanceOf(uncertain ? transport.GenerationCreateError : Error);
            expect(error instanceof transport.GenerationCreateError && error.uncertain).toBe(uncertain);
            const expected =
                status === 409 && refusal.error === "chatBusy"
                    ? { name: "GenerationBusyError", jobId: "busy-job" }
                    : refusal.error === "stale"
                      ? { name: "GenerationStaleError" }
                      : refusal.error === "chatBindingIncomplete" || refusal.error === "chatBindingMismatch"
                        ? { name: "ChatBindingRefusedError", code: refusal.error }
                        : refusal.error === "chatLoreOverrideOrphaned"
                          ? { name: "ChatLoreOverrideOrphanedError", entries: refusal.entries }
                          : { name: "ResourceRequestError", status, message: refusal.error };
            expect(cause).toMatchObject(expected);
            expect(stubs.fetch.mock.calls[1][1]!.body).toBe(stubs.fetch.mock.calls[0][1]!.body);
            expect(JSON.parse(String(stubs.fetch.mock.calls[1][1]!.body)).requestId).toBe("same-request");
            first.resolve(json(200, { jobId: "late-job" }));
            await vi.advanceTimersByTimeAsync(0);
        },
    );

    it.each([
        { error: "stale", uncertain: true },
        { error: "chatBindingMismatch", uncertain: true },
        { error: "requestCancelled", uncertain: false },
        { error: "requestIdReused", uncertain: false },
    ])(
        "keeps uncertainty=$uncertain when the caller's earlier attempt was uncertain and the create answers 409 $error",
        async ({ error, uncertain }) => {
            // A stale revision or binding fences only this frozen request. The id's other creator, a remote
            // host, prepares again with newer values, so only the registry's identity answers settle it.
            stubs.fetch.mockResolvedValueOnce(json(409, { error }));
            const failure = await transport
                .createGenerationJob(
                    { ...body, requestId: "same-request", hooks: NO_GENERATION_HOOKS },
                    { requestUncertain: true },
                )
                .then(
                    () => undefined,
                    (thrown: unknown) => thrown,
                );
            expect(failure).toBeInstanceOf(Error);
            expect(failure instanceof transport.GenerationCreateError && failure.uncertain).toBe(uncertain);
            expect(stubs.fetch).toHaveBeenCalledTimes(1);
        },
    );

    it.each([
        ["lookup", "authentication"],
        ["lookup", "fetch"],
        ["lookup", "body"],
        ["stop", "authentication"],
        ["stop", "fetch"],
        ["stop", "body"],
    ] as const)("bounds the chat %s exchange including stalled %s to ten seconds", async (operation, phase) => {
        const auth = await import("../storage/serverAuth");
        const authentication = deferred();
        const fetched = deferred<Response>();
        const parsed = deferred<unknown>();
        const response = json(200, {});
        const parse = vi.spyOn(response, "json").mockImplementation(() => parsed.promise);
        const dispatch = vi.fn(() => fetched.promise);
        vi.spyOn(auth, "authFetch").mockImplementation(async () => {
            await authentication.promise;
            return dispatch();
        });
        const observed = vi.fn();
        const request =
            operation === "lookup"
                ? transport.readChatGeneration({ chaId: "c", chatId: "k" })
                : transport.stopChatGeneration({ chaId: "c", chatId: "k" }, "confirmed-job");
        void request.then(observed, observed);
        await vi.advanceTimersByTimeAsync(3_000);
        if (phase !== "authentication") authentication.resolve();
        await vi.advanceTimersByTimeAsync(3_000);
        if (phase === "body") fetched.resolve(response);
        await vi.advanceTimersByTimeAsync(3_999);
        expect(dispatch).toHaveBeenCalledTimes(phase === "authentication" ? 0 : 1);
        expect(parse).toHaveBeenCalledTimes(phase === "body" ? 1 : 0);
        expect(observed).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(observed).toHaveBeenCalledExactlyOnceWith(expect.any(client.ResourceRequestError));
        expect(observed.mock.calls[0][0]).toMatchObject({ status: 0 });
        authentication.resolve();
        fetched.resolve(response);
        parsed.resolve(
            operation === "lookup"
                ? { jobId: "confirmed-job", kind: "send", owned: false, state: "running" }
                : { aborted: true },
        );
        await vi.advanceTimersByTimeAsync(0);
    });

    it("never saves, stages or holds a replay owned by another tab", async () => {
        const { jobStages, chatStageOf } = await import("../process/jobStages");
        const running = {
            jobId: "foreign-job",
            kind: "send",
            characterId: "c",
            chatId: "k",
            epoch: EPOCH,
            state: "running",
        };
        for (const status of [
            running,
            { ...running, state: "ended", terminal: { type: "done", epoch: EPOCH, revision: "r" } },
            null,
        ]) {
            stubs.fetch.mockResolvedValueOnce(
                json(200, { jobId: "foreign-job", replayed: true, owned: false, status }),
            );
            expect(await transport.createGenerationJob({ ...body, hooks: NO_GENERATION_HOOKS })).toMatchObject({
                outcome: "replayed",
                owned: false,
                status,
            });
            expect(transport.savedGenerationJobIds()).toEqual([]);
            expect(sessionStorage.getItem("risu-generation-jobs") ?? "{}").toBe("{}");
            expect(chatStageOf(get(jobStages), { chaId: "c", chatId: "k" })).toBeNull();
            // This public lease includes liveJobs even after creation has settled.
            expect(transport.generationPluginWorkActive()).toBe(false);
        }
    });

    it("sends a request cancellation when stopped during create backoff and sends nothing when stopped before dispatch", async () => {
        const auth = await import("../storage/serverAuth");
        vi.spyOn(auth, "authFetch").mockImplementation((path, init, options) => {
            options?.beforeDispatch?.();
            return stubs.fetch(path, init);
        });
        const before = new AbortController();
        before.abort();
        expect(
            await transport.createGenerationJob({ ...body, hooks: NO_GENERATION_HOOKS }, { signal: before.signal }),
        ).toEqual({ outcome: "cancelled" });
        expect(stubs.fetch).not.toHaveBeenCalled();
        stubs.fetch
            .mockRejectedValueOnce(new TypeError("answer lost"))
            .mockResolvedValueOnce(json(200, { state: "cancelled" }));
        const stop = new AbortController();
        const creating = transport.createGenerationJob(
            { ...body, requestId: "stop-request", hooks: NO_GENERATION_HOOKS },
            { signal: stop.signal },
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(stubs.fetch).toHaveBeenCalledTimes(1);
        stop.abort();
        expect(await creating).toEqual({ outcome: "cancelled" });
        expect(stubs.fetch.mock.calls.map(([path]) => path)).toEqual(["/api/generations", "/api/generations/cancel"]);
        expect(JSON.parse(String(stubs.fetch.mock.calls[1][1]!.body))).toEqual({
            requestId: "stop-request",
            clientId: transport.generationClientId(),
        });
        await vi.advanceTimersByTimeAsync(7000);
        expect(stubs.fetch).toHaveBeenCalledTimes(2);
        expect(transport.generationPluginWorkActive()).toBe(false);
    });

    it("shows preparing when creation returns, preserves a stage received before the create response, and clears each released job", async () => {
        const { jobStages, chatStageOf } = await import("../process/jobStages");
        const ref = { chaId: body.context.characterId, chatId: body.context.chatId };
        stubs.fetch.mockResolvedValueOnce(json(200, { jobId: "new-job" }));
        await transport.createGenerationJob(body);
        expect(chatStageOf(get(jobStages), ref)).toBe("preparing");
        transport.releaseGenerationJob("new-job");
        expect(chatStageOf(get(jobStages), ref)).toBeNull();

        const requested = deferred();
        const response = deferred<Response>();
        stubs.fetch.mockImplementationOnce(() => {
            requested.resolve();
            return response.promise;
        });
        const creating = transport.createGenerationJob(body);
        await requested.promise;
        transport.applyGenerationEvent("early-stage", ref, { type: "stage", epoch: EPOCH, stage: "memory" });
        response.resolve(json(200, { jobId: "early-stage" }));
        await creating;
        expect(chatStageOf(get(jobStages), ref)).toBe("memory");
        transport.releaseGenerationJob("early-stage");
        expect(chatStageOf(get(jobStages), ref)).toBeNull();
    });

    it("creates a job with the epoch, the client id, and the hooks, remembers it, and maps the refusals to typed errors", async () => {
        // Without a `hooks` list, the body carries the dispatcher's registered hooks.
        const registered: GenerationHooks = { ...NO_GENERATION_HOOKS, scripts: ["editoutput"], mcpTools: ["plugin:t"] };
        stubs.registeredHooks.mockResolvedValueOnce(registered);
        stubs.fetch.mockResolvedValueOnce(json(200, { jobId: "j1" }));
        await expect(transport.createGenerationJob(body)).resolves.toEqual({ outcome: "created", jobId: "j1" });
        const [path, init] = stubs.fetch.mock.calls[0];
        expect(path).toBe("/api/generations");
        expect((init!.headers as Record<string, string>)[RESOURCE_EPOCH_HEADER]).toBe(EPOCH);
        // A body without its own request id gets a fresh one.
        expect(JSON.parse(String(init!.body))).toEqual({
            ...body,
            hooks: registered,
            requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
            clientId: transport.generationClientId(),
        });
        expect(storedJobs()).toEqual({ '["c","k"]': "j1" });

        // An explicit list is sent as given, without asking the dispatcher.
        stubs.fetch.mockResolvedValueOnce(json(409, { error: "chatBusy", jobId: "j9" }));
        await expect(transport.createGenerationJob({ ...body, hooks: NO_GENERATION_HOOKS })).rejects.toMatchObject({
            name: "GenerationBusyError",
            jobId: "j9",
        });
        expect(JSON.parse(String(stubs.fetch.mock.calls[1][1]!.body)).hooks).toEqual(NO_GENERATION_HOOKS);
        expect(stubs.registeredHooks).toHaveBeenCalledTimes(1);
        stubs.fetch.mockResolvedValueOnce(json(409, { error: "stale" }));
        await expect(transport.createGenerationJob(body)).rejects.toMatchObject({ name: "GenerationStaleError" });
        // A 412 runs the resource client's restore halt, as any other resource request would.
        const listener = vi.fn();
        client.setEpochMismatchListener(listener);
        stubs.fetch.mockResolvedValueOnce(json(412, { error: "EpochMismatch", epoch: "other" }));
        await expect(transport.createGenerationJob(body)).rejects.toBeInstanceOf(client.ResourceEpochMismatchError);
        expect(listener).toHaveBeenCalledWith("other");
        stubs.fetch.mockResolvedValueOnce(json(503, { error: "not now" }));
        await expect(transport.createGenerationJob(body)).rejects.toMatchObject({
            name: "ResourceRequestError",
            status: 503,
            message: "not now",
        });
        // A request without an answer is sent again after 1, 2, and 4 s with the same body and request id,
        // then fails as one whose outcome is not known.
        const before = stubs.fetch.mock.calls.length;
        for (let attempt = 0; attempt < 4; attempt += 1) {
            stubs.fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
        }
        const unanswered = transport.createGenerationJob({ ...body, hooks: NO_GENERATION_HOOKS }).then(
            () => "answered",
            (error: unknown) => error,
        );
        await microtasks();
        expect(stubs.fetch).toHaveBeenCalledTimes(before + 1);
        for (const [delay, attempts] of [
            [1_000, 2],
            [2_000, 3],
            [4_000, 4],
        ] as const) {
            await vi.advanceTimersByTimeAsync(delay - 1);
            expect(stubs.fetch).toHaveBeenCalledTimes(before + attempts - 1);
            await vi.advanceTimersByTimeAsync(1);
            expect(stubs.fetch).toHaveBeenCalledTimes(before + attempts);
        }
        const failed = await unanswered;
        expect(failed).toBeInstanceOf(transport.GenerationCreateError);
        expect(failed).toMatchObject({ uncertain: true, cause: { name: "ResourceRequestError", status: 0 } });
        const sent = stubs.fetch.mock.calls.slice(before).map(([, init]) => String(init!.body));
        expect(new Set(sent).size).toBe(1);
        expect(JSON.parse(sent[0]).requestId).toMatch(/^[0-9a-f-]{36}$/);
        expect(stubs.fetch.mock.calls.slice(before).every(([sentPath]) => sentPath === "/api/generations")).toBe(true);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(stubs.fetch).toHaveBeenCalledTimes(before + 4);
        // The saved job survives the refusals.
        expect(storedJobs()).toEqual({ '["c","k"]': "j1" });
    });

    it("classifies a deleted character version 409 separately from a stale chat", async () => {
        stubs.fetch.mockResolvedValueOnce(json(409, { error: "characterVersionGone", versionId: "v1" }));
        const creating = transport.createGenerationJob(body);
        await expect(creating).rejects.toBeInstanceOf(transport.CharacterVersionGoneError);
        await expect(creating).rejects.toMatchObject({ versionId: "v1", message: "characterVersionGone" });
        expect(transport.savedGenerationJobIds()).toEqual([]);
    });

    it("parses an orphaned lore override 409 into a typed refusal with all entry ids and names", async () => {
        const entries = [
            { id: "deleted-title", name: "Lost title" },
            { id: "deleted-key", name: "Lost key" },
            { id: "deleted-off", name: "deleted-off" },
        ];
        stubs.fetch.mockResolvedValueOnce(json(409, { error: "chatLoreOverrideOrphaned", entries }));

        const creating = transport.createGenerationJob(body);
        await expect(creating).rejects.toBeInstanceOf(transport.ChatLoreOverrideOrphanedError);
        await expect(creating).rejects.toMatchObject({ entries });
        expect(transport.savedGenerationJobIds()).toEqual([]);
    });

    it("reads a status (null when the server does not know the job) and aborts (a 404 is fine)", async () => {
        // The Stop is bounded (`boundedAttempt`): a controlled clock, so its deadline never races the test.
        stubs.fetch.mockResolvedValueOnce(json(200, { jobId: "j1", state: "running" }));
        await expect(transport.readGenerationJob("j1")).resolves.toMatchObject({ jobId: "j1", state: "running" });
        expect(stubs.fetch.mock.calls[0][0]).toBe(`/api/generations/j1?clientId=${transport.generationClientId()}`);
        stubs.fetch.mockResolvedValueOnce(json(404, { error: "Generation not found" }));
        await expect(transport.readGenerationJob("j1")).resolves.toBeNull();
        stubs.fetch.mockResolvedValueOnce(json(500, { error: "boom" }));
        await expect(transport.readGenerationJob("j1")).rejects.toMatchObject({ status: 500 });
        stubs.fetch.mockResolvedValueOnce(json(200, { aborted: true }));
        await expect(transport.abortGenerationJob("j1")).resolves.toBeUndefined();
        expect(stubs.fetch.mock.calls.at(-1)![1]).toMatchObject({ method: "DELETE" });
        stubs.fetch.mockResolvedValueOnce(json(404, { error: "gone" }));
        await expect(transport.abortGenerationJob("j1")).resolves.toBeUndefined();
        stubs.fetch.mockResolvedValueOnce(json(500, { error: "boom" }));
        await expect(transport.abortGenerationJob("j1")).rejects.toMatchObject({ status: 500 });
    });

    it("bounds the owner's Stop to the control deadline: a hanging DELETE is aborted and the stop fails", async () => {
        let signal: AbortSignal | null | undefined;
        stubs.fetch.mockImplementationOnce((_path, init) => {
            signal = init?.signal;
            return new Promise<Response>(() => {});
        });
        const outcome = transport.abortGenerationJob("j1").then(
            () => "answered",
            (error: unknown) => error,
        );
        await vi.advanceTimersByTimeAsync(9_999);
        expect(signal?.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        const error = await Promise.race([outcome, microtasks().then(() => "pending")]);
        expect(error).toBeInstanceOf(client.ResourceRequestError);
        expect((error as InstanceType<Client["ResourceRequestError"]>).status).toBe(0);
        expect(signal?.aborted).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("bounds a status read to its deadline (the request and its body): past it the request is aborted and the read fails as one without an answer; an answer in time leaves no timer", async () => {
        let signal: AbortSignal | null | undefined;
        stubs.fetch.mockImplementationOnce((_path, init) => {
            signal = init?.signal;
            return new Promise<Response>(() => {});
        });
        const outcome = transport.readGenerationJob("j1", { deadlineMs: 10_000 }).then(
            () => "answered",
            (error: unknown) => error,
        );
        await vi.advanceTimersByTimeAsync(9_999);
        expect(signal?.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        // Settled by the deadline's timer, not by any answer.
        const error = await Promise.race([outcome, microtasks().then(() => "pending")]);
        expect(error).toBeInstanceOf(client.ResourceRequestError);
        expect((error as InstanceType<Client["ResourceRequestError"]>).status).toBe(0);
        expect(signal?.aborted).toBe(true);
        // A body that never arrives is bounded too.
        stubs.fetch.mockResolvedValueOnce(
            new Response(new ReadableStream({ start() {} }), {
                status: 200,
                headers: { "content-type": "application/json" },
            }),
        );
        const hanging = transport.readGenerationJob("j1", { deadlineMs: 10_000 }).then(
            () => "answered",
            (error: { status: number }) => error.status,
        );
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await Promise.race([hanging, microtasks().then(() => "pending")])).toBe(0);
        // In time: the status, and the deadline's timer cleared; a 404 is still null.
        stubs.fetch.mockResolvedValueOnce(json(200, { jobId: "j1", state: "running" }));
        await expect(transport.readGenerationJob("j1", { deadlineMs: 10_000 })).resolves.toMatchObject({ jobId: "j1" });
        expect(vi.getTimerCount()).toBe(0);
        stubs.fetch.mockResolvedValueOnce(json(404, { error: "Generation not found" }));
        await expect(transport.readGenerationJob("j1", { deadlineMs: 10_000 })).resolves.toBeNull();
        expect(vi.getTimerCount()).toBe(0);
        // Without a deadline: no timer at all.
        stubs.fetch.mockResolvedValueOnce(json(200, { jobId: "j1", state: "running" }));
        await transport.readGenerationJob("j1");
        expect(vi.getTimerCount()).toBe(0);
    });

    it("reports a cancelled callback drained to the job's route with the client id, and never fails: a 404 (the job is gone) is silent, any other failure is logged", async () => {
        stubs.fetch.mockResolvedValueOnce(json(200, { drained: true }));
        await expect(transport.reportCallbackDrained("j/1", "cb-1")).resolves.toBeUndefined();
        expect(stubs.fetch.mock.calls[0]).toEqual([
            `/api/generations/j%2F1/drained?clientId=${encodeURIComponent(transport.generationClientId())}`,
            {
                method: "POST",
                cache: "no-store",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ callbackId: "cb-1" }),
            },
        ]);
        const errors = vi.mocked(console.error);
        stubs.fetch.mockResolvedValueOnce(json(404, { error: "Generation not found" }));
        await expect(transport.reportCallbackDrained("j1", "cb-1")).resolves.toBeUndefined();
        expect(errors).not.toHaveBeenCalled();
        stubs.fetch.mockResolvedValueOnce(json(500, { error: "boom" }));
        await expect(transport.reportCallbackDrained("j1", "cb-1")).resolves.toBeUndefined();
        stubs.fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
        await expect(transport.reportCallbackDrained("j1", "cb-1")).resolves.toBeUndefined();
        expect(errors).toHaveBeenCalledTimes(2);
    });
});

describe("following a job", () => {
    it("advertises patch hydration beside owner liveness and echoes each ping timestamp even across an epoch filter", async () => {
        const seen = vi.fn();
        const follow = startFollow("j1", seen);
        stubs.auth[0].resolve("jwt");
        await microtasks();
        const [socket] = FakeSocket.instances;
        expect(new URL(socket.url).searchParams.get("liveness")).toBe("1");
        expect(new URL(socket.url).searchParams.get("hydration")).toBe("patch");
        socket.open();
        // The pong uses the server timestamp, not this tab's clock or its loaded resource epoch.
        vi.setSystemTime(new Date("2030-01-01"));
        socket.message({ type: "ping", ts: 17 });
        socket.message({ type: "ping", ts: 29, epoch: "another-epoch" });
        expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([
            { type: "pong", ts: 17 },
            { type: "pong", ts: 29 },
        ]);
        expect(seen).not.toHaveBeenCalled();
        follow.close();
        await follow.closed;
    });

    it("passes every frame it receives and sends to the traffic meter, with its kind and text", async () => {
        const follow = startFollow("j1", vi.fn());
        stubs.auth[0].resolve("jwt");
        await microtasks();
        const [socket] = FakeSocket.instances;
        socket.open();
        stubs.meterFrame.mockClear();
        const ping = { type: "ping", ts: 17 };
        const stage = { type: "stage", epoch: "another-epoch", stage: "request" };
        socket.message(ping);
        socket.message(stage);
        socket.onmessage?.({ data: "not json" });
        socket.message(null);
        expect(follow.send({ type: "answer", id: "q1" })).toBe(true);
        expect(stubs.meterFrame.mock.calls).toEqual([
            ["job", "down", "ping", JSON.stringify(ping)],
            ["job", "up", "pong", JSON.stringify({ type: "pong", ts: 17 })],
            // A frame of another epoch is dropped by the follow, but it was received.
            ["job", "down", "stage", JSON.stringify(stage)],
            ["job", "down", undefined, "not json"],
            ["job", "down", undefined, "null"],
            ["job", "up", "answer", JSON.stringify({ type: "answer", id: "q1" })],
        ]);
        follow.close();
        await follow.closed;
    });

    it("ignores unknown job frames without changing the followed job and continues applying later frames", async () => {
        const { jobStages } = await import("../process/jobStages");
        const ref = { chaId: "c", chatId: "k" };
        transport.rememberGenerationJob(ref, "j1");
        const dispatch = vi.fn((event: Parameters<Transport["applyGenerationEvent"]>[2]) =>
            transport.applyGenerationEvent("j1", ref, event),
        );
        const follow = startFollow("j1", dispatch);
        stubs.auth[0].resolve("jwt");
        await vi.advanceTimersByTimeAsync(0);
        const [socket] = FakeSocket.instances;
        socket.open();
        socket.message({ type: "stage", epoch: EPOCH, stage: "generating" });
        expect(() =>
            socket.message({
                type: "future-frame",
                epoch: EPOCH,
                stage: "finishing",
                revision: null,
                data: { bad: true },
            }),
        ).not.toThrow();
        await vi.advanceTimersByTimeAsync(0);
        expect(get(jobStages).get("j1")).toEqual({ chatKey: "c\u0000k", stage: "generating" });
        expect(storedJobs()).toEqual({ '["c","k"]': "j1" });
        expect(stubs.applyHydration).not.toHaveBeenCalled();
        expect(stubs.applyServerGeneration).not.toHaveBeenCalled();
        expect(stubs.endServerJob).not.toHaveBeenCalled();
        expect(stubs.handleChannelEvent).not.toHaveBeenCalled();
        expect(socket.closeCalls).toBe(0);
        socket.message({ type: "stage", epoch: EPOCH, stage: "finishing" });
        expect(get(jobStages).get("j1")).toEqual({ chatKey: "c\u0000k", stage: "finishing" });
        socket.message({ type: "done", epoch: EPOCH, revision: null });
        await vi.advanceTimersByTimeAsync(0);
        expect(stubs.endServerJob).toHaveBeenCalledExactlyOnceWith("j1");
        expect(transport.savedGenerationJobIds()).toEqual([]);
    });

    it("drops another epoch's stage before dispatch and keeps the followed job's stage", async () => {
        const { jobStages } = await import("../process/jobStages");
        const ref = { chaId: "c", chatId: "k" };
        const dispatch = vi.fn((event: Parameters<Transport["applyGenerationEvent"]>[2]) =>
            transport.applyGenerationEvent("j1", ref, event),
        );
        const follow = startFollow("j1", dispatch);
        try {
            stubs.auth[0].resolve("jwt");
            // Not every timer: the follow's connect timeout would give the socket up before it opens.
            await vi.advanceTimersByTimeAsync(0);
            const [socket] = FakeSocket.instances;
            socket.open();

            socket.message({ type: "stage", epoch: "other-epoch", stage: "memory" });
            expect(dispatch).not.toHaveBeenCalled();
            expect(get(jobStages).size).toBe(0);

            socket.message({ type: "stage", epoch: EPOCH, stage: "generating" });
            expect(get(jobStages).get("j1")).toEqual({ chatKey: "c\u0000k", stage: "generating" });
            dispatch.mockClear();

            socket.message({ type: "stage", epoch: "other-epoch", stage: "finishing" });
            expect(dispatch).not.toHaveBeenCalled();
            expect(get(jobStages).get("j1")).toEqual({ chatKey: "c\u0000k", stage: "generating" });
        } finally {
            follow.close();
            await follow.closed;
        }
    });

    it("connects with a fresh JWT, the client id, and an increasing attach stamp; delivers events of this epoch and closes on the terminal", async () => {
        const seen: unknown[] = [];
        const follow = startFollow("j1", (event) => seen.push(event));
        expect(FakeSocket.instances).toHaveLength(0);
        expect(follow.send({ x: 1 })).toBe(false);
        stubs.auth[0].resolve("jwt-1");
        await flush();
        const [socket] = FakeSocket.instances;
        const url = new URL(socket.url);
        expect(url.protocol).toBe("wss:");
        expect(url.host).toBe("risu.test");
        expect(url.pathname).toBe("/api/generations/j1/ws");
        expect(url.searchParams.get("risu-auth")).toBe("jwt-1");
        expect(url.searchParams.get("clientId")).toBe(transport.generationClientId());
        expect(url.searchParams.get("rows")).toBe("streamed");
        expect(url.searchParams.get("proto")).toBe("1");
        expect(socket.stamp).toBeGreaterThan(0);
        expect(follow.send({ x: 1 })).toBe(false);
        socket.open();
        expect(follow.send({ x: 1 })).toBe(true);
        expect(socket.sent).toEqual([JSON.stringify({ x: 1 })]);
        socket.message({ type: "ping", ts: 1 });
        socket.message({ type: "stage", epoch: "other-epoch", stage: "preparing" });
        socket.message({ type: "stage", epoch: EPOCH, stage: "generating" });
        socket.onmessage!({ data: "not json" });
        expect(seen).toEqual([{ type: "stage", epoch: EPOCH, stage: "generating" }]);
        expect(await settled(follow.closed)).toBe("pending");
        socket.message({ type: "done", epoch: EPOCH, revision: null });
        expect(socket.closeCalls).toBe(1);
        await expect(follow.closed).resolves.toEqual({
            terminal: { type: "done", epoch: EPOCH, revision: null },
            received: true,
        });
        expect(follow.send({ late: true })).toBe(false);
        // Another follow's stamp is higher.
        const next = startFollow("j1", () => {});
        stubs.auth[1].resolve("jwt-2");
        await flush();
        expect(FakeSocket.instances[1].stamp).toBeGreaterThan(socket.stamp);
        next.close();
    });

    it("settles `closed` when cancelled before authentication, and never builds a socket afterwards", async () => {
        const follow = startFollow("j1", () => {});
        expect(await settled(follow.closed)).toBe("pending");
        follow.close();
        await expect(follow.closed).resolves.toEqual({ terminal: null });
        stubs.auth[0].resolve("jwt");
        await flush();
        expect(FakeSocket.instances).toHaveLength(0);
        // A rejected authentication after cancellation is handled too; one that fails on its own
        // ends the follow with no socket.
        const second = startFollow("j2", () => {});
        second.close();
        stubs.auth[1].reject(new Error("no auth"));
        await flush();
        const third = startFollow("j3", () => {});
        stubs.auth[2].reject(new Error("no auth"));
        await expect(third.closed).resolves.toEqual({ terminal: null });
        expect(FakeSocket.instances).toHaveLength(0);
        expect(console.error).toHaveBeenCalled();
    });

    it("allows sends only on an open socket and distinguishes detach from failed or cancelled attaches", async () => {
        const request = { type: "resync" };
        const open = startFollow("j1", () => {});
        stubs.auth[0].resolve("jwt");
        await flush();
        expect(open.send(request)).toBe(false);
        FakeSocket.instances[0].open();
        expect(open.send(request)).toBe(true);
        expect(FakeSocket.instances[0].sent).toEqual([JSON.stringify(request)]);
        FakeSocket.instances[0].close();
        await expect(open.closed).resolves.toEqual({ terminal: null });
        expect(open.send(request)).toBe(false);

        const early = startFollow("j2", () => {});
        early.close();
        await expect(early.closed).resolves.toEqual({ terminal: null });
        stubs.auth[1].resolve("jwt");
        await flush();
        expect(early.send(request)).toBe(false);

        const connecting = startFollow("j3", () => {});
        stubs.auth[2].resolve("jwt");
        await flush();
        expect(await settled(connecting.closed)).toBe("pending");
        connecting.close();
        await expect(connecting.closed).resolves.toEqual({ terminal: null });
        expect(connecting.send(request)).toBe(false);

        const unauthenticated = startFollow("j4", () => {});
        stubs.auth[3].reject(new Error("no auth"));
        await expect(unauthenticated.closed).resolves.toEqual({ terminal: null });
        expect(unauthenticated.send(request)).toBe(false);

        const refused = startFollow("j5", () => {});
        stubs.auth[4].resolve("jwt");
        await flush();
        FakeSocket.instances.at(-1)!.onclose!({ code: 1006 });
        await expect(refused.closed).resolves.toEqual({ terminal: null });
        expect(refused.send(request)).toBe(false);
        expect(stubs.record.mock.calls.map(([input]) => input)).toEqual([
            { kind: "jobLink", phase: "attach", jobId: "j1" },
            { kind: "jobLink", phase: "detach", jobId: "j1", code: 1000 },
            { kind: "jobLink", phase: "attachFailed", jobId: "j4" },
            { kind: "jobLink", phase: "attachFailed", jobId: "j5", code: 1006 },
        ]);
    });

    it("lets a newer follow of the job supersede an older one, whichever authenticates first, with one usable stream", async () => {
        const seenA: unknown[] = [];
        const seenB: unknown[] = [];
        const a = startFollow("j1", (event) => seenA.push(event));
        const b = startFollow("j1", (event) => seenB.push(event));
        // Superseding settles the older follow at once, even before its authentication.
        await expect(a.closed).resolves.toEqual({ terminal: null });
        // The newer one authenticates first, then the older one: only the newer builds a socket.
        stubs.auth[1].resolve("jwt-b");
        await flush();
        stubs.auth[0].resolve("jwt-a");
        await flush();
        expect(FakeSocket.instances).toHaveLength(1);
        const socketB = FakeSocket.instances[0];
        expect(new URL(socketB.url).searchParams.get("risu-auth")).toBe("jwt-b");
        socketB.open();
        socketB.message({ type: "stage", epoch: EPOCH, stage: "preparing" });
        expect(seenB).toEqual([{ type: "stage", epoch: EPOCH, stage: "preparing" }]);
        expect(seenA).toEqual([]);
        expect(a.send({})).toBe(false);
        expect(b.send({})).toBe(true);
        // A third follow supersedes the open one: its socket is closed and its queued message ignored.
        const seenC: unknown[] = [];
        const c = startFollow("j1", (event) => seenC.push(event));
        expect(socketB.closeCalls).toBe(1);
        socketB.message({ type: "stage", epoch: EPOCH, stage: "memory" });
        expect(seenB).toHaveLength(1);
        expect(b.send({})).toBe(false);
        await expect(b.closed).resolves.toEqual({ terminal: null, received: true });
        stubs.auth[2].resolve("jwt-c");
        await flush();
        expect(FakeSocket.instances).toHaveLength(2);
        const socketC = FakeSocket.instances[1];
        expect(socketC.stamp).toBeGreaterThan(socketB.stamp);
        socketC.open();
        socketC.message({ type: "stage", epoch: EPOCH, stage: "generating" });
        expect(seenC).toEqual([{ type: "stage", epoch: EPOCH, stage: "generating" }]);
        // Closing the newest follow explicitly; a follow of another job is independent.
        c.close();
        expect(socketC.closeCalls).toBe(1);
        await expect(c.closed).resolves.toEqual({ terminal: null, received: true });
    });

    it("cancels a socket that is still connecting when superseded", async () => {
        const a = startFollow("j1", () => {});
        stubs.auth[0].resolve("jwt-a");
        await flush();
        const socketA = FakeSocket.instances[0];
        expect(socketA.readyState).toBe(FakeSocket.CONNECTING);
        startFollow("j1", () => {});
        expect(socketA.closeCalls).toBe(1);
        await expect(a.closed).resolves.toEqual({ terminal: null });
    });
});

describe("job chat view negotiation", () => {
    it("names full and bounded tail views on attach, including empty omissions, and preserves legacy follows", async () => {
        const ref = { chaId: "c", chatId: "k" };
        const cases = [
            { view: { chatView: "full" as const }, query: { chatView: "full" } },
            {
                view: {
                    chatView: "tail" as const,
                    tailFromMessageId: "row / + ?",
                    omitMeta: ["memos", "oocLog"] as ("memos" | "oocLog")[],
                },
                query: { chatView: "tail", tailFromMessageId: "row / + ?", omitMeta: "memos,oocLog" },
            },
            { view: { chatView: "tail" as const, omitMeta: [] }, query: { chatView: "tail", omitMeta: "" } },
            { view: undefined, query: {} },
        ];
        for (const [index, { view, query }] of cases.entries()) {
            const follow = startFollow(
                `view-${index}`,
                (event) => transport.applyGenerationEvent(`view-${index}`, ref, event, follow),
                {
                    chatRevision: `${EPOCH}:1:7`,
                    ...(view ? { chatView: () => view } : {}),
                },
            );
            stubs.auth[index].resolve("jwt");
            await microtasks();
            const socket = FakeSocket.instances[index];
            const params = new URL(socket.url).searchParams;
            expect(params.get("chatRevision")).toBe(`${EPOCH}:1:7`);
            expect(
                Object.fromEntries(
                    [...params].filter(([key]) => ["chatView", "tailFromMessageId", "omitMeta"].includes(key)),
                ),
            ).toEqual(query);
            socket.open();
            stubs.applyPatchHydration.mockReturnValue("mismatch");
            stubs.isChatStale.mockReturnValue(true);
            socket.message({
                type: "chatPatch",
                epoch: EPOCH,
                characterId: "c",
                id: "k",
                baseRevision: `${EPOCH}:1:6`,
                revision: `${EPOCH}:1:8`,
                messages: [],
                count: 150,
                streaming: [],
            });
            expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([{ type: "resync", ...view }]);
            follow.close();
            await follow.closed;
        }
    });
});
