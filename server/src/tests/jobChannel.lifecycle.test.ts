// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallbackResult, QuestionResult } from "../../../shared/jobs.ts";
import { CANCELLED_CALLBACK_DRAIN_MS } from "../../../shared/jobs.ts";
import { CALLBACK_TIMEOUT_MS, QUESTION_TIMEOUT_MS } from "../jobs/channel.ts";
import { harness, validHooks } from "./jobChannelHarness.ts";

afterEach(() => {
    vi.useRealTimers();
});

describe("the hub: deadlines", () => {
    it("times out with an owner attached (cancel sent) and reports a disconnect without one", async () => {
        const h = harness();
        const link = h.open("a");
        const timed = link.channel.ask({ kind: "alertConfirm", payload: { message: "q" } }, { timeoutMs: 500 });
        const id = h.last("question").id;
        await h.tick(499);
        expect(await h.state(timed)).toBe("pending");
        await h.tick(1);
        expect(await timed).toEqual({ outcome: "timedOut", error: expect.any(String) });
        expect(h.last("cancel")).toMatchObject({ type: "cancel", epoch: "e", id });
        h.attached.value = false;
        const detached = link.channel.callback("editoutput", { text: "x" }, { timeoutMs: 100 });
        const detachedId = h.last("callback").id;
        await h.tick(100);
        // Delivered (an earlier socket took it): the result says so, since the tab may have run it.
        expect(await detached).toEqual({ outcome: "disconnected", error: expect.any(String), delivered: true });
        // A callback's default is 60 s; a question's 120 s. The expired callback was delivered
        // (an earlier socket took it), so the lane waits for the tab's drain report first.
        const slow = link.channel.callback("editoutput", { text: "y" });
        expect(h.ofType("callback")).toHaveLength(1);
        expect(link.drained(detachedId)).toBe(true);
        expect(h.last("callback").deadline).toBe(h.clock.value + CALLBACK_TIMEOUT_MS);
        link.close("end");
        await slow;
    });

    it("lets the clock decide, not the timer: an answer after the deadline is refused and a reattach settles it", async () => {
        const h = harness();
        const link = h.open("a");
        const asked = link.channel.ask({ kind: "alertConfirm", payload: { message: "q" } }, { timeoutMs: 500 });
        const id = h.last("question").id;
        // The clock passes the deadline while the timer has not fired.
        h.clock.value += 500;
        h.answer(link, id, true);
        expect(await asked).toMatchObject({ outcome: "timedOut" });
        expect(h.last("cancel").id).toBe(id);
        // An early timer never settles a request before its deadline.
        const early = link.channel.ask({ kind: "alertConfirm", payload: { message: "q2" } }, { timeoutMs: 500 });
        await vi.advanceTimersByTimeAsync(500);
        expect(await h.state(early)).toBe("pending");
        const id2 = h.last("question").id;
        h.clock.value += 500;
        link.handleAttach();
        expect(await early).toMatchObject({ outcome: "timedOut" });
        expect(h.ofType("question").filter((event) => event.id === id2)).toHaveLength(1);
    });

    it("starts a root's deadline at its dispatch: a hook callback and a question queued behind another job's long provider callback wait without one and keep their full allowances", async () => {
        const h = harness();
        const a = h.open("a", { hooks: { providers: validHooks.providers } });
        const b = h.open("b");
        const provider = a.channel.callback("provider", { name: "prov", argument: {} }, { timeoutMs: 30 * 60_000 });
        const providerId = h.last("callback").id;
        const hook = b.channel.callback("editoutput", { text: "hook" });
        const question = b.channel.ask({ kind: "alertConfirm", payload: { message: "q" } });
        // Past both allowances the two are still queued: nothing hydrated, sent, or cancelled.
        await h.tick(QUESTION_TIMEOUT_MS + CALLBACK_TIMEOUT_MS);
        expect(await h.state(hook)).toBe("pending");
        expect(await h.state(question)).toBe("pending");
        expect(h.hydrations).toEqual(["a"]);
        expect(h.sent.map((event) => `${event.job}:${event.type}`)).toEqual(["a:callback"]);
        h.answer(a, providerId, { success: true, content: "x" });
        expect(await provider).toMatchObject({ outcome: "answered" });
        // The hook callback is dispatched now, with its whole allowance from now.
        const hookDispatchedAt = h.clock.value;
        const hookId = h.last("callback").id;
        expect(h.last("callback")).toMatchObject({
            job: "b",
            payload: { text: "hook" },
            deadline: hookDispatchedAt + CALLBACK_TIMEOUT_MS,
        });
        expect(h.hydrations).toEqual(["a", "b"]);
        await h.tick(CALLBACK_TIMEOUT_MS - 1);
        expect(await h.state(hook)).toBe("pending");
        await h.tick(1);
        expect(await hook).toMatchObject({ outcome: "timedOut" });
        expect(h.last("cancel").id).toBe(hookId);
        // The question likewise, once the tab reports the cancelled hook drained.
        expect(h.ofType("question")).toHaveLength(0);
        expect(b.drained(hookId)).toBe(true);
        expect(h.last("question")).toMatchObject({ job: "b", deadline: h.clock.value + QUESTION_TIMEOUT_MS });
        await h.tick(QUESTION_TIMEOUT_MS - 1);
        expect(await h.state(question)).toBe("pending");
        await h.tick(1);
        expect(await question).toMatchObject({ outcome: "timedOut" });
        expect(h.last("cancel").id).toBe(h.last("question").id);
    });

    it("sweeps queued roots of already-open ownerless jobs on a disconnected expiry, leaves nothing to attach, and gives a fresh root its full allowance", async () => {
        const h = harness();
        h.attached.value = false;
        h.delivering.value = false;
        const b = h.open("b");
        const c = h.open("c");
        await h.tick(1);
        // This job opened at the dispatch time is eligible too; b and c opened earlier.
        const a = h.open("a");
        const first = a.channel.callback("editoutput", { text: "first" });
        const firstEvent = h.last("callback");
        expect(firstEvent).toMatchObject({ job: "a", deadline: h.clock.value + CALLBACK_TIMEOUT_MS });
        const queued: Promise<QuestionResult | CallbackResult>[] = [
            a.channel.callback("editoutput", { text: "same job" }),
            b.channel.ask({ kind: "alertConfirm", payload: { message: "other job" } }),
            c.channel.callback("editoutput", { text: "third job" }),
        ];
        await h.tick(CALLBACK_TIMEOUT_MS - 1);
        for (const request of [first, ...queued]) {
            expect(await h.state(request)).toBe("pending");
        }
        expect(h.sent).toEqual([firstEvent]);
        expect(h.hydrations).toEqual(["a"]);

        await h.tick(1);
        // Never delivered (no owner took them): no `delivered` flag.
        for (const request of [first, ...queued]) {
            expect(await h.state(request)).toEqual({ outcome: "disconnected", error: expect.any(String) });
        }
        // Only the dispatched root was hydrated or sent, and only it receives a cancel.
        const expiredEvents = [firstEvent, { type: "cancel", epoch: "e", id: firstEvent.id, job: "a" }];
        expect(h.sent).toEqual(expiredEvents);
        expect(h.hydrations).toEqual(["a"]);
        h.attached.value = true;
        h.delivering.value = true;
        for (const link of [a, b, c]) {
            link.handleAttach();
        }
        expect(h.sent).toEqual(expiredEvents);
        expect(h.hydrations).toEqual(["a"]);

        const fresh = c.channel.callback("editoutput", { text: "fresh" });
        const freshEvent = h.last("callback");
        expect(freshEvent).toMatchObject({
            job: "c",
            payload: { text: "fresh" },
            deadline: h.clock.value + CALLBACK_TIMEOUT_MS,
        });
        expect(h.sent).toEqual([...expiredEvents, freshEvent]);
        expect(h.hydrations).toEqual(["a", "c"]);
        c.close("end");
        await fresh;
    });

    it("keeps attached and newer jobs' queued roots through another job's disconnected expiry and drain hold, then dispatches them FIFO with full allowances", async () => {
        const h = harness();
        const a = h.open("a");
        const b = h.open("b", { attached: { value: true } });
        const firstTimeout = QUESTION_TIMEOUT_MS + CALLBACK_TIMEOUT_MS;
        const first = a.channel.callback("editoutput", { text: "first" }, { timeoutMs: firstTimeout });
        const firstEvent = h.last("callback");
        const question = b.channel.ask({ kind: "alertConfirm", payload: { message: "attached job" } });
        // The first callback was taken by an owner before it disconnected. Only b still has one.
        h.attached.value = false;
        h.delivering.value = false;
        await h.tick(1);
        const c = h.open("c");
        const newer = c.channel.callback("editoutput", { text: "newer job" });
        await h.tick(firstTimeout - 1);
        expect(await h.state(first)).toMatchObject({ outcome: "disconnected" });
        expect(await h.state(question)).toBe("pending");
        expect(await h.state(newer)).toBe("pending");
        const expiredEvents = [firstEvent, { type: "cancel", epoch: "e", id: firstEvent.id, job: "a" }];
        expect(h.sent).toEqual(expiredEvents);
        expect(h.hydrations).toEqual(["a"]);

        // Surviving roots still wait for the delivered callback to drain, past their own allowances.
        await h.tick(CANCELLED_CALLBACK_DRAIN_MS - 1);
        expect(await h.state(question)).toBe("pending");
        expect(await h.state(newer)).toBe("pending");
        expect(h.sent).toEqual(expiredEvents);
        expect(h.hydrations).toEqual(["a"]);
        h.delivering.value = true;
        expect(a.drained(firstEvent.id)).toBe(true);
        const questionEvent = h.last("question");
        expect(questionEvent).toMatchObject({ job: "b", deadline: h.clock.value + QUESTION_TIMEOUT_MS });
        expect(h.sent).toEqual([...expiredEvents, questionEvent]);
        expect(await h.state(newer)).toBe("pending");
        expect(h.hydrations).toEqual(["a"]);
        await h.tick(QUESTION_TIMEOUT_MS - 1);
        expect(await h.state(question)).toBe("pending");
        expect(await h.state(newer)).toBe("pending");

        h.delivering.value = false;
        await h.tick(1);
        expect(await h.state(question)).toMatchObject({ outcome: "timedOut" });
        const newerEvent = h.last("callback");
        expect(newerEvent).toMatchObject({
            job: "c",
            payload: { text: "newer job" },
            deadline: h.clock.value + CALLBACK_TIMEOUT_MS,
        });
        expect(h.hydrations).toEqual(["a", "c"]);
        expect(h.sent).toEqual([
            ...expiredEvents,
            questionEvent,
            { type: "cancel", epoch: "e", id: questionEvent.id, job: "b" },
            newerEvent,
        ]);
        c.close("end");
        await newer;
    });

    it("gives an ownerless root of a job opened after the expired one's dispatch its own allowance from its dispatch, sweeps what queued behind it at its expiry, and ends a queued one meanwhile only with its job or its signal, without a cancel", async () => {
        const h = harness();
        h.attached.value = false;
        h.delivering.value = false;
        const a = h.open("a");
        const controller = new AbortController();
        const first = a.channel.callback("editoutput", { text: "1" }, { timeoutMs: 100 });
        expect(h.last("callback")).toMatchObject({ job: "a", deadline: 1_100 });
        await h.tick(10);
        // Opened after the first root's dispatch: their owners may not have attached yet.
        const b = h.open("b");
        const c = h.open("c");
        const d = h.open("d");
        const second = b.channel.callback("editoutput", { text: "2" }, { timeoutMs: 100 });
        const closing = d.channel.ask({ kind: "alertConfirm", payload: { message: "closing" } }, { timeoutMs: 100 });
        const signalled = c.channel.ask(
            { kind: "alertConfirm", payload: { message: "signalled" } },
            { timeoutMs: 100, signal: controller.signal },
        );
        await h.tick(90);
        expect(await first).toMatchObject({ outcome: "disconnected" });
        expect(h.last("callback")).toMatchObject({ job: "b", payload: { text: "2" }, deadline: 1_200 });
        // Long past their own allowances, the two questions are still queued.
        await h.tick(50);
        expect(await h.state(second)).toBe("pending");
        expect(await h.state(closing)).toBe("pending");
        expect(await h.state(signalled)).toBe("pending");
        d.close("The job has ended");
        expect(await closing).toEqual({ outcome: "aborted", error: "The job has ended" });
        controller.abort();
        expect(await signalled).toEqual({ outcome: "aborted", error: "The request ended" });
        // The first job was opened before the second root's dispatch: its new root ends with that root.
        const third = a.channel.callback("editoutput", { text: "3" }, { timeoutMs: 100 });
        await h.tick(49);
        expect(await h.state(second)).toBe("pending");
        expect(await h.state(third)).toBe("pending");
        await h.tick(1);
        expect(await second).toMatchObject({ outcome: "disconnected" });
        expect(await third).toMatchObject({ outcome: "disconnected" });
        expect(h.ofType("question")).toHaveLength(0);
        expect(h.hydrations).toEqual(["a", "b"]);
        expect(h.ofType("cancel").map((event) => event.job)).toEqual(["a", "b"]);
        // Nothing is left on the lane.
        void c.channel.callback("editoutput", { text: "later" });
        expect(h.last("callback")).toMatchObject({ job: "c", deadline: h.clock.value + CALLBACK_TIMEOUT_MS });
    });

    it("expires a root whose allowance is used up at its dispatch (a zero timeout) without hydrating or sending it, and promotes the next root exactly once", async () => {
        const h = harness();
        const a = h.open("a");
        const b = h.open("b");
        const c = h.open("c");
        const blocking = a.channel.callback("editoutput", { text: "first" });
        const blockingId = h.last("callback").id;
        const zero = b.channel.callback("editoutput", { text: "zero" }, { timeoutMs: 0 });
        const next = c.channel.callback("editoutput", { text: "next" });
        h.clock.value += 5_000;
        h.answer(a, blockingId);
        expect(await blocking).toMatchObject({ outcome: "answered" });
        expect(h.hydrations).toEqual(["a", "c"]);
        expect(h.ofType("callback").map((event) => event.job)).toEqual(["a", "c"]);
        expect(await zero).toMatchObject({ outcome: "timedOut" });
        expect(h.last("callback").deadline).toBe(h.clock.value + CALLBACK_TIMEOUT_MS);
        // No `cancel` for a request the client never got.
        expect(h.ofType("cancel")).toHaveLength(0);
        h.answer(c, h.last("callback").id);
        expect(await next).toMatchObject({ outcome: "answered" });
        // Its timer is gone with it.
        await h.tick(CALLBACK_TIMEOUT_MS + 1);
        expect(h.ofType("cancel")).toHaveLength(0);
    });

    it("caps a child by its parent's dispatch deadline after a delayed dispatch, and watches a callback only while it is outstanding and in time", async () => {
        const h = harness();
        const a = h.open("a");
        const b = h.open("b");
        const blocking = a.channel.callback("editoutput", { text: "first" }, { timeoutMs: 1_000 });
        const blockingId = h.last("callback").id;
        const parent = b.channel.callback("editoutput", { text: "parent" }, { timeoutMs: 500 });
        h.clock.value += 300;
        h.answer(a, blockingId);
        expect(await blocking).toMatchObject({ outcome: "answered" });
        const parentId = h.last("callback").id;
        expect(h.last("callback")).toMatchObject({ job: "b", deadline: 1_800 });
        const settled = vi.fn();
        expect(b.watchCallback(parentId, settled)).not.toBeNull();
        // Only its own job knows it; a settled one is not watched.
        expect(a.watchCallback(parentId, () => {})).toBeNull();
        expect(a.watchCallback(blockingId, () => {})).toBeNull();
        // A child made after the delayed dispatch is capped by the parent's deadline from that dispatch.
        const child = a.channel.callback("editoutput", { text: "child" }, { parentId, timeoutMs: 5_000 });
        expect(h.last("callback")).toMatchObject({ job: "a", parentId, deadline: 1_800 });
        // At the parent's deadline, before its timer fired: the watch is refused and the clock settles it.
        h.clock.value = 1_800;
        expect(b.watchCallback(parentId, () => {})).toBeNull();
        expect(await parent).toMatchObject({ outcome: "timedOut" });
        expect(await child).toMatchObject({ outcome: "aborted" });
        expect(settled).toHaveBeenCalledTimes(1);
    });
});

