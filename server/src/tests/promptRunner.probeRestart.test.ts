// @vitest-environment node
import { afterAll, beforeAll, it, vi } from "vitest";
import * as dynamicSection from "../prompt/dynamicSection.ts";
import {
    FAKED,
    MINUTE,
    START,
    editLore,
    entries,
    sectionOf,
    labelRequests,
    ORIGIN_HEADER,
    record,
    seed,
    send,
    setCloud,
    setupPrompt,
    stampFetch,
} from "./dynamicProbeSupport.ts";
import * as harness from "./promptRunnerHarness.ts";

// Probe 7: a new server over the same root directory with the fake clock installed.

const factory = vi.spyOn(dynamicSection, "createDynamicSectionStore");
beforeAll(async () => {
    await setupPrompt();
    labelRequests();
    stampFetch();
    harness.providerState.record = true;
    harness.providerState.mode = { chunks: ["Reply."], delayMs: 0 };
    vi.useFakeTimers({ now: START, toFake: [...FAKED] });
});
afterAll(() => {
    vi.useRealTimers();
});

it("continues a chat on a new server", async () => {
    const out: any = {};
    const save = (name: string, value: unknown) => {
        out[name] = value;
        record("restart", out);
    };
    const view = ({ section, body }: Awaited<ReturnType<typeof send>>) => ({
        action: section?.action,
        reason: section?.reason,
        patches: section?.patches,
        section: sectionOf(entries(body)).map(({ text }) => text),
        origin: harness.requests.at(-1)?.headers[ORIGIN_HEADER] ?? null,
    });
    const id = await seed({ memory: true });
    await send(id, { input: "rain" });
    await editLore(id, setCloud("Cloud v2"));
    save("before", view(await send(id, { input: "rain" })));
    for (const round of [1, 2]) {
        const old = { server: harness.server, base: harness.base, epoch: harness.epoch, store: harness.runnerStore };
        const from = performance.now();
        await harness.restartServer();
        save(`restart ${round}`, {
            ms: Math.round(performance.now() - from),
            serverChanged: old.server !== harness.server,
            baseChanged: old.base !== harness.base,
            storeChanged: old.store !== harness.runnerStore,
            epochChanged: old.epoch !== harness.epoch,
            storesCreated: factory.mock.results.length,
            loginStatus: (await harness.api("/api/resources/ui")).status,
        });
        if (round === 2) labelRequests();
        save(`after ${round}`, view(await send(id, { input: "rain" })));
        await editLore(id, setCloud(`Cloud v${round + 2}`));
        save(`after ${round}, next`, view(await send(id, { input: "rain" })));
        await vi.advanceTimersByTimeAsync(10 * MINUTE);
    }
});
