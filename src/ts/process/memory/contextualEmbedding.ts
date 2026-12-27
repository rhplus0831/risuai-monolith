import { auxSecretSet } from "../../storage/auxSecrets";
import { auxFetchJson } from "../../network/auxFetch";
import { countVoyageTokensBatch } from "src/ts/tokenizer";
import {
    batchByTokenBudget,
    batchContextualGroupsByBudget,
    countEmbeddingTokensBatch,
    MAX_EMBEDDING_TOKENS_PER_REQUEST,
} from "../../../../shared/embeddingBatch.ts";
import { contextHash, type VectorArray } from "./hypamemory";
import {
    VOYAGE_CONTEXT_MODELS,
    isVoyageContextModel,
    voyageContextOutputOptions,
    voyageKeyMissing,
} from "../../../../shared/memory.ts";

/**
 * The tab's contextual embedding providers: a document is embedded with its group (the other chunks
 * of the same summary) as context. The Voyage contextual models (Context 3 and 4, by
 * `VOYAGE_CONTEXT_MODELS`, with the stored key added by the server through `auxFetchJson`) are the only
 * providers. Document groups are batched at most 50 groups, 50 chunks, and 110,000 tokens per request
 * (counted with the server's Voyage tokenizer), except that one group over the chunk or token limit
 * is sent whole. Queries are batched at most 50 inputs and 110,000 tokens. The 50-vector cap keeps
 * decoded 2,048-dim JSON answers well below `/proxy2`'s 16 MiB inspection limit (the server's port
 * in `server/src/prompt/embeddings.ts` calls Voyage directly with 1,000 groups / 16,000 chunks and
 * also checks a document answer's counts).
 */

/**
 * A contextual provider. `getCacheKeySuffix` names the model and, for a group of more than one
 * chunk, the group's hash (`contextHash`), so a cached vector is tied to its context.
 */
export interface ContextualEmbeddingProvider {
    readonly modelId: string;
    embedDocumentGroups(groups: string[][]): Promise<VectorArray[][]>;
    embedQueries(queries: string[]): Promise<VectorArray[]>;
    getCacheKeySuffix(contextTexts?: string[]): string;
}

/** Whether `model` (a `hypaModel` value) embeds with context: a Voyage contextual model. */
export function isContextModel(model: string): boolean {
    return isVoyageContextModel(model);
}

/** The provider of a contextual model, or null for any other model. */
export function getContextProvider(model: string): ContextualEmbeddingProvider | null {
    return isVoyageContextModel(model) ? new VoyageContextProvider(model) : null;
}

const VOYAGE_API_URL = "https://api.voyageai.com/v1/contextualizedembeddings";
// Keep decoded JSON responses safely below `/proxy2`'s 16 MiB inspection cap (AUX_INSPECTION_LIMIT_BYTES).
const MAX_CHUNKS_PER_REQUEST = 50;
const MAX_INPUTS_PER_REQUEST = 50;

class VoyageContextProvider implements ContextualEmbeddingProvider {
    readonly modelId: string;
    /** The `hypaModel` value, which names the vectors in the cache keys. */
    private readonly model: string;

    constructor(model: string) {
        this.model = model;
        this.modelId = VOYAGE_CONTEXT_MODELS[model].id;
    }

    private requireApiKey(): void {
        if (!auxSecretSet("voyageApiKey")) {
            throw voyageKeyMissing(this.model);
        }
    }

    async embedDocumentGroups(groups: string[][]): Promise<VectorArray[][]> {
        this.requireApiKey();
        if (groups.length === 0) return [];
        const groupTokenCounts = await this.countGroupTokens(groups);
        const batches = batchContextualGroupsByBudget(
            groups,
            groupTokenCounts,
            MAX_INPUTS_PER_REQUEST,
            MAX_CHUNKS_PER_REQUEST,
            MAX_EMBEDDING_TOKENS_PER_REQUEST,
        );
        const outputOptions = voyageContextOutputOptions(this.model);
        const allResults: VectorArray[][] = new Array(groups.length);

        let groupOffset = 0;
        for (const batch of batches) {
            const response = await auxFetchJson("voyage-contextual-embeddings", VOYAGE_API_URL, {
                headers: {
                    "Content-Type": "application/json",
                },
                body: {
                    model: this.modelId,
                    inputs: batch,
                    input_type: "document",
                    ...outputOptions,
                },
            }).catch((error) => ({ ok: false, data: `${error}`, status: 400 }));

            if (!response.ok || !response.data.data) {
                throw new Error(JSON.stringify(response.data));
            }

            for (let i = 0; i < batch.length; i++) {
                const groupEmbeddings: VectorArray[] = response.data.data[i].data.map(
                    (item: { embedding: VectorArray }) => item.embedding,
                );
                allResults[groupOffset + i] = groupEmbeddings;
            }

            groupOffset += batch.length;
        }

        return allResults;
    }

    async embedQueries(queries: string[]): Promise<VectorArray[]> {
        this.requireApiKey();
        if (queries.length === 0) return [];
        const batches =
            queries.length > 1
                ? batchByTokenBudget(
                      queries,
                      await countEmbeddingTokensBatch(queries, (unique) => countVoyageTokensBatch(unique)),
                      MAX_INPUTS_PER_REQUEST,
                  )
                : [queries];
        const outputOptions = voyageContextOutputOptions(this.model);
        const allResults: VectorArray[] = [];
        for (const batch of batches) {
            const response = await auxFetchJson("voyage-contextual-embeddings", VOYAGE_API_URL, {
                headers: {
                    "Content-Type": "application/json",
                },
                body: {
                    inputs: batch.map((s) => [s]),
                    model: this.modelId,
                    input_type: "query",
                    ...outputOptions,
                },
            }).catch((error) => ({ ok: false, data: `${error}`, status: 400 }));

            if (!response.ok || !response.data.data) {
                throw new Error(JSON.stringify(response.data));
            }

            allResults.push(
                ...response.data.data.map((group: { data: { embedding: VectorArray }[] }) => group.data[0].embedding),
            );
        }
        return allResults;
    }

    getCacheKeySuffix(contextTexts?: string[]): string {
        const ctxPart = contextTexts && contextTexts.length > 1 ? `|ctx:${contextHash(contextTexts)}` : "";
        return `|${VOYAGE_CONTEXT_MODELS[this.model].cacheKeySuffix}${ctxPart}`;
    }

    private async countGroupTokens(groups: string[][]): Promise<number[]> {
        if (groups.length <= 1) return groups.map(() => 0);
        const flatCounts = await countEmbeddingTokensBatch(groups.flat(), (unique) => countVoyageTokensBatch(unique));
        let offset = 0;
        return groups.map((group) => {
            let sum = 0;
            for (let i = 0; i < group.length; i++) {
                sum += flatCounts[offset++];
            }
            return sum;
        });
    }
}
