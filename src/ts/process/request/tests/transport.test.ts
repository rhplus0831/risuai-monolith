// The default (happy-dom) environment, not `node`: the transport reads the settings through the
// record views, whose records need Svelte's client `$state` (the node environment compiles
// `.svelte.ts` modules for the server, where `$state` is not a proxy).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmRequestBody, LlmRequestEvent, StreamResponseChunk } from "../../../../../shared/llm/request.ts";
import type { MCPToolWithURL } from "../../mcp/mcp";

// The client half of `POST /api/llm/request` (`src/ts/process/request/transport.ts`): the context
// and the arguments are taken before the first await; the pending saves are flushed (a refused
// flush fails, an abort anywhere before the POST sends nothing); the body's shape; the SSE events in
// order (frames split across reads, the chunk grammar, inlays and tool records written before any
// later event, callbacks answered without holding up the stream, one answer per callback id,
// nothing started after the request ended); the terminals (EOF without one is a failure); the HTTP
// refusals (412 through the epoch handler). The server side is in
// `server/src/tests/llmRequests*.test.ts`.

const stubs = vi.hoisted(() => ({
    fetch: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
    flush: vi.fn<() => Promise<unknown>>(),
    alertError: vi.fn(),
    appendFetchLog: vi.fn(),
    callTool: vi.fn<typeof import("../../mcp/mcp").callTool>(),
    getTools: vi.fn<typeof import("../../mcp/mcp").getTools>(),
    decodeToolCall: vi.fn<(inner: string) => Promise<unknown>>(),
    encodeToolCall: vi.fn<(record: unknown) => Promise<string>>(),
    saveInlayedSignature: vi.fn<(id: string, signature: unknown) => Promise<string>>(),
    writeInlayImage: vi.fn<(image: unknown, arg: unknown) => Promise<string>>(),
    setInlayAsset: vi.fn<(id: string, asset: unknown) => Promise<void>>(),
    parserScoped: vi.fn<(text: string, arg: unknown, scope: unknown) => string>(),
    /** `readRefs`: answers each requested chat with an empty chat of that id (a load of an unloaded chat). */
    readRefs: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    epochMismatch: vi.fn((epoch: string) =>
        Object.assign(new Error(`replaced ${epoch}`), { name: "ResourceEpochMismatchError", epoch }),
    ),
    /** Each `getModelInfoForMode` call's arguments: the mode and the request's preset scope. */
    modelInfoCalls: [] as unknown[][],
    db: {
        aiModel: "reverse_proxy",
        currentPluginProvider: "",
        customTokenizer: "tik",
        googleClaudeTokenizing: false,
        useTokenizerCaching: true,
    } as Record<string, unknown>,
    selected: {
        bound: null as { id: string } | null,
    },
}));

vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: stubs.alertError,
    }),
);
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({ appendFetchLog: stubs.appendFetchLog }),
);
vi.mock("src/ts/model/modellist", async () => {
    // The mode's model id is resolved through the real slot routing (`resolveModelSlot`), so the
    // metadata follows the main profile of the model preset the scope names.
    const { resolveModelSlot } = await import("src/ts/storage/settingsViews.svelte");
    const infoOf = (id: string) => ({
        id,
        tokenizer: 1,
        internalID: id === "reverse_proxy" ? undefined : `internal-${id}`,
        flags: id === "with-images" ? [3] : [],
    });
    return {
        LLMFormat: { Plugin: -1, WebLLM: -2 },
        LLMFlags: { hasImageInput: 3 },
        getModelInfo: (id: string) => infoOf(id),
        getModelInfoForMode: (mode: string, scope?: { presetId: string; modelPresetId: string }) => {
            stubs.modelInfoCalls.push([mode, scope]);
            return infoOf(resolveModelSlot(mode as never, scope as never).modelId ?? "");
        },
    };
});
vi.mock("src/ts/network/generationJobs", async () =>
    (await import("src/ts/network/tests/generationJobsMock")).createGenerationJobsMock({
        generationClientId: () => "tab-1",
    }),
);
vi.mock("src/ts/parser/parser.svelte", () => ({
    risuChatParserScoped: stubs.parserScoped,
    risuUnescape: (text: string) => text,
}));
vi.mock("src/ts/plugins/pluginHooks", () => ({
    pluginHooks: {
        providerOptions: new Map([["legacy", { tokenizer: "llama" }]]),
        replacerbeforeRequest: new Set(),
        replacerafterRequest: new Set(),
    },
}));
vi.mock("src/ts/process/transformers", () => ({ runTransformers: vi.fn() }));
vi.mock("src/ts/process/templates/chatTemplate", () => ({ applyChatTemplate: vi.fn() }));
vi.mock("src/ts/process/stringlize", () => ({ unstringlizeChat: vi.fn() }));
vi.mock("src/ts/storage/serverAuth", () => ({
    authFetch: (path: string, init?: RequestInit) => stubs.fetch(path, init),
}));
vi.mock("src/ts/storage/resourceClient", async () =>
    (await import("src/ts/storage/tests/resourceClientMock")).createResourceClientMock({
        epochMismatch: stubs.epochMismatch,
        getResourceEpoch: () => "epoch-1",
        // The chat module's own reads (a load of a chat the transport needs).
        readRefs: (...args: unknown[]) => stubs.readRefs(...args),
    }),
);
vi.mock("src/ts/storage/resourceSync.svelte", async () =>
    (await import("../../../tests/bootMocks")).createBootMock("resourceSync", {
        // These fixtures drive only the save barrier, with arbitrary resolved values or a void latch.
        flushResources: () =>
            stubs.flush() as ReturnType<typeof import("../../../storage/resourceSync.svelte").flushResources>,
    }),
);
vi.mock("src/ts/util", () => ({ checkPersonaBinded: () => stubs.selected.bound }));
vi.mock("../../files/inlays", () => ({
    saveInlayedSignature: stubs.saveInlayedSignature,
    writeInlayImage: stubs.writeInlayImage,
    setInlayAsset: stubs.setInlayAsset,
}));
vi.mock("../../mcp/mcp", () => ({
    getTools: stubs.getTools,
    callTool: stubs.callTool,
    decodeToolCall: stubs.decodeToolCall,
    encodeToolCall: stubs.encodeToolCall,
}));

import { language } from "src/lang";
import { initializeRecords, trackedRecord } from "src/ts/storage/records.svelte";
import { takeRecordFields } from "src/ts/storage/tests/takeRecordFields";
import { selectCharacter, selectModelPreset, selectPersona, selectPreset } from "src/ts/storage/selection.svelte";
import { activeMainProfile } from "src/ts/storage/settingsViews.svelte";
import { normalizeModelPreset, normalizeModelProfile } from "../../../../../shared/presets";
import { dynamicModelOf } from "../../../../../shared/llm/models";
import { requestServer, requestServerOoc } from "../transport";
import { requestChatData, requestChatDataMain } from "../request";
import type { PluginCallContext } from "src/ts/plugins/apiV3/pluginContext";
import { chatBindingPatch } from "src/ts/storage/chatBinding.svelte";
import {
    acceptRemoteChat,
    assembleChats,
    createChat,
    findChat,
    forgetCharacter,
    installCharacterChats,
} from "src/ts/storage/chatStore.svelte";

/** A complete binding: the selected prompt preset, model preset, and persona. */
const BOUND = { modelPresetId: "preset-1", promptPresetId: "preset-1", bindedPersona: "persona-1" };

const fixtureCharacters = () => [
    { chaId: "char-1", type: "character", name: "Char 1", chatPage: 0, chats: [{ id: "chat-1", message: [] }] },
    { chaId: "char-2", type: "character", name: "Char 2", chatPage: 0, chats: [{ id: "chat-2", message: [] }] },
    // `chat-9` (the request chat the cases name) is bound to the selected records.
    {
        chaId: "char-9",
        type: "character",
        name: "Char 9",
        chatPage: 0,
        chats: [{ id: "chat-9", ...BOUND, message: [] }],
    },
    { chaId: "other", type: "character", name: "Other", chatPage: 0, chats: [{ id: "k", message: [] }] },
];

/**
 * Holds the fixture's chats in the chat module, as boot assembles them (the records hold no chats):
 * loaded, except the chats of the characters in `unloaded`, held as their summaries and read through
 * `stubs.readRefs` when the transport loads them.
 */
function assembleFixture(unloaded: readonly string[]) {
    const characters = fixtureCharacters();
    const chats = characters.flatMap((char) =>
        char.chats.map((chat) =>
            unloaded.includes(char.chaId)
                ? { characterId: char.chaId, id: chat.id, revision: "r1", name: chat.id, fmIndex: -1 }
                : { characterId: char.chaId, id: chat.id, revision: "r1", trashedAt: null, data: chat as never },
        ),
    );
    const orders = characters.map((char) => ({
        characterId: char.chaId,
        revision: "o1",
        ids: char.chats.map((chat) => chat.id),
    }));
    assembleChats(characters, chats, orders);
}

/**
 * The settings installed in the records (as the removed `setDatabaseLite` installed a database;
 * there is no whole-database object any more), since the transport reads them through the record
 * views: `stubs.db`'s model fields (`aiModel` as the model id) in the main profile of each model
 * preset (`profile-<model preset id>`; the model presets share the prompt presets' ids), its section
 * fields in their sections, two personas, two characters (the transport reads the selected one);
 * preset-1 (both kinds), persona-1, and char-1 selected. `preset-ctx` and the model preset `model-ctx` are the pair a
 * plugin context captures in the cases below: never selected, so a request that carries them proves
 * the capture (a captured preset that does not exist is refused).
 */
