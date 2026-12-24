import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A request that runs in the tab (a plugin provider model, `requestChatDataMain` → `requestPlugin`;
// WebLLM alike) never reaches the server's id check, so the tab refuses it itself once a captured
// preset (the plugin context's prompt and model preset pair) is gone: up front (`requestChatData`,
// `requestChatDataMain`, which the plugin LLM API calls directly), before every attempt, and after
// the `replacerbeforeRequest` hooks, without calling the provider. While both exist, the provider
// and the model flags come from the captured model preset's main profile, whatever is selected.

const stubs = vi.hoisted(() => ({
    readRefs: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    getTools: vi.fn<(...args: unknown[]) => Promise<unknown[]>>(),
    getModelInfo: vi.fn<(id: string, scope?: unknown, profile?: unknown) => unknown>(),
    requestServer: vi.fn<typeof import("../transport").requestServer>(),
    hooks: {
        replacerbeforeRequest: new Set<(formated: unknown, mode: string) => Promise<unknown>>(),
        replacerafterRequest: new Set<(result: string, mode: string) => Promise<string>>(),
        providers: new Map<string, (params: unknown, abortSignal: unknown) => Promise<unknown>>(),
        providerOptions: new Map<string, unknown>(),
    },
}));

vi.mock("src/ts/storage/serverAuth", () => ({ authFetch: vi.fn(), getNodeServerProxyAuth: async () => "" }));
vi.mock("src/ts/storage/resourceClient", async () =>
    (await import("src/ts/storage/tests/resourceClientMock")).createResourceClientMock({
        readRefs: (...args: unknown[]) => stubs.readRefs(...args),
        getResourceEpoch: () => "epoch-1",
    }),
);
vi.mock("src/ts/process/request/transport", () => ({ requestServer: stubs.requestServer }));
vi.mock("src/ts/process/mcp/mcp", () => ({ getTools: (...args: unknown[]) => stubs.getTools(...args) }));
vi.mock("src/ts/plugins/pluginHooks", () => ({ pluginHooks: stubs.hooks }));
vi.mock("src/ts/plugins/apiV3/pluginContext", () => ({
    capturePluginContext: () => undefined,
    invokeHook: async (fn: (...args: unknown[]) => unknown, _context: unknown, ...args: unknown[]) => fn(...args),
}));
vi.mock("src/ts/parser/parser.svelte", async () => {
    // Exercise the prompt decoder while stubbing chat parsing.
    const { risuUnescape } = await import("../../../../../shared/cbs/evaluator.ts");
    return { risuUnescape, risuChatParser: (text: string) => text };
});
vi.mock("src/ts/process/transformers", () => ({ runTransformers: vi.fn() }));
vi.mock("src/ts/process/templates/chatTemplate", () => ({ applyChatTemplate: vi.fn() }));
vi.mock("src/ts/model/modellist", async () => {
    const types = await import("src/ts/model/types");
    return {
        ...types,
        getModelInfo: (id: string, scope?: unknown, profile?: unknown) => stubs.getModelInfo(id, scope, profile),
    };
});
vi.mock("src/ts/util", () => ({ sleep: async () => {}, checkPersonaBinded: () => null }));
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());

import { language } from "src/lang";
import { LLMFlags, LLMFormat } from "src/ts/model/types";
import { trackedRecord } from "src/ts/storage/records.svelte";
import { selectModelPreset, selectPreset, selection } from "src/ts/storage/selection.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { normalizeModelPreset, normalizeModelProfile } from "../../../../../shared/presets";
import { reformater, requestChatData, requestChatDataMain } from "../request";
import { applyChatTemplate } from "src/ts/process/templates/chatTemplate";
import { runTransformers } from "src/ts/process/transformers";
import type { ModelProfile } from "../../../../../shared/database";

const MODEL_PRESET_GONE = "The model preset this request runs with no longer exists";
const PRESET_GONE = "The preset this request runs with no longer exists";

