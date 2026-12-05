import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslatorPreset } from "../../../shared/translatorPresets.ts";
import { resolveDeepLXTarget } from "../../../shared/auxTargets.ts";
import type { AuxSecretPath } from "../storage/auxSecrets";

const deps = vi.hoisted(() => ({ auxFetchJson: vi.fn(), globalFetch: vi.fn(), auxSecretSet: vi.fn() }));
vi.mock("../network/auxFetch", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../network/auxFetch")>()),
    auxFetchJson: deps.auxFetchJson,
}));
vi.mock("../storage/auxSecrets", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../storage/auxSecrets")>()),
    auxSecretSet: deps.auxSecretSet,
}));
vi.mock("../globalApi.svelte", async () =>
    (await import("../tests/globalApiMock")).createGlobalApiMock({ globalFetch: deps.globalFetch }),
);
vi.mock("../alert", async () => (await import("../tests/alertMock")).createAlertMock());
vi.mock("../stores.svelte", async () => (await import("../tests/storesMock")).createStoresMock());
vi.mock("../process/request/request", async () =>
    (await import("../process/request/tests/requestMock")).createRequestMock(),
);
vi.mock("../plugins/plugins.svelte", async () =>
    (await import("../plugins/tests/pluginsMock")).createPluginLoaderMock(),
);

import { runTranslator } from "./translator";
import { installFlatDatabase } from "../storage/tests/installFlatDatabase";

/** An operation name of `AUX_OPS` (server/src/llm/auxOps.ts), kept local so the client type check stays out of server code. */
type AuxOpName = string;

const SENTINEL = "aux-secret-must-stay-on-server";
const DEEPLX_URL = "http://deeplx.test/custom/translate/";
const rows: {
    name: string;
    provider: "deepl" | "deeplX";
    freeApi: boolean;
    op: AuxOpName;
    secret: AuxSecretPath;
    url: string;
}[] = [
    {
        name: "DeepL paid",
        provider: "deepl",
        freeApi: false,
        op: "deepl-translate",
        secret: "deeplOptions.key",
        url: "https://api.deepl.com/v2/translate",
    },
    {
        name: "DeepL free",
        provider: "deepl",
        freeApi: true,
        op: "deepl-free-translate",
        secret: "deeplOptions.key",
        url: "https://api-free.deepl.com/v2/translate",
    },
    {
        name: "DeepLX",
        provider: "deeplX",
        freeApi: false,
        op: "deeplx-translate",
        secret: "deeplXOptions.token",
        url: resolveDeepLXTarget(DEEPLX_URL),
    },
];
beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("auxiliary translation credentials", () => {
    it.each(rows)("$name uses the keyed operation and preserves keyless translation transport", async (row) => {
        installFlatDatabase({
            characters: [],
            translatorType: row.provider,
            translator: "ko",
            translatorInputLanguage: "en",
            noWaitForTranslate: true,
            deeplOptions: { key: SENTINEL, freeApi: row.freeApi },
            deeplXOptions: { token: SENTINEL, url: DEEPLX_URL },
            translatorPresets: [createTranslatorPreset("Test", { id: "test" })],
            translatorPresetId: "test",
        });
        const body =
            row.provider === "deepl"
                ? { text: ["Hello"], target_lang: "KO" }
                : { text: "Hello", target_lang: "KO", source_lang: "EN" };
        const reply = {
            ok: true,
            status: 200,
            data: row.provider === "deepl" ? { translations: [{ text: "안녕하세요" }] } : { data: "안녕하세요" },
        };
        deps.auxFetchJson.mockResolvedValue(reply);
        deps.globalFetch.mockResolvedValue(reply);
        deps.auxSecretSet.mockReturnValue(true);
        expect(await runTranslator("Hello", true, "en", "ko")).toBe("안녕하세요");
        expect(deps.auxFetchJson).toHaveBeenCalledExactlyOnceWith(
            row.op,
            row.url,
            expect.objectContaining({ method: "POST", body, headers: { "Content-Type": "application/json" } }),
        );
        expect(JSON.stringify(deps.auxFetchJson.mock.calls)).not.toContain(SENTINEL);
        expect(deps.globalFetch).not.toHaveBeenCalled();
        expect(deps.auxSecretSet).toHaveBeenCalledWith(row.secret);

        vi.clearAllMocks();
        // Plaintext is deliberately still present; the status helper alone selects the branch.
        deps.auxSecretSet.mockReturnValue(false);
        expect(await runTranslator("Hello", true, "en", "ko")).toBe("안녕하세요");
        expect(deps.auxFetchJson).not.toHaveBeenCalled();
        expect(deps.globalFetch).toHaveBeenCalledExactlyOnceWith(
            row.url,
            expect.objectContaining({ body, headers: { "Content-Type": "application/json" } }),
        );
        if (row.provider === "deeplX")
            expect(deps.globalFetch.mock.calls[0][1]).toMatchObject({ plainFetchForce: true, method: "POST" });
        expect(JSON.stringify(deps.globalFetch.mock.calls)).not.toContain(SENTINEL);
        expect(deps.auxSecretSet).toHaveBeenCalledWith(row.secret);
    });
});

it("translates with DeepL while an auxiliary plugin is withheld without calling requestChatData", async () => {
    const { pluginFixture } = await import("../plugins/tests/pluginsMock");
    const { auxRequestRefusal, setPluginOffHere } = await import("../plugins/devicePlugins");
    const { requestChatData } = await import("../process/request/request");
    installFlatDatabase({
        characters: [],
        translatorType: "deepl",
        translator: "ko",
        translatorInputLanguage: "en",
        noWaitForTranslate: true,
        deeplOptions: { freeApi: false },
        translatorPresets: [createTranslatorPreset("Test", { id: "test" })],
        translatorPresetId: "test",
        plugins: [pluginFixture("notes", { displayName: "Reading Notes", neededForAuxRequests: true })],
    });
    await setPluginOffHere("notes", true);
    try {
        expect(auxRequestRefusal()).toContain("Reading Notes");
        deps.auxSecretSet.mockReturnValue(true);
        deps.auxFetchJson.mockResolvedValue({
            ok: true,
            status: 200,
            data: { translations: [{ text: "문이 열린다." }] },
        });
        expect(await runTranslator("The door opens.", true, "en", "ko")).toBe("문이 열린다.");
        expect(deps.auxFetchJson).toHaveBeenCalledExactlyOnceWith(
            "deepl-translate",
            "https://api.deepl.com/v2/translate",
            expect.objectContaining({ body: { text: ["The door opens."], target_lang: "KO" } }),
        );
        expect(requestChatData).not.toHaveBeenCalled();
    } finally {
        await setPluginOffHere("notes", false);
    }
});
