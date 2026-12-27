import { auxSecretSet } from "../../storage/auxSecrets";
import { Sha256 } from "@aws-crypto/sha256-js";
import { customEmbeddingRoute, resolveCustomEmbeddingsTarget } from "../../../../shared/auxTargets.ts";
import { settings } from "../../storage/settingsViews.svelte";
import { auxFetchJson } from "../../network/auxFetch";
import localforage from "localforage";
import { globalFetch } from "src/ts/globalApi.svelte";
import { runEmbedding } from "../transformers";
import { countVoyageTokensBatch } from "src/ts/tokenizer";
import {
    batchByTokenBudget,
    countEmbeddingTokensBatch,
    countUtf8Bytes,
    usesVoyageTokenizer,
} from "../../../../shared/embeddingBatch.ts";
import { textHash } from "../../../../shared/textHash.ts";
import { isContextModel, getContextProvider } from "./contextualEmbedding";
import {
    type HypaModel,
    VOYAGE_CONTEXT_MODELS,
    VOYAGE_EMBEDDING_MODELS,
    isVoyageContextModel,
    isVoyageEmbeddingModel,
    voyageKeyMissing,
} from "../../../../shared/memory.ts";

/**
 * The tab's embedding engine (`HypaProcesser`), used beyond memory: multisend
 * (`src/ts/process/files/multisend.ts`), the tab's graph memory host (`src/ts/process/mcp/graphmem.ts`),
 * and the embedding playground. Every other embedding user is on the server
 * (`server/src/prompt/embeddings.ts`, a port of this file), which shares no vectors with it.
 *
 * Document vectors are cached in the LocalForage store `hypaVector` under `text|model`. Custom models also
 * include the request model and a digest of the routing URL. Query vectors are not cached.
 * All models share the document limit. On overflow, trim unrelated entries first in storage order
 * with headroom for another file. Even a file larger than the cache is ranked in full.
 */

const VECTOR_LIMIT = 4096;
const CACHE_BATCH_SIZE = 32;

export type { HypaModel } from "../../../../shared/memory.ts";

/**
 * The Transformers.js embedding models by `hypaModel` value; a `gpuModels` name prefers WebGPU. A new
 * model also goes into the server's registry (`server/src/prompt/embeddings.ts`), the `EmbeddingModel`
 * union of `src/ts/process/transformers.ts`, and the settings and playground options.
 *
 * In a typical environment, bge-m3 is a heavy model: a GPU that cannot hold it fails with "Failed to
 * execute 'mapAsync' on 'GPUBuffer': [Device] is lost".
 */
export const localModels = {
    models: {
        MiniLM: "Xenova/all-MiniLM-L6-v2",
        MiniLMGPU: "Xenova/all-MiniLM-L6-v2",
        nomic: "nomic-ai/nomic-embed-text-v1.5",
        nomicGPU: "nomic-ai/nomic-embed-text-v1.5",
        bgeSmallEn: "Xenova/bge-small-en-v1.5",
        bgeSmallEnGPU: "Xenova/bge-small-en-v1.5",
        bgem3: "Xenova/bge-m3",
        bgem3GPU: "Xenova/bge-m3",
        multiMiniLM: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
        multiMiniLMGPU: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
        bgeM3Ko: "HyperBlaze/BGE-m3-ko",
        bgeM3KoGPU: "HyperBlaze/BGE-m3-ko",
    },
    gpuModels: ["MiniLMGPU", "nomicGPU", "bgeSmallEnGPU", "bgem3GPU", "multiMiniLMGPU", "bgeM3KoGPU"],
};

/**
 * The Voyage `/v1/embeddings` request for a `VOYAGE_EMBEDDING_MODELS` model (Voyage 4 Large, 4, and
 * 4 Lite), with the stored key added by the server through `auxFetchJson`. `inputType` is `document`
 * for stored texts and `query` for a search; the two give different vectors. The answer has the OpenAI shape
 * (`data[].embedding`). `HypaProcesser.getEmbeds` splits arrays by token budget (using the Voyage
 * tokenizer via the server) and at most 50 texts per request.
 */
export async function voyageEmbeds(model: string, input: string[] | string, inputType: "query" | "document") {
    if (!auxSecretSet("voyageApiKey")) {
        throw voyageKeyMissing(model);
    }
    return await auxFetchJson("voyage-embeddings", "https://api.voyageai.com/v1/embeddings", {
        body: {
            input: input,
            model: VOYAGE_EMBEDDING_MODELS[model].id,
            input_type: inputType,
        },
    }).catch((error) => ({ ok: false, data: `${error}`, status: 400 }));
}

/**
 * Vectors of stored texts (`addText`, cached) and a similarity search over them (`similaritySearch`,
 * `similaritySearchScored`, by dot product, highest first). `"auto"` takes `hypaModel` (default
 * `MiniLM`); the custom URL defaults to `hypaCustomSettings.url`.
 */
