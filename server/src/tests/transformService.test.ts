// @vitest-environment node
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { TransformContinueRequest, TransformRequest, TransformResponse } from "../../../shared/transform.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { ChatBindingError, jobScopeKinds } from "../jobs/jobScope.ts";
import type { GenerationRunnerDeps } from "../jobs/runSetup.ts";
import {
    createTransformService,
    TransformRequestError,
    TransformSnapshotError,
    TransformUnavailableError,
} from "../prompt/transform.ts";
import { parseTransformContinue } from "../routes/transform.ts";
import { createDisplayScopeLoader } from "../prompt/displayScope.ts";
import { DISPLAY_KIND_CLASSIFICATION, isDisplayKeyKind } from "../prompt/displayKinds.ts";
import {
    buildReadGuard,
    createDisplayReadTracker,
    createTransformCache,
    recordDisplayKey,
    type DisplayReadInputs,
} from "../prompt/transformCache.ts";
import { createScriptWorkerPool } from "../scripts/workerPool.ts";

import { harness, type Harness } from "./transformServiceHarness.ts";
import { warmScriptWorkers } from "./warmScriptWorkers.ts";

// The script transform's service (`server/src/prompt/transform.ts`) and its cache
// (`server/src/prompt/transformCache.ts`) on a real resource store, with script workers the test
// holds and releases, so the lifetime rules are observable: the 4 running and 32 queued slots, a
// maintenance (`pause`) and a shutdown (`close`) ending queued and running requests alike and every
// snapshot, an abort before or right after a slot is granted (a cached or plugin-failure-only answer
// included), the one absolute deadline from the first call's admission (the snapshot's expiry, a
// second call waiting for a slot, the clock read even when the timer was held back), the snapshot
// caps, the cache's generation fence against an older fill (a "Re-render" while an earlier two-call
// render waits; the forgotten generations of the floor), and the cache probe (an all-cached request
// answered without loading the scope, only while the load's checks would still pass); the snapshot's
// memory budget (the request's own projection once, each target's setup, unchanged variable copies,
// distinct source and default-variable maps; an oversized projection runs no Lua and still answers
// cached targets); and the shared display scopes (configuration, transcript and cards read once per burst,
// the caches' bounds, each pinned entry charged once against the global budget, pins released on
// every end path, display writes kept out of the shared entries, with real workers).
// The route and the remaining real-worker paths are `transform.test.ts`.

let current: Harness | null = null;
const open = () => (current = harness());
beforeEach(() => {
    // Fixture work and continuation gaps cannot spend render or CBS time. Keep setImmediate
    // real for the trigger runtime and worker I/O; deadline cases advance only their own clock.
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    current?.dispose();
    current = null;
});

const settle = <T>(promise: Promise<T>) =>
    promise.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
    );
const okText = (response: TransformResponse) =>
    response.results.map((result) => (result.ok ? `${result.id}=${result.text}` : `${result.id}!${result.error}`));

describe("the transform service's lifetime", () => {
    it("a maintenance ends the running and the queued requests; a queued one never runs after it", async () => {
        const h = open();
        const service = createTransformService(h.deps);
        const work = Array.from({ length: 5 }, (_, i) =>
            settle(service.transform(h.request(String(i)), new AbortController().signal)),
        );
        await h.heldCount(4);
        expect(service.stats()).toMatchObject({ active: 4, queued: 1 });
        const reopen = service.pause("maintenance now");
        // Admission is refused while it lasts.
        await expect(service.transform(h.request("late"), new AbortController().signal)).rejects.toBeInstanceOf(
            TransformUnavailableError,
        );
        reopen();
        for (const run of h.held.splice(0)) {
            run.release();
        }
        const outcomes = await Promise.all(work);
        expect(outcomes.map((outcome) => outcome.ok)).toEqual([false, false, false, false, false]);
        for (const outcome of outcomes) {
            expect(outcome.ok ? "" : (outcome.error as Error).message).toBe("maintenance now");
        }
        // The queued request did not start its run after the maintenance ended.
        expect(h.counts.regex).toBe(4);
        expect(service.stats()).toMatchObject({
            active: 0,
            queued: 0,
            snapshots: 0,
            cached: 0,
            retainedBytes: 0,
            pinnedEntries: 0,
        });
        // New work runs after the maintenance.
        h.setHold(false);
        expect(okText(await service.transform(h.request("after"), new AbortController().signal))).toEqual([
            "after=Xafter!",
        ]);
        await service.close();
    });

    it("shutdown ends the running and the queued requests, waits for them, and refuses new work", async () => {
        const h = open();
        const service = createTransformService(h.deps);
        const work = Array.from({ length: 5 }, (_, i) =>
            settle(service.transform(h.request(String(i)), new AbortController().signal)),
        );
        await h.heldCount(4);
        const closing = service.close();
        let closed = false;
        void closing.then(() => (closed = true));
        // Give close's continuations a full turn to settle if it incorrectly ignores held workers.
        await new Promise<void>((resolve) => setImmediate(resolve));
        // The held runs are still running: close waits for them.
        expect(closed).toBe(false);
        for (const run of h.held.splice(0)) {
            run.release();
        }
        await closing;
        const outcomes = await Promise.all(work);
        expect(outcomes.map((outcome) => (outcome.ok ? "ok" : (outcome.error as Error).message))).toEqual(
            Array(5).fill("The server is shutting down"),
        );
        expect(h.counts.regex).toBe(4);
        expect(service.stats()).toMatchObject({
            active: 0,
            queued: 0,
            snapshots: 0,
            cached: 0,
            retainedBytes: 0,
            pinnedEntries: 0,
        });
        await expect(service.transform(h.request("x"), new AbortController().signal)).rejects.toBeInstanceOf(
            TransformUnavailableError,
        );
    });

    it("refuses more than 32 queued requests; an aborted queued request leaves the queue", async () => {
        const h = open();
        const service = createTransformService(h.deps);
        const controllers = Array.from({ length: 36 }, () => new AbortController());
        const work = controllers.map((controller, i) =>
            settle(service.transform(h.request(String(i)), controller.signal)),
        );
        await h.heldCount(4);
        expect(service.stats()).toMatchObject({ active: 4, queued: 32 });
        await expect(service.transform(h.request("over"), new AbortController().signal)).rejects.toThrow(
            "Too many renders are waiting",
        );
        controllers[10].abort(new Error("tab closed"));
        const aborted = await work[10];
        expect(aborted.ok ? "" : (aborted.error as Error).message).toBe("tab closed");
        expect(service.stats()).toMatchObject({ active: 4, queued: 31 });
        // The rest run as slots free up, the aborted one never.
        h.setHold(false);
        for (const run of h.held.splice(0)) {
            run.release();
        }
        const outcomes = await Promise.all(work);
        expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(35);
        expect(h.counts.regex).toBe(35);
        expect(service.stats()).toMatchObject({ active: 0, queued: 0, snapshots: 0 });
        await service.close();
    });

    it("an already-aborted request runs nothing", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        const controller = new AbortController();
        controller.abort(new Error("gone before"));
        await expect(service.transform(h.request("a"), controller.signal)).rejects.toThrow("gone before");
        expect(h.counts.regex).toBe(0);
        expect(service.stats()).toMatchObject({
            active: 0,
            queued: 0,
            snapshots: 0,
            cached: 0,
            retainedBytes: 0,
            pinnedEntries: 0,
        });
        await service.close();
    });

    it("an abort right after the slot is granted ends an all-cached answer and a plugin-failure-only second call", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        const primed = await service.transform(h.request("c"), new AbortController().signal);
        expect(primed.results[0]).toMatchObject({ ok: true, cached: false });
        const controller = new AbortController();
        const cached = service.transform(h.request("c"), controller.signal);
        controller.abort(new Error("aborted after acquisition"));
        await expect(cached).rejects.toThrow("aborted after acquisition");

        const first = await service.transform(h.request("p", { handlers: "h" }), new AbortController().signal);
        expect(first.snapshotId).toBeTruthy();
        const resumeController = new AbortController();
        const second = service.resume(
            { clientId: "tab", snapshotId: first.snapshotId!, texts: [{ id: "p", error: "hook failed" }] },
            resumeController.signal,
        );
        resumeController.abort(new Error("aborted at the second call"));
        await expect(second).rejects.toThrow("aborted at the second call");
        expect(service.stats()).toMatchObject({ active: 0, queued: 0, snapshots: 0 });
        await service.close();
    });
});

