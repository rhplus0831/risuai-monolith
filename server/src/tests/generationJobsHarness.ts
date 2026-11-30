import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, vi } from "vitest";
import { WebSocket as WsClient } from "ws";
import type { ChatOp } from "../../../shared/chats.ts";
import type { GenerationEvent } from "../../../shared/jobs.ts";
import { createGenerationReceipts } from "../data/generationReceipts.ts";
import { createChannelHub } from "../jobs/channel.ts";
import { type ChangeFeedEvent, createChangeFeed } from "../data/changeFeed.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore, type ResourceStore } from "../data/resourceStore.ts";
import { createSnapshotManager, type SnapshotManager } from "../data/snapshots.ts";
import { createGenerationJobs, type GenerationRunner, type RunningJob } from "../jobs/generationJobs.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import { allowListenerOrigin, waitFor } from "./testSupport.ts";

// Shared generation job registry setup and cleanup, with a fake runner per test.

/** A promise with its settle functions (`Promise.withResolvers` is newer than the server's `lib`). */
export function withResolvers<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

export const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
export const characters = kinds.get("characters")!;
export const m = (id: string, data = "", role: "user" | "char" = "user") => ({ role, data, chatId: id });
export const ref = { characterId: "c", chatId: "k" };
export const group = (baseRevision: string | null, ops: ChatOp[], chatId = "k") => ({
    characterId: "c",
    chatId,
    baseRevision,
    ops,
});
export const begin = (id: string, generationId: string): ChatOp => ({ op: "begin", id, generationId });
/** Resolves when the job's signal aborts (at once if it already did: a runner may start after a DELETE). */
export const aborted = (job: RunningJob) =>
    new Promise<void>((resolve) => {
        if (job.signal.aborted) {
            resolve();
        } else {
            job.signal.addEventListener("abort", () => resolve());
        }
    });
export const checkpoint = (id: string, generationId: string, seq: number, text: string, final = false): ChatOp => ({
    op: "setText",
    id,
    text,
    generation: { id: generationId, seq, final },
});

export const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    vi.useRealTimers();
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

/**
 * `feed`: build the store with the change feed and record what it publishes (`events`). `failCommitted`:
 * while `current`, the store the jobs write through throws from a write's `committed` hook after the
 * job's own bookkeeping ran (a `CommittedWriteError`).
 */
