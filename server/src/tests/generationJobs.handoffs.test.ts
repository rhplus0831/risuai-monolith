// @vitest-environment node
import { EventEmitter } from "node:events";
import { Duplex } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { WebSocket as WsClient, WebSocketServer } from "ws";
import {
    NO_GENERATION_HOOKS,
    type GenerationEvent,
    type GenerationHooks,
    type GenerationNotice,
} from "../../../shared/jobs.ts";
import { validHooks } from "./jobChannelHarness.ts";
import { JOB_DONE_GRACE_MS, KEPT_OUTCOME_MS, type RunningJob } from "../jobs/generationJobs.ts";
import { withResolvers, m, group, begin, aborted, checkpoint, cleanups, setup } from "./generationJobsHarness.ts";

// The generation job registry (`server/src/jobs/generationJobs.ts`) in process, with a fake runner:
// generation ownership handoffs.

describe("generation ownership handoffs", () => {
    const hooks = { ...NO_GENERATION_HOOKS, scripts: ["editoutput" as const], chatOutput: true, interceptors: true };
    const clock = () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        vi.setSystemTime(0);
    };
    async function live(
        options: {
            preferred?: boolean;
            hooks?: GenerationHooks;
            receipts?: boolean;
            clientName?: (clientId: string) => string | undefined;
        } = {},
    ) {
        clock();
        const s = setup({ now: () => Date.now(), receipts: options.receipts, clientName: options.clientName });
        const entered = withResolvers<RunningJob>();
        const finish = withResolvers<void>();
        const completed = s.run(async (job) => {
            entered.resolve(job);
            await Promise.race([finish.promise, aborted(job)]);
        });
        cleanups.push(() => {
            finish.resolve();
        });
        const body = {
            kind: "send" as const,
            clientId: "tab",
            context: s.context(),
            hooks: options.hooks ?? hooks,
            requestId: "handoff-request",
            ...(options.preferred ? { handoff: "prefer" as const } : {}),
        };
        const created = s.jobs.create(body, s.store.epoch());
        if (!created.ok) throw new Error(JSON.stringify(created));
        const job = await entered.promise;
        const offer = (target?: string, clientId = "tab") =>
            s.jobs.handoff(job.id, { clientId, ...(target ? { target } : {}) }, s.store.epoch());
        const ticket = (clientId = "worker") => {
            const result = s.jobs.takeover(job.id, { clientId }, s.store.epoch());
            if (!result.ok) throw new Error(JSON.stringify(result));
            return result.body.ticket;
        };
        const take = async (clientId = "worker", query = "&hydration=patch") =>
            s.follow(job.id, clientId, `&ticket=${ticket(clientId)}${query}`);
        return { ...s, job, body, offer, ticket, take, finish, completed };
    }
    const roles = (events: GenerationEvent[]) => events.filter((event) => event.type === "handoff");
    it("looks up live and kept requests, preserving handoff history after the creator takes the job back", async () => {
        const h = await live({ preferred: true, receipts: true });
        const requestId = h.body.requestId;
        expect(h.jobs.requestJob(requestId)).toEqual({ jobId: h.job.id, everHandedOff: false });
        const worker = await h.take();
        await worker.fence();
        expect(h.jobs.requestJob(requestId)).toEqual({ jobId: h.job.id, everHandedOff: true });
        expect(h.offer("tab", "worker")).toMatchObject({ ok: true });
        const creator = await h.take("tab");
        await creator.fence();
        expect(h.jobs.status(h.job.id, "tab")).not.toHaveProperty("handedOff");
        expect(h.jobs.requestJob(requestId)).toEqual({ jobId: h.job.id, everHandedOff: true });

        h.job.emit({ type: "done", revision: h.revision() });
        h.finish.resolve();
        await h.completed;
        await worker.close();
        await creator.close();
        h.jobs.startGc();
        await vi.advanceTimersByTimeAsync(JOB_DONE_GRACE_MS + 30_000);
        expect(h.jobs.status(h.job.id, "tab")).toMatchObject({ kept: true });
        expect(h.jobs.requestJob(requestId)).toEqual({ jobId: h.job.id, everHandedOff: true });

        await vi.advanceTimersByTimeAsync(KEPT_OUTCOME_MS);
        expect(h.receipts!.readByRequest(requestId)).toMatchObject({ jobId: h.job.id });
        expect(h.jobs.requestJob(requestId)).toBeNull();
    });
    const callbacks = (events: GenerationEvent[]) => events.filter((event) => event.type === "callback");
    const chats = (events: GenerationEvent[]) =>
        events.filter((event) => event.type === "chatPatch" || (event.type === "resource" && event.kind === "chats"));
    const answer = async (
        socket: Awaited<ReturnType<ReturnType<typeof setup>["follow"]>>,
        id: string,
        value: unknown = "ok",
    ) => {
        socket.ws.send(JSON.stringify({ type: "answer", id, outcome: "answered", value }));
        await socket.fence();
    };

    /** Capture the real server transport so its queue can grow without allocating a large payload. */
    const followWithBuffer = async (h: Awaited<ReturnType<typeof live>>) => {
        const connected = withResolvers<WsClient>();
        const handleUpgrade = WebSocketServer.prototype.handleUpgrade;
        const upgrade = vi.spyOn(WebSocketServer.prototype, "handleUpgrade").mockImplementationOnce(function (
            this: WebSocketServer,
            req,
            socket,
            head,
            callback,
        ) {
            handleUpgrade.call(this, req, socket, head, (ws, request) => {
                connected.resolve(ws);
                callback(ws, request);
            });
        });
        try {
            const socket = await h.follow(h.job.id, "tab", "&liveness=1&hydration=patch");
            const serverSocket = await connected.promise;
            const buffered = vi.spyOn(serverSocket, "bufferedAmount", "get").mockReturnValue(0);
            cleanups.push(() => buffered.mockRestore());
            return { ...socket, buffered };
        } finally {
            upgrade.mockRestore();
        }
    };

    it("publishes absence only after ten seconds without an owner and closes it on return", async () => {
        const h = await live();
        const first = await h.follow(h.job.id);
        await first.fence();
        await first.close();
        await vi.advanceTimersByTimeAsync(9_999);
        expect(h.handoffs).toEqual([]);
        const returned = await h.follow(h.job.id);
        await returned.fence();
        await vi.advanceTimersByTimeAsync(1);
        expect(h.handoffs).toEqual([]);
        await returned.close();
        await vi.advanceTimersByTimeAsync(9_999);
        expect(h.jobs.handoffSnapshot()).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        const offer = {
            epoch: h.store.epoch(),
            jobId: h.job.id,
            characterId: "c",
            chatId: "k",
            state: "open",
            reason: "absent",
        };
        expect(h.jobs.handoffSnapshot()).toEqual([offer]);
        expect(h.handoffs).toEqual([{ type: "handoff", ...offer }]);
        await h.follow(h.job.id);
        expect(h.jobs.handoffSnapshot()).toEqual([]);
        expect(h.handoffs.at(-1)).toEqual({ type: "handoff", ...offer, state: "closed" });
    });

    it("replaces a preferred offer with an absent offer ten seconds after the owner leaves", async () => {
        const h = await live({ preferred: true });
        const creator = await h.follow(h.job.id);
        await creator.fence();
        const preferred = {
            epoch: h.store.epoch(),
            jobId: h.job.id,
            characterId: "c",
            chatId: "k",
            state: "open",
            reason: "preferred",
        };
        const absent = { ...preferred, reason: "absent" };

        await vi.advanceTimersByTimeAsync(10_001);
        expect(h.handoffs).toEqual([{ type: "handoff", ...preferred }]);
        expect(h.jobs.handoffSnapshot()).toEqual([preferred]);
        await creator.close();
        await vi.advanceTimersByTimeAsync(9_999);
        expect(h.handoffs).toEqual([{ type: "handoff", ...preferred }]);

        await vi.advanceTimersByTimeAsync(1);
        expect(h.handoffs).toEqual([
            { type: "handoff", ...preferred },
            { type: "handoff", ...preferred, state: "closed" },
            { type: "handoff", ...absent },
        ]);
        expect(h.jobs.handoffSnapshot()).toEqual([absent]);
    });

    it("counts an untargeted request's absent deadline from owner absence even when requested later", async () => {
        const h = await live();
        const creator = await h.follow(h.job.id);
        await creator.fence();
        await creator.close();
        await vi.advanceTimersByTimeAsync(4_000);
        const requested = {
            epoch: h.store.epoch(),
            jobId: h.job.id,
            characterId: "c",
            chatId: "k",
            state: "open",
            reason: "requested",
        };
        const absent = { ...requested, reason: "absent" };
        expect(h.offer()).toEqual({ ok: true, body: { offered: true } });

        await vi.advanceTimersByTimeAsync(5_999);
        expect(h.handoffs).toEqual([{ type: "handoff", ...requested }]);
        await vi.advanceTimersByTimeAsync(1);
        expect(h.handoffs).toEqual([
            { type: "handoff", ...requested },
            { type: "handoff", ...requested, state: "closed" },
            { type: "handoff", ...absent },
        ]);
        expect(h.jobs.handoffSnapshot()).toEqual([absent]);
    });

    it.each(["preferred", "requested"] as const)(
        "reopens an expired %s ticket as absent after the owner-absence deadline",
        async (reason) => {
            const h = await live({ preferred: reason === "preferred" });
            const creator = await h.follow(h.job.id);
            await creator.fence();
            if (reason === "requested") expect(h.offer()).toEqual({ ok: true, body: { offered: true } });
            const offer = {
                epoch: h.store.epoch(),
                jobId: h.job.id,
                characterId: "c",
                chatId: "k",
                state: "open",
                reason,
            };
            const absent = { ...offer, reason: "absent" };
            await creator.close();
            await vi.advanceTimersByTimeAsync(5_000);
            expect(h.ticket()).toEqual(expect.any(String));
            const reserved = [
                { type: "handoff", ...offer },
                { type: "handoff", ...offer, state: "closed" },
            ];

            // The claim survives the absent deadline at 10 s, until ticket expiry at 15 s.
            await vi.advanceTimersByTimeAsync(9_999);
            expect(h.handoffs).toEqual(reserved);
            expect(h.jobs.handoffSnapshot()).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            expect(h.handoffs).toEqual([...reserved, { type: "handoff", ...absent }]);
            expect(h.jobs.handoffSnapshot()).toEqual([absent]);
        },
    );

    it.each(["preferred", "requested"] as const)(
        "reopens an expired %s ticket with its reason before the deadline and turns it absent on time",
        async (reason) => {
            const h = await live({ preferred: reason === "preferred" });
            const creator = await h.follow(h.job.id);
            await creator.fence();
            if (reason === "requested") expect(h.offer()).toEqual({ ok: true, body: { offered: true } });
            const offer = {
                epoch: h.store.epoch(),
                jobId: h.job.id,
                characterId: "c",
                chatId: "k",
                state: "open",
                reason,
            };
            const absent = { ...offer, reason: "absent" };
            expect(h.ticket()).toEqual(expect.any(String));
            const reserved = [
                { type: "handoff", ...offer },
                { type: "handoff", ...offer, state: "closed" },
            ];
            await vi.advanceTimersByTimeAsync(5_000);
            await creator.close();

            // Ticket expiry at 10 s precedes the absent deadline at 15 s.
            await vi.advanceTimersByTimeAsync(4_999);
            expect(h.handoffs).toEqual(reserved);
            expect(h.jobs.handoffSnapshot()).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            const reopened = [...reserved, { type: "handoff", ...offer }];
            expect(h.handoffs).toEqual(reopened);

            await vi.advanceTimersByTimeAsync(4_999);
            expect(h.handoffs).toEqual(reopened);
            await vi.advanceTimersByTimeAsync(1);
            expect(h.handoffs).toEqual([
                ...reopened,
                { type: "handoff", ...offer, state: "closed" },
                { type: "handoff", ...absent },
            ]);
            expect(h.jobs.handoffSnapshot()).toEqual([absent]);
        },
    );

    it("replaces an unclaimed targeted request with an absent offer ten seconds after the owner leaves", async () => {
        const h = await live();
        const creator = await h.follow(h.job.id);
        await creator.fence();
        expect(roles(creator.events)).toEqual([{ type: "handoff", epoch: h.store.epoch(), owner: "self" }]);
        const offer = {
            epoch: h.store.epoch(),
            jobId: h.job.id,
            characterId: "c",
            chatId: "k",
            state: "open",
        };
        const requested = { ...offer, reason: "requested", target: "worker-b" };
        const absent = { ...offer, reason: "absent" };
        const refused = { ok: false, status: 409, body: { error: "handoffUnavailable" } };
        expect(h.offer("worker-b")).toEqual({ ok: true, body: { offered: true } });

        // A present owner keeps the request targeted even past one offer delay.
        await vi.advanceTimersByTimeAsync(10_001);
        expect(h.handoffs).toEqual([{ type: "handoff", ...requested }]);
        expect(h.jobs.handoffSnapshot()).toEqual([requested]);
        expect(h.jobs.takeover(h.job.id, { clientId: "worker-c" }, h.store.epoch())).toEqual(refused);
        expect(h.job.ownerAttached()).toBe(true);

        await creator.close();
        await vi.advanceTimersByTimeAsync(9_999);
        expect(h.handoffs).toEqual([{ type: "handoff", ...requested }]);
        expect(h.jobs.handoffSnapshot()).toEqual([requested]);
        expect(h.jobs.takeover(h.job.id, { clientId: "worker-c" }, h.store.epoch())).toEqual(refused);

        await vi.advanceTimersByTimeAsync(1);
        expect(h.handoffs).toEqual([
            { type: "handoff", ...requested },
            { type: "handoff", ...requested, state: "closed" },
            { type: "handoff", ...absent },
        ]);
        expect(h.jobs.handoffSnapshot()).toEqual([absent]);
        const ticket = h.ticket("worker-c");
        const worker = await h.follow(h.job.id, "worker-c", `&ticket=${ticket}`);
        await worker.fence();
        expect(roles(worker.events)).toEqual([{ type: "handoff", epoch: h.store.epoch(), owner: "self" }]);
        expect(h.job.ownerAttached()).toBe(true);
        expect(h.jobs.handoffSnapshot()).toEqual([]);
        expect(h.handoffs.at(-1)).toEqual({ type: "handoff", ...absent, state: "closed" });
    });

    it("gives a targeted request during a long absence a full window and preserves its reserved ticket until expiry", async () => {
        const h = await live();
        const creator = await h.follow(h.job.id);
        await creator.fence();
        await creator.close();
        await vi.advanceTimersByTimeAsync(20_000);
        const offer = {
            epoch: h.store.epoch(),
            jobId: h.job.id,
            characterId: "c",
            chatId: "k",
            state: "open",
        };
        const requested = { ...offer, reason: "requested", target: "worker-b" };
        const absent = { ...offer, reason: "absent" };
        const refused = { ok: false, status: 409, body: { error: "handoffUnavailable" } };
        expect(h.jobs.handoffSnapshot()).toEqual([absent]);
        expect(h.offer("worker-b")).toEqual({ ok: true, body: { offered: true } });
        const opened = [
            { type: "handoff", ...absent },
            { type: "handoff", ...absent, state: "closed" },
            { type: "handoff", ...requested },
        ];

        await vi.advanceTimersByTimeAsync(9_999);
        expect(h.handoffs).toEqual(opened);
        expect(h.jobs.handoffSnapshot()).toEqual([requested]);
        expect(h.jobs.takeover(h.job.id, { clientId: "worker-c" }, h.store.epoch())).toEqual(refused);
        // B reserves just before fallback and leaves the ticket unconsumed.
        expect(h.ticket("worker-b")).toEqual(expect.any(String));
        const reserved = [...opened, { type: "handoff", ...requested, state: "closed" }];

        await vi.advanceTimersByTimeAsync(1);
        expect(h.handoffs).toEqual(reserved);
        expect(h.jobs.handoffSnapshot()).toEqual([]);
        expect(h.jobs.takeover(h.job.id, { clientId: "worker-c" }, h.store.epoch())).toEqual(refused);
        await vi.advanceTimersByTimeAsync(9_998);
        expect(h.handoffs).toEqual(reserved);
        expect(h.jobs.handoffSnapshot()).toEqual([]);
        expect(h.jobs.takeover(h.job.id, { clientId: "worker-c" }, h.store.epoch())).toEqual(refused);

        await vi.advanceTimersByTimeAsync(1);
        expect(h.handoffs).toEqual([...reserved, { type: "handoff", ...absent }]);
        expect(h.jobs.handoffSnapshot()).toEqual([absent]);
        const worker = await h.take("worker-c");
        await worker.fence();
        expect(roles(worker.events)).toEqual([{ type: "handoff", epoch: h.store.epoch(), owner: "self" }]);
        expect(h.job.ownerAttached()).toBe(true);
        expect(h.jobs.handoffSnapshot()).toEqual([]);
    });

    it("reattaches the current owner through its absent offer and replays outstanding callbacks in order", async () => {
        const h = await live();
        const old = await h.follow(h.job.id, "tab", "&liveness=1");
        await old.fence();
        await vi.advanceTimersByTimeAsync(10_000);
        const root = h.job.channel.callback("editoutput", { text: "root" });
        await old.until((events) => callbacks(events).length === 1);
        const rootId = callbacks(old.events)[0].id;
        const child = h.job.channel.callback("editoutput", { text: "child" }, { parentId: rootId });
        await old.until((events) => callbacks(events).length === 2);
        const childId = callbacks(old.events)[1].id;

        // Silence removes the owner at 45 seconds; its absent offer opens ten seconds later.
        await vi.advanceTimersByTimeAsync(45_000);
        expect(h.job.ownerAttached()).toBe(false);
        expect(h.jobs.handoffSnapshot()).toEqual([expect.objectContaining({ reason: "absent", state: "open" })]);
        const ticket = h.ticket("tab");
        const returned = await h.follow(h.job.id, "tab", `&ticket=${ticket}`);
        await returned.fence();
        expect(roles(returned.events)).toEqual([{ type: "handoff", epoch: h.store.epoch(), owner: "self" }]);
        expect(h.job.ownerAttached()).toBe(true);
        expect(h.jobs.handoffSnapshot()).toEqual([]);
        expect(callbacks(returned.events)).toMatchObject([
            { id: rootId, name: "editoutput", payload: { text: "root" }, replay: true },
            { id: childId, name: "editoutput", payload: { text: "child" }, replay: true },
        ]);
        await old.closed;
        await answer(returned, childId, "child resumed");
        await answer(returned, rootId, "root resumed");
        expect(await child).toEqual({ outcome: "answered", value: "child resumed" });
        expect(await root).toEqual({ outcome: "answered", value: "root resumed" });
        await vi.advanceTimersByTimeAsync(10_001);
        expect(h.jobs.handoffSnapshot()).toEqual([]);
        expect(h.jobs.status(h.job.id, "tab")).toMatchObject({ state: "running" });
    });

    it("reattaches a reloaded worker owner through its absent offer", async () => {
        const h = await live({ preferred: true });
        const worker = await h.take();
        await worker.fence();
        const pending = h.job.channel.callback("editoutput", { text: "before reload" });
        await worker.fence();
        const id = callbacks(worker.events)[0].id;
        await worker.close();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(h.jobs.handoffSnapshot()).toEqual([expect.objectContaining({ reason: "absent", state: "open" })]);

        const reloaded = await h.take("worker");
        await reloaded.fence();
        expect(roles(reloaded.events)).toEqual([{ type: "handoff", epoch: h.store.epoch(), owner: "self" }]);
        expect(h.job.ownerAttached()).toBe(true);
        expect(h.jobs.handoffSnapshot()).toEqual([]);
        expect(callbacks(reloaded.events)).toMatchObject([{ id, payload: { text: "before reload" }, replay: true }]);
        await answer(reloaded, id, "resumed after reload");
        expect(await pending).toEqual({ outcome: "answered", value: "resumed after reload" });
        expect(h.jobs.status(h.job.id, "worker")).toMatchObject({ state: "running", handedOff: true });
        expect(h.offer("worker", "worker")).toEqual({ ok: false, status: 409, body: { error: "alreadyOwner" } });
    });

    it("names the current owner on self, viewer and pending roles and names the new owner after switching", async () => {
        const names = new Map([
            ["tab", "Creator"],
            ["worker", "Desk worker"],
        ]);
        const h = await live({ preferred: true, clientName: (id) => names.get(id) });
        const worker = await h.take();
        await worker.fence();
        const role = { type: "handoff", epoch: h.store.epoch(), clientName: "Desk worker" };
        expect(roles(worker.events)).toEqual([{ ...role, owner: "self" }]);
        const viewer = await h.follow(h.job.id, "tab", "&role=viewer");
        await viewer.fence();
        expect(roles(viewer.events)).toEqual([{ ...role, owner: "other" }]);

        const pending = h.job.channel.callback("editoutput", { text: "worker's outstanding work" });
        await worker.fence();
        const id = callbacks(worker.events)[0].id;
        await worker.close();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(h.jobs.handoffSnapshot()).toEqual([expect.objectContaining({ reason: "absent", state: "open" })]);
        // The creator is a different client from the current owner, so reclaiming still waits.
        const creator = await h.take("tab");
        await creator.fence();
        expect(roles(creator.events)).toEqual([{ ...role, owner: "other", pending: true }]);
        expect(callbacks(creator.events)).toEqual([]);

        const returnedWorker = await h.follow(h.job.id, "worker");
        await returnedWorker.fence();
        expect(roles(returnedWorker.events)).toEqual([{ ...role, owner: "self" }]);
        await answer(returnedWorker, id, "worker finished");
        expect(await pending).toEqual({ outcome: "answered", value: "worker finished" });
        await vi.advanceTimersByTimeAsync(0);
        await creator.fence();
        await returnedWorker.fence();
        expect(roles(creator.events).at(-1)).toEqual({ ...role, owner: "self", clientName: "Creator" });
        expect(roles(returnedWorker.events).at(-1)).toEqual({ ...role, owner: "other", clientName: "Creator" });
    });

    it.each([
        { label: "no lookup", clientName: undefined },
        { label: "unknown owner", clientName: () => undefined },
        { label: "empty name", clientName: () => "" },
        {
            label: "throwing lookup",
            clientName: () => {
                throw new Error("presence unavailable");
            },
        },
    ])("still sends an unnamed role with $label", async ({ clientName }) => {
        const h = await live({ clientName });
        const owner = await h.follow(h.job.id);
        await owner.fence();
        expect(roles(owner.events)).toEqual([{ type: "handoff", epoch: h.store.epoch(), owner: "self" }]);
    });

    it("binds one-use tickets to the job and client, reopens expired offers, and refuses ended or shutting-down jobs", async () => {
        const h = await live();
        const takeover = (id = h.job.id, clientId = "worker") => h.jobs.takeover(id, { clientId }, h.store.epoch());
        expect(takeover("unknown")).toMatchObject({ ok: false, status: 404 });
        expect(takeover()).toMatchObject({ ok: false, status: 409 });
        await expect(h.follow(h.job.id, "worker")).rejects.toThrow("404");
        expect(h.offer("worker")).toMatchObject({ ok: true });
        expect(takeover(h.job.id, "third")).toMatchObject({ ok: false, status: 409 });
        const expired = h.ticket();
        expect(takeover()).toMatchObject({ ok: false, status: 409 });
        await expect(h.follow(h.job.id, "third", `&ticket=${expired}`)).rejects.toThrow("409");
        // A second known job cannot consume the first job's ticket.
        const second = h.jobs.create(
            {
                ...h.body,
                requestId: "second",
                context: { ...h.body.context, chatId: "j", chatRevision: h.store.chatRevision("c", "j")! },
            },
            h.store.epoch(),
        );
        if (!second.ok) throw new Error(JSON.stringify(second));
        await expect(h.follow(second.jobId, "worker", `&ticket=${expired}`)).rejects.toThrow("409");
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(h.follow(h.job.id, "worker", `&ticket=${expired}`)).rejects.toThrow("409");
        // No owner has attached since admission, so the expired request reopens as an untargeted absent offer.
        expect(h.jobs.handoffSnapshot()).toContainEqual({
            epoch: h.store.epoch(),
            jobId: h.job.id,
            characterId: "c",
            chatId: "k",
            reason: "absent",
            state: "open",
        });
        const used = h.ticket();
        const owner = await h.follow(h.job.id, "worker", `&ticket=${used}`);
        await owner.fence();
        expect(owner.events[0]).toEqual({ type: "handoff", epoch: h.store.epoch(), owner: "self" });
        await expect(h.follow(h.job.id, "worker", `&ticket=${used}`)).rejects.toThrow("409");
        expect(takeover()).toMatchObject({ ok: false, status: 409 });
        h.job.emit({ type: "done", revision: h.revision() });
        expect(takeover()).toMatchObject({ ok: false, status: 409 });
        h.jobs.beginShutdown();
        expect(takeover(second.jobId)).toMatchObject({ ok: false, status: 409 });
    });

    it("compares attach stamps within each client and requires a ticket for the creator to reclaim ownership", async () => {
        const h = await live({ preferred: true });
        const creator = await h.follow(h.job.id, "tab", "&attach=900");
        await creator.fence();
        expect(creator.events[0]).toMatchObject({ type: "handoff", owner: "self" });
        const worker = await h.take("worker", "&attach=1");
        await worker.fence();
        expect(worker.events[0]).toMatchObject({ type: "handoff", owner: "self" });
        const viewer = await h.follow(h.job.id, "tab", "&attach=901");
        await viewer.fence();
        expect(viewer.events[0]).toMatchObject({ type: "handoff", owner: "other" });
        const reattached = await h.follow(h.job.id, "worker", "&attach=2");
        await reattached.fence();
        expect(reattached.events[0]).toMatchObject({ type: "handoff", owner: "self" });
        await expect(h.follow(h.job.id, "worker", "&attach=1")).rejects.toThrow("409");
        expect(h.offer("tab", "worker")).toMatchObject({ ok: true });
        const reclaimed = await h.take("tab", "&attach=902");
        await reclaimed.fence();
        expect(reclaimed.events[0]).toMatchObject({ type: "handoff", owner: "self" });
        expect(h.jobs.status(h.job.id, "tab")).not.toHaveProperty("handedOff");
    });

    it("keeps delivered work with the old owner until its answer and sends queued work to the new owner once", async () => {
        const h = await live({ preferred: true });
        const creator = await h.follow(h.job.id);
        const edit = h.job.channel.callback("editoutput", { text: "original" });
        await creator.fence();
        const first = callbacks(creator.events)[0];
        const tail = h.job.channel.callback("chatOutput", { messageId: "r", speakerId: "c" });
        const worker = await h.take();
        await worker.fence();
        expect(worker.events[0]).toMatchObject({ type: "handoff", owner: "other", pending: true });
        expect(callbacks(worker.events)).toEqual([]);
        expect(h.jobs.parentCallback(h.job.id, "worker", first.id, () => {})).toBeNull();
        const parent = h.jobs.parentCallback(h.job.id, "tab", first.id, () => {});
        expect(parent).not.toBeNull();
        parent!.unwatch();
        await vi.advanceTimersByTimeAsync(10_001);
        expect(h.jobs.handoffSnapshot()).toEqual([]);
        await answer(worker, first.id, "intruder");
        await answer(creator, first.id, "edited by creator");
        expect(await edit).toEqual({ outcome: "answered", value: "edited by creator" });
        await vi.advanceTimersByTimeAsync(0);
        await worker.fence();
        await creator.fence();
        expect(roles(worker.events).at(-1)).toMatchObject({ owner: "self" });
        expect(roles(creator.events).at(-1)).toMatchObject({ owner: "other" });
        expect(callbacks(worker.events)).toHaveLength(1);
        const next = callbacks(worker.events)[0];
        expect(next).toMatchObject({ name: "chatOutput", payload: { messageId: "r", speakerId: "c" } });
        expect(next).not.toHaveProperty("replay");
        expect(callbacks(creator.events).map((event) => event.id)).toEqual([first.id]);
        await answer(worker, next.id);
        expect(await tail).toMatchObject({ outcome: "answered" });
    });

    it("waits for the last delivered request and promotes the pending owner after cancellation", async () => {
        const h = await live({ preferred: true });
        const creator = await h.follow(h.job.id);
        const controller = new AbortController();
        const root = h.job.channel.callback("editoutput", { text: "root" }, { signal: controller.signal });
        await creator.fence();
        const rootId = callbacks(creator.events)[0].id;
        const child = h.job.channel.callback("editoutput", { text: "child" }, { parentId: rootId });
        await creator.fence();
        const childId = callbacks(creator.events)[1].id;
        const worker = await h.take();
        await worker.fence();
        expect(worker.events[0]).toMatchObject({ owner: "other", pending: true });
        await answer(creator, childId, "child done");
        expect(await child).toMatchObject({ value: "child done" });
        await vi.advanceTimersByTimeAsync(1);
        await worker.fence();
        expect(roles(worker.events).at(-1)).toMatchObject({ owner: "other", pending: true });
        controller.abort();
        expect(await root).toMatchObject({ outcome: "aborted" });
        await vi.advanceTimersByTimeAsync(1);
        await worker.fence();
        expect(roles(worker.events).at(-1)).toMatchObject({ owner: "self" });
        expect(callbacks(worker.events)).toEqual([]);
        expect(h.jobs.callbackDrained(h.job.id, "third", rootId)).toBeNull();
        expect(h.jobs.callbackDrained(h.job.id, "tab", rootId)).toBe(true);
    });

    it("reopens a requested offer when the pending socket leaves before the old request settles", async () => {
        const h = await live();
        const creator = await h.follow(h.job.id);
        const pending = h.job.channel.callback("editoutput", { text: "held" });
        await creator.fence();
        h.offer("worker");
        const worker = await h.take();
        await worker.fence();
        expect(worker.events[0]).toMatchObject({ pending: true, owner: "other" });
        await worker.close();
        expect(h.jobs.handoffSnapshot()).toEqual([
            expect.objectContaining({ state: "open", reason: "requested", target: "worker" }),
        ]);
        await answer(creator, callbacks(creator.events)[0].id, "kept");
        expect(await pending).toMatchObject({ value: "kept" });
        expect(h.jobs.status(h.job.id, "tab")).not.toHaveProperty("handedOff");
        const replacement = await h.take();
        await replacement.fence();
        expect(replacement.events[0]).toMatchObject({ owner: "self" });
    });

    it("delivers an absent owner's callback at one hundred seconds as a first delivery before its real deadline", async () => {
        const h = await live();
        const old = await h.follow(h.job.id, "tab", "&liveness=1");
        await old.fence();
        await vi.advanceTimersByTimeAsync(45_000);
        expect(h.job.ownerAttached()).toBe(false);
        const pending = h.job.channel.callback("editoutput", { text: "waiting" });
        await vi.advanceTimersByTimeAsync(9_999);
        expect(h.jobs.handoffSnapshot()).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(h.jobs.handoffSnapshot()).toEqual([expect.objectContaining({ reason: "absent", state: "open" })]);
        await vi.advanceTimersByTimeAsync(45_000);
        const worker = await h.take();
        await worker.fence();
        expect(worker.events[0]).toMatchObject({ owner: "self" });
        const callback = callbacks(worker.events)[0];
        expect(callback).toMatchObject({ name: "editoutput", payload: { text: "waiting" } });
        expect(callback).not.toHaveProperty("replay");
        expect(callbacks(old.events)).toEqual([]);
        await answer(worker, callback.id, "rescued");
        expect(await pending).toEqual({ outcome: "answered", value: "rescued" });
    });

    it("settles an undelivered callback at one hundred five seconds when nobody takes over", async () => {
        const h = await live();
        const old = await h.follow(h.job.id, "tab", "&liveness=1");
        await old.fence();
        await vi.advanceTimersByTimeAsync(45_000);
        let result: unknown;
        const pending = h.job.channel.callback("editoutput", { text: "waiting" }).then((value) => {
            result = value;
            return value;
        });
        await vi.advanceTimersByTimeAsync(59_999);
        expect(result).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(await pending).toMatchObject({ outcome: "disconnected" });
        expect(callbacks(old.events)).toEqual([]);
    });

    it("lets a delivered callback expire on its old owner at seventy seconds before promoting the pending socket", async () => {
        const h = await live();
        const old = await h.follow(h.job.id, "tab", "&liveness=1");
        await old.fence();
        await vi.advanceTimersByTimeAsync(10_000);
        let result: unknown;
        const pending = h.job.channel.callback("editoutput", { text: "keep this text" }).then((value) => {
            result = value;
            return value;
        });
        await old.until((events) => callbacks(events).length === 1);
        expect(callbacks(old.events)[0].deadline).toBe(70_000);
        await vi.advanceTimersByTimeAsync(46_000);
        const worker = await h.take();
        await worker.fence();
        expect(worker.events[0]).toMatchObject({ owner: "other", pending: true });
        await vi.advanceTimersByTimeAsync(13_999);
        expect(result).toBeUndefined();
        expect(callbacks(worker.events)).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(await pending).toMatchObject({ outcome: "disconnected", delivered: true });
        await vi.advanceTimersByTimeAsync(1);
        await worker.fence();
        expect(roles(worker.events).at(-1)).toMatchObject({ owner: "self" });
        expect(callbacks(worker.events)).toEqual([]);
    });

    it("routes display events to viewers, dialogs to the owner, and device notices to the creator", async () => {
        const h = await live({ preferred: true });
        const viewer = await h.follow(h.job.id, "tab", "&liveness=1");
        const owner = await h.take();
        await owner.fence();
        await viewer.fence();
        expect(roles(viewer.events).at(-1)).toMatchObject({ owner: "other" });
        const chatRef = { chaId: "c", chatId: "k" };
        const display: GenerationNotice[] = [
            { kind: "emotion", payload: { chaId: "c", name: "joy", image: "img" } },
            { kind: "progress", payload: { open: true, miniMsg: "", msg: "", subMsg: "" } },
            { kind: "memoryProgress", payload: { chatRef, runId: "run", open: false } },
            { kind: "translating", payload: { ...chatRef, messageIds: ["r"] } },
            { kind: "reloadChat", payload: { ...chatRef, messageId: "r" } },
            { kind: "reloadDisplay", payload: {} },
            { kind: "updateGUI", payload: {} },
        ];
        const dialogs: GenerationNotice[] = [
            { kind: "alertNormal", payload: { message: "normal" } },
            { kind: "alertError", payload: { message: "error" } },
            { kind: "alertToast", payload: { message: "toast" } },
            { kind: "alertMd", payload: { message: "markdown" } },
            { kind: "openURL", payload: { url: "https://example.com/" } },
        ];
        const device: GenerationNotice[] = [
            { kind: "tts", payload: { chaId: "c", text: "hello" } },
            { kind: "notification", payload: { ...chatRef, title: "done", body: "", url: "/chat/c/k", tag: "k" } },
        ];
        for (const notice of [...display, ...dialogs, ...device]) h.job.channel.notice(notice);
        h.job.emit({
            type: "accepted",
            jobId: h.job.id,
            revision: h.revision(),
            messageId: "r",
            generationId: "g",
            text: "",
        });
        h.job.emit({ type: "chunk", messageId: "r", generationId: "g", seq: 1, text: "visible" });
        const question = h.job.channel.ask({ kind: "alertConfirm", payload: { message: "owner?" } });
        await owner.fence();
        await viewer.fence();
        const noticeKinds = (events: GenerationEvent[]) =>
            events.filter((event) => event.type === "notice").map((event) => event.kind);
        expect(noticeKinds(viewer.events)).toEqual([...display, ...device].map((notice) => notice.kind));
        expect(noticeKinds(owner.events)).toEqual([...display, ...dialogs].map((notice) => notice.kind));
        expect(viewer.events.some((event) => event.type === "chunk" && event.text === "visible")).toBe(true);
        expect(viewer.events.some((event) => event.type === "question")).toBe(false);
        const request = owner.events.find((event) => event.type === "question")!;
        let settled = false;
        void question.then(() => {
            settled = true;
        });
        const ownerMessages: unknown[] = [];
        const unlisten = h.job.onClientMessage((message) => ownerMessages.push(message));
        await answer(viewer, request.id, false);
        viewer.ws.send(JSON.stringify({ type: "pong", ts: 0 }));
        await viewer.fence();
        expect(settled).toBe(false);
        expect(ownerMessages).toEqual([]);
        unlisten();
        const ping = new Promise<void>((resolve) =>
            viewer.ws.on("message", (raw) => {
                if (JSON.parse(String(raw)).type === "ping") resolve();
            }),
        );
        await vi.advanceTimersByTimeAsync(45_001);
        await ping;
        expect(h.job.ownerAttached()).toBe(true);
        expect(viewer.ws.readyState).toBe(WsClient.OPEN);
        await answer(owner, request.id, true);
        expect(await question).toEqual({ outcome: "answered", value: true });
        h.job.emit({ type: "done", revision: h.revision() });
        await viewer.fence();
        expect(viewer.events.at(-1)).toMatchObject({ type: "done" });
    });

    it("sends provider chunk resync requests only to the current owner", async () => {
        const h = await live({ preferred: true, hooks: validHooks });
        const viewer = await h.follow(h.job.id, "tab");
        const owner = await h.take();
        await owner.fence();
        await viewer.fence();
        const pending = h.job.channel.callback(
            "provider",
            { name: validHooks.providers[0].name, argument: {} },
            { onChunk: vi.fn() },
        );
        await owner.fence();
        const { id } = callbacks(owner.events)[0];
        // A gap in the provider's stream asks the owner for a snapshot.
        owner.ws.send(JSON.stringify({ type: "chunk", id, seq: 2, append: "second" }));
        await owner.fence();
        await viewer.fence();
        expect(owner.events.filter((event) => event.type === "chunkResync")).toEqual([
            { type: "chunkResync", id, epoch: h.store.epoch() },
        ]);
        expect(viewer.events.filter((event) => event.type === "chunkResync")).toEqual([]);
        owner.ws.send(JSON.stringify({ type: "chunk", id, seq: 2, text: "first second" }));
        await answer(owner, id, { success: true, streamed: true, seq: 2 });
        expect(await pending).toMatchObject({ outcome: "answered" });
    });

    it("terminates an over-buffered creator viewer while the worker keeps receiving frames and answering callbacks", async () => {
        const h = await live({ preferred: true });
        const viewer = await followWithBuffer(h);
        const worker = await h.take();
        await worker.fence();
        await viewer.fence();
        expect(roles(viewer.events).at(-1)).toMatchObject({ owner: "other" });
        expect(roles(worker.events).at(-1)).toMatchObject({ owner: "self" });

        viewer.buffered.mockReturnValue(4 * 1024 * 1024 + 1);
        const first = { type: "stage", epoch: h.store.epoch(), stage: "generating" } as const;
        const dropped = Promise.race([
            viewer.closed.then(() => "closed"),
            viewer.until((events) => events.some((event) => event.type === "stage")).then(() => "sent"),
        ]);
        h.job.emit(first);
        expect(await dropped).toBe("closed");
        expect(viewer.ws.readyState).toBe(WsClient.CLOSED);
        expect(viewer.events.filter((event) => event.type === "stage")).toEqual([]);
        await worker.fence();
        expect(worker.events.filter((event) => event.type === "stage")).toEqual([first]);

        const later = { ...first, stage: "finishing" } as const;
        h.job.emit(later);
        const callback = h.job.channel.callback("editoutput", { text: "recovered" });
        await worker.fence();
        expect(worker.ws.readyState).toBe(WsClient.OPEN);
        expect(worker.events.filter((event) => event.type === "stage")).toEqual([first, later]);
        expect(callbacks(worker.events)).toHaveLength(1);
        const request = callbacks(worker.events)[0];
        expect(request).toMatchObject({ name: "editoutput", payload: { text: "recovered" } });
        await answer(worker, request.id, "worker answer");
        expect(await callback).toEqual({ outcome: "answered", value: "worker answer" });
        expect(h.job.ownerAttached()).toBe(true);
        expect(h.jobs.status(h.job.id, "tab")).toMatchObject({ state: "running", handedOff: true });
    });

    it("drops a job transport that fails while authorization is pending", async () => {
        const { jobs } = setup();
        const transport = new Duplex();
        const write = vi.spyOn(transport, "write");
        cleanups.push(() => {
            transport.destroy();
        });
        const req = { url: "/api/generations/job/ws?clientId=tab", headers: {} } as Parameters<
            typeof jobs.handleUpgrade
        >[0];
        expect(jobs.handleUpgrade(req, transport, Buffer.alloc(0))).toBe(true);
        expect(transport.listenerCount("error")).toBeGreaterThan(0);
        transport.emit("error", new Error("connection lost"));
        expect(transport.destroyed).toBe(true);
        await Promise.resolve();
        expect(write).not.toHaveBeenCalled();
    });

    /**
     * Simulate a large snapshot with a pending write, keeping the real upgrade and job event paths.
     * Frames matching `oversized` exceed the buffer limit by one byte, and a `limitFrame` event fills it exactly.
     */
    async function recoverySocket(
        h: Awaited<ReturnType<typeof live>>,
        query: string,
        limitFrame: GenerationEvent["type"] = "retry",
        oversized = /"kind":"chats"|"type":"chatWindow"/,
    ) {
        const limit = 4 * 1024 * 1024;
        const isSnapshot = (text: string) => oversized.test(text);
        const byteLength = Buffer.byteLength;
        const measured = vi.spyOn(Buffer, "byteLength").mockImplementation((text, encoding) => {
            if (typeof text === "string") {
                if (isSnapshot(text)) return limit + 1;
                if (text.includes(`"type":"${limitFrame}"`)) return limit;
            }
            return byteLength(text, encoding);
        });
        cleanups.push(() => measured.mockRestore());

        let complete: (() => void) | undefined;
        const frames: GenerationEvent[] = [];
        const ws = Object.assign(new EventEmitter(), {
            OPEN: WsClient.OPEN,
            readyState: WsClient.OPEN as number,
            bufferedAmount: 0,
            send(text: string, done?: () => void) {
                frames.push(JSON.parse(text));
                if (isSnapshot(text)) {
                    this.bufferedAmount = limit + 1;
                    complete = done;
                } else if (this.bufferedAmount) {
                    this.bufferedAmount += Buffer.byteLength(text);
                }
            },
            close: vi.fn(() => {
                ws.readyState = WsClient.CLOSED;
                ws.emit("close");
            }),
            terminate: vi.fn(() => {
                ws.readyState = WsClient.CLOSED;
                ws.emit("close");
            }),
        });
        const transport = new Duplex();
        const attached = withResolvers<void>();
        const upgrade = vi
            .spyOn(WebSocketServer.prototype, "handleUpgrade")
            .mockImplementationOnce((req, _socket, _head, callback) => {
                callback(ws as unknown as WsClient, req);
                attached.resolve();
            });
        cleanups.push(() => {
            upgrade.mockRestore();
            ws.close();
            transport.destroy();
        });
        const req = {
            url: `/api/generations/${h.job.id}/ws?clientId=tab&hydration=patch${query}`,
            headers: {},
        } as Parameters<typeof h.jobs.handleUpgrade>[0];
        expect(h.jobs.handleUpgrade(req, transport, Buffer.alloc(0))).toBe(true);
        await attached.promise;
        expect(transport.listenerCount("error")).toBe(0);
        return {
            ws,
            frames,
            drain() {
                ws.bufferedAmount = 0;
                complete?.();
                complete = undefined;
            },
        };
    }

    it("sends an oversized whole-chat recovery on an empty queue but terminates with a backlog", async () => {
        const h = await live();
        const { ws, frames, drain } = await recoverySocket(h, `&chatRevision=${h.revision()}`);
        frames.length = 0;
        ws.emit("message", JSON.stringify({ type: "resync" }));
        expect(ws.terminate).not.toHaveBeenCalled();
        expect(ws.readyState).toBe(WsClient.OPEN);
        expect(frames).toEqual([expect.objectContaining({ type: "resource", kind: "chats", id: "k" })]);
        expect(frames[0]).toMatchObject({ data: { message: [m("u", "hi"), m("r", "", "char")] } });

        drain();
        ws.bufferedAmount = 1;
        ws.emit("message", JSON.stringify({ type: "resync" }));
        expect(ws.terminate).toHaveBeenCalledOnce();
        expect(ws.readyState).toBe(WsClient.CLOSED);
        expect(frames).toHaveLength(1);
    });

    it.each(["full", "tail"])(
        "allows bounded progress after a large %s snapshot during attach and resync",
        async (view) => {
            const h = await live();
            h.job.write(() => ({ chats: [group(h.revision(), [begin("r", "g1")])] }));
            h.job.emit({
                type: "accepted",
                jobId: h.job.id,
                messageId: "r",
                generationId: "g1",
                text: "",
                revision: h.revision(),
            });
            h.job.emit({ type: "stage", stage: "generating" });
            const { ws, frames, drain } = await recoverySocket(h, `&chatRevision=older&chatView=${view}`);
            const snapshot = view === "full" ? "resource" : "chatWindow";
            expect(frames.map((event) => event.type)).toEqual(["handoff", snapshot, "stage", "accepted"]);
            h.job.emit({ type: "chunk", messageId: "r", generationId: "g1", seq: 1, text: "visible" });
            expect(frames.at(-1)).toMatchObject({ type: "chunk", text: "visible" });
            expect(ws.terminate).not.toHaveBeenCalled();

            drain();
            frames.length = 0;
            ws.emit("message", JSON.stringify({ type: "resync" }));
            expect(frames.map((event) => event.type)).toEqual([snapshot, "accepted"]);
            expect(frames[1]).toMatchObject({ text: "visible" });
            expect(ws.terminate).not.toHaveBeenCalled();
            // Behind the second snapshot, the accepted reply already uses a part of the normal budget.
            h.job.emit({ type: "retry" });
            expect(ws.terminate).toHaveBeenCalledOnce();
            expect(frames).toHaveLength(2);
        },
    );

    const records = (events: GenerationEvent[]) =>
        events.filter((event) => event.type === "resource" && event.kind === "characters");
    /** Leaves an oversized character record pending on a job socket. */
    async function pendingRecord(
        h: Awaited<ReturnType<typeof live>>,
        when: "emitted" | "re-sent",
        limitFrame?: GenerationEvent["type"],
    ) {
        const emitRecord = () => h.job.emitRecords({ refs: [{ kind: "characters", id: "c" }] });
        if (when === "re-sent") emitRecord();
        const socket = await recoverySocket(h, `&chatRevision=${h.revision()}`, limitFrame, /"kind":"characters"/);
        if (when === "emitted") emitRecord();
        expect(records(socket.frames)).toMatchObject([{ id: "c", data: { name: "C" } }]);
        return socket;
    }

    it.each(["emitted", "re-sent"] as const)(
        "delivers the job's progress, reply and end behind an oversized record %s on an empty queue",
        async (when) => {
            const h = await live();
            h.job.write(() => ({ chats: [group(h.revision(), [begin("r", "g1")])] }));
            h.job.emit({
                type: "accepted",
                jobId: h.job.id,
                messageId: "r",
                generationId: "g1",
                text: "",
                revision: h.revision(),
            });
            // No notice is sent, so every frame behind the record is small.
            const { ws, frames } = await pendingRecord(h, when, "notice");
            h.job.emit({ type: "stage", stage: "generating" });
            h.job.emit({ type: "retry" });
            h.job.emit({ type: "chunk", messageId: "r", generationId: "g1", seq: 1, text: "visible" });
            expect(ws.readyState).toBe(WsClient.OPEN);
            h.job.emit({ type: "done", revision: h.revision() });
            const behind = frames.slice(frames.indexOf(records(frames)[0]) + 1);
            expect(behind.filter((event) => ["stage", "retry", "chunk", "done"].includes(event.type))).toMatchObject([
                { type: "stage", stage: "generating" },
                { type: "retry", retry: 1 },
                { type: "chunk", text: "visible" },
                { type: "done" },
            ]);
            expect(ws.terminate).not.toHaveBeenCalled();
        },
    );

    it.each(["emitted", "re-sent"] as const)(
        "gives the frames behind an oversized record %s on an empty queue only the normal 4 MiB",
        async (when) => {
            const h = await live();
            const { ws, frames } = await pendingRecord(h, when);
            h.job.emit({ type: "retry" });
            expect(ws.terminate).not.toHaveBeenCalled();
            expect(frames.at(-1)).toMatchObject({ type: "retry" });
            h.job.emit({ type: "stage", stage: "generating" });
            expect(ws.terminate).toHaveBeenCalledOnce();
            expect(frames.at(-1)).toMatchObject({ type: "retry" });
        },
    );

    it("settles a callback whose answer carries a request body larger than 32 MiB", async () => {
        const h = await live();
        const owner = await h.follow(h.job.id);
        const callback = h.job.channel.callback("bodyIntercepter", { body: {}, type: "openai_basic" });
        await owner.until((events) => callbacks(events).length === 1);
        const [request] = callbacks(owner.events);
        if (request.type !== "callback") throw new Error("expected a callback");
        // One inlay of 32 MiB is already larger than this once it is base64.
        const length = 32 * 1024 * 1024 + 1;
        await answer(owner, request.id, "x".repeat(length));
        const result = await callback;
        if (result.outcome !== "answered") throw new Error(`The callback was ${result.outcome}`);
        expect((result.value as string).length).toBe(length);
        expect(owner.ws.readyState).toBe(WsClient.OPEN);
    });

    it("admits a frame at exactly 4 MiB and terminates the owner one UTF-8 byte over", async () => {
        const h = await live();
        const owner = await followWithBuffer(h);
        await owner.fence();
        const toast = { kind: "alertToast", payload: { message: "한글🚀" } } as const;
        const event = { type: "notice", epoch: h.store.epoch(), ...toast };
        const bytes = Buffer.byteLength(JSON.stringify(event), "utf8");
        owner.buffered.mockReturnValue(4 * 1024 * 1024 - bytes);
        h.job.channel.notice(toast);
        await owner.fence();
        expect(owner.ws.readyState).toBe(WsClient.OPEN);
        expect(owner.events.filter((frame) => frame.type === "notice")).toEqual([event]);

        owner.buffered.mockReturnValue(4 * 1024 * 1024 - bytes + 1);
        const dropped = Promise.race([
            owner.closed.then(() => "closed"),
            owner.until((events) => events.filter((frame) => frame.type === "notice").length === 2).then(() => "sent"),
        ]);
        h.job.channel.notice(toast);
        expect(await dropped).toBe("closed");
        expect(owner.ws.readyState).toBe(WsClient.CLOSED);
        expect(owner.events.filter((frame) => frame.type === "notice")).toEqual([event]);
    });

    it("keeps owner checkpoint bytes compact with a creator viewer while sharing full rows from one baseline", async () => {
        const query = "&hydration=patch&rows=streamed";
        const chunk = "한".repeat(1024);
        const run = async (watching: boolean) => {
            const h = await live({ preferred: true });
            const viewer = watching ? await h.follow(h.job.id, "tab", query) : undefined;
            await viewer?.fence();
            const owner = await h.take("worker", query);
            h.job.write(() => ({ chats: [group(h.revision(), [begin("r", "g1")])] }));
            h.job.emit({
                type: "accepted",
                jobId: h.job.id,
                messageId: "r",
                generationId: "g1",
                text: "",
                revision: h.revision(),
            });
            await owner.fence();
            await viewer?.fence();
            owner.events.length = owner.frames.length = 0;
            if (viewer) viewer.events.length = viewer.frames.length = 0;

            const checkpoints: { baseRevision: string; revision: string; text: string; seq: number }[] = [];
            for (let seq = 1; seq <= 20; seq++) {
                const text = chunk.repeat(seq);
                const baseRevision = h.revision();
                h.job.emit({ type: "chunk", messageId: "r", generationId: "g1", seq, text });
                h.job.write(() => ({ chats: [group(baseRevision, [checkpoint("r", "g1", seq, text)])] }), {
                    covers: [{ messageId: "r", generationId: "g1", seq, raw: true }],
                });
                checkpoints.push({ baseRevision, revision: h.revision(), text, seq });
                h.job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
                await owner.fence();
                await viewer?.fence();
            }
            const capture = (socket: { frames: string[]; events: GenerationEvent[] }) => {
                const frames = socket.frames.filter((frame) => JSON.parse(frame).type === "chatPatch");
                expect(frames).toHaveLength(20);
                expect(chats(socket.events)).toHaveLength(20);
                expect(socket.events.filter((event) => event.type === "chunk")).toHaveLength(20);
                return {
                    bytes: frames.reduce((bytes, frame) => bytes + Buffer.byteLength(frame, "utf8"), 0),
                    patches: socket.events.filter((event) => event.type === "chatPatch"),
                };
            };
            return { checkpoints, owner: capture(owner), viewer: viewer ? capture(viewer) : undefined };
        };

        const alone = await run(false);
        const watched = await run(true);
        expect(watched.owner.bytes).toBeLessThanOrEqual(alone.owner.bytes * 2);
        expect(watched.viewer!.bytes).toBeLessThanOrEqual(watched.owner.bytes);
        for (const result of [alone, watched]) {
            result.checkpoints.forEach(({ baseRevision, revision, seq }, index) => {
                const ownerPatch = result.owner.patches[index];
                expect(ownerPatch).toMatchObject({
                    type: "chatPatch",
                    characterId: "c",
                    id: "k",
                    baseRevision,
                    revision,
                    streaming: [{ messageId: "r", generationId: "g1", seq }],
                });
                expect(ownerPatch.messages).toEqual([{ after: "u", id: "r", streamed: { generationId: "g1", seq } }]);
                if (result.viewer) {
                    expect(result.viewer.patches[index]).toEqual(ownerPatch);
                }
            });
        }
    });

    it.each([
        { reason: "the owner did not negotiate streamed rows", rows: "", raw: true },
        { reason: "the checkpoint is not raw", rows: "&rows=streamed", raw: false },
    ])(
        "sends full checkpoint rows when $reason and streamed rows only to eligible negotiated sockets",
        async ({ rows, raw }) => {
            const h = await live({ preferred: true });
            const viewer = await h.follow(h.job.id, "tab", "&hydration=patch&rows=streamed");
            await viewer.fence();
            const owner = await h.take("worker", `&hydration=patch${rows}`);
            h.job.write(() => ({ chats: [group(h.revision(), [begin("r", "g1")])] }));
            h.job.emit({
                type: "accepted",
                jobId: h.job.id,
                messageId: "r",
                generationId: "g1",
                text: "",
                revision: h.revision(),
            });
            await owner.fence();
            await viewer.fence();
            owner.events.length = viewer.events.length = 0;

            const baseRevision = h.revision();
            const text = "checkpoint text";
            h.job.emit({ type: "chunk", messageId: "r", generationId: "g1", seq: 1, text });
            h.job.write(() => ({ chats: [group(baseRevision, [checkpoint("r", "g1", 1, text)])] }), {
                covers: [{ messageId: "r", generationId: "g1", seq: 1, ...(raw ? { raw: true as const } : {}) }],
            });
            h.job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
            await owner.fence();
            await viewer.fence();
            const expectedWhole = [
                expect.objectContaining({
                    type: "chatPatch",
                    epoch: h.store.epoch(),
                    characterId: "c",
                    id: "k",
                    baseRevision,
                    revision: h.revision(),
                    messages: [{ after: "u", message: m("r", text, "char") }],
                    streaming: [{ messageId: "r", generationId: "g1", seq: 1 }],
                }),
            ];
            const expectedStreamed = [
                expect.objectContaining({
                    type: "chatPatch",
                    epoch: h.store.epoch(),
                    characterId: "c",
                    id: "k",
                    baseRevision,
                    revision: h.revision(),
                    messages: [{ after: "u", id: "r", streamed: { generationId: "g1", seq: 1 } }],
                    streaming: [{ messageId: "r", generationId: "g1", seq: 1 }],
                }),
            ];
            expect(chats(owner.events)).toEqual(expectedWhole);
            expect(chats(viewer.events)).toEqual(raw ? expectedStreamed : expectedWhole);
        },
    );

    it("promotes a pending tail owner with its window before delivering queued callbacks", async () => {
        const h = await live({ preferred: true });
        h.job.write(() => ({
            chats: [
                group(h.revision(), [
                    {
                        op: "meta",
                        set: {
                            memos: { note: { text: "Private", createdAt: 1, updatedAt: 1 } },
                            oocLog: { q: { id: "q", segment: "s", anchorMessageId: null, question: "Why?", time: 1 } },
                        },
                    },
                ]),
            ],
        }));
        const creator = await h.follow(h.job.id, "tab", "&hydration=patch");
        await creator.fence();
        const pending = h.job.channel.callback("editoutput", { text: "old owner" });
        await creator.fence();
        const first = callbacks(creator.events)[0];
        const queued = h.job.channel.callback("editoutput", { text: "new owner" });
        const owner = await h.take("worker", "&chatView=tail&tailFromMessageId=r&hydration=patch");
        await owner.fence();
        expect(roles(owner.events).at(-1)).toMatchObject({ owner: "other", pending: true });
        owner.events.length = creator.events.length = 0;

        await answer(creator, first.id);
        expect(await pending).toMatchObject({ outcome: "answered" });
        await vi.advanceTimersByTimeAsync(0);
        await owner.fence();
        await creator.fence();
        expect(roles(owner.events).at(-1)).toMatchObject({ owner: "self" });
        const chatFrames = owner.events.filter(
            (event) =>
                event.type === "chatWindow" ||
                event.type === "chatPatch" ||
                (event.type === "resource" && event.kind === "chats"),
        );
        expect(chatFrames).toEqual([
            expect.objectContaining({
                type: "chatWindow",
                epoch: h.store.epoch(),
                characterId: "c",
                id: "k",
                revision: h.revision(),
                data: expect.objectContaining({ message: [m("r", "", "char")] }),
                startIndex: 1,
                totalMessages: 2,
                hasOlder: true,
                hasNewer: false,
                omittedMeta: ["memos", "oocLog"],
                memoCount: 1,
                oocCount: 1,
                streaming: [],
            }),
        ]);
        expect(chatFrames[0]).not.toHaveProperty("data.memos");
        expect(chatFrames[0]).not.toHaveProperty("data.oocLog");
        expect(chats(creator.events)).toEqual([]);
        const callback = callbacks(owner.events)[0];
        expect(callback).toMatchObject({
            payload: { text: "new owner" },
            revisions: [{ kind: "chats", id: "k", characterId: "c", revision: h.revision() }],
        });
        expect(owner.events.indexOf(chatFrames[0])).toBeLessThan(owner.events.indexOf(callback));
        await answer(owner, callback.id);
        expect(await queued).toMatchObject({ outcome: "answered" });
    });

    it("targets takeover whole hydration to the new owner, shares speaker checkpoints, and sends a callback barrier's whole chat only to a legacy viewer", async () => {
        const h = await live({ preferred: true });
        const viewer = await h.follow(h.job.id, "tab", "&hydration=patch");
        await viewer.fence();
        viewer.events.length = 0;
        const owner = await h.take();
        await owner.fence();
        await viewer.fence();
        expect(chats(owner.events)).toHaveLength(1);
        expect(chats(owner.events)[0]).toMatchObject({
            type: "resource",
            kind: "chats",
            data: { message: [m("u", "hi"), m("r", "", "char")] },
        });
        expect(chats(viewer.events)).toEqual([]);
        owner.events.length = viewer.events.length = 0;
        h.job.write(() => ({
            chats: [group(h.revision(), [begin("r", "g1"), checkpoint("r", "g1", 1, "first speaker")])],
        }));
        h.job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
        h.job.write(() => ({
            chats: [
                group(h.revision(), [
                    {
                        op: "append",
                        anchor: { end: true },
                        messages: [{ ...m("second", "second speaker", "char"), saying: "speaker-two" }],
                    },
                ]),
            ],
        }));
        h.job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
        await owner.fence();
        await viewer.fence();
        expect(chats(viewer.events)).toEqual(chats(owner.events));
        expect(chats(owner.events)).toHaveLength(2);
        expect(chats(owner.events)[1]).toMatchObject({
            type: "chatPatch",
            messages: expect.arrayContaining([
                expect.objectContaining({
                    after: "r",
                    message: expect.objectContaining({
                        chatId: "second",
                        data: "second speaker",
                        saying: "speaker-two",
                    }),
                }),
            ]),
        });
        owner.events.length = viewer.events.length = 0;
        viewer.ws.send(JSON.stringify({ type: "resync" }));
        await viewer.fence();
        await owner.fence();
        expect(chats(viewer.events)[0]).toMatchObject({ type: "resource", kind: "chats" });
        expect(chats(owner.events)).toEqual([]);
        const legacy = await h.follow(h.job.id, "tab", "&attach=1");
        await legacy.fence();
        await owner.fence();
        legacy.events.length = owner.events.length = 0;
        const pending = h.job.channel.callback("editoutput", { text: "barrier" });
        await owner.fence();
        await legacy.fence();
        // The barrier decides per socket: only the legacy viewer, which cannot read the chat itself,
        // takes it whole; the owner already holds the revision its receipt names.
        expect(chats(legacy.events)).toEqual([
            expect.objectContaining({ type: "resource", kind: "chats", revision: h.revision() }),
        ]);
        expect(chats(owner.events)).toEqual([]);
        const callback = callbacks(owner.events)[0];
        expect(callback).toMatchObject({
            revisions: [{ kind: "chats", id: "k", characterId: "c", revision: h.revision() }],
        });
        await answer(owner, callback.id);
        await pending;
    });

    it.each([true, false])(
        "freezes late replay for the final recipient when the worker is attached: %s",
        async (attached) => {
            const h = await live({ preferred: true, receipts: true });
            const creator = await h.follow(h.job.id);
            const worker = await h.take();
            await worker.fence();
            if (!attached) await worker.close();
            const skipped = [{ name: "chatOutput" as const, payload: { messageId: "r", speakerId: "c" } }];
            const missed = [{ name: "chatOutput" as const, payload: { messageId: "previous", speakerId: "c" } }];
            h.job.emit({ type: "done", revision: h.revision(), skipped, missed });
            await creator.fence();
            if (attached) await worker.fence();
            const creatorList = attached ? [] : skipped;
            const workerList = attached ? skipped : [];
            expect(creator.events.at(-1)).toMatchObject({ type: "done", skipped: creatorList, missed });
            if (attached) expect(worker.events.at(-1)).toMatchObject({ type: "done", skipped: workerList, missed });
            const lateCreator = await h.follow(h.job.id);
            await lateCreator.fence();
            expect(lateCreator.events[0]).toMatchObject({ type: "handoff", owner: "other" });
            expect(lateCreator.events.at(-1)).toMatchObject({ skipped: creatorList, missed });
            expect(h.jobs.status(h.job.id, "tab")).toMatchObject({
                handedOff: true,
                terminal: { skipped: creatorList, missed },
            });
            expect(h.jobs.status(h.job.id, "worker")).toMatchObject({
                handedOff: true,
                terminal: { skipped: workerList, missed },
            });
            expect(h.jobs.create(h.body, h.store.epoch())).toMatchObject({
                ok: true,
                status: { terminal: { skipped: creatorList, missed } },
            });
            expect(h.jobs.cancel({ requestId: "handoff-request", clientId: "tab" }, h.store.epoch())).toMatchObject({
                ok: true,
                body: { status: { terminal: { skipped: creatorList, missed } } },
            });
            expect(h.receipts!.read(h.job.id)).toMatchObject({
                clientId: "tab",
                status: { terminal: { skipped: creatorList, missed } },
            });
            h.jobs.startGc();
            await vi.advanceTimersByTimeAsync(JOB_DONE_GRACE_MS);
            expect(h.jobs.status(h.job.id, "worker")).toMatchObject({
                kept: true,
                terminal: { skipped: workerList, missed },
            });
            expect(h.jobs.status(h.job.id, "tab")).toMatchObject({
                kept: true,
                terminal: { skipped: creatorList, missed },
            });
            expect(h.jobs.status(h.job.id, "third")).toBeNull();
        },
    );
});