describe("the transform service's deadline and snapshots", () => {
    it("accepts cancellation without second-call work or a result, requiring every pending id exactly once", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        const signal = new AbortController().signal;
        try {
            const first = await service.transform(
                h.request("gone", {
                    handlers: "h",
                    targets: [...h.request("gone").targets, ...h.request("live").targets],
                }),
                signal,
            );
            expect(first.pending).toEqual([
                { id: "gone", text: "Xgone" },
                { id: "live", text: "Xlive" },
            ]);
            expect(h.counts).toEqual({ regex: 0, lua: 0 });
            const body: TransformContinueRequest = {
                clientId: "tab",
                snapshotId: first.snapshotId!,
                texts: [
                    { id: "gone", cancelled: true },
                    { id: "live", text: "Xlive +plugin" },
                ],
            };
            const parsed = parseTransformContinue(body);
            expect(parsed).toEqual(body);
            if (typeof parsed === "string") throw new Error(parsed);
            for (const texts of [
                [body.texts[0]],
                [body.texts[0], body.texts[0]],
                [body.texts[0], { id: "unknown", cancelled: true as const }],
            ]) {
                await expect(service.resume({ ...parsed, texts }, signal)).rejects.toBeInstanceOf(
                    TransformRequestError,
                );
                expect(service.stats().snapshots).toBe(1);
                expect(h.counts).toEqual({ regex: 0, lua: 0 });
            }
            expect(okText(await service.resume(parsed, signal))).toEqual(["live=Xlive +plugin!"]);
            expect(h.counts).toEqual({ regex: 1, lua: 0 });
            expect(service.stats()).toMatchObject({ active: 0, queued: 0, snapshots: 0 });
            await expect(service.resume(parsed, signal)).rejects.toBeInstanceOf(TransformSnapshotError);
        } finally {
            await service.close();
        }
    });

    it("consumes an all-cancelled snapshot while all four run slots remain occupied", async () => {
        const h = open();
        const service = createTransformService(h.deps);
        const signal = new AbortController().signal;
        const first = await service.transform(
            h.request("gone-a", {
                handlers: "h",
                targets: [...h.request("gone-a").targets, ...h.request("gone-b").targets],
            }),
            signal,
        );
        const busy = Array.from({ length: 4 }, (_, i) => settle(service.transform(h.request(`busy${i}`), signal)));
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(h.held).toHaveLength(4);
            expect(service.stats()).toMatchObject({ active: 4, queued: 0, snapshots: 1 });
            const request: TransformContinueRequest = {
                clientId: "tab",
                snapshotId: first.snapshotId!,
                texts: [
                    { id: "gone-a", cancelled: true },
                    { id: "gone-b", cancelled: true },
                ],
            };
            let outcome: unknown;
            void settle(service.resume(request, signal)).then((result) => (outcome = result));
            await vi.advanceTimersByTimeAsync(0);
            expect(outcome).toEqual({ ok: true, value: { results: [] } });
            expect(service.stats()).toMatchObject({ active: 4, queued: 0, snapshots: 0 });
            expect(h.counts).toEqual({ regex: 4, lua: 0 });
            await expect(service.resume(request, signal)).rejects.toBeInstanceOf(TransformSnapshotError);
        } finally {
            h.setHold(false);
            for (const run of h.held.splice(0)) run.release();
            await Promise.all(busy);
            await service.close();
        }
    });

    it("a snapshot expires at the first call's deadline and cannot be claimed after it", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        const first = await service.transform(h.request("t", { handlers: "h" }), new AbortController().signal);
        expect(first.pending).toEqual([{ id: "t", text: "Xt" }]);
        expect(service.stats().snapshots).toBe(1);
        vi.advanceTimersByTime(29_999);
        expect(service.stats().snapshots).toBe(1);
        vi.advanceTimersByTime(1);
        expect(service.stats().snapshots).toBe(0);
        await expect(
            service.resume(
                { clientId: "tab", snapshotId: first.snapshotId!, texts: [{ id: "t", text: "Xt" }] },
                new AbortController().signal,
            ),
        ).rejects.toBeInstanceOf(TransformSnapshotError);
        await service.close();
    });

    it("a second call waiting for a slot past the deadline is an expired snapshot", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        const first = await service.transform(h.request("t", { handlers: "h" }), new AbortController().signal);
        // Four requests take every slot.
        h.setHold(true);
        const busy = Array.from({ length: 4 }, (_, i) =>
            settle(service.transform(h.request(`busy${i}`), new AbortController().signal)),
        );
        await h.heldCount(4);
        expect(h.held).toHaveLength(4);
        const second = settle(
            service.resume(
                { clientId: "tab", snapshotId: first.snapshotId!, texts: [{ id: "t", text: "Xt" }] },
                new AbortController().signal,
            ),
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(service.stats()).toMatchObject({ active: 4, queued: 1, snapshots: 0 });
        await vi.advanceTimersByTimeAsync(30_000);
        const outcome = await second;
        expect(outcome.ok).toBe(false);
        expect(outcome.ok ? null : outcome.error).toBeInstanceOf(TransformSnapshotError);
        expect(service.stats()).toMatchObject({ queued: 0 });
        // The busy requests passed their own deadline too.
        for (const run of h.held.splice(0)) {
            run.release();
        }
        expect((await Promise.all(busy)).every((entry) => !entry.ok)).toBe(true);
        expect(service.stats()).toMatchObject({
            active: 0,
            queued: 0,
            snapshots: 0,
            cached: 0,
            retainedBytes: 0,
            pinnedEntries: 0,
        });
        await service.close();
    });

    it("the deadline is read from the clock: a held-back timer does not let an overdue snapshot be kept", async () => {
        const h = open();
        h.setHold(false);
        let clock = Date.now();
        vi.spyOn(Date, "now").mockImplementation(() => clock);
        // The configuration revision read takes 31 s by the clock while no timer can run.
        const slowStore = {
            ...h.store,
            readKindRevisions(...args: Parameters<typeof h.store.readKindRevisions>) {
                const result = h.store.readKindRevisions(...args);
                clock += 31_001;
                return result;
            },
        };
        const service = createTransformService({ ...h.deps, store: slowStore } as GenerationRunnerDeps);
        await expect(
            service.transform(h.request("d", { handlers: "h" }), new AbortController().signal),
        ).rejects.toThrow("The render took too long");
        await expect(service.transform(h.request("e"), new AbortController().signal)).rejects.toThrow(
            "The render took too long",
        );
        expect(service.stats()).toMatchObject({
            active: 0,
            queued: 0,
            snapshots: 0,
            cached: 0,
            retainedBytes: 0,
            pinnedEntries: 0,
        });
        await service.close();
    });

    it("keeps at most 4 snapshots per client and 16 in all, the oldest dropped", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        const own: string[] = [];
        for (let i = 0; i < 5; i++) {
            own.push(
                (await service.transform(h.request(`o${i}`, { handlers: "h" }), new AbortController().signal))
                    .snapshotId!,
            );
        }
        expect(service.stats().snapshots).toBe(4);
        await expect(
            service.resume(
                { clientId: "tab", snapshotId: own[0], texts: [{ id: "o0", text: "x" }] },
                new AbortController().signal,
            ),
        ).rejects.toBeInstanceOf(TransformSnapshotError);
        for (let client = 0; client < 4; client++) {
            for (let i = 0; i < 4; i++) {
                await service.transform(
                    { ...h.request(`c${client}-${i}`, { handlers: "h" }), clientId: `tab${client}` },
                    new AbortController().signal,
                );
            }
        }
        expect(service.stats().snapshots).toBe(16);
        // The 16 later snapshots pushed out every one of the first client's.
        await expect(
            service.resume(
                { clientId: "tab", snapshotId: own[4], texts: [{ id: "o4", text: "x" }] },
                new AbortController().signal,
            ),
        ).rejects.toBeInstanceOf(TransformSnapshotError);
        await service.close();
        expect(service.stats().snapshots).toBe(0);
    });

    it("an older two-call render finishing after a Re-render of the same target does not replace its result", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        const signal = new AbortController().signal;
        const older = await service.transform(h.request("t", { handlers: "h" }), signal);
        const rerender = await service.transform(
            {
                ...h.request("t", { handlers: "h" }),
                targets: [{ id: "t", kind: "text", sourceId: "a", chatIndex: -1, source: "Xt", noCache: true }],
            },
            signal,
        );
        const fresh = await service.resume(
            { clientId: "tab", snapshotId: rerender.snapshotId!, texts: [{ id: "t", text: "X new" }] },
            signal,
        );
        expect(okText(fresh)).toEqual(["t=X new!"]);
        // The older render still answers its own call, but its result is not stored.
        const late = await service.resume(
            { clientId: "tab", snapshotId: older.snapshotId!, texts: [{ id: "t", text: "X old" }] },
            signal,
        );
        expect(okText(late)).toEqual(["t=X old!"]);
        const next = await service.transform(h.request("t", { handlers: "h" }), signal);
        expect(next.snapshotId).toBeUndefined();
        expect(next.results).toEqual([expect.objectContaining({ id: "t", text: "X new!", cached: true })]);
        await service.close();
    });
});

describe("the transform snapshot's memory budget", () => {
    const signal = () => new AbortController().signal;
    const patchCharacter = (h: Harness, fields: Record<string, unknown>) => {
        const kind = h.kinds.get("characters")!;
        const stored = h.store.get(kind, "a")!;
        h.store.put(kind, "a", { ...(stored.data as object), ...fields }, stored.revision);
    };
    const patchChat = (h: Harness, set: Record<string, unknown>) => {
        h.store.applyChanges({
            chats: [
                {
                    characterId: "a",
                    chatId: "k",
                    baseRevision: h.store.chatRevision("a", "k"),
                    ops: [{ op: "meta", set }],
                },
            ],
        });
    };
    /** Every requested target is either pending or failed, and the accepted set can still finish. */
    const finishPending = async (
        service: ReturnType<typeof createTransformService>,
        request: TransformRequest,
        first: TransformResponse,
    ) => {
        expect(first.snapshotId).toEqual(expect.any(String));
        const pending = first.pending ?? [];
        const pendingIds = new Set(pending.map(({ id }) => id));
        expect(first.results).toEqual(
            request.targets
                .filter(({ id }) => !pendingIds.has(id))
                .map(({ id }) => ({ id, ok: false, error: expect.any(String) })),
        );
        expect(service.stats().snapshots).toBe(1);
        const second = await service.resume(
            { clientId: request.clientId, snapshotId: first.snapshotId!, texts: pending },
            signal(),
        );
        expect(second.results).toEqual(
            pending.map(({ id }) => expect.objectContaining({ id, ok: true, cached: false })),
        );
        expect(service.stats().snapshots).toBe(0);
    };

    it("keeps a combined scope refusal transient, then succeeds without the large non-member and permanently refuses it alone", async () => {
        const h = open();
        h.setHold(false);
        const kind = h.kinds.get("characters")!;
        const owner = h.store.get(kind, "a")!.data as object;
        // Match the existing projection-budget fixture; only targets naming this source load it.
        h.store.put(kind, "outsider", { ...owner, chaId: "outsider", desc: "x".repeat(9 * 1024 * 1024) }, null);
        const service = createTransformService(h.deps);
        const normal = h.request("normal").targets[0];
        const large = { ...h.request("large").targets[0], sourceId: "outsider" };
        const request = h.request("unused", { mode: "editdisplay", handlers: "display", targets: [normal, large] });
        const error = "The render's texts are over the limit of one request";
        try {
            const combined = await service.transform(request, signal());
            expect(combined.results).toEqual([
                { id: "normal", ok: false, error },
                { id: "large", ok: false, error },
            ]);
            expect(combined.snapshotId).toBeUndefined();
            expect(h.counts.lua).toBe(0);
            const separated = await service.transform({ ...request, targets: [normal] }, signal());
            expect(separated.pending).toEqual([{ id: "normal", text: "Xnormal" }]);
            const completed = await service.resume(
                { clientId: request.clientId, snapshotId: separated.snapshotId!, texts: separated.pending! },
                signal(),
            );
            expect(completed.results).toEqual([expect.objectContaining({ id: "normal", ok: true, text: "Xnormal" })]);
            const singleton = await service.transform({ ...request, targets: [large] }, signal());
            expect(singleton.results).toEqual([{ id: "large", ok: false, error, permanent: true }]);
            expect(singleton.snapshotId).toBeUndefined();
            expect(service.stats().snapshots).toBe(0);
        } finally {
            await service.close();
        }
    });

    it("a request's own projection over the snapshot budget fails every uncached target without running Lua or retaining a snapshot", async () => {
        const h = open();
        h.setHold(false);
        // The targets are tiny; it is the owner character, read for each request, that exceeds 8 MiB.
        patchCharacter(h, { desc: "x".repeat(9 * 1024 * 1024) });
        const service = createTransformService(h.deps);
        try {
            for (let i = 0; i < 4; i++) {
                const request = h.request(`tiny${i}`, {
                    mode: "editdisplay",
                    handlers: "display",
                    targets: [...h.request(`tiny${i}`).targets, ...h.request(`other${i}`).targets],
                });
                const first = await service.transform(request, signal());
                expect(first.snapshotId).toBeUndefined();
                expect(first.pending ?? []).toEqual([]);
                // A multi-target scope may include unrelated source characters: allow smaller requests.
                expect(first.results).toEqual(
                    request.targets.map(({ id }) => ({ id, ok: false, error: expect.any(String) })),
                );
                expect(service.stats().snapshots).toBe(0);
            }
            expect(h.counts.lua).toBe(0);
            expect(h.counts.regex).toBe(0);
        } finally {
            await service.close();
        }
    });

    it("each pending target pays for its unchanged chat-variable entries", async () => {
        const h = open();
        h.setHold(false);
        patchChat(h, {
            scriptstate: Object.fromEntries(Array.from({ length: 8192 }, (_, i) => [`$v${i}`, "0"])),
        });
        // All 32 tiny texts fit if unchanged entries are charged only with the shared scope.
        const request = h.request("v", {
            mode: "editdisplay",
            handlers: "display",
            targets: Array.from({ length: 32 }, (_, i) => h.request(`v${i}`).targets[0]),
        });
        const service = createTransformService(h.deps);
        try {
            const first = await service.transform(request, signal());
            expect(first.pending?.length).toBeGreaterThan(0);
            expect(first.pending?.length).toBeLessThan(request.targets.length);
            await finishPending(service, request, first);
        } finally {
            await service.close();
        }
    });

    it("permanently refuses an editDisplay result over the UTF-8 byte limit before handing it to handlers", async () => {
        const h = open();
        vi.spyOn(h.deps.scriptWorkers, "runLua").mockResolvedValue({
            res: "한".repeat(174763),
            stopSending: false,
            cpuMs: 0,
        });
        const request = h.request("large", { mode: "editdisplay", handlers: "display" }, "short");
        const service = createTransformService(h.deps);
        try {
            const response = await service.transform(request, signal());
            expect(response.results).toEqual([
                {
                    id: "large",
                    ok: false,
                    error: "The text before the plugin handlers is over 524288 bytes",
                    permanent: true,
                },
            ]);
            expect(response.pending).toBeUndefined();
        } finally {
            await service.close();
        }
    });

    it("a tiny Lua head result still pays for its large source, with the loaded character charged once", async () => {
        const h = open();
        h.setHold(false);
        patchCharacter(h, { desc: "d".repeat(5 * 1024 * 1024) });
        // The input texts total just under 4 MiB, while every head result is only four bytes.
        const lua = vi.spyOn(h.deps.scriptWorkers, "runLua").mockResolvedValue({
            res: "tiny",
            stopSending: false,
            cpuMs: 0,
        });
        const request = h.request("source", {
            mode: "editdisplay",
            handlers: "display",
            targets: [
                ...Array.from(
                    { length: 8 },
                    (_, i) => h.request(`source${i}`, {}, "s".repeat(512 * 1024 - 2) + i).targets[0],
                ),
                ...h.request("small", {}, "fits").targets,
            ],
        });
        const service = createTransformService(h.deps);
        try {
            const first = await service.transform(request, signal());
            // More than one fits because the loaded character is shared; all eight large sources do not.
            expect(first.pending?.length).toBeGreaterThan(1);
            expect(first.pending?.length).toBeLessThan(request.targets.length);
            expect(first.pending).toContainEqual({ id: "small", text: "tiny" });
            expect(first.pending?.every(({ text }) => text === "tiny")).toBe(true);
            expect(lua).toHaveBeenCalled();
            await finishPending(service, request, first);
        } finally {
            await service.close();
        }
    });

    it("target setup costs limit tiny targets, and cached targets survive an oversized loaded scope", async () => {
        const h = open();
        h.setHold(false);
        patchCharacter(h, { desc: "d".repeat(6 * 1024 * 1024) });
        // This character is loaded only when a target names it, so the primed cache key stays valid.
        const kind = h.kinds.get("characters")!;
        const owner = h.store.get(kind, "a")!.data as object;
        h.store.put(kind, "extra", { ...owner, chaId: "extra", desc: "e".repeat(3 * 1024 * 1024) }, null);
        const request = h.request("setup", {
            mode: "editdisplay",
            handlers: "display",
            targets: Array.from({ length: 64 }, (_, i) => h.request(`setup${i}`).targets[0]),
        });
        const service = createTransformService(h.deps);
        try {
            const first = await service.transform(request, signal());
            // The scope fits once and these texts are tiny, but 64 individual setups do not fit.
            expect(first.pending?.length).toBeGreaterThan(1);
            expect(first.pending?.length).toBeLessThan(request.targets.length);
            await finishPending(service, request, first);
            const cached = request.targets.find(({ id }) => id === first.pending![0].id)!;
            const luaBefore = h.counts.lua;
            const mixed = await service.transform(
                {
                    ...request,
                    targets: [
                        h.request("fresh").targets[0],
                        { ...h.request("extra").targets[0], sourceId: "extra" },
                        cached,
                    ],
                },
                signal(),
            );
            // A smaller request can omit the extra source character, so these failures stay transient.
            expect(mixed.results).toEqual([
                { id: "fresh", ok: false, error: expect.any(String) },
                { id: "extra", ok: false, error: expect.any(String) },
                expect.objectContaining({ id: cached.id, ok: true, cached: true }),
            ]);
            expect(mixed.snapshotId).toBeUndefined();
            expect(mixed.pending ?? []).toEqual([]);
            expect(service.stats().snapshots).toBe(0);
            expect(h.counts.lua).toBe(luaBefore);
        } finally {
            await service.close();
        }
    });

    it("each pending target reserves space for character and template default-variable maps", async () => {
        const h = open();
        h.setHold(false);
        const defaults = Array.from({ length: 4096 }, (_, i) => `v${i}=0`).join("\n");
        const kind = h.kinds.get("presets")!;
        // Default maps are lazy: their allowance must apply even before a missing variable is read.
        const request = h.request("defaults", {
            mode: "editdisplay",
            handlers: "display",
            targets: Array.from({ length: 32 }, (_, i) => h.request(`defaults${i}`, {}, "{{getvar::v0}}").targets[0]),
        });
        const service = createTransformService(h.deps);
        try {
            for (const source of ["character", "template"]) {
                patchCharacter(h, { defaultVariables: source === "character" ? defaults : "" });
                const stored = h.store.get(kind, "main")!;
                const presets = stored.data as { id: string }[];
                h.store.put(
                    kind,
                    "main",
                    presets.map((preset) => ({
                        ...preset,
                        templateDefaultVariables: source === "template" ? defaults : "",
                    })),
                    stored.revision,
                );
                const first = await service.transform(request, signal());
                expect(first.pending?.length, source).toBeGreaterThan(0);
                expect(first.pending?.length, source).toBeLessThan(request.targets.length);
                await finishPending(service, request, first);
            }
        } finally {
            await service.close();
        }
    });
});

