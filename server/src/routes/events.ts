import type http from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import {
    EVENT_FEED_PATH,
    MAX_FEED_CLIENT_NAME,
    MAX_FEED_CLIENTS,
    type ChatStreamingSnapshot,
    type EventFeedFrame,
    type FeedClient,
    type GenerationProgressEntry,
    type HandoffOffer,
    type MemoryTaskEntry,
    type TranslationProgressEntry,
} from "../../../shared/events.ts";
import type { ChangeFeed, ChangeFeedEvent } from "../data/changeFeed.ts";
import { isValidResourceId } from "../data/resourceStore.ts";

const HEARTBEAT_MS = 15_000;
/**
 * How far behind a socket may fall. A frame other than the `hello` is sent only while the socket's
 * `bufferedAmount` plus the frame's payload bytes (its text's UTF-8 length: this server does not
 * enable permessage-deflate) stays within this; otherwise the socket is closed before the frame is
 * queued, and its client reconnects and reconciles. ws's `bufferedAmount` also counts the queued
 * frame headers (2 to 10 bytes a frame), which the admission leaves out, so an admitted frame can
 * leave it one header above this. It counts a queued text by its UTF-16 length (Node's count for a
 * string written to a socket), which is never more than the UTF-8 bytes admitted for it.
 */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

/**
 * The live-update socket (`/api/events/ws`): every committed change the resource store
 * publishes goes to every connected client as refs and revisions (`shared/events.ts`). The handshake
 * needs a JWT (`risu-auth` query or header), never the raw password. An active socket can advance
 * its verified deadline before expiry with a text `auth` message (`authorize`); otherwise it loses
 * its presence and closes with `1000` at expiry so the tab reconnects with fresh authorization. Optional `proto` is a finite
 * non-negative integer logged on connection without content (absent or invalid: none);
 * the number never changes admission or behavior. On connect the socket sends
 * `hello` with the epoch, current generation locks (`streaming`), and every chat's memory task
 * status (`memoryTasks`), open handoff offers (`handoffs`), running job progress (`generations`),
 * running translations (`translations`), registered clients (`clients`), and an optional
 * revision-listing `digest`, all sampled synchronously
 * before adding the socket and sending hello.
 * A text `register` message sets this socket's presence. The newest registration per client id wins;
 * names use at most 64 UTF-16 units and the list keeps the newest 64 clients. Join, leave and change
 * publish the list through the same queue as feed events. Unregistered sockets still receive broadcasts.
 * `clientName` reads the newest registration for any client id, including those outside the published
 * list; an empty name or no registration returns undefined, without falling back to an older name.
 * `isHost` and `sendToClient` use that same newest registration, with no fallback to an older host
 * or socket. Addressed frames use `send` and its UTF-8 admission check, never the broadcast queue.
 * A client reconciles from its advertised map when the digest matches, otherwise from a log replay or
 * a fetched revision listing.
 * A failed `digest` logs only the error name (or the type of a non-Error throw) and omits only that
 * field. The optional change-log `cursor` and served `build` are sampled in the same step and omitted
 * on failure like `digest`. Failure of any other hello snapshot closes the socket with 1011.
 * Every published event goes to every socket in publication order, also one published
 * while another is being sent; a socket too far behind to take a frame (`MAX_BUFFERED_BYTES`) is
 * terminated before it is queued, and the other sockets still receive the frame. Sockets are not
 * tracked by the snapshot manager and not gated by maintenance: a restore publishes `epoch`, which
 * reloads the clients.
 */
