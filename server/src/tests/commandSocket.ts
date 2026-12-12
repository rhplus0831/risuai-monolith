import { onTestFinished } from "vitest";
import { WebSocket } from "ws";
import type {
    CallbackPayloads,
    ChannelAnswer,
    GenerationCallbackEvent,
    GenerationEvent,
    GenerationQuestionEvent,
    GenerationTerminalEvent,
} from "../../../shared/jobs.ts";

type Callback = {
    [K in keyof CallbackPayloads]: GenerationCallbackEvent & { name: K; payload: CallbackPayloads[K] };
}[keyof CallbackPayloads];
type Reply<T = ChannelAnswer> = T extends ChannelAnswer ? Omit<T, "type" | "id"> : never;
type Responder<T> = (event: T) => Reply | Promise<Reply>;
export type CommandResponders = { question?: Responder<GenerationQuestionEvent>; callback?: Responder<Callback> };

/** Follow one owner attachment. A closed transport or failed responder cannot stand in for a job terminal. */
export async function followCommandSocket(url: string, responders: CommandResponders = {}) {
    const socket = new WebSocket(url);
    const events: GenerationEvent[] = [];
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    onTestFinished(async () => {
        if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
        await closed;
    });

    try {
        const terminal = await new Promise<GenerationTerminalEvent>((resolve, reject) => {
            socket.on("error", reject);
            socket.once("close", (code) =>
                reject(new Error(`The owner socket closed without a terminal event (${code})`)),
            );
            socket.on("message", async (data) => {
                try {
                    const event = JSON.parse(String(data)) as GenerationEvent;
                    if (event.type === "ping") return;
                    events.push(event);
                    if (event.type === "done" || event.type === "error") return resolve(event);
                    if (event.type !== "question" && event.type !== "callback") return;
                    const answer =
                        event.type === "question"
                            ? await responders.question?.(event)
                            : await responders.callback?.(event as Callback);
                    if (!answer) throw new Error(`Unexpected ${event.type} from command job`);
                    socket.send(JSON.stringify({ type: "answer", id: event.id, ...answer }), (error) => {
                        if (error) reject(error);
                    });
                } catch (error) {
                    reject(error);
                }
            });
        });
        return { terminal, events };
    } finally {
        socket.close();
        await closed;
    }
}
