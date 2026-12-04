// @vitest-environment node
import { expect, it } from "vitest";
import { LLMFormat } from "../../../shared/llm.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import type { ToolDescriptor } from "../../../shared/llm/request.ts";
import { resolveRequestModel, type ResolvedRequestModel } from "../llm/request.ts";
import type { RequestDb } from "../llm/settings.ts";
import { dedupeToolDescriptors, serializeToolSchemas } from "../llm/toolSchemas.ts";
import { chat, createAdapterRuns, prompt, ROLL_DICE } from "./llmProviderAdaptersHarness.ts";
import { body, chat as upstreamChat, harness, jobSpec, makeRecords, run, terminal } from "./llmRequestsHarness.ts";

it("deduplicates equivalent schemas regardless of object key order, preserving first declarations and conflicts", () => {
    const first: ToolDescriptor = {
        name: "lookup",
        description: "Look up a term",
        inputSchema: {
            type: "object",
            properties: { term: { type: "string", description: "Search" } },
            required: ["term"],
        },
    };
    const reordered: ToolDescriptor = {
        name: "lookup",
        description: "Look up a term",
        inputSchema: {
            required: ["term"],
            properties: { term: { description: "Search", type: "string" } },
            type: "object",
        },
    };
    const other = { ...first, name: "other" };
    const descriptionConflict = { ...first, description: "Different purpose" };
    const schemaConflict = { ...first, inputSchema: { type: "object", properties: { term: { type: "number" } } } };
    const descriptors = [first, other, structuredClone(first), reordered, descriptionConflict, schemaConflict];
    const before = JSON.stringify(descriptors);
    const expected = [first, other, descriptionConflict, schemaConflict];
    const deduped = dedupeToolDescriptors(descriptors);
    expect(deduped).toEqual(expected);
    deduped.forEach((tool, index) => expect(tool).toBe(expected[index]));
    const resolved: ResolvedRequestModel = {
        kind: "resolved",
        aiModel: "gpt4o",
        profile: undefined,
        db: {} as RequestDb,
        modelInfo: { ...resolveModelInfo("gpt4o"), format: LLMFormat.OpenAICompatible },
    };
    expect(JSON.parse(serializeToolSchemas(resolved, deduped)!)).toEqual(
        expected.map((tool) => ({
            type: "function",
            function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
        })),
    );
    expect(JSON.stringify(descriptors)).toBe(before);
});

it("serializes the offered schemas in the resolved adapter's tools form and charges nothing when no tools are sent", () => {
    const descriptors: ToolDescriptor[] = [
        {
            name: "lookup",
            description: "Look up a term",
            inputSchema: {
                type: "object",
                properties: { term: { type: ["string", "null"] } },
                required: ["term"],
            },
        },
    ];
    const before = structuredClone(descriptors);
    const parameters = {
        type: "object",
        properties: { term: { type: "string", nullable: true } },
        required: ["term"],
    };
    const fn = { name: "lookup", description: "Look up a term", parameters };
    const resolved = (format: LLMFormat, aiModel = "test", db = {}): ResolvedRequestModel => ({
        kind: "resolved",
        aiModel,
        profile: undefined,
        db: db as RequestDb,
        modelInfo: { ...resolveModelInfo("gpt4o"), format },
    });
    const forms: [LLMFormat, unknown][] = [
        [LLMFormat.OpenAICompatible, [{ type: "function", function: fn }]],
        [LLMFormat.OpenAIResponseAPI, [{ type: "function", ...fn }]],
        [LLMFormat.Anthropic, [{ name: fn.name, description: fn.description, input_schema: parameters }]],
        [LLMFormat.GoogleCloud, { functionDeclarations: [fn] }],
    ];
    for (const [format, expected] of forms) {
        expect(serializeToolSchemas(resolved(format), descriptors), String(format)).toBe(JSON.stringify(expected));
        expect(serializeToolSchemas(resolved(format), [])).toBeNull();
    }
    for (const format of [LLMFormat.AWSBedrockClaude, LLMFormat.NovelAI, LLMFormat.Ooba, LLMFormat.Mistral]) {
        expect(serializeToolSchemas(resolved(format), descriptors)).toBeNull();
    }
    expect(serializeToolSchemas(resolved(LLMFormat.AWSBedrockClaude, "reverse_proxy"), descriptors)).toBe(
        JSON.stringify(forms[2][1]),
    );
    for (const [format, expected] of forms.slice(0, 3)) {
        expect(
            serializeToolSchemas(
                resolved(LLMFormat.Ollama, "ollama-cloud", { ollamaRequestFormat: format }),
                descriptors,
            ),
        ).toBe(JSON.stringify(expected));
    }
    expect(descriptors).toEqual(before);
});

it("sends the same deduplicated schemas on standalone requests as the prompt estimate", async () => {
    const records = makeRecords();
    const { spec } = jobSpec(records);
    const resolved = resolveRequestModel({ db: spec.loaded.db, getModelInfo: resolveModelInfo }, "model", spec.arg);
    const lookup: ToolDescriptor = {
        name: "lookup",
        description: "Find a term",
        inputSchema: { type: "object", properties: { term: { type: "string" } }, required: ["term"] },
    };
    const duplicate: ToolDescriptor = {
        ...lookup,
        inputSchema: { required: ["term"], properties: { term: { type: "string" } }, type: "object" },
    };
    const conflict = { ...lookup, description: "Find a title" };
    const estimate = serializeToolSchemas(resolved, [lookup, conflict]);
    const { calls, registry } = harness(records, () => upstreamChat("done"));
    try {
        const { events } = await run(registry, body({}, { tools: [lookup, duplicate, conflict] }));
        expect(terminal(events)).toEqual([{ type: "result", response: { type: "success", result: "done" } }]);
        expect(calls).toHaveLength(1);
        expect(estimate).not.toBeNull();
        expect(JSON.parse(calls[0].body).tools).toEqual(JSON.parse(estimate!));
    } finally {
        await registry.dispose();
    }
});

it("reserves and sends tools for a Mistral model reached through an OpenAI-compatible route", async () => {
    const model = "mistral-small-latest";
    const { run } = createAdapterRuns({ next: 0 });
    for (const preset of [
        { aiModel: model },
        { aiModel: "reverse_proxy", customAPIFormat: LLMFormat.OpenAICompatible, customProxyRequestModel: model },
    ]) {
        const arg = prompt();
        const tools = [ROLL_DICE];
        const { spec } = jobSpec(makeRecords({ preset }));
        const resolved = resolveRequestModel(
            { db: spec.loaded.db, getModelInfo: (id) => resolveModelInfo(id) },
            "model",
            arg,
        );
        expect(resolved.kind).toBe("resolved");
        if (resolved.kind !== "resolved") throw new Error(resolved.result);
        const schema = serializeToolSchemas(resolved, tools);
        const recorded = await run({ settings: { preset }, arg, tools, upstream: () => chat("bonjour") });
        expect(recorded.result).toEqual({ type: "success", result: "bonjour" });
        expect(recorded.calls).toHaveLength(1);
        const body = recorded.calls[0].body;
        expect(body).toMatchObject({ model });
        if (preset.aiModel === model) {
            expect(schema).toBeNull();
            expect(body).not.toHaveProperty("tools");
        } else {
            expect(schema).not.toBeNull();
            expect(body).toHaveProperty("tools", JSON.parse(schema!));
        }
    }
});