export function createEventSockets(options: {
    feed: ChangeFeed;
    epoch: () => string;
    /** Absolute deadline in milliseconds, or null for the loopback bypass. */
    authorize: (token: string | undefined) => Promise<{ expiresAt: number | null } | false>;
    /** Every chat's current generation locks, for `hello`, read synchronously. */
    streaming: () => ChatStreamingSnapshot[];
    /** Every chat's memory task status, for `hello`. */
    memoryTasks: () => MemoryTaskEntry[];
    /** Digest of the revision listing, sampled synchronously with the other hello snapshots. */
    digest?: () => string;
    /** Committed log high-water cursor, sampled synchronously with the digest. */
    cursor?: () => number;
    /** Formatted build ID of the served client, when known. */
    build?: () => string | null;
    /** Open handoff offers, sampled with the other hello snapshots. */
    handoffs?: () => HandoffOffer[];
    /** Content-free running job progress, sampled synchronously with the other hello snapshots. */
    generations?: () => GenerationProgressEntry[];
    /** Content-free running translations, sampled synchronously with the other hello snapshots. */
    translations?: () => TranslationProgressEntry[];
    /** After presence is stored and published; failures are logged without closing the socket. */
    onRegister?: (client: FeedClient) => void;
}) {
    const { feed, epoch, authorize, streaming, memoryTasks, digest } = options;
    const wsServer = new WebSocketServer({ noServer: true, maxPayload: 4096 });
    const sockets = new Map<WebSocket, { expiresAt: number | null; drop: () => void }>();
    const registrations = new Map<WebSocket, FeedClient>();
    let clients: FeedClient[] = [];
    let closed = false;

    // Socket callbacks can run before a due timer, including after a process suspension.
    function active(ws: WebSocket): boolean {
        const entry = sockets.get(ws);
        return !!entry && (entry.expiresAt === null || Date.now() < entry.expiresAt);
    }

    /**
     * Sends a frame's text, or terminates the socket instead of queuing it when its `bufferedAmount`
     * plus `bytes` (the text's UTF-8 length, measured once per frame by the caller) passes
     * `MAX_BUFFERED_BYTES`; a frame that reaches it exactly is sent. Without `bytes` (the `hello`) only
     * `bufferedAmount` is compared.
     */
    function send(ws: WebSocket, text: string, bytes = 0) {
        if (ws.readyState !== ws.OPEN || !active(ws)) {
            return;
        }
        if (ws.bufferedAmount + bytes > MAX_BUFFERED_BYTES) {
            ws.terminate();
            return;
        }
        // A throw must not skip the sockets after this one in the fan-out: this socket is closed
        // instead, and its client reconnects and reconciles.
        try {
            ws.send(text);
        } catch {
            ws.terminate();
        }
    }

    function frameOf(event: ChangeFeedEvent): EventFeedFrame {
        switch (event.type) {
            case "change":
                return {
                    type: "change",
                    epoch: event.epoch,
                    changes: event.changes,
                    ...(event.cursor !== undefined ? { cursor: event.cursor } : {}),
                    ...(event.streaming ? { streaming: event.streaming } : {}),
                };
            case "memoryTask":
                return {
                    type: "memoryTask",
                    epoch: event.epoch,
                    characterId: event.characterId,
                    chatId: event.chatId,
                    status: event.status,
                };
            case "handoff":
            case "generation":
            case "translation":
                return { ...event };
            case "epoch":
                return { type: "epoch", epoch: event.epoch };
        }
    }

    // A frame published while another is being sent waits until the current one reached every socket
    // (`server/src/data/changeFeed.ts` queues nested publications). A frame's UTF-8 length is measured
    // once, for every socket.
    const outgoing: string[] = [];
    let fanningOut = false;
    function broadcast(text: string) {
        outgoing.push(text);
        if (fanningOut) {
            return;
        }
        fanningOut = true;
        try {
            while (outgoing.length > 0) {
                const text = outgoing.shift()!;
                const bytes = Buffer.byteLength(text);
                for (const ws of sockets.keys()) {
                    send(ws, text, bytes);
                }
            }
        } finally {
            fanningOut = false;
        }
    }
    const unsubscribe = feed.subscribe((event: ChangeFeedEvent) => broadcast(JSON.stringify(frameOf(event))));

    function currentClients() {
        const newest = new Map<string, FeedClient>();
        for (const [ws, client] of [...registrations].reverse()) {
            if (!active(ws)) continue;
            if (!newest.has(client.clientId)) newest.set(client.clientId, client);
            if (newest.size === MAX_FEED_CLIENTS) break;
        }
        return [...newest.values()];
    }

    function publishClients() {
        const next = currentClients();
        if (JSON.stringify(next) === JSON.stringify(clients)) return;
        clients = next;
        broadcast(JSON.stringify({ type: "clients", clients } satisfies EventFeedFrame));
    }

    function newestRegistration(clientId: string): [WebSocket, FeedClient] | undefined {
        return [...registrations.entries()]
            .reverse()
            .find(([ws, client]) => client.clientId === clientId && active(ws));
    }

    function attach(ws: WebSocket, proto: number | null, expiresAt: number | null) {
        console.debug(`[Live-update socket] proto=${proto ?? "none"}`);
        let ping: ReturnType<typeof setInterval> | undefined;
        let expiry: ReturnType<typeof setTimeout> | undefined;
        let refreshing = false;
        const drop = () => {
            clearInterval(ping);
            clearTimeout(expiry);
            sockets.delete(ws);
            if (registrations.delete(ws) && !closed) publishClients();
        };
        const entry: { expiresAt: number | null; drop: () => void } = { expiresAt, drop };
        ws.on("close", drop);
        ws.on("error", drop);
        ws.on("message", (data, binary) => {
            if (binary || !active(ws)) return;
            let message: unknown;
            try {
                message = JSON.parse(data.toString());
            } catch {
                return;
            }
            if (typeof message !== "object" || message === null) return;
            const frame = message as Record<string, unknown>;
            if (frame.type === "auth") {
                if (typeof frame.token !== "string" || frame.token.length === 0 || refreshing) return;
                const token = frame.token;
                refreshing = true;
                void (async () => {
                    try {
                        const authorized = await authorize(token);
                        if (
                            closed ||
                            ws.readyState !== ws.OPEN ||
                            sockets.get(ws) !== entry ||
                            !active(ws) ||
                            !authorized
                        ) {
                            return;
                        }
                        if (authorized.expiresAt === null) {
                            clearTimeout(expiry);
                            expiry = undefined;
                            entry.expiresAt = null;
                            return;
                        }
                        if (entry.expiresAt === null || authorized.expiresAt <= entry.expiresAt) {
                            return;
                        }
                        const remaining = authorized.expiresAt - Date.now();
                        if (remaining <= 0) return;
                        clearTimeout(expiry);
                        entry.expiresAt = authorized.expiresAt;
                        expiry = setTimeout(() => {
                            drop();
                            ws.close(1000);
                        }, Math.ceil(remaining));
                    } catch {
                        // Keep the existing verified deadline if authorize throws unexpectedly.
                    } finally {
                        refreshing = false;
                    }
                })();
                return;
            }
            if (
                frame.type !== "register" ||
                !isValidResourceId(frame.clientId) ||
                typeof frame.name !== "string" ||
                typeof frame.worker !== "boolean"
            )
                return;
            // Re-registering moves this socket to the newest position, including reconnect races.
            registrations.delete(ws);
            const client: FeedClient = {
                clientId: frame.clientId,
                name: frame.name.slice(0, MAX_FEED_CLIENT_NAME),
                worker: frame.worker,
                ...(typeof frame.host === "boolean" ? { host: frame.host } : {}),
            };
            registrations.set(ws, client);
            publishClients();
            try {
                if (active(ws)) options.onRegister?.(client);
            } catch (error) {
                console.error(
                    "[Live updates] registration callback failed:",
                    error instanceof Error ? error.name : typeof error,
                );
            }
        });
        let hello: string;
        try {
            const frame: Extract<EventFeedFrame, { type: "hello" }> = {
                type: "hello",
                rerollInPlace: true,
                epoch: epoch(),
                streaming: streaming(),
                memoryTasks: memoryTasks(),
                clients: currentClients(),
                ...(options.handoffs ? { handoffs: options.handoffs() } : {}),
                ...(options.generations ? { generations: options.generations() } : {}),
                ...(options.translations ? { translations: options.translations() } : {}),
            };
            try {
                if (digest) frame.digest = digest();
            } catch (error) {
                // Without the digest the client reads the listing; the other snapshots stay usable.
                console.error(
                    "[Live updates] hello digest failed:",
                    error instanceof Error ? error.name : typeof error,
                );
            }
            try {
                if (options.cursor) frame.cursor = options.cursor();
            } catch (error) {
                console.error(
                    "[Live updates] hello cursor failed:",
                    error instanceof Error ? error.name : typeof error,
                );
            }
            try {
                const build = options.build?.();
                if (typeof build === "string" && build.length > 0) frame.build = build;
            } catch (error) {
                console.error("[Live updates] hello build failed:", error instanceof Error ? error.name : typeof error);
            }
            hello = JSON.stringify(frame);
        } catch (error) {
            // A partial `hello` would hide the locks or statuses it lacks: the client reconnects instead.
            console.error("[Live updates] hello failed:", error instanceof Error ? error.name : typeof error);
            ws.close(1011);
            return;
        }
        if (expiresAt !== null) {
            // Sampling hello can take the connection past its verified deadline.
            const remaining = expiresAt - Date.now();
            if (remaining <= 0) {
                ws.close(1000);
                return;
            }
            expiry = setTimeout(() => {
                drop();
                ws.close(1000);
            }, Math.ceil(remaining));
        }
        sockets.set(ws, entry);
        // Admitted on the queued bytes alone: the hello's snapshots are not bounded, and a hello that
        // could never be admitted would have its client reconnect forever.
        send(ws, hello);
        ping = setInterval(() => {
            const text = JSON.stringify({ type: "ping", ts: Date.now() } satisfies EventFeedFrame);
            send(ws, text, Buffer.byteLength(text));
        }, HEARTBEAT_MS);
    }

    /** The `upgrade` handler for `/api/events/ws`; false, leaving the socket untouched, for any other path. */
    function handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
        let url: URL;
        try {
            url = new URL(req.url ?? "", "http://localhost");
        } catch {
            return false;
        }
        if (url.pathname !== EVENT_FEED_PATH) {
            return false;
        }
        // The HTTP server has handed off this socket, but ws cannot handle errors until upgrade.
        const closeOnError = () => socket.destroy();
        socket.on("error", closeOnError);
        void (async () => {
            try {
                const headerAuth = req.headers["risu-auth"];
                const token =
                    url.searchParams.get("risu-auth") || (Array.isArray(headerAuth) ? headerAuth[0] : headerAuth);
                const authorized = await authorize(token);
                if (socket.destroyed) return;
                if (!authorized || (authorized.expiresAt !== null && authorized.expiresAt <= Date.now())) {
                    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
                    socket.destroy();
                    return;
                }
                if (closed) {
                    socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
                    socket.destroy();
                    return;
                }
                const protocolQuery = url.searchParams.get("proto");
                const protocolNumber = protocolQuery?.trim() ? Number(protocolQuery) : NaN;
                const proto = Number.isInteger(protocolNumber) && protocolNumber >= 0 ? protocolNumber : null;
                wsServer.handleUpgrade(req, socket, head, (ws) => {
                    socket.off("error", closeOnError);
                    if (closed) {
                        ws.close(1001);
                        return;
                    }
                    attach(ws, proto, authorized.expiresAt);
                });
            } catch {
                if (socket.destroyed) return;
                socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
                socket.destroy();
            }
        })();
        return true;
    }

    return {
        handleUpgrade,

        /**
         * The newest registration's name for this client id, read synchronously without the published
         * list's cap. No registration or an empty newest name returns undefined, never an older name.
         */
        clientName(clientId: string): string | undefined {
            return newestRegistration(clientId)?.[1].name || undefined;
        },

        isHost(clientId: string): boolean {
            return newestRegistration(clientId)?.[1].host === true;
        },

        /** True means a registered socket was found, not that the frame arrived. */
        sendToClient(clientId: string, frame: EventFeedFrame): boolean {
            const registration = newestRegistration(clientId);
            if (!registration) return false;
            const text = JSON.stringify(frame);
            send(registration[0], text, Buffer.byteLength(text));
            return true;
        },

        /** Closes every socket with 1001 (going away) and refuses new ones. */
        close() {
            if (closed) {
                return;
            }
            closed = true;
            unsubscribe();
            for (const [ws, entry] of sockets) {
                entry.drop();
                ws.close(1001);
            }
            sockets.clear();
            registrations.clear();
            clients = [];
            wsServer.close();
        },
    };
}
