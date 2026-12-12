import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTranslatorPreset } from "../../../shared/translatorPresets.ts";
import type { TransformRequest } from "../../../shared/transform.ts";
import type { LlmCallbackAnswer, LlmRequestBody, LlmRequestEvent } from "../../../shared/llm/request.ts";
import { RESOURCE_KIND } from "../../../shared/resources.ts";
import { alertError, alertSelect, alertToast } from "../alert";
import { exportChat } from "../characters";
import { downloadFile, globalFetch } from "../globalApi.svelte";
import { parseMarkdownSafe } from "../parser/parser.svelte";
import * as mcp from "../process/mcp/mcp";
import * as sync from "../storage/resourceSync.svelte";
import { resetCharacterVersions } from "../storage/characterVersions.svelte";
import { seedChats, selectChat } from "../storage/chatStore.svelte";
import { selectCharacter } from "../storage/selection.svelte";
import * as serverAuth from "../storage/serverAuth";
import { installFlatDatabaseWithChats } from "../storage/tests/installFlatDatabase";
import { globalFetchFromResponse } from "../tests/globalApiMock";
import { LLMCacheStorage, llmTranslationCacheKey } from "./translator";

vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

const transformRequests: TransformRequest[] = [];
const llmRequests: LlmRequestBody[] = [];
const callbackAnswers: LlmCallbackAnswer[] = [];
const ids = { presetId: "other", modelPresetId: "other", personaId: "other-user" };
const exported = { chaId: "owner", chatId: "export" };

function prepareExport(translatorType: "google" | "llm", saved = true, bound = true) {
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "owner",
                type: "character",
                name: "Head",
                translatorNote: "head note",
                versions: [{ id: "version", label: "Earlier", characterVersion: "1", createdAt: 1 }],
                chats: [
                    { id: "selected", message: [], translatorPresetId: "selected" },
                    {
                        id: "export",
                        characterVersionId: "version",
                        fmIndex: -1,
                        message: [{ role: "char", data: "Reply", chatId: "reply" }],
                        translatorPresetId: "export",
                        ...(bound
                            ? {
                                  promptPresetId: ids.presetId,
                                  modelPresetId: ids.modelPresetId,
                                  bindedPersona: ids.personaId,
                              }
                            : {}),
                    },
                ],
            },
            {
                chaId: "other-owner",
                name: "Selected",
                type: "character",
                chats: [
                    {
                        id: "different",
                        message: [],
                        promptPresetId: ids.presetId,
                        modelPresetId: ids.modelPresetId,
                        bindedPersona: ids.personaId,
                    },
                ],
            },
        ],
        enabledModules: [],
        modules: [],
        botPresets: [
            { id: "default", name: "Default", aiModel: "gpt-4o" },
            { id: ids.presetId, name: "Other", aiModel: "gpt-4o" },
        ],
        personas: [
            { id: "user", name: "User" },
            { id: ids.personaId, name: "Pat" },
        ],
        translatorType,
        requestRetrys: 0,
        banCharacterset: [],
        translator: "ko",
        translatorInputLanguage: "en",
        combineTranslation: true,
        translatorPresets: [
            createTranslatorPreset("Selected", {
                id: "selected",
                prompt: "Selected {{slot::tnote}} {{slot::content}}",
            }),
            createTranslatorPreset("Export", { id: "export", prompt: "Export {{slot::tnote}} {{slot::content}}" }),
        ],
        translatorPresetId: "selected",
    });
    seedChats(saved ? [{ characterId: "owner", id: "export", revision: "r1" }] : [], []);
    selectCharacter("owner");
    selectChat("owner", "selected");
    vi.mocked(alertSelect).mockResolvedValueOnce("2").mockResolvedValueOnce("0").mockResolvedValueOnce("1");
}

beforeEach(() => {
    vi.clearAllMocks();
    transformRequests.length = 0;
    llmRequests.length = 0;
    callbackAnswers.length = 0;
    vi.spyOn(sync, "flushResources").mockResolvedValue({ discarded: [], refused: [] });
    vi.spyOn(mcp, "getTools").mockImplementation(async (ref) => [
        {
            name: `tool-${ref?.chatId}`,
            description: "Chat tool",
            inputSchema: { type: "object" },
            mcpURL: "plugin:test",
        },
    ]);
    vi.spyOn(mcp, "callTool").mockImplementation(async (_name, _args, ref, context) => [
        { type: "text", text: `${ref?.chatId}:${context?.chatRef.chatId}:${context?.personaId}` },
    ]);
    let finish: () => void;
    vi.spyOn(serverAuth, "authFetch").mockImplementation(async (path, init) => {
        if (path === "/api/resources/read") {
            const card = { name: "Snapshot", firstMessage: "Greeting", translatorNote: "snapshot note" };
            const data = { id: "version", characterId: "owner", label: "Earlier", createdAt: 1, card };
            return Response.json({
                epoch: "e",
                items: [{ kind: RESOURCE_KIND.characterVersions, id: data.id, revision: "r1", data }],
            });
        }
        if (path.startsWith("/api/memory/structured/")) {
            return Response.json({ revision: "memory", pages: [], events: [], threads: [], runs: [] });
        }
        if (path === "/api/llm/request") {
            const request: LlmRequestBody = JSON.parse(String(init?.body));
            llmRequests.push(request);
            return new Response(
                new ReadableStream({
                    start(controller) {
                        const send = (event: LlmRequestEvent) =>
                            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
                        send({ type: "accepted", id: "export-request" });
                        send({
                            type: "callback",
                            id: "tool",
                            name: "mcpTool",
                            payload: { name: request.tools[0].name, args: {} },
                        });
                        send({
                            type: "callback",
                            id: "parse",
                            name: "cbs",
                            payload: { text: "{{char}} / {{user}}", chatRef: null },
                        });
                        finish = () => {
                            send({ type: "result", response: { type: "success", result: "Translated for Pat" } });
                            controller.close();
                        };
                    },
                }),
                { headers: { "content-type": "text/event-stream" } },
            );
        }
        if (path === "/api/llm/request/export-request/answer") {
            callbackAnswers.push(JSON.parse(String(init?.body)));
            if (callbackAnswers.length === llmRequests.length * 2) finish();
            return Response.json({ accepted: true });
        }
        if (path === "/api/transform") {
            const request: TransformRequest = JSON.parse(String(init?.body));
            transformRequests.push(request);
            return Response.json({
                results: request.targets.map(({ id, source }) => ({
                    id,
                    ok: true,
                    text: `Displayed ${source}`,
                    emotions: [],
                    key: id,
                    cached: false,
                })),
            });
        }
        throw new Error(`Unexpected request ${path}`);
    });
});

