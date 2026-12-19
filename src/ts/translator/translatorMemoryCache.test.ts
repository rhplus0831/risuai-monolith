// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";

// The non-LLM translators keep their translations in memory: a source and its translation, found
// from either side, the least recently used pairs evicted once the strings pass 4,000,000 code units.
// DeepL stands in for them; each request translates "x" to "T:x". The cache is module state, so every
// test uses its own texts.

vi.mock("localforage", () => ({
    default: { createInstance: () => ({ getItem: async () => null, setItem: async () => undefined }) },
}));
vi.mock("src/ts/process/request/request", () => ({ requestChatData: vi.fn() }));
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/parser/parser.svelte", () => ({
    risuChatParser: vi.fn((text: string) => text),
    applyMarkdownToNode: vi.fn(),
}));
vi.mock("src/ts/parser/transformClient", () => ({
    captureTransform: vi.fn(() => null),
    serverProcessScript: vi.fn(async (text: string) => text),
}));
vi.mock("src/ts/process/modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: vi.fn(() => []),
    getModuleLorebooks: vi.fn(() => []),
    getModuleAssets: vi.fn(() => []),
    getModuleRegexScripts: vi.fn(() => []),
}));
vi.mock("src/ts/model/modellist", () => ({ getModelInfoForMode: vi.fn(() => ({ id: "gpt-test" })) }));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
// The stored DeepL key makes every request an auxiliary operation sent through the server.
vi.mock("src/ts/network/auxFetch", () => ({
    auxFetch: vi.fn(),
    auxFetchJson: vi.fn(async (_op: string, _url: string, init: { body: { text: string[] } }) => ({
        ok: true,
        data: { translations: [{ text: `T:${init.body.text[0]}` }] },
        status: 200,
    })),
}));
vi.mock("src/ts/util", async (importOriginal) => ({
    getNodetextToSentence: vi.fn(),
    sleep: vi.fn(async () => undefined),
    sleepAbortable: (await importOriginal<typeof import("src/ts/util")>()).sleepAbortable,
    selectSingleFile: vi.fn(),
    decryptBuffer: vi.fn(),
    encryptBuffer: vi.fn(),
}));

import { globalFetch } from "src/ts/globalApi.svelte";
import { auxFetchJson } from "src/ts/network/auxFetch";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { llmSecretState, setMaskedSecrets } from "src/ts/storage/llmSecrets.svelte";
import { maskSecrets } from "../../../shared/llmSecrets.ts";
import { translate } from "./translator";

const fetches = () => vi.mocked(auxFetchJson).mock.calls.length;

beforeEach(() => {
    vi.mocked(auxFetchJson).mockClear();
    vi.mocked(globalFetch).mockClear();
    installFlatDatabase({
        characters: [],
        translatorType: "deepl",
        translator: "ko",
        translatorInputLanguage: "en",
        deeplOptions: { key: "", freeApi: true },
    } as any);
    // The server holds the DeepL key; the tab sees only its masked status.
    llmSecretState.queue.length = 0;
    setMaskedSecrets(maskSecrets({ deeplOptions: { key: "dk" } }, "secrets"), [], "secrets");
});

describe("the in-memory translate cache", () => {
    it("serves a translation again, and its source from the translation, without a request", async () => {
        await expect(translate("Hello", false)).resolves.toBe("T:Hello");
        expect(fetches()).toBe(1);
        // The stored key stays on the server: the free-API operation is sent without it.
        expect(vi.mocked(auxFetchJson).mock.calls[0].slice(0, 2)).toEqual([
            "deepl-free-translate",
            "https://api-free.deepl.com/v2/translate",
        ]);
        expect(JSON.stringify(vi.mocked(auxFetchJson).mock.calls[0])).not.toContain("dk");
        expect(globalFetch).not.toHaveBeenCalled();
        await expect(translate("Hello", false)).resolves.toBe("T:Hello");
        await expect(translate("T:Hello", true)).resolves.toBe("Hello");
        expect(fetches()).toBe(1);

        // A reverse translation is found from its source side too.
        await expect(translate("Bonjour", true)).resolves.toBe("T:Bonjour");
        await expect(translate("T:Bonjour", false)).resolves.toBe("Bonjour");
        expect(fetches()).toBe(2);
    });

    it("keeps both sources cached when translations match and reverses to the newest source", async () => {
        const olderSource = "Cache collision older source";
        const newestSource = "Cache collision newest source";
        const sharedTranslation = "Cache collision shared translation";
        const response = {
            ok: true,
            data: { translations: [{ text: sharedTranslation }] },
            status: 200,
        };
        vi.mocked(auxFetchJson).mockResolvedValueOnce(response).mockResolvedValueOnce(response);

        await expect(translate(olderSource, false)).resolves.toBe(sharedTranslation);
        await expect(translate(newestSource, false)).resolves.toBe(sharedTranslation);
        expect(fetches()).toBe(2);

        // On the next render, reading the older source last must not change the reverse lookup.
        const nextRender = [await translate(newestSource, false), await translate(olderSource, false)];
        expect(fetches()).toBe(2);
        expect(nextRender).toEqual([sharedTranslation, sharedTranslation]);
        await expect(translate(sharedTranslation, true)).resolves.toBe(newestSource);
        expect(fetches()).toBe(2);
    });

    it("evicts the least recently used pair once the strings pass the budget", async () => {
        // Each pair is 1,980,002 code units: two fit in 4,000,000, a third does not.
        const a = "a".repeat(990_000);
        const b = "b".repeat(990_000);
        const c = "c".repeat(990_000);
        await translate(a, false);
        await translate(b, false);
        expect(fetches()).toBe(2);

        // Reading `a` makes `b` the least recently used, so `c` evicts `b`.
        await translate(a, false);
        await translate(c, false);
        expect(fetches()).toBe(3);
        await expect(translate(a, false)).resolves.toBe(`T:${a}`);
        await expect(translate(c, false)).resolves.toBe(`T:${c}`);
        expect(fetches()).toBe(3);
        await expect(translate(b, false)).resolves.toBe(`T:${b}`);
        expect(fetches()).toBe(4);
    });
});