describe("the transform cache", () => {
    const inputs: DisplayReadInputs = {
        chatRevision: "r",
        viewport: undefined,
        browserLanguage: undefined,
        scriptstate: {},
        chatGlobals: {},
        globals: {},
    };
    // A result that read nothing mutable; every entry carries the same guard and key length.
    const entry = (text: string) => ({
        key: "k".repeat(64),
        guard: buildReadGuard(createDisplayReadTracker(), inputs),
        text,
        emotions: [],
    });
    // Base record, one-character stable key, 72-character variant key, result key, and three empty arrays.
    const overhead = 416 + 24 + 160 + 144 + 3 * 32;

    it("evicts least recently used entries by count", () => {
        const cache = createTransformCache({ entries: 2, bytes: 4096, entryBytes: 4096 });
        expect(cache.set("a", entry("aaa"), cache.generation("a"))).toBe(true);
        expect(cache.set("b", entry("bbb"), cache.generation("b"))).toBe(true);
        expect(cache.get("a", inputs)?.text).toBe("aaa");
        expect(cache.set("c", entry(""), cache.generation("c"))).toBe(true);

        expect(cache.get("b", inputs)).toBeUndefined();
        expect(cache.get("a", inputs)?.text).toBe("aaa");
        expect(cache.get("c", inputs)).toEqual(entry(""));
        expect(cache.size).toBe(2);
    });

    it("charges aligned UTF-16 code units against the entry and total byte limits", () => {
        // 13 BMP code units and one surrogate pair cost 48 bytes with the header and alignment.
        const text = "漢".repeat(13) + "🌸";
        const charge = overhead + 48;
        const cache = createTransformCache({ entries: 3, bytes: 2 * charge - 1, entryBytes: charge });
        expect(cache.set("a", entry(text), cache.generation("a"))).toBe(true);
        expect(cache.bytes).toBe(charge);
        expect(cache.set("b", entry(text + "漢字"), cache.generation("b"))).toBe(false);
        expect(cache.bytes).toBe(charge);
        expect(cache.set("b", entry(text), cache.generation("b"))).toBe(true);
        expect(cache.get("a", inputs)).toBeUndefined();
        expect(cache.get("b", inputs)?.text).toBe(text);
        expect(cache.bytes).toBe(charge);
    });

    it("charges both lookup keys, guard pairs and emotions and releases their bytes on replacement and eviction", () => {
        const stable = "long-key";
        const tracker = createDisplayReadTracker();
        recordDisplayKey(tracker, "scriptStateKeys", "漢字🌸a");
        const guarded = {
            ...entry(""),
            guard: buildReadGuard(tracker, inputs),
            emotions: [{ name: "😺", image: "/顔.png" }],
        };
        // Stable/variant keys add 8 + 16. The guard adds an array slot and one pair.
        // The emotion adds an array slot and the name/image strings on top of its object.
        const charge = overhead + 8 + 16 + (56 - 32) + 64 + 32 + 144 + (56 - 32) + 72 + 24 + 32;
        const cache = createTransformCache({ entries: 3, bytes: charge + overhead - 1, entryBytes: charge });
        expect(cache.set(stable, guarded, cache.generation(stable))).toBe(true);
        expect(cache.bytes).toBe(charge);
        expect(cache.set(stable, { ...guarded, emotions: [] }, cache.generation(stable))).toBe(true);
        expect(cache.bytes).toBe(charge - (56 - 32) - 72 - 24 - 32);
        expect(cache.set(stable, guarded, cache.generation(stable))).toBe(true);
        expect(cache.set("x", entry(""), cache.generation("x"))).toBe(true);
        expect(cache.get(stable, inputs)).toBeUndefined();
        expect(cache.bytes).toBe(overhead);
        cache.invalidate("x");
        expect(cache.bytes).toBe(0);
    });

    it("keeps 600 small results and evicts at the default 2,048-entry limit", () => {
        const cache = createTransformCache();
        for (let i = 0; i <= 2048; i++) {
            const key = String(i);
            cache.set(key, entry(key), cache.generation(key));
            if (i === 599) {
                expect(cache.size).toBe(600);
                expect(cache.get("0", inputs)?.text).toBe("0");
            }
        }
        expect(cache.size).toBe(2048);
        expect(cache.get("1", inputs)).toBeUndefined();
        expect(cache.get("0", inputs)?.text).toBe("0");
    });

    it("bounds default entries at 1 MiB and retained bytes at 40 MiB", () => {
        const cache = createTransformCache();
        const mib = 1024 * 1024;
        // Three-character stable keys add eight bytes to the variant charge.
        const text = "漢".repeat((mib - overhead - 8 - 16) / 2);
        const result = entry(text);
        expect(cache.set("big", entry(text + "漢"), cache.generation("big"))).toBe(false);
        for (let i = 100; i <= 140; i++) {
            const key = String(i);
            expect(cache.set(key, result, cache.generation(key))).toBe(true);
        }
        expect(cache.size).toBe(40);
        expect(cache.bytes).toBe(40 * mib);
        expect(cache.get("100", inputs)).toBeUndefined();
        expect(cache.get("101", inputs)).toBe(result);
    });

    it("refuses a fill begun before the key's invalidation, also once its generation was forgotten or the cache cleared", () => {
        const cache = createTransformCache();
        const before = cache.generation("t");
        cache.invalidate("t");
        expect(cache.set("t", entry("stale"), before)).toBe(false);
        expect(cache.set("t", entry("new"), cache.generation("t"))).toBe(true);
        // 4,096 other invalidations forget `t`'s generation: the floor rises above it.
        const afterNew = cache.generation("t");
        const otherBefore = cache.generation("other");
        for (let i = 0; i < 4096; i++) {
            cache.invalidate(`k${i}`);
        }
        expect(cache.set("t", entry("stale"), before)).toBe(false);
        expect(cache.set("t", entry("stale"), afterNew)).toBe(false);
        expect(cache.set("other", entry("stale"), otherBefore)).toBe(false);
        expect(cache.get("t", inputs)?.text).toBe("new");
        const beforeClear = cache.generation("x");
        cache.clear();
        expect(cache.size).toBe(0);
        expect(cache.set("x", entry("stale"), beforeClear)).toBe(false);
        expect(cache.set("x", entry("ok"), cache.generation("x"))).toBe(true);
    });
});

