// @vitest-environment node
import { beforeAll, it } from "vitest";
import { LLMFormat } from "../../../shared/llm.ts";
import {
    ORIGIN_HEADER,
    labelRequests,
    record,
    seed,
    send,
    setCadence,
    setConnection,
    setupPrompt,
    stampFetch,
} from "./dynamicProbeSupport.ts";
import {
    base,
    claudeAnswer,
    epoch,
    job,
    modelPresetId,
    patchProviders,
    personaId,
    presetId,
    providerState,
    requests,
    server,
    signer,
} from "./promptRunnerHarness.ts";

// Probe 1 and 2: does an origin set around `runInJob`/`start` reach the provider's request, and what does the
// extended fake provider record? Real clock: nothing here depends on time.

beforeAll(async () => {
    await setupPrompt();
    labelRequests();
    stampFetch();
    providerState.record = true;
});

async function ooc(chaId: string) {
    const res = await fetch(`${base}/api/ooc/answer`, {
        method: "POST",
        headers: { "risu-auth": await signer.jwt(), "x-resource-epoch": epoch, "content-type": "application/json" },
        body: JSON.stringify({
            characterId: chaId,
            chatId: "k",
            oocExchangeId: "q",
            clientId: "tab",
            mode: "model",
            context: {
                presetId,
                modelPresetId,
                personaId,
                selectedPersonaId: personaId,
                selectedCharacterId: chaId,
                speakerId: null,
                mainModel: { imageInput: false },
                tokenizer: {
                    aiModel: "reverse_proxy",
                    currentPluginProvider: "",
                    modelTokenizer: 1,
                    pluginTokenizer: "none",
                    customTokenizer: "tik",
                    googleClaudeTokenizing: false,
                    useTokenizerCaching: false,
                },
            },
        }),
    });
    return { status: res.status, text: (await res.text()).slice(0, 600) };
}

it("records which requests carry their origin", async () => {
    const out: any[] = [];
    const step = async (name: string, run: () => Promise<unknown>) => {
        const from = requests.length;
        let result: unknown;
        try {
            result = await run();
        } catch (error) {
            result = `THROWN ${String(error).slice(0, 800)}`;
        }
        await server.context.memoryTasks!.drain();
        const rows = server.context.requestHistory.list({ limit: 100 }).items as any[];
        out.push({
            name,
            result,
            requests: requests.slice(from).map(({ seq, at, url, headers, body }) => ({
                seq,
                at,
                url,
                origin: headers[ORIGIN_HEADER] ?? null,
                stream: body.stream ?? false,
                last: JSON.stringify(body.messages.at(-1)).slice(0, 160),
            })),
            history: rows
                .filter((row) => !seen.has(row.id))
                .map((row) => ({
                    id: row.id,
                    jobId: row.jobId,
                    source: row.source,
                    mode: row.mode,
                    status: row.status,
                    messageId: row.messageId,
                }))
                .reverse(),
        });
        for (const row of rows) seen.add(row.id);
        record("labels", out);
    };
    const seen = new Set<string>();
    const oocLog = { q: { id: "q", segment: "s", anchorMessageId: "u", question: "status?", time: 1000 } };
    const id = await seed({ chat: { oocLog } });
    const brief = ({ terminal }: any) => terminal && { type: terminal.type, message: terminal.message };

    providerState.mode = { chunks: ["Reply."], delayMs: 0 };
    await step("send, buffered", async () => brief(await job("send", id, { input: "rain" })));
    await patchProviders({ useStreaming: true });
    await step("send, streamed", async () => brief(await job("send", id, { input: "rain" })));
    await patchProviders({ useStreaming: false, autoContinueChat: true });
    let n = 0;
    providerState.respond = () => ({
        json: {
            choices: [
                {
                    message: {
                        role: "assistant",
                        content: ++n === 1 ? "The door creaked open without" : " ending at last.",
                    },
                },
            ],
        },
    });
    await step("automatic Continue", async () => brief(await job("send", id, { input: "rain" })));
    await patchProviders({ autoContinueChat: false, minResponseLengthModel: 6, requestRetrys: 1 });
    n = 0;
    providerState.respond = () => ({
        json: {
            choices: [{ message: { role: "assistant", content: ++n === 1 ? "No." : "The lantern is still burning." } }],
        },
    });
    await step("retry after a rejected reply", async () => brief(await job("send", id, { input: "rain" })));
    n = 0;
    providerState.respond = () =>
        ++n === 1
            ? { status: 500, json: { error: { message: "upstream broke" } } }
            : { json: { choices: [{ message: { role: "assistant", content: "The lantern is still burning." } }] } };
    await step("retry after HTTP 500", async () => brief(await job("send", id, { input: "rain" })));
    await patchProviders({ minResponseLengthModel: 0, requestRetrys: 0 });
    providerState.respond = null;
    await step("OOC answer, buffered", () => ooc(id));
    await patchProviders({ useStreaming: true });
    await step("OOC answer, streamed", () => ooc(id));
    await patchProviders({ useStreaming: false });
    await setCadence("everyTurn");
    const withMemory = await seed({ memory: true });
    await step("send with memory, 1", async () => brief(await job("send", withMemory, { input: "rain" })));
    await step("send with memory, 2 (writer)", async () => brief(await job("send", withMemory, { input: "rain" })));
    await setCadence("manual");

    await setConnection({ customAPIFormat: LLMFormat.Anthropic });
    await patchProviders({ automaticCachePoint: true, claudeRetrivalCaching: true, claude1HourCaching: false });
    providerState.respond = () => claudeAnswer("Claude reply.");
    const claude = await seed();
    await step("Claude send", async () => (await send(claude, { input: "rain" })).section);
    out.push({ claudeRecord: requests.at(-1) });
    record("labels", out);
});
