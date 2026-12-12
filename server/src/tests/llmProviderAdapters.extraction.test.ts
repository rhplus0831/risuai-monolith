// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { LLMFormat } from "../../../shared/llm.ts";
import { chat, createAdapterRuns, json, prompt } from "./llmProviderAdaptersHarness.ts";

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

    it("reads Responses output after a reasoning summary", async () => {
        const recorded = await run({
            settings: { preset: { ...preset, customAPIFormat: LLMFormat.OpenAIResponseAPI } },
            arg: prompt(),
            upstream: () =>
                json({
                    status: "completed",
                    output: [
                        { type: "reasoning", summary: [{ text: "reasoning" }] },
                        { type: "message", content: [{ type: "output_text", text: answer }] },
                    ],
                }),
        });
        expect(recorded.result).toEqual({ type: "success", result: "Hello" });
    });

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