describe("the transform cache probe", () => {
    const signal = () => new AbortController().signal;
    /** The first result's cache key (it rendered). */
    const keyOf = (response: TransformResponse) => {
        const result = response.results[0];
        if (!result.ok) {
            throw new Error(result.error);
        }
        return result.key;
    };
    const character = (chaId: string, fields: Record<string, unknown> = {}) => ({
        chaId,
        type: "character",
        name: chaId.toUpperCase(),
        firstMessage: "hi",
        desc: "",
        globalLore: [],
        customscript: [],
        triggerscript: [],
        ...fields,
    });
    const ownerReads = (spy: { mock: { calls: Parameters<Harness["store"]["readRefs"]>[] } }, owner: string) =>
        spy.mock.calls.filter(([refs]) => refs.some((ref) => ref.kind.name === "characters" && ref.id === owner))
            .length;
    const touch = (h: Harness, chaId: string) => {
        const kind = h.kinds.get("characters")!;
        const stored = h.store.get(kind, chaId)!;
        h.store.put(
            kind,
            chaId,
            { ...(stored.data as object), desc: `${Date.now()}-${Math.random()}` },
            stored.revision,
        );
    };

    it("returns a new role and key in full when the CBS chatRole changes", async () => {
        const h = open();
        const request = h.request("role", { mode: "editdisplay" }, "{{role}}");
        const [target] = request.targets;
        const service = createTransformService(h.deps);
        try {
            const first = await service.transform(
                { ...request, targets: [{ ...target, cbsConditions: { chatRole: "user" } }] },
                signal(),
            );
            expect(first.results).toMatchObject([{ id: "role", ok: true, text: "user", cached: false }]);
            const knownKey = keyOf(first);
            const second = await service.transform(
                { ...request, targets: [{ ...target, cbsConditions: { chatRole: "char" }, knownKey }] },
                signal(),
            );
            expect(second).toEqual({
                results: [{ id: "role", ok: true, text: "char", emotions: [], key: expect.any(String), cached: false }],
            });
            expect(keyOf(second)).not.toBe(knownKey);
        } finally {
            await service.close();
        }
    });

    it("answers an evicted knownKey in full even when recomputing the same key", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        try {
            const request = h.request("known");
            const first = await service.transform(request, signal());
            expect(first.results[0]).toMatchObject({ ok: true, text: "Xknown!", cached: false });
            const key = keyOf(first);
            const known = { ...request, targets: request.targets.map((target) => ({ ...target, knownKey: key })) };
            expect(await service.transform(known, signal())).toEqual({ results: [], same: [{ id: "known", key }] });

            // Fill the 2,048-entry cache with other results, leaving this row least recently used.
            for (let batch = 0; batch < 32; batch++) {
                const targets = Array.from({ length: 64 }, (_, i) => h.request(`fill-${batch * 64 + i}`).targets[0]);
                const filled = await service.transform({ ...request, targets }, signal());
                expect(filled.results).toHaveLength(64);
                expect(filled.results.every((result) => result.ok && !result.cached)).toBe(true);
            }
            expect(await service.transform(known, signal())).toEqual({
                results: [{ id: "known", ok: true, text: "Xknown!", emotions: [], key, cached: false }],
            });
        } finally {
            await service.close();
        }
    });

    describe("display result identities", () => {
        const setup = () => {
            const h = open();
            const characters = h.kinds.get("characters")!;
            h.store.put(characters, "a", character("a"), h.store.get(characters, "a")!.revision);
            h.store.put(characters, "source", character("source"), null);
            const request = h.request("owner", {
                mode: "editdisplay",
                targets: [
                    { id: "owner", sourceId: "a", kind: "text", chatIndex: -1, source: "owner row" },
                    { id: "source", sourceId: "source", kind: "text", chatIndex: -1, source: "source row" },
                ],
            });
            return { h, request, service: createTransformService(h.deps) };
        };
        const patchCharacter = (h: Harness, id: string, set: Record<string, unknown>) => {
            h.store.applyChanges({
                ops: [
                    {
                        kind: h.kinds.get("characters")!,
                        id,
                        baseRevision: h.store.revisionOf(h.kinds.get("characters")!, id),
                        patch: { set },
                    },
                ],
            });
        };
        const rows = (ownerCached: boolean, sourceCached = ownerCached) => [
            { id: "owner", ok: true, text: "owner row", cached: ownerCached },
            { id: "source", ok: true, text: "source row", cached: sourceCached },
        ];

        it.each(["editdisplay", "editprocess"] as const)(
            "%s: lastInteraction-only patches keep every row in all-cached and mixed requests",
            async (mode) => {
                const { h, request, service } = setup();
                request.mode = mode;
                try {
                    expect((await service.transform(request, signal())).results).toMatchObject(rows(false));
                    const transcript = vi.spyOn(h.store, "readChatSource");
                    const reads = vi.spyOn(h.store, "readRefs");
                    for (const id of ["a", "source"]) {
                        reads.mockClear();
                        patchCharacter(h, id, { lastInteraction: 123 });
                        expect((await service.transform(request, signal())).results).toMatchObject(rows(true));
                        // Only a changed revision needs a record read.
                        expect(ownerReads(reads, "a")).toBe(id === "a" ? 1 : 0);
                    }
                    expect(transcript).not.toHaveBeenCalled();

                    patchCharacter(h, "a", { lastInteraction: 456 });
                    const mixed = {
                        ...request,
                        targets: [...request.targets, { ...request.targets[0], id: "new", source: "new row" }],
                    };
                    expect((await service.transform(mixed, signal())).results).toMatchObject([
                        ...rows(true),
                        { id: "new", ok: true, text: "new row", cached: false },
                    ]);
                } finally {
                    await service.close();
                }
            },
        );

        it.each([
            { field: "description", set: { desc: "changed description" } },
            { field: "lore", set: { globalLore: [{ key: "key", content: "changed lore" }] } },
        ])("a $field edit invalidates the owner and each target's source", async ({ set }) => {
            const { h, request, service } = setup();
            try {
                expect((await service.transform(request, signal())).results).toMatchObject(rows(false));
                expect((await service.transform(request, signal())).results).toMatchObject(rows(true));
                patchCharacter(h, "a", set);
                expect((await service.transform(request, signal())).results).toMatchObject(rows(false));
                expect((await service.transform(request, signal())).results).toMatchObject(rows(true));
                patchCharacter(h, "source", set);
                expect((await service.transform(request, signal())).results).toMatchObject(rows(true, false));
            } finally {
                await service.close();
            }
        });

        it.each([
            { kind: "providers", data: { requestRetrys: 7 } },
            { kind: "loreBook", data: [{ name: "library", data: [{ key: "key", content: "lore" }] }] },
            { kind: "globalscript", data: [{ comment: "library", in: "row", out: "changed", type: "editdisplay" }] },
            { kind: "hotkeys", data: [{ key: "x", ctrl: true, alt: false, action: "reroll" }] },
            { kind: "characterOrder", data: ["source", "a"] },
            { kind: "authRefreshes", data: [{ url: "https://example.test", refreshToken: "refresh" }] },
            {
                kind: "translatorPresets",
                data: { items: [{ id: "translation", name: "Changed" }], selectedId: "translation" },
            },
            { kind: "hypaV3Presets", data: { items: [{ id: "memory", name: "Changed" }], selectedId: "memory" } },
            {
                kind: "togglePresets",
                data: [{ id: "toggles", name: "Changed", values: { choice: "1" }, kinds: { choice: "checkbox" } }],
            },
            { kind: "credentials", data: [{ id: "credential", name: "Changed", type: "openai" }] },
            { kind: "statics", data: { messages: 1, imports: 0 } },
        ])("a $kind write keeps cached display results", async ({ kind, data }) => {
            const { h, request, service } = setup();
            try {
                expect((await service.transform(request, signal())).results).toMatchObject(rows(false));
                const resourceKind = h.kinds.get(kind)!;
                const before = h.store.get(resourceKind, "main")!;
                h.store.put(resourceKind, "main", data, before.revision);
                expect(h.store.get(resourceKind, "main")!.data).not.toEqual(before.data);
                expect((await service.transform(request, signal())).results).toMatchObject(rows(true));
                // Exercise the loaded key as well as the all-cached probe.
                const mixed = {
                    ...request,
                    targets: [...request.targets, { ...request.targets[0], id: "new", source: "new row" }],
                };
                expect((await service.transform(mixed, signal())).results).toMatchObject([
                    ...rows(true),
                    { id: "new", ok: true, text: "new row", cached: false },
                ]);
            } finally {
                await service.close();
            }
        });

        it.each([{ kind: "globalChatVariables", data: { legacy: "changed" } }])(
            "a $kind write keeps cached display results that read no global variable",
            async ({ kind, data }) => {
                const { h, request, service } = setup();
                try {
                    expect((await service.transform(request, signal())).results).toMatchObject(rows(false));
                    expect((await service.transform(request, signal())).results).toMatchObject(rows(true));
                    const resourceKind = h.kinds.get(kind)!;
                    const before = h.store.get(resourceKind, "main")!;
                    h.store.put(resourceKind, "main", { ...(before.data as object), ...data }, before.revision);
                    expect(h.store.get(resourceKind, "main")!.data).not.toEqual(before.data);
                    expect((await service.transform(request, signal())).results).toMatchObject(rows(true));
                } finally {
                    await service.close();
                }
            },
        );

        it.each([
            { field: "language", value: "ko" },
            { field: "jailbreakToggle", value: true },
            { field: "dynamicAssetsEditDisplay", value: true },
        ])("a ui.$field write invalidates cached display results", async ({ field, value }) => {
            const { h, request, service } = setup();
            editRecord(h, "ui", (data) => ({
                ...data,
                language: "en",
                jailbreakToggle: false,
                dynamicAssetsEditDisplay: false,
                theme: "fixture",
            }));
            try {
                await expectInvalidated(service, request, () =>
                    editRecord(h, "ui", (data) => ({ ...data, [field]: value })),
                );
            } finally {
                await service.close();
            }
        });

        type Member = { id: string; [key: string]: unknown };
        const editRecord = (h: Harness, name: string, edit: (data: any) => unknown) => {
            const kind = h.kinds.get(name)!;
            const before = h.store.get(kind, "main");
            h.store.put(kind, "main", edit(before?.data), before?.revision ?? null);
            expect(h.store.get(kind, "main")!.data).not.toEqual(before?.data);
        };
        const editMember = (h: Harness, kind: string, id: string, fields: Record<string, unknown>) =>
            editRecord(h, kind, (members: Member[]) =>
                members.map((member) => (member.id === id ? { ...member, ...fields } : member)),
            );
        const patchChat = (h: Harness, set: Record<string, unknown>) => {
            h.store.applyChanges({
                chats: [
                    {
                        characterId: "a",
                        chatId: "k",
                        baseRevision: h.store.chatRevision("a", "k"),
                        ops: [{ op: "meta", set }],
                    },
                ],
            });
        };
        const module = { id: "active-module", name: "Module", description: "Before", namespace: "active-namespace" };
        const expectInvalidated = async (
            service: ReturnType<typeof createTransformService>,
            request: TransformRequest,
            edit: () => void,
        ) => {
            const first = await service.transform(request, signal());
            expect(first.results).toMatchObject(rows(false));
            expect((await service.transform(request, signal())).results).toMatchObject(
                first.results.map((row) => ({ ...row, cached: true })),
            );
            edit();
            const changed = await service.transform(request, signal());
            expect(changed.results).toMatchObject(rows(false));
            expect(keyOf(changed)).not.toBe(keyOf(first));
            expect((await service.transform(request, signal())).results).toMatchObject(
                changed.results.map((row) => ({ ...row, cached: true })),
            );
        };

        it.each(["ui", "modules", "presets", "personas", "secrets"] as const)(
            "an unrelated %s edit preserves display keys and cache hits",
            async (kind) => {
                const { h, request, service } = setup();
                const collection = kind === "modules" || kind === "presets" || kind === "personas";
                // Make the disabled state explicit, independently of settings defaults.
                const ui = h.kinds.get("ui")!;
                const beforeUi = h.store.get(ui, "main")!;
                h.store.put(
                    ui,
                    "main",
                    { ...(beforeUi.data as object), dynamicAssetsEditDisplay: false },
                    beforeUi.revision,
                );
                if (collection) {
                    editRecord(h, kind, (members: Member[] = []) => [
                        ...members,
                        { ...(members[0] ?? module), id: "unused", name: "Unused" },
                    ]);
                }
                try {
                    const first = await service.transform(request, signal());
                    expect(first.results).toMatchObject(rows(false));
                    expect((await service.transform(request, signal())).results).toMatchObject(rows(true));
                    if (collection) editMember(h, kind, "unused", { name: "Edited unused record" });
                    else
                        editRecord(h, kind, (data) => ({
                            ...data,
                            ...(kind === "ui" ? { theme: "unrelated-theme" } : { voyageApiKey: "changed-key" }),
                        }));
                    const cached = first.results.map((row) => ({ ...row, cached: true }));
                    expect((await service.transform(request, signal())).results).toMatchObject(cached);
                    // Also exercise cache reuse after a miss forces the scope to load.
                    const mixed = {
                        ...request,
                        targets: [...request.targets, { ...request.targets[0], id: "new", source: "new row" }],
                    };
                    expect((await service.transform(mixed, signal())).results).toMatchObject([
                        ...cached,
                        { id: "new", ok: true, text: "new row", cached: false },
                    ]);
                } finally {
                    await service.close();
                }
            },
        );

        it.each([
            "global",
            "chat",
            "character",
            "preset id",
            "preset namespace",
            "persona",
            "embedded persona",
        ] as const)("an active module edit invalidates display results through its %s link", async (link) => {
            const { h, request, service } = setup();
            if (link !== "embedded persona") editRecord(h, "modules", () => [module]);
            switch (link) {
                case "global":
                    editRecord(h, "enabledModules", () => [module.id]);
                    break;
                case "chat":
                    patchChat(h, { modules: [module.id] });
                    break;
                case "character":
                    patchCharacter(h, "a", { modules: [module.id] });
                    break;
                case "preset id":
                case "preset namespace":
                    editMember(h, "presets", request.context.presetId, {
                        moduleIntergration: link === "preset id" ? module.id : module.namespace,
                    });
                    break;
                case "persona":
                case "embedded persona":
                    patchChat(h, { bindedPersona: request.context.personaId });
                    editMember(
                        h,
                        "personas",
                        request.context.personaId,
                        link === "persona" ? { modules: [module.id] } : { embeddedModule: module },
                    );
                    break;
            }
            try {
                await expectInvalidated(service, request, () => {
                    if (link === "embedded persona")
                        editMember(h, "personas", request.context.personaId, {
                            embeddedModule: { ...module, description: "After" },
                        });
                    else editMember(h, "modules", module.id, { description: "After" });
                });
            } finally {
                await service.close();
            }
        });

        it.each(["bound", "sent fallback"] as const)(
            "an edit to the %s preset changes display keys and invalidates results",
            async (binding) => {
                const { h, request, service } = setup();
                if (binding === "bound") patchChat(h, { promptPresetId: request.context.presetId });
                try {
                    await expectInvalidated(service, request, () =>
                        editMember(h, "presets", request.context.presetId, { name: "Edited selected preset" }),
                    );
                } finally {
                    await service.close();
                }
            },
        );

        it("an edit to the selected sub model profile invalidates display results", async () => {
            const { h, request, service } = setup();
            editRecord(h, "modelProfiles", (profiles: Member[]) => [
                ...profiles,
                { ...profiles[0], id: "sub-profile", name: "Sub profile", modelId: "gpt-4o-mini" },
            ]);
            editMember(h, "modelPresets", request.context.modelPresetId, { subSlot: { profileId: "sub-profile" } });
            try {
                await expectInvalidated(service, request, () =>
                    editMember(h, "modelProfiles", "sub-profile", { modelId: "gpt-4o" }),
                );
            } finally {
                await service.close();
            }
        });

        it("an edit to the effective fallback persona invalidates results when the bound persona is gone", async () => {
            const { h, request, service } = setup();
            patchChat(h, { bindedPersona: "gone-persona" });
            try {
                await expectInvalidated(service, request, () =>
                    editMember(h, "personas", request.context.personaId, { personaPrompt: "Changed fallback persona" }),
                );
            } finally {
                await service.close();
            }
        });

        it.each([
            { kind: "presets", field: "promptPresetId" },
            { kind: "modelPresets", field: "modelPresetId" },
            { kind: "personas", field: "bindedPersona" },
        ])(
            "refuses a cached request when its missing bound $kind record reappears with a different sent id",
            async ({ kind, field }) => {
                const { h, request, service } = setup();
                patchChat(h, { [field]: "restored-binding" });
                try {
                    expect((await service.transform(request, signal())).results).toMatchObject(rows(false));
                    expect((await service.transform(request, signal())).results).toMatchObject(rows(true));
                    // The chat and selected records stay unchanged; only admission changes.
                    editRecord(h, kind, (members: Member[]) => [...members, { ...members[0], id: "restored-binding" }]);
                    await expect(service.transform(request, signal())).rejects.toBeInstanceOf(ChatBindingError);
                } finally {
                    await service.close();
                }
            },
        );

        it("classifies every default job scope kind, scopes admission records and keeps legacy global variables", () => {
            const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
            const actual = jobScopeKinds(kinds).map(({ name }) => name);
            const classification: Readonly<Record<string, string>> = DISPLAY_KIND_CLASSIFICATION;
            for (const name of actual) {
                expect(Object.hasOwn(classification, name), name).toBe(true);
                expect(["keep", "drop", "identity", "scoped", "dynamic"], name).toContain(classification[name]);
                expect(isDisplayKeyKind(name), name).toBe(classification[name] === "keep");
                expect(isDisplayKeyKind(name, true), name).toBe(
                    classification[name] === "keep" || classification[name] === "dynamic",
                );
            }
            // Admission records enter the key through scoped digests and existence bits, not whole revisions.
            for (const name of ["presets", "modelPresets", "personas"]) {
                expect(actual).toContain(name);
                expect(classification[name], name).toBe("scoped");
            }
            expect(actual).toContain("globalChatVariables");
            expect(classification.globalChatVariables).toBe("keep");
            expect(isDisplayKeyKind("globalChatVariables")).toBe(true);
        });
    });

    it("answers an all-cached request without loading the scope, and loads it when any target must run", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        const first = await service.transform(h.request("c"), signal());
        expect(first.results[0]).toMatchObject({ ok: true, text: "Xc!", cached: false });
        const loads = vi.spyOn(h.deps.scriptWorkers, "createBudget");

        const again = await service.transform(h.request("c"), signal());
        expect(again.results[0]).toMatchObject({ ok: true, text: "Xc!", cached: true, key: keyOf(first) });
        expect(loads).not.toHaveBeenCalled();
        expect(h.counts.regex).toBe(1);

        // One target to run: the request loads, and its cached target is still answered from the cache.
        const mixed = await service.transform(
            h.request("c", { targets: [...h.request("c").targets, ...h.request("d").targets] }),
            signal(),
        );
        expect(mixed.results).toMatchObject([
            { id: "c", ok: true, cached: true },
            { id: "d", ok: true, text: "Xd!", cached: false },
        ]);
        expect(loads).toHaveBeenCalledTimes(1);

        // `noCache` always loads and renders again.
        const fresh = await service.transform(
            h.request("c", { targets: [{ ...h.request("c").targets[0], noCache: true }] }),
            signal(),
        );
        expect(fresh.results[0]).toMatchObject({ ok: true, cached: false });
        expect(loads).toHaveBeenCalledTimes(2);
        expect(h.counts.regex).toBe(3);
        await service.close();
    });

    it("does not answer from the cache once the chat is bound to another existing prompt preset: the load refuses it", async () => {
        const h = open();
        h.setHold(false);
        const presets = h.kinds.get("presets")!;
        const stored = h.store.get(presets, "main")!;
        const list = stored.data as { id: string }[];
        h.store.put(presets, "main", [...list, { ...list[0], id: "other-preset" }], stored.revision);
        const service = createTransformService(h.deps);
        const first = await service.transform(h.request("c"), signal());
        expect(first.results[0]).toMatchObject({ ok: true, cached: false });

        // Only the chat's binding changes: every record the key names keeps its revision.
        h.store.applyChanges({
            chats: [
                {
                    characterId: "a",
                    chatId: "k",
                    baseRevision: h.store.chatRevision("a", "k"),
                    ops: [{ op: "meta", set: { promptPresetId: "other-preset" } }],
                },
            ],
        });
        await expect(service.transform(h.request("c"), signal())).rejects.toBeInstanceOf(ChatBindingError);
        expect(h.counts.regex).toBe(1);
        await service.close();
    });

    it("keys an archived owner's display identity while ignoring edits to characters outside the render", async () => {
        const h = open();
        h.setHold(false);
        const characters = h.kinds.get("characters")!;
        h.store.put(characters, "b", character("b"), null);
        h.store.put(characters, "outsider", character("outsider"), null);
        h.store.put(
            characters,
            "g",
            { chaId: "g", type: "group", name: "G", firstMessage: "", desc: "", characters: ["a", "b"] },
            null,
        );
        h.store.applyChanges({
            chats: [
                {
                    characterId: "g",
                    chatId: "gk",
                    baseRevision: null,
                    ops: [{ op: "create", chat: { id: "gk", name: "GK", message: [] } }],
                },
            ],
        });
        const base = h.request("c");
        const request = { ...base, context: { ...base.context, characterId: "g", chatId: "gk" } };
        const service = createTransformService(h.deps);
        const first = await service.transform(request, signal());
        expect(first.results[0]).toMatchObject({ ok: true, text: "Xc!", cached: false });
        const loads = vi.spyOn(h.store, "readRefs");

        expect((await service.transform(request, signal())).results[0]).toMatchObject({ cached: true });
        touch(h, "outsider");
        expect((await service.transform(request, signal())).results[0]).toMatchObject({
            cached: true,
            key: keyOf(first),
        });
        expect(loads).not.toHaveBeenCalled();

        h.store.applyChanges({
            ops: [
                {
                    kind: characters,
                    id: "b",
                    baseRevision: h.store.revisionOf(characters, "b"),
                    patch: { set: { lastInteraction: 123 } },
                },
            ],
        });
        expect((await service.transform(request, signal())).results[0]).toMatchObject({ ok: true, cached: true });

        // `b` neither supplies a target nor speaks in the transcript.
        touch(h, "b");
        const after = await service.transform(request, signal());
        expect(after.results[0]).toMatchObject({ ok: true, cached: true, key: keyOf(first) });
        expect(ownerReads(loads, "g")).toBe(0);

        h.store.applyChanges({
            ops: [
                {
                    kind: characters,
                    id: "g",
                    baseRevision: h.store.revisionOf(characters, "g"),
                    // Keep the length so normalization does not also change member weights and flags.
                    patch: { set: { characters: ["a", "outsider"] } },
                },
            ],
        });
        expect((await service.transform(request, signal())).results[0]).toMatchObject({ ok: true, cached: false });
        await service.close();
    });
});