describe("the hub: owner absence", () => {
    it.each(["timer", "attach", "answer", "chunk"] as const)(
        "disconnects an abandoned callback at the absence deadline on %s",
        async (gate) => {
            const h = harness();
            let absentSince: number | null = null;
            const link = h.open("a", {
                ownerAbsentDeadline: () => (absentSince === null ? Infinity : absentSince + 120_000),
            });
            const onChunk = vi.fn();
            const pending = link.channel.callback("editoutput", { text: "partial" }, { timeoutMs: 300_000, onChunk });
            const request = h.last("callback");
            h.clock.value += 10_000;
            h.attached.value = false;
            absentSince = h.clock.value;
            link.ownerChanged();
            h.clock.value += 119_999;
            expect(link.watchCallback(request.id, () => {})).not.toBeNull();
            expect(await h.state(pending)).toBe("pending");
            // Move only the authoritative clock: traffic must enforce a deadline even if no timer ran.
            h.clock.value += 1;
            if (gate === "timer") await vi.advanceTimersByTimeAsync(120_000);
            if (gate === "attach") link.handleAttach();
            if (gate === "answer") h.answer(link, request.id, "too late");
            if (gate === "chunk") link.handleMessage({ type: "chunk", id: request.id, text: "too late" });
            expect(await h.state(pending)).toMatchObject({ outcome: "disconnected" });
            expect(onChunk).not.toHaveBeenCalled();
            expect(h.ofType("callback")).toHaveLength(1);
            expect(h.last("cancel").id).toBe(request.id);
        },
    );

    it("replays a callback when the owner returns inside the wait without extending its own deadline", async () => {
        const h = harness();
        let absentSince: number | null = null;
        const link = h.open("a", {
            ownerAbsentDeadline: () => (absentSince === null ? Infinity : absentSince + 120_000),
        });
        const pending = link.channel.callback("editoutput", { text: "again" }, { timeoutMs: 300_000 });
        const request = h.last("callback");
        h.attached.value = false;
        absentSince = h.clock.value;
        link.ownerChanged();
        await h.tick(119_999);
        link.expireOverdue();
        h.attached.value = true;
        absentSince = null;
        link.ownerChanged();
        link.handleAttach();
        expect(h.ofType("callback")).toEqual([request, { ...request, replay: true }]);
        // The old absence wakeup must not end a request after the owner returned.
        await h.tick(1);
        expect(await h.state(pending)).toBe("pending");
        expect(h.ofType("cancel")).toEqual([]);
        await h.tick(request.deadline - h.clock.value - 1);
        expect(await h.state(pending)).toBe("pending");
        await h.tick(1);
        expect(await h.state(pending)).toMatchObject({ outcome: "timedOut" });
        expect(h.ofType("cancel").map((event) => event.id)).toEqual([request.id]);
    });

    it("settles the same client's ownerless queued chat roots but keeps a delivered callback's drain hold", async () => {
        const h = harness();
        let absenceDeadline = Infinity;
        const a = h.open("a", { chatId: "first", ownerAbsentDeadline: () => absenceDeadline });
        const b = h.open("b", { chatId: "second", ownerAbsentDeadline: () => absenceDeadline });
        const delivered = a.channel.callback("editoutput", { text: "running" }, { timeoutMs: 300_000 });
        const id = h.last("callback").id;
        const queuedCallback = b.channel.callback("editoutput", { text: "queued" });
        const queuedQuestion = b.channel.ask({ kind: "alertConfirm", payload: { message: "queued?" } });
        h.attached.value = false;
        absenceDeadline = h.clock.value + 120_000;
        a.ownerChanged();
        h.clock.value = absenceDeadline;
        a.expireOverdue();
        for (const pending of [delivered, queuedCallback, queuedQuestion]) {
            expect(await h.state<QuestionResult | CallbackResult>(pending)).toMatchObject({ outcome: "disconnected" });
        }
        expect(h.ofType("cancel").map((event) => event.id)).toEqual([id]);
        h.attached.value = true;
        absenceDeadline = Infinity;
        a.handleAttach();
        b.handleAttach();
        expect(h.ofType("callback")).toHaveLength(1);
        expect(h.ofType("question")).toHaveLength(0);
        const next = b.channel.ask({ kind: "alertConfirm", payload: { message: "fresh?" } });
        expect(await h.state(next)).toBe("pending");
        expect(h.ofType("question")).toHaveLength(0);
        expect(a.drained(id)).toBe(true);
        expect(h.ofType("question")).toHaveLength(1);
        h.answer(b, h.last("question").id, true);
        expect(await next).toEqual({ outcome: "answered", value: true });
    });

    it.each(["dispatched callback", "cancelled callback's drain hold"] as const)(
        "expires a newer queued root at its own absence deadline behind a %s without changing the drain hold",
        async (blocker) => {
            const h = harness();
            const aAttached = { value: true };
            const bAttached = { value: true };
            let aDeadline = Infinity;
            let bDeadline = Infinity;
            const a = h.open("a", { attached: aAttached, ownerAbsentDeadline: () => aDeadline });
            const abort = new AbortController();
            const running = a.channel.callback(
                "editoutput",
                { text: "long callback" },
                { timeoutMs: 300_000, signal: abort.signal },
            );
            const runningId = h.last("callback").id;
            await h.tick(1);
            // B must open after A dispatched: the older-channel sweep cannot settle this root.
            const b = h.open("b", { attached: bAttached, ownerAbsentDeadline: () => bDeadline });
            const queued = b.channel.callback("editoutput", { text: "queued" });
            const c = h.open("c");
            const next = c.channel.callback("editoutput", { text: "after the drain" });
            if (blocker === "cancelled callback's drain hold") {
                aAttached.value = false;
                aDeadline = h.clock.value + 120_000;
                a.ownerChanged();
                await h.tick(10_000);
            }
            bAttached.value = false;
            bDeadline = h.clock.value + 120_000;
            b.ownerChanged();
            if (Number.isFinite(aDeadline)) {
                await h.tick(aDeadline - h.clock.value);
                expect(await h.state(running)).toMatchObject({ outcome: "disconnected" });
            }
            await h.tick(bDeadline - h.clock.value - 1);
            expect(await h.state(queued)).toBe("pending");
            await h.tick(1);
            expect(await h.state(queued)).toMatchObject({ outcome: "disconnected" });
            expect(h.ofType("callback").map((event) => event.job)).toEqual(["a"]);
            expect(h.hydrations).toEqual(["a"]);
            if (blocker === "dispatched callback") {
                expect(await h.state(running)).toBe("pending");
                abort.abort();
                expect(await h.state(running)).toMatchObject({ outcome: "aborted" });
                aDeadline = h.clock.value;
            }
            expect(h.ofType("cancel").map((event) => event.id)).toEqual([runningId]);
            const drainEnd = aDeadline + CANCELLED_CALLBACK_DRAIN_MS;
            await h.tick(drainEnd - h.clock.value - 1);
            expect(await h.state(next)).toBe("pending");
            expect(h.ofType("callback").map((event) => event.job)).toEqual(["a"]);
            await h.tick(1);
            expect(h.ofType("callback").map((event) => event.job)).toEqual(["a", "c"]);
            h.answer(c, h.last("callback").id);
            expect(await next).toMatchObject({ outcome: "answered" });
            expect(a.drained(runningId)).toBe(false);
        },
    );

    it.each([
        { absence: 119_999, outcome: "answered" },
        { absence: 120_000, outcome: "disconnected" },
    ] as const)(
        "settles a newer queued root as $outcome when its owner reattaches after $absence ms",
        async ({ absence, outcome }) => {
            const h = harness();
            const a = h.open("a");
            const running = a.channel.callback("editoutput", { text: "long callback" }, { timeoutMs: 300_000 });
            const runningId = h.last("callback").id;
            h.clock.value += 1;
            const bAttached = { value: true };
            let bDeadline = Infinity;
            const b = h.open("b", { attached: bAttached, ownerAbsentDeadline: () => bDeadline });
            const queued = b.channel.callback("editoutput", { text: "queued" }, { timeoutMs: 20_000 });
            bAttached.value = false;
            bDeadline = h.clock.value + 120_000;
            b.ownerChanged();
            // No timer fires: an attach checks the authoritative clock before clearing absence.
            h.clock.value += absence;
            b.expireOverdue();
            bAttached.value = true;
            bDeadline = Infinity;
            b.ownerChanged();
            b.handleAttach();
            expect(await h.state(queued)).toEqual(
                outcome === "answered" ? "pending" : expect.objectContaining({ outcome }),
            );
            expect(h.ofType("callback").map((event) => event.job)).toEqual(["a"]);
            if (outcome === "answered") {
                // The owner is back, but the lane remains held beyond the old absence deadline.
                h.clock.value += 1_000;
                await vi.advanceTimersByTimeAsync(121_000);
                expect(await h.state(queued)).toBe("pending");
                expect(h.ofType("callback").map((event) => event.job)).toEqual(["a"]);
            }
            h.answer(a, runningId);
            expect(await running).toMatchObject({ outcome: "answered" });
            if (outcome === "answered") {
                expect(h.last("callback")).toMatchObject({ job: "b", deadline: h.clock.value + 20_000 });
                expect(h.last("callback").replay).toBeUndefined();
                h.answer(b, h.last("callback").id);
            }
            expect(await h.state(queued)).toMatchObject({ outcome });
            expect(h.ofType("callback").map((event) => event.job)).toEqual(outcome === "answered" ? ["a", "b"] : ["a"]);
            expect(h.ofType("cancel")).toEqual([]);
        },
    );

    it("caps a child by its absent parent's deadline and refuses nesting in that parent after expiry", async () => {
        const h = harness();
        let absenceDeadline = Infinity;
        const parentAttached = { value: true };
        const a = h.open("a", { attached: parentAttached, ownerAbsentDeadline: () => absenceDeadline });
        // Another job of the same client remains attached, so only inheritance can cap this child.
        const b = h.open("b");
        const parent = a.channel.callback("editoutput", { text: "parent" }, { timeoutMs: 300_000 });
        const parentId = h.last("callback").id;
        parentAttached.value = false;
        absenceDeadline = h.clock.value + 120_000;
        a.ownerChanged();
        h.clock.value += 1_000;
        const child = b.channel.callback("editoutput", { text: "child" }, { parentId, timeoutMs: 300_000 });
        expect(h.last("callback")).toMatchObject({ parentId, deadline: absenceDeadline });
        h.clock.value = absenceDeadline;
        h.answer(b, h.last("callback").id);
        expect(await h.state(child)).toMatchObject({ outcome: "disconnected" });
        const lateChild = b.channel.callback("editoutput", { text: "late" }, { parentId });
        expect(await h.state(parent)).toMatchObject({ outcome: "disconnected" });
        expect(await lateChild).toMatchObject({ outcome: "refused", refusal: "nesting" });
        expect(h.ofType("callback")).toHaveLength(2);
    });

    it("refuses to dispatch work after an owner that never attached exhausted its absence allowance", async () => {
        const h = harness();
        h.attached.value = false;
        const admittedAt = h.clock.value;
        const link = h.open("a", { ownerAbsentDeadline: () => admittedAt + 120_000 });
        h.clock.value += 120_000;
        const pending = link.channel.callback("editoutput", { text: "late request" }, { timeoutMs: 300_000 });
        expect(await h.state(pending)).toMatchObject({ outcome: "disconnected" });
        expect(h.ofType("callback")).toHaveLength(0);
        expect(h.hydrations).toEqual([]);
    });
});

