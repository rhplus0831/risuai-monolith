import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RisuPlugin } from "src/ts/plugins/plugins.svelte";

const mocks = vi.hoisted(() => ({
    callSignal: undefined as AbortSignal | undefined,
    grant: true,
    permissionCalls: [] as Array<{ key: string; reconfirm?: unknown }>,
    hypaInstances: [] as Array<{
        args: unknown[];
        vectors: Array<{ content: string; embedding: number[] }>;
        addText: ReturnType<typeof vi.fn>;
        similaritySearchScored: ReturnType<typeof vi.fn>;
    }>,
    nextAddText: null as
        | null
        | ((texts: string[], instance: { vectors: Array<{ content: string; embedding: number[] }> }) => Promise<void>),
}));

vi.mock("./factory", () => ({
    hostCallSignal: () => mocks.callSignal,
    SandboxHost: class {},
}));

vi.mock("./permissionStore", async () =>
    (await import("./tests/permissionStoreMock")).createPermissionStoreMock({
        hasPermissionGrant: (key: string) => {
            mocks.permissionCalls.push({ key });
            return mocks.grant;
        },
        getLastGrantTime: () => Date.now(),
        recordPermissionGrants: vi.fn(async () => undefined),
    }),
);

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: vi.fn(async () => mocks.grant),
    }),
);

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

vi.mock("src/ts/process/memory/hypamemory", () => ({
    HypaProcesser: class {
        vectors: Array<{ content: string; embedding: number[] }> = [];
        addText = vi.fn(async (texts: string[]) => {
            if (mocks.nextAddText) {
                await mocks.nextAddText(texts, this);
                return;
            }
            for (const text of texts) {
                this.vectors.push({ content: text, embedding: [1] });
            }
        });
        similaritySearchScored = vi.fn(async (query: string): Promise<[string, number][]> =>
            this.vectors.map((vector, index) => [`${query}:${vector.content}`, 1 - index * 0.1]),
        );
        constructor(...args: unknown[]) {
            mocks.hypaInstances.push({
                args,
                vectors: this.vectors,
                addText: this.addText,
                similaritySearchScored: this.similaritySearchScored,
            });
        }
    },
}));

import {
    createPluginInstanceRecord,
    makeRisuaiAPIV3,
    resetPluginPermissions,
    runInstanceUnloadCallbacks,
} from "./v3.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";

function createApi(name = "embed-plugin") {
    const plugin: RisuPlugin = {
        name,
        script: `// ${name}`,
        version: "3.0",
        enabled: true,
        arguments: {},
        realArg: {},
        customLink: [],
        argMeta: {},
    };
    const record = createPluginInstanceRecord();
    const api = makeRisuaiAPIV3(document.createElement("iframe"), plugin, plugin, record);
    return { api, record, plugin };
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.callSignal = undefined;
    mocks.grant = true;
    mocks.permissionCalls.length = 0;
    mocks.hypaInstances.length = 0;
    mocks.nextAddText = null;
    installFlatDatabase({ characters: [], plugins: [] });
});

