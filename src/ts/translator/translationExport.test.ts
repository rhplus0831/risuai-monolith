import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTranslatorPreset } from "../../../shared/translatorPresets.ts";
import type { TransformRequest } from "../../../shared/transform.ts";
import { RESOURCE_KIND } from "../../../shared/resources.ts";
import { alertError, alertSelect, alertToast } from "../alert";
import { exportChat } from "../characters";
import { downloadFile, globalFetch } from "../globalApi.svelte";
import { parseMarkdownSafe } from "../parser/parser.svelte";
import { requestChatData } from "../process/request/request";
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
vi.mock("src/ts/process/request/request", async () =>
    (await import("src/ts/process/request/tests/requestMock")).createRequestMock(),
);

const transformRequests: TransformRequest[] = [];
const ids = { presetId: "other", modelPresetId: "other", personaId: "other-user" };

function prepareExport(translatorType: "google" | "llm", saved = true) {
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
            { id: "default", name: "Default" },
            { id: ids.presetId, name: "Other" },
        ],
        personas: [
            { id: "user", name: "User" },
            { id: ids.personaId, name: "Pat" },
        ],
        translatorType,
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
        vi.mocked(requestChatData).mockResolvedValue({ type: "success", result: "Translated for Pat" });

        await exportChat("export");

        expect(alertError).not.toHaveBeenCalled();
        const requests = vi
            .mocked(requestChatData)
            .mock.calls.map(([arg]) => [arg.formated[0].content.trim(), arg.requestIds]);
        expect(requests).toEqual([
            ["Export snapshot note <p>Reply</p>", ids],
            ["Export snapshot note <p>Greeting</p>", ids],
        ]);
        selectChat("owner", "export");
        const keys = ["Reply", "Greeting"].map((text) => llmTranslationCacheKey(parseMarkdownSafe(text)));
        expect(read.mock.calls.map(([key]) => key)).toEqual(keys);
        expect(write.mock.calls.map(([key]) => key)).toEqual(keys);
        const html = String(vi.mocked(downloadFile).mock.calls[0][1]);
        expect(html).toContain("Translated for ×××");
        expect(html).not.toContain("Pat");
    },
);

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
