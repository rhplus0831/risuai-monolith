import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
    auxFetchJson: vi.fn(),
    auxSecretSet: vi.fn(),
    countVoyageTokensBatch: vi.fn(),
}));

vi.mock("../../network/auxFetch", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../network/auxFetch")>()),
    auxFetchJson: deps.auxFetchJson,
}));
vi.mock("../../storage/auxSecrets", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../storage/auxSecrets")>()),
    auxSecretSet: deps.auxSecretSet,
}));
vi.mock("src/ts/tokenizer", () => ({
    countVoyageTokensBatch: deps.countVoyageTokensBatch,
}));

import { getContextProvider } from "./contextualEmbedding";
import { HypaProcesser } from "./hypamemory";
import { installFlatDatabase } from "../../storage/tests/installFlatDatabase";

describe("contextual embedding batching and Voyage Context 4 options", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        deps.auxSecretSet.mockReturnValue(true);
        installFlatDatabase({ voyageApiKey: "k", hypaModel: "voyageContext4" });
    });

    it.each([
        {
            name: "splits groups at the token budget",
            counts: { g0a: 30_000, g0b: 30_000, g1: 60_000, g2: 5_000 } as Record<string, number>,
        },
        {
            name: "sends an oversized group alone",
            counts: { g0a: 100_000, g0b: 100_000, g1: 1_000, g2: 1_000 } as Record<string, number>,
        },
    ])("$name and preserves group and chunk order", async ({ counts }) => {
        const groups = [["g0a", "g0b"], ["g1"], ["g2"]];
        const markers: Record<string, number> = { g0a: 0, g0b: 1, g1: 2, g2: 3 };
        deps.countVoyageTokensBatch.mockImplementation(async (texts: readonly string[]) =>
            texts.map((text) => counts[text]),
        );
        deps.auxFetchJson.mockImplementation(async (_op, _url, init) => ({
            ok: true,
            status: 200,
            data: {
                data: init.body.inputs.map((group: string[]) => ({
                    data: group.map((text) => ({ embedding: [markers[text]] })),
                })),
            },
        }));

        const result = await getContextProvider("voyageContext3")!.embedDocumentGroups(groups);

        expect(deps.auxFetchJson.mock.calls.map(([, , init]) => init.body.inputs)).toEqual([
            [groups[0]],
            [groups[1], groups[2]],
        ]);
        expect(deps.auxFetchJson.mock.calls[0][2].body).not.toHaveProperty("output_dimension");
        expect(deps.auxFetchJson.mock.calls[0][2].body).not.toHaveProperty("output_dtype");
        expect(result).toEqual([[[0], [1]], [[2]], [[3]]]);
    });

    it("sends output_dimension 2048, output_dtype float, and |dim:2048 suffix for Voyage Context 4", async () => {
        deps.countVoyageTokensBatch.mockImplementation(async (texts: readonly string[]) => texts.map(() => 10));
        deps.auxFetchJson.mockImplementation(async (_op, _url, init) => ({
            ok: true,
            status: 200,
            data: {
                data: init.body.inputs.map((group: string[]) => ({
                    data: group.map(() => ({ embedding: [1, 0] })),
                })),
            },
        }));

        const provider = getContextProvider("voyageContext4")!;
        expect(provider.getCacheKeySuffix()).toBe("|voyageContext4|dim:2048");
        expect(provider.getCacheKeySuffix(["a", "b"])).toMatch(/^\|voyageContext4\|dim:2048\|ctx:/);

        await provider.embedDocumentGroups([["doc"]]);
        await provider.embedQueries(["q1", "q2"]);

        expect(deps.auxFetchJson.mock.calls[0][2].body).toEqual({
            model: "voyage-context-4",
            inputs: [["doc"]],
            input_type: "document",
            output_dimension: 2048,
            output_dtype: "float",
        });
        expect(deps.auxFetchJson.mock.calls[1][2].body).toEqual({
            model: "voyage-context-4",
            inputs: [["q1"], ["q2"]],
            input_type: "query",
            output_dimension: 2048,
            output_dtype: "float",
        });
    });

    it("splits contextual queries at the token budget and sorts client similarities strictly descending", async () => {
        deps.countVoyageTokensBatch.mockImplementation(async (texts: readonly string[]) => texts.map(() => 60_000));
        deps.auxFetchJson.mockImplementation(async (_op, _url, init) => ({
            ok: true,
            status: 200,
            data: {
                data: init.body.inputs.map(([text]: [string]) => ({
                    data: [{ embedding: [Number(text)] }],
                })),
            },
        }));

        const provider = getContextProvider("voyageContext4")!;
        await expect(provider.embedQueries(["1", "2", "3"])).resolves.toEqual([[1], [2], [3]]);
        expect(deps.auxFetchJson.mock.calls.map(([, , init]) => init.body.inputs)).toEqual([[["1"]], [["2"]], [["3"]]]);

        const processor = new HypaProcesser("voyageContext4");
        processor.vectors = [
            { content: "low", embedding: [1] },
            { content: "high", embedding: [10] },
            { content: "mid", embedding: [5] },
            { content: "neg", embedding: [-2] },
            { content: "high-2", embedding: [10] },
        ];
        deps.auxFetchJson.mockResolvedValueOnce({
            ok: true,
            status: 200,
            data: { data: [{ data: [{ embedding: [1] }] }] },
        });
        const ranked = await processor.similaritySearchScored("q");
        expect(ranked).toEqual([
            ["high", 10],
            ["high-2", 10],
            ["mid", 5],
            ["low", 1],
            ["neg", -2],
        ]);
    });

    it("caps browser contextual documents and queries at 50 vectors to stay under /proxy2's response limit", async () => {
        deps.countVoyageTokensBatch.mockImplementation(async (texts: readonly string[]) => texts.map(() => 4));
        deps.auxFetchJson.mockImplementation(async (_op, _url, init) => ({
            ok: true,
            status: 200,
            data: {
                data: init.body.inputs.map((group: string[]) => ({
                    data: group.map((text) => ({ embedding: [Number(text)] })),
                })),
            },
        }));

        const processor = new HypaProcesser("voyageContext4");
        const inputs = Array.from({ length: 120 }, (_, i) => String(i));
        await expect(processor.getEmbeds(inputs, "document")).resolves.toEqual(inputs.map((text) => [Number(text)]));
        expect(deps.auxFetchJson.mock.calls.map(([, , init]) => init.body.inputs.length)).toEqual([50, 50, 20]);
        expect(
            deps.auxFetchJson.mock.calls.flatMap(([, , init]) => init.body.inputs.map(([s]: [string]) => s)),
        ).toEqual(inputs);

        deps.auxFetchJson.mockClear();
        await expect(processor.getEmbeds(inputs, "query")).resolves.toEqual(inputs.map((text) => [Number(text)]));
        expect(deps.auxFetchJson.mock.calls.map(([, , init]) => init.body.inputs.length)).toEqual([50, 50, 20]);
        expect(
            deps.auxFetchJson.mock.calls.flatMap(([, , init]) => init.body.inputs.map(([s]: [string]) => s)),
        ).toEqual(inputs);
    });

    it("caps browser contextual document groups at 50 chunks while keeping groups intact and oversized groups whole", async () => {
        deps.countVoyageTokensBatch.mockImplementation(async (texts: readonly string[]) => texts.map(() => 4));
        deps.auxFetchJson.mockImplementation(async (_op, _url, init) => ({
            ok: true,
            status: 200,
            data: {
                data: init.body.inputs.map((group: string[]) => ({
                    data: group.map((text) => ({ embedding: [Number(text)] })),
                })),
            },
        }));

        const provider = getContextProvider("voyageContext4")!;
        const groups = Array.from({ length: 25 }, (_, g) => Array.from({ length: 3 }, (_, c) => String(g * 3 + c)));
        await expect(provider.embedDocumentGroups(groups)).resolves.toEqual(
            groups.map((group) => group.map((text) => [Number(text)])),
        );
        // 16 groups * 3 chunks = 48 <= 50; remaining 9 groups * 3 chunks = 27.
        expect(deps.auxFetchJson.mock.calls.map(([, , init]) => init.body.inputs.flat().length)).toEqual([48, 27]);
        expect(deps.auxFetchJson.mock.calls.flatMap(([, , init]) => init.body.inputs)).toEqual(groups);

        deps.auxFetchJson.mockClear();
        const oversizedGroup = Array.from({ length: 60 }, (_, c) => String(c));
        await expect(provider.embedDocumentGroups([oversizedGroup, ["60"]])).resolves.toEqual([
            oversizedGroup.map((text) => [Number(text)]),
            [[60]],
        ]);
        expect(deps.auxFetchJson.mock.calls.map(([, , init]) => init.body.inputs.flat().length)).toEqual([60, 1]);
    });
});
