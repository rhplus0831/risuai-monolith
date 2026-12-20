// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { json as canned, createAdapterRuns, prompt, ROLL_DICE, SECRETS } from "./llmProviderAdaptersHarness.ts";
import { body, harness, jobSpec, json, makeRecords, run, terminal } from "./llmRequestsHarness.ts";

const messagesModel = "claude-sonnet-4-5-20250929";
const bedrockModel = "anthropic.claude-opus-4-6-v1";
const completion = () => json({ content: [{ type: "text", text: "done" }] });
const toolUse = (id: string) => ({ type: "tool_use", id, name: ROLL_DICE.name, input: { sides: 6 } });

describe("Claude tool callbacks", () => {
    const records = () =>
        makeRecords({ preset: { aiModel: messagesModel }, secrets: { claudeAPIKey: SECRETS.claudeAPIKey } });

    it("answers a tool's failure with a redacted error and continues with the other call", async () => {
        const { registry, calls } = harness(records(), (_call, index) =>
            index === 0 ? json({ content: [toolUse("first"), toolUse("second")] }) : completion(),
        );
        let callbacks = 0;
        try {
            const { events } = await run(
                registry,
                body({ rememberToolUsage: true }, { tools: [ROLL_DICE] }),
                (event, id) => {
                    if (event.type !== "callback" || event.name !== "mcpTool") return;
                    registry.answer(
                        id,
                        "client-a",
                        ++callbacks === 1
                            ? {
                                  callbackId: event.id,
                                  outcome: "failed",
                                  error: "dice unavailable " + SECRETS.claudeAPIKey,
                              }
                            : { callbackId: event.id, outcome: "answered", value: [{ type: "text", text: "4" }] },
                    );
                },
            );
            expect(calls).toHaveLength(2);
            expect(callbacks).toBe(2);
            expect(calls[1].body).not.toContain(SECRETS.claudeAPIKey);
            expect(JSON.parse(calls[1].body).messages.at(-1)).toEqual({
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "first",
                        is_error: true,
                        content: [{ type: "text", text: expect.stringContaining("dice unavailable") }],
                    },
                    { type: "tool_result", tool_use_id: "second", content: [{ type: "text", text: "4" }] },
                ],
            });
            expect(events.filter((event) => event.type === "toolRecord").map((event) => event.record.call.id)).toEqual([
                "second",
            ]);
            expect(terminal(events)).toMatchObject([
                { type: "result", response: { type: "success", result: expect.stringContaining("done") } },
            ]);
        } finally {
            await registry.dispose();
        }
    });

    it("keeps a malformed callback fatal without calling another tool or sending a follow-up", async () => {
        const { registry, calls } = harness(records(), (_call, index) =>
            index === 0 ? json({ content: [toolUse("first"), toolUse("second")] }) : completion(),
        );
        try {
            const { events } = await run(registry, body({}, { tools: [ROLL_DICE] }), (event, id) => {
                if (event.type === "callback") {
                    registry.answer(id, "client-a", { callbackId: event.id, outcome: "answered", value: "invalid" });
                }
            });
            expect(calls).toHaveLength(1);
            expect(events.filter((event) => event.type === "callback")).toHaveLength(1);
            expect(terminal(events)).toMatchObject([
                { type: "error", message: expect.stringContaining("not tool content") },
            ]);
        } finally {
            await registry.dispose();
        }
    });
});

describe.each([
    { route: "buffered Messages" },
    { route: "streaming handshake", useStreaming: true },
    { route: "batch submission", useStreaming: true, claudeBatching: true },
    { route: "Bedrock", aiModel: bedrockModel, claudeAPIKey: SECRETS.bedrock },
])(
    "Claude $route failures",
    ({
        useStreaming = false,
        claudeBatching = false,
        aiModel = messagesModel,
        claudeAPIKey = SECRETS.claudeAPIKey,
    }) => {
        const { run: runAdapter } = createAdapterRuns({ next: 0 });
        const request = async (status: number, error: { type?: string; message: string }) => {
            const { calls, result } = await runAdapter({
                settings: {
                    preset: { aiModel },
                    providers: { useStreaming, claudeBatching },
                    secrets: { claudeAPIKey },
                },
                arg: { ...prompt(), useStreaming },
                upstream: () => canned({ type: "error", error }, status),
            });
            expect(calls).toHaveLength(1);
            expect(calls[0].url.endsWith("/batches")).toBe(claudeBatching);
            expect(result).toMatchObject({ type: "fail" });
            return result as { noRetry?: boolean; failByServerError?: boolean };
        };

        it.each([400, 401, 403])("does not retry HTTP %i", async (status) => {
            expect((await request(status, { message: "Rejected" })).noRetry).toBe(true);
        });

        it.each([
            { title: "HTTP 529 whose body names no overload", status: 529, error: { message: "Try again later" } },
            {
                title: "an overloaded_error body",
                status: 500,
                error: { type: "overloaded_error", message: "Try again later" },
            },
        ])("reports $title as a retryable server failure", async ({ status, error }) => {
            const result = await request(status, error);
            expect(result.failByServerError).toBe(true);
            expect(result.noRetry).toBeUndefined();
        });
    },
);

