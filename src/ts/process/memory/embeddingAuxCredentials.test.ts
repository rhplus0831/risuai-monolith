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

import { HypaProcesser, voyageEmbeds } from "./hypamemory";
import { getContextProvider } from "./contextualEmbedding";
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
