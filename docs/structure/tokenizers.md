# Tokenizers

## Scope

- For token counts, tokenizer choice, and the tokenizer playground, start at
  [tokenizer selection and server counting](#tokenizer-selection-and-server-counting) or
  [tab token counting](#tab-token-counting). To add a tokenizer, follow [Recipes](#recipes).
- For provider requests see [LLM requests](llm-requests.md), for the token routes see
  [server generation](server-generation.md#llm-and-token-routes), and for the count field's editors see
  [UI](ui-theming.md#editor-token-counts).

## Files

### Tokenizer selection and server counting

- `shared/tokenizerChoice.ts`: `selectTokenizer` (which family counts a model's text, for the server counter and
  routes), `TabTokenScope`, `tokenizerIdentityKey`, `byName`, `playgroundFamily`.
- `server/src/prompt/tokenizers/index.ts` `Tokenizers` defines `count`, `encode` and `dispose` for both sets.
  `createTokenizers` creates the in-thread set used by workers and standalone tools. This set also supports explicit
  `load` for `loadAll.ts`. `LOADERS` points to the file-backed payloads under `server/assets/token` via
  `server/src/prompt/tokenizers/payloads.ts`. The tiktoken loaders use package data.
- `server/src/prompt/tokenizers/workerHost.ts` `createWorkerTokenizers`, `WorkerTokenizers`, `LONG_TEXT_UNITS`,
  `LONG_WORKER_IDLE_MS`: the server context's set, which sends each `count`, `encode`, or internal `countVoyage` call to
  one of two worker threads (`server/src/prompt/tokenizers/worker.ts`, each owning a `createTokenizers` set plus the
  lazy Voyage embedding loader). An encode answers a `Uint32Array`. `encode` and `count` of the `Tokenizers` type take
  an optional signal.
- `server/src/prompt/tokenizers/voyage.ts` `loadVoyageTokenizer`: loads the vendored Apache-2.0 Voyage embedding
  tokenizer (`server/assets/token/voyage/tokenizer.json`, see `SOURCE.md`) through `loadWebTokenizer`'s shared queue. It
  is separate from `TokenizerFamily` and frozen `browser-ids.json`.
- `server/src/prompt/tokens.ts` `createTokenCounter`, `isTokenizerTextRefusal`, `GOOGLE_COUNT_MAX_CONCURRENT`: the
  server counter; the routes are `server/src/routes/tokens.ts`. `countLocal` is the same choice without any cache and
  without Google's endpoint (a `googleCloud` choice counts with `gemmaSentencePiece`); the streamed reply's output meter
  uses it.
- `server/src/data/tokenCountCache.ts` `createTokenCountCache`: the persistent count cache
  (`save/data/tokenCounts.sqlite`) behind `count`. `server/src/prompt/tokenizers/countVersions.ts`
  `TOKENIZER_COUNT_VERSIONS`, `tokenizerCountIdentity`: each family's count version, part of its key (`tokens.ts`
  `tokenCountKey`).
- `shared/prompt/chatTokens.ts` `ChatTokenCounter`, `ChatTokenHost`, and `shared/prompt/imageTokens.ts` `imageTokens`
  calculate a prompt's tokens on both runtimes. `tokenizeChat` counts one message and excludes its `thoughts` field.
- `shared/contextReport.ts` `ContextReport`: see `input`, `toolSchemas`, `interceptions`, and `tokenScope` for the
  recorded counts and scope.

### Tab token counting

- `src/ts/tokenizer.ts` captures `tabTokenScope` or `jobTokenScope` and keys it with `tokenScopeKey`. Use `countTokens`
  for text, `countTokensInScope` for a captured scope and `ChatTokenizer` for messages. `countTokensBatchInScope` counts
  translator history for input hooks (`src/ts/process/inputHooks.ts`). `countVoyageTokens` and `countVoyageTokensBatch`
  count Voyage embedding batches through `/api/tokens/voyage-count` with a 1,500-entry prefix-keyed LRU.
- `tokenCountInput` captures CBS expansion and scope synchronously. `tokenizeAccurate` expands and counts. Pass reactive
  inputs to `createTokenCountField` in `src/ts/tokenCountField.ts` because the delayed count runs untracked. See
  [editor token counts](ui-theming.md#editor-token-counts).
- `getCharToken` estimates character text and lore for Memory Settings and the developer panel. The panel's
  `getChatToken` counts only the loaded messages, which can be a [chat window](chat-store.md#selection).
- `src/lib/Playground/PlaygroundTokenizer.svelte`: the inspector calls `encodeWithTokenizer` in `src/ts/tokenizer.ts`
  with a name from `tokenizerList` and forwards the count field's cancellation signal. The encode route resolves that
  name with `playgroundFamily`.

## Flows

- `countTokens` sends a captured main-model scope to `/api/tokens/count`. `requestServer` sends the same scope to
  `/api/llm/request`. The server supplies the stored Google key in `tokenScopeFromTab`. The tab loads no tokenizer.
- Without a signal, tab counts deduplicate text within each scope before dispatch. The queue runs up to four chunks
  across scopes, leaving room under the [eight-request server limit](server-generation.md#llm-and-token-routes). A
  failed chunk rejects its own entries and releases its slot. With a signal, a single count owns its request and
  `countTokensBatchInScope` sends unique misses one chunk at a time. See `tokenCountChunks` for byte and text limits.
- `createServerContext` in `server/src/app.ts` shares one counter and worker set between routes and jobs. A text longer
  than `LONG_TEXT_UNITS` (131,072 UTF-16 units) uses the long worker. Texts at or below the threshold use the ordinary
  worker. See `workerHost.ts` for each queue, idle retirement, replacement after failure, disposal, and reconstruction
  of worker errors so the count route can recognize text refusals.
- `createWorkerTokenizers` shares concurrent calls with the same operation, family and text. A `count` and an `encode`
  run separately. Each encode waiter gets its own copy of the ids.
- Both token routes and `jobChatTokenCounter` (prompt assembly and Record now) forward their signals to the counter and
  worker set. A last caller's abort removes queued work before dispatch. For a running local count or encode,
  `createWorkerTokenizers` terminates the long worker or discards the ordinary worker's eventual answer.
  `createTokenCounter` fences cache writes and forwards the shared Google count's signal to its local fallback.
  `countLocal` takes no caller signal.
- Local `count` checks the scalar LRU, then SQLite. A disk hit fills the LRU. A miss requests a scalar from the worker
  and fills both caches. A standalone counter without a disk cache takes the length of the encoded ids. Refusals,
  aborts, Google counts, `encode` and `countLocal` leave the local count caches untouched.
- `createTokenCounter` shares Google calls and their non-200 fallback by text and model. Without a nonblank
  `llmSecrets.google.accessToken`, counts go directly to `gemmaSentencePiece`. Either local fallback marks the entire
  route response `fallback: true`, so the tab returns the counts without caching that batch. Transport errors, timeouts
  and invalid `totalTokens` fail the batch. The `requestGoogleCount` deadline excludes queue time and local fallback.

## State

`useTokenizerCaching` defaults to `true` in `server/src/data/normalize/providers.ts`. It controls only the tab's count
cache and the server's encoded ids.

| Cache                                      | Key                                                       |
| ------------------------------------------ | --------------------------------------------------------- |
| Tab count LRU (1,500 entries)              | Text and scope, SHA-256 above 512 serialized UTF-16 units |
| Server `encode` LRU (byte and entry caps)  | Text and scope                                            |
| Local count LRU and SQLite                 | Digest of `tokenCountKey` (text and family identity)      |
| Google count LRU (validated HTTP 200 only) | Digest of text and model ID                               |

Family identity includes the count version and, for tiktoken, Node's Unicode version. Both server count LRUs use
`countCacheForScans` in `tokens.ts`. One slot holds the latest miss. After eviction, the first LRU hit or matching hint
starts pass tracking so a shorter history can regain its evicted prefix. Hints affect admission only. See
`createTokenCounter` for limits.

Jobs and routes share `save/data/tokenCounts.sqlite` across model changes, imports and restores. See
`createTokenCountCache` for eviction, row limits and I/O failures. Workers load encoders independently, so a family used
on both queues takes memory in both workers. See `createWorkerTokenizers` and `LONG_WORKER_IDLE_MS` for lifetimes.

## Coupling

- [Server generation](server-generation.md#llm-and-token-routes) owns `server/src/routes/tokens.ts`.
- [UI](ui-theming.md#editor-token-counts) indexes the token count field's editors.
- [Chat pipeline](chat-pipeline.md#context-report) owns `shared/contextReport.ts`. The
  [context meter](chat-screen.md#context-meter) matches the job's `tokenScope` with `tokenScopeKey(jobTokenScope())` and
  counts the draft in that scope. Both the meter and the job's `tokenScopeFor` use `pluginTokenizer: "none"`.
- [Iris](global-api.md#iris) estimates its history with its own model and tokenizer override. Its request carries the
  main model's tokenizer scope but supplies an empty `bias` and no `biasString`.
- For changes to the scope sent by `requestServer`, see the [LLM request layer](llm-requests.md#tab-request-layer).
- [Test harness](test-harness.md#fixtures) covers test fixtures.

## Invariants

- Preserve the refusal contract in `isTokenizerTextRefusal` and `src/ts/tokenizer.ts` `dispatchCounts`. The worker's
  error message lets the route return `null` for one text. Other entries resolve and can be cached. The caller of
  `countTokensBatchInScope` sees the whole list reject and later chunks are skipped.
- Tokenization does not follow a per-call `profileId`: a request's tokenizer scope is the main model's (the tab's
  `context.tokenizer`, a job's `tokenScopeFor`), so token biases and bans of a per-call request use the main model's
  tokenizer (translation sends none). Google supplies only counts. With `googleCloud` selected, `encode` uses the local
  `gemmaSentencePiece` fallback for token ids, including biases and strong bans.
- For supported images, `ChatTokenCounter` charges OpenAI Chat formats for user images only. Responses formats also
  count system images. `imageTokenModel` follows the adapter selected on reverse proxy and Ollama Cloud profiles. The
  final prompt budget uses the role after `reformater` applies the profile's system-role replacement. With
  `hasFirstSystemPrompt` alone, only the first message of the leading system block keeps its media. Assembly accounts
  for start interceptions and updates this block as it trims history.

## Recipes

- Add a tokenizer:
  1. Append to `LLMTokenizer` in `shared/llm.ts` and add the matching option in
     `src/lib/Setting/Pages/Advanced/CustomModelsSettings.svelte` for a new catalogue choice. Add its `TokenizerFamily`
     and route it in `shared/tokenizerChoice.ts`. For a selectable name, follow the `selectTokenizer` comment for
     `byName`, `playgroundFamily`, and `tokenizerList`.
  2. Put the payload under `server/assets/token/` and add a `LOADERS` row (`json` or `sentencePiece`), and its
     `TOKENIZER_COUNT_VERSIONS` number (`countVersions.ts`) with a pin in `tokenCountVersions.test.ts`.
  3. If the encoder refuses text, follow the `LOADERS` refusal contract and check both token routes.
  4. Follow the `server/src/tests/fixtures/tokens/README.md` and the family coverage check in `tokens.test.ts`. Check
     the load with `node server/src/prompt/tokenizers/loadAll.ts`.
- Bump the affected family's `TOKENIZER_COUNT_VERSIONS` entry whenever counts can change. See the contract in
  `countVersions.ts` and its pins in `tokenCountVersions.test.ts`.

## Tests

- Focused: `pnpm --silent test:agent src/ts/{tokenizer,tokenCountField}.test.ts src/ts/process/prompt.tokenize.test.ts`
  for the tab, `pnpm --silent test:agent server/src/tests/{token*,imageTokens}.test.ts` for the server.
- `slow`: `pnpm --silent test:agent --tags-filter=slow server/src/tests/{tokenParity,tokenPlainNode}.test.ts`
  ([slow-test table](test-harness.md#slow-test-table)). No tokenizer-focused e2e spec.
- `tokenWorker.test.ts`: scripted worker ports and fake idle timers control queue and retirement ordering. The real
  worker's latch holds posted work until the test releases or terminates it.
- `tokens.test.ts` injects a fetch to control `scheduleGoogleCount`. With eight Google requests held, it aborts the last
  caller of a queued count and retries the same text. It checks the caller's exact abort reason and that the retry runs
  behind work already waiting. Its "shared cold worker calls" block holds a scripted worker port to observe call sharing
  and per-caller aborts.
- `tokenRoutes.test.ts` controls the request disconnect and holds token work to observe the signal.
- `tokenCountCache.test.ts` checks row counts through a read-only connection to its temporary SQLite file and injects a
  clock and trim budget. A SQLite trigger interrupts startup trimming to check committed rows and recovery on reopen.
  `tokenCountVersions.test.ts` pins the family counts used for cache versioning.
- Token fixtures: `server/src/tests/tokenFixtures.ts` loads the frozen ids in `fixtures/tokens/browser-ids.json` for the
  tokenizer tests ([test fixtures](test-harness.md#fixtures)).
- `tokenPlainNode.test.ts` runs cold loads and `loadAll` checks through `server/src/tests/plainNode.ts`. `runNode` uses
  the test's abort signal and waits for the child process and both output streams to close before cleanup.

## Known Hazards

### Limitations

- Auxiliary bias strings follow the [main-model scope](#invariants). Decision: `shared/llm/request.ts` `tokenizer`.
- A legacy plugin `custom` tokenizer counts with `cl100k_base` on screen and for `/api/llm/request` calls using the
  tab-supplied scope. Job prompt counts use `pluginTokenizer: "none"` and `o200k_base`. Its `tokenizerFunc` is never
  called, and delayed on-screen counts do not track the plugin tokenizer map. Decision: Server Tokenizer D1 and Combine
  Audit Fixes, [archive](../archived-plan/README.md).
- The `gemma` family loads the vendored Gemma 4 tokenizer (`server/assets/token/gemma/tokenizer.json`,
  `TOKENIZER_COUNT_VERSIONS.gemma = 2`). `gemmaSentencePiece` remains on `gemma/tokenizer.model` for failed Google count
  fallbacks.
- Tiktoken's long-piece split can change counts. See `server/src/prompt/tokenizers/tiktoken.ts` `loadTiktoken` for the
  byte cap and the native package fallbacks. The other families run their encoders directly. Decision: owner,
  2026-11-15.
- The worker threshold only routes work. Local counts have no deadline or per-text length cap within the
  [route limits](server-generation.md#llm-and-token-routes). An ordinary count waits behind earlier ordinary work,
  including expensive texts below the threshold. See the
  [timing measurements](../reports/measurements/server/tokenizer-worker-2026-11-22.md#the-plans-in-process-figures).
  Decision: Tokenizer Worker D4 and D10 (owner, 2026-11-22).
- Some server counts pass no caller signal: memory tasks (`memoryTaskHost`, `memoryTasks`), Lua bindings, the
  translation runner, `tokenizeNum` encodes for biases and emotion mode, and the output meter's `countLocal`. Stopping
  their job or task can hold a worker or Google slot until counting ends. Job prompt counts, Record now, token routes,
  tool-schema counts and `savedSceneBudget` pass signals. See
  [deferred work](../backlog/deferred-work.md#tokenizer-worker). Decision: Tokenizer Worker Q3 (owner, 2026-11-22).
- Multimodal counts are estimates. See `shared/prompt/imageTokens.ts` for the GPT-4o image fallback and when
  `NON_IMAGE_TOKENS` applies. Decision: owner, 2026-11-10 (known-issues review).

### Gotchas

- Stored counts follow `TOKENIZER_COUNT_VERSIONS`, not the code: a change to a family's counts that its pins in
  `tokenCountVersions.test.ts` do not catch keeps serving the old counts from `save/data/tokenCounts.sqlite` until its
  number is bumped (or the file is deleted).
- Each in-thread `createTokenizers` set loads its own families. The web-tokenizer module is shared within a thread.
  Preserve the factory queue in `loadWebTokenizer`. Disposing a set does not guarantee that memory returns to the OS.
