import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveCustomEmbeddingsTarget } from "../../../../shared/auxTargets.ts";

const deps = vi.hoisted(() => ({ auxFetchJson: vi.fn(), globalFetch: vi.fn(), auxSecretSet: vi.fn() }));
vi.mock("../../network/auxFetch", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../network/auxFetch")>()),
    auxFetchJson: deps.auxFetchJson,
}));
vi.mock("../../storage/auxSecrets", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../storage/auxSecrets")>()),
    auxSecretSet: deps.auxSecretSet,
}));
vi.mock("../../globalApi.svelte", async () =>
    (await import("../../tests/globalApiMock")).createGlobalApiMock({ globalFetch: deps.globalFetch }),
);
vi.mock("../../alert", async () => (await import("../../tests/alertMock")).createAlertMock());
vi.mock("../../stores.svelte", async () => (await import("../../tests/storesMock")).createStoresMock());
vi.mock("../request/request", async () => (await import("../request/tests/requestMock")).createRequestMock());

import { HypaProcesser, type memoryVector, voyageEmbeds } from "./hypamemory";
import { getContextProvider } from "./contextualEmbedding";
import { settings } from "../../storage/settingsViews.svelte";
import { installFlatDatabase } from "../../storage/tests/installFlatDatabase";

const SENTINEL = "aux-secret-must-stay-on-server";
const CUSTOM_URL = " http://embeddings.test/custom/v1/ ";
beforeEach(() => {
    vi.clearAllMocks();
    installFlatDatabase({
        characters: [],
        voyageApiKey: SENTINEL,
        hypaCustomSettings: { key: SENTINEL, url: CUSTOM_URL, model: "custom-model" },
    });
    deps.auxSecretSet.mockReturnValue(true);
    deps.auxFetchJson.mockResolvedValue({ ok: true, data: { data: [{ embedding: [0.25, 0.75] }] }, status: 200 });
    deps.globalFetch.mockResolvedValue({ ok: true, data: { data: [{ embedding: [0.25, 0.75] }] }, status: 200 });
});
afterEach(() => {
    vi.restoreAllMocks();
});

function expectCredentialFreeCalls() {
    expect(JSON.stringify(deps.auxFetchJson.mock.calls)).not.toContain(SENTINEL);
    for (const [, , init] of deps.auxFetchJson.mock.calls) {
        expect(Object.keys(init.headers ?? {}).map((key) => key.toLowerCase())).not.toContain("authorization");
    }
    expect(deps.globalFetch).not.toHaveBeenCalled();
}