function installSettings(extra: Record<string, unknown> = {}) {
    const { aiModel, currentPluginProvider, customTokenizer, ...raw } = { ...stubs.db, ...extra };
    raw.botPresets = [
        { id: "preset-1", name: "Preset 1" },
        { id: "preset-2", name: "Preset 2" },
        { id: "preset-ctx", name: "Preset ctx" },
    ];
    const modelPresetIds = ["preset-1", "preset-2", "preset-ctx", "model-ctx"];
    raw.modelPresets = modelPresetIds.map((id) =>
        normalizeModelPreset({ name: id, mainSlot: { profileId: `profile-${id}` } }, { id }),
    );
    raw.modelProfiles = modelPresetIds.map((id) =>
        normalizeModelProfile({
            id: `profile-${id}`,
            name: id,
            modelId: aiModel,
            currentPluginProvider,
            customTokenizer,
        }),
    );
    raw.personas = [
        { id: "persona-1", name: "Persona 1" },
        { id: "persona-2", name: "Persona 2" },
    ];
    // `char-9`/`chat-9` is the request chat the cases name, `other`/`k` the chat a `cbs` callback names
    // instead: the transport loads both before it works for them (refusing a chat the store does not
    // list), so they are held here, loaded.
    const characters = fixtureCharacters();
    // Assembling the visible chats alone keeps earlier revisions and local writes that can block a refresh.
    for (const { chaId } of characters) forgetCharacter(chaId);
    raw.characters = characters;
    initializeRecords(takeRecordFields(raw));
    assembleFixture([]);
    selectPreset("preset-1");
    selectModelPreset("preset-1");
    selectPersona("persona-1");
    selectCharacter("char-1");
}

const baseArg = () => ({ formated: [{ role: "user" as const, content: "hi" }], bias: {}, useStreaming: false });
const flushTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const settledOrPending = async <T>(promise: Promise<T>) =>
    Promise.race([promise.then(() => "settled" as const), flushTick().then(() => "pending" as const)]);
function deferred<T = void>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

/** The SSE text of `events`, as the server writes it. */
const frames = (events: LlmRequestEvent[]) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
const sseResponse = (events: LlmRequestEvent[]) =>
    new Response(frames(events), { status: 200, headers: { "content-type": "text/event-stream" } });
/** An SSE response whose bytes the test pushes. */
function controlledResponse() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const response = new Response(
        new ReadableStream<Uint8Array>({
            start(c) {
                controller = c;
            },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const encoder = new TextEncoder();
    return {
        response,
        push: (text: string) => controller.enqueue(encoder.encode(text)),
        pushBytes: (bytes: Uint8Array) => controller.enqueue(bytes),
        event: (event: LlmRequestEvent) => controller.enqueue(encoder.encode(frames([event]))),
        close: () => controller.close(),
    };
}
const posted = () => stubs.fetch.mock.calls.filter(([path]) => path === "/api/llm/request");
const postedBody = (): LlmRequestBody => JSON.parse(posted()[0][1]!.body as string);
const answers = () =>
    stubs.fetch.mock.calls
        .filter(([path]) => path.startsWith("/api/llm/request/") && path.endsWith("/answer"))
        .map(([path, init]) => ({ path, body: JSON.parse(init!.body as string) }));
const accepted = { type: "accepted", id: "req-1" } as const;
const success = { type: "result", response: { type: "success", result: "ok" } } as const;

async function collect(stream: ReadableStream<StreamResponseChunk>) {
    const reader = stream.getReader();
    const chunks: unknown[] = [];
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            return chunks;
        }
        chunks.push(value);
    }
}

beforeEach(() => {
    vi.useRealTimers();
    for (const fn of Object.values(stubs)) {
        if (typeof fn === "function" && "mockReset" in fn) {
            (fn as { mockReset(): void }).mockReset();
        }
    }
    stubs.flush.mockResolvedValue({ ok: true });
    stubs.fetch.mockImplementation(async (path) =>
        path.endsWith("/answer") ? Response.json({ accepted: true }) : sseResponse([accepted, success]),
    );
    stubs.callTool.mockResolvedValue([{ type: "text", text: "tool says" }]);
    stubs.getTools.mockResolvedValue([]);
    stubs.decodeToolCall.mockResolvedValue(undefined);
    stubs.encodeToolCall.mockResolvedValue("<tool_call>x</tool_call>");
    stubs.saveInlayedSignature.mockResolvedValue("sig");
    stubs.writeInlayImage.mockResolvedValue("img");
    stubs.setInlayAsset.mockResolvedValue(undefined);
    stubs.parserScoped.mockImplementation((text) => `parsed:${text}`);
    stubs.readRefs.mockImplementation(async (_refs, options) => ({
        epoch: "epoch-1",
        items: [],
        chatCollections: [],
        chatSummaryCollections: [],
        chats: ((options as { chats?: { characterId: string; id: string }[] }).chats ?? []).map(
            ({ characterId, id }) => ({ characterId, id, revision: "r1", data: { id, name: id, message: [] } }),
        ),
    }));
    stubs.modelInfoCalls.length = 0;
    installSettings();
    stubs.selected.bound = null;
    (globalThis as { Image?: unknown }).Image = class {
        src = "";
    };
});
afterEach(() => {
    vi.useRealTimers();
});

