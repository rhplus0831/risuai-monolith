// @vitest-environment node
import { afterAll, beforeAll, it, vi } from "vitest";
import { LLMFormat } from "../../../shared/llm.ts";
import * as warmer from "../llm/claudeObserver.ts";
import {
    FAKED,
    LORE,
    MINUTE,
    ORIGIN_HEADER,
    START,
    labelRequests,
    lore,
    record,
    seed,
    send,
    setConnection,
    setupPrompt,
    stampFetch,
} from "./dynamicProbeSupport.ts";
import { claudeAnswer, patchProviders, providerState, requests, server } from "./promptRunnerHarness.ts";

// Probe 3: the cache observer over several sequences under one fake clock that only moves forward.

const WARM_HEADER = "x-probe-warm";
const realCreate = warmer.createClaudeObserver;
/** The warm requests on their way: the interval's fetch is called inside the timer advance, answered after it. */
const warming: Promise<unknown>[] = [];
const registered: { at: number; url: string }[] = [];
const build = () =>
    realCreate({
        now: () => Date.now(),
        fetchImpl: (input, init) => {
            const headers = new Headers(init?.headers);
            headers.set(WARM_HEADER, String(Date.now()));
            const answered = fetch(input, { ...init, headers });
            warming.push(answered.catch(() => {}));
            return answered;
        },
    });
let live = build();
const rebuild = () => {
    live.dispose();
    live = build();
};
vi.spyOn(warmer, "createClaudeObserver").mockImplementation(() => ({
    register: (arg) => {
        registered.push({ at: Date.now(), url: arg.url });
        live.register(arg);
    },
    reset: () => live.reset(),
    dispose: () => live.dispose(),
}));

beforeAll(async () => {
    await setupPrompt();
    await setConnection({ customAPIFormat: LLMFormat.Anthropic });
    await patchProviders({ automaticCachePoint: true, claudeRetrivalCaching: true, claude1HourCaching: false });
    labelRequests();
    stampFetch();
    providerState.record = true;
    providerState.respond = () => claudeAnswer("Reply.");
    vi.useFakeTimers({ now: START, toFake: [...FAKED] });
});
afterAll(() => {
    vi.useRealTimers();
});

it("warms each sequence's own request", async () => {
    const out: any[] = [];
    const rel = (at: number) => `${(at - START) / 1000}s`;
    /** Advances, then waits until every warm request the advance started was answered. */
    const advance = async (ms: number) => {
        const from = requests.length;
        warming.length = 0;
        await vi.advanceTimersByTimeAsync(ms);
        const started = warming.length;
        await Promise.all(warming);
        return {
            now: rel(Date.now()),
            started,
            warm: requests.slice(from).map(({ at, headers, body }) => ({
                arrivedAt: rel(at),
                calledAt: headers[WARM_HEADER] ? rel(Number(headers[WARM_HEADER])) : null,
                origin: headers[ORIGIN_HEADER] ?? null,
                max_tokens: body.max_tokens,
                stream: body.stream,
                markers: JSON.stringify(body).match(/Marker\d/g),
            })),
        };
    };
    const note = (name: string, value: unknown) => {
        out.push({ name, value });
        record("warm", out);
    };
    const sequence = async (n: number) => {
        const id = await seed({ lore: [LORE[0], lore("cloud", `Marker${n}`, "rain")] });
        const before = registered.length;
        await send(id, { input: "rain" });
        return { sentAt: rel(Date.now()), registered: registered.length - before };
    };
    const DUE = 5 * MINUTE + 20_000;
    note("1 send", await sequence(1));
    note("1 warm", await advance(DUE));
    note("1 again, nothing reset", await advance(DUE));
    server.context.llmRequests.pause("between sequences");
    server.context.llmRequests.resume();
    note("after pause+resume, no send", await advance(10 * MINUTE));
    note("2 send", await sequence(2));
    note("2 warm", await advance(DUE));
    note("3 send, no reset before it", await sequence(3));
    note("3 warm", await advance(DUE));
    rebuild();
    note("after rebuild, no send", await advance(10 * MINUTE));
    note("4 send", await sequence(4));
    note("4 warm", await advance(DUE));
    note("4 ten more minutes in one advance", await advance(10 * MINUTE));
    rebuild();
    await advance(10 * MINUTE);
    note("5 send", await sequence(5));
    note("5 four ticks short: 4 min 20 s", await advance(4 * MINUTE + 20_000));
    note("5 plus 20 s", await advance(20_000));
    note("5 six more periods", [
        await advance(DUE),
        await advance(DUE),
        await advance(DUE),
        await advance(DUE),
        await advance(DUE),
        await advance(DUE),
    ]);
});
