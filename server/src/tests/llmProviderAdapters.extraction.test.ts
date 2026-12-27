// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { LLMFormat } from "../../../shared/llm.ts";
import { chat, createAdapterRuns, json, prompt, sse } from "./llmProviderAdaptersHarness.ts";

const { run } = createAdapterRuns({ next: 0 });
const preset = { jsonSchemaEnabled: true, jsonSchema: '{"type":"object"}', extractJson: "response" };
const claude = "claude-sonnet-4-5-20250929";
const answer = '{"response":"Hello"}';

afterEach(() => {
    vi.useRealTimers();
});

describe("Extract JSON", () => {
    it.each([
        ["response.text.0", "Hello"],
        ["response.text.1.score", "0"],
        ["response.text.1.ok", "false"],
        ["response.text.1", '{"score":0,"ok":false}'],
        ["response.text.2", ""],
        ["response.text.3", ""],
        ["response.missing", ""],
        ["response.toString", ""],
    ])("reads %s from a Chat reply and returns text", async (extractJson, expected) => {
        const recorded = await run({
            settings: { preset: { ...preset, extractJson } },
            arg: prompt(),
            upstream: () => chat('{"response":{"text":["Hello",{"score":0,"ok":false},null]}}'),
        });
        expect(recorded.result).toEqual({ type: "success", result: expected });
        expect(recorded.parses).toEqual([extractJson]);
    });

    it("reads a fenced JSON answer", async () => {
        const recorded = await run({
            settings: { preset },
            arg: prompt(),
            upstream: () => chat('```json\n{"response":"Hello"}\n```'),
        });
        expect(recorded.result).toEqual({ type: "success", result: "Hello" });
    });

    it("keeps a malformed answer with its original wrappers", async () => {
        const text = '<Thoughts>reason</Thoughts>\n```json\n{"response":\n```';
        const recorded = await run({ settings: { preset }, arg: prompt(), upstream: () => chat(text) });
        expect(recorded.result).toEqual({ type: "success", result: text });
    });

    it("keeps literal Thoughts tags inside a fenced JSON value after a reasoning prefix", async () => {
        const response = "example <Thoughts>quoted</Thoughts> text";
        const text = "<Thoughts>reasoning</Thoughts>\n```json\n" + JSON.stringify({ response }) + "\n```";
        const recorded = await run({ settings: { preset }, arg: prompt(), upstream: () => chat(text) });
        expect(recorded.result).toEqual({ type: "success", result: response });
    });

    it("strips nested leading Thoughts blocks while keeping literal tags inside JSON", async () => {
        const response = "example <Thoughts>quoted</Thoughts> text";
        const text =
            "<Thoughts>outer<Thoughts>inner</Thoughts>tail</Thoughts>\n```json\n" +
            JSON.stringify({ response }) +
            "\n```";
        const recorded = await run({ settings: { preset }, arg: prompt(), upstream: () => chat(text) });
        expect(recorded.result).toEqual({ type: "success", result: response });
    });

    it.each([
        { text: answer, expected: "Hello" },
        { text: '{"response":{"text":["Hello"]}}', expected: '{"text":["Hello"]}' },
    ])(
        "extracts $expected once from buffered and completed streaming Responses after reasoning",
        async ({ text, expected }) => {
            const response = {
                status: "completed",
                output: [
                    { type: "reasoning", summary: [{ text: "reasoning" }] },
                    { type: "message", content: [{ type: "output_text", text }] },
                ],
            };
            const settings = {
                preset: { ...preset, customAPIFormat: LLMFormat.OpenAIResponseAPI },
                providers: { useStreaming: true },
            };
            const buffered = await run({ settings, arg: prompt(), upstream: () => json(response) });
            expect(buffered.result).toEqual({ type: "success", result: expected });

            const streamed = await run({
                settings,
                arg: { ...prompt(), useStreaming: true },
                upstream: () =>
                    sse([
                        { type: "response.reasoning_summary_text.delta", delta: "reasoning" },
                        { type: "response.completed", response },
                        "[DONE]",
                    ]),
            });
            expect(streamed.result).toEqual({ type: "streaming" });
            expect(streamed.chunks.at(-1)).toEqual({ "0": expected });
            expect(streamed.parses).toEqual(["response"]);
        },
    );

    it("reads an OpenRouter instruct text choice", async () => {
        const recorded = await run({
            settings: {
                preset: { ...preset, aiModel: "openrouter", useInstructPrompt: true },
                secrets: { openrouterKey: "or-key" },
            },
            arg: prompt(),
            upstream: () => json({ choices: [{ text: answer }] }),
        });
        expect(recorded.calls[0].body).toHaveProperty("prompt", expect.any(String));
        expect(recorded.result).toEqual({ type: "success", result: "Hello" });
    });

    it("emits a single extracted Claude batch answer after thinking with Response Streaming off", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const pending = run({
            settings: {
                preset: { ...preset, aiModel: claude },
                providers: { claudeBatching: true, useStreaming: false },
            },
            arg: { ...prompt(), useStreaming: true },
            upstream: ({ url }) => {
                if (url.endsWith("/batches")) return json({ id: "batch" });
                if (url.endsWith("/batch")) return json({ processing_status: "ended" });
                const content = [
                    { type: "thinking", thinking: "reason" },
                    { type: "text", text: answer },
                ];
                return json({ result: { type: "succeeded", message: { content } } });
            },
        });
        await vi.advanceTimersByTimeAsync(3000);
        const recorded = await pending;
        expect(recorded.result).toEqual({ type: "streaming" });
        expect(recorded.chunks).toEqual([{ "0": "Hello" }]);
        expect(recorded.parses).toEqual(["response"]);
    });

    it.each(["model", "memory", "translate", "emotion"] as const)(
        "keeps a buffered %s request on Claude Messages when batching is enabled",
        async (mode) => {
            const recorded = await run({
                settings: {
                    preset: { ...preset, aiModel: claude, subModel: claude },
                    providers: { claudeBatching: true, useStreaming: true },
                },
                arg: { ...prompt(), useStreaming: false },
                mode,
                upstream: () => json({ content: [{ type: "text", text: answer }] }),
            });
            expect(recorded.calls).toMatchObject([
                { url: "https://api.anthropic.com/v1/messages", body: { stream: false } },
            ]);
            expect(recorded.result).toEqual({ type: "success", result: "Hello" });
        },
    );
});
