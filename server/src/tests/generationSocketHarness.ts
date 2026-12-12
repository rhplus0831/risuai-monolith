import type http from "node:http";
import { serve } from "@hono/node-server";
import { afterAll, afterEach, beforeAll, expect, vi } from "vitest";
import { WebSocket as WsClient } from "ws";
import type { ChatOp } from "../../../shared/chats.ts";
import type { GenerationEvent } from "../../../shared/jobs.ts";
import type { RunningJob } from "../jobs/generationJobs.ts";
import { allowListenerOrigin, createSigner, createTestServer, json } from "./testSupport.ts";

// The generation job routes and the owner socket (`server/src/routes/generations.ts`,
// `generationJobs.handleUpgrade`) on a real listening server, with a fake runner driven by the test,
// beside the live-update socket on the same upgrade dispatcher. The registry's in-process contracts
// are in `generationJobs*.test.ts`; the client transport in `src/ts/network/generationJobs.test.ts`.

export const ref = { characterId: "c", chatId: "k" };
export const m = (id: string, data = "", role: "user" | "char" = "user") => ({ role, data, chatId: id });
export const group = (baseRevision: string | null, ops: ChatOp[]) => ({ ...ref, baseRevision, ops });
export const checkpoint = (seq: number, text: string, final = false, generationId = "g1"): ChatOp => ({
    op: "setText",
    id: "r",
    text,
    generation: { id: generationId, seq, final },
});

export let server: ReturnType<typeof createTestServer>;
let node: http.Server | undefined;
export let base = "";
export let epoch = "";
export let signer: Awaited<ReturnType<typeof createSigner>>;
export let bound = { presetId: "", modelPresetId: "", personaId: "" };

type StepResult = void | "end";
type Step = (job: RunningJob) => StepResult | Promise<StepResult>;
const steps: Step[] = [];
const runners: Promise<void>[] = [];
const waiting = new Set<() => void>();
let closing = false;

/** Schedule the next action, including before the job starts. */
export function step(action: Step) {
    steps.push(action);
    waiting.values().next().value?.();
}

async function runSteps(job: RunningJob) {
    while (!closing && !job.signal.aborted) {
        const action = steps.shift();
        if (action) {
            if ((await action(job)) === "end") return;
            continue;
        }
        // An abort must release only this job, even when a second job is also waiting.
        await new Promise<void>((resolve) => {
            const resume = () => {
                job.signal.removeEventListener("abort", resume);
                waiting.delete(resume);
                resolve();
            };
            waiting.add(resume);
            job.signal.addEventListener("abort", resume);
        });
    }
}

function runner(job: RunningJob) {
    const run = runSteps(job);
    runners.push(run);
    return run;
}

export async function waitForRunners() {
    await Promise.all(runners);
}

export async function closeServer() {
    const listener = node;
    if (!listener) return;
    node = undefined;
    closing = true;
    steps.length = 0;
    try {
        const closed = server.close();
        // A test can emit a terminal directly. Ended jobs receive no shutdown abort.
        for (const resume of waiting) resume();
        await closed;
        await waitForRunners();
    } finally {
        runners.length = 0;
        listener.closeAllConnections();
        await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
}

beforeAll(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterAll(() => vi.restoreAllMocks());
afterEach(async () => {
    try {
        await closeServer();
    } finally {
        vi.useRealTimers();
    }
});

export async function listen() {
    closing = false;
    server = createTestServer({ password: "pw", generationRunner: runner });
    const started = serve({ fetch: server.app.fetch, port: 0, hostname: "127.0.0.1" }) as http.Server;
    node = started;
    await new Promise<void>((resolve) => started.once("listening", () => resolve()));
    base = allowListenerOrigin(started);
    server.context.attachWebSocket(started);
    signer = await createSigner();
    await fetch(`${base}/api/login`, json({ password: "pw", publicKey: signer.publicJwk }));
    epoch = ((await (await request("/api/resources/ui", {}, { epoch: null })).json()) as { epoch: string }).epoch;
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
                    ...ref,
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                name: "K",
                                modelPresetId: bound.modelPresetId,
                                promptPresetId: bound.presetId,
                                bindedPersona: bound.personaId,
                                message: [m("u", "hi"), m("r", "", "char")],
                            },
                        },
                    ],
                },
            ],
        }),
    );
    expect(seeded.status).toBe(200);
    return started;
}

