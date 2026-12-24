// @vitest-environment node
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { LLMFormat } from "../../../shared/llm.ts";
import type { RisuPlugin } from "../../../shared/plugins.ts";
import { RESOURCE_KIND } from "../../../shared/resources.ts";
import { COLLECTION_KIND, SECTION_KIND } from "../../../shared/sections.ts";
import { decodeUpstreamSave, encodeUpstreamDatabase } from "../data/upstream/risuSave.ts";
import {
    characterNamed,
    converted,
    createUpstreamExportHarness,
    excluded,
    exportOf,
    KEYS,
    LIMIT,
    type Root,
    type Writer,
} from "./upstreamExportHarness.ts";

const { snapshotOf } = createUpstreamExportHarness();

/** The keys an `includeSecrets` export places somewhere upstream reads. */
const PLACED_WITH_SECRETS = [
    KEYS.rootOpenAI,
    KEYS.rootClaude,
    KEYS.rootGoogle,
    KEYS.rootVertexKey,
    KEYS.rootVertexToken,
    KEYS.deepseek,
    KEYS.proxy,
    KEYS.custom,
    KEYS.nai,
    KEYS.deepl,
    KEYS.tts,
    KEYS.mcpRefresh,
    KEYS.mcpSecret,
];

/** The gzip payload of an encoded database as text: what a byte search of the archive can see. */
const payloadText = (bytes: Uint8Array) => Buffer.from(gunzipSync(bytes.subarray(11))).toString("latin1");