describe("the request body", () => {
    it("summarizes without discovering or posting the chat's MCP schemas, retaining configured provider tools", async () => {
        const { createHypaV3Preset, summarizeWithSettings } = await import("../../memory/hypav3");
        const chatRef = { chaId: "char-9", chatId: "chat-9" };
        stubs.getTools.mockResolvedValue([
            { name: "lookup", description: "Find a record", inputSchema: { type: "object" }, mcpURL: "plugin:catalog" },
        ]);
        const summary = await summarizeWithSettings(
            baseArg().formated,
            false,
            { chatRef },
            createHypaV3Preset().settings,
            "profile-preset-1",
        );
        expect(summary).toBe("ok");
        const { arg, tools } = postedBody();
        expect({ discoveries: stubs.getTools.mock.calls.length, schemas: tools.length }).toEqual({
            discoveries: 0,
            schemas: 0,
        });
        expect(arg).toMatchObject({ chatRef, allowConfiguredTools: true });
    });

    it("fills an optional MCP description for the server without changing the discovered tool", async () => {
        // Remote discovery can omit the description even though the internal tool type requires it.
        const tool = { name: "lookup", inputSchema: { type: "object" }, mcpURL: "plugin:catalog" };
        stubs.getTools.mockResolvedValueOnce([tool as MCPToolWithURL]);
        expect(await requestChatData(baseArg(), "model")).toMatchObject({ type: "success" });
        expect(postedBody().tools).toEqual([{ name: "lookup", description: "", inputSchema: tool.inputSchema }]);
        expect(tool).not.toHaveProperty("description");
    });

    it("preserves configured-tool intent for omitted, automatic empty, and explicit empty tool lists", async () => {
        // A direct transport caller may omit its list; the outer request discovers one first.
        expect(await requestServer(baseArg() as never, "model", null)).toMatchObject({ type: "success" });
        expect(await requestChatData(baseArg(), "model")).toMatchObject({ type: "success" });
        expect(stubs.getTools).toHaveBeenCalledTimes(1);
        expect(await requestChatData({ ...baseArg(), tools: [] }, "model")).toMatchObject({ type: "success" });
        expect(stubs.getTools).toHaveBeenCalledTimes(1);

        const bodies = stubs.fetch.mock.calls.map(([, init]) => JSON.parse(init!.body as string) as LlmRequestBody);
        expect(bodies.map((body) => body.tools)).toEqual([[], [], []]);
        expect(bodies.map((body) => body.arg.allowConfiguredTools)).toEqual([true, true, undefined]);
    });

    it("isolates prompt mutations during flush and leaves remembered calls on the server", async () => {
        const chatRef = { chaId: "char-9", chatId: "chat-9" };
        const content = "Turn <tool_call>rolldice</tool_call>";
        const message = { role: "assistant" as const, content };
        stubs.decodeToolCall.mockResolvedValue({
            call: { id: "roll", name: "dice", arg: {} },
            response: [{ type: "text", text: "four" }],
        });
        stubs.flush.mockImplementationOnce(async () => {
            message.content = "changed";
        });
        await requestChatDataMain({ ...baseArg(), formated: [message], chatRef }, "model");
        const body = postedBody();
        expect(body.arg.formated[0].content).toBe(content);
        expect(body.toolRecords).toEqual({});
        expect(body).toMatchObject({ readStoredToolRecords: true });
        expect(stubs.decodeToolCall).not.toHaveBeenCalled();
    });

    it("captures the ids, the tokenizer scope, and the arguments before the flush, so a selection change while saving does not move the request", async () => {
        let release!: () => void;
        stubs.flush.mockReturnValue(new Promise<void>((resolve) => (release = resolve)));
        // The selected chat's bound persona is the selection's business: a chat request names its own ids.
        stubs.selected.bound = { id: "bound-1" };
        const tools = [{ name: "t", description: "d", inputSchema: { type: "object" } }];
        const arg = {
            ...baseArg(),
            temperature: 0.5,
            staticModel: "",
            currentChar: { chaId: "speaker-1" },
            pluginContext: {
                chatRef: { chaId: "char-9", chatId: "chat-9" },
                presetId: "preset-ctx",
                modelPresetId: "model-ctx",
                personaId: "persona-ctx",
            },
            tools,
            blockPlugins: true,
        };
        const pending = requestServer(arg, "submodel", null);
        expect(stubs.fetch).not.toHaveBeenCalled();
        // The selection moves and the caller mutates its inputs while the save flushes.
        selectPreset("preset-2");
        selectModelPreset("preset-2");
        selectPersona("persona-2");
        selectCharacter("char-2");
        activeMainProfile.modelId = "with-images";
        (tools[0].inputSchema as { type: string }).type = "mutated";
        arg.formated[0].content = "mutated";
        release();
        expect(await pending).toEqual({ type: "success", result: "ok" });
        const body = postedBody();
        expect(body).toEqual({
            clientId: "tab-1",
            mode: "submodel",
            // The captured context's ids, the request chat's character, and its one persona as the selected
            // one too, not the tab's selection.
            context: {
                presetId: "preset-ctx",
                modelPresetId: "model-ctx",
                personaId: "persona-ctx",
                selectedPersonaId: "persona-ctx",
                selectedCharacterId: "char-9",
                speakerId: "speaker-1",
                mainModel: { imageInput: false },
                tokenizer: {
                    aiModel: "reverse_proxy",
                    currentPluginProvider: "",
                    modelTokenizer: 1,
                    pluginTokenizer: "none",
                    customTokenizer: "tik",
                    googleClaudeTokenizing: false,
                    useTokenizerCaching: true,
                },
            },
            arg: {
                formated: [{ role: "user", content: "hi" }],
                bias: {},
                useStreaming: false,
                temperature: 0.5,
                staticModel: "",
                chatRef: { chaId: "char-9", chatId: "chat-9" },
            },
            tools: [{ name: "t", description: "d", inputSchema: { type: "object" } }],
            toolRecords: {},
        });
        const init = posted()[0][1]!;
        expect(init.method).toBe("POST");
        expect(init.headers).toMatchObject({ "content-type": "application/json", "x-resource-epoch": "epoch-1" });
        // The main model's flags come from the captured model preset, not the selected one.
        expect(stubs.modelInfoCalls).toEqual([["model", { presetId: "preset-ctx", modelPresetId: "model-ctx" }]]);
    });

    it("refuses, before the flush and the POST, a request whose captured preset or model preset no longer exists", async () => {
        const gone = (modelPresetId: string, presetId = "preset-1") =>
            requestServer(
                {
                    ...baseArg(),
                    pluginContext: {
                        chatRef: { chaId: "char-9", chatId: "chat-9" },
                        presetId,
                        modelPresetId,
                        personaId: "persona-1",
                    },
                },
                "model",
                null,
            );
        // A pair that never existed, and a captured pair deleted after the capture.
        expect(await gone("model-nope")).toEqual({
            type: "fail",
            result: "The model preset this request runs with no longer exists",
        });
        expect(await gone("model-ctx", "preset-nope")).toEqual({
            type: "fail",
            result: "The preset this request runs with no longer exists",
        });
        const modelPresets = trackedRecord<{ id: string }[]>("modelPresets")!;
        modelPresets.splice(
            modelPresets.findIndex((entry) => entry.id === "model-ctx"),
            1,
        );
        expect(await gone("model-ctx", "preset-ctx")).toEqual({
            type: "fail",
            result: "The model preset this request runs with no longer exists",
        });
        expect(stubs.flush).not.toHaveBeenCalled();
        expect(stubs.fetch).not.toHaveBeenCalled();
        expect(stubs.modelInfoCalls).toEqual([]);
        // The selection is not consulted for them: the selected pair still sends.
        expect(await gone("preset-1")).toEqual({ type: "success", result: "ok" });
        expect(postedBody().context).toMatchObject({ presetId: "preset-1", modelPresetId: "preset-1" });
    });

    // A chatless caller's captured ids (`requestIds`) and the request's named profile (`profileId`).
    it("names a chatless caller's captured ids in the context, tokenizes with that model preset, forwards profileId but not the ids, and refuses a captured preset that is gone before the flush", async () => {
        const requestIds = { presetId: "preset-ctx", modelPresetId: "model-ctx", personaId: "persona-2" };
        const arg = { ...baseArg(), requestIds, profileId: "step-profile" };
        expect(await requestServer(arg as never, "translate", null)).toEqual({
            type: "success",
            result: "ok",
        });
        const body = postedBody();
        expect(body.mode).toBe("translate");
        // The captured ids, the captured persona as the selected one too, no chat: the selected character.
        expect(body.context).toMatchObject({
            presetId: "preset-ctx",
            modelPresetId: "model-ctx",
            personaId: "persona-2",
            selectedPersonaId: "persona-2",
            selectedCharacterId: "char-1",
        });
        expect(body.arg).toEqual({
            formated: [{ role: "user", content: "hi" }],
            bias: {},
            useStreaming: false,
            profileId: "step-profile",
            allowConfiguredTools: true,
        });
        expect(body.arg).not.toHaveProperty("requestIds");
        expect(body.arg).not.toHaveProperty("chatRef");
        // The main model and tokenizer of the captured model preset, not the selected one.
        expect(stubs.modelInfoCalls).toEqual([["model", { presetId: "preset-ctx", modelPresetId: "model-ctx" }]]);

        // A captured pair that no longer exists: refused before the flush and the POST.
        stubs.fetch.mockClear();
        stubs.flush.mockClear();
        stubs.modelInfoCalls.length = 0;
        const modelPresets = trackedRecord<{ id: string }[]>("modelPresets")!;
        modelPresets.splice(
            modelPresets.findIndex((entry) => entry.id === "model-ctx"),
            1,
        );
        expect(await requestServer(arg as never, "translate", null)).toEqual({
            type: "fail",
            result: "The model preset this request runs with no longer exists",
        });
        expect(
            await requestServer(
                { ...baseArg(), requestIds: { ...requestIds, modelPresetId: "preset-1", presetId: "nope" } } as never,
                "translate",
                null,
            ),
        ).toEqual({ type: "fail", result: "The preset this request runs with no longer exists" });
        expect(stubs.flush).not.toHaveBeenCalled();
        expect(stubs.fetch).not.toHaveBeenCalled();
        expect(stubs.modelInfoCalls).toEqual([]);
    });

    it.each(["standalone", "OOC"])(
        "sends the tokenizer scope without a dynamic model descriptor for %s requests",
        async (path) => {
            const model = dynamicModelOf("dynamic_google_gemini-x")!;
            activeMainProfile.modelId = model.id;
            stubs.fetch.mockResolvedValueOnce(sseResponse([accepted, success]));
            if (path === "standalone") {
                expect(await requestChatData(baseArg(), "model")).toMatchObject({ type: "success" });
            } else {
                const result = await requestServerOoc(
                    { chaId: "char-9", chatId: "chat-9" },
                    "exchange",
                    { presetId: "preset-1", modelPresetId: "preset-1", personaId: "persona-1" },
                    model,
                    new AbortController().signal,
                    () => true,
                );
                expect(result.kind).toBe("answer");
                if (result.kind === "answer") expect(await result.answer).toMatchObject({ type: "success" });
            }
            const body = JSON.parse(stubs.fetch.mock.calls[0][1]!.body as string);
            expect(body.context.tokenizer.aiModel).toBe(model.id);
            expect(body).not.toHaveProperty("dynamicModel");
        },
    );

    it("falls back to the selection without using its tool records or naming a job callback for a chatless request", async () => {
        activeMainProfile.modelId = "with-images";
        activeMainProfile.currentPluginProvider = "legacy";
        await requestServer(
            {
                ...baseArg(),
                formated: [
                    {
                        role: "assistant",
                        content:
                            "a <tool_call>id-1name</tool_call> b <tool_call>id-1name</tool_call> <tool_call>unknownx</tool_call>",
                    },
                ],
            } as never,
            "model",
            null,
        );
        const body = postedBody();
        expect(body.context).toMatchObject({
            presetId: "preset-1",
            modelPresetId: "preset-1",
            personaId: "persona-1",
            selectedCharacterId: "char-1",
            speakerId: null,
            mainModel: { imageInput: true },
            tokenizer: {
                aiModel: "with-images",
                modelInternalID: "internal-with-images",
                currentPluginProvider: "legacy",
                pluginTokenizer: "llama",
            },
        });
        expect(body.arg.chatRef).toBeUndefined();
        expect(body).not.toHaveProperty("channelCall");
        expect(stubs.decodeToolCall).not.toHaveBeenCalled();
        expect(body.toolRecords).toEqual({});
        expect(body).not.toHaveProperty("readStoredToolRecords");
        activeMainProfile.currentPluginProvider = "";
    });

    it("names a job callback (`channelCall`) only from a plugin context a callback's hook got, a copy of its ids; a captured context or a request with none names no callback", async () => {
        const chatRef = { chaId: "char-9", chatId: "chat-9" };
        const context = { chatRef, presetId: "preset-ctx", modelPresetId: "model-ctx", personaId: "persona-ctx" };
        const channelCall = { jobId: "job-1", callbackId: "cb-1" };
        const send = (pluginContext: PluginCallContext) =>
            requestServer({ ...baseArg(), pluginContext }, "model", null);
        expect(await send({ ...context, channelCall })).toEqual({ type: "success", result: "ok" });
        expect(postedBody().channelCall).toEqual(channelCall);
        expect(postedBody().context).toMatchObject({ presetId: "preset-ctx", modelPresetId: "model-ctx" });
        // The same chat's request from a captured context (the UI's), or from none: not the callback's child.
        stubs.fetch.mockClear();
        expect(await send(context)).toEqual({ type: "success", result: "ok" });
        expect(postedBody()).not.toHaveProperty("channelCall");
        stubs.fetch.mockClear();
        expect(await requestChatDataMain({ ...baseArg(), chatRef }, "model")).toEqual({
            type: "success",
            result: "ok",
        });
        expect(postedBody().arg.chatRef).toEqual(chatRef);
        expect(postedBody()).not.toHaveProperty("channelCall");
    });

    it("runs a request without a chat on the views: the selected chat's bound ids where they exist, else the tab's; no chatRef, never refused", async () => {
        // The selected chat `chat-1` binds the `2` records while the tab selects the `1`s.
        const ref = { chaId: "char-1", chatId: "chat-1" };
        chatBindingPatch(ref, { promptPresetId: "preset-2", modelPresetId: "preset-2", personaId: "persona-2" });
        stubs.fetch.mockResolvedValueOnce(
            sseResponse([
                accepted,
                { type: "callback", id: "cb-1", name: "cbs", payload: { text: "x", chatRef: null } },
                success,
            ]),
        );
        expect(await requestServer(baseArg() as never, "model", null)).toEqual({
            type: "success",
            result: "ok",
        });
        let body = postedBody();
        expect(body.context).toMatchObject({
            presetId: "preset-2",
            modelPresetId: "preset-2",
            personaId: "persona-2",
            selectedPersonaId: "persona-2",
            selectedCharacterId: "char-1",
        });
        expect(body.arg.chatRef).toBeUndefined();
        await flushTick();
        // The `cbs` callback parses on the selected chat with the same ids.
        expect(stubs.parserScoped.mock.calls[0]).toEqual([
            "x",
            { chatRef: ref },
            { presetId: "preset-2", modelPresetId: "preset-2", personaId: "persona-2" },
        ]);

        // A partial binding (the model preset unbound, the persona gone): each field falls through to
        // the tab's; the request is not a send, so the incomplete binding refuses nothing.
        chatBindingPatch(ref, { modelPresetId: null, personaId: "persona-gone" });
        stubs.fetch.mockClear();
        expect(await requestServer(baseArg() as never, "model", null)).toMatchObject({ type: "success" });
        body = postedBody();
        expect(body.context).toMatchObject({
            presetId: "preset-2",
            modelPresetId: "preset-1",
            personaId: "persona-1",
            selectedPersonaId: "persona-1",
        });
        expect(body.arg.chatRef).toBeUndefined();

        // Home: the tab's.
        selectCharacter(null);
        stubs.fetch.mockClear();
        await requestServer(baseArg() as never, "model", null);
        expect(postedBody().context).toMatchObject({
            presetId: "preset-1",
            modelPresetId: "preset-1",
            personaId: "persona-1",
            selectedPersonaId: "persona-1",
            selectedCharacterId: null,
        });
    });

    it("tokenizes and names the main model of the request's captured model preset, not the selected one", async () => {
        // A hook captured model preset `preset-2` while `preset-1` is selected (the pair the server
        // receives is the pair the tab decided with).
        activeMainProfile.modelId = "reverse_proxy";
        selectModelPreset("preset-2");
        activeMainProfile.modelId = "with-images";
        activeMainProfile.currentPluginProvider = "legacy";
        selectModelPreset("preset-1");
        await requestServer(
            {
                ...baseArg(),
                pluginContext: {
                    chatRef: { chaId: "char-9", chatId: "chat-9" },
                    presetId: "preset-1",
                    modelPresetId: "preset-2",
                    personaId: "persona-1",
                },
            },
            "model",
            null,
        );
        const body = postedBody();
        expect(body.context).toMatchObject({
            presetId: "preset-1",
            modelPresetId: "preset-2",
            mainModel: { imageInput: true },
            tokenizer: { aiModel: "with-images", currentPluginProvider: "legacy", pluginTokenizer: "llama" },
        });
        expect(stubs.modelInfoCalls).toEqual([["model", { presetId: "preset-1", modelPresetId: "preset-2" }]]);
    });

    it("sends nothing when the flush is refused, or the caller aborted before, during the flush, or during chat loading", async () => {
        stubs.flush.mockRejectedValueOnce(new Error("saving refused"));
        expect(await requestServer(baseArg() as never, "model", null)).toEqual({
            type: "fail",
            result: "saving refused",
        });

        const before = new AbortController();
        before.abort();
        expect(await requestServer(baseArg() as never, "model", before.signal)).toEqual({
            type: "fail",
            result: "Aborted",
        });

        let release!: () => void;
        stubs.flush.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
        const during = new AbortController();
        const pending = requestServer(baseArg() as never, "model", during.signal);
        during.abort();
        release();
        expect(await pending).toEqual({ type: "fail", result: "Aborted" });

        assembleFixture(["char-1"]);
        const reading = new AbortController();
        const load = stubs.readRefs.getMockImplementation()!;
        stubs.readRefs.mockImplementationOnce(async (...args) => {
            reading.abort();
            return load(...args);
        });
        expect(await requestServer(baseArg(), "model", reading.signal)).toEqual({ type: "fail", result: "Aborted" });
        expect(reading.signal.aborted).toBe(true);
        expect(stubs.fetch).not.toHaveBeenCalled();
    });

    // A chat's request names the chat's own binding and runs only while that binding is complete; the
    // server's 409s map to the same localized text and are not retried.
    it("captures the chat binding at dispatch and refuses an incomplete binding before the flush", async () => {
        createChat("char-9", {
            id: "chat-bound",
            name: "Bound",
            note: "",
            localLore: [],
            modelPresetId: "model-ctx",
            promptPresetId: "preset-ctx",
            bindedPersona: "persona-2",
            message: [],
        } as never);
        createChat("char-9", { id: "chat-loose", name: "Loose", note: "", localLore: [], message: [] } as never);
        stubs.selected.bound = { id: "bound-1" };
        const bound = { chaId: "char-9", chatId: "chat-bound" };
        expect(await requestChatDataMain({ ...baseArg(), chatRef: bound }, "model")).toEqual({
            type: "success",
            result: "ok",
        });
        const body = postedBody();
        expect(body.context).toMatchObject({
            presetId: "preset-ctx",
            modelPresetId: "model-ctx",
            personaId: "persona-2",
            selectedPersonaId: "persona-2",
            selectedCharacterId: "char-9",
        });
        expect(body.arg.chatRef).toEqual(bound);
        // The server sees a context-only chat as the request's chat too.
        const context = { chatRef: bound, presetId: "preset-ctx", modelPresetId: "model-ctx", personaId: "persona-2" };
        expect(await requestServer({ ...baseArg(), pluginContext: context }, "model", null)).toEqual({
            type: "success",
            result: "ok",
        });
        expect(JSON.parse(posted()[1][1]!.body as string).arg.chatRef).toEqual(bound);
        expect(stubs.modelInfoCalls.at(-1)).toEqual(["model", { presetId: "preset-ctx", modelPresetId: "model-ctx" }]);

        // An incomplete binding: refused before the flush and the POST, not retried, never the selection.
        stubs.flush.mockClear();
        stubs.fetch.mockClear();
        const loose = { chaId: "char-9", chatId: "chat-loose" };
        expect(await requestChatDataMain({ ...baseArg(), chatRef: loose }, "model")).toEqual({
            type: "fail",
            noRetry: true,
            result: [
                language.chatBinding.refused,
                `${language.chatBinding.fields.modelPresetId}: ${language.chatBinding.unset}`,
                `${language.chatBinding.fields.promptPresetId}: ${language.chatBinding.unset}`,
                `${language.chatBinding.fields.personaId}: ${language.chatBinding.unset}`,
            ].join("\n"),
        });
        expect(stubs.flush).not.toHaveBeenCalled();
        expect(stubs.fetch).not.toHaveBeenCalled();
    });

    it("turns the server's 409 binding refusals into localized, non-retried failures, reading the chat again after a mismatch, and a chat request's 404 into a non-retried failure", async () => {
        const chat9 = { chaId: "char-9", chatId: "chat-9" };
        const chatRead = () =>
            stubs.readRefs.mock.calls.filter(([, options]) =>
                (options as { chats?: { characterId: string; id: string }[] } | undefined)?.chats?.some(
                    (ref) => ref.characterId === chat9.chaId && ref.id === chat9.chatId,
                ),
            );
        stubs.fetch.mockResolvedValueOnce(
            Response.json(
                { error: "chatBindingIncomplete", problems: [{ field: "personaId", reason: "gone" }] },
                { status: 409 },
            ),
        );
        expect(await requestChatDataMain({ ...baseArg(), chatRef: chat9 }, "model")).toEqual({
            type: "fail",
            noRetry: true,
            result: `${language.chatBinding.refused}\n${language.chatBinding.fields.personaId}: ${language.chatBinding.gone}`,
        });
        await flushTick();
        expect(chatRead()).toHaveLength(0);

        // A mismatch: the server holds a newer binding than this tab (`persona-2` here), so the chat
        // is read again (`loadChat`) and the next request names it; the refusal does not wait for the read.
        stubs.readRefs.mockImplementation(async (_refs, options) => ({
            epoch: "epoch-1",
            items: [],
            chatCollections: [],
            chatSummaryCollections: [],
            chats: ((options as { chats?: { characterId: string; id: string }[] }).chats ?? []).map(
                ({ characterId, id }) => ({
                    characterId,
                    id,
                    revision: "r2",
                    data: { id, name: id, message: [], ...BOUND, bindedPersona: "persona-2" },
                }),
            ),
        }));
        stubs.fetch.mockResolvedValueOnce(Response.json({ error: "chatBindingMismatch" }, { status: 409 }));
        expect(await requestChatDataMain({ ...baseArg(), chatRef: chat9 }, "model")).toEqual({
            type: "fail",
            noRetry: true,
            result: language.chatBinding.mismatch,
        });
        await flushTick();
        expect(chatRead()).toHaveLength(1);
        expect(findChat(chat9)?.bindedPersona).toBe("persona-2");
        expect(await requestChatDataMain({ ...baseArg(), chatRef: chat9 }, "model")).toEqual({
            type: "success",
            result: "ok",
        });
        expect(JSON.parse(posted().at(-1)![1]!.body as string).context).toMatchObject({
            presetId: "preset-1",
            modelPresetId: "preset-1",
            personaId: "persona-2",
        });
        // A failed read is logged, not thrown into the refusal.
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        stubs.readRefs.mockRejectedValueOnce(new Error("offline"));
        stubs.fetch.mockResolvedValueOnce(Response.json({ error: "chatBindingMismatch" }, { status: 409 }));
        expect(await requestChatDataMain({ ...baseArg(), chatRef: chat9 }, "model")).toEqual({
            type: "fail",
            noRetry: true,
            result: language.chatBinding.mismatch,
        });
        await flushTick();
        expect(chatRead()).toHaveLength(2);
        expect(consoleError).toHaveBeenCalledWith("[Request]", expect.objectContaining({ message: "offline" }));
        consoleError.mockRestore();

        // A 404 for the request's chat: the chat is gone on the server, a retry would only repeat it.
        stubs.fetch.mockResolvedValueOnce(
            Response.json({ error: "The chat this request is for no longer exists" }, { status: 404 }),
        );
        expect(await requestChatDataMain({ ...baseArg(), chatRef: chat9 }, "model")).toEqual({
            type: "fail",
            noRetry: true,
            result: "The chat this request is for no longer exists",
        });
        // The context's chat is the request's chat for the 404 too.
        const context = { chatRef: chat9, presetId: "preset-1", modelPresetId: "preset-1", personaId: "persona-1" };
        stubs.fetch.mockResolvedValueOnce(Response.json({ error: "gone" }, { status: 404 }));
        expect(await requestServer({ ...baseArg(), pluginContext: context }, "model", null)).toEqual({
            type: "fail",
            noRetry: true,
            result: "gone",
        });
        // Without a chat a 404 is an ordinary failure (retried as any other).
        stubs.fetch.mockResolvedValueOnce(Response.json({ error: "nothing here" }, { status: 404 }));
        expect(await requestServer(baseArg() as never, "model", null)).toEqual({
            type: "fail",
            result: "nothing here",
        });
        expect(stubs.alertError).not.toHaveBeenCalled();
    });

    it.each([400, 409, 429, 503])("does not repeat the prompt POST after HTTP %i admission refusal", async (status) => {
        installSettings({ requestRetrys: 2 });
        stubs.fetch.mockImplementation(async () => Response.json({ error: "Refused" }, { status }));
        const response = await requestChatData(baseArg(), "model");
        expect(posted()).toHaveLength(1);
        expect(response).toEqual({ type: "fail", noRetry: true, result: "Refused" });
    });

    it("still retries a gateway error that precedes the event stream", async () => {
        installSettings({ requestRetrys: 2 });
        stubs.fetch.mockResolvedValueOnce(new Response("Gateway", { status: 502 }));
        expect(await requestChatData(baseArg(), "model")).toEqual(success.response);
        expect(posted()).toHaveLength(2);
    });

    it("turns a refused POST into a fail result, a 412 through the epoch handler, and a network error into its message", async () => {
        stubs.fetch.mockResolvedValueOnce(
            Response.json({ error: "Too many requests are running for this client" }, { status: 429 }),
        );
        expect(await requestServer(baseArg() as never, "model", null)).toEqual({
            type: "fail",
            result: "Too many requests are running for this client",
            noRetry: true,
        });
        stubs.fetch.mockResolvedValueOnce(Response.json({ error: "EpochMismatch", epoch: "epoch-2" }, { status: 412 }));
        expect(await requestServer(baseArg() as never, "model", null)).toEqual({
            type: "fail",
            result: "replaced epoch-2",
        });
        expect(stubs.epochMismatch).toHaveBeenCalledWith("epoch-2");
        stubs.fetch.mockResolvedValueOnce(new Response("gateway", { status: 502 }));
        expect(await requestServer(baseArg() as never, "model", null)).toEqual({
            type: "fail",
            result: "HTTP 502",
        });
        stubs.fetch.mockRejectedValueOnce(new TypeError("fetch failed"));
        expect(await requestServer(baseArg() as never, "model", null)).toEqual({
            type: "fail",
            result: "TypeError: fetch failed",
        });
    });
});