export class HypaProcesser {
    vectors: memoryVector[];
    forage: LocalForage;
    model: HypaModel;
    customEmbeddingUrl: string;
    customEmbeddingModel: string;

    constructor(model: HypaModel | "auto" = "auto", customEmbeddingUrl?: string) {
        this.forage = localforage.createInstance({
            name: "hypaVector",
        });
        this.vectors = [];
        if (model === "auto") {
            this.model = settings.memoryTranslateMedia.hypaModel || "MiniLM";
        } else {
            this.model = model;
        }
        this.customEmbeddingUrl = customEmbeddingUrl?.trim() || settings.secrets.hypaCustomSettings?.url?.trim() || "";
        this.customEmbeddingModel =
            this.model === "custom" ? settings.secrets.hypaCustomSettings?.model?.trim() || "" : "";
    }

    async embedDocuments(texts: string[]): Promise<VectorArray[]> {
        if (texts.length === 0) return [];
        if (Object.keys(localModels.models).includes(this.model)) {
            const subPrompts = chunkArray(texts, 50);
            const embeddings: VectorArray[] = [];
            for (let i = 0; i < subPrompts.length; i += 1) {
                const data = await this.getEmbeds(subPrompts[i], "document");
                embeddings.push(...data);
            }
            return embeddings;
        }
        return await this.getEmbeds(texts, "document");
    }

    /**
     * The vectors of `input`, uncached, by the model, in this order: a contextual Voyage model
     * (`contextualEmbedding.ts`; a document is a group of one); a `localModels` model (Transformers.js,
     * `runEmbedding`); else `custom` (`hypaCustomSettings`, through `auxFetchJson` when keyed, else
     * `globalFetch`), OpenAI (`auxFetchJson("openai-embeddings")` with the server's stored memory key),
     * or a Voyage `/v1/embeddings` model (`voyageEmbeds`).
     * API arrays split by token budget (`MAX_EMBEDDING_TOKENS_PER_REQUEST`, Voyage tokenizer for Voyage
     * models and custom `voyage-*`, UTF-8 bytes otherwise) and at most 50 texts per request.
     * Contextual browser requests also cap at 50 groups and 50 chunks in `contextualEmbedding.ts` to
     * stay under `/proxy2`'s 16 MiB response inspection limit while keeping groups intact.
     * A failed answer of the custom, OpenAI, or `/v1/embeddings` branch throws its body's JSON text (a
     * string, not an `Error`); the contextual provider throws an `Error`.
     */
    async getEmbeds(input: string[] | string, inputType: "query" | "document" = "query"): Promise<VectorArray[]> {
        if (isContextModel(this.model)) {
            const provider = getContextProvider(this.model);
            const inputs: string[] = Array.isArray(input) ? input : [input];
            if (inputType === "query") {
                return await provider.embedQueries(inputs);
            }
            const groups = inputs.map((s) => [s]);
            const results = await provider.embedDocumentGroups(groups);
            return results.map((group) => group[0]);
        }
        if (Object.keys(localModels.models).includes(this.model)) {
            if (Array.isArray(input) && input.length > 50) {
                const embeddings: VectorArray[] = [];
                for (const batch of chunkArray(input, 50)) {
                    embeddings.push(...(await this.getEmbeds(batch, inputType)));
                }
                return embeddings;
            }
            const inputs: string[] = Array.isArray(input) ? input : [input];
            // The model choice syncs across devices. Both backends use the same q8 weights.
            const useGPU = localModels.gpuModels.includes(this.model) && "gpu" in navigator && !!navigator.gpu;
            return runEmbedding(inputs, localModels.models[this.model], useGPU ? "webgpu" : "wasm");
        }
        if (Array.isArray(input) && input.length > 1) {
            const counts = usesVoyageTokenizer(this.model, this.customEmbeddingModel)
                ? await countEmbeddingTokensBatch(input, (unique) => countVoyageTokensBatch(unique))
                : input.map(countUtf8Bytes);
            const batches = batchByTokenBudget(input, counts, 50);
            const embeddings: VectorArray[] = [];
            for (const batch of batches) {
                embeddings.push(...(await this.embedApiBatch(batch, inputType)));
            }
            return embeddings;
        }
        return await this.embedApiBatch(input, inputType);
    }