describe("buildUpstreamDatabase: credentials", () => {
    it("keeps only the server of a persona's embedded MCP endpoint in a keys-off export", async () => {
        const snapshot = await snapshotOf((w) => {
            w.put(COLLECTION_KIND.personas, "main", [
                {
                    id: "u1",
                    name: "Uma",
                    embeddedModule: {
                        id: "em",
                        name: "Embedded",
                        mcp: { url: "https://DUMMY_USER:DUMMY_PASSWORD@mcp.example/tool?token=DUMMY_TOKEN&mode=chat" },
                    },
                },
            ]);
        });
        expect(exportOf(snapshot).db.personas).toMatchObject([
            {
                embeddedModule: { mcp: { url: "https://mcp.example" } },
            },
        ]);
    });

    it("omits header overrides and shortens the custom API address in a keys-off export", async () => {
        const url = "https://alice:password@proxy.example/v1?session_id=private&mode=chat";
        const additionalParams = [
            ["Header::X-Private", "private"],
            ["temperature", "0.5"],
        ];
        const snapshot = await snapshotOf((w) => {
            w.put(SECTION_KIND.providers, "main", { additionalParams });
            w.put(COLLECTION_KIND.modelProfiles, "main", [
                { id: "proxy", name: "Proxy", modelId: "reverse_proxy", forceReplaceUrl: url },
            ]);
            w.put(COLLECTION_KIND.modelPresets, "main", [
                { id: "mpA", name: "Proxy", mainSlot: { profileId: "proxy" }, subSlot: { profileId: "proxy" } },
            ]);
        });
        const shortened = "https://proxy.example/v1";
        const { db, report } = exportOf(snapshot);
        expect.soft(db.additionalParams).toEqual([["temperature", "0.5"]]);
        expect.soft(db.forceReplaceUrl).toBe(shortened);
        expect.soft(db.botPresets).toMatchObject([{ forceReplaceUrl: shortened }]);
        // One address, though the root and each preset hold it.
        expect.soft(converted(report, "addresses-shortened")).toEqual({
            code: "addresses-shortened",
            count: 1,
            examples: [shortened],
        });

        const withKeys = exportOf(snapshot, { includeSecrets: true }).db;
        expect(withKeys.additionalParams).toEqual(additionalParams);
        expect(withKeys.forceReplaceUrl).toBe(url);
        expect(withKeys.botPresets).toMatchObject([{ forceReplaceUrl: url }]);
    });

    it("shortens addresses that can hold a key under any name in a keys-off export and reports them", async () => {
        const MARKER = "ADDRESS-KEY-MARKER";
        const server = `https://mcp.example/s/${MARKER}/mcp?tavilyApiKey=${MARKER}`;
        const identifiers = [
            server,
            `stdio:${JSON.stringify({ url: `https://wrapped.example/${MARKER}`, headers: { "X-Key": MARKER } })}`,
            `stdio:${JSON.stringify({ command: "tool", args: ["--key", MARKER] })}`,
            "internal:risuai",
            "https://plain.example",
        ];
        const modules = identifiers.map((url, index) => ({
            id: `m${index}`,
            name: "Tool",
            description: "",
            mcp: { url },
        }));
        const customUrl = `https://custom.example/v1/chat?subscription-key=${MARKER}#${MARKER}`;
        const refresh = { url: server, tokenUrl: `https://login.example/token?tenant=${MARKER}`, clientId: "client" };
        const snapshot = await snapshotOf((w) => {
            w.put(RESOURCE_KIND.modules, "main", modules);
            w.put(COLLECTION_KIND.authRefreshes, "main", [refresh]);
            w.put(COLLECTION_KIND.customModels, "main", [
                { id: "xcustom:::m1", internalId: "m1", name: "Custom M1", url: customUrl, params: "" },
            ]);
        });
        const { db, report } = exportOf(snapshot);
        expect(JSON.stringify(db)).not.toContain(MARKER);
        expect(JSON.stringify(report)).not.toContain(MARKER);
        expect((db.modules as Root[]).map((module) => (module.mcp as Root).url)).toEqual([
            "https://mcp.example",
            'stdio:{"url":"https://wrapped.example"}',
            "stdio:{}",
            "internal:risuai",
            "https://plain.example",
        ]);
        // The sign-in entry still belongs to its server, which it names by the same address.
        expect(db.authRefreshes).toEqual([
            { url: "https://mcp.example", tokenUrl: "https://login.example/token", clientId: "client" },
        ]);
        expect(db.customModels).toMatchObject([{ url: "https://custom.example/v1/chat" }]);
        expect(converted(report, "addresses-shortened")).toMatchObject({
            count: 5,
            examples: expect.arrayContaining(["https://mcp.example", "https://custom.example/v1/chat"]),
        });

        const withKeys = exportOf(snapshot, { includeSecrets: true });
        expect(withKeys.db.modules).toMatchObject(modules);
        expect(withKeys.db.authRefreshes).toEqual([refresh]);
        expect(withKeys.db.customModels).toMatchObject([{ url: customUrl }]);
        expect(converted(withKeys.report, "addresses-shortened")).toBeUndefined();
    });

    it("shortens the address in the description of an MCP module in a keys-off export", async () => {
        const MARKER = "DESCRIPTION-KEY-MARKER";
        const url = `https://mcp.example/mcp?api_key=${MARKER}`;
        const described = (id: string, description: string) => ({ id, name: "Tool", description, mcp: { url } });
        const modules = [
            described("imported", `MCP from ${url}`),
            described("edited", `My tools, reached at ${url} from home`),
            // Loaded from an older backup, which masked the address only in its own field.
            { ...described("restored", `MCP from ${url}`), mcp: { url: "https://mcp.example/mcp?api_key=[redacted]" } },
            { id: "plain", name: "Plain", description: "See https://docs.example/page?tab=2" },
        ];
        const snapshot = await snapshotOf((w) => {
            w.put(RESOURCE_KIND.modules, "main", modules);
            w.put(COLLECTION_KIND.personas, "main", [
                { id: "u1", name: "Uma", embeddedModule: described("embedded", `MCP from ${url}`) },
            ]);
        });
        const { db } = exportOf(snapshot);
        expect(JSON.stringify(db)).not.toContain(MARKER);
        expect((db.modules as Root[]).map((module) => module.description)).toEqual([
            "MCP from https://mcp.example",
            "My tools, reached at https://mcp.example from home",
            "MCP from https://mcp.example",
            "See https://docs.example/page?tab=2",
        ]);
        expect(db.personas).toMatchObject([{ embeddedModule: { description: "MCP from https://mcp.example" } }]);

        const withKeys = exportOf(snapshot, { includeSecrets: true }).db;
        expect(withKeys.modules).toMatchObject(modules);
    });

    it("omits download keys in fal and WaveSpeed LoRA links from a keys-off export", async () => {
        const MARKER = "LORA-KEY-MARKER";
        const link = `https://alice:${MARKER}@files.example/lora.safetensors?token=${MARKER}`;
        const loras = [
            { path: link, scale: 1 },
            { path: "owner/model-name", scale: 0.5 },
        ];
        const snapshot = await snapshotOf((w) => {
            w.put(SECTION_KIND.memoryTranslateMedia, "main", { falLora: link });
            w.put(SECTION_KIND.secrets, "main", { wavespeedImage: { key: "", model: "m", loras } });
        });
        const { db } = exportOf(snapshot);
        expect(JSON.stringify(db)).not.toContain(MARKER);
        expect(db.falLora).toMatch(/^https:\/\/files\.example\/lora\.safetensors/);
        expect((db.wavespeedImage as Root).loras).toEqual([{ path: db.falLora, scale: 1 }, loras[1]]);

        // A model id is no address.
        const id = "civitai:618692@691639";
        const named = await snapshotOf((w) => w.put(SECTION_KIND.memoryTranslateMedia, "main", { falLora: id }));
        expect(exportOf(named).db.falLora).toBe(id);

        const withKeys = exportOf(snapshot, { includeSecrets: true }).db;
        expect(withKeys.falLora).toBe(link);
        expect((withKeys.wavespeedImage as Root).loras).toEqual(loras);
    });

    it("without includeSecrets leaves no key in the decoded object or the archive payload and reports them", async () => {
        const snapshot = await snapshotOf();
        const { db, report } = exportOf(snapshot);
        const bytes = encodeUpstreamDatabase(db);
        const decodedText = JSON.stringify(decodeUpstreamSave(bytes, LIMIT).database);
        const raw = Buffer.from(bytes).toString("latin1");
        const payload = payloadText(bytes);
        for (const key of Object.values(KEYS)) {
            expect(decodedText, key).not.toContain(key);
            expect(payload, key).not.toContain(key);
            expect(raw, key).not.toContain(key);
        }
        expect(db.openAIKey).toBe("");
        expect(db.proxyKey).toBe("");
        expect((db.google as Root).accessToken).toBe("");
        expect((db.google as Root).projectId).toBe("root-project");
        expect(db.OaiCompAPIKeys).toEqual({});
        expect(db.vertexAccessToken).toBe("");
        expect(db.vertexAccessTokenExpires).toBe(0);
        for (const preset of db.botPresets as Root[]) {
            expect(preset.openAIKey).toBe("");
            expect(preset.proxyKey).toBe("");
        }
        expect((db.customModels as Root[])[0].key).toBe("");
        expect(db.NAIApiKey).toBe("");
        expect(db.deeplOptions as Root).toEqual({ key: "", upgradedAPI: true });
        expect(characterNamed(db, "Alice").oaiTTSConfig).toEqual({ apiKey: "", model: "tts-1", voice: "alloy" });
        expect(db.authRefreshes).toEqual([
            { url: "https://mcp.example", tokenUrl: "https://mcp.example/token", clientId: "client-1" },
        ]);
        const omitted = excluded(report, "api-keys")!;
        expect(omitted.examples).toHaveLength(5);
        // Ten stored fields plus Alice's speech key, counted as `oaiTTSConfig.apiKey` though it is a named key.
        expect(omitted.count).toBe(11);
        expect(excluded(report, "named-keys")).toBeUndefined();
        expect(converted(report, "named-key-to-field")).toBeUndefined();
    });

    it("strips custom-model header parameters from a keys-off export and preserves other lines", async () => {
        const safeLines = ["temperature=0.5", "", "max_tokens=100"];
        const params = ["header::Authorization=fixture-value", ...safeLines, "HeAdEr::X-Custom=fixture-token"].join(
            "\n",
        );
        const snapshot = await snapshotOf((w) => {
            w.put(COLLECTION_KIND.customModels, "main", [
                { id: "xcustom:::m1", internalId: "m1", name: "Custom M1", url: "https://custom.example/v1", params },
            ]);
        });
        expect(exportOf(snapshot, { includeSecrets: false }).db.customModels).toMatchObject([
            { name: "Custom M1", params: safeLines.join("\n") },
        ]);
        expect(exportOf(snapshot, { includeSecrets: true }).db.customModels).toMatchObject([{ params }]);
    });

    it("blanks text typed into plugin settings in a keys-off export and names the plugins", async () => {
        const MARKER = "PLUGIN-SETTING-MARKER";
        const blank = { script: "", version: "3.0" as const, customLink: [], argMeta: {} };
        const plugins = [
            {
                ...blank,
                name: "Translator",
                arguments: {
                    api_key: "string",
                    endpoint: "string",
                    level: "int",
                    cache: "int",
                    mode: ["fast", "exact"],
                    tone: "string",
                },
                argMeta: { cache: { checkbox: "1" }, tone: { radio: "Plain|plain,Formal|formal" } },
                realArg: {
                    api_key: MARKER,
                    endpoint: `https://api.example/v1?k=${MARKER}`,
                    level: 2,
                    cache: "1",
                    mode: "exact",
                    tone: "formal",
                    undeclared: MARKER,
                },
            },
            { ...blank, name: "Counter", arguments: { level: "int" }, realArg: { level: 7 } },
        ] satisfies RisuPlugin[];
        const snapshot = await snapshotOf((w) => w.put(RESOURCE_KIND.plugins, "main", plugins));

        const { db, report } = exportOf(snapshot);
        expect(JSON.stringify(db)).not.toContain(MARKER);
        // Numbers and picked values are no key: a list option, a checkbox, a radio button.
        expect(db.plugins).toEqual([
            {
                ...plugins[0],
                realArg: {
                    api_key: "",
                    endpoint: "",
                    level: 2,
                    cache: "1",
                    mode: "exact",
                    tone: "formal",
                    undeclared: "",
                },
            },
            plugins[1],
        ]);
        expect(excluded(report, "plugin-settings")).toEqual({
            code: "plugin-settings",
            count: 1,
            examples: ["Translator"],
        });

        const withKeys = exportOf(snapshot, { includeSecrets: true });
        expect(withKeys.db.plugins).toEqual(plugins);
        expect(excluded(withKeys.report, "plugin-settings")).toBeUndefined();
    });

    it("reports that a keys-off export still holds data saved by plugins", async () => {
        const saved = await snapshotOf((w) => w.put(RESOURCE_KIND.pluginStorage, "main", { translator: "saved" }));
        const { db, report } = exportOf(saved);
        expect(db.pluginCustomStorage).toEqual({ translator: "saved" });
        expect(report.pluginDataKept).toBe(true);
        expect(exportOf(saved, { includeSecrets: true }).report.pluginDataKept).toBeUndefined();

        // Device storage is left out of the file, so nothing a plugin saved is in it.
        const device = await snapshotOf((w) =>
            w.put(RESOURCE_KIND.pluginStorage, "main", { _pluginStorage: { a: 1 } }),
        );
        expect(exportOf(device).report.pluginDataKept).toBeUndefined();
    });

    it("with includeSecrets places the stored keys where upstream reads them (positive control)", async () => {
        const snapshot = await snapshotOf();
        const { db, report } = exportOf(snapshot, { includeSecrets: true });
        const bytes = encodeUpstreamDatabase(db);
        const decodedText = JSON.stringify(decodeUpstreamSave(bytes, LIMIT).database);
        const payload = payloadText(bytes);
        for (const key of PLACED_WITH_SECRETS) {
            expect(decodedText, key).toContain(key);
            expect(payload, key).toContain(key);
        }
        // Upstream has no place for a named key no chosen slot binds, nor for a value without metadata.
        for (const key of [KEYS.openaiB, KEYS.orphan]) {
            expect(decodedText, key).not.toContain(key);
        }
        expect(db.openAIKey).toBe(KEYS.rootOpenAI);
        expect(db.claudeAPIKey).toBe(KEYS.rootClaude);
        expect(db.google).toEqual({ accessToken: KEYS.rootGoogle, projectId: "root-project" });
        expect(db.OaiCompAPIKeys).toEqual({ deepseek: KEYS.deepseek });
        // The sub slot's reverse proxy key: upstream reads the same root proxyKey for any proxy request.
        expect(db.proxyKey).toBe(KEYS.proxy);
        for (const preset of db.botPresets as Root[]) {
            expect(preset.openAIKey).toBe(KEYS.rootOpenAI);
            expect(preset.proxyKey).toBe(KEYS.proxy);
        }
        expect((db.customModels as Root[])[0]).toMatchObject({ id: "xcustom:::m1", key: KEYS.custom });
        expect(db.NAIApiKey).toBe(KEYS.nai);
        // Alice's bound speech key goes back to the inline field upstream reads; the binding itself is not exported.
        expect(characterNamed(db, "Alice").oaiTTSConfig).toEqual({ apiKey: KEYS.tts, model: "tts-1", voice: "alloy" });
        expect((db.authRefreshes as Root[])[0]).toMatchObject({
            refreshToken: KEYS.mcpRefresh,
            clientSecret: KEYS.mcpSecret,
        });
        expect(excluded(report, "api-keys")).toBeUndefined();
        // Proxy and custom-model keys are the import's inverse, not conversions; B and the orphan are left out.
        expect(converted(report, "named-key-to-field")).toBeUndefined();
        // The speech key Alice binds counts as used, so it is not also reported as a left-out named key.
        expect(excluded(report, "named-keys")).toEqual({
            code: "named-keys",
            count: 2,
            examples: ["B key", "credOrphan"],
        });
    });

    it("writes a chosen slot's named key into the upstream field its model reads", async () => {
        const { db, report } = exportOf(await snapshotOf(), { includeSecrets: true, modelPresetId: "mpB" });
        expect(db.openAIKey).toBe(KEYS.openaiB);
        for (const preset of db.botPresets as Root[]) {
            expect(preset.openAIKey).toBe(KEYS.openaiB);
            expect(preset.proxyKey).toBe("");
        }
        expect(db.proxyKey).toBe("");
        // The custom model's key is the definition's own, whichever preset uses it.
        expect((db.customModels as Root[])[0].key).toBe(KEYS.custom);
        expect(converted(report, "named-key-to-field")).toMatchObject({ count: 1, examples: ["B key"] });
        expect(excluded(report, "named-keys")).toMatchObject({ count: 2, examples: ["Proxy key", "credOrphan"] });
    });

    it("lets a default-backed main slot keep the root key against a sub slot's named key", async () => {
        const { db, report } = exportOf(await snapshotOf(), { includeSecrets: true, modelPresetId: "mpC" });
        expect(db.openAIKey).toBe(KEYS.rootOpenAI);
        expect((db.botPresets as Root[])[0].openAIKey).toBe(KEYS.rootOpenAI);
        expect(converted(report, "named-key-to-field")).toBeUndefined();
        expect(excluded(report, "named-keys")!.examples).toEqual(expect.arrayContaining(["B key", "Proxy key"]));
    });

    /**
     * A sub model on a Custom API (`new.example`) with a named key, beside the given main profile. RisuAI has one
     * Custom API address, request model, format and key for every model.
     */
    const customApiSub = (main: Root, sub: Root = {}) =>
        snapshotOf((w) => {
            w.put(SECTION_KIND.llmSecrets, "main", { credentials: { cred: { key: KEYS.proxy } } });
            w.put(COLLECTION_KIND.credentials, "main", [{ id: "cred", name: "Proxy key", type: "custom" }]);
            w.put(COLLECTION_KIND.modelProfiles, "main", [
                { id: "main", name: "Main", ...main },
                {
                    id: "sub",
                    name: "Sub",
                    modelId: "reverse_proxy",
                    credentialId: "cred",
                    forceReplaceUrl: "https://new.example/v1",
                    customProxyRequestModel: "new-model",
                    customAPIFormat: LLMFormat.Anthropic,
                    ...sub,
                },
            ]);
            w.put(COLLECTION_KIND.modelPresets, "main", [
                { id: "mpA", name: "A", mainSlot: { profileId: "main" }, subSlot: { profileId: "sub" }, auxSlots: {} },
            ]);
        });
    /** What RisuAI reads for a Custom API request: the root, and each preset once it is selected. */
    const customApiOf = (db: Root) => {
        const fields = ["proxyKey", "forceReplaceUrl", "customProxyRequestModel", "customAPIFormat"];
        const read = (record: Root) => Object.fromEntries(fields.map((field) => [field, record[field]]));
        for (const preset of db.botPresets as Root[]) expect(read(preset)).toEqual(read(db));
        return read(db);
    };
    const oldAddress = {
        forceReplaceUrl: "https://old.example/v1",
        customProxyRequestModel: "old-model",
        customAPIFormat: LLMFormat.OpenAICompatible,
    };
    const newAddress = {
        forceReplaceUrl: "https://new.example/v1",
        customProxyRequestModel: "new-model",
        customAPIFormat: LLMFormat.Anthropic,
    };

    it("exports a sub model's Custom API key with its own address, not with an old one of the main model", async () => {
        const snapshot = await customApiSub({ modelId: "gpt4o", ...oldAddress });
        const { db, report } = exportOf(snapshot, { includeSecrets: true });
        expect(customApiOf(db)).toEqual({ proxyKey: KEYS.proxy, ...newAddress });
        expect(db.aiModel).toBe("gpt4o");
        expect(excluded(report, "named-keys")).toBeUndefined();
        // The address and its options reached the file, so the sub model lost nothing.
        expect(excluded(report, "slot-options-flattened")).toBeUndefined();
        // Without the key, too: a request would still take the prompt to the old address.
        expect(customApiOf(exportOf(snapshot).db)).toEqual({ proxyKey: "", ...newAddress });
        const unbound = exportOf(await customApiSub({ modelId: "gpt4o", ...oldAddress }, { credentialId: undefined }), {
            includeSecrets: true,
        });
        expect(customApiOf(unbound.db)).toEqual({ proxyKey: "", ...newAddress });
    });

    it("leaves out a sub model's Custom API key when the main model uses another Custom API", async () => {
        const main = { modelId: "reverse_proxy", credentialId: "gone", ...oldAddress };
        const { db, report } = exportOf(await customApiSub(main), { includeSecrets: true });
        expect(customApiOf(db)).toEqual({ proxyKey: "", ...oldAddress });
        expect(JSON.stringify(db)).not.toContain(KEYS.proxy);
        expect(excluded(report, "named-keys")).toMatchObject({ count: 1, examples: ["Proxy key"] });

        // The same server for both models takes the key.
        const shared = { ...main, forceReplaceUrl: newAddress.forceReplaceUrl };
        const same = exportOf(await customApiSub(shared), { includeSecrets: true });
        expect(customApiOf(same.db)).toEqual({
            proxyKey: KEYS.proxy,
            ...oldAddress,
            forceReplaceUrl: newAddress.forceReplaceUrl,
        });
        expect(excluded(same.report, "named-keys")).toBeUndefined();
    });

    it("reports a custom-model key whose definition is gone and a key without metadata", async () => {
        const { db, report } = exportOf(
            await snapshotOf((w) => {
                w.put(SECTION_KIND.llmSecrets, "main", {
                    credentials: { credDangling: { key: "dangling-KEY-1" }, credOrphan: { key: "orphan-KEY-2" } },
                });
                w.put(COLLECTION_KIND.credentials, "main", [{ id: "credDangling", name: "Dangling", type: "custom" }]);
                w.put(COLLECTION_KIND.modelProfiles, "main", [
                    { id: "pMain", name: "Main", modelId: "gpt4o" },
                    { id: "pDangling", name: "Dangling", modelId: "xcustom:::nope", credentialId: "credDangling" },
                ]);
                w.put(COLLECTION_KIND.modelPresets, "main", [
                    {
                        id: "mp",
                        name: "MP",
                        mainSlot: { profileId: "pMain" },
                        subSlot: { profileId: "pDangling" },
                        auxSlots: {},
                    },
                ]);
            }),
            { includeSecrets: true, modelPresetId: "mp" },
        );
        expect(db.customModels).toEqual([]);
        expect(JSON.stringify(db)).not.toContain("dangling-KEY-1");
        expect(JSON.stringify(db)).not.toContain("orphan-KEY-2");
        expect(excluded(report, "named-keys")).toMatchObject({ count: 2, examples: ["Dangling", "credOrphan"] });
    });

    it("places a Vertex binding with its project and clears the cached token; skips one without an email", async () => {
        const seedVertex = (email: string | undefined) => (w: Writer) => {
            w.put(SECTION_KIND.llmSecrets, "main", {
                vertexPrivateKey: KEYS.rootVertexKey,
                vertexClientEmail: "root@example.iam",
                vertexAccessToken: KEYS.rootVertexToken,
                vertexAccessTokenExpires: 9_000_000_000_000,
                google: { accessToken: "", projectId: "root-project" },
                credentials: { credV: { key: "pem-vertex-NAMED-B" } },
            });
            w.put(COLLECTION_KIND.credentials, "main", [
                {
                    id: "credV",
                    name: "Vertex B",
                    type: "vertex",
                    ...(email ? { clientEmail: email } : {}),
                    projectId: "proj-b",
                },
            ]);
            w.put(COLLECTION_KIND.modelProfiles, "main", [
                { id: "pV", name: "Vertex", modelId: "gemini-3.5-flash-vertex", credentialId: "credV" },
            ]);
            w.put(COLLECTION_KIND.modelPresets, "main", [
                { id: "mp", name: "MP", mainSlot: { profileId: "pV" }, subSlot: { profileId: "pV" }, auxSlots: {} },
            ]);
        };
        const placed = exportOf(await snapshotOf(seedVertex("svc@proj-b.iam")), {
            includeSecrets: true,
            modelPresetId: "mp",
        });
        expect(placed.db.vertexPrivateKey).toBe("pem-vertex-NAMED-B");
        expect(placed.db.vertexClientEmail).toBe("svc@proj-b.iam");
        expect((placed.db.google as Root).projectId).toBe("proj-b");
        expect(placed.db.vertexAccessToken).toBe("");
        expect(placed.db.vertexAccessTokenExpires).toBe(0);
        expect(converted(placed.report, "named-key-to-field")).toMatchObject({ count: 1, examples: ["Vertex B"] });
        expect(excluded(placed.report, "named-keys")).toBeUndefined();

        const skipped = exportOf(await snapshotOf(seedVertex(undefined)), {
            includeSecrets: true,
            modelPresetId: "mp",
        });
        expect(skipped.db.vertexPrivateKey).toBe(KEYS.rootVertexKey);
        expect(skipped.db.vertexClientEmail).toBe("root@example.iam");
        expect((skipped.db.google as Root).projectId).toBe("root-project");
        expect(skipped.db.vertexAccessToken).toBe(KEYS.rootVertexToken);
        expect(excluded(skipped.report, "named-keys")).toMatchObject({ count: 1, examples: ["Vertex B"] });

        const withoutSecrets = exportOf(await snapshotOf(seedVertex("svc@proj-b.iam")), { modelPresetId: "mp" });
        expect(withoutSecrets.db.vertexPrivateKey).toBe("");
        expect(withoutSecrets.db.vertexAccessToken).toBe("");
        expect(withoutSecrets.db.vertexAccessTokenExpires).toBe(0);
    });

    it("places a keyIdentifier model's named key into OaiCompAPIKeys", async () => {
        const { db } = exportOf(
            await snapshotOf((w) => {
                w.put(SECTION_KIND.llmSecrets, "main", {
                    OaiCompAPIKeys: { deepseek: "ds-ROOT" },
                    credentials: { credDs: { key: "ds-NAMED" } },
                });
                w.put(COLLECTION_KIND.credentials, "main", [{ id: "credDs", name: "DeepSeek", type: "custom" }]);
                w.put(COLLECTION_KIND.modelProfiles, "main", [
                    { id: "pDs", name: "DS", modelId: "deepseek-v4-flash", credentialId: "credDs" },
                ]);
                w.put(COLLECTION_KIND.modelPresets, "main", [
                    {
                        id: "mp",
                        name: "MP",
                        mainSlot: { profileId: "pDs" },
                        subSlot: { profileId: "pDs" },
                        auxSlots: {},
                    },
                ]);
            }),
            { includeSecrets: true, modelPresetId: "mp" },
        );
        expect(db.OaiCompAPIKeys).toEqual({ deepseek: "ds-NAMED" });
    });
});
