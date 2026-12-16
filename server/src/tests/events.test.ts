// @vitest-environment node
import { webcrypto } from "node:crypto";
import { EventEmitter } from "node:events";
import http from "node:http";
import { Duplex } from "node:stream";
import { serve } from "@hono/node-server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket as WsClient, WebSocketServer } from "ws";
import type {
    EventFeedFrame,
    GenerationProgressEntry,
    MemoryTaskEntry,
    TranslationProgressEntry,
} from "../../../shared/events.ts";
import { revisionDigest, type ResourceRevisionListing } from "../../../shared/resources.ts";
import { DEFAULT_RESOURCE_KINDS, type ResourceKind } from "../data/kinds.ts";
import { createChangeFeed, type ChangeFeedEvent } from "../data/changeFeed.ts";
import { createEventSockets } from "../routes/events.ts";
import {
    allowListenerOrigin,
    createSigner,
    createTestServer,
    json,
    waitFor,
    type TestServerOptions,
} from "./testSupport.ts";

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

// The live-update socket (`/api/events/ws`, `server/src/routes/events.ts`) on a real listening
// server: JWT-only authentication, `hello` with the epoch and the memory task snapshot, every
// committed change delivered to every socket, close (1001) on shutdown and refusal afterwards, the
// heartbeat, and the revision listing route the client reconciles against after every `hello`; and
// the module alone: frames published while another is being sent keep their order on every socket,
// a failing snapshot closes the socket (1011) instead of sending a partial `hello`. The publisher is
// in `changeFeed.test.ts`; the frames of a real memory task are in `memoryTasks.wiring.test.ts`.

type Client = {
    frames: EventFeedFrame[];
    /** "open", or the HTTP status that refused the upgrade (0: no response). */
    opened: Promise<"open" | number>;
    closed: Promise<number>;
    ws: WsClient;
};

function createClient(url: string, headers: Record<string, string> = {}): Client {
    const ws = new WsClient(url, { headers });
    const frames: EventFeedFrame[] = [];
    let settleOpen!: (value: "open" | number) => void;
    const opened = new Promise<"open" | number>((resolve) => (settleOpen = resolve));
    const closed = new Promise<number>((resolve) => {
        ws.on("close", (code) => {
            settleOpen(0);
            resolve(code);
        });
    });
    ws.on("open", () => settleOpen("open"));
    ws.on("unexpected-response", (_request, response) => {
        settleOpen(response.statusCode ?? 0);
        ws.terminate();
    });
    ws.on("error", () => {});
    ws.on("message", (data) => frames.push(JSON.parse(String(data)) as EventFeedFrame));
    return { frames, opened, closed, ws };
}

/** Wait for wire evidence without polling or a real production deadline. */
function frameAt(client: Client, index: number): Promise<EventFeedFrame> {
    if (client.frames[index]) return Promise.resolve(client.frames[index]);
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            client.ws.off("message", message);
            client.ws.off("close", closed);
        };
        const message = () => {
            if (client.frames[index]) {
                cleanup();
                resolve(client.frames[index]);
            }
        };
        const closed = () => {
            cleanup();
            reject(new Error("Socket closed before the expected frame"));
        };
        client.ws.on("message", message);
        client.ws.on("close", closed);
    });
}

/** Shutdown sends one close per remaining socket, including any the server failed to drop. */
function expectShutdownCloses(sockets: ReturnType<typeof createEventSockets>, count: number) {
    const close = vi.spyOn(WsClient.prototype, "close");
    try {
        sockets.close();
        expect(close).toHaveBeenCalledTimes(count);
    } finally {
        close.mockRestore();
    }
}

/** A pong follows all change frames queued by the completed writes, including zero on rollback. */
async function delivered(client: Client) {
    const pong = new Promise<void>((resolve) => client.ws.once("pong", () => resolve()));
    client.ws.ping();
    await pong;
}

const noteKind: ResourceKind = { name: "notes", schemaVersion: 1, normalize: (value) => value };
const digestKinds = [...DEFAULT_RESOURCE_KINDS, noteKind];
const admissionBytes = 4 * 1024 * 1024;