describe("the events", () => {
    it("counts keepalive comments as activity and stops a silent request after 45 seconds", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const controlled = controlledResponse();
        stubs.fetch.mockResolvedValueOnce(controlled.response);
        const pending = requestServer(baseArg(), "model", null);
        controlled.event(accepted);
        await vi.advanceTimersByTimeAsync(30_000);
        controlled.push(": idle\n\n");
        await vi.advanceTimersByTimeAsync(44_999);
        const signal = posted()[0][1]!.signal!;
        expect(signal.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(signal.aborted).toBe(true);
        expect(await pending).toMatchObject({ type: "fail", result: language.chatLoadTimedOut });
    });

    it("prevents replay of an MCP tool after 45 seconds of silence", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const controlled = controlledResponse();
        stubs.fetch.mockResolvedValueOnce(controlled.response);
        const pending = requestServer(baseArg(), "model", null);
        controlled.event(accepted);
        controlled.event({ type: "callback", id: "tool", name: "mcpTool", payload: { name: "write", args: {} } });
        await vi.advanceTimersByTimeAsync(45_000);
        expect(stubs.callTool).toHaveBeenCalledOnce();
        expect(await pending).toMatchObject({ type: "fail", result: language.chatLoadTimedOut, noRetry: true });
    });

    it.each([
        ["truncated response", undefined, "The server ended the request without an answer"],
        ["server error", { type: "error", message: "tool follow-up failed" }, "tool follow-up failed"],
        ["failed result", { type: "result", response: { type: "fail", result: "upstream error" } }, "upstream error"],
    ] as const)("does not retry a tool after a %s", async (_label, terminal, message) => {
        installSettings({ requestRetrys: 1 });
        stubs.fetch.mockImplementation(async (path) =>
            path.endsWith("/answer")
                ? Response.json({ accepted: true })
                : sseResponse([
                      accepted,
                      { type: "callback", id: "tool", name: "mcpTool", payload: { name: "write", args: {} } },
                      ...(terminal ? [terminal] : []),
                  ]),
        );
        const tools = [{ name: "write", description: "", inputSchema: { type: "object" } }];
        const response = await requestChatData({ ...baseArg(), tools }, "model");
        expect(stubs.callTool).toHaveBeenCalledOnce();
        expect(posted()).toHaveLength(1);
        expect(response).toMatchObject({ type: "fail", result: message, noRetry: true });
    });

    it("errors an exposed stream after 45 seconds with no bytes", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const controlled = controlledResponse();
        stubs.fetch.mockResolvedValueOnce(controlled.response);
        const pending = requestServer({ ...baseArg(), useStreaming: true }, "model", null);
        controlled.event(accepted);
        controlled.event({ type: "streaming" });
        const response = await pending;
        if (response.type !== "streaming") throw new Error("expected a stream");
        await vi.advanceTimersByTimeAsync(45_000);
        expect(posted()[0][1]!.signal!.aborted).toBe(true);
        await expect(collect(response.result)).rejects.toThrow(language.chatLoadTimedOut);
    });

    it("reads frames split across reads, CRLF delimiters, and multibyte characters, routes logs and notices, and answers the result", async () => {
        const controlled = controlledResponse();
        stubs.fetch.mockResolvedValueOnce(controlled.response);
        const pending = requestServer(baseArg() as never, "model", null);
        const text = frames([
            accepted,
            { type: "log", entry: { url: "u", body: "b" } },
            { type: "notice", kind: "alertError", message: "注意 ünïcode" },
            { type: "result", response: { type: "multiline", result: [["char", "héllo"]] } },
        ]).replace("\n\n", "\r\n\r\n");
        const bytes = new TextEncoder().encode(text);
        // Cut inside a CRLF delimiter, inside the "注" of the notice, and inside "héllo".
        const cutCrlf = text.indexOf("\r\n\r\n") + 1;
        const cut1 = text.indexOf("注") + 1;
        const cut2 = text.indexOf("héllo") + 2;
        const at = (index: number) => new TextEncoder().encode(text.slice(0, index)).length;
        for (const [from, to] of [
            [0, 7],
            [7, at(cutCrlf)],
            [at(cutCrlf), at(cut1) + 1],
            [at(cut1) + 1, at(cut2) + 1],
            [at(cut2) + 1, bytes.length],
        ]) {
            controlled.pushBytes(bytes.slice(from, to));
            await flushTick();
        }
        controlled.close();
        expect(await pending).toEqual({ type: "multiline", result: [["char", "héllo"]] });
        expect(stubs.appendFetchLog).toHaveBeenCalledWith({ url: "u", body: "b" });
        expect(stubs.alertError).toHaveBeenCalledWith("注意 ünïcode");
    });

    it("rebuilds a stream from set, append, and remove, passes OobaLegacy's strings through, and closes at `end`", async () => {
        stubs.fetch.mockResolvedValueOnce(
            sseResponse([
                accepted,
                { type: "streaming", special: { emotion: "joy" }, model: "m" },
                { type: "chunk", set: { "0": "Hel", __tool_calls: "{}" } },
                { type: "chunk", append: { "0": "lo" } },
                { type: "chunk", set: { "0": "<Thoughts>x</Thoughts>Hello" }, remove: ["__tool_calls"] },
                { type: "chunkText", value: "raw string" },
                { type: "end" },
            ]),
        );
        const response = await requestServer({ ...baseArg(), useStreaming: true } as never, "model", null);
        expect(response).toMatchObject({ type: "streaming", special: { emotion: "joy" }, model: "m" });
        expect(await collect((response as { result: ReadableStream<StreamResponseChunk> }).result)).toEqual([
            { "0": "Hel", __tool_calls: "{}" },
            { "0": "Hello", __tool_calls: "{}" },
            { "0": "<Thoughts>x</Thoughts>Hello" },
            "raw string",
        ]);
    });

    it("fails a request the server ended without a terminal, errors a stream ended early or by an `error`, and fails on a malformed frame", async () => {
        stubs.fetch.mockResolvedValueOnce(sseResponse([accepted]));
        expect(await requestServer(baseArg() as never, "model", null)).toEqual({
            type: "fail",
            result: "The server ended the request without an answer",
        });
        stubs.fetch.mockResolvedValueOnce(sseResponse([accepted, { type: "error", message: "CBS: parser broke" }]));
        expect(await requestServer(baseArg() as never, "model", null)).toEqual({
            type: "fail",
            result: "CBS: parser broke",
        });

        stubs.fetch.mockResolvedValueOnce(
            sseResponse([accepted, { type: "streaming" }, { type: "chunk", set: { "0": "a" } }]),
        );
        const early = (await requestServer(baseArg() as never, "model", null)) as {
            result: ReadableStream<StreamResponseChunk>;
        };
        await expect(collect(early.result)).rejects.toThrow("The server ended the stream early");

        stubs.fetch.mockResolvedValueOnce(
            sseResponse([accepted, { type: "streaming" }, { type: "error", message: "upstream reset" }]),
        );
        const errored = (await requestServer(baseArg() as never, "model", null)) as {
            result: ReadableStream<StreamResponseChunk>;
        };
        await expect(collect(errored.result)).rejects.toThrow("upstream reset");

        stubs.fetch.mockResolvedValueOnce(new Response("data: {not json\n\n", { status: 200 }));
        expect(await requestServer(baseArg() as never, "model", null)).toEqual({
            type: "fail",
            result: "The server sent a malformed event",
        });
    });

    it("writes an inlay or a tool record before any later event is handled, and a write failure ends the request", async () => {
        let releaseSignature!: () => void;
        stubs.saveInlayedSignature.mockReturnValueOnce(
            new Promise<string>((resolve) => (releaseSignature = () => resolve("sig"))),
        );
        const signature = { signatures: [], sourceFormat: 5, source: "s" } as never;
        stubs.fetch.mockResolvedValueOnce(
            sseResponse([
                accepted,
                { type: "inlay", inlay: { kind: "signature", id: "sig-1", signature } },
                { type: "inlay", inlay: { kind: "image", id: "img-1", mimeType: "image/png", data: "AAAA" } },
                {
                    type: "inlay",
                    inlay: {
                        kind: "audio",
                        id: "aud-1",
                        name: "gemini-audio",
                        ext: "wav",
                        data: "data:audio/wav;base64,BBBB",
                    },
                },
                {
                    type: "toolRecord",
                    record: { call: { id: "c1", name: "n", arg: "{}" }, response: [{ type: "text", text: "t" }] },
                },
                success,
            ]),
        );
        const pending = requestServer(baseArg() as never, "model", null);
        await flushTick();
        expect(await settledOrPending(pending)).toBe("pending");
        expect(stubs.writeInlayImage).not.toHaveBeenCalled();
        releaseSignature();
        expect(await pending).toEqual({ type: "success", result: "ok" });
        expect(stubs.saveInlayedSignature).toHaveBeenCalledWith("sig-1", signature);
        expect(stubs.writeInlayImage).toHaveBeenCalledWith(
            expect.objectContaining({ src: "data:image/png;base64,AAAA" }),
            { id: "img-1" },
        );
        expect(stubs.setInlayAsset).toHaveBeenCalledWith("aud-1", {
            name: "gemini-audio",
            type: "audio",
            data: "data:audio/wav;base64,BBBB",
            height: 0,
            width: 0,
            ext: "wav",
        });
        // The record is remembered with the request's chat; this request has none.
        expect(stubs.encodeToolCall).toHaveBeenCalledWith(
            {
                call: { id: "c1", name: "n", arg: "{}" },
                response: [{ type: "text", text: "t" }],
            },
            null,
        );

        stubs.encodeToolCall.mockRejectedValueOnce(new Error("storage full"));
        let postSignal: AbortSignal | undefined;
        stubs.fetch.mockImplementationOnce(async (_path, init) => {
            postSignal = init?.signal as AbortSignal;
            return sseResponse([
                accepted,
                { type: "toolRecord", record: { call: { id: "c2", name: "n", arg: "{}" }, response: [] } },
                { type: "callback", id: "cb-after", name: "mcpTool", payload: { name: "t", args: {} } },
                success,
            ]);
        });
        expect(await requestServer(baseArg() as never, "model", null)).toEqual({
            type: "fail",
            result: "storage full",
        });
        expect(postSignal?.aborted).toBe(true);
        await flushTick();
        expect(stubs.callTool).not.toHaveBeenCalled();
    });
});

