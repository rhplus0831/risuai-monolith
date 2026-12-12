// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallbackResult, GenerationHooks, QuestionResult } from "../../../shared/jobs.ts";
import { MAX_PROVIDER_TEXT_CHARS, NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import {
    CALLBACK_TIMEOUT_MS,
    createChannelHub,
    isBarrierFailure,
    parseGenerationHooks,
    QUESTION_TIMEOUT_MS,
} from "../jobs/channel.ts";
import { harness, receipt, targets, validHooks } from "./jobChannelHarness.ts";

afterEach(() => {
    vi.useRealTimers();
});

describe("parseGenerationHooks", () => {
    it("takes a missing list as none, deduplicates, deep-copies the provider descriptors, and refuses malformed lists", () => {
        expect(parseGenerationHooks(undefined)).toEqual(NO_GENERATION_HOOKS);
        expect(parseGenerationHooks(undefined)).not.toBe(NO_GENERATION_HOOKS);
        const parsed = parseGenerationHooks(validHooks) as GenerationHooks;
        expect(parsed).toEqual({ ...validHooks, mcpTools: ["plugin:tool"] });
        // A copy: the client's descriptor is frozen at creation.
        validHooks.providers[0].model.flags.push(9);
        expect(parsed.providers[0].model.flags).toEqual([1, 2]);
        validHooks.providers[0].model.flags.pop();
        expect(
            parseGenerationHooks({ ...validHooks, scripts: ["editoutput", "editoutput", "editdisplay"] }),
        ).toMatchObject({
            scripts: ["editoutput", "editdisplay"],
        });
        for (const [bad, message] of [
            [null, /must be an object/],
            ["x", /must be an object/],
            [[], /must be an object/],
            [{ ...validHooks, replacers: { beforeRequest: true } }, /replacers/],
            [{ ...validHooks, scripts: "editoutput" }, /scripts/],
            [{ ...validHooks, scripts: ["dance"] }, /scripts/],
            [{ ...validHooks, interceptors: 1 }, /interceptors/],
            [{ ...validHooks, chatOutput: "yes" }, /chatOutput/],
            [{ ...validHooks, providers: [{ name: "x", model: {} }] }, /providers/],
            [{ ...validHooks, providers: [{ name: "", model: validHooks.providers[0].model }] }, /providers/],
            [
                {
                    ...validHooks,
                    providers: [{ name: "x", model: { ...validHooks.providers[0].model, flags: ["a"] } }],
                },
                /providers/,
            ],
            [{ ...validHooks, mcpTools: [1] }, /mcpTools/],
        ] as [unknown, RegExp][]) {
            const result = parseGenerationHooks(bad);
            expect(typeof result, JSON.stringify(bad)).toBe("string");
            expect(result).toMatch(message);
        }
    });

    it("keeps pluginsWithheld true and omits the key for false or absent", () => {
        expect(parseGenerationHooks({ ...NO_GENERATION_HOOKS, pluginsWithheld: true })).toStrictEqual({
            ...NO_GENERATION_HOOKS,
            pluginsWithheld: true,
        });
        expect(parseGenerationHooks({ ...NO_GENERATION_HOOKS, pluginsWithheld: false })).toStrictEqual(
            NO_GENERATION_HOOKS,
        );
        expect(parseGenerationHooks(NO_GENERATION_HOOKS)).toStrictEqual(NO_GENERATION_HOOKS);
    });

    it("isBarrierFailure reads the failure source, never the text", () => {
        expect(isBarrierFailure({ outcome: "failed", failure: "barrier", error: "x" })).toBe(true);
        expect(isBarrierFailure({ outcome: "failed", failure: "hook", error: "barrier failed" })).toBe(false);
        expect(isBarrierFailure({ outcome: "failed", failure: "protocol", error: "x" })).toBe(false);
        expect(isBarrierFailure({ outcome: "timedOut" })).toBe(false);
        expect(isBarrierFailure({ outcome: "answered", value: { failure: "barrier" } })).toBe(false);
    });
});

describe("the hub: notices and questions", () => {
    it("sends a notice at once, even while a question is outstanding, and drops one after close", () => {
        const h = harness();
        const link = h.open("a");
        link.channel.notice({ kind: "alertToast", payload: { message: "hi" } });
        void link.channel.ask({ kind: "alertConfirm", payload: { message: "q" } });
        link.channel.notice({ kind: "progress", payload: { open: true, miniMsg: "", msg: "m", subMsg: "" } });
        expect(h.sent.map((event) => event.type)).toEqual(["notice", "question", "notice"]);
        expect(h.sent[0]).toMatchObject({ type: "notice", epoch: "e", kind: "alertToast", payload: { message: "hi" } });
        link.close("done");
        link.channel.notice({ kind: "alertToast", payload: { message: "late" } });
        expect(h.ofType("notice")).toHaveLength(2);
    });

    it("sends a question with its id and deadline, queues a second one until the first settles, and binds the answer to the outstanding id", async () => {
        const h = harness();
        const link = h.open("a");
        const first = link.channel.ask({ kind: "alertInput", payload: { message: "one", defaultValue: "d" } });
        const second = link.channel.ask({ kind: "alertSelect", payload: { options: ["x", "y"] } });
        expect(h.ofType("question")).toHaveLength(1);
        const q1 = h.last("question");
        expect(q1).toMatchObject({
            epoch: "e",
            kind: "alertInput",
            payload: { message: "one", defaultValue: "d" },
            deadline: h.clock.value + QUESTION_TIMEOUT_MS,
        });
        expect(q1.replay).toBeUndefined();
        expect(await h.state(first)).toBe("pending");
        // Malformed or misaddressed answers are ignored: an unknown id, a wrong type, no `value`,
        // a callback-only outcome, a bad `failed` shape, and an answer for the queued question.
        link.handleMessage({ type: "answer", id: "nope", outcome: "answered", value: 1 });
        link.handleMessage({ type: "chatter", id: q1.id });
        link.handleMessage({ type: "answer", id: q1.id, outcome: "answered" });
        link.handleMessage({ type: "answer", id: q1.id, outcome: "failed", failure: "hook", error: "x" });
        link.handleMessage({ type: "answer", id: q1.id, outcome: "timedOut" });
        link.handleMessage("answer");
        expect(await h.state(first)).toBe("pending");
        expect(h.ofType("question")).toHaveLength(1);
        h.answer(link, q1.id, "typed");
        expect(await first).toEqual({ outcome: "answered", value: "typed" });
        // No `cancel` for an answered request; the second question is sent now.
        expect(h.ofType("cancel")).toHaveLength(0);
        const q2 = h.last("question");
        expect(q2).toMatchObject({ kind: "alertSelect", payload: { options: ["x", "y"] } });
        expect(q2.id).not.toBe(q1.id);
        // A late answer for the settled one changes nothing; `cancelled` is a valid question outcome.
        h.answer(link, q1.id, "again");
        link.handleMessage({ type: "answer", id: q2.id, outcome: "cancelled" });
        expect(await second).toEqual({ outcome: "cancelled" });
        expect(await first).toEqual({ outcome: "answered", value: "typed" });
    });

    it("keeps the notices of an owner that has not attached yet within a UTF-8 byte budget, sends them on the first attach in order with the requests made meanwhile, and buffers nothing after it", async () => {
        const h = harness();
        h.attached.value = false;
        const link = h.open("a");
        // 400k UTF-16 units but 1.2 MB of UTF-8: over the budget, dropped; the small ones are kept.
        link.channel.notice({ kind: "alertNormal", payload: { message: "가".repeat(400_000) } });
        link.channel.notice({ kind: "alertNormal", payload: { message: "first" } });
        const question = link.channel.ask({ kind: "alertInput", payload: { message: "q" } });
        link.channel.notice({ kind: "alertNormal", payload: { message: "second" } });
        // A request is dispatched to the transport as before; the notices wait for the owner.
        expect(h.sent.map((event) => event.type)).toEqual(["question"]);
        h.attached.value = true;
        link.handleAttach();
        expect(
            h.sent
                .slice(1)
                .map((event) =>
                    event.type === "notice" ? (event.payload as { message: string }).message : event.type,
                ),
        ).toEqual(["first", "question", "second"]);
        expect(h.last("question").replay).toBe(true);
        expect(h.ofType("notice").some((event) => (event.payload as { message: string }).message.length > 1000)).toBe(
            false,
        );
        // After the first attach a notice goes to the transport whether or not an owner is there.
        h.attached.value = false;
        link.channel.notice({ kind: "alertNormal", payload: { message: "third" } });
        expect(h.last("notice").payload).toEqual({ message: "third" });
        expect(link.takeEarly()).toEqual([]);
        h.answer(link, h.last("question").id, "a");
        expect(await question).toEqual({ outcome: "answered", value: "a" });

        // A job that ended before any attach: the registry takes the kept notices for its terminal.
        const ended = h.open("b");
        ended.channel.notice({ kind: "alertNormal", payload: { message: "only" } });
        ended.close("done");
        expect(ended.takeEarly()).toMatchObject([
            { type: "notice", kind: "alertNormal", payload: { message: "only" } },
        ]);
        expect(ended.takeEarly()).toEqual([]);
    });

    it("refuses an unsendable payload before it takes a slot", () => {
        const h = harness();
        const link = h.open("a");
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        expect(() => link.channel.ask({ kind: "alertInput", payload: cyclic as never })).toThrow();
        expect(() => link.channel.callback("editoutput", cyclic as never)).toThrow();
        expect(h.sent).toEqual([]);
        void link.channel.ask({ kind: "alertConfirm", payload: { message: "ok" } });
        expect(h.ofType("question")).toHaveLength(1);
    });

    it("drains 10,000 buffered notices in order with one sort and at most n log n comparisons", () => {
        const h = harness();
        h.attached.value = false;
        const link = h.open("a");
        const messages = Array.from({ length: 10_000 }, (_, index) => String(index));
        for (const message of messages) {
            link.channel.notice({ kind: "alertNormal", payload: { message } });
        }
        expect(h.sent).toEqual([]);
        h.attached.value = true;

        const originalSort = Array.prototype.sort;
        let sorts = 0;
        let comparisons = 0;
        const sort = vi.spyOn(Array.prototype, "sort").mockImplementation(function (this: unknown[], compare) {
            sorts++;
            return originalSort.call(
                this,
                compare &&
                    ((a, b) => {
                        comparisons++;
                        return compare(a, b);
                    }),
            );
        });
        try {
            link.handleAttach();
        } finally {
            sort.mockRestore();
        }

        expect(sorts).toBe(1);
        expect(comparisons).toBeGreaterThan(0);
        expect(comparisons).toBeLessThanOrEqual(messages.length * Math.ceil(Math.log2(messages.length)));
        expect(h.sent).toHaveLength(messages.length);
        expect(h.ofType("notice").map((event) => (event.payload as { message: string }).message)).toEqual(messages);
        expect(link.takeEarly()).toEqual([]);
    });

    it("drains only attached audiences in insertion order and releases their UTF-8 bytes for remaining audiences", () => {
        const h = harness();
        const link = h.hub.open({
            jobId: "a",
            clientId: "tab",
            epoch: "e",
            targets,
            hooks: NO_GENERATION_HOOKS,
            send: (event) => {
                h.sent.push({ ...event, job: "a" });
                return true;
            },
            hydrate: () => [],
            ownerAttached: () => false,
            noticeAudience: (notice) => (notice.kind === "alertNormal" ? "owner" : "creator"),
        });
        // Two 300 KB owner notices and two 150 KB creator notices share the 1 MiB budget.
        const ownerMessage = "가".repeat(100_000);
        const creatorMessage = "나".repeat(50_000);
        const replacementMessage = ownerMessage + ownerMessage;
        link.channel.notice({ kind: "alertNormal", payload: { message: ownerMessage } });
        link.channel.notice({ kind: "alertToast", payload: { message: creatorMessage } });
        link.channel.notice({ kind: "alertNormal", payload: { message: "owner-last" } });
        link.channel.notice({ kind: "alertToast", payload: { message: "creator-last" } });
        link.channel.notice({ kind: "alertNormal", payload: { message: ownerMessage } });
        link.channel.notice({ kind: "alertToast", payload: { message: creatorMessage } });
        // A further 600 KB will fit only after the owner's UTF-8 bytes have been released.
        link.channel.notice({ kind: "alertToast", payload: { message: replacementMessage } });
        expect(h.sent).toEqual([]);
        link.handleAttach(["owner"]);
        expect(h.ofType("notice").map((event) => (event.payload as { message: string }).message.length)).toEqual([
            ownerMessage.length,
            "owner-last".length,
            ownerMessage.length,
        ]);

        link.channel.notice({ kind: "alertToast", payload: { message: replacementMessage } });
        // The retained creator notices still consume 300 KB, so another 300 KB cannot fit.
        link.channel.notice({ kind: "alertToast", payload: { message: ownerMessage } });
        const remaining = link.takeEarly(["creator"]);
        expect(
            remaining.map((event) => event.type === "notice" && (event.payload as { message: string }).message.length),
        ).toEqual([creatorMessage.length, "creator-last".length, creatorMessage.length, replacementMessage.length]);
        expect(h.sent).toHaveLength(3);
        expect(link.takeEarly()).toEqual([]);
    });
});

describe("the hub: callbacks and nesting", () => {
    it("admits body interception according to the interceptor flag", async () => {
        const h = harness();
        const enabled = h.open("interception", { hooks: { interceptors: true, chatOutput: false } });
        const disabled = h.open("output", { hooks: { interceptors: false, chatOutput: true } });
        const payload = { body: {}, type: "openai" };
        const accepted = enabled.channel.callback("bodyIntercepter", payload);
        expect(h.ofType("callback")).toMatchObject([{ job: "interception", name: "bodyIntercepter", payload }]);
        h.answer(enabled, h.last("callback").id, payload.body);
        expect(await accepted).toMatchObject({ outcome: "answered" });
        const refused = disabled.channel.callback("bodyIntercepter", payload);
        expect(h.ofType("callback")).toHaveLength(1);
        expect(await refused).toMatchObject({ outcome: "refused", refusal: "unregistered" });
    });

    it("refuses a callback the hook list lacks without sending it, by name, side, mode, provider name, and MCP identifier", async () => {
        const h = harness();
        const link = h.open("a", {
            hooks: {
                replacers: { beforeRequest: true, afterRequest: false },
                scripts: ["editinput"],
                interceptors: false,
                chatOutput: false,
                providers: [validHooks.providers[0]],
                mcpTools: ["plugin:tool"],
            },
        });
        const refusals = await Promise.all([
            link.channel.callback("replacerafterRequest", { text: "t", model: "m" }),
            link.channel.callback("editoutput", { text: "t" }),
            link.channel.callback("bodyIntercepter", { body: {}, type: "x" }),
            link.channel.callback("chatOutput", { messageId: "m", speakerId: "c" }),
            link.channel.callback("provider", { name: "other", argument: {} }),
            link.channel.callback("mcpTool", { identifier: "plugin:other", tool: "t", args: {} }),
        ]);
        expect(refusals.every((result) => result.outcome === "refused")).toBe(true);
        expect(h.sent).toEqual([]);
        expect(h.hydrations).toEqual([]);
        const allowed: Promise<CallbackResult>[] = [];
        allowed.push(link.channel.callback("replacerbeforeRequest", { messages: [], model: "m" }));
        h.answer(link, h.last("callback").id);
        allowed.push(link.channel.callback("editinput", { text: "t" }));
        h.answer(link, h.last("callback").id);
        allowed.push(link.channel.callback("provider", { name: "prov", argument: {} }));
        h.answer(link, h.last("callback").id);
        allowed.push(link.channel.callback("mcpTool", { identifier: "plugin:tool", tool: "t", args: {} }));
        h.answer(link, h.last("callback").id);
        // A client capability, always allowed.
        allowed.push(link.channel.callback("generateImage", { prompt: "p", negative: "", characterId: "c" }));
        h.answer(link, h.last("callback").id);
        allowed.push(link.channel.callback("selectedChat", { characterId: "c" }));
        h.answer(link, h.last("callback").id);
        expect((await Promise.all(allowed)).every((result) => result.outcome === "answered")).toBe(true);
        expect(h.ofType("callback").map((event) => event.name)).toEqual([
            "replacerbeforeRequest",
            "editinput",
            "provider",
            "mcpTool",
            "generateImage",
            "selectedChat",
        ]);
    });

    it("hydrates right before sending a callback, which carries the receipts, the targets, the job, and its deadline", () => {
        const h = harness();
        const link = h.open("a");
        void link.channel.callback("editoutput", { text: "t" }, { timeoutMs: 5_000 });
        expect(h.hydrations).toEqual(["a"]);
        expect(h.last("callback")).toMatchObject({
            type: "callback",
            epoch: "e",
            jobId: "a",
            name: "editoutput",
            targets,
            revisions: [receipt],
            payload: { text: "t" },
            deadline: h.clock.value + 5_000,
        });
        expect(h.last("callback").parentId).toBeUndefined();
        expect(h.last("callback").replay).toBeUndefined();
    });

    it("runs a child inside the outstanding callback at once with a deadline capped by its parent's, refuses any other parent or a third level, and aborts the child when the parent settles", async () => {
        const h = harness();
        const a = h.open("a");
        const b = h.open("b");
        const parent = a.channel.callback("editoutput", { text: "parent" }, { timeoutMs: 1_000 });
        const parentId = h.last("callback").id;
        const waiting = b.channel.callback("editoutput", { text: "root of b" });
        expect(h.ofType("callback")).toHaveLength(1);
        // A wrong parent, a question as a parent, and a question naming a parent are refused.
        expect(await a.channel.callback("editoutput", { text: "x" }, { parentId: "nope" })).toMatchObject({
            outcome: "refused",
        });
        // The child of another job (an aux request's callback) runs inside the parent, capped.
        const child = b.channel.callback("editoutput", { text: "child" }, { parentId, timeoutMs: 5_000 });
        const childEvent = h.last("callback");
        expect(childEvent).toMatchObject({ job: "b", parentId, deadline: h.clock.value + 1_000 });
        // A third level is refused, and so is a second child beside the first.
        expect(
            await a.channel.callback("editoutput", { text: "grandchild" }, { parentId: childEvent.id }),
        ).toMatchObject({ outcome: "refused" });
        expect(await a.channel.callback("editoutput", { text: "sibling" }, { parentId })).toMatchObject({
            outcome: "refused",
        });
        expect(await h.state(waiting)).toBe("pending");
        h.answer(b, childEvent.id, "C");
        expect(await child).toEqual({ outcome: "answered", value: "C" });
        // The parent still holds the lane: b's root waits.
        expect(await h.state(waiting)).toBe("pending");
        // A second child after the first settled is fine; the parent's end aborts it with a cancel.
        const orphan = b.channel.callback("editoutput", { text: "orphan" }, { parentId });
        const orphanId = h.last("callback").id;
        h.answer(a, parentId, "P");
        expect(await parent).toEqual({ outcome: "answered", value: "P" });
        expect(await orphan).toMatchObject({ outcome: "aborted" });
        expect(h.ofType("cancel").map((event) => event.id)).toEqual([orphanId]);
        // Then the next root of the lane, once the tab reports the cancelled child drained (the
        // child was b's request: its own job reports it).
        expect(h.last("callback")).toMatchObject({ id: orphanId });
        expect(a.drained(orphanId)).toBe(false);
        expect(b.drained(orphanId)).toBe(true);
        expect(h.last("callback")).toMatchObject({ job: "b", payload: { text: "root of b" } });
        h.answer(b, h.last("callback").id);
        expect(await waiting).toMatchObject({ outcome: "answered" });
    });

    it("settles an overdue parent before admitting a child: the child is refused, the next root runs once, and a zero-timeout child neither hydrates nor sends", async () => {
        const h = harness();
        const a = h.open("a");
        const b = h.open("b");
        const parent = a.channel.callback("editoutput", { text: "parent" }, { timeoutMs: 10 });
        const parentId = h.last("callback").id;
        const next = b.channel.callback("editoutput", { text: "next" });
        h.clock.value += 20;
        const late = a.channel.callback("editoutput", { text: "late child" }, { parentId });
        expect(await parent).toMatchObject({ outcome: "timedOut" });
        expect(await late).toMatchObject({ outcome: "refused" });
        // The overdue parent was delivered: the next root waits for its drain report.
        expect(h.hydrations).toEqual(["a"]);
        expect(a.drained(parentId)).toBe(true);
        expect(h.hydrations).toEqual(["a", "b"]);
        expect(h.ofType("callback").map((event) => event.job)).toEqual(["a", "b"]);
        const nextId = h.last("callback").id;
        // The successor cannot be a parent for the old id, and a zero-timeout child of it expires
        // before dispatch, leaving the parent's lane as it was.
        expect(await a.channel.callback("editoutput", { text: "x" }, { parentId })).toMatchObject({
            outcome: "refused",
        });
        const zero = a.channel.callback("editoutput", { text: "zero" }, { parentId: nextId, timeoutMs: 0 });
        expect(await zero).toMatchObject({ outcome: "timedOut" });
        expect(h.hydrations).toEqual(["a", "b"]);
        expect(h.ofType("callback")).toHaveLength(2);
        h.answer(b, nextId);
        expect(await next).toMatchObject({ outcome: "answered" });
    });

    it("serializes roots per client across jobs in FIFO order, keeps clients independent, and caps the queue", async () => {
        const h = harness();
        const a = h.open("a");
        const b = h.open("b");
        const other = h.open("o", { clientId: "other" });
        const results: Promise<QuestionResult | CallbackResult>[] = [
            a.channel.ask({ kind: "alertConfirm", payload: { message: "1" } }),
            b.channel.callback("editoutput", { text: "2" }),
            a.channel.ask({ kind: "alertConfirm", payload: { message: "3" } }),
            other.channel.ask({ kind: "alertConfirm", payload: { message: "o" } }),
        ];
        expect(h.sent.map((event) => `${event.job}:${event.type}`)).toEqual(["a:question", "o:question"]);
        h.answer(a, h.ofType("question")[0].id, 1);
        expect(h.last("callback")).toMatchObject({ job: "b" });
        h.answer(b, h.last("callback").id, 2);
        expect(h.last("question")).toMatchObject({ job: "a", payload: { message: "3" } });
        h.answer(a, h.last("question").id, 3);
        h.answer(other, h.ofType("question")[1].id, "o");
        expect((await Promise.all(results)).map((result) => (result as { value: unknown }).value)).toEqual([
            1,
            2,
            3,
            "o",
        ]);
        const blocking = a.channel.ask({ kind: "alertConfirm", payload: { message: "hold" } });
        const queued = Array.from({ length: 256 }, () =>
            a.channel.ask({ kind: "alertConfirm", payload: { message: "q" } }),
        );
        expect(await a.channel.ask({ kind: "alertConfirm", payload: { message: "one too many" } })).toMatchObject({
            outcome: "refused",
        });
        a.close("end");
        expect((await Promise.all([blocking, ...queued])).every((result) => result.outcome === "aborted")).toBe(true);
    });
});

describe("the hub: delivery, replay, and close", () => {
    it("interleaves a callback promoted by a nested attach with unsent notices and keeps equal-order sends stable", async () => {
        const h = harness();
        h.attached.value = false;
        const nested = h.open("b");
        const outer = h.hub.open({
            jobId: "a",
            clientId: "tab",
            epoch: "e",
            targets,
            hooks: NO_GENERATION_HOOKS,
            send: (event) => {
                h.sent.push({ ...event, job: "a" });
                if (event.type === "notice" && (event.payload as { message: string }).message === "first") {
                    // Delivery advances the injected clock, then another job's attach expires its question.
                    h.clock.value += 100;
                    nested.handleAttach();
                    // A second attach adds a replay after the promoted callback's pending first delivery.
                    nested.handleAttach();
                }
                return true;
            },
            hydrate: () => [],
            ownerAttached: () => h.attached.value,
        });
        outer.channel.notice({ kind: "alertNormal", payload: { message: "first" } });
        nested.channel.notice({ kind: "alertNormal", payload: { message: "nested-before" } });
        const expiring = nested.channel.ask(
            { kind: "alertInput", payload: { message: "expiring" } },
            { timeoutMs: 100 },
        );
        outer.channel.notice({ kind: "alertNormal", payload: { message: "between" } });
        const promoted = nested.channel.callback("editoutput", { text: "promoted" });
        nested.channel.notice({ kind: "alertNormal", payload: { message: "nested-after" } });
        outer.channel.notice({ kind: "alertNormal", payload: { message: "last" } });
        h.sent.length = 0;
        h.attached.value = true;

        outer.handleAttach();

        expect(
            h.sent
                .filter((event) => event.type === "notice" || event.type === "callback")
                .map((event) =>
                    event.type === "notice"
                        ? (event.payload as { message: string }).message
                        : `promoted:${event.replay ? "replay" : "first"}`,
                ),
        ).toEqual(["first", "nested-before", "between", "promoted:first", "promoted:replay", "nested-after", "last"]);
        expect(await expiring).toMatchObject({ outcome: "timedOut" });
        const callbacks = h.ofType("callback");
        expect(callbacks[1]).toMatchObject({ id: callbacks[0].id, replay: true });
        h.answer(nested, callbacks[0].id);
        expect(await promoted).toMatchObject({ outcome: "answered" });
    });

    it("orders first-attach notices, replays, and a request promoted by expiry, delivering the promoted request once", async () => {
        for (const expiry of ["none", "collection", "delivery"] as const) {
            const h = harness();
            h.attached.value = false;
            const link = h.open("a");
            link.channel.notice({ kind: "alertNormal", payload: { message: "before" } });
            const first = link.channel.ask({ kind: "alertInput", payload: { message: "first" } }, { timeoutMs: 100 });
            const firstId = h.last("question").id;
            link.channel.notice({ kind: "alertNormal", payload: { message: "between" } });
            const queued = link.channel.ask({ kind: "alertInput", payload: { message: "promoted" } });
            link.channel.notice({ kind: "alertNormal", payload: { message: "after" } });
            h.sent.length = 0;
            h.attached.value = true;
            if (expiry !== "none") h.clock.value = 1_100;
            // Collection sees the live request; its delivery sees the deadline, without running a timer.
            if (expiry === "delivery") h.clock.reads.push(1_000);
            link.handleAttach();

            const deliveries = h.sent.filter((event) => event.type === "notice" || event.type === "question");
            expect(deliveries.map((event) => (event.payload as { message: string }).message)).toEqual(
                expiry === "none"
                    ? ["before", "first", "between", "after"]
                    : ["before", "between", "promoted", "after"],
            );
            expect(h.ofType("question")).toHaveLength(1);
            if (expiry === "none") {
                expect(h.last("question")).toMatchObject({ id: firstId, deadline: 1_100, replay: true });
                h.answer(link, firstId);
                expect(await first).toMatchObject({ outcome: "answered" });
            } else {
                expect(await first).toMatchObject({ outcome: "timedOut" });
                expect(h.last("question").id).not.toBe(firstId);
                expect(h.last("question").replay).toBeUndefined();
                expect(h.last("question").deadline).toBe(1_100 + QUESTION_TIMEOUT_MS);
            }
            h.answer(link, h.last("question").id);
            expect(await queued).toMatchObject({ outcome: "answered" });
            link.close("done");
        }
    });

    it("marks a request as a replay only after an owner socket took it: a first delivery on attach is not one", () => {
        const h = harness();
        h.delivering.value = false;
        const link = h.open("a");
        void link.channel.callback("editoutput", { text: "early" });
        expect(h.last("callback").replay).toBeUndefined();
        // Still nobody: the attach sends it as a first delivery again.
        link.handleAttach();
        expect(h.ofType("callback")).toHaveLength(2);
        expect(h.last("callback").replay).toBeUndefined();
        h.delivering.value = true;
        link.handleAttach();
        expect(h.last("callback").replay).toBeUndefined();
        // Taken once: from now on it is a replay, with the same id and deadline, hydrated again.
        link.handleAttach();
        const events = h.ofType("callback");
        expect(events).toHaveLength(4);
        expect(events[3]).toMatchObject({ id: events[0].id, deadline: events[0].deadline, replay: true });
        expect(h.hydrations).toHaveLength(4);
        // A queued request is not re-sent, a settled one neither.
        void link.channel.ask({ kind: "alertConfirm", payload: { message: "queued" } });
        link.handleAttach();
        expect(h.ofType("question")).toHaveLength(0);
        h.answer(link, events[0].id);
        link.handleAttach();
        expect(h.ofType("question")).toHaveLength(2);
        expect(h.ofType("question")[1]).toMatchObject({ id: h.ofType("question")[0].id, replay: true });
    });

    it("replays a callback that waited in the queue with its dispatch deadline, and sends a root an expiry during the attach promotes exactly once", async () => {
        const h = harness();
        const a = h.open("a");
        const first = a.channel.callback("editoutput", { text: "first" }, { timeoutMs: 100 });
        const firstId = h.last("callback").id;
        const second = a.channel.callback("editoutput", { text: "second" });
        h.clock.value += 50;
        h.answer(a, firstId);
        expect(await first).toMatchObject({ outcome: "answered" });
        const dispatchedAt = h.clock.value;
        const secondId = h.last("callback").id;
        expect(h.last("callback").deadline).toBe(dispatchedAt + CALLBACK_TIMEOUT_MS);
        // A reattach much later: the same deadline, not one from the attach.
        h.clock.value += 1_000;
        a.handleAttach();
        expect(h.ofType("callback").filter((event) => event.id === secondId)).toHaveLength(2);
        expect(h.last("callback")).toMatchObject({
            id: secondId,
            replay: true,
            deadline: dispatchedAt + CALLBACK_TIMEOUT_MS,
        });
        h.answer(a, secondId);
        expect(await second).toMatchObject({ outcome: "answered" });

        // An attach at an outstanding request's deadline: it expires, and the root of the same job
        // queued behind it is dispatched once the tab reports the expired one drained (the attach
        // itself promotes nothing: the expired callback was delivered), sent once as a first delivery.
        const expiring = a.channel.callback("editoutput", { text: "expiring" }, { timeoutMs: 100 });
        const expiringId = h.last("callback").id;
        const promoted = a.channel.callback("editoutput", { text: "promoted" });
        h.clock.value += 100;
        a.handleAttach();
        expect(await expiring).toMatchObject({ outcome: "timedOut" });
        expect(h.last("cancel").id).toBe(expiringId);
        const promotedOf = () =>
            h.ofType("callback").filter((event) => (event.payload as { text: string }).text === "promoted");
        expect(promotedOf()).toHaveLength(0);
        expect(a.drained(expiringId)).toBe(true);
        const promotedEvents = promotedOf();
        expect(promotedEvents).toHaveLength(1);
        expect(promotedEvents[0].replay).toBeUndefined();
        expect(promotedEvents[0].deadline).toBe(h.clock.value + CALLBACK_TIMEOUT_MS);
        expect(h.sent.slice(-2).map((event) => event.type)).toEqual(["cancel", "callback"]);
        h.answer(a, promotedEvents[0].id);
        expect(await promoted).toMatchObject({ outcome: "answered" });
    });

    it("skips an attach delivery of a request that an earlier step of the same attach settled", async () => {
        const h = harness();
        const a = h.open("a");
        const controller = new AbortController();
        const parent = a.channel.callback(
            "editoutput",
            { text: "parent" },
            { timeoutMs: 1_000, signal: controller.signal },
        );
        const parentId = h.last("callback").id;
        const child = a.channel.callback("editoutput", { text: "child" }, { parentId, timeoutMs: 100 });
        const childId = h.last("callback").id;
        // The aux request that runs inside the child ends with it, and its end ends the parent's caller.
        a.watchCallback(childId, () => controller.abort());
        h.clock.value += 100;
        a.handleAttach();
        expect(await child).toMatchObject({ outcome: "timedOut" });
        expect(await parent).toEqual({ outcome: "aborted", error: "The request ended" });
        expect(h.ofType("cancel").map((event) => event.id)).toEqual([childId, parentId]);
        // The parent was collected live before the child's expiry settled it: no delivery after its cancel.
        expect(h.ofType("callback").filter((event) => event.id === parentId)).toHaveLength(1);
        expect(h.sent.at(-1)).toMatchObject({ type: "cancel", id: parentId });
    });

    it("settles a request whose send throws as aborted without a cancel, and keeps the lane usable", async () => {
        const h = harness();
        let fail = true;
        const link = h.hub.open({
            jobId: "a",
            clientId: "tab",
            epoch: "e",
            targets,
            hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"] },
            send: (event) => {
                if (fail) {
                    throw new Error("socket gone");
                }
                h.sent.push({ ...event, job: "a" });
                return true;
            },
            hydrate: () => [],
            ownerAttached: () => true,
        });
        expect(await link.channel.callback("editoutput", { text: "x" })).toMatchObject({
            outcome: "aborted",
            error: expect.stringContaining("socket gone"),
        });
        fail = false;
        const next = link.channel.callback("editoutput", { text: "y" });
        expect(h.ofType("callback")).toHaveLength(1);
        expect(h.ofType("cancel")).toHaveLength(0);
        h.answer(link, h.last("callback").id);
        expect(await next).toMatchObject({ outcome: "answered" });
    });

    it("close settles every request aborted (queued ones silently, outstanding ones with a cancel), is idempotent, refuses later requests, and lets another job's root run", async () => {
        const h = harness();
        const a = h.open("a");
        const b = h.open("b");
        const outstanding = a.channel.callback("editoutput", { text: "out" });
        const outstandingId = h.last("callback").id;
        const child = b.channel.callback("editoutput", { text: "child" }, { parentId: outstandingId });
        const childId = h.last("callback").id;
        const queued = a.channel.ask({ kind: "alertConfirm", payload: { message: "queued" } });
        const next = b.channel.callback("editoutput", { text: "b root" });
        a.close("The job has ended");
        a.close("again");
        expect(await outstanding).toEqual({ outcome: "aborted", error: "The job has ended" });
        expect(await queued).toEqual({ outcome: "aborted", error: "The job has ended" });
        // The child of another job dies with its parent, through its own channel.
        expect(await child).toMatchObject({ outcome: "aborted" });
        expect(h.ofType("cancel").map((event) => [event.job, event.id])).toEqual([
            ["b", childId],
            ["a", outstandingId],
        ]);
        expect(await a.channel.ask({ kind: "alertConfirm", payload: { message: "late" } })).toMatchObject({
            outcome: "aborted",
        });
        expect(await a.channel.callback("editoutput", { text: "late" })).toMatchObject({ outcome: "aborted" });
        // The job's end releases neither delivered callback's hold on the lane: b's root waits for
        // both drain reports (the child's through its own job, the ended job's through its link).
        expect(h.last("callback")).toMatchObject({ id: childId });
        expect(b.drained(childId)).toBe(true);
        expect(h.last("callback")).toMatchObject({ id: childId });
        expect(a.drained(outstandingId)).toBe(true);
        expect(h.last("callback")).toMatchObject({ job: "b", payload: { text: "b root" } });
        h.answer(b, h.last("callback").id);
        expect(await next).toMatchObject({ outcome: "answered" });
        // Timers are gone: nothing fires later.
        await h.tick(QUESTION_TIMEOUT_MS + 1);
        expect(h.ofType("cancel")).toHaveLength(2);
    });
});

describe("the hub: provider chunks and the caller's signal", () => {
    const hooks = { providers: validHooks.providers };
    const payload = { name: "prov", argument: { prompt_chat: [], mode: "model" } };

    it("accepts an old tab's unsequenced snapshots, ignores unrelated chunks, and rejects oversized text", async () => {
        const h = harness();
        const link = h.open("a", { hooks });
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        const chunks: string[] = [];
        const streamed = link.channel.callback("provider", payload, {
            onChunk: (text) => {
                chunks.push(text);
                if (text === "throws") {
                    throw new Error("handler broke");
                }
            },
        });
        const dispatched = h.last("callback");
        expect(dispatched).toMatchObject({ name: "provider", payload, chunks: "append" });
        const { id } = dispatched;
        // Ignored: another id, a text that is not a string, no text, a wrong message type.
        link.handleMessage({ type: "chunk", id: "nope", text: "x" });
        link.handleMessage({ type: "chunk", id, text: 5 });
        link.handleMessage({ type: "chunk", id });
        link.handleMessage({ type: "chunks", id, text: "x" });
        link.handleMessage({ type: "chunk", id, text: "" });
        link.handleMessage({ type: "chunk", id, text: "He" });
        // At the cap: taken.
        link.handleMessage({ type: "chunk", id, text: "x".repeat(MAX_PROVIDER_TEXT_CHARS) });
        // A handler that throws is logged; the callback goes on.
        link.handleMessage({ type: "chunk", id, text: "throws" });
        link.handleMessage({ type: "chunk", id, text: "Hello" });
        expect(chunks.map((text) => (text.length > 100 ? text.length : text))).toEqual([
            "",
            "He",
            MAX_PROVIDER_TEXT_CHARS,
            "throws",
            "Hello",
        ]);
        expect(errors).toHaveBeenCalledTimes(1);
        expect(await h.state(streamed)).toBe("pending");
        h.answer(link, id, { success: true, streamed: true });
        expect(await streamed).toEqual({ outcome: "answered", value: { success: true, streamed: true } });
        // A late chunk for the settled callback changes nothing; no cancel for an answered one.
        link.handleMessage({ type: "chunk", id, text: "late" });
        expect(chunks).toHaveLength(5);
        expect(h.ofType("cancel")).toHaveLength(0);

        // A callback that takes no chunks ignores them.
        const plain = link.channel.callback("editoutput", { text: "t" });
        const plainId = h.last("callback").id;
        link.handleMessage({ type: "chunk", id: plainId, text: "x" });
        expect(await h.state(plain)).toBe("pending");
        h.answer(link, plainId, "edited");
        expect(await plain).toEqual({ outcome: "answered", value: "edited" });

        // A text over the cap fails the callback as a protocol failure and tells the tab.
        const big = link.channel.callback("provider", payload, { onChunk: (text) => chunks.push(text) });
        const bigId = h.last("callback").id;
        link.handleMessage({ type: "chunk", id: bigId, text: "x".repeat(MAX_PROVIDER_TEXT_CHARS + 1) });
        expect(await big).toEqual({ outcome: "failed", failure: "protocol", error: "The provider's text is too long" });
        expect(h.last("cancel")).toMatchObject({ id: bigId });
        expect(chunks).toHaveLength(5);
        // The lane is free again once the tab reports the cancelled provider drained.
        void link.channel.callback("editoutput", { text: "t" });
        expect(h.last("callback").id).toBe(bigId);
        expect(link.drained(bigId)).toBe(true);
        expect(h.last("callback").name).toBe("editoutput");
        errors.mockRestore();
    });

    it("reconstructs appends, ignores malformed frames and stale snapshots, and requests one snapshot per gap", async () => {
        const h = harness();
        const link = h.open("a", { hooks });
        const chunks: string[] = [];
        const pending = link.channel.callback("provider", payload, { onChunk: (text) => chunks.push(text) });
        const { id } = h.last("callback");
        link.handleMessage({ type: "chunk", id, seq: 1, append: "Hello" });
        link.handleMessage({ type: "chunk", id, seq: 2, append: " world" });
        expect(chunks).toEqual(["Hello", "Hello world"]);

        for (const frame of [
            { seq: 3, append: "!", text: "wrong" },
            { append: "missing sequence" },
            { seq: -1, text: "negative" },
            { seq: 2.5, append: "fraction" },
            { seq: "3", append: "string sequence" },
            { seq: Number.MAX_SAFE_INTEGER + 1, text: "unsafe" },
            { seq: 3, append: 42 },
            { seq: 3, text: null },
            { seq: 1, text: "stale" },
        ])
            link.handleMessage({ type: "chunk", id, ...frame });
        expect(chunks).toEqual(["Hello", "Hello world"]);
        expect(h.ofType("chunkResync")).toEqual([]);

        // Sequence 3 was lost. Later appends cannot be joined to the truncated prefix.
        link.handleMessage({ type: "chunk", id, seq: 4, append: " Again" });
        link.handleMessage({ type: "chunk", id, seq: 5, append: "." });
        link.handleMessage({ type: "chunk", id, seq: 3, append: "!" });
        expect(chunks).toEqual(["Hello", "Hello world"]);
        expect(h.ofType("chunkResync")).toEqual([{ type: "chunkResync", epoch: "e", id, job: "a" }]);
        link.handleMessage({ type: "chunk", id, seq: 5, text: "Hello world! Again." });
        link.handleMessage({ type: "chunk", id, seq: 6, append: " Done." });
        expect(chunks).toEqual(["Hello", "Hello world", "Hello world! Again.", "Hello world! Again. Done."]);

        // Recovery resets the request so a separate loss can ask for its own snapshot.
        link.handleMessage({ type: "chunk", id, seq: 8, append: "later" });
        link.handleMessage({ type: "chunk", id, seq: 9, append: "still later" });
        expect(h.ofType("chunkResync")).toHaveLength(2);
        link.handleMessage({ type: "chunk", id, seq: 9, text: "Hello world! Again. Done. All recovered." });
        h.answer(link, id, { success: true, streamed: true, seq: 9 });
        expect(await pending).toEqual({ outcome: "answered", value: { success: true, streamed: true, seq: 9 } });
        expect(chunks.at(-1)).toBe("Hello world! Again. Done. All recovered.");
    });

    it("holds streamed success until its final sequence arrives, while failures settle without missing chunks", async () => {
        const h = harness();
        const link = h.open("a", { hooks });
        for (const recovery of ["snapshot", "append"] as const) {
            const chunks: string[] = [];
            const pending = link.channel.callback("provider", payload, { onChunk: (text) => chunks.push(text) });
            const { id } = h.last("callback");
            link.handleMessage({ type: "chunk", id, seq: 1, append: "Hello" });
            h.answer(link, id, { success: true, streamed: true, seq: 3 });
            expect(await h.state(pending)).toBe("pending");
            expect(h.last("chunkResync")).toMatchObject({ epoch: "e", id });
            link.handleMessage({ type: "chunk", id, seq: 2, append: " world" });
            expect(await h.state(pending)).toBe("pending");
            link.handleMessage({
                type: "chunk",
                id,
                seq: 3,
                ...(recovery === "snapshot" ? { text: "Hello world!" } : { append: "!" }),
            });
            expect(await pending).toEqual({ outcome: "answered", value: { success: true, streamed: true, seq: 3 } });
            expect(chunks).toEqual(["Hello", "Hello world", "Hello world!"]);
        }

        for (const result of [
            { outcome: "answered", value: { success: false, content: "provider failed" } },
            { outcome: "failed", failure: "hook", error: "reader failed" },
        ]) {
            const pending = link.channel.callback("provider", payload, { onChunk: () => {} });
            const { id } = h.last("callback");
            link.handleMessage({ type: "chunk", id, seq: 2, append: "missing prefix" });
            h.answer(link, id, { success: true, streamed: true, seq: 2 });
            expect(await h.state(pending)).toBe("pending");
            link.handleMessage({ type: "answer", id, ...result });
            expect(await h.state(pending)).toEqual(result);
        }
    });

    it("enforces the 4 Mi-character cap on reconstructed appends before delivering an oversized chunk", async () => {
        const h = harness();
        const link = h.open("a", { hooks });
        const lengths: number[] = [];
        const pending = link.channel.callback("provider", payload, { onChunk: (text) => lengths.push(text.length) });
        const { id } = h.last("callback");
        const limit = 4 * 1024 * 1024;
        link.handleMessage({ type: "chunk", id, seq: 1, append: "x".repeat(limit - 1) });
        link.handleMessage({ type: "chunk", id, seq: 2, append: "y" });
        expect(lengths).toEqual([limit - 1, limit]);
        expect(await h.state(pending)).toBe("pending");
        link.handleMessage({ type: "chunk", id, seq: 3, append: "z" });
        expect(await h.state(pending)).toEqual({
            outcome: "failed",
            failure: "protocol",
            error: "The provider's text is too long",
        });
        expect(lengths).toEqual([limit - 1, limit]);
        expect(h.last("cancel")).toMatchObject({ id });
    });

    it("ends a callback when the caller's signal aborts (a cancel to the tab), settles one whose signal already aborted without dispatching it, and ignores an abort after the answer", async () => {
        const h = harness();
        const link = h.open("a", { hooks });
        const controller = new AbortController();
        const pending = link.channel.callback("provider", payload, { signal: controller.signal });
        const { id } = h.last("callback");
        expect(await h.state(pending)).toBe("pending");
        controller.abort();
        expect(await pending).toEqual({ outcome: "aborted", error: "The request ended" });
        expect(h.ofType("cancel").map((event) => event.id)).toEqual([id]);
        // Delivered, then cancelled: the lane waits for the tab's drain report.
        expect(link.drained(id)).toBe(true);

        const dispatched = h.ofType("callback").length;
        const aborted = new AbortController();
        aborted.abort();
        expect(await link.channel.callback("provider", payload, { signal: aborted.signal })).toEqual({
            outcome: "aborted",
            error: "The request ended",
        });
        expect(h.ofType("callback")).toHaveLength(dispatched);
        expect(h.ofType("cancel")).toHaveLength(1);

        const later = new AbortController();
        const answered = link.channel.callback("provider", payload, { signal: later.signal });
        h.answer(link, h.last("callback").id, { success: true, content: "x" });
        expect(await answered).toEqual({ outcome: "answered", value: { success: true, content: "x" } });
        later.abort();
        expect(h.ofType("cancel")).toHaveLength(1);
        // Nothing is left on the lane: the next root callback is dispatched at once.
        void link.channel.callback("editoutput", { text: "t" });
        expect(h.ofType("callback")).toHaveLength(dispatched + 2);
    });
});