describe("the live-update socket on the server", () => {
    let server: ReturnType<typeof createTestServer>;
    let node: http.Server | undefined;
    let base = "";
    let wsBase = "";
    let signer: Awaited<ReturnType<typeof createSigner>>;
    const clients: Client[] = [];

    beforeAll(() => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });
    afterEach(async () => {
        vi.useRealTimers();
        for (const client of clients.splice(0)) {
            client.ws.terminate();
        }
        await server?.close();
        if (node) {
            node.closeAllConnections();
            await new Promise((resolve) => node?.close(resolve));
            node = undefined;
        }
    });

    async function listen(options: TestServerOptions = {}) {
        server = createTestServer({ password: "pw", ...options });
        const started = serve({ fetch: server.app.fetch, port: 0, hostname: "127.0.0.1" }) as http.Server;
        node = started;
        await new Promise<void>((resolve) => started.once("listening", () => resolve()));
        allowListenerOrigin(started);
        server.context.attachWebSocket(started);
        const { port } = started.address() as { port: number };
        base = `http://127.0.0.1:${port}`;
        wsBase = `ws://127.0.0.1:${port}/api/events/ws`;
        signer = await createSigner();
        await fetch(`${base}/api/login`, json({ password: "pw", publicKey: signer.publicJwk }));
    }

    async function open(query?: string, headers: Record<string, string> = {}) {
        const client = createClient(
            query === undefined ? `${wsBase}?risu-auth=${await signer.jwt()}` : `${wsBase}${query}`,
            headers,
        );
        clients.push(client);
        return client;
    }

    async function request(url: string, init: RequestInit = {}) {
        return fetch(`${base}${url}`, {
            ...init,
            headers: { "risu-auth": await signer.jwt(), ...((init.headers as Record<string, string>) ?? {}) },
        });
    }

    const epochOf = async () =>
        ((await (await request("/api/resources/revisions")).json()) as ResourceRevisionListing).epoch;

    it("repeats only a registering host's open commands, including their stop flags", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        await listen({ remoteCommandOptions: { now: () => 0 } });
        const epoch = await epochOf();
        const first = await open();
        const other = await open();
        const observer = await open();
        for (const client of [first, other, observer]) await frameAt(client, 0);
        const register = async (client: Client, clientId: string, host: boolean) => {
            client.ws.send(JSON.stringify({ type: "register", clientId, name: clientId, worker: false, host }));
            await delivered(client);
        };
        await register(first, "desk", true);
        await register(other, "laptop", true);
        const send = async (url: string, body?: unknown) => {
            const response = await request(url, {
                ...(body === undefined ? {} : json(body)),
                headers: { "content-type": "application/json", "x-resource-epoch": epoch },
            });
            expect(response.status).toBe(200);
            return response.json();
        };
        for (const state of ["queued", "delivered", "running", "uncertain", "done", "other"] as const) {
            await send("/api/remote-commands", {
                clientId: "phone",
                target: state === "other" ? "laptop" : "desk",
                commandId: state,
                command: {
                    type: "send",
                    requestId: state,
                    chaId: "c",
                    chatId: "k",
                    userMessageId: "u",
                    input: "private input",
                },
            });
            if (state === "queued" || state === "other") continue;
            await send(`/api/remote-commands/${state}?clientId=desk`);
            if (state !== "delivered")
                await send(`/api/remote-commands/${state}/state`, { clientId: "desk", attempt: 1, state });
            if (state === "running" || state === "uncertain")
                await send(`/api/remote-commands/${state}/cancel`, { clientId: "phone" });
        }
        const reconnected = await open();
        await frameAt(reconnected, 0);
        await register(reconnected, "desk", false);
        expect(reconnected.frames.filter((frame) => frame.type === "remoteCommand")).toEqual([]);
        for (const client of [first, other, observer]) await delivered(client);
        const previous = [first, other, observer].map((client) =>
            client.frames.filter((frame) => frame.type === "remoteCommand"),
        );
        await register(reconnected, "desk", true);
        expect(reconnected.frames.filter((frame) => frame.type === "remoteCommand")).toEqual([
            { type: "remoteCommand", epoch, commandId: "queued" },
            { type: "remoteCommand", epoch, commandId: "delivered" },
            { type: "remoteCommand", epoch, commandId: "running", stop: true },
            { type: "remoteCommand", epoch, commandId: "uncertain", stop: true },
        ]);
        for (const [index, client] of [first, other, observer].entries()) {
            await delivered(client);
            expect(client.frames.filter((frame) => frame.type === "remoteCommand")).toEqual(previous[index]);
        }
    });

    it("sends committed cursors with hello and changes and serves bounded replay alongside the whole listing", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        await listen({ resourceKinds: digestKinds });
        const initial = (await (await request("/api/resources/revisions")).json()) as ResourceRevisionListing;
        const epoch = initial.epoch;
        const put = async (baseRevision: string | null, text: string) => {
            const response = await request("/api/resources/notes/r", {
                ...json({ baseRevision, data: { text } }, { "x-resource-epoch": epoch }),
                method: "PUT",
            });
            expect(response.status).toBe(200);
            return ((await response.json()) as { revision: string }).revision;
        };
        const first = await open();
        expect(await frameAt(first, 0)).toMatchObject({
            type: "hello",
            epoch,
            cursor: 0,
            digest: revisionDigest(initial),
        });
        const one = await put(null, "one");
        const two = await put(one, "two");
        expect(
            (
                await request(`/api/resources/notes/r?baseRevision=${encodeURIComponent(two)}`, {
                    method: "DELETE",
                    headers: { "x-resource-epoch": epoch },
                })
            ).status,
        ).toBe(200);
        for (const [index, revision] of [one, two, null].entries()) {
            expect(await frameAt(first, index + 1)).toEqual({
                type: "change",
                epoch,
                cursor: index + 1,
                changes: {
                    resources: [{ kind: "notes", id: "r", revision }],
                    chats: [],
                    chatOrders: [],
                },
            });
        }
        const reconnect = await open();
        expect(await frameAt(reconnect, 0)).toMatchObject({
            type: "hello",
            epoch,
            cursor: 3,
            digest: revisionDigest(initial),
        });
        const replay = await request(`/api/resources/revisions?since=0&until=2&epoch=${epoch}`);
        expect(replay.status).toBe(200);
        expect(await replay.json()).toEqual({
            epoch,
            cursor: 2,
            changes: { resources: [{ kind: "notes", id: "r", revision: two }], chats: [], chatOrders: [] },
        });
        expect(await (await request(`/api/resources/revisions?since=2&until=3&epoch=${epoch}`)).json()).toEqual({
            epoch,
            cursor: 3,
            changes: { resources: [{ kind: "notes", id: "r", revision: null }], chats: [], chatOrders: [] },
        });
        expect(await (await request(`/api/resources/revisions?since=0&until=4&epoch=${epoch}`)).json()).toEqual({
            epoch,
            cursor: 3,
            expired: true,
        });
        expect(await (await request("/api/resources/revisions?since=0&until=3&epoch=old")).json()).toEqual({
            epoch,
            cursor: 3,
        });
        expect(await (await request("/api/resources/revisions")).json()).toEqual(initial);
        for (const query of [
            "since=0&until=3",
            `since=0&epoch=${epoch}`,
            `since=&until=3&epoch=${epoch}`,
            `since=-1&until=3&epoch=${epoch}`,
            `since=0.5&until=3&epoch=${epoch}`,
            `since=0&until=NaN&epoch=${epoch}`,
            `since=0&until=9007199254740992&epoch=${epoch}`,
        ])
            expect((await request(`/api/resources/revisions?${query}`)).status, query).toBe(400);
    });

    it("publishes a preview's progress through the app feed and samples it for reconnecting sockets", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        vi.setSystemTime(1_000);
        const entered = withResolvers<import("../jobs/generationJobs.ts").RunningJob>();
        const finish = withResolvers<void>();
        await listen({
            generationRunner: async (job) => {
                entered.resolve(job);
                await finish.promise;
            },
        });
        try {
            const epoch = await epochOf();
            const first = async (kind: string) =>
                ((await (await request(`/api/resources/${kind}/main`)).json()) as { data: { id: string }[] }).data[0]
                    .id;
            const bound = {
                presetId: await first("presets"),
                modelPresetId: await first("modelPresets"),
                personaId: await first("personas"),
            };
            const seeded = await request(
                "/api/resources/batch",
                json(
                    {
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
                                            id: "k",
                                            name: "K",
                                            message: [],
                                            modelPresetId: bound.modelPresetId,
                                            promptPresetId: bound.presetId,
                                            bindedPersona: bound.personaId,
                                        },
                                    },
                                ],
                            },
                        ],
                    },
                    { "x-resource-epoch": epoch },
                ),
            );
            expect(seeded.status).toBe(200);
            const read = await request("/api/resources/read", json({ chats: [{ characterId: "c", id: "k" }] }));
            const chatRevision = ((await read.json()) as { chats: { revision: string }[] }).chats[0].revision;
            const observer = await open();
            expect(await frameAt(observer, 0)).toMatchObject({ type: "hello", generations: [] });
            const created = server.context.generationJobs.create(
                {
                    kind: "preview",
                    clientId: "creator",
                    context: {
                        ...bound,
                        characterId: "c",
                        chatId: "k",
                        input: "private prompt",
                        chatRevision,
                    },
                },
                epoch,
            );
            if (!created.ok) throw new Error(JSON.stringify(created));
            const job = await entered.promise;
            const entry = {
                jobId: created.jobId,
                characterId: "c",
                chatId: "k",
                kind: "preview",
                clientId: "creator",
                startedAt: 1_000,
                at: 1_000,
            };
            await delivered(observer);
            expect(observer.frames.filter((frame) => frame.type === "generation")).toEqual([
                { type: "generation", epoch, state: "running", ...entry },
            ]);
            vi.setSystemTime(1_010);
            job.emit({ type: "stage", stage: "preparing" });
            await delivered(observer);
            expect(observer.frames.filter((frame) => frame.type === "generation").at(-1)).toEqual({
                type: "generation",
                epoch,
                state: "running",
                ...entry,
                at: 1_010,
                stage: "preparing",
            });
            vi.setSystemTime(1_020);
            const reconnect = await open();
            expect(await frameAt(reconnect, 0)).toMatchObject({
                type: "hello",
                generations: [{ ...entry, at: 1_020, stage: "preparing" }],
            });
            job.emit({ type: "done", revision: chatRevision, result: { text: "private preview" } });
            for (const client of [observer, reconnect]) {
                await delivered(client);
                expect(client.frames.filter((frame) => frame.type === "generation").at(-1)).toEqual({
                    type: "generation",
                    epoch,
                    state: "ended",
                    jobId: created.jobId,
                    characterId: "c",
                    chatId: "k",
                });
            }
            expect(await frameAt(await open(), 0)).toMatchObject({ type: "hello", generations: [] });
        } finally {
            finish.resolve();
        }
    });

    it("publishes handoff offers at admission and request, lists them in hello, and closes them at takeover or job end", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        const entered = withResolvers<import("../jobs/generationJobs.ts").RunningJob>();
        await listen({
            generationRunner: async (job) => {
                entered.resolve(job);
                await new Promise<void>((resolve) =>
                    job.signal.addEventListener("abort", () => resolve(), { once: true }),
                );
            },
        });
        const epoch = await epochOf();
        const first = async (kind: string) =>
            ((await (await request(`/api/resources/${kind}/main`)).json()) as { data: { id: string }[] }).data[0].id;
        const bound = {
            presetId: await first("presets"),
            modelPresetId: await first("modelPresets"),
            personaId: await first("personas"),
        };
        const post = (url: string, body: unknown) => request(url, json(body, { "x-resource-epoch": epoch }));
        expect(
            (
                await post("/api/resources/batch", {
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
                                        id: "k",
                                        name: "K",
                                        message: [],
                                        modelPresetId: bound.modelPresetId,
                                        promptPresetId: bound.presetId,
                                        bindedPersona: bound.personaId,
                                    },
                                },
                            ],
                        },
                    ],
                })
            ).status,
        ).toBe(200);
        const feed = await open();
        expect(await frameAt(feed, 0)).toMatchObject({ type: "hello", handoffs: [] });
        const read = await post("/api/resources/read", { chats: [{ characterId: "c", id: "k" }] });
        const chatRevision = ((await read.json()) as { chats: { revision: string }[] }).chats[0].revision;
        const created = await post("/api/generations", {
            kind: "send",
            clientId: "creator",
            handoff: "prefer",
            context: { ...bound, characterId: "c", chatId: "k", input: "", chatRevision },
        });
        expect(created.status).toBe(200);
        const { jobId } = (await created.json()) as { jobId: string };
        const job = await entered.promise;
        await delivered(feed);
        const preferred = {
            type: "handoff",
            epoch,
            jobId,
            characterId: "c",
            chatId: "k",
            state: "open",
            reason: "preferred",
        };
        expect(feed.frames.filter((frame) => frame.type === "handoff")).toEqual([preferred]);
        const later = await open();
        const { type: _type, ...offer } = preferred;
        expect(await frameAt(later, 0)).toMatchObject({ type: "hello", handoffs: [offer] });
        expect(
            (await post(`/api/generations/${jobId}/handoff`, { clientId: "creator", target: "worker" })).status,
        ).toBe(200);
        await delivered(feed);
        const requested = { ...preferred, reason: "requested", target: "worker" };
        expect(feed.frames.filter((frame) => frame.type === "handoff").slice(-2)).toEqual([
            { ...preferred, state: "closed" },
            requested,
        ]);
        expect((await post(`/api/generations/${jobId}/takeover`, { clientId: "worker" })).status).toBe(200);
        await delivered(feed);
        expect(feed.frames.at(-1)).toEqual({ ...requested, state: "closed" });
        await vi.advanceTimersByTimeAsync(10_000);
        await delivered(feed);
        // No owner has attached since admission, so the expired request reopens as an untargeted absent offer.
        const absent = { ...preferred, reason: "absent" };
        expect(feed.frames.filter((frame) => frame.type === "handoff").at(-1)).toEqual(absent);
        job.emit({ type: "done", revision: chatRevision });
        await delivered(feed);
        expect(feed.frames.filter((frame) => frame.type === "handoff").at(-1)).toEqual({
            ...absent,
            state: "closed",
        });
        const ended = await open();
        expect(await frameAt(ended, 0)).toMatchObject({ type: "hello", handoffs: [] });
    });

    it("admits a JWT in the query or the header and sends `hello` with the epoch and the (empty) memory task snapshot", async () => {
        await listen();
        const epoch = await epochOf();
        const byQuery = await open();
        expect(await byQuery.opened).toBe("open");
        await waitFor(() => byQuery.frames.length > 0);
        expect(byQuery.frames[0]).toEqual({
            type: "hello",
            rerollInPlace: true,
            epoch,
            streaming: [],
            memoryTasks: [],
            handoffs: [],
            generations: [],
            translations: [],
            clients: [],
            digest: expect.stringMatching(/^[0-9a-f]{32}$/),
            cursor: 0,
        });
        const byHeader = await open("", { "risu-auth": await signer.jwt() });
        expect(await byHeader.opened).toBe("open");
        await waitFor(() => byHeader.frames.length > 0);
        expect(byHeader.frames[0]).toEqual({
            type: "hello",
            rerollInPlace: true,
            epoch,
            streaming: [],
            memoryTasks: [],
            handoffs: [],
            generations: [],
            translations: [],
            clients: [],
            digest: expect.stringMatching(/^[0-9a-f]{32}$/),
            cursor: 0,
        });
        expectShutdownCloses(server.context.eventSockets, 2);
    });

    it("retires a feed and its presence at the verified deadline and accepts a fresh connection", async () => {
        await listen();
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
        const exp = Date.now() / 1000 + 2;
        const client = await open("", { "risu-auth": await signer.jwt({ exp }) });
        const observer = await open();
        await Promise.all([frameAt(client, 0), frameAt(observer, 0)]);
        const desk = { clientId: "desk", name: "Desk", worker: false, host: true };
        client.ws.send(JSON.stringify({ type: "register", ...desk }));
        expect(await frameAt(observer, 1)).toEqual({ type: "clients", clients: [desk] });

        const sockets = server.context.eventSockets;
        vi.advanceTimersByTime(1_999);
        expect(sockets.isHost("desk")).toBe(true);
        vi.advanceTimersByTime(1);
        expect(sockets.isHost("desk")).toBe(false);
        expect(await frameAt(observer, 2)).toEqual({ type: "clients", clients: [] });
        expect(await client.closed).toBe(1000);
        expect(await frameAt(await open(), 0)).toMatchObject({ type: "hello", clients: [] });
        expectShutdownCloses(sockets, 2); // The observer and the fresh connection.
    });

    it("advances a live feed's verified deadline on an in-band auth message and ignores earlier, invalid, or late refreshes", async () => {
        await listen();
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));

        const pendingVerifications = new Set<Promise<unknown>>();
        const realVerify = webcrypto.subtle.verify.bind(webcrypto.subtle);
        const verifySpy = vi.spyOn(webcrypto.subtle, "verify").mockImplementation((...args) => {
            const result = realVerify(...args);
            pendingVerifications.add(result);
            void result.finally(() => pendingVerifications.delete(result));
            return result;
        });
        const settleAuth = async (target: Client) => {
            await delivered(target);
            while (pendingVerifications.size > 0) {
                await Promise.all([...pendingVerifications]);
            }
            await new Promise<void>((resolve) => setImmediate(resolve));
        };

        try {
            const initialExp = Date.now() / 1000 + 2;
            const laterExp = Date.now() / 1000 + 6;
            const client = await open("", { "risu-auth": await signer.jwt({ exp: initialExp }) });
            const observer = await open();
            await Promise.all([frameAt(client, 0), frameAt(observer, 0)]);
            const desk = { clientId: "desk", name: "Desk", worker: false, host: true };
            client.ws.send(JSON.stringify({ type: "register", ...desk }));
            expect(await frameAt(observer, 1)).toEqual({ type: "clients", clients: [desk] });

            // Advance the deadline before initial expiry; past initialExp the socket and presence stay live.
            client.ws.send(JSON.stringify({ type: "auth", token: await signer.jwt({ exp: laterExp }) }));
            await settleAuth(client);

            const sockets = server.context.eventSockets;
            vi.advanceTimersByTime(2_500);
            expect(sockets.isHost("desk")).toBe(true);
            expect(client.ws.readyState).toBe(WsClient.OPEN);
            await delivered(observer);
            expect(observer.frames).toHaveLength(2);

            // Replaying an earlier/equal deadline or sending an invalid/expired token does not extend laterExp.
            for (const token of [
                await signer.jwt({ exp: laterExp - 1 }),
                await signer.jwt({ exp: laterExp }),
                await signer.jwt({ exp: Date.now() / 1000 - 1 }),
                "not-a-jwt",
            ]) {
                client.ws.send(JSON.stringify({ type: "auth", token }));
            }
            await settleAuth(client);

            vi.advanceTimersByTime(3_499);
            expect(sockets.isHost("desk")).toBe(true);
            vi.advanceTimersByTime(1);
            expect(sockets.isHost("desk")).toBe(false);
            expect(await frameAt(observer, 2)).toEqual({ type: "clients", clients: [] });
            expect(await client.closed).toBe(1000);

            // An auth message arriving at/after expiry (before a delayed timer fires) cannot resurrect presence.
            const lateExp = Date.now() / 1000 + 2;
            const lateClient = await open("", { "risu-auth": await signer.jwt({ exp: lateExp }) });
            await frameAt(lateClient, 0);
            const tablet = { clientId: "tablet", name: "Tablet", worker: false, host: true };
            lateClient.ws.send(JSON.stringify({ type: "register", ...tablet }));
            expect(await frameAt(observer, 3)).toEqual({ type: "clients", clients: [tablet] });
            const extendedExp = lateExp + 10;
            vi.setSystemTime(new Date(lateExp * 1000));
            expect(sockets.isHost("tablet")).toBe(false);
            lateClient.ws.send(JSON.stringify({ type: "auth", token: await signer.jwt({ exp: extendedExp }) }));
            await settleAuth(lateClient);
            expect(sockets.isHost("tablet")).toBe(false);
            vi.advanceTimersByTime(2_000);
            expect(await lateClient.closed).toBe(1000);
            expect(await frameAt(observer, 4)).toEqual({ type: "clients", clients: [] });
            expectShutdownCloses(sockets, 1); // Only the observer remains.
        } finally {
            verifySpy.mockRestore();
        }
    });

    it("keeps reconnect digests stable until a commit while sampling live hello presence", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        await listen({ resourceKinds: digestKinds });
        const listing = async () =>
            (await (await request("/api/resources/revisions")).json()) as ResourceRevisionListing;
        const first = await open();
        const initial = await frameAt(first, 0);
        expect(initial).toMatchObject({
            type: "hello",
            digest: revisionDigest(await listing()),
            clients: [],
        });
        first.ws.send(JSON.stringify({ type: "register", clientId: "desk", name: "Desk", worker: false, host: true }));
        await delivered(first);
        const repeated = await frameAt(await open(), 0);
        if (initial.type !== "hello" || repeated.type !== "hello") throw new Error("Expected hello");
        expect(repeated.digest).toBe(initial.digest);
        expect(repeated.clients).toEqual([{ clientId: "desk", name: "Desk", worker: false, host: true }]);
        const saved = await request("/api/resources/notes/reconnect", {
            ...json({ baseRevision: null, data: { text: "committed" } }, { "x-resource-epoch": initial.epoch }),
            method: "PUT",
        });
        expect(saved.status).toBe(200);
        const changed = await frameAt(await open(), 0);
        expect(changed).toMatchObject({
            type: "hello",
            digest: revisionDigest(await listing()),
        });
        if (changed.type !== "hello") throw new Error("Expected hello");
        expect(changed.digest).not.toBe(initial.digest);
        expect(changed.cursor).toBeGreaterThan(initial.cursor!);
    });

    it("reconciles a committed refs-only change from the revision listing after admission closes the socket", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        await listen({ resourceKinds: digestKinds });
        const before = (await (await request("/api/resources/revisions")).json()) as ResourceRevisionListing;
        const client = await open();
        const hello = await frameAt(client, 0);
        expect(hello).toMatchObject({ type: "hello", epoch: before.epoch, digest: revisionDigest(before) });

        // Even a small refs-only frame cannot fit when only one byte remains. No patch can be
        // trimmed to rescue it: the reconnect must discover the committed revision instead.
        const buffered = vi.spyOn(WsClient.prototype, "bufferedAmount", "get").mockReturnValue(admissionBytes - 1);
        const send = vi.spyOn(WsClient.prototype, "send");
        const terminate = vi.spyOn(WsClient.prototype, "terminate");
        let revision: string;
        try {
            const response = await request("/api/resources/notes/missed", {
                ...json(
                    { baseRevision: null, data: { text: "committed while disconnected" } },
                    { "x-resource-epoch": before.epoch },
                ),
                method: "PUT",
            });
            expect(response.status).toBe(200);
            revision = ((await response.json()) as { revision: string }).revision;
            expect(send).not.toHaveBeenCalled();
            expect(terminate).toHaveBeenCalledTimes(1);
            expect(await client.closed).toBe(1006);
            expect(client.frames).toEqual([hello]);
        } finally {
            buffered.mockRestore();
            send.mockRestore();
            terminate.mockRestore();
        }

        const reconnected = await open();
        const nextHello = await frameAt(reconnected, 0);
        const listing = (await (await request("/api/resources/revisions")).json()) as ResourceRevisionListing;
        expect(listing.resources).toContainEqual({ kind: "notes", id: "missed", revision });
        expect(nextHello).toEqual({
            type: "hello",
            rerollInPlace: true,
            epoch: before.epoch,
            streaming: [],
            memoryTasks: [],
            handoffs: [],
            generations: [],
            translations: [],
            clients: [],
            digest: revisionDigest(listing),
            cursor: expect.any(Number),
        });
        expect(revisionDigest(listing)).not.toBe(revisionDigest(before));
        await delivered(reconnected);
        expect(reconnected.frames).toEqual([nextHello]);
    });

    it("refuses the raw password, an expired or broken JWT, and no token (401), without a frame", async () => {
        await listen();
        const now = Math.floor(Date.now() / 1000);
        const refused = [
            await open("?risu-auth=pw"),
            await open("", { "risu-auth": "pw" }),
            await open(`?risu-auth=${await signer.jwt({ exp: now - 10 })}`),
            await open(`?risu-auth=${await signer.jwt({ breakSignature: true })}`),
            await open(""),
        ];
        for (const client of refused) {
            expect(await client.opened).toBe(401);
            expect(client.frames).toEqual([]);
        }
        expectShutdownCloses(server.context.eventSockets, 0);
    });

    it("delivers every committed change to every socket, refs and revisions only, and a deletion as null", async () => {
        await listen();
        const a = await open();
        const b = await open();
        await waitFor(() => a.frames.length > 0 && b.frames.length > 0);
        const epoch = await epochOf();
        const put = await fetch(`${base}/api/resources/characters/c`, {
            method: "PUT",
            headers: {
                "content-type": "application/json",
                "risu-auth": await signer.jwt(),
                "x-resource-epoch": epoch,
            },
            body: JSON.stringify({ baseRevision: null, data: { chaId: "c", name: "C", secret: "data" } }),
        });
        expect(put.status).toBe(200);
        const { revision } = (await put.json()) as { revision: string };
        await waitFor(() => a.frames.length > 1 && b.frames.length > 1);
        for (const client of [a, b]) {
            const change = client.frames[1] as Extract<EventFeedFrame, { type: "change" }>;
            expect(change.type).toBe("change");
            expect(change.epoch).toBe(epoch);
            expect(change.changes.resources).toEqual([{ kind: "characters", id: "c", revision }]);
            expect(change.changes.chatOrders).toHaveLength(1);
            expect(JSON.stringify(change)).not.toContain("secret");
        }
        const removed = await request(`/api/resources/characters/c?baseRevision=${encodeURIComponent(revision)}`, {
            method: "DELETE",
            headers: { "x-resource-epoch": epoch },
        });
        expect(removed.status).toBe(200);
        await waitFor(() => a.frames.length > 2 && b.frames.length > 2);
        for (const client of [a, b]) {
            expect(client.frames[2]).toMatchObject({
                type: "change",
                changes: {
                    resources: [{ kind: "characters", id: "c", revision: null }],
                    chatOrders: [{ characterId: "c", revision: null }],
                },
            });
        }
    });

    it("lists every revision behind resource auth, registered before `/api/resources/:kind`", async () => {
        await listen();
        // No token, or the raw password: refused as every resource route refuses them (4xx, no listing).
        expect((await fetch(`${base}/api/resources/revisions`)).status).toBe(400);
        expect(
            (await fetch(`${base}/api/resources/revisions`, { headers: { "risu-auth": "pw" } })).status,
        ).toBeGreaterThanOrEqual(400);
        const epoch = await epochOf();
        const batch = await request("/api/resources/batch", {
            method: "POST",
            headers: { "content-type": "application/json", "x-resource-epoch": epoch },
            body: JSON.stringify({
                ops: [{ kind: "characters", id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: null,
                        ops: [{ op: "create", chat: { id: "k", name: "K", message: [] } }],
                    },
                ],
            }),
        });
        expect(batch.status).toBe(200);
        const applied = (await batch.json()) as {
            results: { revision: string }[];
            chats: { revision: string }[];
            chatOrders: { revision: string }[];
        };
        const listing = (await (await request("/api/resources/revisions")).json()) as ResourceRevisionListing;
        expect(listing.epoch).toBe(epoch);
        expect(listing.resources).toContainEqual({
            kind: "characters",
            id: "c",
            revision: applied.results[0].revision,
        });
        expect(listing.resources.some((entry) => entry.kind === "ui")).toBe(true);
        expect(listing.chats).toEqual([
            { characterId: "c", id: "k", revision: applied.chats[0].revision, trashedAt: null },
        ]);
        expect(listing.chatOrders).toEqual([{ characterId: "c", revision: applied.chatOrders[0].revision }]);
        expect(JSON.stringify(listing)).not.toContain('"data"');
    });

    it("keeps a frame-built revision map equal to fresh hello digests through every commit kind and rollback", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        await listen({ resourceKinds: digestKinds });
        const first = (await (await request("/api/resources/revisions")).json()) as ResourceRevisionListing;
        const observer = await open();
        await frameAt(observer, 0);
        const resources = new Map(first.resources.map((row) => [JSON.stringify([row.kind, row.id]), row]));
        const chats = new Map(first.chats.map((row) => [JSON.stringify([row.characterId, row.id]), row]));
        const chatOrders = new Map(first.chatOrders.map((row) => [row.characterId, row]));
        let consumed = 1;
        const advertised = (): ResourceRevisionListing => ({
            epoch: first.epoch,
            resources: [...resources.values()],
            chats: [...chats.values()],
            chatOrders: [...chatOrders.values()],
        });
        async function matches(label: string) {
            await delivered(observer);
            for (const frame of observer.frames.slice(consumed)) {
                if (frame.type !== "change") continue;
                expect(frame.epoch).toBe(first.epoch);
                for (const { kind, id, revision } of frame.changes.resources) {
                    const key = JSON.stringify([kind, id]);
                    if (revision === null) resources.delete(key);
                    else resources.set(key, { kind, id, revision });
                }
                for (const { characterId, id, revision } of frame.changes.chats) {
                    const key = JSON.stringify([characterId, id]);
                    if (revision === null) chats.delete(key);
                    else chats.set(key, { characterId, id, revision });
                }
                for (const { characterId, revision } of frame.changes.chatOrders) {
                    if (revision === null) chatOrders.delete(characterId);
                    else chatOrders.set(characterId, { characterId, revision });
                }
            }
            consumed = observer.frames.length;
            const fresh = await open();
            expect(await frameAt(fresh, 0), label).toMatchObject({
                type: "hello",
                epoch: first.epoch,
                digest: revisionDigest(advertised()),
            });
            fresh.ws.close();
            await fresh.closed;
        }
        const write = async (body: unknown, status = 200) => {
            const response = await request("/api/resources/batch", json(body, { "x-resource-epoch": first.epoch }));
            expect(response.status).toBe(status);
            return response.json();
        };
        const resourceRevision = (kind: string, id: string) => resources.get(JSON.stringify([kind, id]))!.revision;
        const chatRevision = (id: string) => chats.get(JSON.stringify(["c", id]))!.revision;
        const createChat = (id: string) => ({
            characterId: "c",
            chatId: id,
            baseRevision: null,
            ops: [{ op: "create", chat: { id, name: id, message: [] } }],
        });
        await matches("initial listing");
        const putNote = async (baseRevision: string | null, text: string) => {
            expect(
                (
                    await request("/api/resources/notes/n", {
                        ...json({ baseRevision, data: { text } }, { "x-resource-epoch": first.epoch }),
                        method: "PUT",
                    })
                ).status,
            ).toBe(200);
        };
        await putNote(null, "one");
        await matches("resource insert");
        await putNote(resourceRevision("notes", "n"), "two");
        await matches("resource update");
        expect(
            (
                await request(
                    `/api/resources/notes/n?baseRevision=${encodeURIComponent(resourceRevision("notes", "n"))}`,
                    {
                        method: "DELETE",
                        headers: { "x-resource-epoch": first.epoch },
                    },
                )
            ).status,
        ).toBe(200);
        await matches("resource delete");
        await write({
            ops: [{ kind: "characters", id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
            chats: [createChat("k")],
        });
        await matches("character with chat and order");
        await write({
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: chatRevision("k"),
                    ops: [{ op: "meta", set: { name: "Renamed" } }],
                },
            ],
        });
        await matches("existing chat ops");
        await write({ chats: [createChat("j")] });
        await matches("chat create");
        await write({
            chatOrders: [{ characterId: "c", baseRevision: chatOrders.get("c")!.revision, ids: ["j", "k"] }],
        });
        await matches("chat order write");
        const chatTrash = async (action: "trash" | "delete", revision: string) => {
            const response = await request(
                `/api/chat-trash/${action}`,
                json({ characterId: "c", chatId: "j", revision }, { "x-resource-epoch": first.epoch }),
            );
            expect(response.status).toBe(200);
            return (await response.json()) as { revision: string };
        };
        const trashed = await chatTrash("trash", chatRevision("j"));
        await matches("chat trash");
        await chatTrash("delete", trashed.revision);
        await matches("chat delete");
        const beforeRollback = structuredClone(advertised());
        const beforeFrames = observer.frames.length;
        await write(
            {
                ops: [
                    { kind: "notes", id: "rolled-back", baseRevision: null, data: { text: "never committed" } },
                    { kind: "characters", id: "c", baseRevision: null, data: { chaId: "c", name: "Conflict" } },
                ],
            },
            409,
        );
        await matches("rolled-back batch");
        expect(observer.frames).toHaveLength(beforeFrames);
        expect(advertised()).toEqual(beforeRollback);
        await write({
            ops: [{ kind: "characters", id: "c", baseRevision: resourceRevision("characters", "c"), delete: true }],
        });
        await matches("character cascade deletes remaining chat and order");
    });

    it.each(["startup normalization", "restore"])(
        "invalidates a preexisting revision map after %s",
        async (operation) => {
            vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
            await listen({ resourceKinds: digestKinds });
            const epoch = await epochOf();
            expect(
                (
                    await request("/api/resources/notes/n", {
                        ...json({ baseRevision: null, data: { text: "old" } }, { "x-resource-epoch": epoch }),
                        method: "PUT",
                    })
                ).status,
            ).toBe(200);
            const before = (await (await request("/api/resources/revisions")).json()) as ResourceRevisionListing;
            const prior = await open();
            expect(await frameAt(prior, 0)).toMatchObject({ digest: revisionDigest(before) });
            if (operation === "startup normalization") {
                const rootDir = server.rootDir;
                await server.context.dispose();
                node!.closeAllConnections();
                await new Promise<void>((resolve) => node!.close(() => resolve()));
                node = undefined;
                await listen({
                    rootDir,
                    resourceKinds: [
                        ...DEFAULT_RESOURCE_KINDS,
                        {
                            ...noteKind,
                            normalize: (value) => ({ ...(value as object), normalized: true }),
                        },
                    ],
                });
            } else {
                const snapshot = await server.context.snapshots.snapshotNow();
                expect(
                    (
                        await request(`/api/backups/${snapshot.id}/restore`, {
                            method: "POST",
                            headers: { "x-resource-epoch": epoch },
                        })
                    ).status,
                ).toBe(200);
                await delivered(prior);
                expect(prior.frames.some((frame) => frame.type === "epoch" && frame.epoch !== epoch)).toBe(true);
            }
            const after = (await (await request("/api/resources/revisions")).json()) as ResourceRevisionListing;
            if (operation === "startup normalization") {
                expect(after.epoch).toBe(before.epoch);
                expect(after.resources.find((row) => row.kind === "notes")?.revision).not.toBe(
                    before.resources.find((row) => row.kind === "notes")?.revision,
                );
            } else expect(after.epoch).not.toBe(before.epoch);
            const hello = await frameAt(await open(), 0);
            expect(hello).toMatchObject({ type: "hello", epoch: after.epoch, digest: revisionDigest(after) });
            expect(hello.type === "hello" && hello.digest).not.toBe(revisionDigest(before));
        },
    );

    it("closes every socket with 1001 on shutdown and refuses new ones", async () => {
        await listen();
        const a = await open();
        const b = await open();
        await waitFor(() => a.frames.length > 0 && b.frames.length > 0);
        server.context.beginShutdown();
        expect(await a.closed).toBe(1001);
        expect(await b.closed).toBe(1001);
        expect(node!.listenerCount("upgrade")).toBe(0);
    });
});