describe("the transform load", () => {
    const signal = () => new AbortController().signal;
    const character = (chaId: string) => ({
        chaId,
        type: "character",
        name: chaId.toUpperCase(),
        firstMessage: "hi",
        desc: "",
        globalLore: [],
        customscript: [],
        triggerscript: [],
    });

    it("reads the archived owner, the targets' sources, and the chat's speakers", async () => {
        const h = open();
        h.setHold(false);
        const characters = h.kinds.get("characters")!;
        for (const id of ["b", "source", "former", "outsider"]) {
            h.store.put(characters, id, character(id), null);
        }
        h.store.put(
            characters,
            "g",
            { chaId: "g", type: "group", name: "G", firstMessage: "", desc: "", characters: ["a", "b"] },
            null,
        );
        // `former` spoke in the chat but is no longer a member.
        h.store.applyChanges({
            chats: [
                {
                    characterId: "g",
                    chatId: "gk",
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                id: "gk",
                                name: "GK",
                                message: [{ role: "char", data: "earlier", saying: "former", chatId: "m1" }],
                            },
                        },
                    ],
                },
            ],
        });
        const base = h.request("c");
        const request: TransformRequest = {
            ...base,
            context: { ...base.context, characterId: "g", chatId: "gk" },
            targets: [...base.targets, { ...h.request("d").targets[0], sourceId: "source" }],
        };
        const readKinds = vi.spyOn(h.store, "readKinds");
        const readRefs = vi.spyOn(h.store, "readRefs");
        const service = createTransformService(h.deps);

        // Each target renders with its own source: `a`'s regex scripts run, `source` has none.
        const response = await service.transform(request, signal());
        expect(response.results).toMatchObject([
            { id: "c", ok: true, text: "Xc!", cached: false },
            { id: "d", ok: true, text: "Xd", cached: false },
        ]);
        expect(readKinds).toHaveBeenCalled();
        for (const [kindList] of readKinds.mock.calls) {
            expect(kindList.map((kind) => kind.name)).not.toContain("characters");
        }
        const read = new Set(
            readRefs.mock.calls.flatMap(([refs]) =>
                refs.filter((ref) => ref.kind.name === "characters").map((ref) => ref.id),
            ),
        );
        expect(read).toEqual(new Set(["g", "a", "source", "former"]));

        const allRevisions = vi.spyOn(h.store, "readKindRevisions");
        const revisions = vi.spyOn(h.store, "revisionOf");
        expect((await service.transform(request, signal())).results).toMatchObject([
            { cached: true },
            { cached: true },
        ]);
        expect(allRevisions.mock.calls.flatMap(([kinds]) => kinds)).not.toContain(characters);
        const individual = revisions.mock.calls.filter(([kind]) => kind === characters).map(([, id]) => id);
        expect(individual.sort()).toEqual(["a", "former", "g", "source"]);

        h.store.applyChanges({
            chats: [
                {
                    characterId: "g",
                    chatId: "gk",
                    baseRevision: h.store.chatRevision("g", "gk"),
                    ops: [{ op: "meta", set: { note: "new" } }],
                },
            ],
        });
        expect((await service.transform(request, signal())).results).toMatchObject([
            { cached: false },
            { cached: false },
        ]);
        expect(readRefs.mock.calls.flatMap(([refs]) => refs)).toHaveLength(4);
        await service.close();
    });
});