afterEach(() => {
    resetCharacterVersions();
    vi.restoreAllMocks();
});

it.each([true, false])(
    "translates HTML with the exported chat's preset, snapshot note and bindings (saved=%s)",
    async (saved) => {
        prepareExport("llm", saved);
        const read = vi.spyOn(LLMCacheStorage, "getItem").mockResolvedValue(null);
        const write = vi.spyOn(LLMCacheStorage, "setItem").mockResolvedValue("");

        await exportChat("export");

        expect(alertError).not.toHaveBeenCalled();
        const requests = llmRequests.map(({ arg, context }) => [arg.formated[0].content.trim(), context]);
        expect(requests).toMatchObject([
            ["Export snapshot note <p>Reply</p>", ids],
            ["Export snapshot note <p>Greeting</p>", ids],
        ]);
        checkCallbacks(ids.personaId, "Pat");
        selectChat("owner", "export");
        const keys = ["Reply", "Greeting"].map((text) => llmTranslationCacheKey(parseMarkdownSafe(text)));
        expect(read.mock.calls.map(([key]) => key)).toEqual(keys);
        expect(write.mock.calls.map(([key]) => key)).toEqual(keys);
        const html = String(vi.mocked(downloadFile).mock.calls[0][1]);
        expect(html).toContain("Translated for ×××");
        expect(html).not.toContain("Pat");
    },
);

function checkCallbacks(personaId: string, name: string) {
    expect(llmRequests).toHaveLength(2);
    for (const { arg, context, tools } of llmRequests) {
        expect.soft(context.selectedCharacterId).toBe(exported.chaId);
        expect(arg).not.toHaveProperty("chatRef");
        expect(arg).not.toHaveProperty("requestIds");
        expect(context).not.toHaveProperty("chatRef");
        expect(context).not.toHaveProperty("owner");
        expect.soft(tools.map(({ name }) => name)).toEqual(["tool-export"]);
    }
    expect
        .soft(callbackAnswers.filter((answer) => answer.callbackId === "tool"))
        .toMatchObject(
            Array(2).fill({ outcome: "answered", value: [{ type: "text", text: `export:export:${personaId}` }] }),
        );
    expect
        .soft(callbackAnswers.filter((answer) => answer.callbackId === "parse"))
        .toMatchObject(Array(2).fill({ outcome: "answered", value: `Snapshot / ${name}` }));
}

it("keeps tool and CBS callbacks on the unsaved export with tab defaults for unbound fields", async () => {
    prepareExport("llm", false, false);
    selectCharacter("other-owner");
    selectChat("other-owner", "different");
    vi.spyOn(LLMCacheStorage, "getItem").mockResolvedValue(null);
    vi.spyOn(LLMCacheStorage, "setItem").mockResolvedValue("");
    await exportChat(exported);
    expect(alertError).not.toHaveBeenCalled();
    expect(llmRequests.map(({ context }) => context)).toMatchObject(
        Array(2).fill({ presetId: "default", modelPresetId: "default", personaId: "user" }),
    );
    checkCallbacks("user", "User");
});

it("sends combined paragraphs to the exported chat owner's display scripts", async () => {
    prepareExport("google");
    vi.mocked(globalFetch).mockImplementation((url, arg) =>
        globalFetchFromResponse(async () => Response.json([[["Translated"]]]), url, arg),
    );

    await exportChat("export");

    expect(alertError).not.toHaveBeenCalled();
    expect(alertToast).not.toHaveBeenCalled();
    expect(transformRequests).toHaveLength(2);
    for (const request of transformRequests) {
        expect(request).toMatchObject({
            mode: "editdisplay",
            context: { characterId: "owner", chatId: "export", ...ids },
            targets: [{ kind: "translation", sourceId: "owner", source: "Translated" }],
        });
    }
    expect(String(vi.mocked(downloadFile).mock.calls[0][1])).toContain("Displayed Translated");
});