describe("the hub: the lane a cancelled callback keeps", () => {
    it("holds the lane after cancelling a delivered callback until its job reports it drained, then dispatches the next root with its whole allowance; a report for a callback that holds nothing answers false", async () => {
        const h = harness();
        const a = h.open("a");
        const b = h.open("b");
        const c = h.open("c");
        const other = h.open("o", { clientId: "other" });
        const held = a.channel.callback("editoutput", { text: "held" }, { timeoutMs: 1_000 });
        const heldId = h.last("callback").id;
        const next = b.channel.callback("editoutput", { text: "next" });
        await h.tick(1_000);
        expect(await held).toMatchObject({ outcome: "timedOut" });
        expect(h.last("cancel").id).toBe(heldId);
        // The lane is free of requests, yet b's root is not sent: the tab may still run the hook.
        expect(h.hydrations).toEqual(["a"]);
        expect(h.ofType("callback")).toHaveLength(1);
        const later = c.channel.callback("editoutput", { text: "later" });
        expect(h.ofType("callback")).toHaveLength(1);
        // Another client's lane is its own.
        void other.channel.callback("editoutput", { text: "o" });
        expect(h.last("callback")).toMatchObject({ job: "o" });
        // Only the callback's own job releases it, once.
        expect(b.drained(heldId)).toBe(false);
        expect(a.drained("nope")).toBe(false);
        expect(h.ofType("callback")).toHaveLength(2);
        h.clock.value += 5_000;
        expect(a.drained(heldId)).toBe(true);
        expect(h.last("callback")).toMatchObject({ job: "b", payload: { text: "next" } });
        expect(h.last("callback").deadline).toBe(h.clock.value + CALLBACK_TIMEOUT_MS);
        expect(h.hydrations).toEqual(["a", "o", "b"]);
        expect(a.drained(heldId)).toBe(false);
        // An answered root holds nothing: c's root follows at once.
        h.answer(b, h.last("callback").id);
        expect(await next).toMatchObject({ outcome: "answered" });
        expect(h.last("callback")).toMatchObject({ job: "c", payload: { text: "later" } });
        h.answer(c, h.last("callback").id);
        expect(await later).toMatchObject({ outcome: "answered" });
        expect(h.ofType("cancel").map((event) => event.id)).toEqual([heldId]);
    });

    it("releases a hold nobody reported once CANCELLED_CALLBACK_DRAIN_MS passed since the cancel, by the clock: the timer alone frees nothing", async () => {
        const h = harness();
        const a = h.open("a");
        const b = h.open("b");
        const held = a.channel.callback("editoutput", { text: "held" }, { timeoutMs: 1_000 });
        const heldId = h.last("callback").id;
        const next = b.channel.callback("editoutput", { text: "next" });
        await h.tick(1_000);
        expect(await held).toMatchObject({ outcome: "timedOut" });
        // The timer fires while the clock has not reached the bound: the hold stays.
        await vi.advanceTimersByTimeAsync(CANCELLED_CALLBACK_DRAIN_MS);
        expect(h.ofType("callback")).toHaveLength(1);
        // The clock reaches the bound before the timer does: the next dispatch attempt frees it (a
        // refused child is one: it pumps the lane and queues nothing).
        const attempt = () => a.channel.callback("editoutput", { text: "x" }, { parentId: "nope" });
        h.clock.value += CANCELLED_CALLBACK_DRAIN_MS - 1;
        expect(await attempt()).toMatchObject({ outcome: "refused" });
        expect(h.ofType("callback")).toHaveLength(1);
        h.clock.value += 1;
        expect(await attempt()).toMatchObject({ outcome: "refused" });
        expect(h.last("callback")).toMatchObject({ job: "b", payload: { text: "next" } });
        expect(h.last("callback").deadline).toBe(h.clock.value + CALLBACK_TIMEOUT_MS);
        expect(a.drained(heldId)).toBe(false);
        h.answer(b, h.last("callback").id);
        expect(await next).toMatchObject({ outcome: "answered" });

        // The timer wakes the lane when the clock and the timer agree: the bound from the cancel.
        const c = h.open("c");
        const again = c.channel.callback("editoutput", { text: "again" }, { timeoutMs: 1_000 });
        const following = a.channel.callback("editoutput", { text: "following" });
        await h.tick(1_000);
        expect(await again).toMatchObject({ outcome: "timedOut" });
        expect(h.last("callback")).toMatchObject({ job: "c" });
        await h.tick(CANCELLED_CALLBACK_DRAIN_MS - 1);
        expect(h.last("callback")).toMatchObject({ job: "c" });
        await h.tick(1);
        expect(h.last("callback")).toMatchObject({ job: "a", payload: { text: "following" } });
        expect(h.last("callback").deadline).toBe(h.clock.value + CALLBACK_TIMEOUT_MS);
        h.answer(a, h.last("callback").id);
        expect(await following).toMatchObject({ outcome: "answered" });
    });

    it("releases a hold on a late valid answer of the callback, one that itself causes the expiry included; a malformed answer or one of another id releases nothing", async () => {
        const h = harness();
        const a = h.open("a");
        const b = h.open("b");
        const c = h.open("c");
        const held = a.channel.callback("editoutput", { text: "held" }, { timeoutMs: 1_000 });
        const heldId = h.last("callback").id;
        const next = b.channel.callback("editoutput", { text: "next" });
        await h.tick(1_000);
        expect(await held).toMatchObject({ outcome: "timedOut" });
        a.handleMessage({ type: "answer", id: heldId, outcome: "answered" });
        a.handleMessage({ type: "answer", id: heldId, outcome: "failed", failure: "hook" });
        a.handleMessage({ type: "answer", id: heldId, outcome: "cancelled" });
        a.handleMessage({ type: "chunk", id: heldId, text: "x" });
        a.handleMessage({ type: "answer", id: "nope", outcome: "answered", value: 1 });
        b.handleMessage({ type: "answer", id: heldId, outcome: "answered", value: 1 });
        expect(h.ofType("callback")).toHaveLength(1);
        a.handleMessage({ type: "answer", id: heldId, outcome: "failed", failure: "hook", error: "late" });
        expect(h.last("callback")).toMatchObject({ job: "b", payload: { text: "next" } });
        const nextId = h.last("callback").id;
        expect(a.drained(heldId)).toBe(false);

        // The clock passed b's deadline when its answer arrives: the answer expires it (a cancel to
        // the tab), and, being the tab's word that the hook is over, frees the lane at once.
        const after = c.channel.callback("editoutput", { text: "after" });
        h.clock.value += CALLBACK_TIMEOUT_MS;
        h.answer(b, nextId, "too late");
        expect(await next).toMatchObject({ outcome: "timedOut" });
        expect(h.last("cancel").id).toBe(nextId);
        expect(h.last("callback")).toMatchObject({ job: "c", payload: { text: "after" } });
        expect(h.last("callback").deadline).toBe(h.clock.value + CALLBACK_TIMEOUT_MS);
        expect(b.drained(nextId)).toBe(false);
        h.answer(c, h.last("callback").id);
        expect(await after).toMatchObject({ outcome: "answered" });
    });

    it("holds for a cancelled child without blocking its parent's next child; a callback that was never delivered, a question, and a signal abort after the answer hold nothing", async () => {
        const h = harness();
        const a = h.open("a");
        const b = h.open("b");
        const parent = a.channel.callback("editoutput", { text: "parent" }, { timeoutMs: 10_000 });
        const parentId = h.last("callback").id;
        const root = b.channel.callback("editoutput", { text: "root" });
        const controller = new AbortController();
        const child = b.channel.callback("editoutput", { text: "child" }, { parentId, signal: controller.signal });
        const childId = h.last("callback").id;
        controller.abort();
        expect(await child).toMatchObject({ outcome: "aborted" });
        expect(h.last("cancel").id).toBe(childId);
        // The parent goes on with another child at once: the hold blocks roots only.
        const sibling = b.channel.callback("editoutput", { text: "sibling" }, { parentId });
        expect(h.last("callback")).toMatchObject({ job: "b", parentId, payload: { text: "sibling" } });
        h.answer(b, h.last("callback").id, "S");
        expect(await sibling).toEqual({ outcome: "answered", value: "S" });
        h.answer(a, parentId, "P");
        expect(await parent).toEqual({ outcome: "answered", value: "P" });
        // The parent answered, but the cancelled child may still run: b's root waits for it.
        expect(h.last("callback")).toMatchObject({ payload: { text: "sibling" } });
        expect(a.drained(childId)).toBe(false);
        expect(b.drained(childId)).toBe(true);
        expect(h.last("callback")).toMatchObject({ job: "b", payload: { text: "root" } });
        h.answer(b, h.last("callback").id);
        expect(await root).toMatchObject({ outcome: "answered" });

        // A callback no socket took (the owner attached, the send refused) expires with a cancel
        // but holds nothing: the next root follows at once. A question's expiry holds nothing either.
        h.delivering.value = false;
        const undelivered = a.channel.callback("editoutput", { text: "undelivered" }, { timeoutMs: 100 });
        const undeliveredId = h.last("callback").id;
        const question = b.channel.ask({ kind: "alertConfirm", payload: { message: "q" } }, { timeoutMs: 100 });
        const following = a.channel.callback("editoutput", { text: "following" });
        await h.tick(100);
        expect(await undelivered).toMatchObject({ outcome: "timedOut" });
        expect(h.ofType("cancel").map((event) => event.id)).toEqual([childId, undeliveredId]);
        expect(h.last("question")).toMatchObject({ job: "b" });
        await h.tick(100);
        expect(await question).toMatchObject({ outcome: "timedOut" });
        expect(h.last("callback")).toMatchObject({ job: "a", payload: { text: "following" } });
        h.delivering.value = true;
        h.answer(a, h.last("callback").id);
        expect(await following).toMatchObject({ outcome: "answered" });
        // A signal that aborts after the answer settles nothing, so nothing is held.
        const later = new AbortController();
        const answered = a.channel.callback("editoutput", { text: "answered" }, { signal: later.signal });
        h.answer(a, h.last("callback").id);
        expect(await answered).toMatchObject({ outcome: "answered" });
        later.abort();
        void b.channel.callback("editoutput", { text: "free" });
        expect(h.last("callback")).toMatchObject({ job: "b", payload: { text: "free" } });
    });
});

