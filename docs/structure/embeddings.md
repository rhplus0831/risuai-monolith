# Embeddings: Embedding Processors, Vector Cache, Local Transformers.js Models

## Scope

- Owns: the tab's and the server's embedding processors, the contextual providers, the server vector cache and its
  in-flight sharing, local Transformers.js models on both sides, embedding credentials, and the embedding playground.
- Start at `server/src/prompt/embeddings.ts` for the server's port, `src/ts/process/memory/hypamemory.ts` for the tab's
  engine, and `server/src/prompt/transformers.ts` for server-side local models.
  [Embedding processors](#embedding-processors) lists both runtimes and their caches.
- Not here:
  - The memory algorithms, tasks and settings that call embeddings → [memory](memory.md).
  - Keyed auxiliary requests and the write-only credential records →
    [auxiliary credentials](network-jobs.md#auxiliary-credentials) and [LLM credentials](llm-credentials.md).
  - Playground shell and routing → [UI](ui-theming.md#scope) and [app shell](app-shell.md#router).

## Files

Each module's header or the JSDoc of the identifiers named holds its rules; read it with the code.

### Embedding processors

- `src/ts/process/memory/hypamemory.ts`: the tab's V1 embedding engine, used beyond memory ([Coupling](#coupling)):
  `HypaProcesser` (`addText`, `similaritySearchScored`, `getEmbeds`), `localModels`, `voyageEmbeds`, `similarity`,
  `contextHash`. It re-exports `HypaModel` from `shared/memory.ts`.
- `src/ts/process/memory/contextualEmbedding.ts`: `ContextualEmbeddingProvider`, `isContextModel`, `getContextProvider`.
- `shared/memory.ts` `VOYAGE_CONTEXT_MODELS` and `VOYAGE_EMBEDDING_MODELS` (by `hypaModel` value), with
  `isVoyageContextModel`, `isVoyageEmbeddingModel`, and `voyageKeyMissing`: both copies and the settings options read
  them.
- `src/ts/process/transformers.ts`: the tab's Transformers.js wrappers (`runEmbedding`, `runVITS`, `runTransformers`).
  Each embedding has its own buffer for individual IndexedDB writes. Text generation reuses one idle pipeline for the
  same model and device for up to five minutes. Overlapping calls use separate generators.
- `server/src/prompt/embeddings.ts`: the server's embedding port on a per-run `EmbeddingEnv`; its header owns cache,
  provider, and redaction differences from the tab, and the in-flight registry (`shareEmbeddingElements`) that every env
  of one `createEmbeddings` service shares ([Embedding flights](#embedding-flights)). Both processors use the job's
  stored memory key for OpenAI. Experimental HypaV3 ranks queries through `HypaProcessorV2.similaritySearchScoredBatch`.
- `server/src/data/vectorCache.ts`: the server's shared, rebuildable SQLite vector cache (`createVectorCache`).
  `getMany` returns independent vectors in input order, with null for each miss. The cache keeps recently used decoded
  vectors by key digest and batches SQLite reads and overdue `used_at` updates. Its header documents both bounds. The
  Structured Memory warmer finds missing documents with `hasMany`, which checks keys without loading vector contents or
  updating recency. At startup and after maintenance, `sync(epoch)` invalidates old vectors and pending writes if the
  epoch changed.
- `server/src/prompt/{transformers,transformersWorker}.ts`: server-side local models in one child process; their headers
  define queue, loading, and memory limits. The worker reuses one pipeline across consecutive calls with the same task
  and model. It disposes the pipeline on a switch or inference failure. Its `none` network mode preserves cache reads
  and restricts fetches to loopback without redirects for the send probe.
- `createTransformers` `evictModelCache` runs in storage maintenance (`server/src/app.ts`) and after tasks unless a
  successful task reused a pipeline and the cache was within budget after the last load. Eviction skips loaded, running
  and queued models. Model directories that individually fit the LRU budget (`RISU_TRANSFORMERS_MAX_CACHE_BYTES`,
  default 2 GiB) compete for that space. For larger models it keeps only the most recent one used successfully since
  service start, outside the budget, to avoid downloading it after every send.

### UI

- `src/lib/Setting/Pages/MemorySettings.svelte` keeps a synced GPU choice selected on devices without WebGPU and shows
  the CPU fallback. `HypaProcesser.getEmbeds` uses the same model on WASM there, preserving the saved preference.
- `src/lib/Playground/PlaygroundEmbedding.svelte`: ranks the playground draft with the tab's `HypaProcesser`. Its
  component contract covers credential navigation and draft retention.

## Flows

- The callers' flows stay with their owners: the memory algorithms and tasks in [memory](memory.md#server), the other
  callers under [Coupling](#coupling).

## State

- The tab's vectors (`hypaVector`) and model files (`tfCache`) are [device caches](persistence.md#device-caches). If
  Cache Storage is absent or opening `tfCache` fails, the tab still loads models without persisting the downloaded
  files. The server's vectors are in the vector cache ([Embedding processors](#embedding-processors)).
- Each `createEmbeddings` service keeps a 1 MiB LRU of dynamic asset indexes. `createAssetSearch` keys each match by
  vector cache generation, embedding space, ordered card and module names, and query. Tied scores are ranked again
  because newly embedded names precede cached names in `HypaProcesser`.
- The tab's `addText` admits each text once and batches the device cache reads and writes. New vectors precede held
  vectors and cache hits, with first occurrence order within each group. Writes trim the shared store above 4,096
  records, preferring to retain the current request's vectors. The cap applies only to storage.

## Coupling

- The memory algorithms and the detached task reach server embeddings through `MemoryHost`
  ([memory server flow](memory.md#server)); the task warms saved vectors
  ([background memory task](memory.md#background-memory-task)).
- The tab's `HypaProcesser` also serves file retrieval in `src/ts/process/files/multisend.ts` and graph memory in
  `src/ts/process/mcp/graphmem.ts`. Internal MCP uses server embeddings.
- The embedding keys (`voyageApiKey`, `hypaCustomSettings.key`) are write-only like `supaMemoryKey`. The tab's keyed
  Voyage and custom embedding requests use the `voyage-embeddings`, `voyage-contextual-embeddings` and
  `custom-embeddings` [auxiliary operations](network-jobs.md#auxiliary-credentials); a custom endpoint with no key keeps
  `globalFetch`.
- Server embeddings also reach `additionalInformations` in `assemblePrompt`, dynamic assets in
  `server/src/prompt/scripts.ts`, Lua similarity and similarity effects. An uncached unknown asset marker can start
  embeddings even without regex scripts. `applyDynamicAssets` owns its output and display stage gates.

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

### Embedding flights

- Concurrent cold embedding work shares upstream calls across jobs, warmers and the writer through one registry per
  `createEmbeddings` service (`shareEmbeddingElements`). The `server/src/prompt/embeddings.ts` header owns flight
  identity, per-batch abort, timeouts, the stale-generation bypass and per-waiter cache writes. Query and document
  flights never share, even where the request body is the same.
- Each waiter gets its own vector copies and its own error copy (`copyEmbeddingError`: class kept, redacted with the
  request's credentials and the waiter's keys). Local models share below each job's env wrappers, so a job's own
  `runEmbedding` wrapper (local-model refusals, timing) still sees its call.

## Recipes

- Add an embedding model: `HypaModel` in `shared/memory.ts`, `hypamemory.ts` (`localModels`, `getEmbeds`), the server's
  `embeddings.ts` (`localModels`), `EmbeddingModel` in `src/ts/process/transformers.ts`, and the UI options. A Voyage
  model is one entry in `VOYAGE_EMBEDDING_MODELS` or `VOYAGE_CONTEXT_MODELS` plus its `HypaModel` value; the settings
  list both tables.
- Add a contextual provider in `contextualEmbedding.ts` and the server's `embeddings.ts`, including the server's grouped
  paths in `HypaProcessorV2` and `HypaProcesserEx.addSummaryChunksContextual`.
- For embedding-model and contextual-provider changes, also follow the server/tab contract in
  `server/src/prompt/embeddings.ts` and the tab's `localModels` comment in `src/ts/process/memory/hypamemory.ts`; update
  the server's corresponding registries, providers, and processor dispatches.

## Tests

- Focused:
  - `pnpm --silent test:agent server/src/tests/{embeddings,vectorCache,transformers,transformersWorker}.test.ts` for the
    server.
  - `pnpm --silent test:agent src/ts/process/memory/embeddingAuxCredentials.test.ts` for the tab's keyed embedding
    requests, document order, duplicate inputs and cache trimming.
  - `pnpm --silent test:agent src/ts/process/transformers.test.ts` for the tab's embedding buffers, generation cache and
    recovery after failed model switches, with stub pipelines.
  - `src/ts/process/memory/memoryOracle.test.ts` and `src/lib/Setting/Pages/MemorySettings.structuredMemory.test.ts`
    cover device selection with and without WebGPU.
- `slow`: `pnpm --silent test:agent --tags-filter=slow server/src/tests/transformers.test.ts`
  ([slow-test table](test-harness.md#slow-test-table)).
- `e2e`: `e2e/welcomeAndChatSettings.spec.ts` (custom embedding controls).
- Not tested in a real browser: local Transformers.js inference.

## Known Hazards

### Issues

- Unconfirmed: `gpt2-large-conversational` is listed in `shared/llm/models.ts`, but its model files were not checked on
  the browser mirror or the server's default Transformers host. If absent, selecting it fails during model loading.
- Unconfirmed: both `HypaProcesser` copies use a comparator that returns only `-1` or `0`. The 2026-11-14 measurement
  matched a stable descending sort for 10,000 generated inputs on Node 24, and three sends retrieved the expected top
  three.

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
- No API embedding batch (`HypaProcesser.getEmbeds`, `HypaProcessorV2`) counts tokens before sending, so long inputs can
  exceed provider limits; contextual batches likewise count inputs and chunks, not tokens. Decision: owner, 2026-11-10
  (known-issues review): the provider reports the overflow.
- The custom embedding URL is fetched directly by the server with no local-target restriction. Only an authenticated tab
  writes `hypaCustomSettings`, no card or module supplies the URL, and a local embedding server is a supported setup.
  Decision: owner, 2026-11-10 (known-issues review): the same trust as `/proxy`.

### Gotchas

- `src/ts/process/transformers.ts` `registerOnnxModel` reads members lazily, but `zipFile.ts` `readZipEntry` calls
  `inflateSync` on the tab's main thread; a large deflated ONNX member can block settings interaction during inflation.
- Vector eviction runs on the server thread. See the `server/src/data/vectorCache.ts` header for the byte and
  transaction bounds.