/**
 * Prompt presets `pp-1`/`pp-2` and model presets `mp-1`/`mp-2`, each model preset's main profile
 * (`prof-1`/`prof-2`) on the legacy plugin model `custom` through its own provider
 * (`prov-1`/`prov-2`). The request captures the `1` pair; the `2` pair is selected.
 */
function boot() {
    installFlatDatabase({
        characters: [],
        botPresets: [
            { id: "pp-1", name: "PP 1" },
            { id: "pp-2", name: "PP 2" },
        ],
        modelPresets: [
            normalizeModelPreset({ name: "MP 1", mainSlot: { profileId: "prof-1" } }, { id: "mp-1" }),
            normalizeModelPreset({ name: "MP 2", mainSlot: { profileId: "prof-2" } }, { id: "mp-2" }),
        ],
        modelProfiles: [
            normalizeModelProfile({ id: "prof-1", name: "Prof 1", modelId: "custom", currentPluginProvider: "prov-1" }),
            normalizeModelProfile({ id: "prof-2", name: "Prof 2", modelId: "custom", currentPluginProvider: "prov-2" }),
        ],
        personas: [{ id: "p1", name: "U" }],
        useStreaming: false,
        requestRetrys: 0,
        genTime: 1,
        banCharacterset: [],
    });
    selectPreset("pp-2");
    selectModelPreset("mp-2");
}

/** Deletes a record of `kind` by id (as a deletion elsewhere in the tab, or a live update, would). */
function deleteRecord(kind: "presets" | "modelPresets", id: string) {
    const list = trackedRecord<{ id: string }[]>(kind)!;
    const index = list.findIndex((entry) => entry.id === id);
    expect(index).toBeGreaterThanOrEqual(0);
    list.splice(index, 1);
}

const captured = () => ({ chatRef: null, presetId: "pp-1", modelPresetId: "mp-1", personaId: "p1" });
const argOf = (extra: Record<string, unknown> = {}) =>
    ({
        formated: [{ role: "user", content: "hi" }],
        bias: {},
        useStreaming: false,
        pluginContext: captured(),
        ...extra,
    }) as never;

const provider1 = vi.fn(async () => ({ success: true, content: "from prov-1" }));
const provider2 = vi.fn(async () => ({ success: true, content: "from prov-2" }));
const originalResponse = globalThis.Response;

beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubs.getTools.mockReset().mockResolvedValue([]);
    stubs.requestServer.mockReset();
    stubs.getModelInfo.mockReset().mockImplementation((id: string) => ({
        id,
        format: LLMFormat.Plugin,
        flags: [LLMFlags.hasFullSystemPrompt],
        tokenizer: 0,
    }));
    provider1.mockClear();
    provider2.mockClear();
    stubs.hooks.replacerbeforeRequest.clear();
    stubs.hooks.replacerafterRequest.clear();
    stubs.hooks.providers.clear();
    stubs.hooks.providers.set("prov-1", provider1);
    stubs.hooks.providers.set("prov-2", provider2);
    boot();
});

afterEach(() => {
    vi.stubGlobal("Response", originalResponse);
    vi.restoreAllMocks();
});

describe("the tab reformater", () => {
    it("inserts system text literally into the first slot of a custom replacement", () => {
        const content = "$$x$$ $& $` $'";
        const messages = reformater(
            [
                { role: "user", content: "First" },
                { role: "system", content },
            ],
            [LLMFlags.hasFirstSystemPrompt],
            { systemContentReplacement: "[{{slot}}] {{slot}}", systemRoleReplacement: "assistant" },
        );
        expect(messages[1]).toEqual({ role: "assistant", content: `[${content}] {{slot}}` });
    });

    it("returns empty and joined all-system prompts with first-system support and still applies start-with-user handling", () => {
        const profile = { systemContentReplacement: "system: {{slot}}", systemRoleReplacement: "assistant" as const };
        for (const mustStartWithUser of [false, true]) {
            const flags: LLMFlags[] = [LLMFlags.hasFirstSystemPrompt];
            if (mustStartWithUser) flags.push(LLMFlags.mustStartWithUserInput);
            const user = mustStartWithUser ? [{ role: "user", content: " " }] : [];

            expect(reformater([], flags, profile)).toEqual(user);
            expect(
                reformater(
                    [
                        { role: "system", content: "Be brief." },
                        { role: "system", content: "Stay in character." },
                    ],
                    flags,
                    profile,
                ),
            ).toEqual([{ role: "system", content: "Be brief.\n\nStay in character." }, ...user]);
        }
    });
});