describe("Bedrock request preparation", () => {
    it("signs the exact body returned by a single job interceptor call", async () => {
        const records = makeRecords({ preset: { aiModel: bedrockModel }, secrets: { claudeAPIKey: SECRETS.bedrock } });
        const { registry, calls } = harness(records, completion);
        const { spec } = jobSpec(records, { intercept: { outcome: "answered", value: { replacement: "new body" } } });
        const callback = vi.spyOn(spec.channel, "callback");
        try {
            expect(await registry.runInJob(spec)).toMatchObject({ type: "success", result: "done" });
            expect(callback).toHaveBeenCalledTimes(1);
            expect(callback.mock.calls[0][1]).toMatchObject({
                type: "anthropic_bedrock",
                body: { anthropic_version: "bedrock-2023-05-31" },
            });
            expect(calls).toHaveLength(1);
            expect(JSON.parse(calls[0].body)).toEqual({ replacement: "new body" });
            expect(calls[0].headers["x-amz-content-sha256"]).toBe(
                createHash("sha256").update(calls[0].body).digest("hex"),
            );
        } finally {
            await registry.dispose();
        }
    });
});

describe("Claude remembered tool blocks", () => {
    const marker = "<tool_call>past</tool_call>";
    it.each([true, false])("keeps literal user and system markers with tool declarations=%s", async (offer) => {
        const records = makeRecords({
            preset: { aiModel: messagesModel },
            secrets: { claudeAPIKey: SECRETS.claudeAPIKey },
        });
        const { registry, calls } = harness(records, completion);
        try {
            const formated = [
                { role: "user", content: "First" },
                { role: "assistant", content: "Ready" },
                { role: "system", content: "Explain " + marker },
                { role: "user", content: marker },
            ];
            await run(
                registry,
                body(
                    { formated },
                    {
                        tools: offer ? [ROLL_DICE] : [],
                        toolRecords: {
                            past: {
                                call: { name: ROLL_DICE.name, id: "past", arg: {} },
                                response: [{ type: "text", text: "4" }],
                            },
                        },
                    },
                ),
            );
            expect(JSON.parse(calls[0].body).messages.at(-1)).toEqual({
                role: "user",
                content: [
                    { type: "text", text: "system: Explain " + marker },
                    { type: "text", text: marker },
                ],
            });
        } finally {
            await registry.dispose();
        }
    });

    const history = {
        formated: [
            { role: "user", content: "Roll" },
            { role: "assistant", content: marker + "Four.", cachePoint: true },
            { role: "user", content: "Again?" },
            { role: "assistant", content: "<tool_call>missing</tool_call>\n\n" },
        ],
    };
    const replay = async (aiModel: string, offer: boolean, override?: string, arg = '{"sides":6}') => {
        const records = makeRecords({
            preset: { aiModel },
            secrets: { claudeAPIKey: aiModel === bedrockModel ? SECRETS.bedrock : SECRETS.claudeAPIKey },
        });
        if (override)
            Object.assign(records.providers as object, {
                applyAdditionalParamsToAll: true,
                additionalParams: [["tools", override]],
            });
        const { registry, calls } = harness(records, completion);
        try {
            const { events } = await run(
                registry,
                body(history, {
                    tools: offer ? [ROLL_DICE] : [],
                    toolRecords: {
                        past: {
                            call: { name: ROLL_DICE.name, id: "past", arg },
                            response: [{ type: "text", text: "4" }],
                        },
                    },
                }),
            );
            expect(terminal(events)).toMatchObject([{ type: "result", response: { type: "success" } }]);
            expect(calls).toHaveLength(1);
            return JSON.parse(calls[0].body);
        } finally {
            await registry.dispose();
        }
    };

    it.each([
        [messagesModel, false, undefined],
        [bedrockModel, true, undefined],
        [messagesModel, true, "{{none}}"],
    ] as const)(
        "keeps only prose and its cache point when %s sends no tools (offer %s, override %s)",
        async (model, offer, override) => {
            const payload = await replay(model, offer, override);
            expect(payload.tools).toBeUndefined();
            expect(payload.messages).toEqual([
                { role: "user", content: [{ type: "text", text: "Roll" }] },
                { role: "assistant", content: [{ type: "text", text: "Four.", cache_control: { type: "ephemeral" } }] },
                { role: "user", content: [{ type: "text", text: "Again?" }] },
            ]);
        },
    );

    it.each([messagesModel, bedrockModel])(
        "replays OpenAI arguments as an object when %s declares tools",
        async (model) => {
            const payload = await replay(
                model,
                true,
                model === bedrockModel ? 'json::[{"name":"rollDice","input_schema":{"type":"object"}}]' : undefined,
            );
            expect(payload.tools).toMatchObject([{ name: "rollDice" }]);
            expect(payload.messages.slice(1, 3)).toMatchObject([
                { role: "assistant", content: [{ type: "tool_use", input: { sides: 6 } }] },
                { role: "user", content: [{ type: "tool_result", tool_use_id: "past" }] },
            ]);
        },
    );

    it("drops both halves of a remembered call with invalid arguments", async () => {
        const payload = await replay(messagesModel, true, undefined, "invalid");
        expect(payload.messages).toHaveLength(3);
        expect(payload.messages[1].content[0].text).toBe("Four.");
    });
});