describe("auxiliary embedding credentials", () => {
    it("custom embeddings use the stored resolver target when keyed and globalFetch when keyless", async () => {
        const processor = new HypaProcesser("custom");
        expect(await processor.getEmbeds(["garden"])).toEqual([[0.25, 0.75]]);
        expect(deps.auxFetchJson).toHaveBeenCalledExactlyOnceWith(
            "custom-embeddings",
            resolveCustomEmbeddingsTarget(CUSTOM_URL),
            {
                body: { input: ["garden"], model: "custom-model" },
            },
        );
        expectCredentialFreeCalls();
        expect(deps.auxSecretSet).toHaveBeenCalledWith("hypaCustomSettings.key");

        vi.clearAllMocks();
        deps.auxSecretSet.mockReturnValue(false);
        expect(await processor.getEmbeds(["garden"])).toEqual([[0.25, 0.75]]);
        expect(deps.globalFetch).toHaveBeenCalledExactlyOnceWith("http://embeddings.test/custom/v1/embeddings", {
            body: { input: ["garden"], model: "custom-model" },
        });
        expect(deps.auxFetchJson).not.toHaveBeenCalled();
        expect(JSON.stringify(deps.globalFetch.mock.calls)).not.toContain(SENTINEL);
        expect(deps.auxSecretSet).toHaveBeenCalledWith("hypaCustomSettings.key");
    });

    it("adds the embeddings path before query and fragment on both transports", async () => {
        const processor = new HypaProcesser("custom", "https://embed.test/v1/?model=a%2Fb#section");
        const expected = "https://embed.test/v1/embeddings?model=a%2Fb#section";
        await processor.getEmbeds("garden");
        deps.auxSecretSet.mockReturnValue(false);
        await processor.getEmbeds("garden");
        expect.soft(deps.auxFetchJson.mock.calls[0][1]).toBe(expected);
        expect(deps.globalFetch.mock.calls[0][0]).toBe(expected);
    });

    it("keeps document vectors separate across custom endpoints and reuses each warm cache", async () => {
        const cache = new Map<string, unknown>();
        deps.auxSecretSet.mockReturnValue(false);
        const search = async (route: string, vector: number[]) => {
            const processor = new HypaProcesser("custom", "https://embed.test/v1?model=" + route);
            processor.forage = {
                length: async () => cache.size,
                getItem: async (key: string) => cache.get(key),
                setItem: async (key: string, value: unknown) => cache.set(key, value),
            } as unknown as LocalForage;
            deps.globalFetch.mockResolvedValue({ ok: true, data: { data: [{ embedding: vector }] } });
            await processor.addText(["garden"]);
            expect(await processor.similaritySearchScored("tree")).toEqual([["garden", 1]]);
        };
        await search("north", [1, 0]);
        await search("south", [0, 1]);
        await search("north", [1, 0]);
        await search("south", [0, 1]);
        expect(cache.size).toBe(2);
        expect([...cache.keys()].join(" ")).not.toMatch(/embed\.test|north|south/);
        expect(deps.globalFetch).toHaveBeenCalledTimes(6);
    });

    it("Voyage embeddings use the auxiliary operation from both public callers and keep missing-key refusal", async () => {
        await voyageEmbeds("voyage4", ["garden"], "document");
        const processor = new HypaProcesser("voyage4");
        expect(await processor.getEmbeds("question", "query")).toEqual([[0.25, 0.75]]);
        expect(deps.auxFetchJson.mock.calls).toEqual([
            [
                "voyage-embeddings",
                "https://api.voyageai.com/v1/embeddings",
                { body: { input: ["garden"], model: "voyage-4", input_type: "document" } },
            ],
            [
                "voyage-embeddings",
                "https://api.voyageai.com/v1/embeddings",
                { body: { input: "question", model: "voyage-4", input_type: "query" } },
            ],
        ]);
        expectCredentialFreeCalls();
        expect(deps.auxSecretSet).toHaveBeenCalledWith("voyageApiKey");

        vi.clearAllMocks();
        deps.auxSecretSet.mockReturnValue(false);
        await expect(voyageEmbeds("voyage4", ["garden"], "document")).rejects.toThrow(
            "Voyage 4 requires a Voyage API Key",
        );
        await expect(processor.getEmbeds("question")).rejects.toThrow("Voyage 4 requires a Voyage API Key");
        expect(deps.auxFetchJson).not.toHaveBeenCalled();
        expect(deps.globalFetch).not.toHaveBeenCalled();
    });

    it.each(["document", "query"] as const)(
        "Voyage contextual %s embeddings use the auxiliary operation and keep missing-key refusal",
        async (inputType) => {
            deps.auxFetchJson.mockResolvedValue({
                ok: true,
                data: { data: [{ data: [{ embedding: [0.25, 0.75] }] }] },
                status: 200,
            });
            const provider = getContextProvider("voyageContext3")!;
            const invoke = () =>
                inputType === "document"
                    ? provider.embedDocumentGroups([["garden"]])
                    : provider.embedQueries(["garden"]);
            await invoke();
            expect(deps.auxFetchJson).toHaveBeenCalledExactlyOnceWith(
                "voyage-contextual-embeddings",
                "https://api.voyageai.com/v1/contextualizedembeddings",
                {
                    headers: { "Content-Type": "application/json" },
                    body: { inputs: [["garden"]], model: "voyage-context-3", input_type: inputType },
                },
            );
            expectCredentialFreeCalls();
            expect(deps.auxSecretSet).toHaveBeenCalledWith("voyageApiKey");

            vi.clearAllMocks();
            deps.auxSecretSet.mockReturnValue(false);
            await expect(invoke()).rejects.toThrow("Voyage Context 3 requires a Voyage API Key");
            expect(deps.auxFetchJson).not.toHaveBeenCalled();
            expect(deps.globalFetch).not.toHaveBeenCalled();
        },
    );
});

