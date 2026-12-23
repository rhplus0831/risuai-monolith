// @vitest-environment node
import { afterAll, beforeAll, it, vi } from "vitest";
import type { GenerationPreviewResult } from "../../../shared/jobs.ts";
import { LLMFormat } from "../../../shared/llm.ts";
import {
    FAKED,
    START,
    current,
    editLore,
    entries,
    sectionOf,
    memoryPages,
    record,
    seed,
    send,
    setCloud,
    setConnection,
    setupPrompt,
} from "./dynamicProbeSupport.ts";
import { writeMemory } from "./memoryFixtures.ts";
import {
    claudeAnswer,
    job,
    patchProviders,
    providerState,
    runnerFeed,
    runnerStore,
    runnerTokens,
} from "./promptRunnerHarness.ts";

// Probe 5 (tokens as text length) and 6 (the fresh pair).

beforeAll(async () => {
    await setupPrompt();
    providerState.mode = { chunks: ["Reply."], delayMs: 0 };
    vi.useFakeTimers({ now: START, toFake: [...FAKED] });
});
afterAll(() => {
    vi.useRealTimers();
});
const out: any = {};
const save = (name: string, value: unknown) => {
    out[name] = value;
    record("tokens", out);
};
const sum = (texts: string[]) => texts.reduce((n, text) => n + text.length, 0);

it.each([
    { maxContext: 4000, tokenBudget: 500, sends: 14 },
    { maxContext: 4000, tokenBudget: 100_000, sends: 45 },
    { maxContext: 200_000, tokenBudget: 100_000, sends: 45 },
])(
    "counts text length: maxContext $maxContext, lore budget $tokenBudget",
    async ({ maxContext, tokenBudget, sends }) => {
        const spies = [
            vi.spyOn(runnerTokens, "count").mockImplementation(async (text) => text.length),
            vi.spyOn(runnerTokens, "countLocal").mockImplementation(async (text) => text.length),
        ];
        try {
            await setConnection({ maxContext });
            for (const memory of [false, true]) {
                const id = await seed({ memory, tokenBudget });
                const rows: any[] = [];
                for (let i = 0; i < sends; i++) {
                    if (i > 0) await editLore(id, setCloud(`Cloud v${i + 1} ${"x".repeat(60)}`));
                    if (memory && i === 2) writeMemory(runnerStore, id, "k", { pages: memoryPages("Distrusts him") });
                    const { body, section, context } = await send(id, { input: "rain" });
                    const all = entries(body);
                    const texts = sectionOf(all).map(({ text }) => text);
                    const patches = texts.filter((text) => /<Update \d+>/.test(text));
                    rows.push({
                        send: i + 1,
                        action: section?.action,
                        reason: section?.reason,
                        base: [section?.baseTokens, sum(texts.filter((text) => !patches.includes(text)))],
                        patch: [section?.patchTokens, sum(patches)],
                        stale: section?.staleTokens,
                        bodyChars: sum(all.map(({ text }) => text)),
                        history: all.length - 1 - texts.length,
                        chat: current(id).message.length,
                    });
                    if (i === 2) save(`body ${maxContext}/${tokenBudget} memory=${memory}`, all);
                    if (i === 2) save(`context ${maxContext}/${tokenBudget} memory=${memory}`, context);
                }
                save(`rows ${maxContext}/${tokenBudget} memory=${memory}`, rows);
            }
            save(
                `spy calls ${maxContext}/${tokenBudget}`,
                spies.map((spy) => spy.mock.calls.length),
            );
        } finally {
            for (const spy of spies) spy.mockRestore();
        }
    },
);

const split = (body: any) => {
    const all = entries(body);
    const section = sectionOf(all);
    return { section, outside: all.filter((entry) => !section.includes(entry)) };
};
const rest = (body: any) => {
    const { messages, system, ...others } = body;
    return others;
};
it.each([
    { format: "openai", memory: false },
    { format: "openai", memory: true },
    { format: "claude", memory: true },
])(
    "compares the last send with a reroll after the epoch event: $format, memory $memory",
    async ({ format, memory }) => {
        const claude = format === "claude";
        await setConnection({ maxContext: 4000, ...(claude ? { customAPIFormat: LLMFormat.Anthropic } : {}) });
        await patchProviders({ automaticCachePoint: claude });
        providerState.respond = claude ? () => claudeAnswer("Reply.") : null;
        const id = await seed({ memory });
        await send(id, { input: "rain" });
        await editLore(id, setCloud("Cloud v2"));
        if (memory) writeMemory(runnerStore, id, "k", { pages: memoryPages("Distrusts him") });
        await send(id, { input: "hail" });
        await editLore(id, setCloud("Cloud v3"));
        const last = await send(id, { input: "rain" });
        const before = current(id).message.length;
        const A = split(last.body);
        runnerFeed.publish({ type: "epoch", epoch: runnerStore.epoch() });
        const again = await send(id, { rerollMessageId: last.replyId }, {}, "reroll");
        const F = split(again.body);
        const same = (key: "text" | "cache") =>
            JSON.stringify(A.outside.map((e) => e[key])) === JSON.stringify(F.outside.map((e) => e[key]));

        // The alternative: a stored user message, preview, epoch, preview.
        const chat = [before, current(id).message.length];
        await send(id, { input: "hail" });
        const messages = async () => {
            const { terminal } = await job("preview", id, {}, { realFallbackMs: 20_000 });
            if (terminal?.type !== "done") throw new Error(JSON.stringify(terminal));
            const { messages, ...others } = terminal.result as GenerationPreviewResult;
            return { ...split({ messages }), keys: Object.keys(others) };
        };
        runnerStore.applyChanges({
            chats: [
                {
                    characterId: id,
                    chatId: "k",
                    baseRevision: runnerStore.chatRevision(id, "k")!,
                    ops: [
                        {
                            op: "append",
                            anchor: { end: true },
                            messages: [{ role: "user", chatId: "tail", data: "rain" }],
                        },
                    ] as any,
                },
            ],
        });
        const pA = await messages();
        runnerFeed.publish({ type: "epoch", epoch: runnerStore.epoch() });
        const pF = await messages();
        save(`pair ${format} memory=${memory}`, {
            reroll: {
                outsideTextEqual: same("text"),
                outsideCacheEqual: same("cache"),
                otherFieldsEqual: JSON.stringify(rest(last.body)) === JSON.stringify(rest(again.body)),
                chat,
                reports: [last.section, again.section],
                A,
                F,
            },
            preview: {
                outsideTextEqual: JSON.stringify(pA.outside) === JSON.stringify(pF.outside),
                A: pA,
                F: pF,
            },
        });
    },
);
