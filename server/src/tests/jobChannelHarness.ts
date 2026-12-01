import { vi } from "vitest";
import type { GenerationChannelEvent, GenerationHooks, HydrationReceipt } from "../../../shared/jobs.ts";
import { NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import { createChannelHub, type ChannelHub } from "../jobs/channel.ts";

export const targets = { chatRef: { chaId: "c", chatId: "k" }, presetId: "p", modelPresetId: "m", personaId: "u" };
export const receipt: HydrationReceipt = { kind: "chats", id: "k", characterId: "c", revision: "e:1:1" };
export const validHooks: GenerationHooks = {
    replacers: { beforeRequest: true, afterRequest: false },
    scripts: ["editoutput", "editinput"],
    interceptors: true,
    chatOutput: false,
    providers: [
        {
            name: "prov",
            model: {
                id: "pluginmodel:::prov",
                name: "prov",
                shortName: "prov",
                fullName: "prov",
                internalID: "pluginmodel:::prov",
                provider: 0,
                format: 0,
                flags: [1, 2],
                parameters: ["temperature"],
                tokenizer: 0,
            },
        },
    ],
    mcpTools: ["plugin:tool", "plugin:tool"],
};

type Sent = GenerationChannelEvent & { job: string };
type Link = ReturnType<ChannelHub["open"]>;

/**
 * The hub over recording transports with an injected clock. Timers are faked; `clock.value`
 * advances the channel's clock without them (`tick` advances both). `clock.reads` answers the
 * next clock reads first (an advance between two checks).
 */
export function harness() {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock = { value: 1_000, reads: [] as number[] };
    const hub = createChannelHub({ now: () => clock.reads.shift() ?? clock.value });
    const sent: Sent[] = [];
    const hydrations: string[] = [];
    const attached = { value: true };
    const delivering = { value: true };
    const open = (
        jobId: string,
        options: {
            clientId?: string;
            hooks?: Partial<GenerationHooks>;
            attached?: { value: boolean };
            ownerAbsentDeadline?: () => number;
            chatId?: string;
        } = {},
    ): Link =>
        hub.open({
            jobId,
            clientId: options.clientId ?? "tab",
            epoch: "e",
            targets: { ...targets, chatRef: { ...targets.chatRef, chatId: options.chatId ?? "k" } },
            hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"], ...options.hooks },
            send: (event) => {
                sent.push({ ...event, job: jobId });
                return delivering.value;
            },
            hydrate: () => {
                hydrations.push(jobId);
                return [receipt];
            },
            ownerAttached: () => (options.attached ?? attached).value,
            ownerAbsentDeadline: options.ownerAbsentDeadline,
        });
    const ofType = <T extends Sent["type"]>(type: T) =>
        sent.filter((event) => event.type === type) as (Sent & {
            type: T;
        })[];
    const last = <T extends Sent["type"]>(type: T) => ofType(type).at(-1)!;
    const answer = (link: Link, id: string, value: unknown = "ok") =>
        link.handleMessage({ type: "answer", id, outcome: "answered", value });
    /** Advances the clock and the timers together. */
    const tick = async (ms: number) => {
        clock.value += ms;
        await vi.advanceTimersByTimeAsync(ms);
    };
    /** Resolves with the settled result, or "pending" after the microtasks ran. */
    const state = <T>(promise: Promise<T>) =>
        Promise.race([promise, new Promise<"pending">((resolve) => setImmediate(() => resolve("pending")))]);
    return { clock, hub, sent, hydrations, attached, delivering, open, ofType, last, answer, tick, state };
}
