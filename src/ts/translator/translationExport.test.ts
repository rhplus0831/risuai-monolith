import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Message } from "../../../shared/database.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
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
import { updateCharacter } from "../storage/characterStore.svelte";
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

function prepareExport(
    translatorType: "google" | "llm",
    saved = true,
    bound = true,
    message: Message[] = [{ role: "char", data: "Reply", chatId: "reply" }],
    mode = "2",
) {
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
                        message,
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
        llmTranslationTarget: "message",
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
    vi.mocked(alertSelect).mockResolvedValueOnce(mode).mockResolvedValueOnce("0").mockResolvedValueOnce("1");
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
                            const entry = request.arg.formated[0].content.includes("Greeting") ? "greeting" : "reply";
                            const name = request.context.personaId === ids.personaId ? "Pat" : "User";
                            send({
                                type: "result",
                                response: { type: "success", result: `Translated ${entry} for ${name}` },
                            });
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

async function downloadedHtml() {
    expect(downloadFile).toHaveBeenCalledTimes(1);
    const [name, data] = vi.mocked(downloadFile).mock.calls[0];
    expect(name).toMatch(/\.html$/);
    if (typeof data === "string") return data;
    return data instanceof Blob ? data.text() : new TextDecoder().decode(data);
}

it.each([
    ["saved bound", true, true, "export" as const, ids, "Pat"],
    [
        "unsaved unbound",
        false,
        false,
        exported,
        { presetId: "default", modelPresetId: "default", personaId: "user" },
        "User",
    ],
] as const)(
    "translates HTML with the exported chat's preset, snapshot note, callbacks, and bindings (%s)",
    async (_, saved, bound, target, expectedContext, personaName) => {
        prepareExport("llm", saved, bound);
        if (!bound) {
            selectCharacter("other-owner");
            selectChat("other-owner", "different");
        }
        const read = vi.spyOn(LLMCacheStorage, "getItem").mockResolvedValue(null);
        const write = vi.spyOn(LLMCacheStorage, "setItem").mockResolvedValue("");

        await exportChat(target);

        expect(alertError).not.toHaveBeenCalled();
        expect(llmRequests.map(({ arg, context }) => [arg.formated[0].content.trim(), context])).toMatchObject([
            ["Export snapshot note <p>Reply</p>", expectedContext],
            ["Export snapshot note <p>Greeting</p>", expectedContext],
        ]);
        for (const { arg, context, tools } of llmRequests) {
            expect.soft(context.selectedCharacterId).toBe(exported.chaId);
            expect([arg, context]).not.toContainEqual(expect.objectContaining({ chatRef: expect.anything() }));
            expect(arg).not.toHaveProperty("requestIds");
            expect(context).not.toHaveProperty("owner");
            expect.soft(tools.map(({ name }) => name)).toEqual(["tool-export"]);
        }
        expect.soft(callbackAnswers.filter((answer) => answer.callbackId === "tool")).toMatchObject(
            Array(2).fill({
                outcome: "answered",
                value: [{ type: "text", text: `export:export:${expectedContext.personaId}` }],
            }),
        );
        expect
            .soft(callbackAnswers.filter((answer) => answer.callbackId === "parse"))
            .toMatchObject(Array(2).fill({ outcome: "answered", value: `Snapshot / ${personaName}` }));
        const html = await downloadedHtml();
        expect(html).toContain("Translated greeting for ×××");
        expect(html).toContain("Translated reply for ×××");
        expect(html).not.toContain(personaName);
        if (bound) {
            selectChat("owner", "export");
            const keys = ["Reply", "Greeting"].map((text) => llmTranslationCacheKey(parseMarkdownSafe(text)));
            // Each entry is read again before its write.
            expect([...new Set(read.mock.calls.map(([k]) => k))]).toEqual(keys);
            expect(write.mock.calls.map(([k]) => k)).toEqual(keys);
        }
    },
);

it.each([
    ["HTML File", "2"],
    ["HTML Embed", "3"],
])("shows the messages' stored translations in an %s and asks the model only for the rest", async (_, mode) => {
    const translated = (
        chatId: string,
        data: string,
        text: string,
        targetLanguage: string,
        source = data,
    ): Message => ({
        role: "char",
        chatId,
        data,
        translation: { text, sourceHash: translationSourceHash(source), targetLanguage, translatedAt: 1 },
    });
    prepareExport(
        "llm",
        true,
        true,
        [
            translated("corrected", "First source", "**Corrected** by Pat", "ko"),
            { ...translated("typed", "Second source", "As it was typed", "original"), role: "user" },
            translated("edited", "Third source", "Of an older text", "ko", "Before the edit"),
            translated("other", "Fourth source", "In another language", "ja"),
        ],
        mode,
    );
    vi.spyOn(LLMCacheStorage, "getItem").mockResolvedValue(null);
    vi.spyOn(LLMCacheStorage, "setItem").mockResolvedValue("");
    const copy = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();

    await exportChat("export");

    expect(alertError).not.toHaveBeenCalled();
    const asked = llmRequests.map(({ arg }) => String(arg.formated[0].content).match(/<p>(.*)<\/p>/)?.[1]);
    expect(asked).toEqual(["Third source", "Fourth source", "Greeting"]);
    const html =
        mode === "2" ? await downloadedHtml() : await (await copy.mock.calls[0][0][0].getType("text/html")).text();
    const page = new DOMParser().parseFromString(html, "text/html");
    const texts = [...page.querySelectorAll("p")].map((paragraph) => paragraph.innerHTML);
    expect(texts).toEqual(expect.arrayContaining(["<strong>Corrected</strong> by ×××", "As it was typed"]));
    expect(html).not.toMatch(/(First|Second) source|older text|another language/);
});

it.each([
    ["HTML File", "2"],
    ["HTML Embed", "3"],
])("keeps pictures of allowed servers in an %s, and lets it request nothing from others", async (_, mode) => {
    const data = `![](https://pics.example/a.png) ![](https://far.example/b.png?p=Pat) & <img src="/own.webp">`;
    prepareExport("google", true, true, [{ role: "char", data, chatId: "pictures" }], mode);
    updateCharacter("owner", { remoteMedia: { allowed: ["pics.example"], refused: [] } });
    // Untranslated, and with the persona's name, so the file also holds its copy for the import.
    vi.mocked(alertSelect)
        .mockReset()
        .mockResolvedValueOnce(mode)
        .mockResolvedValueOnce("1")
        .mockResolvedValueOnce("0");
    const copy = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();

    await exportChat("export");

    const html =
        mode === "2" ? await downloadedHtml() : await (await copy.mock.calls[0][0][0].getType("text/html")).text();
    const page = new DOMParser().parseFromString(html, "text/html");
    expect([...page.querySelectorAll("img")].map((image) => image.getAttribute("src"))).toEqual([
        "https://pics.example/a.png",
        expect.stringMatching(/^data:image\/svg\+xml;held=/),
        "/own.webp",
    ]);
    const importCopy = page.querySelector(".idat");
    if (mode === "2") expect(JSON.parse(importCopy!.textContent!).message[0].data).toBe(data);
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
    expect(await downloadedHtml()).toContain("Displayed Translated");
});