describe("Plugin V3 embedding API", () => {
    it("runs one-shot similaritySearchScored with the user's configured model, dedupes inputs, and validates arguments", async () => {
        const { api } = createApi("embed-one-shot");

        await expect(api.similaritySearchScored(123 as unknown as string, ["a"])).rejects.toThrow(
            "query must be a string",
        );
        await expect(api.similaritySearchScored("q", "not-an-array" as unknown as string[])).rejects.toThrow(
            "documents must be an array of strings",
        );
        await expect(api.similaritySearchScored("q", ["ok", 42 as unknown as string])).rejects.toThrow(
            "documents must be an array of strings",
        );
        expect(mocks.hypaInstances).toHaveLength(0);

        const result = await api.similaritySearchScored("cat", ["a", "b", "a"]);
        expect(result).toEqual([
            ["cat:a", 1],
            ["cat:b", 0.9],
        ]);
        expect(mocks.hypaInstances).toHaveLength(1);
        expect(mocks.hypaInstances[0].args).toEqual([]);
        expect(mocks.hypaInstances[0].addText).toHaveBeenCalledExactlyOnceWith(["a", "b"]);
    });

    it("returns empty array / null when embedding permission is denied or the instance unloads", async () => {
        mocks.grant = false;
        const denied = createApi("embed-denied");
        expect(await denied.api.similaritySearchScored("q", ["a"])).toEqual([]);
        expect(await denied.api.createEmbeddingIndex()).toBeNull();
        expect(mocks.hypaInstances).toHaveLength(0);

        mocks.grant = true;
        const unloading = createApi("embed-unload");
        const index = await unloading.api.createEmbeddingIndex();
        expect(index).not.toBeNull();
        await runInstanceUnloadCallbacks(unloading.record);

        expect(await unloading.api.similaritySearchScored("q", ["a"])).toEqual([]);
        expect(await unloading.api.createEmbeddingIndex()).toBeNull();
        await index!.addText(["a"]);
        expect(await index!.similaritySearchScored("q")).toEqual([]);
        expect(mocks.hypaInstances[0].addText).not.toHaveBeenCalled();

        const aborted = createApi("embed-abort");
        const controller = new AbortController();
        controller.abort();
        mocks.callSignal = controller.signal;
        expect(await aborted.api.similaritySearchScored("q", ["a"])).toEqual([]);
        expect(await aborted.api.createEmbeddingIndex()).toBeNull();
    });

    it("rechecks permission per EmbeddingIndex call, validates inputs, dedupes concurrently, and retains partially indexed texts on failure", async () => {
        const { api, plugin } = createApi("embed-index");
        const index = await api.createEmbeddingIndex();
        expect(index).not.toBeNull();
        expect(mocks.hypaInstances[0].args).toEqual([]);

        await expect(index!.addText("nope" as unknown as string[])).rejects.toThrow(
            "texts must be an array of strings",
        );
        await expect(index!.similaritySearchScored(7 as unknown as string)).rejects.toThrow("query must be a string");

        // Concurrent addText calls reserve overlapping texts before awaiting HypaProcesser.addText.
        let releaseFirst!: () => void;
        mocks.nextAddText = async (texts, instance) => {
            if (texts.includes("a")) {
                await new Promise<void>((resolve) => {
                    releaseFirst = resolve;
                });
            }
            for (const text of texts) {
                instance.vectors.push({ content: text, embedding: [1] });
            }
        };
        const first = index!.addText(["a", "b", "a"]);
        await vi.waitFor(() => expect(releaseFirst).toBeDefined());
        const second = index!.addText(["b", "c"]);
        releaseFirst();
        await Promise.all([first, second]);

        expect(mocks.hypaInstances[0].addText.mock.calls).toEqual([["a", "b"], ["c"]].map((arg) => [arg]));

        // Simulate partial failure where "d" was cached into vectors before "e" threw.
        mocks.nextAddText = async (texts, instance) => {
            if (texts.includes("e")) {
                instance.vectors.push({ content: "d", embedding: [1] });
                throw new Error("embed failed");
            }
            for (const text of texts) {
                instance.vectors.push({ content: text, embedding: [1] });
            }
        };
        await expect(index!.addText(["d", "e"])).rejects.toThrow("embed failed");

        // Retry should skip "d" (already pushed to vectors) and retry only "e".
        mocks.nextAddText = null;
        await index!.addText(["d", "e"]);
        expect(mocks.hypaInstances[0].addText.mock.calls.at(-1)).toEqual([["e"]]);

        const results = await index!.similaritySearchScored("q");
        expect(results).toHaveLength(5);

        // Resetting permissions forces the next EmbeddingIndex method call to recheck and honor denial.
        mocks.grant = false;
        await resetPluginPermissions(plugin.name, plugin.script);
        const addCallsBefore = mocks.hypaInstances[0].addText.mock.calls.length;
        const searchCallsBefore = mocks.hypaInstances[0].similaritySearchScored.mock.calls.length;
        await index!.addText(["f"]);
        expect(await index!.similaritySearchScored("q")).toEqual([]);
        expect(mocks.hypaInstances[0].addText).toHaveBeenCalledTimes(addCallsBefore);
        expect(mocks.hypaInstances[0].similaritySearchScored).toHaveBeenCalledTimes(searchCallsBefore);
    });
});