describe("callback lanes after ownership transfer", () => {
    it("moves queued roots away from the creator and serializes them behind the new owner's running root", async () => {
        const h = harness();
        const creator = h.open("creator-other-chat");
        const moving = h.open("moving-chat");
        const worker = h.open("worker-chat", { clientId: "worker" });
        const creatorRoot = creator.channel.callback("editoutput", { text: "creator busy" });
        const creatorId = h.last("callback").id;
        const movedRoot = moving.channel.callback("editoutput", { text: "move me" });
        const workerRoot = worker.channel.callback("editoutput", { text: "worker busy" });
        const workerId = h.last("callback").id;
        expect(moving.transferOwner("worker")).toBe(true);
        expect(h.ofType("callback").map((event) => event.job)).toEqual(["creator-other-chat", "worker-chat"]);
        h.answer(worker, workerId);
        await workerRoot;
        expect(h.last("callback")).toMatchObject({ job: "moving-chat", payload: { text: "move me" } });
        expect(await h.state(creatorRoot)).toBe("pending");
        h.answer(moving, h.last("callback").id, "moved answer");
        expect(await movedRoot).toMatchObject({ value: "moved answer" });
        h.answer(creator, creatorId);
        await creatorRoot;
        // Both lanes are free after settlement, including the entry removed from the old queue.
        const a = creator.channel.callback("editoutput", { text: "creator next" });
        const aId = h.last("callback").id;
        const b = worker.channel.callback("editoutput", { text: "worker next" });
        expect(
            h
                .ofType("callback")
                .slice(-2)
                .map((event) => event.job),
        ).toEqual(["creator-other-chat", "worker-chat"]);
        h.answer(worker, h.last("callback").id);
        h.answer(creator, aId);
        await Promise.all([a, b]);
    });

    it("redispatches an undelivered request only after the new owner's root settles with a fresh sixty seconds", async () => {
        const h = harness();
        const attached = { value: false };
        const moving = h.open("moving-chat", { attached });
        const worker = h.open("worker-chat", { clientId: "worker" });
        h.delivering.value = false;
        const moved = moving.channel.callback("editoutput", { text: "absent" });
        h.delivering.value = true;
        const own = worker.channel.callback("editoutput", { text: "working" });
        const ownId = h.last("callback").id;
        await h.tick(50_000);
        attached.value = true;
        expect(moving.transferOwner("worker")).toBe(true);
        expect(h.ofType("callback").map((event) => event.job)).toEqual(["moving-chat", "worker-chat"]);
        await h.tick(9_999);
        h.answer(worker, ownId);
        await own;
        const dispatched = h.last("callback");
        expect(dispatched).toMatchObject({ job: "moving-chat", deadline: h.clock.value + CALLBACK_TIMEOUT_MS });
        expect(dispatched).not.toHaveProperty("replay");
        await h.tick(1);
        expect(await h.state(moved)).toBe("pending");
        h.answer(moving, dispatched.id, "first delivery");
        expect(await moved).toEqual({ outcome: "answered", value: "first delivery" });
    });

    it("keeps a cancelled delivered callback's drain hold on its dispatch client after a transfer", async () => {
        const h = harness();
        const moving = h.open("moving-chat");
        const creator = h.open("creator-other-chat");
        const controller = new AbortController();
        const delivered = moving.channel.callback("editoutput", { text: "running" }, { signal: controller.signal });
        const id = h.last("callback").id;
        const oldQueued = creator.channel.callback("editoutput", { text: "old lane" });
        const newQueued = moving.channel.callback("editoutput", { text: "new lane" });
        expect(moving.transferOwner("worker")).toBe(false);
        moving.deferTransfer(true);
        controller.abort();
        expect(await delivered).toMatchObject({ outcome: "aborted" });
        expect(moving.transferOwner("worker")).toBe(true);
        expect(h.ofType("callback").map((event) => event.payload)).toEqual([{ text: "running" }, { text: "new lane" }]);
        const newId = h.last("callback").id;
        expect(moving.drained(id, "third")).toBe(false);
        expect(moving.drained(id, "worker")).toBe(false);
        expect(await h.state(oldQueued)).toBe("pending");
        expect(moving.drained(id, "tab")).toBe(true);
        expect(h.last("callback")).toMatchObject({ job: "creator-other-chat", payload: { text: "old lane" } });
        h.answer(creator, h.last("callback").id);
        h.answer(moving, newId);
        await Promise.all([oldQueued, newQueued]);
        expect(moving.drained(id, "tab")).toBe(false);
    });
});