describe("the callbacks", () => {
    it("keeps explicit chatless MCP callbacks independent of the selected chat", async () => {
        selectCharacter("char-1");
        stubs.fetch.mockResolvedValueOnce(
            sseResponse([
                accepted,
                { type: "callback", id: "tool", name: "mcpTool", payload: { name: "read", args: {} } },
                success,
            ]),
        );

        expect(await requestServer({ ...baseArg(), toolChatRef: null }, "model", null)).toEqual(success.response);
        expect(stubs.callTool).toHaveBeenCalledExactlyOnceWith(
            "read",
            {},
            null,
            undefined,
            expect.any(AbortSignal),
            expect.any(Object),
        );
    });

    it("passes the exact request controller to an MCP call and aborts its pending fetch when the consumer cancels", async () => {
        const controlled = controlledResponse();
        let requestSignal: AbortSignal | undefined;
        let toolSignal: AbortSignal | undefined;
        let aborted = false;
        let started = false;
        stubs.fetch.mockImplementationOnce(async (_path, init) => {
            requestSignal = init?.signal as AbortSignal;
            return controlled.response;
        });
        stubs.callTool.mockImplementationOnce(async (_name, _args, _target, _context, signal) => {
            toolSignal = signal;
            started = true;
            return new Promise((_, reject) =>
                signal!.addEventListener(
                    "abort",
                    () => {
                        aborted = true;
                        reject(signal!.reason);
                    },
                    { once: true },
                ),
            );
        });
        const pending = requestServer({ ...baseArg(), useStreaming: true } as never, "model", null);
        controlled.event(accepted);
        controlled.event({ type: "streaming" });
        const response = (await pending) as { result: ReadableStream<StreamResponseChunk> };
        const reader = response.result.getReader();
        controlled.event({ type: "callback", id: "cancel-tool", name: "mcpTool", payload: { name: "read", args: {} } });
        for (let i = 0; i < 300 && !started; i++) await Promise.resolve();
        expect(started).toBe(true);
        expect(toolSignal).toBe(requestSignal);
        expect(toolSignal).toBeInstanceOf(AbortSignal);
        await reader.cancel("consumer ended");
        for (let i = 0; i < 100; i++) await Promise.resolve();
        expect(aborted).toBe(true);
        expect(answers()).toEqual([]);
    });

    it("resends the same answer after a 503 without running the tool again", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const stream = controlledResponse();
        const firstPost = deferred();
        const posts: { path: string; method?: string; body: string }[] = [];
        stubs.fetch.mockImplementation(async (path, init) => {
            if (path === "/api/llm/request") return stream.response;
            posts.push({ path, method: init?.method, body: init?.body as string });
            if (posts.length === 1) {
                firstPost.resolve();
                return new Response(null, { status: 503 });
            }
            return Response.json({ accepted: true });
        });

        const pending = requestServer(baseArg(), "model", null);
        stream.event(accepted);
        stream.event({ type: "callback", id: "cb-1", name: "mcpTool", payload: { name: "roll", args: { sides: 6 } } });
        try {
            await firstPost.promise;
            await vi.advanceTimersByTimeAsync(499);
            expect(posts).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(posts).toHaveLength(2);
            expect(posts[0]).toMatchObject({ path: "/api/llm/request/req-1/answer", method: "POST" });
            expect(JSON.parse(posts[0].body)).toEqual({
                clientId: "tab-1",
                callbackId: "cb-1",
                outcome: "answered",
                value: [{ type: "text", text: "tool says" }],
            });
            expect(posts[1]).toEqual(posts[0]);
            // The second POST was accepted even though the final reply has yet to arrive.
            await vi.advanceTimersByTimeAsync(1000);
            expect(posts).toHaveLength(2);
            expect(stubs.callTool).toHaveBeenCalledOnce();
            stream.event(success);
        } finally {
            stream.close();
        }
        expect(await pending).toEqual(success.response);
    });

    it("parses CBS with the captured scope and reuses the answer for duplicate callback frames", async () => {
        // The scope is the request chat's binding, not the selection (`preset-2` is selected meanwhile).
        selectPreset("preset-2");
        stubs.parserScoped.mockImplementationOnce(() => {
            throw new Error("bad macro");
        });
        stubs.fetch.mockResolvedValueOnce(
            sseResponse([
                accepted,
                { type: "callback", id: "cb-1", name: "cbs", payload: { text: "{{user}}", chatRef: null } },
                {
                    type: "callback",
                    id: "cb-2",
                    name: "cbs",
                    payload: { text: "{{char}}", chatRef: { chaId: "other", chatId: "k" } },
                },
                {
                    type: "callback",
                    id: "cb-2",
                    name: "cbs",
                    payload: { text: "{{char}}", chatRef: { chaId: "other", chatId: "k" } },
                },
                { type: "callback", id: "cb-3", name: "mcpTool", payload: { name: "roll", args: { sides: 6 } } },
                success,
            ]),
        );
        await requestChatDataMain({ ...baseArg(), chatRef: { chaId: "char-9", chatId: "chat-9" } }, "model");
        await flushTick();
        await flushTick();
        const scope = { presetId: "preset-1", modelPresetId: "preset-1", personaId: "persona-1" };
        expect(stubs.parserScoped.mock.calls).toEqual([
            ["{{user}}", { chatRef: { chaId: "char-9", chatId: "chat-9" } }, scope],
            ["{{char}}", { chatRef: { chaId: "other", chatId: "k" } }, scope],
        ]);
        expect(stubs.callTool).toHaveBeenCalledTimes(1);
        // The tool call names the request's chat (its module MCP servers, not the selection's) and
        // carries the request's plugin context, so a plugin MCP tool acts on that chat.
        expect(stubs.callTool).toHaveBeenCalledWith(
            "roll",
            { sides: 6 },
            { chaId: "char-9", chatId: "chat-9" },
            expect.objectContaining({ chatRef: { chaId: "char-9", chatId: "chat-9" }, ...scope }),
            expect.any(AbortSignal),
            expect.any(Object),
        );
        const sent = answers();
        expect(sent.every((entry) => entry.path === "/api/llm/request/req-1/answer")).toBe(true);
        // CBS can await chat hydration while the tool callback completes independently.
        const bodies = sent.map((entry) => entry.body).sort((a, b) => a.callbackId.localeCompare(b.callbackId));
        expect(bodies).toEqual([
            { clientId: "tab-1", callbackId: "cb-1", outcome: "failed", error: "bad macro" },
            { clientId: "tab-1", callbackId: "cb-2", outcome: "answered", value: "parsed:{{char}}" },
            { clientId: "tab-1", callbackId: "cb-2", outcome: "answered", value: "parsed:{{char}}" },
            {
                clientId: "tab-1",
                callbackId: "cb-3",
                outcome: "answered",
                value: [{ type: "text", text: "tool says" }],
            },
        ]);
    });

    it("parses on the chat selected when the request started for a request without a chat", async () => {
        stubs.fetch.mockResolvedValueOnce(
            sseResponse([
                accepted,
                { type: "callback", id: "cb-1", name: "cbs", payload: { text: "x", chatRef: null } },
                success,
            ]),
        );
        const pending = requestServer(baseArg() as never, "model", null);
        selectCharacter("char-2");
        await pending;
        await flushTick();
        expect(stubs.parserScoped.mock.calls[0]).toEqual([
            "x",
            { chatRef: { chaId: "char-1", chatId: "chat-1" } },
            { presetId: "preset-1", modelPresetId: "preset-1", personaId: "persona-1" },
        ]);
        selectCharacter(null);
        stubs.fetch.mockResolvedValueOnce(
            sseResponse([
                accepted,
                { type: "callback", id: "cb-2", name: "cbs", payload: { text: "y", chatRef: null } },
                success,
            ]),
        );
        await requestServer(baseArg() as never, "model", null);
        await flushTick();
        expect(stubs.parserScoped.mock.calls[1]).toEqual([
            "y",
            {},
            { presetId: "preset-1", modelPresetId: "preset-1", personaId: "persona-1" },
        ]);
    });

    it("calls a discovered MCP tool on its original chat after a selection change during discovery", async () => {
        const first = { chaId: "char-1", chatId: "chat-1" };
        const second = { chaId: "char-2", chatId: "chat-2" };
        const tool = {
            name: "chat-tool",
            description: "A tool from the first chat",
            inputSchema: { type: "object" as const },
        };
        const listing = deferred();
        const resume = deferred();
        stubs.getTools.mockImplementationOnce(async () => {
            listing.resolve();
            await resume.promise;
            return [{ ...tool, mcpURL: "plugin:first" }];
        });
        stubs.callTool.mockImplementationOnce(async (_name, _args, ref, context) => [
            {
                type: "text",
                text:
                    ref?.chatId === first.chatId && context?.chatRef.chatId === first.chatId
                        ? "from first chat"
                        : "tool not found",
            },
        ]);

        const stream = controlledResponse();
        const answered = deferred<unknown>();
        stubs.fetch.mockImplementation(async (path, init) => {
            if (path.endsWith("/answer")) {
                const answer = JSON.parse(init!.body as string);
                if (answer.callbackId === "tool") answered.resolve(answer);
                return Response.json({ accepted: true });
            }
            return stream.response;
        });
        const request = requestChatData(baseArg(), "model");
        await listing.promise;
        selectCharacter(second.chaId);
        resume.resolve();
        stream.event(accepted);
        stream.event({ type: "callback", id: "tool", name: "mcpTool", payload: { name: tool.name, args: {} } });
        const answer = await answered.promise;
        stream.event(success);
        stream.close();
        expect(await request).toEqual(success.response);
        expect(answer).toMatchObject({ outcome: "answered", value: [{ type: "text", text: "from first chat" }] });
        expect(stubs.getTools).toHaveBeenCalledWith(first, expect.objectContaining({ chatRef: first }), null);
        expect(postedBody()).toMatchObject({ tools: [tool], context: { selectedCharacterId: second.chaId } });
        expect(postedBody().arg).not.toHaveProperty("chatRef");
    });

    it("keeps the stream flowing while a tool runs, and starts no queued tool after the consumer cancelled", async () => {
        let releaseTool!: (value: unknown) => void;
        stubs.callTool.mockReturnValueOnce(new Promise((resolve) => (releaseTool = resolve)));
        let postSignal: AbortSignal | undefined;
        const controlled = controlledResponse();
        stubs.fetch.mockImplementationOnce(async (_path, init) => {
            postSignal = init?.signal as AbortSignal;
            return controlled.response;
        });
        const pending = requestServer({ ...baseArg(), useStreaming: true } as never, "model", null);
        controlled.event(accepted);
        controlled.event({ type: "streaming" });
        const response = (await pending) as { result: ReadableStream<StreamResponseChunk> };
        const reader = response.result.getReader();
        controlled.event({ type: "callback", id: "slow", name: "mcpTool", payload: { name: "slow", args: {} } });
        controlled.event({ type: "chunk", set: { "0": "while the tool runs" } });
        expect(await reader.read()).toEqual({ done: false, value: { "0": "while the tool runs" } });
        expect(stubs.callTool).toHaveBeenCalledTimes(1);
        expect(answers()).toHaveLength(0);
        // The consumer stops: the POST is aborted, and a callback already read but not started never starts.
        controlled.event({ type: "callback", id: "queued", name: "mcpTool", payload: { name: "queued", args: {} } });
        await reader.cancel("enough");
        expect(postSignal?.aborted).toBe(true);
        releaseTool([{ type: "text", text: "late" }]);
        await flushTick();
        await flushTick();
        expect(stubs.callTool).toHaveBeenCalledTimes(1);
        // The request is dead: the late answer is not posted either.
        expect(answers()).toHaveLength(0);
    });
});