const requestIds = () => ({ presetId: "pp-1", modelPresetId: "mp-1", personaId: "p1" });

describe("tab request text and streaming", () => {
    it("unescapes the prompt without changing the caller's messages and passes a buffered reply to the replacer literally", async () => {
        stubs.getModelInfo.mockReturnValue({
            id: "custom",
            format: LLMFormat.OpenAICompatible,
            flags: [LLMFlags.hasFullSystemPrompt],
            tokenizer: 0,
        });
        const escaped = "\uE9B8\uE9B8user\uE9B9\uE9B9 \uE9BAhello\uE9BB";
        const formated = [{ role: "user" as const, content: escaped }];
        stubs.requestServer.mockResolvedValueOnce({ type: "success", result: "{{user}} (hello)" });
        const after = vi.fn(async (text: string) => text.replace("(hello)", "replaced"));
        stubs.hooks.replacerafterRequest.add(after);

        expect(await requestChatData({ formated, bias: {}, useStreaming: true }, "model")).toEqual({
            type: "success",
            result: "{{user}} replaced",
        });
        expect(formated[0].content).toBe(escaped);
        expect(stubs.requestServer).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ formated: [{ role: "user", content: "{{user}} (hello)" }], useStreaming: true }),
            "model",
            null,
        );
        expect(after).toHaveBeenCalledExactlyOnceWith("{{user}} (hello)", "model");
    });

    /** A plugin provider's answer sent piece by piece, which stays open unless it ends (`close`) or breaks off. */
    const pieces = (chunks: (string | Uint8Array)[], end: "close" | "open" | Error = "close") => {
        const cancel = vi.fn();
        const content = new ReadableStream<string | Uint8Array>(
            {
                pull(controller) {
                    if (chunks.length > 0) controller.enqueue(chunks.shift()!);
                    else if (end === "close") controller.close();
                    else if (end !== "open") controller.error(end);
                },
                cancel,
            },
            { highWaterMark: 0 },
        );
        return { answer: { success: true, content }, cancel };
    };
    const translate = (extra: Record<string, unknown> = {}, signal: AbortSignal | null = null) =>
        requestChatData(
            { formated: [], bias: {}, requestIds: requestIds(), profileId: "prof-1", ...extra },
            "translate",
            signal,
        );

    it("returns cumulative plugin snapshots without applying after-request replacers to a caller that reads a stream", async () => {
        stubs.hooks.providers.set("prov-1", async () => pieces(["{{user}} ", "(hello)"]).answer);
        const after = vi.fn(async (text: string) => text.replace("(hello)", "replaced"));
        stubs.hooks.replacerafterRequest.add(after);

        const response = await requestChatData(
            { formated: [], bias: {}, requestIds: requestIds(), useStreaming: true },
            "model",
        );
        expect(response).toMatchObject({ type: "streaming", model: "custom" });
        if (response.type !== "streaming") throw new Error("Expected a plugin stream");
        const reader = response.result.getReader();
        expect(await reader.read()).toEqual({ done: false, value: { "0": "{{user}} " } });
        expect(await reader.read()).toEqual({ done: false, value: { "0": "{{user}} (hello)" } });
        expect((await reader.read()).done).toBe(true);
        expect(after).not.toHaveBeenCalled();
    });

    const encoded = new TextEncoder().encode("{{user}} (hello) 한");
    it.each([
        { kind: "text", chunks: ["{{user}} ", "(hello) 한"] },
        { kind: "bytes", chunks: [encoded.slice(0, -1), encoded.slice(-1)] },
    ])(
        "joins a plugin stream of $kind for a caller that reads one answer and passes it to the replacer",
        async ({ chunks }) => {
            stubs.hooks.providers.set("prov-1", async () => pieces([...chunks]).answer);
            const after = vi.fn(async (text: string) => text.replace("(hello)", "replaced"));
            stubs.hooks.replacerafterRequest.add(after);

            for (const caller of [{ useStreaming: false }, {}]) {
                expect(await translate(caller)).toEqual({
                    type: "success",
                    result: "{{user}} replaced 한",
                    model: "custom",
                });
                expect(after).toHaveBeenLastCalledWith("{{user}} (hello) 한", "translate");
            }
            expect(after).toHaveBeenCalledTimes(2);
        },
    );

    it("retries a joined plugin stream that broke off or fails the response checks, as a buffered answer", async () => {
        Object.assign(trackedRecord<Record<string, unknown>>("providers")!, {
            requestRetrys: 2,
            minResponseLengthTranslate: 4,
        });
        const provider = vi
            .fn()
            .mockResolvedValueOnce(pieces(["Half an"], new Error("The provider hung up")).answer)
            .mockResolvedValueOnce(pieces(["N", "o."]).answer)
            .mockResolvedValueOnce(pieces(["The whole ", "answer"]).answer);
        stubs.hooks.providers.set("prov-1", provider);
        expect(await translate()).toEqual({ type: "success", result: "The whole answer", model: "custom" });
        expect(provider).toHaveBeenCalledTimes(3);

        trackedRecord<{ requestRetrys: number }>("providers")!.requestRetrys = 0;
        provider.mockResolvedValueOnce(pieces(["Half an"], new Error("The provider hung up")).answer);
        expect(await translate()).toEqual({ type: "fail", result: "The provider hung up", model: "custom" });
    });

    it("stops reading a plugin stream for a buffered caller when the request is aborted", async () => {
        const stream = pieces(["Half an"], "open");
        stubs.hooks.providers.set("prov-1", async () => stream.answer);
        const controller = new AbortController();
        const pending = translate({}, controller.signal);
        await vi.waitFor(() => expect(stream.answer.content.locked).toBe(true));
        controller.abort(new Error("stopped"));

        expect(await pending).toEqual({ type: "fail", result: "Aborted" });
        expect(stream.cancel).toHaveBeenCalledOnce();
    });
});

