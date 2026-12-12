// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket as WsClient } from "ws";
import { NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import { LLMFlags, LLMFormat, LLMProvider, LLMTokenizer } from "../../../shared/llm.ts";
import * as notifications from "../../../shared/notifications.ts";
import { CALLBACK_TIMEOUT_MS } from "../jobs/channel.ts";
import {
    callbacks,
    createPromptTailHarness,
    DEFAULT_SETTINGS,
    notices,
    PUSH_ENDPOINT,
    regex,
    SLOW,
    texts,
} from "./promptTailHarness.ts";
import { json } from "./testSupport.ts";

const harness = createPromptTailHarness();
const {
    api,
    batch,
    bodies,
    clientSetText,
    gateProvider,
    job,
    jobSocketUrl,
    patchSettings,
    providerState,
    pushes,
    readChat,
    seedCharacter,
    single,
    startServer,
    stopServer,
    subscribePush,
    withSettings,
} = harness;

/** A promise with its settle functions (`Promise.withResolvers` is newer than the server's `lib`). */
function withResolvers<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

/** The tab reports a cancelled listener over HTTP once it finishes, even after the socket has closed. */
async function drainChatOutput({ body, events }: Awaited<ReturnType<typeof job>>) {
    const taken = callbacks(events, "chatOutput");
    expect(taken).toHaveLength(1);
    const drained = await api(`/api/generations/${body.jobId}/drained?clientId=tab`, json({ callbackId: taken[0].id }));
    expect(drained.status, JSON.stringify(drained.body)).toBe(200);
    expect(drained.body).toEqual({ drained: true });
}

describe("a reply that completes with no owner tab", () => {
    // The owner socket closed before the tail: the plugin hooks of the reply nobody can answer settle
    // `disconnected` at the absence deadline. `editoutput` keeps the text (the regex after it still
    // runs) and the listeners are skipped, both recorded in `done.skipped` for the tab that comes back.
    // The socket closes at `accepted` and the provider answers once that close completed
    // (`providerGate`), so no callback is sent into a still-open socket: one would count as
    // delivered and hold the client's lane (`CANCELLED_CALLBACK_DRAIN_MS`) through the next test.
    it(
        "a streaming reply: the editoutput hook and the listeners are skipped and recorded, the regex still runs, and the job ends done",
        async () => {
            const chaId = await seedCharacter({ name: "Ann", customscript: [regex("greet", "Hello", "Howdy")] });
            // Not paced: a paced answer waits for the owner to hold each chunk, and the owner is gone.
            providerState.answers = [{ chunks: ["Hel", "lo", " there"] }];
            const { events, terminal } = await job(
                "send",
                chaId,
                {},
                {
                    hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"], chatOutput: true },
                    closeOn: (event) => event.type === "accepted",
                },
            );
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            const chat = await readChat(chaId);
            const reply = chat.data.message[1];
            expect(texts(chat)).toEqual(["user:q", "char:Howdy there"]);
            expect((terminal as any).skipped).toEqual([
                { name: "editoutput" },
                { name: "chatOutput", payload: { messageId: reply.chatId, speakerId: chaId } },
            ]);
            expect((terminal as any).messageId).toBe(reply.chatId);
            // Nothing reached the closed socket: the tab never saw a callback of this reply.
            expect(callbacks(events)).toHaveLength(0);
            expect(await clientSetText(chaId, reply.chatId, "edited by the tab")).toBe(200);
        },
        SLOW,
    );

    it(
        "a listener callback the tab took before it left is not recorded: its listeners may have run there",
        async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            providerState.answers = [{ chunks: ["Hello there"] }];
            // The socket closes once the `chatOutput` callback arrived, without answering it: the
            // server waits for the owner (the absence bound), then goes on without recording it.
            const result = await job(
                "send",
                chaId,
                {},
                {
                    hooks: { ...NO_GENERATION_HOOKS, chatOutput: true },
                    closeOn: (event) => event.type === "callback" && event.name === "chatOutput",
                    answerBeforeClose: true,
                },
            );
            expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
            expect((result.terminal as any).skipped).toBeUndefined();
            await drainChatOutput(result);
        },
        SLOW,
    );

    it(
        "a non-streaming reply: the afterRequest replacer is skipped too and the text goes on unchanged",
        async () => {
            const chaId = await seedCharacter({ name: "Ann", customscript: [regex("greet", "Hello", "Howdy")] });
            await withSettings({ useStreaming: false }, async () => {
                providerState.answers = [{ chunks: ["Hello there"] }];
                const { terminal } = await job(
                    "send",
                    chaId,
                    {},
                    {
                        hooks: {
                            ...NO_GENERATION_HOOKS,
                            replacers: { beforeRequest: false, afterRequest: true },
                            scripts: ["editoutput"],
                            chatOutput: true,
                        },
                        closeOn: (event) => event.type === "accepted",
                    },
                );
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                const chat = await readChat(chaId);
                const reply = chat.data.message[1];
                expect(texts(chat)).toEqual(["user:q", "char:Howdy there"]);
                expect((terminal as any).skipped).toEqual([
                    { name: "replacerafterRequest" },
                    { name: "editoutput" },
                    { name: "chatOutput", payload: { messageId: reply.chatId, speakerId: chaId } },
                ]);
            });
        },
        SLOW,
    );
});