describe("createEventSockets", () => {
    const servers: { node: http.Server; sockets: ReturnType<typeof createEventSockets> }[] = [];
    const connected: Client[] = [];

    function connect(url: string) {
        const client = createClient(url);
        connected.push(client);
        return client;
    }

    afterEach(async () => {
        // HTTP shutdown leaves upgraded connections open, including when a wire assertion failed.
        for (const client of connected.splice(0)) client.ws.terminate();
        for (const { sockets } of servers) sockets.close();
        vi.useRealTimers();
        for (const { node } of servers.splice(0)) {
            node.closeAllConnections();
            await new Promise((resolve) => node.close(resolve));
        }
    });

    async function host(
        authorize: (token: string | undefined) => Promise<boolean>,
        memoryTasks: () => MemoryTaskEntry[] = () => [],
        digest?: () => string,
        cursor?: () => number,
        generations?: () => GenerationProgressEntry[],
        build?: () => string | null,
        translations?: () => TranslationProgressEntry[],
    ) {
        const feed = createChangeFeed();
        const sockets = createEventSockets({
            feed,
            epoch: () => "E",
            authorize: async (token) => ((await authorize(token)) ? { expiresAt: null } : false),
            streaming: () => [],
            memoryTasks,
            digest,
            cursor,
            generations,
            build,
            translations,
        });
        const node = http.createServer((_req, res) => res.end());
        node.on("upgrade", (req, socket, head) => {
            if (!sockets.handleUpgrade(req, socket, head)) {
                socket.destroy();
            }
        });
        servers.push({ node, sockets });
        await new Promise<void>((resolve) => node.listen(0, "127.0.0.1", resolve));
        allowListenerOrigin(node);
        const { port } = node.address() as { port: number };
        return { feed, sockets, url: `ws://127.0.0.1:${port}/api/events/ws?risu-auth=t` };
    }

    it("samples running generations in every hello and delivers published progress and ends to every socket", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
        const entry: GenerationProgressEntry = {
            jobId: "job",
            characterId: "c",
            chatId: "k",
            kind: "command",
            clientId: "creator",
            startedAt: 100,
            at: 110,
            stage: "generating",
            retry: 2,
        };
        let generations = [entry];
        const { feed, sockets, url } = await host(
            async () => true,
            () => [],
            undefined,
            undefined,
            () => generations,
        );
        const clients: Client[] = [];
        const hello = (generations: GenerationProgressEntry[]) => ({
            type: "hello",
            rerollInPlace: true,
            epoch: "E",
            streaming: [],
            memoryTasks: [],
            clients: [],
            generations,
        });
        try {
            const first = connect(url);
            clients.push(first);
            expect(await frameAt(first, 0)).toEqual(hello([entry]));
            const next: GenerationProgressEntry = {
                jobId: "job",
                characterId: "c",
                chatId: "k",
                kind: "command",
                clientId: "creator",
                startedAt: 100,
                at: 120,
                stage: "finishing",
            };
            generations = [next];
            const second = connect(url);
            clients.push(second);
            expect(await frameAt(second, 0)).toEqual(hello([next]));
            const progress = { type: "generation", epoch: "E", state: "running", ...next } satisfies ChangeFeedEvent;
            const ended = {
                type: "generation",
                epoch: "E",
                state: "ended",
                jobId: "job",
                characterId: "c",
                chatId: "k",
            } satisfies ChangeFeedEvent;
            feed.publish(progress);
            feed.publish(ended);
            for (const client of clients) {
                expect(await frameAt(client, 1)).toEqual(progress);
                expect(await frameAt(client, 2)).toEqual(ended);
            }
            generations = [];
            const later = connect(url);
            clients.push(later);
            expect(await frameAt(later, 0)).toEqual(hello([]));
        } finally {
            sockets.close();
            await Promise.all(clients.map((client) => client.closed));
        }
    });

    it("samples running translations in every hello and delivers their progress and ends as published", async () => {
        const entry: TranslationProgressEntry = {
            runId: "run",
            characterId: "c",
            chatId: "k",
            messageId: "m",
            startedAt: 100,
            at: 110,
            part: { index: 2, total: 6 },
            retry: 1,
        };
        let translations = [entry];
        const { feed, sockets, url } = await host(
            async () => true,
            () => [],
            undefined,
            undefined,
            undefined,
            undefined,
            () => translations,
        );
        const first = connect(url);
        const clients = [first];
        try {
            expect(await frameAt(first, 0)).toEqual({
                type: "hello",
                rerollInPlace: true,
                epoch: "E",
                streaming: [],
                memoryTasks: [],
                clients: [],
                translations: [entry],
            });
            const progress = { type: "translation", epoch: "E", state: "running", ...entry, at: 120 } as const;
            const ended = {
                type: "translation",
                epoch: "E",
                state: "ended",
                runId: "run",
                characterId: "c",
                chatId: "k",
                messageId: "m",
                outcome: "cancelled",
            } as const satisfies ChangeFeedEvent;
            feed.publish(progress);
            feed.publish(ended);
            expect(await frameAt(first, 1)).toEqual(progress);
            expect(await frameAt(first, 2)).toEqual(ended);
            translations = [];
            const later = connect(url);
            clients.push(later);
            expect(await frameAt(later, 0)).toMatchObject({ type: "hello", translations: [] });
        } finally {
            sockets.close();
            await Promise.all(clients.map((client) => client.closed));
        }
    });

    it("serves the same hello and changes with a known, invalid or absent protocol number", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        const { feed, sockets, url } = await host(async () => true);
        const clients = ["&proto=1", "&proto=garbage", ""].map((query) => connect(url + query));
        try {
            for (const client of clients) {
                expect(await client.opened).toBe("open");
                expect(await frameAt(client, 0)).toEqual({
                    type: "hello",
                    rerollInPlace: true,
                    epoch: "E",
                    streaming: [],
                    memoryTasks: [],
                    clients: [],
                });
            }
            const change = { resources: [{ kind: "notes", id: "r", revision: "E:1:2" }], chats: [], chatOrders: [] };
            feed.publish({ type: "change", epoch: "E", changes: change });
            for (const client of clients) {
                expect(await frameAt(client, 1)).toEqual({ type: "change", epoch: "E", changes: change });
            }
        } finally {
            sockets.close();
            await Promise.all(clients.map((client) => client.closed));
        }
    });

    it("samples hello's digest and cursor before a queued commit can intervene", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        let cursor = 7;
        const rows: ResourceRevisionListing = {
            epoch: "E",
            resources: [{ kind: "notes", id: "r", revision: "E:1:7" }],
            chats: [],
            chatOrders: [],
        };
        const digest = revisionDigest(rows);
        const { sockets, url } = await host(
            async () => true,
            () => [],
            () => {
                queueMicrotask(() => {
                    cursor = 8;
                    rows.resources[0].revision = "E:1:8";
                });
                return revisionDigest(rows);
            },
            () => cursor,
        );
        const client = connect(url);
        try {
            expect(await frameAt(client, 0)).toMatchObject({ type: "hello", digest, cursor: 7 });
            expect(cursor).toBe(8);
        } finally {
            sockets.close();
            await client.closed;
        }
    });

    it("publishes boolean host flags in clients and hello and omits absent or non-boolean flags", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        const { sockets, url } = await host(async () => true);
        const registered = connect(url);
        const observer = connect(url);
        const clients = [registered, observer];
        try {
            for (const client of clients) await frameAt(client, 0);
            for (const flag of [true, false, undefined, "true"]) {
                registered.ws.send(
                    JSON.stringify({ type: "register", clientId: "desk", name: "Desk", worker: false, host: flag }),
                );
                await delivered(registered);
                await delivered(observer);
                const presence = {
                    clientId: "desk",
                    name: "Desk",
                    worker: false,
                    ...(typeof flag === "boolean" ? { host: flag } : {}),
                };
                expect(observer.frames.at(-1)).toEqual({ type: "clients", clients: [presence] });
                const later = connect(url);
                clients.push(later);
                expect(await frameAt(later, 0)).toMatchObject({ type: "hello", clients: [presence] });
                const hello = later.frames[0];
                if (hello.type !== "hello") throw new Error("Expected hello");
                expect(hello.clients).toEqual([presence]);
            }
        } finally {
            for (const client of clients) client.ws.terminate();
            sockets.close();
        }
    });

    it("sends addressed frames only to the newest registration of their target id", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        const { sockets, url } = await host(async () => true);
        const clients = [connect(url), connect(url), connect(url)];
        const [older, newer, sender] = clients;
        try {
            for (const client of clients) await frameAt(client, 0);
            const register = async (client: Client, clientId: string) => {
                client.ws.send(
                    JSON.stringify({ type: "register", clientId, name: clientId, worker: false, host: true }),
                );
                await delivered(client);
            };
            await register(older, "desk");
            await register(newer, "desk");
            await register(sender, "phone");
            const command = { type: "remoteCommand", epoch: "E", commandId: "send-1" } as const;
            const state = { type: "remoteCommandState", epoch: "E", commandId: "send-1", state: "running" } as const;
            expect(sockets.sendToClient("desk", command)).toBe(true);
            expect(sockets.sendToClient("phone", state)).toBe(true);
            expect(sockets.sendToClient("missing", command)).toBe(false);
            const addressed = (client: Client) =>
                client.frames.filter((frame) => frame.type === "remoteCommand" || frame.type === "remoteCommandState");
            for (const client of clients) await delivered(client);
            expect(addressed(older)).toEqual([]);
            expect(addressed(newer)).toEqual([command]);
            expect(addressed(sender)).toEqual([state]);
            await register(older, "desk");
            expect(sockets.sendToClient("desk", command)).toBe(true);
            for (const client of clients) await delivered(client);
            expect(addressed(older)).toEqual([command]);
            expect(addressed(newer)).toEqual([command]);
            expect(addressed(sender)).toEqual([state]);
        } finally {
            for (const client of clients) client.ws.terminate();
            sockets.close();
        }
    });

    it("lets the newest false or absent host flag hide an older host registration", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        const { sockets, url } = await host(async () => true);
        const older = connect(url);
        const newer = connect(url);
        try {
            for (const client of [older, newer]) await frameAt(client, 0);
            expect(sockets.isHost("desk")).toBe(false);
            for (const flag of [false, undefined]) {
                older.ws.send(
                    JSON.stringify({ type: "register", clientId: "desk", name: "Older", worker: false, host: true }),
                );
                await delivered(older);
                expect(sockets.isHost("desk")).toBe(true);
                newer.ws.send(
                    JSON.stringify({ type: "register", clientId: "desk", name: "Newer", worker: false, host: flag }),
                );
                await delivered(newer);
                expect(sockets.isHost("desk")).toBe(false);
            }
        } finally {
            older.ws.terminate();
            newer.ws.terminate();
            sockets.close();
        }
    });

    it("publishes bounded names on registration, updates and departure while unregistered sockets receive every frame", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
        const { feed, sockets, url } = await host(async () => true);
        const worker = connect(url);
        const legacy = connect(url);
        const observers = [worker, legacy];
        try {
            for (const client of observers) expect(await frameAt(client, 0)).toMatchObject({ clients: [] });
            worker.ws.send(JSON.stringify({ type: "register", clientId: "desk", name: "D".repeat(65), worker: true }));
            const registered = { clientId: "desk", name: "D".repeat(64), worker: true };
            for (const client of observers) {
                expect(await frameAt(client, 1)).toEqual({ type: "clients", clients: [registered] });
            }
            const later = connect(url);
            observers.push(later);
            expect(await frameAt(later, 0)).toMatchObject({ type: "hello", clients: [registered] });

            const changed = { clientId: "desk", name: "Kitchen", worker: false };
            worker.ws.send(JSON.stringify({ type: "register", ...changed }));
            for (const [client, index] of [
                [worker, 2],
                [legacy, 2],
                [later, 1],
            ] as const) {
                expect(await frameAt(client, index)).toEqual({ type: "clients", clients: [changed] });
            }
            const frames = [
                { type: "change", epoch: "E", changes: { resources: [], chats: [], chatOrders: [] } },
                {
                    type: "memoryTask",
                    epoch: "E",
                    characterId: "c",
                    chatId: "k",
                    status: { taskId: "memory", state: "running", done: 0, total: 1 },
                },
                {
                    type: "handoff",
                    epoch: "E",
                    jobId: "j",
                    characterId: "c",
                    chatId: "k",
                    state: "open",
                    reason: "requested",
                    target: "desk",
                },
                { type: "epoch", epoch: "next" },
            ] satisfies ChangeFeedEvent[];
            for (const frame of frames) feed.publish(frame);
            for (const [client, offset] of [
                [worker, 3],
                [legacy, 3],
                [later, 2],
            ] as const) {
                for (const [index, frame] of frames.entries())
                    expect(await frameAt(client, offset + index)).toEqual(frame);
            }
            worker.ws.close();
            await worker.closed;
            expect(await frameAt(legacy, 7)).toEqual({ type: "clients", clients: [] });
            expect(await frameAt(later, 6)).toEqual({ type: "clients", clients: [] });
        } finally {
            for (const client of observers) client.ws.terminate();
            sockets.close();
        }
    });

    it("resolves the newest live registration's name, including re-registration, empty names and departure", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
        const { sockets, url } = await host(async () => true);
        const first = connect(url);
        const second = connect(url);
        const observer = connect(url);
        const clients = [first, second, observer];
        try {
            for (const client of clients) await frameAt(client, 0);
            expect(sockets.clientName("desk")).toBeUndefined();
            const register = async (client: Client, name: string) => {
                client.ws.send(JSON.stringify({ type: "register", clientId: "desk", name, worker: true }));
                await delivered(client);
                await delivered(observer);
            };
            await register(first, "First");
            expect(sockets.clientName("desk")).toBe("First");
            expect(sockets.clientName("unknown")).toBeUndefined();
            await register(second, "Second");
            expect(sockets.clientName("desk")).toBe("Second");
            await register(first, "Renamed");
            expect(sockets.clientName("desk")).toBe("Renamed");
            await register(first, "");
            expect(sockets.clientName("desk")).toBeUndefined();

            let nextFrame = observer.frames.length;
            first.ws.close();
            await first.closed;
            await frameAt(observer, nextFrame);
            expect(sockets.clientName("desk")).toBe("Second");
            nextFrame = observer.frames.length;
            second.ws.close();
            await second.closed;
            await frameAt(observer, nextFrame);
            expect(sockets.clientName("desk")).toBeUndefined();
        } finally {
            for (const client of clients) client.ws.terminate();
            sockets.close();
        }
    });

    it("caps presence snapshots at 64 registered clients in broadcasts and hello but resolves names beyond the cap", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
        const { sockets, url } = await host(async () => true);
        const clients: Client[] = [];
        try {
            const observer = connect(url);
            clients.push(observer);
            await frameAt(observer, 0);
            for (let index = 0; index < 65; index++) {
                const client = connect(url);
                clients.push(client);
                await frameAt(client, 0);
                client.ws.send(
                    JSON.stringify({
                        type: "register",
                        clientId: `tab-${index}`,
                        name: `Worker ${index}`,
                        worker: true,
                    }),
                );
                await delivered(client);
                await delivered(observer);
                const frame = observer.frames.at(-1)!;
                expect(frame.type).toBe("clients");
                if (frame.type !== "clients") throw new Error("Expected a presence snapshot");
                expect(frame.clients).toHaveLength(Math.min(index + 1, 64));
                expect(new Set(frame.clients.map((entry) => entry.clientId)).size).toBe(frame.clients.length);
                expect(frame.clients.every((entry) => /^tab-\d+$/.test(entry.clientId))).toBe(true);
            }
            const later = connect(url);
            clients.push(later);
            const hello = await frameAt(later, 0);
            expect(hello).toMatchObject({
                type: "hello",
                clients: (observer.frames.at(-1) as Extract<EventFeedFrame, { type: "clients" }>).clients,
            });
            expect(hello).toMatchObject({
                clients: expect.not.arrayContaining([expect.objectContaining({ clientId: "tab-0" })]),
            });
            expect(sockets.clientName("tab-0")).toBe("Worker 0");
        } finally {
            for (const client of clients) client.ws.terminate();
            sockets.close();
        }
    });

    it("refuses (503) a socket whose authorization finished after `close()`", async () => {
        let finish!: (ok: boolean) => void;
        const snapshot = vi.fn(() => []);
        const { sockets, url } = await host(() => new Promise<boolean>((resolve) => (finish = resolve)), snapshot);
        const client = connect(url);
        await waitFor(() => finish !== undefined);
        sockets.close();
        finish(true);
        expect(await client.opened).toBe(503);
        expect(snapshot).not.toHaveBeenCalled();
        expect(client.frames).toEqual([]);
    });

    it("drops a feed transport that fails while authorization is pending", async () => {
        const sockets = createEventSockets({
            feed: createChangeFeed(),
            epoch: () => "E",
            authorize: async () => ({ expiresAt: null }),
            streaming: () => [],
            memoryTasks: () => [],
        });
        const transport = new Duplex();
        const write = vi.spyOn(transport, "write");
        try {
            const req = { url: "/api/events/ws", headers: {} } as http.IncomingMessage;
            expect(sockets.handleUpgrade(req, transport, Buffer.alloc(0))).toBe(true);
            expect(transport.listenerCount("error")).toBeGreaterThan(0);
            transport.emit("error", new Error("connection lost"));
            expect(transport.destroyed).toBe(true);
            await Promise.resolve();
            expect(write).not.toHaveBeenCalled();
        } finally {
            transport.destroy();
            sockets.close();
        }
    });

    it("leaves another path untouched", async () => {
        const { sockets } = await host(async () => true);
        const req = { url: "/api/generations/x/ws", headers: {} } as http.IncomingMessage;
        const socket = { write: vi.fn(), destroy: vi.fn() };
        expect(sockets.handleUpgrade(req, socket as never, Buffer.alloc(0))).toBe(false);
        expect(socket.write).not.toHaveBeenCalled();
        expect(socket.destroy).not.toHaveBeenCalled();
    });

    it("terminates a socket whose `send` throws and still delivers the frame to the sockets after it", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        const { feed, sockets, url } = await host(async () => true);
        // Finish each upgrade in order so the first send targets a known client.
        const clients: Client[] = [];
        for (let i = 0; i < 3; i++) {
            const client = connect(url);
            clients.push(client);
            expect(await client.opened).toBe("open");
            await frameAt(client, 0);
        }
        // Server sockets share the client class: the fan-out's first `send` (the first socket to
        // connect) throws, the others go through.
        const send = vi.spyOn(WsClient.prototype, "send").mockImplementationOnce(() => {
            throw new Error("send failed");
        });
        try {
            expect(() => feed.publish({ type: "epoch", epoch: "F" })).not.toThrow();
        } finally {
            send.mockRestore();
        }
        const [failed, ...others] = clients;
        for (const client of others) {
            await delivered(client);
            expect(client.frames.slice(1)).toEqual([{ type: "epoch", epoch: "F" }]);
        }
        expect(await failed.closed).toBe(1006);
        expect(failed.frames).toEqual([
            { type: "hello", rerollInPlace: true, epoch: "E", streaming: [], memoryTasks: [], clients: [] },
        ]);
        await waitFor(() => vi.getTimerCount() === 2);
        expectShutdownCloses(sockets, 2);
        for (const client of others) expect(await client.closed).toBe(1001);
    });

    async function mockFeed(expiresAt: number | null) {
        const feed = createChangeFeed();
        const onRegister = vi.fn();
        const sockets = createEventSockets({
            feed,
            epoch: () => "E",
            authorize: async () => ({ expiresAt }),
            onRegister,
            streaming: () => [],
            memoryTasks: () => [],
        });
        const ws = Object.assign(new EventEmitter(), {
            OPEN: WsClient.OPEN,
            readyState: WsClient.OPEN as number,
            bufferedAmount: 0,
            send: vi.fn<(text: string) => void>(),
            close: vi.fn<(code: number) => void>(() => {
                ws.readyState = WsClient.CLOSED;
                ws.emit("close");
            }),
            terminate: vi.fn(),
        });
        const transport = new Duplex({
            read() {},
            write(_data, _encoding, done) {
                done();
            },
        });
        const attached = withResolvers<void>();
        const upgrade = vi
            .spyOn(WebSocketServer.prototype, "handleUpgrade")
            .mockImplementationOnce((req, _socket, _head, callback) => {
                callback(ws as unknown as WsClient, req);
                attached.resolve();
            });
        try {
            expect(
                sockets.handleUpgrade(
                    { url: "/api/events/ws?risu-auth=t", headers: {} } as http.IncomingMessage,
                    transport,
                    Buffer.alloc(0),
                ),
            ).toBe(true);
            await attached.promise;
            ws.send.mockClear();
        } finally {
            upgrade.mockRestore();
        }
        const cleanup = () => {
            sockets.close();
            transport.destroy();
        };
        return { ws, sockets, feed, onRegister, cleanup };
    }

    it("checks the deadline even when a busy event loop delays the timer", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        const deadline = Date.now() + 1_000;
        const { ws, sockets, feed, onRegister, cleanup } = await mockFeed(deadline);
        const register = JSON.stringify({
            type: "register",
            clientId: "desk",
            name: "Desk",
            worker: false,
            host: true,
        });
        try {
            ws.emit("message", register, false);
            expect(sockets.isHost("desk")).toBe(true);
            ws.send.mockClear();

            vi.setSystemTime(deadline);
            const frame = { type: "epoch", epoch: "F" } satisfies ChangeFeedEvent;
            feed.publish(frame);
            ws.emit("message", register, false);
            expect(sockets.isHost("desk")).toBe(false);
            expect(sockets.clientName("desk")).toBeUndefined();
            expect(sockets.sendToClient("desk", frame)).toBe(false);
            expect(onRegister).toHaveBeenCalledTimes(1);
            expect(ws.send).not.toHaveBeenCalled();

            // Expiry must drop the socket before its close handshake finishes.
            ws.close.mockImplementationOnce(() => {});
            vi.advanceTimersToNextTimer();
            expect(ws.close).toHaveBeenCalledExactlyOnceWith(1000);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            cleanup();
        }
        expect(ws.close).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("sends an accepted feed frame larger than 64 KiB as one complete JSON message", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        const { feed, ws, cleanup } = await mockFeed(null);
        const resources = ["a", "b"].map((id, index) => ({
            kind: "notes",
            id,
            revision: `E:${index + 1}:2`,
            patch: { baseRevision: `E:${index + 1}:1`, set: { text: "x".repeat(32 * 1024) }, remove: [] },
        }));
        const frame: ChangeFeedEvent = {
            type: "change",
            epoch: "E",
            changes: { resources, chats: [], chatOrders: [] },
        };
        const text = JSON.stringify(frame);
        try {
            for (const { patch } of resources) expect(Buffer.byteLength(JSON.stringify(patch))).toBeLessThan(64 * 1024);
            expect(Buffer.byteLength(text)).toBeGreaterThan(64 * 1024);
            feed.publish(frame);
            expect(ws.send).toHaveBeenCalledTimes(1);
            expect(ws.send.mock.calls[0][0]).toBe(text);
            expect(ws.terminate).not.toHaveBeenCalled();
            expect(ws.readyState).toBe(WsClient.OPEN);
        } finally {
            cleanup();
        }
    });

    it("admits non-hello frames by UTF-8 bytes, including exactly 4 MiB, without queuing rejected frames", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
        // The broadcast frames; the addressed remote-command frames are sent by `sendToClient`, not the feed.
        const frames: Exclude<EventFeedFrame, { type: "remoteCommand" | "remoteCommandState" }>[] = [
            {
                type: "change",
                epoch: "E",
                changes: {
                    resources: [
                        {
                            kind: "notes",
                            id: "n",
                            revision: "r2",
                            patch: { baseRevision: "r1", set: { text: "€한😀" }, remove: [] },
                        },
                    ],
                    chats: [],
                    chatOrders: [],
                },
            },
            {
                type: "memoryTask",
                epoch: "E",
                characterId: "한",
                chatId: "k",
                status: { taskId: "t", state: "queued", done: 0, total: 0 },
            },
            { type: "epoch", epoch: "새 epoch" },
            {
                type: "generation",
                epoch: "E",
                state: "running",
                jobId: "job",
                characterId: "한",
                chatId: "k",
                kind: "command",
                clientId: "creator",
                startedAt: 100,
                at: 120,
                stage: "generating",
            },
            { type: "ping", ts: 15_000 },
        ];
        for (const frame of frames) {
            vi.setSystemTime(0);
            const { feed, sockets, url } = await host(async () => true);
            const clients: Client[] = [];
            // Connect in order so the rejected socket is first in the fan-out.
            for (let i = 0; i < 3; i++) {
                const client = connect(url);
                clients.push(client);
                await frameAt(client, 0);
            }
            const text = JSON.stringify(frame);
            const bytes = Buffer.byteLength(text);
            const over = admissionBytes - bytes + 1;
            if (frame.type !== "ping") {
                expect(bytes).toBeGreaterThan(text.length);
                expect(over + text.length).toBeLessThanOrEqual(admissionBytes);
            }
            // ws counts buffered strings in UTF-16 code units. Control its getter instead of
            // relying on real buffering; both the server and clients use this class.
            const buffered = vi
                .spyOn(WsClient.prototype, "bufferedAmount", "get")
                .mockReturnValueOnce(over)
                .mockReturnValueOnce(admissionBytes - bytes)
                .mockReturnValue(0);
            const send = vi.spyOn(WsClient.prototype, "send");
            const terminate = vi.spyOn(WsClient.prototype, "terminate");
            try {
                if (frame.type === "ping") vi.advanceTimersByTime(15_000);
                else if (frame.type !== "hello" && frame.type !== "clients") feed.publish(frame);
                expect(
                    send.mock.calls.map(([data]) => data),
                    frame.type,
                ).toEqual([text, text]);
                expect(terminate, frame.type).toHaveBeenCalledTimes(1);
                expect(terminate.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]);
                expect(await clients[0].closed).toBe(1006);
                expect(clients[0].frames).toEqual([
                    { type: "hello", rerollInPlace: true, epoch: "E", streaming: [], memoryTasks: [], clients: [] },
                ]);
                for (const client of clients.slice(1)) {
                    expect(await frameAt(client, 1)).toEqual(frame);
                    expect(client.ws.readyState).toBe(WsClient.OPEN);
                }
            } finally {
                buffered.mockRestore();
                send.mockRestore();
                terminate.mockRestore();
                for (const client of clients) client.ws.terminate();
                sockets.close();
            }
        }
    });

    it("admits hello on bufferedAmount alone even when its own bytes would exceed 4 MiB", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        const { sockets, url } = await host(async () => true);
        const buffered = vi.spyOn(WsClient.prototype, "bufferedAmount", "get").mockReturnValue(admissionBytes);
        const send = vi.spyOn(WsClient.prototype, "send");
        const clients: Client[] = [];
        try {
            const admitted = connect(url);
            clients.push(admitted);
            const hello = {
                type: "hello",
                rerollInPlace: true,
                epoch: "E",
                streaming: [],
                memoryTasks: [],
                clients: [],
            };
            expect(admissionBytes + Buffer.byteLength(JSON.stringify(hello))).toBeGreaterThan(admissionBytes);
            expect(await frameAt(admitted, 0)).toEqual(hello);
            expect(admitted.ws.readyState).toBe(WsClient.OPEN);

            buffered.mockReturnValue(admissionBytes + 1);
            send.mockClear();
            const rejected = connect(url);
            clients.push(rejected);
            expect(await rejected.closed).toBe(1006);
            expect(send).not.toHaveBeenCalled();
            expect(rejected.frames).toEqual([]);
        } finally {
            buffered.mockRestore();
            send.mockRestore();
            for (const client of clients) client.ws.terminate();
            sockets.close();
        }
    });

    it("pings every 15 s, publishes `epoch` frames, and forgets a closed socket and its timer", async () => {
        vi.useFakeTimers({ now: 0, toFake: ["Date", "setInterval", "clearInterval"] });
        const { feed, sockets, url } = await host(async () => true);
        const client = connect(url);
        expect(await client.opened).toBe("open");
        expect(await frameAt(client, 0)).toEqual({
            type: "hello",
            rerollInPlace: true,
            epoch: "E",
            streaming: [],
            memoryTasks: [],
            clients: [],
        });
        vi.advanceTimersByTime(15_000);
        feed.publish({ type: "epoch", epoch: "F" });
        vi.advanceTimersByTime(15_000);
        await delivered(client);
        expect(client.frames.slice(1)).toEqual([
            { type: "ping", ts: 15_000 },
            { type: "epoch", epoch: "F" },
            { type: "ping", ts: 30_000 },
        ]);
        client.ws.close();
        await client.closed;
        await waitFor(() => vi.getTimerCount() === 0);
        expectShutdownCloses(sockets, 0);
    });

    it("a frame published while another is being sent reaches every socket after it, as its own `memoryTask` frame", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        const { feed, url } = await host(async () => true);
        const clients = [connect(url), connect(url)];
        for (const client of clients) {
            expect(await client.opened).toBe("open");
            await frameAt(client, 0);
        }
        const nested = {
            type: "memoryTask",
            epoch: "E",
            characterId: "c",
            chatId: "k",
            status: { taskId: "t1", state: "queued", done: 0, total: 0 },
        } as const;
        // Server sockets share the client class: the fan-out's first `send` (the first socket) publishes
        // another event before the first frame reached the second socket.
        const original = WsClient.prototype.send;
        const send = vi.spyOn(WsClient.prototype, "send").mockImplementationOnce(function (this: WsClient, ...args) {
            feed.publish(nested);
            return (original as (...a: unknown[]) => void).apply(this, args);
        });
        try {
            feed.publish({ type: "epoch", epoch: "F" });
        } finally {
            send.mockRestore();
        }
        for (const client of clients) {
            await delivered(client);
            expect(client.frames.slice(1)).toEqual([{ type: "epoch", epoch: "F" }, nested]);
        }
    });

    it("omits a failed digest while keeping the hello snapshots and the socket usable", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        const status: MemoryTaskEntry = {
            characterId: "c",
            chatId: "k",
            status: { taskId: "t", state: "running", done: 0, total: 1 },
        };
        const { feed, sockets, url } = await host(
            async () => true,
            () => [status],
            () => {
                throw new Error("digest failed");
            },
        );
        const client = connect(url);
        try {
            expect(await frameAt(client, 0)).toEqual({
                type: "hello",
                rerollInPlace: true,
                epoch: "E",
                streaming: [],
                memoryTasks: [status],
                clients: [],
            });
            expect(client.ws.readyState).toBe(WsClient.OPEN);
            feed.publish({ type: "epoch", epoch: "F" });
            expect(await frameAt(client, 1)).toEqual({ type: "epoch", epoch: "F" });
        } finally {
            client.ws.terminate();
            sockets.close();
            logged.mockRestore();
        }
    });

    it.each([
        { name: "the build ID is known", build: () => "server-build", expected: "server-build" },
        { name: "the build is null", build: () => null, expected: undefined },
        { name: "the build is empty", build: () => "", expected: undefined },
        {
            name: "reading the build throws",
            build: () => {
                throw new Error("build unavailable");
            },
            expected: undefined,
        },
    ])("sets hello's build and keeps the socket usable when $name", async ({ build, expected }) => {
        const { feed, sockets, url } = await host(async () => true, undefined, undefined, undefined, undefined, build);
        const client = connect(url);
        try {
            const hello = await frameAt(client, 0);
            expect(hello.type).toBe("hello");
            if (expected === undefined) expect(hello).not.toHaveProperty("build");
            else expect(hello).toHaveProperty("build", expected);
            feed.publish({ type: "epoch", epoch: "F" });
            expect(await frameAt(client, 1)).toEqual({ type: "epoch", epoch: "F" });
        } finally {
            client.ws.terminate();
            sockets.close();
        }
    });

    it("closes a socket with 1011 and no frame when the memory task snapshot throws, logging no detail", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            const { sockets, url } = await host(
                async () => true,
                () => {
                    throw new Error("registry detail");
                },
            );
            const client = connect(url);
            expect(await client.opened).toBe("open");
            expect(await client.closed).toBe(1011);
            expect(client.frames).toEqual([]);
            expectShutdownCloses(sockets, 0);
            expect(error).toHaveBeenCalledTimes(1);
            expect(error.mock.calls[0].join(" ")).not.toContain("registry detail");
        } finally {
            error.mockRestore();
        }
    });
});