describe("a tab-run request's captured presets", () => {
    it("takes Plugin sampling fields from the captured preset and keeps zero top-k", async () => {
        const preset = trackedRecord<{ id: string }[]>("presets")!.find((entry) => entry.id === "pp-1")!;
        Object.assign(preset, {
            temperature: 45,
            frequencyPenalty: 30,
            PresensePenalty: -10,
            min_p: 0.2,
            repetition_penalty: 1.1,
            top_k: 0,
            top_p: 0.8,
        });

        await requestChatDataMain(argOf({ temperature: 0.9 }), "model");

        expect(provider1).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                temperature: 0.45,
                frequency_penalty: 0.3,
                presence_penalty: -0.1,
                min_p: 0.2,
                repetition_penalty: 1.1,
                top_k: 0,
                top_p: 0.8,
            }),
            null,
        );
    });

    it("passes global interception messages to the plugin provider with a trailing assistant kept last", async () => {
        trackedRecord<Record<string, unknown>>("providers")!.requestInterceptions = [
            {
                id: "instruction",
                enabled: true,
                modes: ["model"],
                position: "start",
                prompt: {
                    type: "plain",
                    type2: "normal",
                    role: "system",
                    text: "Global instruction.",
                    name: "Private label",
                },
            },
            {
                id: "reminder",
                enabled: true,
                modes: ["model"],
                position: "end",
                prompt: { type: "plain", type2: "normal", role: "bot", text: "Remember this." },
            },
        ];

        await requestChatDataMain(
            argOf({
                formated: [
                    { role: "user", content: "hi" },
                    { role: "assistant", content: "Prefill" },
                ],
            }),
            "model",
        );

        expect(provider1).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                prompt_chat: [
                    { role: "system", content: "Global instruction." },
                    { role: "user", content: "hi" },
                    { role: "assistant", content: "Remember this." },
                    { role: "assistant", content: "Prefill" },
                ],
            }),
            null,
        );
        expect(stubs.requestServer).not.toHaveBeenCalled();
    });

    it("runs the provider and the model flags of the captured model preset's main profile, whatever is selected", async () => {
        expect(await requestChatData(argOf(), "model")).toEqual({
            type: "success",
            result: "from prov-1",
            model: "custom",
        });
        expect(provider1).toHaveBeenCalledTimes(1);
        expect(provider2).not.toHaveBeenCalled();
        expect(stubs.requestServer).not.toHaveBeenCalled();
        expect(stubs.getModelInfo).toHaveBeenCalledWith(
            "custom",
            captured(),
            expect.objectContaining({ id: "prof-1", currentPluginProvider: "prov-1" }),
        );
        expect(selection.presetId).toBe("pp-2");
        expect(selection.modelPresetId).toBe("mp-2");
    });

    it("names a throwing V3 provider instead of the captured profile's legacy provider", async () => {
        const profile = trackedRecord<ModelProfile[]>("modelProfiles")!.find((entry) => entry.id === "prof-1")!;
        profile.modelId = "pluginmodel:::prov-v3";
        stubs.hooks.providers.set("prov-v3", async () => {
            throw new Error("boom");
        });

        expect(await requestChatData(argOf(), "model")).toEqual({
            type: "fail",
            result: "Plugin Error from prov-v3: boom",
            model: "pluginmodel:::prov-v3",
        });
    });

    const encodedError = new TextEncoder().encode("Error 한");
    it.each([
        { kind: "text", chunks: ["Error ", "한"] },
        { kind: "bytes", chunks: [encodedError.slice(0, -1), encodedError.slice(-1)] },
    ])("reads a provider failure streamed as $kind", async ({ chunks }) => {
        // happy-dom accepts strings as response body chunks, while Fetch requires bytes.
        vi.stubGlobal("Response", (await import("undici")).Response);
        const content = new ReadableStream<string | Uint8Array>({
            start(controller) {
                for (const chunk of chunks) controller.enqueue(chunk);
                controller.close();
            },
        });
        stubs.hooks.providers.set("prov-1", async () => ({ success: false, content }));

        expect(await requestChatData(argOf(), "model")).toEqual({
            type: "fail",
            result: "Error 한",
            model: "custom",
        });
        expect(content.locked).toBe(false);
    });

    it("blocks the legacy custom plugin model when blockPlugins is true and permits it otherwise", async () => {
        expect(await requestChatDataMain(argOf({ blockPlugins: true }), "model")).toEqual({
            type: "fail",
            result: "Plugin calls are blocked by the caller.",
        });
        expect(provider1).not.toHaveBeenCalled();
        expect(provider2).not.toHaveBeenCalled();
        expect(stubs.requestServer).not.toHaveBeenCalled();

        expect(await requestChatDataMain(argOf(), "model")).toEqual({
            type: "success",
            result: "from prov-1",
            model: "custom",
        });
        expect(provider1).toHaveBeenCalledTimes(1);
    });

    it("is refused up front, before the tools and the provider, once its captured model preset or preset is gone", async () => {
        deleteRecord("modelPresets", "mp-1");
        expect(await requestChatData(argOf(), "model")).toEqual({ type: "fail", result: MODEL_PRESET_GONE });
        expect(await requestChatDataMain(argOf(), "model")).toEqual({ type: "fail", result: MODEL_PRESET_GONE });
        deleteRecord("presets", "pp-1");
        expect(await requestChatData(argOf(), "model")).toEqual({ type: "fail", result: PRESET_GONE });
        expect(await requestChatDataMain(argOf(), "model")).toEqual({ type: "fail", result: PRESET_GONE });
        expect(stubs.getTools).not.toHaveBeenCalled();
        expect(stubs.getModelInfo).not.toHaveBeenCalled();
        expect(provider1).not.toHaveBeenCalled();
        expect(provider2).not.toHaveBeenCalled();
        // The selected pair is untouched and still serves a request without a scope.
        const unscoped = { ...(argOf() as Record<string, unknown>), pluginContext: undefined } as never;
        expect(await requestChatData(unscoped, "model")).toMatchObject({ type: "success", result: "from prov-2" });
    });

    it("skips the retry hook if the captured model preset disappears during the first attempt", async () => {
        trackedRecord<{ requestRetrys: number }>("providers")!.requestRetrys = 1;
        const hook = vi.fn(async (formated: unknown) => formated);
        stubs.hooks.replacerbeforeRequest.add(hook);
        const provider = vi.fn(async () => {
            deleteRecord("modelPresets", "mp-1");
            return { success: false, content: "retryable failure" };
        });
        stubs.hooks.providers.set("prov-1", provider);

        expect(await requestChatData(argOf(), "model")).toEqual({ type: "fail", result: MODEL_PRESET_GONE });
        expect(hook).toHaveBeenCalledOnce();
        expect(provider).toHaveBeenCalledOnce();
        expect(provider2).not.toHaveBeenCalled();
        expect(stubs.requestServer).not.toHaveBeenCalled();
    });

    it("is refused, without the provider, when a captured preset is deleted while the tools load or during a replacerbeforeRequest hook", async () => {
        stubs.getTools.mockImplementationOnce(async () => {
            deleteRecord("presets", "pp-1");
            return [];
        });
        expect(await requestChatData(argOf(), "model")).toEqual({ type: "fail", result: PRESET_GONE });
        expect(provider1).not.toHaveBeenCalled();

        boot();
        const hook = vi.fn(async (formated: unknown) => {
            deleteRecord("modelPresets", "mp-1");
            return formated;
        });
        stubs.hooks.replacerbeforeRequest.add(hook);
        expect(await requestChatData(argOf(), "model")).toEqual({ type: "fail", result: MODEL_PRESET_GONE });
        expect(hook).toHaveBeenCalledTimes(1);
        expect(provider1).not.toHaveBeenCalled();
        expect(provider2).not.toHaveBeenCalled();
        expect(stubs.getModelInfo).not.toHaveBeenCalled();
    });
});

