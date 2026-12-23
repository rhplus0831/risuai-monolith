// @vitest-environment node
import { afterAll, beforeAll, it, vi } from "vitest";
import { FAKED, MINUTE, START, editLore, record, seed, send, setCloud, setupPrompt } from "./dynamicProbeSupport.ts";
import { bodies, job, providerState, server } from "./promptRunnerHarness.ts";

// Probe 4 and 8: 30 sequences of 6 sends under one fake clock from 2030 on, timed on the real clock.

const http = { calls: 0, statuses: {} as Record<string, number>, lowestRemaining: Infinity };
beforeAll(async () => {
    await setupPrompt();
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const res = await realFetch(input, init);
        const remaining = res.headers.get("ratelimit-remaining");
        if (remaining !== null) {
            http.calls++;
            http.statuses[res.status] = (http.statuses[res.status] ?? 0) + 1;
            http.lowestRemaining = Math.min(http.lowestRemaining, Number(remaining));
        }
        return res;
    });
    providerState.mode = { chunks: ["Reply."], delayMs: 0 };
    vi.useFakeTimers({ now: START, toFake: [...FAKED] });
});
afterAll(() => {
    vi.useRealTimers();
});

const out: any = {};
it.each([
    { name: "lore only, ten minutes apart", memory: false, gap: 10 * MINUTE },
    { name: "lore and memory, clock not moved", memory: true, gap: 0 },
])("runs 30 sequences of 6 sends: $name", async ({ name, memory, gap }) => {
    Object.assign(http, { calls: 0, statuses: {}, lowestRemaining: Infinity });
    const seconds: number[] = [];
    const actions: Record<string, number> = {};
    const began = performance.now();
    for (let n = 0; n < 30; n++) {
        const from = performance.now();
        const id = await seed({ memory });
        for (let i = 0; i < 6; i++) {
            if (i > 0) await editLore(id, setCloud(`Cloud v${i + 1}`));
            const { section } = await send(id, { input: "rain" });
            const key = `${section?.action}/${section?.reason ?? ""}`;
            actions[key] = (actions[key] ?? 0) + 1;
        }
        seconds.push((performance.now() - from) / 1000);
        if (gap) await vi.advanceTimersByTimeAsync(gap);
    }
    const total = (performance.now() - began) / 1000;
    const rest = seconds.slice(1).sort((a, b) => a - b);
    out[name] = {
        total,
        sendsPerSecond: 180 / total,
        first: seconds[0],
        medianOfRest: rest[14],
        slowestOfRest: rest.at(-1),
        lastFive: seconds.slice(-5),
        actions,
        gapMinutes: gap / MINUTE,
        ...http,
        endsAt: new Date().toISOString(),
        rssMb: Math.round(process.memoryUsage().rss / 2 ** 20),
    };
    record("clock", out);
});

it("moves the clock while a job waits for its provider", async () => {
    for (const realFallbackMs of [undefined, 20_000]) {
        const id = await seed();
        for (const ms of [46_000, 6 * MINUTE]) {
            const from = bodies.length;
            providerState.onRequest = async () => {
                providerState.onRequest = null;
                await vi.advanceTimersByTimeAsync(ms);
            };
            const result = await job("send", id, { input: "rain" }, { realFallbackMs });
            await server.context.generationJobs.drain();
            out[`mid-job ${ms} ms, realFallbackMs ${realFallbackMs}`] = {
                status: result.status,
                body: result.status === 200 ? undefined : result.body,
                terminal: result.terminal
                    ? {
                          type: result.terminal.type,
                          ...((result.terminal as any).reason && { reason: (result.terminal as any).reason }),
                      }
                    : "none",
                events: result.events.map(({ type }) => type),
                requests: bodies.length - from,
            };
            record("clock", out);
        }
    }
});

it("retries an HTTP failure under the fake clock without anyone moving it", async () => {
    const { patchProviders } = await import("./promptRunnerHarness.ts");
    await patchProviders({ requestRetrys: 1 });
    for (const status of [500, 429, 503]) {
        const id = await seed();
        const from = bodies.length;
        let n = 0;
        providerState.respond = () =>
            ++n === 1
                ? { status, json: { error: { message: "upstream broke" } } }
                : { json: { choices: [{ message: { role: "assistant", content: "Fine." } }] } };
        const result = await job("send", id, { input: "rain" }, { realFallbackMs: 3_000 });
        out[`HTTP ${status} then success`] = {
            terminal: result.terminal?.type ?? "none",
            requests: bodies.length - from,
            timers: vi.getTimerCount(),
        };
        record("clock", out);
        if (!result.terminal) await vi.advanceTimersByTimeAsync(5 * MINUTE);
        await server.context.generationJobs.drain();
        out[`HTTP ${status} then success`].afterFiveMinutes = bodies.length - from;
        record("clock", out);
    }
    providerState.respond = null;
});