describe("reply hooks during an ownership handoff", () => {
    async function admitSend(chaId: string, creatorId: string, hooks: typeof NO_GENERATION_HOOKS) {
        const chat = await readChat(chaId);
        const created = await api(
            "/api/generations",
            json({
                kind: "send",
                clientId: creatorId,
                hooks,
                context: {
                    characterId: chaId,
                    chatId: "k",
                    ...harness.bindings,
                    input: "",
                    chatRevision: chat.revision,
                },
            }),
        );
        expect(created.status).toBe(200);
        return created.body.jobId as string;
    }
    async function tail(hooks: typeof NO_GENERATION_HOOKS) {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        await patchSettings({ ...DEFAULT_SETTINGS, useStreaming: false });
        const chaId = await seedCharacter({ name: "Handoff" });
        const creatorId = `creator-${chaId}`;
        const workerId = `worker-${chaId}`;
        providerState.answers = [{ chunks: ["Original reply"] }];
        const release = withResolvers<void>();
        gateProvider(release.promise);
        const id = await admitSend(chaId, creatorId, hooks);
        const sockets: { ws: WsClient; closed: Promise<void>; peerClosed: Promise<void> }[] = [];
        async function follow(clientId = creatorId, ticket?: string) {
            const sends = vi.spyOn(WsClient.prototype, "send");
            const ws = new WsClient(
                `${await jobSocketUrl(id)}&clientId=${clientId}${ticket ? `&ticket=${ticket}` : ""}`,
            );
            const events: any[] = [];
            const waiters = new Set<() => void>();
            ws.on("message", (raw) => {
                events.push(JSON.parse(String(raw)));
                for (const notify of waiters) notify();
            });
            const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));
            await new Promise<void>((resolve, reject) => {
                ws.once("open", resolve);
                ws.once("error", reject);
            });
            const peer = sends.mock.contexts.find((socket) => socket !== ws) as WsClient;
            sends.mockRestore();
            const peerClosed = new Promise<void>((resolve) => peer.once("close", () => resolve()));
            sockets.push({ ws, closed, peerClosed });
            const until = async (predicate: (events: any[]) => boolean) => {
                if (predicate(events)) return;
                await new Promise<void>((resolve) => {
                    const notify = () => {
                        if (predicate(events)) {
                            waiters.delete(notify);
                            resolve();
                        }
                    };
                    waiters.add(notify);
                });
            };
            const fence = async () => {
                const pong = new Promise<void>((resolve) => ws.once("pong", () => resolve()));
                ws.ping();
                await pong;
            };
            return {
                ws,
                events,
                until,
                fence,
                close: async () => {
                    ws.close();
                    await Promise.all([closed, peerClosed]);
                },
            };
        }
        const owner = await follow();
        const take = async () => {
            expect((await api(`/api/generations/${id}/handoff`, json({ clientId: creatorId }))).status).toBe(200);
            const result = await api(`/api/generations/${id}/takeover`, json({ clientId: workerId }));
            expect(result.status).toBe(200);
            const worker = await follow(workerId, result.body.ticket);
            await worker.fence();
            return worker;
        };
        return {
            id,
            chaId,
            creatorId,
            workerId,
            owner,
            follow,
            take,
            release,
            async close() {
                release.resolve();
                await api(`/api/generations/${id}?clientId=${creatorId}`, { method: "DELETE" });
                for (const socket of sockets) socket.ws.close();
                await Promise.all(sockets.flatMap((socket) => [socket.closed, socket.peerClosed]));
                await harness.generationJobs.drain();
                gateProvider(Promise.resolve());
                vi.useRealTimers();
                await patchSettings(DEFAULT_SETTINGS);
            },
        };
    }
    const terminal = (events: any[]) => events.find((event) => event.type === "done" || event.type === "error");
    function nextAbsentCallback() {
        const waiting = withResolvers<void>();
        const setTimer = globalThis.setTimeout;
        const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
            handler: (...args: any[]) => void,
            ms?: number,
            ...args: any[]
        ) => {
            const timer = setTimer(handler, ms, ...args);
            // This fixture's existing owner-absence allowance; the production callback allowance stays 60 s.
            if (ms === 2_500 || ms === CALLBACK_TIMEOUT_MS) waiting.resolve();
            return timer;
        }) as typeof setTimeout);
        return { promise: waiting.promise, restore: () => spy.mockRestore() };
    }

    it("finishes a callback-free send after the owner's socket closes", async () => {
        const before = bodies.length;
        const h = await tail(NO_GENERATION_HOOKS);
        try {
            await h.owner.close();
            vi.setSystemTime(Date.now() + 2_500);
            h.release.resolve();
            await harness.generationJobs.drain();
            const chat = await readChat(h.chaId);
            expect(texts(chat)).toEqual(["user:q", "char:Original reply"]);
            expect(harness.generationJobs.status(h.id, h.creatorId)?.terminal).toMatchObject({
                type: "done",
                messageId: chat.data.message[1].chatId,
            });
            expect(bodies).toHaveLength(before + 1);
        } finally {
            await h.close();
        }
    });

    it("ends before calling the provider when nobody can answer replacerbeforeRequest", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        try {
            await withSettings({ useStreaming: false }, async () => {
                const chaId = await seedCharacter({ name: "Ann" });
                const before = bodies.length;
                const id = await admitSend(chaId, chaId, {
                    ...NO_GENERATION_HOOKS,
                    replacers: { beforeRequest: true, afterRequest: false },
                });
                await vi.advanceTimersByTimeAsync(2_500);
                await harness.generationJobs.drain();
                expect(harness.generationJobs.status(id, chaId)?.terminal).toMatchObject({
                    type: "error",
                    message: expect.stringMatching(/replacerbeforeRequest.*disconnected/),
                });
                expect(bodies).toHaveLength(before);
                expect(texts(await readChat(chaId))).toEqual(["user:q"]);
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it("saves a disconnected plugin provider's partial reply and releases its lock and chat slot", async () => {
        const modelId = "pluginmodel:::prov";
        const profiles = await single("modelProfiles");
        const setProfiles = async (data: unknown) => {
            const current = await single("modelProfiles");
            expect(
                (await batch({ ops: [{ kind: "modelProfiles", id: "main", baseRevision: current.revision, data }] }))
                    .status,
            ).toBe(200);
        };
        await setProfiles([{ ...profiles.data[0], modelId }, ...profiles.data.slice(1)]);
        try {
            const h = await tail({
                ...NO_GENERATION_HOOKS,
                providers: [
                    {
                        name: "prov",
                        model: {
                            id: modelId,
                            internalID: modelId,
                            name: "prov",
                            shortName: "prov",
                            fullName: "prov",
                            provider: LLMProvider.AsIs,
                            format: LLMFormat.Plugin,
                            flags: [LLMFlags.hasStreaming, LLMFlags.hasFullSystemPrompt],
                            parameters: [],
                            tokenizer: LLMTokenizer.Unknown,
                        },
                    },
                ],
            });
            try {
                await h.owner.until((events) => callbacks(events, "provider").length > 0 || !!terminal(events));
                const [callback] = callbacks(h.owner.events, "provider");
                expect(callback).toBeDefined();
                h.owner.ws.send(JSON.stringify({ type: "chunk", id: callback.id, text: "Unfinished reply" }));
                await h.owner.until((events) =>
                    events.some((event) => event.type === "chunk" && event.text === "Unfinished reply"),
                );
                expect(texts(await readChat(h.chaId))).not.toContain("char:Unfinished reply");
                await h.owner.close();
                // Reattach after absence expires, without ticking the stream checkpoint timer.
                vi.setSystemTime(Date.now() + 2_500);
                const returned = await h.follow();
                await returned.until((events) => !!terminal(events));
                expect(terminal(returned.events)).toMatchObject({
                    type: "error",
                    message: expect.stringContaining("provider callback disconnected"),
                });
                const chat = await readChat(h.chaId);
                expect(texts(chat)).toEqual(["user:q", "char:Unfinished reply"]);
                expect(await clientSetText(h.chaId, chat.data.message[1].chatId, "recovered")).toBe(200);
                // Admission of another ordinary send exercises the slot independently of the row lock.
                const next = await admitSend(h.chaId, h.creatorId, NO_GENERATION_HOOKS);
                expect(next).not.toBe(h.id);
                harness.generationJobs.abort(next, h.creatorId);
                await harness.generationJobs.drain();
            } finally {
                await h.close();
            }
        } finally {
            await setProfiles(profiles.data);
        }
    });

    it("rescues an undelivered listener on takeover and finishes without skipped hooks", async () => {
        const h = await tail({ ...NO_GENERATION_HOOKS, chatOutput: true });
        try {
            await h.owner.close();
            const waiting = nextAbsentCallback();
            h.release.resolve();
            await waiting.promise;
            waiting.restore();
            const worker = await h.take();
            await worker.until((events) => callbacks(events, "chatOutput").length === 1);
            const callback = callbacks(worker.events, "chatOutput")[0];
            expect(callback).not.toHaveProperty("replay");
            worker.ws.send(JSON.stringify({ type: "answer", id: callback.id, outcome: "answered", value: true }));
            await worker.until((events) => !!terminal(events));
            expect(terminal(worker.events)).toMatchObject({ type: "done" });
            expect(terminal(worker.events)).not.toHaveProperty("skipped");
            expect(terminal(worker.events)).not.toHaveProperty("missed");
            expect(texts(await readChat(h.chaId))).toEqual(["user:q", "char:Original reply"]);
        } finally {
            await h.close();
        }
    });

    it("records a delivered disconnected listener as missed in both terminal views", async () => {
        const h = await tail({ ...NO_GENERATION_HOOKS, chatOutput: true });
        try {
            h.release.resolve();
            await h.owner.until((events) => callbacks(events, "chatOutput").length === 1);
            const callback = callbacks(h.owner.events, "chatOutput")[0];
            const worker = await h.take();
            expect(worker.events[0]).toMatchObject({ type: "handoff", owner: "other", pending: true });
            await h.owner.close();
            await vi.advanceTimersByTimeAsync(2_500);
            await worker.until((events) => !!terminal(events));
            const creator = await h.follow();
            await creator.until((events) => !!terminal(events));
            for (const events of [worker.events, creator.events]) {
                expect(terminal(events)).toMatchObject({
                    type: "done",
                    missed: [{ name: "chatOutput", payload: callback.payload }],
                });
                expect(terminal(events)).not.toHaveProperty("skipped");
            }
            expect(callbacks(worker.events)).toEqual([]);
            expect((await api(`/api/generations/${h.id}?clientId=${h.creatorId}`)).body.terminal.missed).toEqual([
                { name: "chatOutput", payload: callback.payload },
            ]);
        } finally {
            await h.close();
        }
    });

    it("records an undelivered disconnected listener as skipped without a missed list", async () => {
        const h = await tail({ ...NO_GENERATION_HOOKS, chatOutput: true });
        try {
            await h.owner.close();
            const waiting = nextAbsentCallback();
            h.release.resolve();
            await waiting.promise;
            waiting.restore();
            await vi.advanceTimersByTimeAsync(2_500);
            await harness.generationJobs.drain();
            const creator = await h.follow();
            await creator.until((events) => !!terminal(events));
            const reply = (await readChat(h.chaId)).data.message.at(-1);
            expect(terminal(creator.events)).toMatchObject({
                type: "done",
                skipped: [{ name: "chatOutput", payload: { messageId: reply.chatId, speakerId: h.chaId } }],
            });
            expect(terminal(creator.events)).not.toHaveProperty("missed");
            expect(callbacks(h.owner.events)).toEqual([]);
        } finally {
            await h.close();
        }
    });

    it("keeps the completed text when the old editoutput disconnects and gives only the following listener to the worker", async () => {
        const h = await tail({ ...NO_GENERATION_HOOKS, scripts: ["editoutput"], chatOutput: true });
        try {
            h.release.resolve();
            await h.owner.until((events) => callbacks(events, "editoutput").length === 1);
            const worker = await h.take();
            expect(worker.events[0]).toMatchObject({ owner: "other", pending: true });
            await h.owner.close();
            await vi.advanceTimersByTimeAsync(2_500);
            await worker.until((events) => callbacks(events, "chatOutput").length === 1);
            expect(callbacks(worker.events).map((event) => event.name)).toEqual(["chatOutput"]);
            const callback = callbacks(worker.events)[0];
            expect(callback).not.toHaveProperty("replay");
            worker.ws.send(JSON.stringify({ type: "answer", id: callback.id, outcome: "answered", value: true }));
            await worker.until((events) => !!terminal(events));
            expect(texts(await readChat(h.chaId))).toEqual(["user:q", "char:Original reply"]);
            expect(terminal(worker.events)).toMatchObject({ type: "done", skipped: [{ name: "editoutput" }] });
        } finally {
            await h.close();
        }
    });

    it("ends a disconnected body interceptor before promoting a pending takeover", async () => {
        const h = await tail({ ...NO_GENERATION_HOOKS, interceptors: true });
        try {
            await h.owner.until((events) => callbacks(events, "bodyIntercepter").length === 1);
            const worker = await h.take();
            expect(worker.events[0]).toMatchObject({ owner: "other", pending: true });
            await h.owner.close();
            await vi.advanceTimersByTimeAsync(2_500);
            await worker.until((events) => !!terminal(events));
            await vi.advanceTimersByTimeAsync(1);
            await worker.fence();
            expect(terminal(worker.events)).toMatchObject({
                type: "error",
                message: expect.stringContaining("disconnected"),
            });
            expect(
                worker.events.filter((event) => event.type === "handoff").every((event) => event.owner === "other"),
            ).toBe(true);
            expect(callbacks(worker.events)).toEqual([]);
            expect((await api(`/api/generations/${h.id}?clientId=${h.creatorId}`)).body).not.toHaveProperty(
                "handedOff",
            );
        } finally {
            await h.close();
        }
    });
});

describe("held completion delivery", () => {
    const holdMs = 1_000;
    beforeAll(async () => {
        // The hold manager captures its timers at construction. Reuse the seeded database,
        // but build this server under the same fake clock that drives the tail and deadlines.
        await stopServer();
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        await startServer();
        await subscribePush();
    });
    afterAll(async () => {
        // Other suites may run next. Their server must not retain this suite's clock.
        try {
            await api("/api/push/subscription", {
                method: "DELETE",
                body: JSON.stringify({ endpoint: PUSH_ENDPOINT }),
            });
            await stopServer();
        } finally {
            vi.useRealTimers();
        }
        await startServer();
    });

    const release = (requestId: string) => api("/api/generations/completion-release", json({ requestId }));
    const expectedNotice = (chaId: string, name: string) => ({
        chaId,
        chatId: "k",
        title: "Risuai",
        body: `${name}'s message has been processed.`,
        url: `/chat/${chaId}/k`,
        tag: notifications.completionNotificationTag(chaId, "k"),
    });
    const expectedPush = (chaId: string, name: string) => ({
        title: "Risuai",
        body: `${name}'s message has been processed.`,
        url: `/chat/${chaId}/k`,
        tag: notifications.completionNotificationTag(chaId, "k"),
        icon: "/logo_192.png",
        badge: "/logo_192.png",
    });

    it("includes the final write in an ordinary push but omits a revision when a tail callback is still pending", async () => {
        await withSettings({ notification: true, useStreaming: false }, async () => {
            const chaId = await seedCharacter({ name: "Ann" });
            pushes.length = 0;
            providerState.answers = [{ chunks: ["Finished reply."] }];
            const { terminal } = await job("send", chaId);
            expect(terminal?.type).toBe("done");
            expect(JSON.parse(pushes[0].payload)).toEqual({
                ...expectedPush(chaId, "Ann"),
                revision: (await readChat(chaId)).revision,
            });

            const image = await seedCharacter({ name: "Bob", extra: { viewScreen: "imggen" } });
            providerState.answers = [{ chunks: ["Waiting for an image."] }];
            let earlyPush: string | undefined;
            await job(
                "send",
                image,
                {},
                {
                    answerCallback: (event) => {
                        if (event.name === "imggen") earlyPush = pushes[1]?.payload;
                        return { outcome: "answered", value: true };
                    },
                },
            );
            expect(JSON.parse(earlyPush ?? "null")).toEqual(expectedPush(image, "Bob"));
            expect(pushes).toHaveLength(2);
        });
    });

    it("keeps Web Push held through a long tail callback while sending the tab notice, then delivers on release", async () => {
        await withSettings({ notification: true, useStreaming: false }, async () => {
            const chaId = await seedCharacter({ name: "Ann", extra: { viewScreen: "imggen" } });
            const requestId = `held-${chaId}`;
            const entered = withResolvers<void>();
            const finish = withResolvers<void>();
            pushes.length = 0;
            providerState.answers = [{ chunks: ["Finished reply."] }];
            const pending = job(
                "send",
                chaId,
                { completionHoldMs: holdMs },
                {
                    requestId,
                    answerCallback: async (event) => {
                        if (event.name === "imggen") {
                            entered.resolve();
                            await finish.promise;
                        }
                        return { outcome: "answered", value: true };
                    },
                },
            );
            try {
                await entered.promise;
                expect(notices(harness.ownerEvents, "notification").map((event) => event.payload)).toEqual([
                    expectedNotice(chaId, "Ann"),
                ]);
                expect(pushes).toEqual([]);
                await vi.advanceTimersByTimeAsync(holdMs * 3);
                expect(harness.ownerEvents.some((event) => event.type === "done" || event.type === "error")).toBe(
                    false,
                );
                expect(pushes).toEqual([]);
            } finally {
                finish.resolve();
                await pending;
            }
            const result = await pending;
            expect(result.terminal?.type).toBe("done");
            expect(pushes).toEqual([]);
            expect(await release(requestId)).toEqual({ status: 200, body: { released: true } });
            await vi.advanceTimersByTimeAsync(0);
            expect(pushes.map(({ endpoint, payload }) => ({ endpoint, payload: JSON.parse(payload) }))).toEqual([
                {
                    endpoint: PUSH_ENDPOINT,
                    payload: { ...expectedPush(chaId, "Ann"), revision: (await readChat(chaId)).revision },
                },
            ]);
            expect(await release(requestId)).toEqual({ status: 200, body: { released: false } });
            await vi.advanceTimersByTimeAsync(holdMs);
            expect(pushes).toHaveLength(1);
        });
    });

    it("holds and sends nothing when Stop arrives before the completion notification", async () => {
        await withSettings({ notification: true, useStreaming: false }, async () => {
            const chaId = await seedCharacter({ name: "Stopped" });
            const requestId = `stopped-${chaId}`;
            const entered = withResolvers<void>();
            const finish = withResolvers<void>();
            pushes.length = 0;
            providerState.answers = [{ chunks: ["Reply before Stop."] }];
            const pending = job(
                "send",
                chaId,
                { completionHoldMs: holdMs },
                {
                    requestId,
                    hooks: { ...NO_GENERATION_HOOKS, chatOutput: true },
                    answerCallback: async (event) => {
                        if (event.name === "chatOutput") {
                            entered.resolve();
                            await finish.promise;
                        }
                        return { outcome: "answered", value: true };
                    },
                },
            );
            try {
                await entered.promise;
                expect(notices(harness.ownerEvents, "notification")).toEqual([]);
                expect((await api("/api/generations/cancel", json({ requestId, clientId: "tab" }))).status).toBe(200);
                const result = await pending;
                expect(result.terminal).toMatchObject({ type: "error", reason: "aborted", status: 499 });
                expect(notices(result.events, "notification")).toEqual([]);
                expect(await release(requestId)).toEqual({ status: 200, body: { released: false } });
                await vi.advanceTimersByTimeAsync(holdMs * 2);
                expect(pushes).toEqual([]);
            } finally {
                finish.resolve();
                const result = await pending;
                // Stop closed the socket while chatOutput was waiting. Free this tab's next callback.
                if (result.terminal?.type === "error" && result.terminal.reason === "aborted") {
                    await drainChatOutput(result);
                }
            }
        });
    });
});