export async function request(
    url: string,
    init: RequestInit = {},
    options: { epoch?: string | null; jwt?: string } = {},
) {
    const headers: Record<string, string> = {
        "risu-auth": options.jwt ?? (await signer.jwt()),
        ...((init.headers as Record<string, string>) ?? {}),
    };
    const value = options.epoch === undefined ? epoch : options.epoch;
    if (value !== null) {
        headers["x-resource-epoch"] = value;
    }
    return fetch(`${base}${url}`, { ...init, headers });
}
export const revision = async () => {
    const res = await request(
        "/api/resources/read",
        json({ chats: [{ characterId: ref.characterId, id: ref.chatId }] }),
    );
    expect(res.status).toBe(200);
    return (
        (await res.json()) as {
            chats: { revision: string; data: { message: { chatId: string; data: string }[] } }[];
        }
    ).chats[0];
};
export const context = async (input = "") => ({
    ...ref,
    ...bound,
    input,
    chatRevision: (await revision()).revision,
});
export const create = async (body: Record<string, unknown>, options: { epoch?: string | null } = {}) => {
    const res = await request("/api/generations", json(body), options);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
export const createOk = async (kind = "send", clientId = "tab") => {
    // A command job carries what it runs; the route refuses `command` on any other kind.
    const command = kind === "command" ? { command: { type: "button", data: "" } } : {};
    const res = await create({ kind, context: await context(), clientId, ...command });
    expect(res.status).toBe(200);
    return res.body.jobId as string;
};

export type Followed = { events: GenerationEvent[]; closed: Promise<number>; ws: WsClient; fence(): Promise<void> };
/**
 * Opens the owner socket. It closes itself at the terminal (`done` or `error`) unless `keepOpen`;
 * `fence` resolves once every frame the server sent before it is in `events`.
 */
export async function follow(
    jobId: string,
    options: { clientId?: string; token?: string; attach?: number; keepOpen?: boolean; ticket?: string } = {},
): Promise<Followed> {
    const token = options.token ?? (await signer.jwt());
    const query =
        `?risu-auth=${encodeURIComponent(token)}&clientId=${encodeURIComponent(options.clientId ?? "tab")}` +
        (options.attach === undefined ? "" : `&attach=${options.attach}`) +
        (options.ticket ? `&ticket=${options.ticket}` : "");
    const ws = new WsClient(`${base.replace("http", "ws")}/api/generations/${jobId}/ws${query}`);
    const events: GenerationEvent[] = [];
    const opened = new Promise<void>((resolve) => ws.once("open", () => resolve()));
    const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));
    ws.on("message", (data) => {
        const event = JSON.parse(String(data)) as GenerationEvent;
        if (event.type !== "ping") {
            events.push(event);
        }
        if (!options.keepOpen && (event.type === "done" || event.type === "error")) {
            ws.close();
        }
    });
    ws.on("error", () => {});
    // Attached (the snapshot is on its way) or refused: emits after this cannot race the handshake.
    await Promise.race([opened, closed]);
    // The server answers a ping after the frames it sent before reading it, the attach batch included.
    const fence = () =>
        new Promise<void>((resolve, reject) => {
            if (ws.readyState !== WsClient.OPEN) {
                reject(new Error("fence: the socket is not open"));
                return;
            }
            const closed = () => reject(new Error("fence: the socket closed before the pong"));
            ws.once("close", closed);
            ws.once("pong", () => {
                ws.off("close", closed);
                resolve();
            });
            ws.ping();
        });
    return { events, closed, ws, fence };
}