describe("internal:aiaccess callbacks", () => {
    const chatRef = { chaId: "char-9", chatId: "chat-9" };
    const runLLM = (id: string): LlmRequestEvent => ({
        type: "callback",
        name: "mcpTool",
        id,
        payload: { name: "runLLM", args: { model: "normal", messages: [{ role: "user", content: id }] } },
    });

    beforeEach(async () => {
        // Exercise discovery and dispatch through the real registry on both sides of the nested request.
        const mcp = await vi.importActual<typeof import("../../mcp/mcp")>("../../mcp/mcp");
        stubs.getTools.mockImplementation(mcp.getTools);
        stubs.callTool.mockImplementation(mcp.callTool);
        installSettings({
            modules: [
                { id: "ai", name: "AI", lorebook: [], mcp: { url: "internal:aiaccess" } },
                { id: "dice", name: "Dice", lorebook: [], mcp: { url: "internal:dice" } },
            ],
            enabledModules: ["ai", "dice"],
            requestRetrys: 0,
        });
    });

    it("refuses another runLLM in the same request while its child runs, but keeps other tools and subsequent calls", async () => {
        const parent = controlledResponse();
        const child = controlledResponse();
        const calls: LlmRequestBody[] = [];
        const pending = new Set(["nested", "concurrent", "dice"]);
        stubs.fetch.mockImplementation(async (path, init) => {
            const body = JSON.parse(init!.body as string);
            if (path.endsWith("/answer")) {
                if (pending.delete(body.callbackId) && !pending.size) {
                    child.event(success);
                    child.close();
                } else if (body.callbackId === "first") {
                    parent.event(runLLM("later"));
                } else if (body.callbackId === "later") {
                    parent.event(success);
                    parent.close();
                }
                return Response.json({ accepted: true });
            }
            calls.push(body);
            if (calls.length === 1) {
                parent.event(accepted);
                parent.event(runLLM("first"));
                return parent.response;
            }
            if (calls.length === 2) {
                parent.event(runLLM("concurrent"));
                child.event({ type: "accepted", id: "child" });
                child.event(runLLM("nested"));
                child.event({
                    type: "callback",
                    name: "mcpTool",
                    id: "dice",
                    payload: { name: "rollDice", args: { notation: "1d1" } },
                });
                return child.response;
            }
            return sseResponse([accepted, success]);
        });

        expect(await requestChatData({ ...baseArg(), chatRef }, "model")).toEqual(success.response);
        expect(calls.map((body) => body.arg.formated[0].content)).toEqual(["hi", "first", "later"]);
        expect(calls[1].tools.map((tool) => tool.name)).toEqual(["runLLM", "rollDice"]);
        const results = Object.fromEntries(answers().map(({ body }) => [body.callbackId, body]));
        for (const id of ["nested", "concurrent"]) {
            expect(results[id]).toMatchObject({ outcome: "failed", error: expect.stringContaining("runLLM") });
        }
        expect(results.dice).toMatchObject({
            outcome: "answered",
            value: [{ text: expect.stringContaining("Rolled 1d1: 1") }],
        });
        for (const id of ["first", "later"]) {
            expect(JSON.parse(results[id].value[0].text)).toEqual({ success: true, message: "ok" });
        }
    });

    it("lets a separate request for the same chat use runLLM while the first child is running", async () => {
        const first = controlledResponse();
        const second = controlledResponse();
        const started = deferred();
        const release = deferred<Response>();
        stubs.fetch
            .mockResolvedValueOnce(first.response)
            .mockImplementationOnce(async () => {
                started.resolve();
                return release.promise;
            })
            .mockResolvedValueOnce(second.response)
            .mockImplementation(async (path, init) => {
                if (!path.endsWith("/answer")) return sseResponse([accepted, success]);
                const parent = JSON.parse(init!.body as string).callbackId === "first" ? first : second;
                parent.event(success);
                parent.close();
                return Response.json({ accepted: true });
            });

        const request = requestChatData({ ...baseArg(), chatRef }, "model");
        first.event(accepted);
        first.event(runLLM("first"));
        await started.promise;
        second.event({ type: "accepted", id: "independent" });
        second.event(runLLM("second"));
        expect(await requestChatData({ ...baseArg(), chatRef }, "model")).toEqual(success.response);
        release.resolve(sseResponse([accepted, success]));
        expect(await request).toEqual(success.response);
        expect(answers().map(({ body }) => [body.callbackId, body.outcome])).toEqual([
            ["second", "answered"],
            ["first", "answered"],
        ]);
    });

    it.each([
        ["cancel", "Aborted"],
        ["timeout", "callback timed out"],
        ["truncation", "The server ended the request without an answer"],
    ])("aborts a pending runLLM request when its parent ends by %s", async (end, message) => {
        const parent = controlledResponse();
        const controller = new AbortController();
        const started = deferred<AbortSignal>();
        const response = deferred<Response>();
        stubs.fetch.mockResolvedValueOnce(parent.response).mockImplementationOnce(async (_path, init) => {
            started.resolve(init!.signal!);
            return response.promise;
        });
        const request = requestChatData({ ...baseArg(), chatRef }, "model", controller.signal);
        parent.event(accepted);
        parent.event(runLLM("first"));
        const signal = await started.promise;
        expect(signal.aborted).toBe(false);
        if (end === "cancel") {
            controller.abort();
            expect(signal.aborted).toBe(true);
            parent.close();
        } else if (end === "timeout") {
            parent.event({ type: "error", message });
        } else {
            parent.close();
        }
        expect(await request).toMatchObject({ type: "fail", result: message });
        const aborted = signal.aborted;
        response.resolve(sseResponse([accepted, success]));
        await stubs.callTool.mock.results[0].value;
        expect(aborted).toBe(true);
        expect(answers()).toHaveLength(0);
    });
});

