import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import WebSocket from "ws";
import { onTestFinished, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { GenerationEvent } from "../../../shared/jobs.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { createSnapshotManager } from "../data/snapshots.ts";
import { createGenerationJobs, type RunningJob } from "../jobs/generationJobs.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import { allowListenerOrigin } from "./testSupport.ts";

/** A parked command over an isolated in-memory chat. Observe the real registry socket in wire order. */
export async function setupMetadataJob() {
    // Include single-message SELECTs too: a metadata patch must read no transcript rows.
    let messageReads = 0;
    const prepare = DatabaseSync.prototype.prepare;
    const tracked = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql) {
        const statement = prepare.call(this, sql);
        if (/SELECT\b.*\bdata\b.*\bFROM messages\b/i.test(sql)) {
            const all = statement.all;
            const get = statement.get;
            statement.all = function (...args) {
                messageReads++;
                return Reflect.apply(all, this, args);
            };
            statement.get = function (...args) {
                messageReads++;
                return Reflect.apply(get, this, args);
            };
        }
        return statement;
    });
    onTestFinished(() => {
        tracked.mockRestore();
    });
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-meta-events-"));
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const lock = createGenerationLock();
    const store = createResourceStore({ file: ":memory:", kinds, guard: lock });
    const snapshots = createSnapshotManager({ store, dir });
    let start!: (job: RunningJob) => void;
    const started = new Promise<RunningJob>((resolve) => {
        start = resolve;
    });
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
        finish = resolve;
    });
    const jobs = createGenerationJobs({
        store,
        kinds,
        lock,
        snapshots,
        gate: snapshots.gate,
        authorize: async () => true,
        runner: async (job) => {
            start(job);
            await finished;
        },
    });
    const server = http.createServer();
    server.on("upgrade", (req, socket, head) => {
        jobs.handleUpgrade(req, socket, head);
    });
    const sockets: WebSocket[] = [];
    onTestFinished(async () => {
        for (const socket of sockets) socket.terminate();
        finish();
        jobs.beginShutdown();
        await jobs.drain();
        jobs.dispose();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await snapshots.stop();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    });
    const first = (name: string) => (store.get(kinds.get(name)!, "main")!.data as { id: string }[])[0].id;
    const bound = { presetId: first("presets"), modelPresetId: first("modelPresets"), personaId: first("personas") };
    const group = (ops: ChatOp[], baseRevision = store.chatRevision("c", "k")) => ({
        characterId: "c",
        chatId: "k",
        baseRevision,
        ops,
    });
    store.applyChanges({
        ops: [{ kind: kinds.get("characters")!, id: "c", baseRevision: null, data: { chaId: "c", name: "Owner" } }],
        chats: [
            group([
                {
                    op: "create",
                    chat: {
                        id: "k",
                        name: "K",
                        note: "",
                        localLore: [],
                        modelPresetId: bound.modelPresetId,
                        promptPresetId: bound.presetId,
                        bindedPersona: bound.personaId,
                        message: [
                            { role: "user", chatId: "u", data: "hello" },
                            { role: "char", chatId: "r", data: "reply" },
                        ],
                    },
                },
            ]),
        ],
    });
    const admitted = store.chatRevision("c", "k")!;
    const created = jobs.create(
        {
            kind: "command",
            clientId: "tab",
            command: { type: "button", data: "" },
            context: { characterId: "c", chatId: "k", ...bound, input: "", chatRevision: admitted },
        },
        store.epoch(),
    );
    if (!created.ok) throw new Error(JSON.stringify(created));
    const job = await started;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    allowListenerOrigin(server);
    const port = (server.address() as { port: number }).port;
    const openOwner = () => {
        const events: GenerationEvent[] = [];
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/generations/${created.jobId}/ws?clientId=tab`);
        sockets.push(ws);
        ws.on("message", (data) => {
            const event = JSON.parse(String(data)) as GenerationEvent;
            if (event.type !== "ping") events.push(event);
        });
        return { ws, events };
    };
    return { job, store, kinds, lock, dir, group, admitted, openOwner, reads: () => messageReads };
}