describe("document vector cache", () => {
    function processor(cache = new Map<string, memoryVector>()) {
        const engine = new HypaProcesser("MiniLM");
        let active = 0;
        let peak = 0;
        const getItem = vi.fn(async (key: string) => {
            peak = Math.max(peak, ++active);
            await Promise.resolve();
            active--;
            return cache.get(key) ?? null;
        });
        const setItem = vi.fn(async (key: string, value: memoryVector) => cache.set(key, value));
        engine.forage = {
            getItem,
            setItem,
            length: async () => cache.size,
            keys: async () => [...cache.keys()],
            removeItem: async (key: string) => cache.delete(key),
        } as unknown as LocalForage;
        const embed = vi.spyOn(engine, "embedDocuments").mockImplementation(async (texts) => texts.map(() => [1]));
        return { engine, getItem, setItem, embed, peak: () => peak };
    }

    it("admits each text once, batches reads and preserves the ordering of new and cached documents", async () => {
        const texts = Array.from({ length: 64 }, (_, i) => `line ${i}`);
        const cold = processor();
        await cold.engine.addText([...texts, ...texts]);
        expect.soft(cold.peak()).toBe(32);
        expect.soft(cold.getItem).toHaveBeenCalledTimes(texts.length);
        expect.soft(cold.setItem).toHaveBeenCalledTimes(texts.length);
        expect.soft(cold.embed.mock.calls[0][0]).toHaveLength(texts.length);
        expect(cold.engine.vectors.map((row) => row.content)).toEqual(texts);

        await cold.engine.addText(texts);
        expect(cold.getItem).toHaveBeenCalledTimes(texts.length);
        expect(cold.embed).toHaveBeenCalledOnce();

        const mixed = processor(new Map([["cached|MiniLM", { content: "cached", embedding: [2] }]]));
        mixed.engine.vectors.push({ content: "held", embedding: [3] });
        await mixed.engine.addText(["cached", "new", "held", "cached", "last"]);
        expect(mixed.embed).toHaveBeenCalledExactlyOnceWith(["new", "last"]);
        expect(mixed.engine.vectors.map((row) => row.content)).toEqual(["new", "last", "held", "cached"]);
    });

    it("bounds stored documents across models and retains both hits and misses from the current file", async () => {
        const cache = new Map<string, memoryVector>([["hit|MiniLM", { content: "hit", embedding: [1] }]]);
        for (let i = 0; i < 4095; i++) cache.set(`${i}|nomic`, { content: String(i), embedding: [1] });
        const { engine } = processor(cache);
        await engine.addText(["hit", "new"]);
        expect(cache.size).toBe(3584);
        const warm = processor(cache);
        await warm.engine.addText(["new", "hit"]);
        expect(warm.embed).not.toHaveBeenCalled();
        expect(warm.engine.vectors.map((row) => row.content)).toEqual(["new", "hit"]);
    });

    it("keeps a persistent custom HypaProcesser in the model space captured at construction", async () => {
        const cache = new Map<string, memoryVector>();
        const sentModels: string[] = [];
        deps.auxFetchJson.mockImplementation(
            async (_op, _url, init: { body: { model?: string; input: string | string[] } }) => {
                sentModels.push(init.body.model ?? "");
                const inputs = Array.isArray(init.body.input) ? init.body.input : [init.body.input];
                const vector = init.body.model === "model-a" ? [0.6, 0.8] : [1, 0, 0];
                return { ok: true, status: 200, data: { data: inputs.map(() => ({ embedding: vector })) } };
            },
        );
        installFlatDatabase({
            characters: [],
            hypaCustomSettings: { key: SENTINEL, url: CUSTOM_URL, model: "model-a" },
        });
        const processor = new HypaProcesser("custom");
        processor.forage = {
            length: async () => cache.size,
            keys: async () => [...cache.keys()],
            getItem: async (key: string) => cache.get(key) ?? null,
            setItem: async (key: string, value: memoryVector) => {
                cache.set(key, value);
                return value;
            },
            removeItem: async (key: string) => {
                cache.delete(key);
            },
        } as unknown as HypaProcesser["forage"];

        await processor.addText(["doc"]);
        // Change the live custom model setting after indexing; the existing processor must stay on model-a.
        settings.secrets.hypaCustomSettings = {
            ...settings.secrets.hypaCustomSettings,
            model: "model-b",
        };
        const scored = await processor.similaritySearchScored("query");

        expect(sentModels).toEqual(["model-a", "model-a"]);
        expect([...cache.keys()][0]).toContain("custom-model-a|endpoint-v2:");
        expect(scored).toHaveLength(1);
        expect(scored[0][0]).toBe("doc");
        expect(scored[0][1]).toBeCloseTo(1, 5);
    });
});