// A chatless caller that sends several requests as one run (the tab's translator pipeline) captures
// the ids a chatless request would read (`requestIds`), and a request may name the profile it runs
// on (`profileId`) instead of its mode's slot.
describe("a chatless request's captured ids and named profile", () => {
    const chatless = (extra: Record<string, unknown> = {}) =>
        ({
            formated: [{ role: "user", content: "hi" }],
            bias: {},
            useStreaming: false,
            requestIds: requestIds(),
            ...extra,
        }) as never;

    it("runs on the captured model preset's main profile, whatever is selected, and never sends the ids to the provider", async () => {
        expect(await requestChatData(chatless(), "model")).toEqual({
            type: "success",
            result: "from prov-1",
            model: "custom",
        });
        expect(provider1).toHaveBeenCalledTimes(1);
        expect(provider2).not.toHaveBeenCalled();
        expect(stubs.getModelInfo).toHaveBeenCalledWith(
            "custom",
            requestIds(),
            expect.objectContaining({ id: "prof-1", currentPluginProvider: "prov-1" }),
        );
        // Without captured ids the selection serves, as before.
        expect(await requestChatData(chatless({ requestIds: undefined }), "model")).toMatchObject({
            result: "from prov-2",
        });
        expect(selection.presetId).toBe("pp-2");
        expect(selection.modelPresetId).toBe("mp-2");
    });

    it("is refused once a captured preset is gone: up front, or while the tools load, without the provider", async () => {
        deleteRecord("modelPresets", "mp-1");
        expect(await requestChatData(chatless(), "model")).toEqual({ type: "fail", result: MODEL_PRESET_GONE });
        expect(await requestChatDataMain(chatless(), "model")).toEqual({
            type: "fail",
            result: MODEL_PRESET_GONE,
        });
        expect(stubs.getTools).not.toHaveBeenCalled();
        boot();
        deleteRecord("presets", "pp-1");
        expect(await requestChatData(chatless(), "model")).toEqual({ type: "fail", result: PRESET_GONE });
        boot();
        stubs.getTools.mockImplementationOnce(async () => {
            deleteRecord("modelPresets", "mp-1");
            return [];
        });
        expect(await requestChatData(chatless(), "model")).toEqual({ type: "fail", result: MODEL_PRESET_GONE });
        expect(provider1).not.toHaveBeenCalled();
        expect(provider2).not.toHaveBeenCalled();
    });

    it("runs on the named profile over the captured model preset's slot, and refuses a missing named profile without a retry or a fallback", async () => {
        // The captured model preset's main profile is prof-1; the request names prof-2. The fixture's
        // sub slot (the `translate` route) names no existing profile, which a named profile makes moot.
        expect(await requestChatData(chatless({ profileId: "prof-2" }), "translate")).toEqual({
            type: "success",
            result: "from prov-2",
            model: "custom",
        });
        expect(provider2).toHaveBeenCalledTimes(1);
        expect(provider1).not.toHaveBeenCalled();
        expect(stubs.getModelInfo).toHaveBeenCalledWith(
            "custom",
            requestIds(),
            expect.objectContaining({ id: "prof-2", currentPluginProvider: "prov-2" }),
        );
        // A deleted profile: its own refusal, `noRetry`, and no provider (the slot is not consulted).
        for (const mode of ["translate", "model"] as const) {
            expect(await requestChatData(chatless({ profileId: "gone" }), mode)).toEqual({
                type: "fail",
                noRetry: true,
                result: language.modelProfiles.missingNamedRequest,
            });
        }
        expect(await requestChatDataMain(chatless({ profileId: "gone", staticModel: "custom" }), "model")).toEqual({
            type: "fail",
            noRetry: true,
            result: language.modelProfiles.missingNamedRequest,
        });
        expect(provider1).not.toHaveBeenCalled();
        expect(provider2).toHaveBeenCalledTimes(1);
        expect(stubs.requestServer).not.toHaveBeenCalled();
    });
});