    private async embedApiBatch(input: string[] | string, inputType: "query" | "document"): Promise<VectorArray[]> {
        let gf = null;
        if (this.model === "custom") {
            const target = this.customTarget();
            const fetchArgs = {
                body: {
                    input: input,
                    ...(this.customEmbeddingModel ? { model: this.customEmbeddingModel } : {}),
                },
            };

            gf = auxSecretSet("hypaCustomSettings.key")
                ? await auxFetchJson("custom-embeddings", target, fetchArgs).catch((error) => ({
                      ok: false,
                      data: `${error}`,
                      status: 400,
                  }))
                : await globalFetch(target, fetchArgs);
        }
        if (this.model === "ada" || this.model === "openai3small" || this.model === "openai3large") {
            const models = {
                ada: "text-embedding-ada-002",
                openai3small: "text-embedding-3-small",
                openai3large: "text-embedding-3-large",
            };

            const body = {
                input: input,
                model: models[this.model],
            };
            gf = await auxFetchJson("openai-embeddings", "https://api.openai.com/v1/embeddings", {
                method: "POST",
                body,
            });
        }
        if (isVoyageEmbeddingModel(this.model)) {
            gf = await voyageEmbeds(this.model, input, inputType);
        }
        const data = gf.data;

        if (!gf.ok) {
            throw JSON.stringify(gf.data);
        }

        const result: number[][] = [];
        for (let i = 0; i < data.data.length; i++) {
            result.push(data.data[i].embedding);
        }

        return result;
    }

    private customTarget() {
        if (!this.customEmbeddingUrl) throw new Error("Custom model requires a Custom Server URL");
        return resolveCustomEmbeddingsTarget(this.customEmbeddingUrl);
    }

    private embeddingSpaceKey() {
        if (isVoyageContextModel(this.model)) return VOYAGE_CONTEXT_MODELS[this.model].cacheKeySuffix;
        if (this.model !== "custom") return this.model;
        const model = this.customEmbeddingModel;
        const url = new URL(this.customTarget());
        const hash = new Sha256();
        hash.update(customEmbeddingRoute(url));
        return `custom${model ? "-" + model : ""}|endpoint-v2:${Buffer.from(hash.digestSync()).toString("hex")}`;
    }

    /** Admit one vector per text, in first occurrence order within each group, as on the server. */
    async addText(texts: string[]) {
        if (!texts.length) return;
        const space = this.embeddingSpaceKey();
        const key = (text: string) => `${text}|${space}`;
        const held = new Set(this.vectors.map(({ content }) => content));
        const pending = [...new Set(texts)].filter((text) => !held.has(text));
        const missing: string[] = [];
        for (const batch of chunkArray(pending, CACHE_BATCH_SIZE)) {
            const entries = await Promise.all(batch.map((text) => this.forage.getItem<memoryVector>(key(text))));
            entries.forEach((entry, index) => {
                if (entry) this.vectors.push({ ...entry, alreadySaved: true });
                else missing.push(batch[index]);
            });
        }
        if (!missing.length) return;

        const vectors = await this.embedDocuments(missing);
        const added = vectors.map((embedding, i) => ({ content: missing[i], embedding }));
        for (const batch of chunkArray(added.slice(0, VECTOR_LIMIT), CACHE_BATCH_SIZE)) {
            await Promise.all(batch.map((row) => this.forage.setItem(key(row.content), row)));
        }
        this.vectors = added.concat(this.vectors);
        // A failed cleanup must not discard a completed embedding. Retry after the next write.
        try {
            if ((await this.forage.length()) <= VECTOR_LIMIT) return;
            const keys = await this.forage.keys();
            const keep = new Set(pending.slice(0, VECTOR_LIMIT).map(key));
            const excess = keys.length - Math.max(VECTOR_LIMIT - 512, keep.size);
            if (excess <= 0) return;
            const remove = keys.filter((stored) => !keep.has(stored)).slice(0, excess);
            for (const batch of chunkArray(remove, CACHE_BATCH_SIZE)) {
                await Promise.all(batch.map((stored) => this.forage.removeItem(stored)));
            }
        } catch {
            // The store may be unavailable or another tab may be clearing device data.
        }
    }

    async similaritySearch(query: string) {
        const results = await this.similaritySearchVectorWithScore((await this.getEmbeds(query))[0]);
        return results.map((result) => result[0]);
    }

    async similaritySearchScored(query: string) {
        return await this.similaritySearchVectorWithScore((await this.getEmbeds(query))[0]);
    }

    private similaritySearchVectorWithScore(query: VectorArray): [string, number][] {
        const memoryVectors = this.vectors;
        const sim = similarity;
        const searches = memoryVectors
            .map((vector, index) => ({
                similarity: sim(query, vector.embedding),
                index,
            }))
            .sort((a, b) => b.similarity - a.similarity);

        const result: [string, number][] = searches.map((search) => [
            memoryVectors[search.index].content,
            search.similarity,
        ]);

        return result;
    }
}

export function similarity(a: VectorArray, b: VectorArray) {
    let dot = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
    }
    return dot;
}

export function contextHash(texts: string[]): string {
    // JSON preserves chunk boundaries; the shared 53-bit hash replaces the old 32-bit cache keys.
    return textHash(JSON.stringify(texts));
}

export type VectorArray = number[] | Float32Array;

export type memoryVector = {
    embedding: number[] | Float32Array;
    content: string;
    alreadySaved?: boolean;
};

function chunkArray<T>(arr: T[], chunkSize: number) {
    const chunks: T[][] = [];
    for (let i = 0; i < arr.length; i += chunkSize) chunks.push(arr.slice(i, i + chunkSize));
    return chunks;
}