describe("revisionDigest", () => {
    const rows: ResourceRevisionListing = {
        epoch: "epoch",
        resources: [
            { kind: "c", id: "k", revision: "r" },
            { kind: "ui", id: "main", revision: "s" },
        ],
        chats: [
            { characterId: "c", id: "k", revision: "r" },
            { characterId: "d", id: "j", revision: "s" },
        ],
        chatOrders: [
            { characterId: "c", revision: "r" },
            { characterId: "d", revision: "s" },
        ],
    };
    it("is order independent and has exactly 32 lowercase hexadecimal digits", () => {
        const digest = revisionDigest(rows);
        expect(digest).toMatch(/^[0-9a-f]{32}$/);
        expect(
            revisionDigest({
                ...rows,
                resources: [...rows.resources].reverse(),
                chats: [...rows.chats].reverse(),
                chatOrders: [...rows.chatOrders].reverse(),
            }),
        ).toBe(digest);
        expect(revisionDigest({ epoch: "", resources: [], chats: [], chatOrders: [] })).toMatch(/^[0-9a-f]{32}$/);
    });
    it.each<[string, (listing: ResourceRevisionListing) => void]>([
        [
            "epoch",
            (value) => {
                value.epoch = "other";
            },
        ],
        [
            "resource membership",
            (value) => {
                value.resources.pop();
            },
        ],
        [
            "resource kind",
            (value) => {
                value.resources[0].kind = "other";
            },
        ],
        [
            "resource id",
            (value) => {
                value.resources[0].id = "other";
            },
        ],
        [
            "resource revision",
            (value) => {
                value.resources[0].revision = "other";
            },
        ],
        [
            "chat membership",
            (value) => {
                value.chats.pop();
            },
        ],
        [
            "chat character id",
            (value) => {
                value.chats[0].characterId = "other";
            },
        ],
        [
            "chat id",
            (value) => {
                value.chats[0].id = "other";
            },
        ],
        [
            "chat revision",
            (value) => {
                value.chats[0].revision = "other";
            },
        ],
        [
            "order membership",
            (value) => {
                value.chatOrders.pop();
            },
        ],
        [
            "order character id",
            (value) => {
                value.chatOrders[0].characterId = "other";
            },
        ],
        [
            "order revision",
            (value) => {
                value.chatOrders[0].revision = "other";
            },
        ],
        [
            "row category",
            (value) => {
                const resource = value.resources.pop()!;
                value.chats.push({ characterId: resource.kind, id: resource.id, revision: resource.revision });
            },
        ],
    ])("changes when only %s changes", (_label, change) => {
        const changed = structuredClone(rows);
        change(changed);
        expect(revisionDigest(changed)).not.toBe(revisionDigest(rows));
    });
});