describe("reverse proxy routing", () => {
    it("blocks a Plugin-format reverse proxy profile when blockPlugins is true and permits it otherwise", async () => {
        const profile = trackedRecord<ModelProfile[]>("modelProfiles")!.find((entry) => entry.id === "prof-1")!;
        profile.modelId = "reverse_proxy";
        profile.customAPIFormat = LLMFormat.Plugin;
        profile.customProxyRequestModel = "plugin-proxy-model";
        stubs.getModelInfo.mockImplementation((id) => ({
            id,
            format: LLMFormat.OpenAICompatible,
            flags: [LLMFlags.hasFullSystemPrompt],
            tokenizer: 0,
        }));

        expect(await requestChatData(argOf({ blockPlugins: true }), "model")).toEqual({
            type: "fail",
            result: "Plugin calls are blocked by the caller.",
        });
        expect(provider1).not.toHaveBeenCalled();
        expect(provider2).not.toHaveBeenCalled();
        expect(stubs.requestServer).not.toHaveBeenCalled();

        expect(await requestChatData(argOf(), "model")).toMatchObject({ type: "success", result: "from prov-1" });
        expect(provider1).toHaveBeenCalledTimes(1);
    });

    it("omits a captured preset's disabled temperature from WebLLM and accepts a zero override", async () => {
        const preset = trackedRecord<{ id: string; temperature: number }[]>("presets")!.find(
            (entry) => entry.id === "pp-1",
        )!;
        preset.temperature = -1000;
        stubs.getModelInfo.mockReturnValue({
            id: "custom",
            internalID: "tiny",
            format: LLMFormat.WebLLM,
            flags: [],
            tokenizer: 0,
        });
        vi.mocked(applyChatTemplate).mockReturnValue("local prompt");
        const generate = vi.mocked(runTransformers).mockClear().mockResolvedValue({ generated_text: "local answer" });

        await requestChatDataMain(argOf(), "model");
        await requestChatDataMain(argOf({ temperature: 0 }), "model");

        expect(generate).toHaveBeenCalledTimes(2);
        expect(generate.mock.calls[0][2]).not.toHaveProperty("temperature");
        expect(generate.mock.calls[1][2]).toHaveProperty("temperature", 0);
    });

    it("runs WebLLM and Plugin profiles in the tab and sends every other custom format to the server", async () => {
        const profile = trackedRecord<ModelProfile[]>("modelProfiles")!.find((entry) => entry.id === "prof-1")!;
        profile.modelId = "reverse_proxy";
        profile.customProxyRequestModel = "hf:::captured-local-model";
        // A reverse proxy's catalogue format is server-run; its captured profile chooses the format.
        stubs.getModelInfo.mockImplementation((id) => ({
            id,
            internalID: "catalogue-model",
            format: LLMFormat.OpenAICompatible,
            flags: [LLMFlags.hasFullSystemPrompt],
            tokenizer: 0,
        }));
        vi.mocked(applyChatTemplate).mockReturnValue("local prompt");
        vi.mocked(runTransformers).mockResolvedValue({ generated_text: "local answer\nU： next turn" });
        stubs.requestServer.mockResolvedValue({ type: "success", result: "server answer" });

        for (const format of [
            LLMFormat.WebLLM,
            LLMFormat.Plugin,
            ...Object.values(LLMFormat).filter((value) => value !== LLMFormat.WebLLM && value !== LLMFormat.Plugin),
        ]) {
            profile.customAPIFormat = format;
            provider1.mockClear();
            stubs.requestServer.mockClear();
            vi.mocked(runTransformers).mockClear();
            const result = await requestChatData(argOf(), "model");

            if (format === LLMFormat.Plugin) {
                expect(result).toMatchObject({ type: "success", result: "from prov-1" });
                expect(provider1).toHaveBeenCalledTimes(1);
                expect(stubs.requestServer).not.toHaveBeenCalled();
                expect(runTransformers).not.toHaveBeenCalled();
            } else if (format === LLMFormat.WebLLM) {
                expect(result).toMatchObject({ type: "success", result: "local answer" });
                expect(runTransformers).toHaveBeenCalledExactlyOnceWith(
                    expect.anything(),
                    "captured-local-model",
                    expect.anything(),
                );
                expect(provider1).not.toHaveBeenCalled();
                expect(stubs.requestServer).not.toHaveBeenCalled();
            } else {
                expect(result).toMatchObject({ type: "success", result: "server answer" });
                expect(stubs.requestServer).toHaveBeenCalledExactlyOnceWith(expect.anything(), "model", null);
                expect(provider1).not.toHaveBeenCalled();
                expect(runTransformers).not.toHaveBeenCalled();
            }
        }
        expect(provider2).not.toHaveBeenCalled();
    });
});

