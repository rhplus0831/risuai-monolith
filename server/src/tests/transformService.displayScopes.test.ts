// @vitest-environment node
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TransformRequest, TransformResponse } from "../../../shared/transform.ts";
import { createDisplayScopeLoader } from "../prompt/displayScope.ts";
import { createTransformService, TransformSnapshotError } from "../prompt/transform.ts";
import { createScriptWorkerPool } from "../scripts/workerPool.ts";
import { harness, type Harness } from "./transformServiceHarness.ts";
import { warmScriptWorkers } from "./warmScriptWorkers.ts";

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
        const configuration = vi.spyOn(h.store, "readKinds");
        const transcript = vi.spyOn(h.store, "readChatSource");
        const service = createTransformService(h.deps);
        try {
            for (let messages = 1; messages <= 8; messages++) {
                h.store.put(statics, "main", { messages, imports: 0 }, h.store.get(statics, "main")!.revision);
                const response = await service.transform(h.request(`batch${messages}`), signal());
                expect(response.results).toMatchObject([{ ok: true, text: `Xbatch${messages}!`, cached: false }]);
            }
            expect(h.counts.regex).toBe(8);
            expect(configuration).toHaveBeenCalledTimes(1);
            expect(transcript).toHaveBeenCalledTimes(1);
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
