import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
    auxFetch: vi.fn(),
    globalFetch: vi.fn(),
    auxSecretSet: vi.fn(),
    alertInput: vi.fn(),
}));
vi.mock("../../network/auxFetch", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../network/auxFetch")>()),
    auxFetch: deps.auxFetch,
}));
vi.mock("../../storage/auxSecrets", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../storage/auxSecrets")>()),
    auxSecretSet: deps.auxSecretSet,
}));
vi.mock("../../globalApi.svelte", async () =>
    (await import("../../tests/globalApiMock")).createGlobalApiMock({ globalFetch: deps.globalFetch }),
);
vi.mock("../../alert", async () =>
    (await import("../../tests/alertMock")).createAlertMock({ alertInput: deps.alertInput }),
);
vi.mock("../../stores.svelte", async () => (await import("../../tests/storesMock")).createStoresMock());
vi.mock("../request/request", async () => (await import("../request/tests/requestMock")).createRequestMock());

import { GoogleSearchClient } from "./googlesearchclient";
import { installFlatDatabase } from "../../storage/tests/installFlatDatabase";

const SENTINEL = "aux-secret-must-stay-on-server";
beforeEach(() => {
    vi.clearAllMocks();
    installFlatDatabase({
        characters: [],
        googleSearchCredentials: { apiKey: SENTINEL, searchEngineId: "engine-test" },
    });
    deps.auxFetch.mockImplementation(async () => Response.json({ items: [] }));
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe("Google search auxiliary credentials", () => {
    it.each(["google_search", "google_search_images"])(
        "%s sends the keyed operation without a key query parameter and keeps missing-key refusal",
        async (tool) => {
            const client = new GoogleSearchClient();
            deps.auxSecretSet.mockReturnValue(true);
            await client.callTool(tool, { query: " quiet garden " });
            expect(deps.auxFetch).toHaveBeenCalledTimes(1);
            const [op, url, init] = deps.auxFetch.mock.calls[0];
            expect(op).toBe("google-search");
            const target = new URL(url);
            expect(target.origin + target.pathname).toBe("https://customsearch.googleapis.com/customsearch/v1");
            expect(Object.fromEntries(target.searchParams)).toEqual({
                cx: "engine-test",
                q: "quiet garden",
                num: "10",
                start: "1",
                safe: "active",
                ...(tool === "google_search_images" ? { searchType: "image" } : {}),
            });
            expect(target.searchParams.has("key")).toBe(false);
            expect(init).toMatchObject({ method: "GET", headers: { Accept: "application/json" } });
            expect(JSON.stringify(deps.auxFetch.mock.calls)).not.toContain(SENTINEL);
            expect(deps.globalFetch).not.toHaveBeenCalled();
            expect(deps.auxSecretSet).toHaveBeenCalledWith("googleSearchCredentials.apiKey");

            vi.clearAllMocks();
            deps.auxSecretSet.mockReturnValue(false);
            expect(await client.callTool(tool, { query: "garden" })).toEqual([
                { type: "text", text: "Google Custom Search API key and Search Engine ID must be configured." },
            ]);
            expect(deps.auxFetch).not.toHaveBeenCalled();
            expect(deps.globalFetch).not.toHaveBeenCalled();
        },
    );
});

it("queues the first-use Google Search key while keeping the engine id readable", async () => {
    const { settings } = await import("../../storage/settingsViews.svelte");
    const { llmSecretState } = await import("../../storage/llmSecrets.svelte");
    llmSecretState.queue.splice(0);
    settings.secrets.googleSearchCredentials = { apiKey: "", searchEngineId: "" };
    deps.auxSecretSet.mockReturnValue(false);
    deps.alertInput.mockResolvedValueOnce("  prompted-key-SENTINEL  ").mockResolvedValueOnce("  prompted-engine  ");
    try {
        await new GoogleSearchClient().checkHandshake();
        expect(deps.alertInput).toHaveBeenCalledTimes(2);
        expect(settings.secrets.googleSearchCredentials).toEqual({ apiKey: "", searchEngineId: "prompted-engine" });
        expect(llmSecretState.queue.map(({ resourceKind, request }) => ({ resourceKind, request }))).toEqual([
            {
                resourceKind: "secrets",
                request: {
                    kind: "put",
                    path: { kind: "nested", field: "googleSearchCredentials" },
                    value: "prompted-key-SENTINEL",
                },
            },
        ]);
    } finally {
        llmSecretState.queue.splice(0);
    }
});