// The request's chat (and its parse chat) are pinned and loaded after the flush,
// before the POST, and every later event checks that they are still the chats the request began
// with (listed, same owner lifetime): a chat deleted or replaced under the same ids meanwhile is
// another chat's request. A `cbs` callback naming another chat loads it for its parse.
describe("the request's chats", () => {
    const chat9 = { chaId: "char-9", chatId: "chat-9" };
    const gone = "The chat this request is for no longer exists";
    /** A re-import of `char-9` under the same ids: its chats are installed again (a new owner lifetime). */
    const replaceChar9 = () =>
        installCharacterChats(
            "char-9",
            [{ id: "chat-9", name: "again", note: "", localLore: [], ...BOUND, message: [] }] as never,
            {
                firstMsgIndex: -1,
            },
        );

    it("loads a `cbs` callback's other chat before the parse when it is not loaded, and fails the callback for a chat that is not listed", async () => {
        assembleFixture(["other"]);
        expect(findChat({ chaId: "other", chatId: "k" })).toBeUndefined();
        // As on the server, the result follows the callbacks' answers.
        const controlled = controlledResponse();
        stubs.fetch.mockResolvedValueOnce(controlled.response);
        const pending = requestChatDataMain({ ...baseArg(), chatRef: chat9 }, "model");
        controlled.event(accepted);
        controlled.event({
            type: "callback",
            id: "cb-1",
            name: "cbs",
            payload: { text: "{{char}}", chatRef: { chaId: "other", chatId: "k" } },
        });
        controlled.event({
            type: "callback",
            id: "cb-2",
            name: "cbs",
            payload: { text: "{{char}}", chatRef: { chaId: "other", chatId: "zz" } },
        });
        await vi.waitFor(() => expect(answers()).toHaveLength(2));
        controlled.event(success);
        expect(await pending).toEqual({ type: "success", result: "ok" });
        expect(stubs.readRefs).toHaveBeenCalledTimes(1);
        expect((stubs.readRefs.mock.calls[0][1] as { chats: unknown }).chats).toEqual([
            { characterId: "other", id: "k" },
        ]);
        expect(findChat({ chaId: "other", chatId: "k" })).toBeDefined();
        expect(stubs.parserScoped.mock.calls).toEqual([
            [
                "{{char}}",
                { chatRef: { chaId: "other", chatId: "k" } },
                { presetId: "preset-1", modelPresetId: "preset-1", personaId: "persona-1" },
            ],
        ]);
        // Answered as each finishes (the gone chat's callback fails before the load's parse answers).
        expect(answers().map((entry) => entry.body)).toEqual(
            expect.arrayContaining([
                { clientId: "tab-1", callbackId: "cb-1", outcome: "answered", value: "parsed:{{char}}" },
                {
                    clientId: "tab-1",
                    callbackId: "cb-2",
                    outcome: "failed",
                    error: "The chat this parse is for no longer exists",
                },
            ]),
        );
        expect(answers()).toHaveLength(2);
    });

    it("posts nothing when the request's chat is deleted for good or replaced under the same ids during the flush", async () => {
        // A second chat, so `chat-9` leaves the list when it is deleted.
        createChat("char-9", { id: "chat-9b", name: "B", note: "", localLore: [], message: [] } as never);
        stubs.flush.mockImplementationOnce(async () => {
            // Another tab deleted the chat for good; a whole read finds it gone.
            acceptRemoteChat({ characterId: chat9.chaId, id: chat9.chatId, revision: null, data: null });
        });
        expect(await requestChatDataMain({ ...baseArg(), chatRef: chat9 }, "model")).toEqual({
            type: "fail",
            result: gone,
        });
        expect(findChat(chat9)).toBeUndefined();
        expect(posted()).toHaveLength(0);
        installSettings();
        stubs.flush.mockImplementationOnce(async () => {
            replaceChar9();
        });
        expect(await requestChatDataMain({ ...baseArg(), chatRef: chat9 }, "model")).toEqual({
            type: "fail",
            result: gone,
        });
        expect(posted()).toHaveLength(0);
        // The replacement's chat is listed and loaded: a request for it afterwards runs.
        expect(findChat(chat9)?.name).toBe("again");
        expect(await requestChatDataMain({ ...baseArg(), chatRef: chat9 }, "model")).toEqual({
            type: "success",
            result: "ok",
        });
        expect(posted()).toHaveLength(1);
    });

    it("an MCP callback whose tool finishes after the request's chat was replaced answers failed once, and the reply after it is refused", async () => {
        let releaseTool!: (value: unknown) => void;
        stubs.callTool.mockReturnValueOnce(new Promise((resolve) => (releaseTool = resolve)));
        const controlled = controlledResponse();
        stubs.fetch.mockResolvedValueOnce(controlled.response);
        const pending = requestChatDataMain({ ...baseArg(), chatRef: chat9 }, "model");
        controlled.event(accepted);
        controlled.event({ type: "callback", id: "cb-1", name: "mcpTool", payload: { name: "roll", args: {} } });
        await flushTick();
        expect(stubs.callTool).toHaveBeenCalledTimes(1);
        replaceChar9();
        releaseTool([{ type: "text", text: "late" }]);
        await flushTick();
        await flushTick();
        expect(answers().map((entry) => entry.body)).toEqual([
            { clientId: "tab-1", callbackId: "cb-1", outcome: "failed", error: gone },
        ]);
        controlled.event(success);
        expect(await pending).toEqual({ type: "fail", result: gone, noRetry: true });
        expect(stubs.callTool).toHaveBeenCalledTimes(1);
    });

    it("a stream handed out errors at the next chunk after the request's chat was replaced, and the POST is aborted", async () => {
        let postSignal: AbortSignal | undefined;
        const controlled = controlledResponse();
        stubs.fetch.mockImplementationOnce(async (_path, init) => {
            postSignal = init?.signal as AbortSignal;
            return controlled.response;
        });
        const pending = requestChatDataMain({ ...baseArg(), useStreaming: true, chatRef: chat9 }, "model");
        controlled.event(accepted);
        controlled.event({ type: "streaming" });
        const response = (await pending) as { type: string; result: ReadableStream<StreamResponseChunk> };
        expect(response.type).toBe("streaming");
        const reader = response.result.getReader();
        controlled.event({ type: "chunk", set: { "0": "first" } });
        expect(await reader.read()).toEqual({ done: false, value: { "0": "first" } });
        replaceChar9();
        controlled.event({ type: "chunk", set: { "0": "second" } });
        await expect(reader.read()).rejects.toThrow(gone);
        expect(postSignal?.aborted).toBe(true);
    });
});