describe("shared display scopes", () => {
    const signal = () => new AbortController().signal;
    const MiB = 1024 * 1024;
    const createChat = (h: Harness, chatId: string, data = "stored") => {
        h.store.applyChanges({
            chats: [
                {
                    characterId: "a",
                    chatId,
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: { id: chatId, name: chatId, message: [{ role: "char", chatId: "m", data }] },
                        },
                    ],
                },
            ],
        });
    };
    const requestFor = (h: Harness, id: string, chatId = "k", handlers?: string): TransformRequest => {
        const request = h.request(id, { handlers });
        return {
            ...request,
            context: { ...request.context, chatId },
            targets: request.targets.map((target) => ({ ...target, noCache: true })),
        };
    };
    const continueWith = (first: TransformResponse, clientId = "tab") => ({
        clientId,
        snapshotId: first.snapshotId!,
        texts: first.pending!,
    });
    const expectReleased = (service: ReturnType<typeof createTransformService>) => {
        expect(service.stats()).toMatchObject({ snapshots: 0, retainedBytes: 0, pinnedEntries: 0 });
    };
    const editPreset = (h: Harness, name: string) => {
        const kind = h.kinds.get("presets")!;
        const record = h.store.get(kind, "main")!;
        h.store.put(
            kind,
            "main",
            (record.data as object[]).map((preset) => ({ ...preset, name })),
            record.revision,
        );
    };
    const loaderContext = (h: Harness, chatId = "k") => ({
        ...h.request("context").context,
        chatId,
        input: "",
        chatRevision: "",
    });

    it("uncached batches reuse configuration and the transcript across send counter writes", async () => {
        const h = open();
        h.setHold(false);
        const statics = h.kinds.get("statics")!;
        const revisions = vi.spyOn(h.store, "readKindRevisions");
        const configuration = vi.spyOn(h.store, "readKinds");
        const transcript = vi.spyOn(h.store, "readChatSource");
        const characters = vi.spyOn(h.store, "readRefs");
        const service = createTransformService(h.deps);
        try {
            for (let messages = 1; messages <= 8; messages++) {
                h.store.put(statics, "main", { messages, imports: 0 }, h.store.get(statics, "main")!.revision);
                const response = await service.transform(h.request(`batch${messages}`), signal());
                expect(response.results).toMatchObject([{ ok: true, text: `Xbatch${messages}!`, cached: false }]);
            }
            expect(h.counts.regex).toBe(8);
            expect(configuration).toHaveBeenCalledTimes(1);
            expect(revisions.mock.calls.flatMap(([kinds]) => kinds)).not.toContain(statics);
            expect(configuration.mock.calls[0][0].map((kind) => kind.name).sort()).toEqual(
                jobScopeKinds(h.kinds)
                    .map((kind) => kind.name)
                    .filter((name) => name !== "characters" && name !== "statics")
                    .sort(),
            );
            expect(transcript).toHaveBeenCalledTimes(1);
            expect(characters.mock.calls.flatMap(([refs]) => refs).every((ref) => ref.kind.name === "characters")).toBe(
                true,
            );
            expect(
                characters.mock.calls
                    .flatMap(([refs]) => refs)
                    .filter((ref) => ref.kind.name === "characters" && ref.id === "a"),
            ).toHaveLength(1);
            expectReleased(service);
        } finally {
            await service.close();
        }
    });

    it("a chat write reloads only the transcript and a preset edit reloads only configuration", async () => {
        const h = open();
        h.setHold(false);
        const configuration = vi.spyOn(h.store, "readKinds");
        const transcript = vi.spyOn(h.store, "readChatSource");
        const service = createTransformService(h.deps);
        try {
            await service.transform(requestFor(h, "before"), signal());
            h.store.applyChanges({
                chats: [
                    {
                        characterId: "a",
                        chatId: "k",
                        baseRevision: h.store.chatRevision("a", "k"),
                        ops: [{ op: "meta", set: { scriptstate: { $v: "written" } } }],
                    },
                ],
            });
            const changed = requestFor(h, "chat");
            changed.targets[0].source = "{{getvar::v}}";
            expect(okText(await service.transform(changed, signal()))).toEqual(["chat=written!"]);
            expect(configuration).toHaveBeenCalledTimes(1);
            expect(transcript).toHaveBeenCalledTimes(2);
            editPreset(h, "edited");
            await service.transform(requestFor(h, "preset"), signal());
            expect(configuration).toHaveBeenCalledTimes(2);
            expect(transcript).toHaveBeenCalledTimes(2);
        } finally {
            await service.close();
        }
    });

    it("probes with metadata alone after the transcript is evicted", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        try {
            const request = h.request("first");
            await service.transform(request, signal());
            for (let i = 0; i < 8; i++) {
                const id = `other${i}`;
                createChat(h, id);
                await service.transform(requestFor(h, id, id), signal());
            }
            const meta = vi.spyOn(h.store, "chatMeta");
            const transcript = vi.spyOn(h.store, "readChatSource");
            expect((await service.transform(request, signal())).results).toMatchObject([{ ok: true, cached: true }]);
            expect(meta).toHaveBeenCalledTimes(1);
            expect(transcript).not.toHaveBeenCalled();
        } finally {
            await service.close();
        }
    });

    it.each(["entry count", "bytes"] as const)("configuration eviction respects its %s bound", (bound) => {
        const h = open();
        editPreset(h, "version0");
        const context = loaderContext(h);
        const measured = createDisplayScopeLoader(h.store, h.kinds);
        measured.load(context);
        const oneEntry = measured.stats().configuration.bytes;
        const maxBytes = bound === "bytes" ? 2 * oneEntry : 32 * MiB;
        const loader = createDisplayScopeLoader(h.store, h.kinds, {
            configuration: { maxEntries: bound === "entry count" ? 2 : 8, maxBytes },
        });
        const reads = vi.spyOn(h.store, "readKinds");
        for (let i = 0; i < 3; i++) {
            if (i > 0) editPreset(h, `version${i}`);
            loader.load(context);
            expect(loader.stats().configuration.entries).toBe(Math.min(i + 1, 2));
            expect(loader.stats().configuration.bytes).toBeLessThanOrEqual(maxBytes);
        }
        loader.load(context);
        expect(reads).toHaveBeenCalledTimes(3);
        loader.clear();
        expect(loader.stats()).toEqual({
            configuration: { entries: 0, bytes: 0 },
            transcripts: { entries: 0, bytes: 0 },
            cards: { entries: 0, bytes: 0 },
        });
        loader.load(context);
        expect(reads).toHaveBeenCalledTimes(4);
    });

    it.each(["entry count", "bytes"] as const)(
        "transcript eviction respects its %s bound and retains the most recently used chat",
        (bound) => {
            const h = open();
            for (const id of ["one", "two", "new"]) createChat(h, id, "x".repeat(1024));
            const measured = createDisplayScopeLoader(h.store, h.kinds);
            measured.load(loaderContext(h, "one"));
            const oneEntry = measured.stats().transcripts.bytes;
            const maxBytes = bound === "bytes" ? 2 * oneEntry : 64 * MiB;
            const loader = createDisplayScopeLoader(h.store, h.kinds, {
                transcripts: { maxEntries: bound === "entry count" ? 2 : 8, maxBytes },
            });
            const reads = vi.spyOn(h.store, "readChatSource");
            for (const id of ["one", "two", "one", "new", "one"]) loader.load(loaderContext(h, id));
            expect(reads.mock.calls.map(([, id]) => id)).toEqual(["one", "two", "new"]);
            expect(loader.stats().transcripts.entries).toBe(2);
            expect(loader.stats().transcripts.bytes).toBeLessThanOrEqual(maxBytes);
            loader.load(loaderContext(h, "two"));
            expect(reads.mock.calls.map(([, id]) => id)).toEqual(["one", "two", "new", "two"]);
            expect(loader.stats().transcripts.entries).toBe(2);
            expect(loader.stats().transcripts.bytes).toBeLessThanOrEqual(maxBytes);
        },
    );

    it("large transcripts are charged once across snapshots and remain pinned after cache eviction", async () => {
        const h = open();
        h.setHold(false);
        createChat(h, "large", "x".repeat(10 * MiB));
        const service = createTransformService(h.deps);
        try {
            const kept: TransformResponse[] = [];
            for (let i = 0; i < 4; i++) {
                const first = await service.transform(requestFor(h, `large${i}`, "large", "hooks"), signal());
                expect(first.results).toEqual([]);
                expect(first.pending).toHaveLength(1);
                expect(first.snapshotId).toEqual(expect.any(String));
                kept.push(first);
            }
            const charged = service.stats().retainedBytes;
            expect(service.stats()).toMatchObject({ snapshots: 4, pinnedEntries: 2 });
            expect(charged).toBeGreaterThan(10 * MiB);
            expect(charged).toBeLessThan(12 * MiB);
            for (let i = 0; i < 8; i++) {
                createChat(h, `other${i}`);
                await service.transform(requestFor(h, `other${i}`, `other${i}`), signal());
            }
            expect(service.stats().displayScope.transcripts.entries).toBe(8);
            expect(service.stats().displayScope.transcripts.bytes).toBeLessThan(MiB);
            expect(service.stats()).toMatchObject({ retainedBytes: charged, pinnedEntries: 2 });
            for (let i = 0; i < kept.length; i++) {
                expect((await service.resume(continueWith(kept[i]), signal())).results[0]).toMatchObject({ ok: true });
                if (i < kept.length - 1) {
                    expect(service.stats().pinnedEntries).toBe(2);
                    expect(service.stats().retainedBytes).toBeGreaterThan(10 * MiB);
                }
            }
            expectReleased(service);
        } finally {
            await service.close();
        }
    });

    it.each(["success", "target error", "abort"] as const)(
        "a claimed continuation holds its pins through %s and releases them when finished",
        async (ending) => {
            const h = open();
            const service = createTransformService(h.deps);
            try {
                const first = await service.transform(requestFor(h, "held", "k", "hooks"), signal());
                const charged = service.stats().retainedBytes;
                expect(charged).toBeGreaterThan(0);
                expect(service.stats().pinnedEntries).toBe(2);
                const controller = new AbortController();
                const second = settle(
                    service.resume(
                        {
                            ...continueWith(first),
                            texts:
                                ending === "target error" ? [{ id: "held", error: "plugin exploded" }] : first.pending!,
                        },
                        controller.signal,
                    ),
                );
                // Claiming removes the waiting snapshot synchronously, before the slot is granted.
                expect(service.stats()).toMatchObject({ snapshots: 0, retainedBytes: charged, pinnedEntries: 2 });
                if (ending !== "target error") {
                    await vi.advanceTimersByTimeAsync(0);
                    expect(h.held).toHaveLength(1);
                    expect(service.stats()).toMatchObject({
                        active: 1,
                        snapshots: 0,
                        retainedBytes: charged,
                        pinnedEntries: 2,
                    });
                    if (ending === "abort") controller.abort(new Error("tab left"));
                    h.held.shift()!.release();
                }
                const outcome = await second;
                if (ending === "abort") {
                    expect(outcome).toMatchObject({ ok: false, error: { message: "tab left" } });
                } else {
                    expect(outcome.ok).toBe(true);
                    if (outcome.ok)
                        expect(outcome.value.results[0]).toMatchObject(
                            ending === "target error"
                                ? { ok: false, error: "A plugin handler failed: plugin exploded" }
                                : { ok: true },
                        );
                }
                expectReleased(service);
            } finally {
                h.setHold(false);
                for (const held of h.held.splice(0)) held.release();
                await service.close();
            }
        },
    );

    it.each(["expiry", "replacement", "maintenance", "shutdown"] as const)(
        "waiting snapshot pins are released on %s",
        async (ending) => {
            const h = open();
            h.setHold(false);
            const reads = vi.spyOn(h.store, "readKinds");
            const service = createTransformService(h.deps);
            try {
                const first = await service.transform(requestFor(h, "old", "k", "hooks"), signal());
                expect(service.stats()).toMatchObject({ snapshots: 1, pinnedEntries: 2 });
                expect(service.stats().retainedBytes).toBeGreaterThan(0);
                if (ending === "expiry") {
                    await vi.advanceTimersByTimeAsync(30_000);
                } else if (ending === "replacement") {
                    const replacements: TransformResponse[] = [];
                    for (let i = 0; i < 4; i++) {
                        createChat(h, `replacement${i}`);
                        replacements.push(
                            await service.transform(
                                requestFor(h, `replacement${i}`, `replacement${i}`, "hooks"),
                                signal(),
                            ),
                        );
                    }
                    expect(service.stats()).toMatchObject({ snapshots: 4, pinnedEntries: 5 });
                    for (const replacement of replacements) await service.resume(continueWith(replacement), signal());
                } else if (ending === "maintenance") {
                    const reopen = service.pause("maintenance");
                    expect(service.stats().displayScope).toEqual({
                        configuration: { entries: 0, bytes: 0 },
                        transcripts: { entries: 0, bytes: 0 },
                        cards: { entries: 0, bytes: 0 },
                    });
                    reopen();
                } else {
                    await service.close();
                    expect(service.stats().displayScope).toEqual({
                        configuration: { entries: 0, bytes: 0 },
                        transcripts: { entries: 0, bytes: 0 },
                        cards: { entries: 0, bytes: 0 },
                    });
                }
                expectReleased(service);
                if (ending !== "shutdown")
                    await expect(service.resume(continueWith(first), signal())).rejects.toBeInstanceOf(
                        TransformSnapshotError,
                    );
                if (ending === "maintenance") {
                    await service.transform(requestFor(h, "after"), signal());
                    expect(reads).toHaveBeenCalledTimes(2);
                    expect(service.stats().displayScope.configuration.entries).toBe(1);
                }
            } finally {
                await service.close();
            }
        },
    );

    it.each(["queue full", "aborted while queued"] as const)(
        "a continuation releases its pins when %s",
        async (ending) => {
            const h = open();
            const service = createTransformService(h.deps);
            const work: ReturnType<typeof settle<TransformResponse>>[] = [];
            try {
                const first = await service.transform(requestFor(h, "pending", "k", "hooks"), signal());
                const charged = service.stats().retainedBytes;
                for (let i = 0; i < (ending === "queue full" ? 36 : 4); i++) {
                    work.push(settle(service.transform(requestFor(h, `busy${i}`), signal())));
                }
                await vi.advanceTimersByTimeAsync(0);
                expect(h.held).toHaveLength(4);
                const controller = new AbortController();
                const second = service.resume(continueWith(first), controller.signal);
                if (ending === "aborted while queued") {
                    expect(service.stats()).toMatchObject({
                        snapshots: 0,
                        queued: 1,
                        retainedBytes: charged,
                        pinnedEntries: 2,
                    });
                    controller.abort(new Error("queued tab left"));
                }
                await expect(second).rejects.toThrow(
                    ending === "queue full" ? "Too many renders are waiting" : "queued tab left",
                );
                expectReleased(service);
            } finally {
                h.setHold(false);
                for (const held of h.held.splice(0)) held.release();
                await Promise.all(work);
                await service.close();
            }
        },
    );

    it("the global budget replaces this client's oldest waiter before other clients and refuses a target when a continuation holds the space", async () => {
        const h = open();
        // One 21-Mi-character string is 63 MiB in UTF-8: shared data leaves less than 1 MiB
        // for projections. A 512 KiB character lets one larger projection fit, but not two.
        createChat(h, "large", "界".repeat(21 * MiB));
        const service = createTransformService(h.deps);
        let running: ReturnType<typeof settle<TransformResponse>> | undefined;
        try {
            const olderOther = await service.transform(
                { ...requestFor(h, "other", "large", "hooks"), clientId: "other" },
                signal(),
            );
            const characters = h.kinds.get("characters")!;
            const character = h.store.get(characters, "a")!;
            h.store.put(
                characters,
                "a",
                { ...(character.data as object), desc: "d".repeat(512 * 1024) },
                character.revision,
            );
            const olderOwn = await service.transform(requestFor(h, "own", "large", "hooks"), signal());
            expect(olderOther.pending).toHaveLength(1);
            expect(olderOwn.pending).toHaveLength(1);
            expect(service.stats()).toMatchObject({ snapshots: 2, pinnedEntries: 2 });
            const newer = await service.transform(requestFor(h, "new", "large", "hooks"), signal());
            expect(newer.results).toEqual([]);
            expect(newer.pending).toHaveLength(1);
            expect(service.stats()).toMatchObject({ snapshots: 2, pinnedEntries: 2 });
            expect(service.stats().retainedBytes).toBeGreaterThan(63 * MiB);
            expect(service.stats().retainedBytes).toBeLessThan(64 * MiB);
            await expect(service.resume(continueWith(olderOwn), signal())).rejects.toBeInstanceOf(
                TransformSnapshotError,
            );
            // The older other-client snapshot survived; a plugin failure consumes it without a held worker.
            expect(
                (
                    await service.resume(
                        { ...continueWith(olderOther, "other"), texts: [{ id: "other", error: "finished" }] },
                        signal(),
                    )
                ).results,
            ).toEqual([{ id: "other", ok: false, error: "A plugin handler failed: finished" }]);
            const outsider = await service.transform(
                { ...requestFor(h, "outsider", "large", "hooks"), clientId: "outsider" },
                signal(),
            );
            expect(outsider.results).toEqual([]);
            expect(outsider.pending).toHaveLength(1);
            expect(service.stats().snapshots).toBe(1);
            await expect(service.resume(continueWith(newer), signal())).rejects.toBeInstanceOf(TransformSnapshotError);
            running = settle(service.resume(continueWith(outsider, "outsider"), signal()));
            await vi.advanceTimersByTimeAsync(0);
            expect(h.held).toHaveLength(1);
            expect(service.stats()).toMatchObject({ snapshots: 0, pinnedEntries: 2 });
            const charged = service.stats().retainedBytes;
            const refused = await service.transform(requestFor(h, "refused", "large", "hooks"), signal());
            expect(refused.snapshotId).toBeUndefined();
            expect(refused.pending).toBeUndefined();
            expect(refused.results).toEqual([
                { id: "refused", ok: false, error: "The render's texts are over the limit of one request" },
            ]);
            expect(service.stats()).toMatchObject({ snapshots: 0, retainedBytes: charged, pinnedEntries: 2 });
            h.held.shift()!.release();
            expect(await running).toMatchObject({ ok: true, value: { results: [{ ok: true }] } });
            expectReleased(service);
        } finally {
            for (const held of h.held.splice(0)) held.release();
            await running;
            await service.close();
        }
    });

    it("Lua, trigger locals and nested CBS writes stay in each target overlay across requests and a continuation", async () => {
        const h = open();
        const chars = h.kinds.get("characters")!;
        const original = h.store.get(chars, "a")!;
        const effect = (type: string, fields: Record<string, unknown>) => ({ type, indent: 0, ...fields });
        h.store.put(
            chars,
            "a",
            {
                ...(original.data as object),
                customscript: [],
                triggerscript: [
                    {
                        comment: "lua",
                        type: "start",
                        conditions: [],
                        effect: [
                            {
                                type: "triggerlua",
                                code: `
                    listenEdit("editDisplay", function(id, data, meta)
                        local before = getChatVar(id, "v") .. "/" .. getChatVar(id, "nested")
                        setChatVar(id, "v", tostring(meta.index))
                        return before .. ">" .. data
                    end)`,
                            },
                        ],
                    },
                    {
                        comment: "display",
                        type: "display",
                        conditions: [],
                        effect: [
                            effect("v2GetDisplayState", { outputVar: "d" }),
                            effect("v2SetVar", { var: "localOnly", operator: "=", value: "9", valueType: "value" }),
                            effect("v2ConcatString", {
                                source1: "d",
                                source1Type: "var",
                                source2: "localOnly",
                                source2Type: "var",
                                outputVar: "out",
                            }),
                            effect("v2SetDisplayState", { value: "out", valueType: "var" }),
                        ],
                    },
                ],
            },
            original.revision,
        );
        const personas = h.kinds.get("personas")!;
        const persona = h.store.get(personas, "main")!;
        h.store.put(
            personas,
            "main",
            (persona.data as object[]).map((value) => ({
                ...value,
                personaPrompt: "{{settempvar::nested::local}}{{tempvar::nested}}",
            })),
            persona.revision,
        );
        h.store.applyChanges({
            chats: [
                {
                    characterId: "a",
                    chatId: "k",
                    baseRevision: h.store.chatRevision("a", "k"),
                    ops: [
                        {
                            op: "meta",
                            set: { scriptstate: { $v: "stored", $nested: "stored-nested", $tv: "stored-tv" } },
                        },
                    ],
                },
            ],
        });

        // Capture the actual objects returned to the loader, before any projection or target can write.
        const raw: { value: unknown; before: unknown }[] = [];
        const readKinds = h.store.readKinds.bind(h.store);
        const readCards = h.store.readRefs.bind(h.store);
        const cards = vi.spyOn(h.store, "readRefs").mockImplementation((...args) => {
            const result = readCards(...args);
            raw.push({ value: result, before: structuredClone(result) });
            return result;
        });
        const readChatSource = h.store.readChatSource.bind(h.store);
        const configuration = vi.spyOn(h.store, "readKinds").mockImplementation((...args) => {
            const result = readKinds(...args);
            raw.push({ value: result, before: structuredClone(result) });
            return result;
        });
        const transcript = vi.spyOn(h.store, "readChatSource").mockImplementation((...args) => {
            const result = readChatSource(...args);
            raw.push({ value: result, before: structuredClone(result) });
            return result;
        });
        // Freeze the main-thread deadlines; the worker's injectable CPU and synchronous host
        // allowances exceed the test's hang guard, so this checks writes, never execution speed.
        const allowance = 2 ** 40;
        const pool = createScriptWorkerPool({
            rootDir: path.resolve(import.meta.dirname, "../../.."),
            size: 1,
            maxSize: 1,
            luaCpuMs: allowance,
            prepareCpuMs: allowance,
            regexScriptsCpuMs: allowance,
            luaBudgetMs: allowance,
            syncHostTimeoutMs: allowance,
        });
        const service = createTransformService({ ...h.deps, scriptWorkers: pool });
        const source = "{{getvar::v}}|{{getvar::nested}}|{{persona}}|{{tempvar::nested}}|{{getvar::tv}}";
        const request = (ids: number[], handlers?: string) =>
            h.request("unused", {
                mode: "editdisplay",
                handlers,
                targets: ids.map((index) => ({
                    id: String(index),
                    sourceId: "a",
                    kind: "text",
                    chatIndex: index,
                    source,
                    noCache: true,
                })),
            });
        const expected = (ids: number[]) =>
            ids.map((index) =>
                expect.objectContaining({
                    id: String(index),
                    ok: true,
                    cached: false,
                    text: `stored/stored-nested>${index}|stored-nested|local||stored-tv9`,
                }),
            );
        try {
            await warmScriptWorkers(pool);
            for (const ids of [
                [1, 2, 3],
                [3, 2, 1],
            ]) {
                expect((await service.transform(request(ids), signal())).results).toEqual(expected(ids));
                for (const entry of raw) expect(entry.value).toEqual(entry.before);
            }
            const first = await service.transform(request([1, 2], "hooks"), signal());
            expect(first.pending).toEqual(
                [1, 2].map((index) => ({ id: String(index), text: `stored/stored-nested>${source}9` })),
            );
            for (const entry of raw) expect(entry.value).toEqual(entry.before);
            expect((await service.resume(continueWith(first), signal())).results).toEqual(expected([1, 2]));
            for (const entry of raw) expect(entry.value).toEqual(entry.before);
            const later = h.request("later", {
                targets: [
                    {
                        id: "later",
                        sourceId: "a",
                        kind: "text",
                        chatIndex: -1,
                        source: "{{getvar::v}}/{{getvar::nested}}/{{getvar::tv}}",
                        noCache: true,
                    },
                ],
            });
            expect((await service.transform(later, signal())).results).toMatchObject([
                { ok: true, cached: false, text: "stored/stored-nested/stored-tv" },
            ]);
            expect(configuration).toHaveBeenCalledTimes(1);
            expect(transcript).toHaveBeenCalledTimes(1);
            expect(cards).toHaveBeenCalledTimes(1);
            for (const entry of raw) expect(entry.value).toEqual(entry.before);
            expectReleased(service);
        } finally {
            await service.close();
            await pool.dispose();
        }
    });
});