export function setup(
    options: {
        feed?: boolean;
        failCommitted?: { current: boolean };
        now?: () => number;
        publishGeneration?: Parameters<typeof createGenerationJobs>[0]["publishGeneration"];
        receipts?: boolean;
        clientName?: (clientId: string) => string | undefined;
        onJobEnded?: Parameters<typeof createGenerationJobs>[0]["onJobEnded"];
    } = {},
) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-generation-jobs-"));
    const lock = createGenerationLock();
    const feed = options.feed ? createChangeFeed() : undefined;
    const events: ChangeFeedEvent[] = [];
    feed?.subscribe((event) => events.push(event));
    const store: ResourceStore = createResourceStore({
        file: path.join(dir, "data", "resources.sqlite"),
        kinds,
        guard: lock,
        feed,
    });
    const failing = options.failCommitted;
    const jobStore: ResourceStore = failing
        ? Object.assign(Object.create(store) as ResourceStore, {
              applyChanges: ((batch, writeOptions) =>
                  store.applyChanges(batch, {
                      ...writeOptions,
                      committed:
                          writeOptions?.committed &&
                          ((applied, written) => {
                              const lists = writeOptions.committed!(applied, written);
                              if (failing.current) {
                                  throw new Error("bookkeeping failed");
                              }
                              return lists;
                          }),
                  })) satisfies ResourceStore["applyChanges"],
          })
        : store;
    const snapshots: SnapshotManager = createSnapshotManager({ store, dir: path.join(dir, "backups") });
    const handoffs: unknown[] = [];
    const receipts = options.receipts
        ? createGenerationReceipts({ file: path.join(dir, "receipts.sqlite"), epoch: store.epoch(), now: options.now })
        : undefined;
    let runner: GenerationRunner = async () => {};
    const jobs = createGenerationJobs({
        store: jobStore,
        kinds,
        gate: snapshots.gate,
        snapshots,
        lock,
        authorize: async () => true,
        runner: (job) => runner(job),
        now: options.now,
        hub: createChannelHub({ now: options.now }),
        receipts,
        publishHandoff: (event) => handoffs.push(event),
        publishGeneration: options.publishGeneration,
        clientName: options.clientName,
        onJobEnded: options.onJobEnded,
    });
    cleanups.push(async () => {
        jobs.beginShutdown();
        await jobs.drain();
        jobs.dispose();
        await snapshots.stop();
        receipts?.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    });
    // The chats' binding: the default records' ids, which every job names.
    const firstId = (name: string) => (store.get(kinds.get(name)!, "main")!.data as { id: string }[])[0].id;
    const bound = {
        presetId: firstId("presets"),
        modelPresetId: firstId("modelPresets"),
        personaId: firstId("personas"),
    };
    const binding = {
        modelPresetId: bound.modelPresetId,
        promptPresetId: bound.presetId,
        bindedPersona: bound.personaId,
    };
    store.applyChanges({
        ops: [{ kind: characters, id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
        chats: [
            group(null, [
                { op: "create", chat: { name: "K", ...binding, message: [m("u", "hi"), m("r", "", "char")] } as never },
            ]),
            group(null, [{ op: "create", chat: { name: "J", ...binding, message: [m("x", "X")] } as never }], "j"),
            // No binding: cannot be sent.
            group(null, [{ op: "create", chat: { name: "Loose", message: [m("y", "Y")] } as never }], "loose"),
        ],
    });
    const revision = () => store.chatRevision("c", "k")!;
    const text = (id: string) =>
        store
            .readRefs([], { chats: [{ characterId: "c", id: "k" }] })
            .chats[0].data!.message.find((entry) => entry.chatId === id)!.data;
    const context = (input = "") => ({
        characterId: "c",
        chatId: "k",
        ...bound,
        mode: "normal",
        input,
        chatRevision: revision(),
    });
    /** Creates a job for chat k owned by `tab` and returns its id (the create must succeed). */
    const create = (input = "", kind: "send" | "command" = "send") => {
        // A command job carries what it runs; the body is a union by kind, so each branch names its
        // kind.
        const result = jobs.create(
            kind === "command"
                ? { kind, context: context(input), clientId: "tab", command: { type: "button", data: "" } }
                : { kind, context: context(input), clientId: "tab" },
            store.epoch(),
        );
        if (!result.ok) {
            throw new Error(`create: ${result.status} ${JSON.stringify(result.body)}`);
        }
        return result.jobId;
    };
    /** Installs the runner and resolves (or rejects) with what it returned once the runner settled. */
    const run = <T>(fn: (job: RunningJob) => Promise<T>) => {
        let settle!: { resolve: (value: T) => void; reject: (error: unknown) => void };
        const outcome = new Promise<T>((resolve, reject) => {
            settle = { resolve, reject };
        });
        runner = async (job) => {
            try {
                settle.resolve(await fn(job));
            } catch (error) {
                settle.reject(error);
                throw error;
            }
        };
        return outcome;
    };
    const ended = (jobId: string) => waitFor(() => jobs.status(jobId, "tab")?.state === "ended");
    const owner = (messageId: string) => lock.ownerOf({ ...ref, messageId })?.generationId ?? null;
    /** Follows the registry's owner stream; a ping fences the snapshot and any preceding emits. */
    const follow = async (jobId: string, clientId = "tab", query = "") => {
        const listener = createServer();
        listener.on("upgrade", (req, socket, head) => jobs.handleUpgrade(req, socket, head));
        await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
        allowListenerOrigin(listener);
        cleanups.push(() => new Promise<void>((resolve) => listener.close(() => resolve())));
        const { port } = listener.address() as { port: number };
        const ws = new WsClient(`ws://127.0.0.1:${port}/api/generations/${jobId}/ws?clientId=${clientId}${query}`);
        const events: GenerationEvent[] = [];
        const frames: string[] = [];
        const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));
        const waiters = new Set<() => void>();
        ws.on("message", (data) => {
            const frame = String(data);
            const event = JSON.parse(frame) as GenerationEvent;
            if (event.type !== "ping") {
                events.push(event);
                frames.push(frame);
            }
            for (const notify of waiters) notify();
        });
        cleanups.push(async () => {
            ws.close();
            await closed;
        });
        await new Promise<void>((resolve, reject) => {
            ws.once("open", resolve);
            ws.once("error", reject);
        });
        const fence = () =>
            new Promise<void>((resolve, reject) => {
                const onClose = () => reject(new Error("fence: the socket closed before the pong"));
                ws.once("close", onClose);
                ws.once("pong", () => {
                    ws.off("close", onClose);
                    resolve();
                });
                ws.ping();
            });
        const until = async (predicate: (events: GenerationEvent[]) => boolean) => {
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
        return {
            events,
            frames,
            fence,
            ws,
            until,
            closed,
            close: async () => {
                ws.close();
                await closed;
            },
        };
    };
    return {
        dir,
        handoffs,
        receipts,
        lock,
        store,
        snapshots,
        jobs,
        revision,
        text,
        context,
        create,
        run,
        ended,
        owner,
        bound,
        events,
        follow,
    };
}
