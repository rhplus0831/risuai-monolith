# Embeddings, Vector Cache and Local Transformers.js Models

## Scope

Start at `server/src/prompt/embeddings.ts` for server requests and shared work, `src/ts/process/memory/hypamemory.ts`
for the tab or `server/src/prompt/transformers.ts` for server-side local models. This guide also covers contextual
providers, vector caching, embedding credentials and the embedding playground.

See [memory](memory.md) for algorithms and tasks, [auxiliary credentials](network-jobs.md#auxiliary-credentials) and
[LLM credentials](llm-credentials.md) for stored keys, and [app shell](app-shell.md#router) for playground routing.

## Files

### Embedding processors

- `src/ts/process/memory/hypamemory.ts`: the tab's V1 embedding engine, used beyond memory ([Coupling](#coupling)):
  `HypaProcesser` (`addText`, `similaritySearchScored`, `getEmbeds`), `localModels`, `voyageEmbeds`, `similarity`,
  `contextHash`. It re-exports `HypaModel` from `shared/memory.ts`.
- `src/ts/process/memory/contextualEmbedding.ts`: `ContextualEmbeddingProvider`, `isContextModel`, `getContextProvider`.
- `shared/memory.ts` `VOYAGE_CONTEXT_MODELS` and `VOYAGE_EMBEDDING_MODELS` (by `hypaModel` value), with
  `isVoyageContextModel`, `isVoyageEmbeddingModel`, `voyageContextOutputOptions`, and `voyageKeyMissing`: both copies
  and the settings options read them. `voyageContext4` sends `output_dimension: 2048` and `output_dtype: "float"` and
  uses cache suffix `voyageContext4|dim:2048`.
- `shared/embeddingBatch.ts`: `MAX_EMBEDDING_TOKENS_PER_REQUEST` (110,000), `countUtf8Bytes`, `usesVoyageTokenizer`,
  `countEmbeddingTokensBatch`, `batchByTokenBudget`, and `batchContextualGroupsByBudget`. Both processors split API
  batches by token budget (Voyage tokenizer for Voyage models and custom `voyage-*`, UTF-8 bytes otherwise), sending any
  single oversized item or contextual group alone.
- `src/ts/process/transformers.ts`: the tab's Transformers.js wrappers (`runEmbedding`, `runVITS`, `runTransformers`).
  Each embedding has its own buffer for individual IndexedDB writes. Embedding and VITS each share one reference-counted
  pipeline (`createPipelineHolder`). A call for another model or embedding device replaces it. An idle old pipeline is
  disposed before the new one loads, and one in use after its last call ends. Text generation reuses one idle pipeline
  for the same model and device for up to five minutes. Overlapping calls use separate generators.
- `server/src/prompt/embeddings.ts` binds an `EmbeddingEnv` to each run through `createEmbeddings` and `forJob` (with an
  optional `countVoyageTokens` handle backed by a 1,500-entry LRU; omitted callers fall back to UTF-8 byte lengths).
  Both server processors use the job's stored memory key for OpenAI. See the header for provider and redaction rules and
  `shareEmbeddingElements` for [in-flight sharing](#embedding-flights).
- `server/src/data/vectorCache.ts` opens the shared SQLite cache through `createVectorCache`. `getMany` returns
  independent vectors in input order, with null for each miss. The cache keeps decoded vectors by key digest and batches
  reads and overdue `used_at` updates. See its header for bounds.
- `server/src/prompt/{transformers,transformersWorker}.ts` run local models in one child process. See
  `createTransformers` for queue and runtime limits, `withPipeline` for reuse and disposal and [State](#state) for model
  cache eviction. The send probe's `none` network mode allows cache reads and loopback fetches without redirects.

### UI

- `src/lib/Setting/Pages/MemorySettings.svelte` keeps a synced GPU choice selected on devices without WebGPU and shows
  the CPU fallback. `HypaProcesser.getEmbeds` uses the same model on WASM there, preserving the saved preference.
- `src/lib/Playground/PlaygroundEmbedding.svelte`: ranks the playground draft with the tab's `HypaProcesser`. Its
  component contract covers credential navigation and draft retention.

## Flows

### Document and query vectors

- In both runtimes `HypaProcesser.addText` admits each text once. New vectors precede held vectors and cache hits, with
  first occurrence order within each group. The tab embeds each search query afresh. The server skips empty rankings and
  uses `getCachedQueries` to embed unique misses and return vectors in query order. This query cache is separate from
  document vectors even if the provider sends identical requests.
- [Structured Memory retrieval](structured-memory/read.md#the-read-path) loads hits with `loadCachedDocuments` before
  choosing which misses to embed. The detached warmer uses `missingDocuments` and `hasMany` to check keys without
  loading vectors or updating recency.
- [HypaV3](memory.md#hypav3-parts) groups contextual chunks per summary in `HypaProcesserEx.addSummaryChunksContextual`
  (standard) or `HypaProcessorV2` (experimental). A partial cache hit re-embeds the group in order.
  `contextualChunkCacheKey` includes the chunk position and key version so repeated paragraphs stay distinct.
  Experimental selection uses `HypaProcessorV2.similaritySearchScoredBatch`. Its `getCacheKey` separates Voyage queries
  from documents with `|query` and lets other models reuse the same vector.

### Local inference

The server worker reuses one pipeline for consecutive calls with the same task and model. It disposes the pipeline on a
switch or inference failure. Besides embeddings, jobs use it for summaries, image captions and
[WebLLM text generation](llm-requests.md#request-routing). The tab's `requestWebLLM` calls `runTransformers`. The
[HypaV3 modal](memory.md#algorithms) uses a separate engine in `src/ts/process/webllm.ts`.

## State

- The tab's vectors (`hypaVector`) and model files (`tfCache`) are [device caches](persistence.md#device-caches).
  `addText` batches reads and writes. Writes trim storage above 4,096 records, preferring the current request's vectors.
  The full file still participates in ranking. If Cache Storage is absent or `tfCache` fails to open, the tab can load
  models without persisting the files.
- `server/src/app.ts` calls `sync(epoch)` at startup and after maintenance. A changed epoch invalidates the server cache
  (`save/data/vectors.sqlite`) and drops pending writes from the previous generation.
- Each `createEmbeddings` service keeps a 1 MiB LRU of dynamic asset indexes. `createAssetSearch` keys each match by
  vector cache generation, embedding space, ordered card and module names, and query. Tied scores are ranked again
  because newly embedded names precede cached names in `HypaProcesser`.
- `evictModelCache` runs during storage maintenance and after tasks unless a successful task reused a pipeline and the
  cache was within budget after the last load. Eviction skips loaded, running and queued models. Directories that fit
  individually share `RISU_TRANSFORMERS_MAX_CACHE_BYTES` (default 2 GiB). The most recently used successful oversized
  model since service start stays outside this budget to avoid repeated downloads.

## Coupling

- [Memory algorithms](memory.md#server) and [background tasks](memory.md#background-memory-task) reach server embeddings
  through `MemoryHost`. Tasks also warm saved vectors.
- The tab's `HypaProcesser` also serves file retrieval in `src/ts/process/files/multisend.ts` and graph memory in
  `src/ts/process/mcp/graphmem.ts`. Internal MCP uses server embeddings.
- The tab's [auxiliary operations](network-jobs.md#auxiliary-credentials) use write-only keys. `openai-embeddings` uses
  `supaMemoryKey`, `voyage-embeddings` and `voyage-contextual-embeddings` use `voyageApiKey`, and `custom-embeddings`
  uses `hypaCustomSettings.key`. An unkeyed custom endpoint uses `globalFetch`.
- Server embeddings also reach `additionalInformations` in `assemblePrompt`, dynamic assets in
  `server/src/prompt/scripts.ts`, Lua similarity, similarity effects and emotion selection in
  `server/src/prompt/postProcess.ts`. An uncached unknown asset marker can start embeddings even without regex scripts.
  `applyDynamicAssets` owns its output and display stage gates.
- See [media](media-aux.md#coupling) for VITS playback, model import and local Whisper.

## Invariants

### Embedding credentials

- Both tab transports and server generation append `/embeddings` before the query and fragment. The tab's
  `resolveCustomEmbeddingsTarget` in `shared/auxTargets.ts` checks for the suffix first and removes one trailing slash
  when appending. Server generation strips all trailing slashes before the suffix check.
- Embedding provider credentials stay inside the server embedding layer and its `MemoryHost` boundary; module comments
  own redaction and cache-key rules. Never expose credentials in CBS or Lua values, notices, errors, logs, or cache
  rows.
- In both processors, `embeddingSpaceKey` includes the custom model and a SHA-256 digest of the resolved routing URL
  (`customEmbeddingRoute` in `shared/auxTargets.ts`). Routing parameters such as `?model=` distinguish vector spaces.
  Userinfo, credential parameters and fragments are omitted. Old tab custom vectors without the digest are cache misses.
  The tab's `HypaProcesser` snapshots `customEmbeddingModel` alongside `customEmbeddingUrl` at construction so a
  persistent index stays in one custom model's vector space.

### Embedding flights

- Concurrent cold embedding work shares upstream calls across jobs, warmers and the writer through one registry per
  `createEmbeddings` service (`shareEmbeddingElements`). The `server/src/prompt/embeddings.ts` header owns flight
  identity, per-batch abort, timeouts, the stale-generation bypass and per-waiter cache writes. Query and document
  flights never share, even where the request body is the same.
- Each waiter gets its own vector copies and its own error copy (`copyEmbeddingError`: class kept, redacted with the
  request's credentials and the waiter's keys). Local models share below each job's env wrappers, so a job's own
  `runEmbedding` wrapper (local-model refusals, timing) still sees its call.

## Recipes

- Add a local model to `HypaModel` in `shared/memory.ts`, both `localModels` registries, `EmbeddingModel` in
  `src/ts/process/transformers.ts`, Memory Settings and the playground. Check dispatch in both `getEmbeds` copies.
- Add a Voyage model to `HypaModel` and either `VOYAGE_EMBEDDING_MODELS` or `VOYAGE_CONTEXT_MODELS`. Memory Settings
  lists both tables.
- Add a contextual provider in `contextualEmbedding.ts` and the server's `embeddings.ts`. Check both
  [grouped paths](#document-and-query-vectors), cache keys and flight identity.

## Tests

- Focused:
  - `pnpm --silent test:agent server/src/tests/{embeddings,vectorCache,transformers,transformersWorker}.test.ts` for the
    server.
  - `pnpm --silent test:agent shared/embeddingBatch.test.ts` for shared token-budget batching and Voyage dispatch.
  - `pnpm --silent test:agent src/ts/process/memory/{embeddingAuxCredentials,contextualEmbedding}.test.ts` for the tab's
    keyed embedding requests, contextual token-budget batching, Voyage Context 4 options, document order, duplicate
    inputs and cache trimming.
  - `pnpm --silent test:agent src/ts/process/transformers.test.ts` for the tab's embedding buffers, generation cache and
    recovery after failed model switches, with stub pipelines.
  - `src/ts/process/memory/memoryOracle.test.ts` and `src/lib/Setting/Pages/MemorySettings.structuredMemory.test.ts`
    cover device selection with and without WebGPU.
- `server/src/tests/vectorCacheHarness.ts` checks committed rows and bytes with an independent SQLite reader.
- `transformersWorker.test.ts` runs the worker handlers with an in-memory channel and stub pipelines.
- `slow`: `pnpm --silent test:agent --tags-filter=slow server/src/tests/transformers.test.ts`
  ([slow-test table](test-harness.md#slow-test-table)).
- `e2e`: `e2e/welcomeAndChatSettings.spec.ts` (custom embedding controls).
- Not tested in a real browser: local Transformers.js inference.

## Known Hazards

### Issues

- Unconfirmed: `gpt2-large-conversational` is listed in `shared/llm/models.ts`, but its model files were not checked on
  the browser mirror or the server's default Transformers host. If absent, selecting it fails during model loading.

### Limitations

- The catalogued Transformers.js generation models use Node's `fp32` weights and do not load in the browser because they
  publish no `model_quantized.onnx`. Decision: `server/src/prompt/transformersWorker.ts` header.
- The server and the tab do not share vectors or model files, and their local models can differ in weights revision and
  kernels: a ranking near a tie can differ between the two paths. Decision: `server/src/prompt/embeddings.ts` header.
- The Transformers.js child process has no memory limit of its own; queue caps do not bound running model allocations.
  Decision: `server/src/prompt/transformers.ts` header.
- [Embedding flights](#embedding-flights) share per text, which assumes a text's vector does not depend on the other
  texts of its request (the per-text vector cache assumes the same). Overlapping but unequal concurrent requests are not
  merged into one call: each sends the texts no live flight holds. A job that joins another job's HTTP call waits
  without its own timing wrapper measuring an embedding fetch. Decision: owner, 2026-12-03 (runtime seam remediation
  plan, Q3).
- Embedding API batches split at `MAX_EMBEDDING_TOKENS_PER_REQUEST` (110,000 tokens via the vendored Voyage tokenizer
  for Voyage models and custom `voyage-*`, or UTF-8 bytes as a conservative estimate for other API models), keeping a
  single oversized item or contextual group whole. Decision: owner, 2026-12-27 (supersedes the 2026-11-10
  unbounded-token limitation). Non-Voyage byte estimates are approximate; an oversized single input can still fail.
- Browser contextual requests also cap at 50 groups and 50 chunks to stay under `/proxy2`'s 16 MiB response inspection
  limit. Server contextual requests call Voyage directly with 1,000 groups and 16,000 chunks.
- The custom embedding URL is fetched directly by the server with no local-target restriction. Only an authenticated tab
  writes `hypaCustomSettings`, no card or module supplies the URL, and a local embedding server is a supported setup.
  Decision: owner, 2026-11-10 (known-issues review): the same trust as `/proxy`.

### Gotchas

- `src/ts/process/transformers.ts` `registerOnnxModel` reads members lazily, but `zipFile.ts` `readZipEntry` calls
  `inflateSync` on the tab's main thread; a large deflated ONNX member can block settings interaction during inflation.
- Vector eviction runs on the server thread. See the `server/src/data/vectorCache.ts` header for the byte and
  transaction bounds.
