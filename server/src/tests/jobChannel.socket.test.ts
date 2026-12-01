// @vitest-environment node
import type http from "node:http";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket as WsSocket } from "ws";
import type { CallbackResult, GenerationEvent, HydrationReceipt, QuestionResult } from "../../../shared/jobs.ts";
import { NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import type { RunningJob } from "../jobs/generationJobs.ts";
import {
    allowListenerOrigin,
    createSigner,
    createTestServer,
    json,
    waitFor,
    type TestServerOptions,
} from "./testSupport.ts";

afterEach(() => {
    vi.useRealTimers();
});

describe("the registry over a real socket", () => {
    type Step = (job: RunningJob) => void | Promise<void>;
    let server: ReturnType<typeof createTestServer> | undefined;
    let node: http.Server | undefined;
    let base = "";
    let epoch = "";
    let signer: Awaited<ReturnType<typeof createSigner>>;
    /** The chat's binding: the default records' ids, which every job names. */
    let bound = { presetId: "", modelPresetId: "", personaId: "" };
    let steps: Step[] = [];
    let wake: (() => void) | null = null;

    const runner = async (job: RunningJob) => {
        job.signal.addEventListener("abort", () => wake?.());
        for (;;) {
            if (steps.length === 0) {
                if (job.signal.aborted) {
                    return;
                }
                await new Promise<void>((resolve) => {
                    wake = resolve;
                });
                continue;
            }
            const step = steps.shift()!;
            if ((await step(job)) === ("end" as never)) {
                if (!job.signal.aborted) {
                    job.emit({ type: "done", revision: null });
                }
                return;
            }
        }
    };
    const step = (fn: Step) => {
        steps.push(fn);
        wake?.();
        wake = null;
    };

    afterEach(async () => {
        steps = [];
        wake = null;
        await server?.close();
        server = undefined;
        if (node) {
            node.closeAllConnections();
            await new Promise((resolve) => node?.close(resolve));
            node = undefined;
        }
        vi.restoreAllMocks();
    });

    async function listen(options: TestServerOptions = {}) {
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
        server = createTestServer({ password: "pw", generationRunner: runner, ...options });
        const started = serve({ fetch: server.app.fetch, port: 0, hostname: "127.0.0.1" }) as http.Server;
        node = started;
        await new Promise<void>((resolve) => started.once("listening", () => resolve()));
        allowListenerOrigin(started);
        server.context.attachWebSocket(started);
        base = `http://127.0.0.1:${(started.address() as { port: number }).port}`;
        signer = await createSigner();
        await fetch(`${base}/api/login`, json({ password: "pw", publicKey: signer.publicJwk }));
        epoch = ((await (await request("/api/resources/ui")).json()) as { epoch: string }).epoch;
        const firstId = async (kind: string) =>
            ((await (await request(`/api/resources/${kind}/main`)).json()) as { data: { id: string }[] }).data[0].id;
        bound = {
            presetId: await firstId("presets"),
            modelPresetId: await firstId("modelPresets"),
            personaId: await firstId("personas"),
        };
        const seeded = await request(
            "/api/resources/batch",
            json({
                ops: [{ kind: "characters", id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: null,
                        ops: [
                            {
                                op: "create",
                                chat: {
                                    name: "K",
                                    modelPresetId: bound.modelPresetId,
                                    promptPresetId: bound.presetId,
                                    bindedPersona: bound.personaId,
                                    message: [{ role: "user", data: "hi", chatId: "u" }],
                                },
                            },
                        ],
                    },
                ],
            }),
        );
        expect(seeded.status).toBe(200);
    }

    async function request(url: string, init: RequestInit = {}) {
        return fetch(`${base}${url}`, {
            ...init,
            headers: {
                "risu-auth": await signer.jwt(),
                "x-resource-epoch": epoch,
                ...((init.headers as Record<string, string>) ?? {}),
            },
        });
    }
    const chatRevision = async () =>
        (
            (await (await request("/api/resources/read", json({ chats: [{ characterId: "c", id: "k" }] }))).json()) as {
                chats: { revision: string }[];
            }
        ).chats[0].revision;
    const create = async (hooks: unknown = { ...NO_GENERATION_HOOKS, scripts: ["editoutput"] }) => {
        const res = await request(
            "/api/generations",
            json({
                kind: "command",
                // A command job carries what it runs; the fake runner here never reads it.
                command: { type: "button", data: "" },
                clientId: "tab",
                ...(hooks === undefined ? {} : { hooks }),
                context: {
                    characterId: "c",
                    chatId: "k",
                    ...bound,
                    mode: "normal",
                    input: "",
                    chatRevision: await chatRevision(),
                },
            }),
        );
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };

    type Client = {
        events: GenerationEvent[];
        send(message: unknown): void;
        close(): void;
        /** The next event of `type` not taken yet. */
        next<T extends GenerationEvent["type"]>(type: T): Promise<Extract<GenerationEvent, { type: T }>>;
    };
    async function connect(jobId: string, attach = Date.now()): Promise<Client> {
        const ws = new WebSocket(
            `${base.replace("http", "ws")}/api/generations/${jobId}/ws?risu-auth=${encodeURIComponent(
                await signer.jwt(),
            )}&clientId=tab&attach=${attach}`,
        );
        const events: GenerationEvent[] = [];
        const taken = new Set<GenerationEvent>();
        ws.onmessage = (message) => {
            const event = JSON.parse(String(message.data)) as GenerationEvent;
            if (event.type !== "ping") {
                events.push(event);
            }
        };
        ws.onerror = () => {};
        await new Promise<void>((resolve) => (ws.onopen = () => resolve()));
        return {
            events,
            send: (message) => ws.send(JSON.stringify(message)),
            close: () => ws.close(),
            async next(type) {
                let found: GenerationEvent | undefined;
                await waitFor(() => {
                    found = events.find((event) => event.type === type && !taken.has(event));
                    return found !== undefined;
                });
                taken.add(found!);
                return found as never;
            },
        };
    }
    /** The owner socket on the `ws` client, whose reads can be paused (`ws.pause()`). */
    async function connectStale(jobId: string, attach: number) {
        const ws = new WsSocket(
            `${base.replace("http", "ws")}/api/generations/${jobId}/ws?risu-auth=${encodeURIComponent(
                await signer.jwt(),
            )}&clientId=tab&attach=${attach}`,
        );
        const events: GenerationEvent[] = [];
        const taken = new Set<GenerationEvent>();
        ws.on("message", (data) => {
            const event = JSON.parse(String(data)) as GenerationEvent;
            if (event.type !== "ping") {
                events.push(event);
            }
        });
        ws.on("error", () => {});
        await new Promise<void>((resolve) => ws.once("open", () => resolve()));
        return {
            ws,
            async next<T extends GenerationEvent["type"]>(type: T): Promise<Extract<GenerationEvent, { type: T }>> {
                let found: GenerationEvent | undefined;
                await waitFor(() => {
                    found = events.find((event) => event.type === type && !taken.has(event));
                    return found !== undefined;
                });
                taken.add(found!);
                return found as never;
            },
        };
    }
    const types = (events: GenerationEvent[]) => events.map((event) => event.type);

    /** Real socket events are latches; only the server clock and deadline timers are faked. */
    async function ownerSocket(jobId: string, stamp: number, negotiated = true) {
        const sends = vi.spyOn(WsSocket.prototype, "send");
        const ws = new WsSocket(
            `${base.replace("http", "ws")}/api/generations/${jobId}/ws?risu-auth=${encodeURIComponent(await signer.jwt())}&clientId=tab&attach=${stamp}${negotiated ? "&liveness=1" : ""}`,
        );
        const events: GenerationEvent[] = [];
        const waiters = new Set<() => void>();
        ws.on("message", (raw) => {
            events.push(JSON.parse(String(raw)));
            for (const notify of waiters) notify();
        });
        const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));
        let peer: WsSocket;
        try {
            await new Promise<void>((resolve, reject) => {
                ws.once("open", resolve);
                ws.once("error", reject);
            });
            // The attach's snapshot was sent before the client open event. Keep that real server
            // socket solely to await its frame/close events, including a delayed close handshake.
            peer = sends.mock.contexts.find((socket) => socket !== ws) as WsSocket;
            expect(peer).toBeDefined();
        } finally {
            sends.mockRestore();
        }
        const peerClosed = new Promise<void>((resolve) => peer.once("close", () => resolve()));
        return {
            ws,
            peer,
            events,
            closed,
            peerClosed,
            async until(predicate: (events: GenerationEvent[]) => boolean) {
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
            },
            async send(message: unknown) {
                const handled = new Promise<void>((resolve) => peer.once("message", () => resolve()));
                ws.send(JSON.stringify(message));
                await handled;
            },
            async close() {
                ws.resume();
                ws.close();
                await Promise.all([closed, peerClosed]);
            },
        };
    }

    const pendingState = <T>(promise: Promise<T>) =>
        Promise.race([promise, new Promise<"pending">((resolve) => setImmediate(() => resolve("pending")))]);

    async function waitingOwner(options: TestServerOptions = {}) {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        await listen({ generationOwnerSilentMs: 450, generationOwnerAbsentMs: 1_200, ...options });
        let expose!: (job: RunningJob) => void;
        const running = new Promise<RunningJob>((resolve) => {
            expose = resolve;
        });
        let settle!: (result: CallbackResult) => void;
        const result = new Promise<CallbackResult>((resolve) => {
            settle = resolve;
        });
        step(async (job) => {
            expose(job);
            settle(await job.channel.callback("editoutput", { text: "waiting" }, { timeoutMs: 300_000 }));
            return "end" as never;
        });
        const admittedAt = Date.now();
        const created = await create();
        expect(created.status).toBe(200);
        return { id: created.body.jobId as string, job: await running, result, admittedAt };
    }

    it.each(["timer", "late frame"] as const)(
        "drops a negotiated socket silent from attach at its deadline on %s before its close handshake",
        async (gate) => {
            const h = await waitingOwner();
            const owner = await ownerSocket(h.id, 1);
            await owner.until((events) => events.some((event) => event.type === "callback"));
            owner.ws.pause();
            try {
                if (gate === "timer") {
                    await vi.advanceTimersByTimeAsync(449);
                    expect(h.job.ownerAttached()).toBe(true);
                    await vi.advanceTimersByTimeAsync(1);
                } else {
                    vi.setSystemTime(h.admittedAt + 449);
                    expect(h.job.ownerAttached()).toBe(true);
                    // No timer runs: a late frame must not refresh the socket before checking silence.
                    vi.setSystemTime(h.admittedAt + 450);
                    await owner.send({ type: "pong", ts: Number.MAX_SAFE_INTEGER });
                }
                expect(owner.peer.readyState).toBe(WsSocket.CLOSING);
                expect(h.job.ownerAttached()).toBe(false);
                expect(await pendingState(h.result)).toBe("pending");
                await vi.advanceTimersByTimeAsync(1_199);
                expect(await pendingState(h.result)).toBe("pending");
                await vi.advanceTimersByTimeAsync(1);
                expect(await pendingState(h.result)).toMatchObject({ outcome: "disconnected" });
            } finally {
                await owner.close();
            }
        },
    );

    it("keeps a negotiated owner that answers pings and counts silence from its last frame using server time", async () => {
        const h = await waitingOwner({ generationOwnerSilentMs: 45_000 });
        const job = h.job;
        const owner = await ownerSocket(h.id, 1);
        try {
            for (let heartbeat = 1; heartbeat <= 4; heartbeat++) {
                await vi.advanceTimersByTimeAsync(15_000);
                expect(job.ownerAttached()).toBe(true);
                await owner.until((events) => events.filter((event) => event.type === "ping").length === heartbeat);
                const ping = owner.events.filter((event) => event.type === "ping").at(-1)!;
                await owner.send({ type: "pong", ts: ping.ts });
                expect(job.ownerAttached()).toBe(true);
            }
            const lastFrameAt = Date.now();
            // The timestamp is opaque to the server; a stale value still counts as a frame now.
            vi.setSystemTime(lastFrameAt + 44_999);
            await owner.send({ type: "pong", ts: -1 });
            vi.setSystemTime(lastFrameAt + 45_000);
            expect(job.ownerAttached()).toBe(true);
            expect(owner.peer.readyState).toBe(WsSocket.OPEN);
        } finally {
            await owner.close();
        }
    });

    it("keeps a legacy socket as an owner despite silence beyond both liveness allowances", async () => {
        const h = await waitingOwner();
        const owner = await ownerSocket(h.id, 1, false);
        await owner.until((events) => events.some((event) => event.type === "callback"));
        try {
            vi.setSystemTime(h.admittedAt + 450 + 1_200);
            await vi.advanceTimersByTimeAsync(1_650);
            expect(h.job.ownerAttached()).toBe(true);
            expect(owner.peer.readyState).toBe(WsSocket.OPEN);
            const callback = owner.events.find((event) => event.type === "callback")!;
            await owner.send({ type: "answer", id: callback.id, outcome: "answered", value: "still here" });
            expect(await pendingState(h.result)).toEqual({ outcome: "answered", value: "still here" });
        } finally {
            await owner.close();
        }
    });

    it("does not start absence when a superseded socket closes after its replacement attached", async () => {
        const h = await waitingOwner();
        const first = await ownerSocket(h.id, 1, false);
        await first.until((events) => events.some((event) => event.type === "callback"));
        first.ws.pause();
        const second = await ownerSocket(h.id, 2, false);
        await second.until((events) => events.some((event) => event.type === "callback"));
        try {
            first.ws.resume();
            await first.peerClosed;
            vi.setSystemTime(h.admittedAt + 1_201);
            const callback = second.events.find((event) => event.type === "callback")!;
            expect(callback.replay).toBe(true);
            await second.send({ type: "answer", id: callback.id, outcome: "answered", value: "replacement" });
            expect(await pendingState(h.result)).toEqual({ outcome: "answered", value: "replacement" });
        } finally {
            await first.close();
            await second.close();
        }
    });

    it.each(["first attach", "reattach"] as const)(
        "settles expired absence before a late %s can replay or revive a callback",
        async (attach) => {
            const h = await waitingOwner();
            let absentAt = h.admittedAt;
            if (attach === "reattach") {
                const first = await ownerSocket(h.id, 1, false);
                await first.until((events) => events.some((event) => event.type === "callback"));
                vi.setSystemTime(h.admittedAt + 100);
                await first.close();
                absentAt = Date.now();
            }
            // Timers remain unfired: attach must expire the old absence before clearing it.
            vi.setSystemTime(absentAt + 1_200);
            const late = await ownerSocket(h.id, 2, false);
            try {
                expect(await pendingState(h.result)).toMatchObject({ outcome: "disconnected" });
                // A round trip ensures all frames from the attach have been delivered.
                await late.send({ type: "pong", ts: 0 });
                expect(late.events.filter((event) => event.type === "callback")).toEqual([]);
            } finally {
                await late.close();
            }
        },
    );

    it("answers 400 for a malformed hook list and admits a job without one", async () => {
        await listen();
        expect(await create({ ...NO_GENERATION_HOOKS, scripts: "editoutput" })).toMatchObject({
            status: 400,
            body: { error: expect.stringContaining("hooks.scripts") },
        });
        expect(await create("x")).toMatchObject({ status: 400, body: { error: "hooks must be an object" } });
        step(() => "end" as never);
        expect((await create(undefined)).status).toBe(200);
    });

    it("delivers a callback requested before the owner attaches as a first delivery, hydrated right before it, and takes its answer", async () => {
        await listen();
        const outcome: { result?: CallbackResult; receipts?: HydrationReceipt[] } = {};
        let requested!: () => void;
        const callbackRequested = new Promise<void>((resolve) => {
            requested = resolve;
        });
        step(async (job) => {
            outcome.receipts = job.emitRecords({ refs: [{ kind: "characters", id: "c" }] });
            const callback = job.channel.callback("editoutput", { text: "early" });
            requested();
            outcome.result = await callback;
            return "end" as never;
        });
        const { body } = await create();
        const jobId = body.jobId as string;
        // The owner attaches only once the job has requested its callback.
        await callbackRequested;
        const owner = await connect(jobId);
        const callback = await owner.next("callback");
        expect(callback.replay).toBeUndefined();
        expect(callback).toMatchObject({ jobId, name: "editoutput", payload: { text: "early" } });
        // The owner's role, the attach snapshot (the job chat as a `chatPatch` while the job runs, and
        // the character the job sent), then the barrier's fresh hydration of both (the chat whole: the
        // client's barrier re-applies a remembered whole copy once its local work settled), then the
        // callback carrying their receipts.
        const index = owner.events.indexOf(callback);
        expect(types(owner.events.slice(0, index))).toEqual([
            "handoff",
            "chatPatch",
            "resource",
            "resource",
            "resource",
        ]);
        expect(owner.events[0]).toEqual({ type: "handoff", epoch, owner: "self" });
        const hydrated = owner.events.slice(index - 2, index) as Extract<GenerationEvent, { type: "resource" }>[];
        expect(callback.revisions).toEqual(
            hydrated.map((event) => ({
                kind: event.kind,
                id: event.id,
                ...(event.characterId !== undefined ? { characterId: event.characterId } : {}),
                revision: event.revision,
            })),
        );
        expect(callback.revisions.map((entry) => entry.kind)).toEqual(["chats", "characters"]);
        expect(outcome.receipts).toEqual([{ kind: "characters", id: "c", revision: callback.revisions[1].revision }]);
        owner.send({ type: "answer", id: callback.id, outcome: "answered", value: "EARLY" });
        await owner.next("done");
        expect(outcome.result).toEqual({ outcome: "answered", value: "EARLY" });
        expect(types(owner.events).filter((type) => type === "cancel")).toEqual([]);
    });

    it("hands an aux request of a callback the job's targets as they are now, a presetChain pick included, as a detached copy", async () => {
        await listen();
        const outcome: { result?: CallbackResult } = {};
        step(async (job) => {
            job.setCallbackPreset!("picked");
            outcome.result = await job.channel.callback("editoutput", { text: "x" });
            return "end" as never;
        });
        const { body } = await create();
        const jobId = body.jobId as string;
        const owner = await connect(jobId);
        const callback = await owner.next("callback");
        expect(callback.targets).toEqual({ chatRef: { chaId: "c", chatId: "k" }, ...bound, presetId: "picked" });
        const settled = vi.fn();
        const parent = server!.context.generationJobs.parentCallback(jobId, "tab", callback.id, settled)!;
        expect(parent).not.toBeNull();
        expect(parent.targets).toEqual({ chatRef: { chaId: "c", chatId: "k" }, ...bound, presetId: "picked" });
        parent.targets.presetId = "mutated";
        const again = server!.context.generationJobs.parentCallback(jobId, "tab", callback.id, () => {})!;
        expect(again.targets.presetId).toBe("picked");
        // Another client, an unknown callback: none.
        expect(server!.context.generationJobs.parentCallback(jobId, "other", callback.id, () => {})).toBeNull();
        expect(server!.context.generationJobs.parentCallback(jobId, "tab", "nope", () => {})).toBeNull();
        parent.unwatch();
        again.unwatch();
        owner.send({ type: "answer", id: callback.id, outcome: "answered", value: "X" });
        await owner.next("done");
        expect(outcome.result).toEqual({ outcome: "answered", value: "X" });
        expect(settled).not.toHaveBeenCalled();
    });

    it("re-sends a pending question on a reconnect as a replay, ignores the superseded socket's answer, and times out with a cancel", async () => {
        await listen();
        const outcome: { first?: QuestionResult; second?: QuestionResult } = {};
        step(async (job) => {
            outcome.first = await job.channel.ask({ kind: "alertConfirm", payload: { message: "again?" } });
            outcome.second = await job.channel.ask(
                { kind: "alertInput", payload: { message: "x" } },
                { timeoutMs: 300 },
            );
            return "end" as never;
        });
        const jobId = (await create()).body.jobId as string;
        // The server closes a superseded socket (4001); the spy keeps the server side of it.
        const closes = vi.spyOn(WsSocket.prototype, "close");
        const first = await connectStale(jobId, 1);
        try {
            const q1 = await first.next("question");
            // The first socket stops reading, so it never sees the server's close frame and stays open:
            // its answer below really reaches the server after the second attach.
            first.ws.pause();
            const second = await connect(jobId, 2);
            const q2 = await second.next("question");
            expect(q2).toEqual({ ...q1, replay: true });
            const supersededAt = closes.mock.calls.findIndex(([code]) => code === 4001);
            expect(supersededAt).toBeGreaterThanOrEqual(0);
            const superseded = closes.mock.contexts[supersededAt] as WsSocket;
            // Registered after the job's own message listener, so it runs once that one handled the frame.
            const handled = new Promise<void>((resolve) => superseded.once("message", () => resolve()));
            first.ws.send(JSON.stringify({ type: "answer", id: q1.id, outcome: "answered", value: false }));
            await handled;
            // Every continuation of a taken answer has run by the next macrotask.
            await new Promise((resolve) => setImmediate(resolve));
            expect(outcome.first).toBeUndefined();
            first.ws.resume();
            second.send({ type: "answer", id: q1.id, outcome: "answered", value: true });
            await waitFor(() => outcome.first !== undefined);
            expect(outcome.first).toEqual({ outcome: "answered", value: true });
            const q3 = await second.next("question");
            const cancel = await second.next("cancel");
            expect(cancel.id).toBe(q3.id);
            await second.next("done");
            expect(outcome.second).toMatchObject({ outcome: "timedOut" });
            // The owner's role opens the attach; the job chat on the attach and at the end goes as a
            // `chatPatch` (the job's own chat events).
            expect(types(second.events)).toEqual([
                "handoff",
                "chatPatch",
                "question",
                "question",
                "cancel",
                "chatPatch",
                "done",
            ]);
            expect(second.events[0]).toEqual({ type: "handoff", epoch, owner: "self" });
        } finally {
            closes.mockRestore();
            first.ws.terminate();
        }
    });

    it("reports a disconnect for a question nobody could answer", async () => {
        await listen();
        const outcome: { result?: QuestionResult } = {};
        step(async (job) => {
            outcome.result = await job.channel.ask(
                { kind: "alertConfirm", payload: { message: "?" } },
                { timeoutMs: 200 },
            );
            return "end" as never;
        });
        await create();
        await waitFor(() => outcome.result !== undefined);
        expect(outcome.result).toMatchObject({ outcome: "disconnected" });
    });

    it("settles a pending request aborted with a cancel before the terminal, on DELETE and on a normal end", async () => {
        await listen();
        const outcome: { question?: QuestionResult; callback?: CallbackResult } = {};
        step(async (job) => {
            outcome.question = await job.channel.ask({ kind: "alertConfirm", payload: { message: "?" } });
        });
        const jobId = (await create()).body.jobId as string;
        const owner = await connect(jobId);
        const question = await owner.next("question");
        expect((await request(`/api/generations/${jobId}?clientId=tab`, { method: "DELETE" })).status).toBe(200);
        await owner.next("error");
        expect(outcome.question).toMatchObject({ outcome: "aborted" });
        expect(types(owner.events)).toEqual(["handoff", "chatPatch", "question", "cancel", "chatPatch", "error"]);
        expect(owner.events[0]).toEqual({ type: "handoff", epoch, owner: "self" });
        expect((owner.events[3] as { id: string }).id).toBe(question.id);

        // A runner that ends while its callback waits (once the owner has it): the callback is
        // aborted first.
        let release!: () => void;
        const delivered = new Promise<void>((resolve) => {
            release = resolve;
        });
        step(async (job) => {
            void job.channel.callback("editoutput", { text: "t" }).then((result) => {
                outcome.callback = result;
            });
            await delivered;
            return "end" as never;
        });
        const second = (await create()).body.jobId as string;
        const next = await connect(second);
        const callback = await next.next("callback");
        release();
        await next.next("done");
        expect(outcome.callback).toMatchObject({ outcome: "aborted" });
        // The owner's role, the attach's `chatPatch`, the barrier's whole chat before the callback, the
        // terminal `chatPatch`.
        expect(types(next.events)).toEqual([
            "handoff",
            "chatPatch",
            "resource",
            "callback",
            "cancel",
            "chatPatch",
            "done",
        ]);
        expect(next.events[0]).toEqual({ type: "handoff", epoch, owner: "self" });
        expect((next.events[4] as { id: string }).id).toBe(callback.id);
    });
});