describe("guarded display reads", () => {
    let h: Harness;
    let service: ReturnType<typeof createTransformService>;
    let pool: ReturnType<typeof createScriptWorkerPool>;
    const signal = () => new AbortController().signal;
    const lua = (body: string) => [
        {
            comment: "reader",
            type: "start",
            conditions: [],
            effect: [{ type: "triggerlua", code: `listenEdit("editDisplay", function(id, data) ${body} end)` }],
        },
    ];
    const patch = (...ops: ChatOp[]) =>
        h.store.applyChanges({
            chats: [
                {
                    characterId: "a",
                    chatId: "k",
                    baseRevision: h.store.chatRevision("a", "k"),
                    ops,
                },
            ],
        });
    const append = () =>
        patch({ op: "append", anchor: { end: true }, messages: [{ role: "char", chatId: "m3", data: "latest" }] });
    const setup = async (source: string, fields: Record<string, unknown> = {}) => {
        h = open();
        const kind = h.kinds.get("characters")!;
        const record = h.store.get(kind, "a")!;
        h.store.put(
            kind,
            "a",
            { ...(record.data as object), customscript: [], triggerscript: [], ...fields },
            record.revision,
        );
        patch(
            { op: "meta", set: { scriptstate: { $x: "old", $unread: "old" } } },
            {
                op: "append",
                anchor: { end: true },
                messages: [
                    { role: "char", chatId: "m1", data: "prior" },
                    { role: "char", chatId: "m2", data: "body" },
                ],
            },
        );
        // Real reader bindings, with CPU/host allowances above the test hang guard.
        const allowance = 2 ** 40;
        pool = createScriptWorkerPool({
            rootDir: path.resolve(import.meta.dirname, "../../.."),
            size: 1,
            maxSize: 1,
            luaCpuMs: allowance,
            prepareCpuMs: allowance,
            regexScriptsCpuMs: allowance,
            luaBudgetMs: allowance,
            syncHostTimeoutMs: allowance,
        });
        await warmScriptWorkers(pool);
        service = createTransformService({ ...h.deps, scriptWorkers: pool });
        return h.request("row", {
            mode: "editdisplay",
            targets: [
                {
                    id: "row",
                    kind: "message",
                    messageId: "m2",
                    sourceId: "a",
                    chatIndex: 1,
                    source,
                },
            ],
        });
    };
    const result = (response: TransformResponse, text: string, cached: boolean) => {
        expect(response.results).toMatchObject([{ id: "row", ok: true, text, cached }]);
        const row = response.results[0];
        if (!row.ok) throw new Error(row.error);
        return row.key;
    };
    afterEach(async () => {
        await service?.close();
        await pool?.dispose();
    });

    it.each([
        {
            reader: "Lua getChatLength",
            source: "body",
            fields: { triggerscript: lua("return tostring(getChatLength(id))") },
            before: "2",
            after: "3",
        },
        { reader: "CBS lastmessage", source: "{{lastmessage}}", fields: {}, before: "body", after: "latest" },
        {
            reader: "regex repeat_back",
            source: "body",
            fields: {
                customscript: [{ comment: "", in: "prior", out: "@@repeat_back", type: "editdisplay", flag: "g" }],
            },
            before: "bodyprior",
            after: "bodyprior",
        },
        { reader: "CBS random", source: "{{random::fixed}}", fields: {}, before: "fixed", after: "fixed" },
    ])("$reader reuses within a revision and recomputes after an append", async ({ source, fields, before, after }) => {
        const request = await setup(source, fields);
        const key = result(await service.transform(request, signal()), before, false);
        expect(result(await service.transform(request, signal()), before, true)).toBe(key);
        append();
        const next = result(await service.transform(request, signal()), after, false);
        expect(next).not.toBe(key);
        expect(result(await service.transform(request, signal()), after, true)).toBe(next);
    });

    it.each(["CBS chat", "native trigger", "chat global", "global record"] as const)(
        "%s guards only the variable key it reads",
        async (reader) => {
            const native = reader === "native trigger";
            const global = reader === "global record";
            const chatGlobal = reader === "chat global";
            const fields = native
                ? {
                      triggerscript: [
                          {
                              comment: "display",
                              type: "display",
                              conditions: [],
                              effect: [{ type: "v2SetDisplayState", indent: 0, value: "x", valueType: "var" }],
                          },
                      ],
                  }
                : {};
            const request = await setup(
                native ? "body" : global || chatGlobal ? "{{getglobalvar::x}}" : "{{getvar::x}}",
                fields,
            );
            const write = (x: string, unread: string) => {
                if (global) {
                    const kind = h.kinds.get("globalChatVariables")!;
                    h.store.put(kind, "main", { x, unread }, h.store.revisionOf(kind, "main"));
                } else {
                    patch({
                        op: "meta",
                        set: chatGlobal
                            ? { GLGlobalVariables: { x, unread } }
                            : { scriptstate: { $x: x, $unread: unread } },
                    });
                }
            };
            write("old", "old");
            const key = result(await service.transform(request, signal()), "old", false);
            write("old", "changed");
            expect(result(await service.transform(request, signal()), "old", true)).toBe(key);
            write("new", "changed");
            const next = result(await service.transform(request, signal()), "new", false);
            expect(next).not.toBe(key);
            expect(result(await service.transform(request, signal()), "new", true)).toBe(next);
        },
    );

    it("keeps Lua head reads and handler-returned CBS reads in the same guard", async () => {
        const request = await setup("body", { triggerscript: lua('return getChatVar(id, "x") .. ":" .. data') });
        request.handlers = "editdisplay:plugin";
        const client = { viewport: { width: 800, height: 600 }, browserLanguage: "en" };
        request.client = client;
        const finish = async (head: string, text: string) => {
            const pending = await service.transform(request, signal());
            expect(pending.pending).toEqual([{ id: "row", text: head }]);
            return result(
                await service.resume(
                    {
                        clientId: "tab",
                        snapshotId: pending.snapshotId!,
                        texts: [{ id: "row", text: head + "/{{screenwidth}}" }],
                    },
                    signal(),
                ),
                text,
                false,
            );
        };
        const first = await finish("old:body", "old:body/800");
        append();
        expect(result(await service.transform(request, signal()), "old:body/800", true)).toBe(first);
        patch({ op: "meta", set: { scriptstate: { $x: "new" } } });
        const changed = await finish("new:body", "new:body/800");
        expect(changed).not.toBe(first);
        client.viewport = { width: 320, height: 600 };
        const narrow = await finish("new:body", "new:body/320");
        expect(narrow).not.toBe(changed);
        expect(result(await service.transform(request, signal()), "new:body/320", true)).toBe(narrow);
    });

    it("guards Lua write-then-read against the loaded value, not its overlay", async () => {
        const request = await setup("body", {
            triggerscript: lua(`
            local changed = setChatVarChanged(id, "x", "new")
            return tostring(changed == true) .. ":" .. getChatVar(id, "x")
        `),
        });
        const key = result(await service.transform(request, signal()), "true:new", false);
        expect(result(await service.transform(request, signal()), "true:new", true)).toBe(key);
        patch({ op: "meta", set: { scriptstate: { $x: "new", $unread: "old" } } });
        const next = result(await service.transform(request, signal()), "false:new", false);
        expect(next).not.toBe(key);
        expect(result(await service.transform(request, signal()), "false:new", true)).toBe(next);
    });

    it("retains four viewport variants and Re-render invalidates every variant", async () => {
        const request = await setup("{{screenwidth}}");
        const run = (width: number) =>
            service.transform(
                {
                    ...request,
                    clientId: `tab-${width}`,
                    client: { viewport: { width, height: 600 }, browserLanguage: "en" },
                },
                signal(),
            );
        const keys = new Map<number, string>();
        for (const width of [320, 640, 960, 1280]) keys.set(width, result(await run(width), String(width), false));
        for (const [width, key] of keys) expect(result(await run(width), String(width), true)).toBe(key);
        result(await run(1600), "1600", false);
        expect(service.stats().cached).toBe(4);
        request.targets[0].noCache = true;
        result(await run(640), "640", false);
        delete request.targets[0].noCache;
        for (const width of [960, 1280, 1600]) result(await run(width), String(width), false);
        expect(result(await run(640), "640", true)).toBe(keys.get(640));
    });

    it("memoizes global values by record revision on the transcript-free cached path", async () => {
        const request = await setup("{{getglobalvar::x}}");
        const kind = h.kinds.get("globalChatVariables")!;
        const write = (unread: string) =>
            h.store.put(kind, "main", { x: "old", unread }, h.store.revisionOf(kind, "main"));
        write("old");
        const key = result(await service.transform(request, signal()), "old", false);
        result(await service.transform(request, signal()), "old", true);
        const transcript = vi.spyOn(h.store, "readChatSource");
        const reads = vi.spyOn(h.store, "get");
        const globalReads = () =>
            reads.mock.calls.filter(([resource]) => resource.name === "globalChatVariables").length;
        for (let i = 0; i < 2; i++) expect(result(await service.transform(request, signal()), "old", true)).toBe(key);
        expect(globalReads()).toBe(0);
        write("changed");
        reads.mockClear();
        for (let i = 0; i < 2; i++) expect(result(await service.transform(request, signal()), "old", true)).toBe(key);
        expect(globalReads()).toBe(1);
        expect(transcript).not.toHaveBeenCalled();
    });
});