describe("unloaded pluginmodel::: refusal on the tab", () => {
    it("fails closed locally without retries or server dispatch when a pluginmodel::: id is not registered", async () => {
        const profile = trackedRecord<ModelProfile[]>("modelProfiles")!.find((entry) => entry.id === "prof-1")!;
        profile.modelId = "pluginmodel:::unloaded";
        stubs.getModelInfo.mockImplementation((id) => ({
            id,
            format: LLMFormat.OpenAICompatible,
            flags: [],
            tokenizer: 0,
        }));

        expect(await requestChatDataMain(argOf(), "model")).toEqual({
            type: "fail",
            result: language.pluginProviderNotFound,
            model: "pluginmodel:::unloaded",
            noRetry: true,
        });
        expect(stubs.requestServer).not.toHaveBeenCalled();

        trackedRecord<{ requestRetrys?: number }>("providers")!.requestRetrys = 3;
        expect(await requestChatData(argOf(), "model")).toEqual({
            type: "fail",
            result: language.pluginProviderNotFound,
            model: "pluginmodel:::unloaded",
            noRetry: true,
        });
        expect(stubs.requestServer).not.toHaveBeenCalled();

        expect(await requestChatDataMain(argOf({ blockPlugins: true }), "model")).toEqual({
            type: "fail",
            result: "Plugin calls are blocked by the caller.",
        });
        expect(stubs.requestServer).not.toHaveBeenCalled();
    });
});