describe("windowed request history", () => {
    const ref = { chaId: "char-9", chatId: "chat-9" };
    beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
    afterEach(() => vi.restoreAllMocks());

    async function windowed() {
        const chat = await import("src/ts/storage/chatStore.svelte");
        const full = {
            ...JSON.parse(JSON.stringify(findChat(ref))),
            message: Array.from({ length: 40 }, (_, i) => ({ chatId: `m${i}`, role: "user", data: `row ${i}` })),
        };
        chat.forgetCharacter(ref.chaId);
        chat.assembleChats(
            [{ chaId: ref.chaId }],
            [
                {
                    characterId: ref.chaId,
                    id: ref.chatId,
                    revision: "11111111-2222-4333-8444-555555555555:1:1",
                    data: full,
                    trashedAt: null,
                },
            ],
            [{ characterId: ref.chaId, revision: "o1", ids: [ref.chatId] }],
        );
        chat.seedChats(
            [{ characterId: ref.chaId, id: ref.chatId, revision: "11111111-2222-4333-8444-555555555555:1:1" }],
            [],
        );
        stubs.readRefs.mockResolvedValueOnce({
            epoch: "epoch-1",
            items: [],
            chatWindows: [
                {
                    characterId: ref.chaId,
                    id: ref.chatId,
                    revision: "11111111-2222-4333-8444-555555555555:1:1",
                    data: { ...full, message: full.message.slice(30) },
                    trashedAt: null,
                    startIndex: 30,
                    totalMessages: 40,
                    hasOlder: true,
                    hasNewer: false,
                    omittedMeta: [],
                    memoCount: 0,
                    oocCount: 0,
                },
            ],
        });
        expect(await chat.loadChatWindow(ref, { startIndex: 30, limit: 10 })).toBe(true);
        stubs.readRefs.mockReset().mockResolvedValue({
            epoch: "epoch-1",
            items: [],
            chats: [
                {
                    characterId: ref.chaId,
                    id: ref.chatId,
                    revision: "11111111-2222-4333-8444-555555555555:1:1",
                    data: full,
                    trashedAt: null,
                },
            ],
        });
        const pin = chat.pinChat;
        const releases: ReturnType<typeof vi.fn>[] = [];
        vi.spyOn(chat, "pinChat").mockImplementation((target) => {
            const release = vi.fn(pin(target));
            releases.push(release);
            return release;
        });
        const unchanged = () => {
            expect(findChat(ref)?.message.map((row) => row.chatId)).toEqual([
                "m30",
                "m31",
                "m32",
                "m33",
                "m34",
                "m35",
                "m36",
                "m37",
                "m38",
                "m39",
            ]);
            expect(chat.chatWindow(ref)).toMatchObject({ startIndex: 30, totalMessages: 40, hasNewer: false });
            expect(stubs.readRefs).not.toHaveBeenCalled();
        };
        return { chat, full, releases, unchanged };
    }

    it.each(["success", "owner replacement", "gone chat"])(
        "keeps withRequestChat windowed and pinned until its answer, handling %s",
        async (outcome) => {
            const h = await windowed();
            const { withRequestChat } = await import("../request");
            const reply = deferred<Awaited<ReturnType<typeof withRequestChat>>>();
            const started = deferred();
            const pending = withRequestChat(ref, () => {
                started.resolve();
                return reply.promise;
            });
            await started.promise;
            h.unchanged();
            expect(h.releases).toHaveLength(1);
            expect(h.releases[0]).not.toHaveBeenCalled();
            if (outcome === "owner replacement") installCharacterChats(ref.chaId, [h.full], { firstMsgIndex: -1 });
            if (outcome === "gone chat") {
                createChat(ref.chaId, { ...h.full, id: "survivor", message: [] });
                acceptRemoteChat({ characterId: ref.chaId, id: ref.chatId, revision: null, data: null });
            }
            reply.resolve({ type: "success", result: "reply" });
            expect(await pending).toEqual(
                outcome === "success"
                    ? { type: "success", result: "reply" }
                    : { type: "fail", result: "The chat this request is for no longer exists" },
            );
            expect(h.releases[0]).toHaveBeenCalledTimes(1);
        },
    );

    it("posts with the held window and hydrates the full chat only when a cbs callback parses it", async () => {
        const h = await windowed();
        const controlled = controlledResponse();
        const posted = deferred();
        const answered = deferred();
        stubs.fetch.mockImplementation(async (path) => {
            if (path.endsWith("/answer")) {
                answered.resolve();
                return Response.json({ accepted: true });
            }
            posted.resolve();
            return controlled.response;
        });
        const pending = requestChatDataMain({ ...baseArg(), chatRef: ref }, "model");
        await posted.promise;
        h.unchanged();
        expect(h.releases.length).toBeGreaterThan(0);
        expect(h.releases.every((release) => release.mock.calls.length === 0)).toBe(true);
        let parsedRows: unknown;
        let parsedWindow: unknown;
        stubs.parserScoped.mockImplementation((text) => {
            parsedRows = JSON.parse(JSON.stringify(findChat(ref)?.message));
            parsedWindow = h.chat.chatWindow(ref);
            return `parsed:${text}`;
        });
        controlled.event(accepted);
        controlled.event({ type: "callback", id: "cb-full", name: "cbs", payload: { text: "history", chatRef: ref } });
        await answered.promise;
        expect(stubs.parserScoped).toHaveBeenCalledTimes(1);
        expect(parsedRows).toEqual(h.full.message);
        expect(parsedWindow).toBeUndefined();
        expect(stubs.readRefs).toHaveBeenCalledTimes(1);
        expect((stubs.readRefs.mock.calls[0][1] as { chats: unknown }).chats).toEqual([
            { characterId: ref.chaId, id: ref.chatId },
        ]);
        controlled.event(success);
        expect(await pending).toEqual({ type: "success", result: "ok" });
        controlled.close();
        await vi.advanceTimersByTimeAsync(0);
        expect(h.releases.every((release) => release.mock.calls.length > 0)).toBe(true);
    });
});
