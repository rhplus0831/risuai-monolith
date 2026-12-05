# Long-Term Memory and Embeddings

## Scope

- Owns: per-chat memory settings, trim confirmation, the SupaMemory, HypaMemory V2/V3 and Hanurai algorithms, the
  embedding processors, the rate limiter, local Transformers.js models, the HypaV3 editor modal, the progress overlay,
  and the embedding playground.
- Start at `shared/chatMemory.ts` for settings, `server/src/prompt/memory/` for send and task execution,
  `src/ts/process/memory/` for tab summary requests and embeddings, and `src/lib/Others/HypaV3Modal.svelte` for the
  editor and its child components. [Embedding processors](#embedding-processors) lists both runtimes and their caches.
- Not here:
  - The `structuredMemory` algorithm → [structured-memory](structured-memory/README.md).
  - The job around the memory step (`server/src/prompt/runner.ts`) →
    [server generation](server-generation.md#prompt-job-execution).
  - Settings UI placement → [settings](settings-i18n.md#pages).

## Files

Each module's header or the JSDoc of the identifiers named holds its rules; read it with the code.

### Algorithms

- `server/src/prompt/memory/{supaMemory,hypav2,hanurai}.ts`: `supaMemory` (including `asHyper` and the stored format),
  `hypaMemoryV2` (including `convertOldToNewHypaV2Data`), and `hanuraiMemory`.
- `shared/memory.ts`: shared HypaV2 and HypaV3 data shapes, `summaryKey` and the job and task merge helpers
  (`mergeHypaV2Write`, `mergeHypaV3Write`, `mergeHypaV3SelectionWrite`).
- `src/ts/process/memory/hypav3.ts`: `summarize` (`SummarizeContext`) for the modal's resummarize and reroll,
  `getCurrentHypaV3Preset`, `HypaV3Settings` and `SerializableSummary`. The modal passes `summarize` the captured chat;
  its comment owns preset and connection resolution and the fallback for callers without a context.
- `src/ts/process/memory/tests/hypav3Oracle.ts` keeps the legacy client composition for fixture checks. Its header
  describes `hypaMemoryV3` (`hypaMemoryV3Main`, `hypaMemoryV3MainExp`, and `HypaProcesserEx`). Sends use the server's
  [HypaV3 parts](#hypav3-parts).
- The tab's HypaV3 local summarizer calls `chatCompletion` in `src/ts/process/webllm.ts` directly.
- `shared/hypaV3Presets.ts`: `createHypaV3Preset` (re-exported by the tab's `hypav3.ts`), `selectedHypaV3Preset`,
  `resolveHypaV3Budget` ([State](#state)).

### Embedding processors

- `src/ts/process/memory/hypamemory.ts`: the tab's V1 embedding engine, used beyond memory ([Coupling](#coupling)):
  `HypaProcesser` (`addText`, `similaritySearchScored`, `getEmbeds`), `HypaModel`, `localModels`, `voyageEmbeds`,
  `similarity`, `cosineSimilarity`, `contextHash`.
- `src/ts/process/memory/tests/hypamemoryv2.ts`: `HypaProcessorV2`, used by the experimental V3 oracle.
- `src/ts/process/memory/contextualEmbedding.ts`: `ContextualEmbeddingProvider`, `isContextModel`, `getContextProvider`.
- `shared/memory.ts` `VOYAGE_CONTEXT_MODELS` and `VOYAGE_EMBEDDING_MODELS` (by `hypaModel` value), with
  `isVoyageContextModel`, `isVoyageEmbeddingModel`, and `voyageKeyMissing`: both copies and the settings options read
  them.
- `shared/taskRateLimiter.ts`: `TaskRateLimiter` and `TaskCanceledError` for server memory and the oracle.
- `src/ts/process/transformers.ts`: the tab's Transformers.js wrappers (`runEmbedding`, `runSummarizer`,
  `runImageEmbedding`, `runVITS`, `runTransformers`).
- `server/src/prompt/embeddings.ts`: the server's embedding port on a per-run `EmbeddingEnv`; its header owns cache,
  provider, and redaction differences from the tab, and the in-flight registry (`shareEmbeddingElements`) that every env
  of one `createEmbeddings` service shares ([Embedding flights](#embedding-flights)).
- `server/src/data/vectorCache.ts`: the server's shared, rebuildable SQLite vector cache (`createVectorCache`).
- `server/src/prompt/{transformers,transformersWorker}.ts`: server-side local models in one child process; their headers
  define queue, loading, and memory limits. The worker's `none` network mode preserves cache reads and restricts fetches
  to loopback without redirects for the send probe.
- `createTransformers` `evictModelCache` keeps model weights under `RISU_TRANSFORMERS_MAX_CACHE_BYTES` (2 GiB) by
  removing the least recently used model directories. It runs after each task and in storage maintenance
  (`server/src/app.ts`) and skips loaded, running and queued models.

### UI

- `src/lib/SideBars/ChatMemoryPanel.svelte` reads the chat-list entry, including for unloaded chats. Both
  `OpenChatPanel.svelte` and `ChatBindingDialog.svelte` mount it. Its preset and connection pickers keep deleted ids
  visible until changed. `src/ts/storage/chatMemory.svelte.ts` supplies `chatMemorySettings`, `setChatMemoryEnabled`,
  `setChatMemoryMode`, `setChatMemoryPreset`, `setChatMemoryProfile`, and `initialChatMemory`.
- `src/lib/Setting/Pages/MemorySettings.svelte`: the Legacy algorithm selector and HypaV3 and Structured Memory
  controls, including the open chat's Plugin-model warning. See [settings](settings-i18n.md#state) for preset targeting.
- The HypaV2 chunk dialog (`src/lib/Others/AlertComp.svelte`) and the SupaMemory text areas
  (`src/lib/SideBars/CharConfig.svelte`) write the whole field with `setChatMeta`. They are read-only while
  `memoryEditorWriteFence` holds: a local send, a followed job, a message lock, a job the live feed lists (a preview
  too), or a chat update not yet read. Both dialog openers skip initializing an absent `hypaV2Data` then. A tab that has
  not heard of another device's job is not fenced.
- The server skips a HypaV2 or SupaMemory metadata field whose base predates a job write of that field
  (`chatMemoryWrites`, stamped in the job's transaction). See [chat store](chat-store.md#server-memory-writes) for the
  notice and readback.
- `src/lib/Others/HypaV3Modal.svelte` and its `src/lib/Others/HypaV3Modal/` children edit a synced `hypaV3Data` copy.
  The modal shares the Structured Memory panel's whole-transcript gate (`memoryTranscriptGate`,
  [the memory panel](structured-memory/read.md#the-memory-panel)): orphan marks, reroll, a connected message's contents
  and translation, and the next summarization target wait for `transcriptComplete` (an expanded connected message shows
  a loading status until then). See [memory writes](#memory-writes) and the comments on `memoryWriteFence` and
  `resolveBulkTargets`.
- `src/lib/Others/HypaV3Modal/taskStatusLine.ts` formats task status. The modal calls `startMemoryTask` and
  `cancelMemoryTask` in `src/ts/process/memoryTasks.svelte.ts`; `showMemoryTaskResult` handles their answers.
- `src/lib/Others/HypaV3Modal/utils.ts`: `processRegexScript` adapts summary messages to the server transform.
- `src/lib/Others/HypaV3Progress.svelte`: the progress overlay mounted by `src/App.svelte`.
- `src/lib/Playground/PlaygroundEmbedding.svelte`: ranks the playground draft with the tab's `HypaProcesser`. Its
  component contract covers credential navigation and draft retention.

## Flows

### Selection, in `assemblePrompt`

`shared/chatMemory.ts` supplies the same rules to assembly, task admission, exports and the tab (including unloaded list
entries). Resolve the chat at the point the algorithm or switch is needed.

- `chatMemoryAlgorithm` honors explicit `structuredMemory` and `hypaV3` chat modes. Missing or malformed modes follow
  the settings selector's `legacyMemoryAlgorithm`: explicit Structured Memory, Hanurai, HypaV2, HypaV3, SupaMemory when
  `supaModelType` differs from `none`, then none.
- `chatMemoryEnabled` gives an explicit chat switch priority. The selected preset's `alwaysToggleOn` can default HypaV3
  or Structured Memory on. The owner's switch is the final fallback. Assembly needs a configured algorithm and an
  enabled switch. See [Structured Memory selection and hand-off](structured-memory/read.md#the-read-path).

### Server

A send's memory step runs in `server/src/prompt/assemble.ts`. The runner and detached task adapt requests, embeddings,
and token counts through `MemoryHost` (`server/src/prompt/memory/host.ts`).

`loadJobScope` captures `chatMemoryProfileId` once, alongside the chat's preset, in `JobScope.memoryProfileId`.
`resolveScopeMemoryModel` resolves it for the fingerprint, blocking reason, task start checks, and writer admission.
Both hosts pass the captured `profileId` to memory-model requests even after a chat refresh, unless a Structured Memory
call names a [stage connection](structured-memory/writer.md#a-writer-run). This covers HypaV3, the Structured Memory
writer and its model-backed tools, and the `subModel` paths of SupaMemory and HypaV2. Fixed completions, local
summarization, embeddings and Lua's own `memory` requests resolve independently. The rebuild cost preview resolves no
model.

A request to a deleted named connection refuses with `missingNamedProfile`. This fails a HypaV3 send or task that calls
it. Work queued before deletion goes stale at the fingerprint check. A Structured Memory gap run leaves the gap and lets
the send continue.

### Server persistence

SupaMemory and HypaV2 write chat metadata at most once per step. Hanurai writes no memory field. HypaV3 checkpoints
summaries before writing selection. A SupaMemory preview, and a HypaV3 preview without the task service, can persist
memory. A HypaV2 preview over the context drops the oldest history while more than two entries remain, never past the
newest nonblank user turn, and makes no summary or embedding. An
[OOC preview](server-generation.md#prompt-job-execution) writes only to its detached chat and refuses with
`oocMemoryAhead` when `supaMemory`, including `asHyper`, finds no cursor in the anchored history.

When history exceeds the context, SupaMemory refuses a stored `hypa:` text and legacy HypaMemory (`asHyper`) refuses a
stored plain SupaMemory text, so neither overwrites the other's summary. An exhausted HypaV2 retry, a blank SupaMemory
answer, or either refusal returns an error before assembly persists memory. See `hypaMemoryV2` for same-window retries
after errors and blank answers and `supaMemory` for cursor handling. Algorithm errors go through the job's `throwError`.
Hanurai's alert raises `SendError` without an inlay error message.

### HypaV3 parts

The server splits V3 into `prepareHypaV3`, `planHypaV3Summaries`, `executeHypaV3Plan`, `selectHypaV3`, `forecastHypaV3`,
and `warmHypaV3Vectors` (`server/src/prompt/memory/hypav3.ts`). Their doc comments own the ledger, planning, checkpoint,
selection, and task-vector contracts. The server's `hypaMemoryV3` composition keeps the legacy fixture results;
production calls the parts. Source validation before a summary save is described under
[summary writers](#summary-writers).

### HypaV3 job modes

`hypaV3Step` in `server/src/prompt/assemble.ts` owns dispatch. With the task service, previews select only and skip
similarity-correction calls. Input jobs either summarize in the job for a tab-bound request or select and hand off due
work. `confirmMemoryGap` asks the owner tab. Its `generate` answer runs an initial pass in the job. With the service
disabled, even previews use the blocking step.

A server WebLLM summary attempt throws `LOCAL_SUMMARIZATION_UNSUPPORTED`. A send needing no new summary can still select
stored ones. A detached task skips with `localSummarization`.

### Summary writers

Jobs and tasks share one per-chat summary writer lease. Each accepted V3 summary is committed separately after checking
its source window against the chat as stored; a failed window and later windows are dropped. The source comments own the
write-skipped and retry outcomes. Decision: HypaV3 Background Memory D15 and D16, [archive](../archived-plan/README.md).

### Background memory task

`server/src/prompt/memory/memoryTasks.ts` `createMemoryTasks` runs detached on `memoryTaskHost.ts`. After the send's
final writes and before `done`, `handOffMemory` submits fresh input for due work or a pending manual start. The task
persists through the [chat store](chat-store.md#server-memory-writes) and warms saved vectors. See
[task routes](server-generation.md#transform-translation-and-memory-routes) and the
[live-update feed](live-update-feed.md). The other task kind is the
[Structured Memory writer](structured-memory/writer.md#the-writer-task), which also runs
[chat rebuilds](structured-memory/rebuild.md#a-run).

A manual Start on an archived group's chat returns 409 `groupArchived`. The tab restores the previous fence and shows
the refusal. A trashed chat refuses Start with 409 `chatTrashed`. Observing trash clears the tab's pending manual start
and fences out its late answer.

Trashing advances the chat's source generation. The trash change reaches the feed before the task's `sourceChanged`
terminal at the trashed revision. `invalidate` cancels older tasks and vector warming and drops their retained input and
waiting manual starts. Restoring the chat needs fresh task input.

The tab's Start and Cancel share a request slot per chat. Start fences before flushing pending resource writes, with a
separate 30 s limit on the flush wait and a 30 s request and body limit after sign-in. A flush timeout restores the
previous fence while the shared save continues. A request timeout frees the slot and leaves Start `uncertain` until feed
reconciliation or a live retry answer. The server answers `running` for a live task. Cancelling nothing is a no-op.

A task checks its kind against the stored algorithm at start and again at window and commit boundaries. A mismatch skips
with `notHypaV3` or `notStructuredMemory`. HypaV3 drains in-flight calls and discards their results. A mode change that
resolves to the same algorithm leaves queued work valid because the fingerprint uses resolved settings.

Detached work refuses Plugin memory models. For Structured Memory it checks named patch and compaction connections too.
An optional automatic chapter skips its own call when its connection uses a Plugin model. See the
[writer task](structured-memory/writer.md#the-writer-task) for recording and page-update fences.

### Progress and the stop control

Job memory work reports `MemoryProgress` (`shared/jobs.ts`) over the [job channel](network-jobs.md#job-channel);
detached tasks report `memoryTask` frames. The owner tab can stop an initial HypaV3 pass after the active window
finishes and saves. `memoryProgressFor` and `legacyProgressShown` in `src/ts/stores.svelte.ts` govern which notice
`src/App.svelte` shows. Ending the job channel clears that job's notices.

### Protection at the final re-check

`assemblePrompt` protects the memory step's tail, including a system message it merges into. This covers HypaV3's
select-only, initial and recovery selections, plus blocking selections that trim uncovered history. HypaV2 protects the
last two entries except the memory card. Structured Memory protects its raw window.

With protected entries, `editRequest` results keep removability only when they unambiguously match a previously
removable entry. Across algorithms, `keptHistory` protects the newest nonblank user turn left after the memory step or
trim, by identity or provenance. It also protects the last history entry with a template. Without a template the last
entry goes to `lastChat` before marking history removable.

The final re-check reserves the reply and chat-reply interception messages. Sends and `previewPrompt` also reserve
offered tools. A messages-only `preview` skips tool listing. The job fails if protected history still exceeds the
budget. See [request accounting](llm-requests.md#limitations).

### The no-memory trim question

For input jobs, when a memory method is configured but the chat's resolved switch is off, a no-memory trim asks before
dropping chat history unless `memoryTrimAck` still applies; a trim that drops only blank history entries (no text, no
multimodals: the final re-check's rule) asks nothing. `preview` and `previewPrompt` trim without asking. The owner sees
`alertSelect` in [the job channel](network-jobs.md#job-channel): enable memory, trim once, or ignore future prompts by
recording `memoryTrimAck`. The runner rechecks the chat's switch before comparing the acknowledgement. An unanswered or
invalid answer ends the job. See [the memory toggle count](#the-memory-toggle-count) and [Limitations](#limitations).

## State

- `shared/sections.ts` maps algorithm, size, model and credential fields to records. The settings view derives Legacy's
  `memoryAlgorithmType` from the flags without saving it. Structured Memory is an explicit selector value.
- `hypaV3Presets` and `hypaV3PresetId` travel in the `hypaV3Presets` record as `{ items, selectedId }`.
  `server/src/data/normalize/collections.ts` owns the empty-list seed and legacy budget mode. See
  [upstream export](backup-sync-hub.md#upstream-database-export) for ratio conversion.
- Per-chat fields: `supaMemoryData`, `hypaV2Data`, `hypaV3Data`, `lastMemory`, `memoryTrimAck` (the owner's
  `supaMemoryOnCount` when the user answered "don't ask again" to the trim question).
- Chat preferences: `memoryEnabled`, `memoryMode`, `memoryPresetId`, `memoryProfileId`. Readers in
  `shared/chatMemory.ts` resolve defaults without rewriting metadata. A missing preset falls back. A connection id is a
  nonempty string used verbatim, including deleted ids ([Server](#server)).
- `loadJobScope` applies the chat's preset to the job's `db.hypaV3PresetId` without changing the stored selection.
  Memory work uses that scoped preset. Editing another preset leaves queued work current. A connection change that
  changes the resolved model fingerprint stales queued work.
- Owner metadata holds the legacy switch `supaMemory` and `supaMemoryOnCount`. See
  [upstream export](backup-sync-hub.md#upstream-database-export) for switch aggregation. Without exported chats,
  `upstreamCharacters` resolves the switch for an empty chat.
- Fresh chats take their active source chat's preferences through `initialChatMemory`, independent of `newChatBinding`.
  They inherit the resolved switch and stored mode, preset and connection from the list entry, with no `memoryTrimAck`.
  A first chat stores no preferences. Copy, branch, import, plugin creation and recovery carry supplied metadata.
  Chat-file import drops preset and connection ids missing here. Recovery and backup restore keep stored ids.
- Stores: `hypaV3ModalOpen`, `hypaV3ProgressStore`, and `memoryProgressStore` (per job). The tab's task status and fence
  mirror is module state in `src/ts/process/memoryTasks.svelte.ts`.
- The process-local `createMemoryTasks` registry keeps each chat's running task, queued input, latest retained input,
  waiting manual start, last terminal status (for 10 minutes), and held summary writer leases. A server restart clears
  the registry and source generations. The next send finds work left open by the stored coverage.

## Coupling

- See [where plugin hooks apply](plugin-sandbox.md#where-plugin-hooks-apply) for detached memory requests, which run
  without plugin hooks. See [server generation](server-generation.md#generation-channels) for the job's hand-off to the
  memory task service.
- Tab HypaV3 summarization uses the request layer or local WebLLM. See `summarizeWithSettings` and
  [request interception](llm-requests.md#limitations) for which memory calls share the request layer.
- The tab's `HypaProcesser` also serves file retrieval in `src/ts/process/files/multisend.ts` and graph memory in
  `src/ts/process/mcp/graphmem.ts`. Internal MCP uses server embeddings.
- Server embeddings also reach `additionalInformations` in `assemblePrompt`, dynamic assets in
  `server/src/prompt/scripts.ts`, Lua similarity and similarity effects. An uncached unknown asset marker can start
  embeddings even without regex scripts. `applyDynamicAssets` owns its output and display stage gates.

## Invariants

### Data and memo values

- `shared/memory.ts` owns shapes and merge identities: runtime `chatMemos` are message-id `Set`s, stored values are
  lists referencing `Message.chatId`; changing ids orphans summaries. Server readers treat missing V3 `summaries` or
  `chatMemos` and V2 `mainChunks` or `chunks` as empty at conversion, without rewriting stored metadata.
- The memory card `memo` values `supaMemory` and `hypaMemory` are special-cased in `assemblePrompt`; do not rename them.

### Memory writes

- Memory reads the selected reroll candidate and leaves the in-place carrier out
  ([server generation](server-generation.md#reroll-in-place)).
- Job and task writes merge against the stored chat. The HypaV2 merge uses chunk identity. SupaMemory gives priority to
  the job's returned summary and cursor, falling back to stored fields. Jobs remove orphaned V3 summaries. Tasks prepare
  without cleanup.
- A checkpoint counts as `committed` only if raw stored `hypaV3Data` keeps the merge. A
  [projection](structured-memory/projection.md#the-tabs-mirror) refusal returns `skipped`. The job reselects from stored
  memory. A task stops saving and reports `writeSkipped`.
- The modal's `memoryWriteFence` covers a local send, a followed job, a known lock, and the task mirror. Keep edit
  controls read-only and preserve pending input during this fence. The copy-save guard undoes a racing edit. See
  [chat store](chat-store.md#server-memory-writes) for terminal revision and hydration rules.
- Local lore uses `loreWriteFenced` in `src/ts/storage/chatFieldDraft.svelte.ts`. Its job fence includes feed-listed
  previews and has no task fence. See [Structured Memory panel edits](structured-memory/read.md#panel-edits) and
  [receipts](structured-memory/read.md#receipts) for their separate edit guards.
- HypaV3 reset captures the chat before confirmation and rechecks selection and fences before writing.

### Deferred stored summaries

With the task service, `deferStored` applies prepared summaries only when the ordinary plan reaches their windows;
replay is approximate, so edits, merges, or later context changes can bring raw history back into the prompt. The task's
lookahead starts at stored coverage and does not defer summaries.

### Token accounting

- Assembly starts with the reply budget in its running count. HypaV3 with a task service and the detached task keep that
  reservation, as does the context meter. HypaV2 and the legacy V3 composition subtract it. SupaMemory and Hanurai use
  the assembly count. The [final re-check](#protection-at-the-final-re-check) reserves the reply in all modes.

### Server and tab copies

- Send-time algorithms and detached memory tasks run on the server. The tab makes summary requests for the modal and has
  live embedding callers outside the send path. The oracle exercises the legacy ratio-mode implementation against the
  frozen fixture. Decision: HypaV3 Background Memory D12, [archive](../archived-plan/README.md).

### Embedding credentials

- A custom embedding URL appends `/embeddings` to its pathname only when needed, preserving its query and fragment.
- Embedding provider credentials stay inside the server embedding layer and its `MemoryHost` boundary; module comments
  own redaction and cache-key rules. Never expose credentials in CBS or Lua values, notices, errors, logs, or cache
  rows.
- A custom embedding endpoint's vector space (`embeddingSpaceKey`) is `endpoint-v2`, a SHA-256 digest of the routing
  URL's protocol, host, path and query entries in order, so endpoints that differ only in a query value such as
  `?model=` never share vectors. Userinfo, the fragment and credential-named query entries never enter it. Vectors
  cached under the former `endpoint-v1` keys are embedded again once.

### Embedding flights

- Concurrent cold embedding work shares upstream calls across jobs, warmers and the writer. One registry per
  `createEmbeddings` service keys in-flight elements by cache generation, a digest of the request without its inputs
  (URL, sent credential, model, `input_type`), logical kind (query, document, contextual group) and element (a text, or
  a whole ordered group). A caller sends only the elements no live flight holds. Query and document flights never share,
  even where the request body is the same.
- Each physical batch owns its `AbortController`: a job abort rejects only that job's wait, and the batch is aborted
  once no flight in it has a waiter. A provider timeout stays an ordinary provider failure. Each waiter gets its own
  vector copies and its own error object (class kept, redacted with the request's credentials and the waiter's keys).
- An env whose generation is not the cache's current one neither joins nor publishes flights. Cache writes stay with
  each waiter under its own generation; the registry keeps no completed result. Local models share below each job's env
  wrappers, so a job's own `runEmbedding` wrapper (local-model refusals, timing) still sees its call.

### The memory toggle count

- Turning a chat's memory on through `setChatMemoryEnabled` or the trim answer removes its `memoryTrimAck` in the same
  metadata operation. Turning it off stores `false`; it never returns the switch to the owner's default. The ack is a
  summary field, so an unloaded chat can invalidate it too.
- `memoryTrimAck` remains effective only while it matches the owner's `supaMemoryOnCount`. Chat toggles and character
  selection leave that count unchanged.
- `applyPluginCharacter` preserves the stored count and adds one only for an off→on change to the same `chaId`; new or
  differently identified records are not counted.

## Recipes

- Add or change a top-level algorithm: the selector in `MemorySettings.svelte`, the fields in `shared/sections.ts` and
  their defaults in the server normalizer, and the branch plus persistence in the server's `assemblePrompt`. Verify the
  `chatMemoryEnabled` gate, `chatMemoryAlgorithm`, and the `legacyMemoryAlgorithm` priority order.
- Add an embedding model: `hypamemory.ts` (`HypaModel`, `localModels`, `getEmbeds`), the server's `embeddings.ts`,
  `transformers.ts` `EmbeddingModel`, and the UI options. A Voyage model is one entry in `VOYAGE_EMBEDDING_MODELS` or
  `VOYAGE_CONTEXT_MODELS` plus its `HypaModel` value; the settings list both tables.
- Add a contextual provider in `contextualEmbedding.ts` and the server's `embeddings.ts`, including the server's grouped
  paths in `HypaProcessorV2` and `HypaProcesserEx.addSummaryChunksContextual`.
- For embedding-model and contextual-provider changes, also follow the server/tab contract in
  `server/src/prompt/embeddings.ts` and the tab's `localModels` comment in `src/ts/process/memory/hypamemory.ts`; update
  the server's corresponding registries, providers, and processor dispatches.
- Change V3 behavior in the server's parts (the job step and the task call them), `HypaV3Settings`,
  `createHypaV3Preset`, and the settings bindings.
  - A memory-relevant setting the task reads also joins `memorySettingsFingerprint` (`server/src/jobs/jobScope.ts`).
  - `createHypaV3Preset` owns validation and defaults, including for imports through server normalization.
    `resolveHypaV3Budget` owns the arithmetic. The oracle keeps its original ratio expressions.
  - Extend `MemoryHost`, the runner and task adapters, and the fixture's `hostOf` together. Check
    `MemoryHost.separatorLimits` and `splitBySeparator` for server regex limits. Invalid separators use double newlines.
    A worker error ends selection before embeddings.
- Add summary metadata: the serializable types in `shared/memory.ts` (with `HypaV3Data`, `Summary`, and `DISPLAY_MODE`),
  `HypaV3Modal/types.ts`, the modal, and its child components. Keep the modal's `$derived`/`$effect.pre` patterns.

## Tests

- Focused:
  - `pnpm --silent test:agent shared/tests/{chatMemory,supaMemoryOnCount}.test.ts src/lib/SideBars/ChatMemoryPanel.test.ts`
    for shared resolution and the per-chat controls.
  - `pnpm --silent test:agent src/ts/process/memory src/ts/process/memoryTasks.test.ts src/lib/Others/HypaV3*.test.ts src/lib/Setting/Pages/MemorySettings.*.test.ts`
    for the tab.
  - `pnpm --silent test:agent server/src/tests/{memory*,hypaV3*,embeddings,vectorCache,transformers}.test.ts` for the
    server.
- `slow`: `pnpm --silent test:agent --tags-filter=slow server/src/tests/{hypaV3Limits,transformers}.test.ts`
  ([slow-test table](test-harness.md#slow-test-table)).
- `e2e`: `e2e/perChatSends.spec.ts` (held SupaMemory step), `e2e/lazyChats.spec.ts` (modal cold-switch smoke),
  `e2e/welcomeAndChatSettings.spec.ts` (custom embedding controls).
- Oracle fixture: `server/src/tests/fixtures/memory/algorithms.json`, never regenerated (its `README.md`).
  `src/ts/process/memory/memoryOracle.test.ts` runs the client against it, `server/src/tests/memoryAlgorithms.test.ts`
  the server ports over a fake host (`hostOf`).
- `createServerContext` overrides: `generationHypaV3SeparatorLimits` replaces the separator limits for jobs and tasks.
  `memoryTasks: "disabled"` removes the runner's task integration and disables manual task requests.
- `createFakeMemoryTasks` (`server/src/tests/memoryJobsHarness.ts`) stands in for the service: hand-offs and leases
  recorded, status and `pendingManual` set by the test.
- `memoryTasks.wiring.test.ts` covers route and feed integration, including trash cancellation ordering. The split task
  suites share `server/src/tests/memoryTasksHarness.ts`.
- Fences: `src/lib/Others/HypaV3Modal.fence.test.ts` and `src/ts/storage/tests/localLoreDraft.fence.test.ts`. Legacy
  editors use `src/lib/Others/AlertComp.test.ts` and `src/lib/SideBars/CharConfig.popupEditor.test.ts`.
- Not tested in a real browser: phone-width chat memory controls, two-tab switch sync, the trim questions, local
  Transformers.js inference, overlay gating, the stop control, the sidebar badge, and the reconnect fence.
- Not tested in upstream: opening an export with the derived character switches.
- Not tested end to end: the runner's completion-key check or its `captionImage` and local-generation wiring.

## Known Hazards

### Issues

- Unconfirmed: `gpt2-large-conversational` is listed in `shared/llm/models.ts`, but its model files were not checked on
  the browser mirror or the server's default Transformers host. If absent, selecting it fails during model loading.
- Unconfirmed: both `HypaProcesser` copies use a comparator that returns only `-1` or `0`. The 2026-11-14 measurement
  matched a stable descending sort for 10,000 generated inputs on Node 24, and three sends retrieved the expected top
  three.

### Limitations

- A raw resource write can change an owner to `type: "group"` under the same id. A send admitted earlier can still hand
  off writer or vector warming work. Its request id keeps the normal
  [replay rules](server-generation.md#generation-admission). Decision: owner, 2026-11-23
  ([archive boundary](../../STRUCTURE.md#data-and-persistence)).
- An old tab that supports only owner switches shows and writes the `supaMemory` default. An old tab without chat modes
  shows the global algorithm for a chat with a stored mode. Either can erase an unknown field via a plugin whole-chat
  write. Reloading brings the tab onto the chat's settings. Decision: owner, 2026-11-12.
- A mode change keeps stored summaries and records for a later change back. A chat entering Structured Memory shows the
  [adopt-or-decline choice](structured-memory/lifecycle.md#the-adoption-choice) when eligible. Decision: Per-Chat Memory
  plan, D10.
- Writers inside a job (record now or the gap run when the tab must serve the model, and a send's own HypaV3 summaries)
  check the chat's algorithm only when admitted; a mode change during that job does not stop them. Detached tasks
  recheck at every window and commit ([Background memory task](#background-memory-task)). Decision: Per-Chat Memory
  plan, D17.
- A message edited after a hand-off invalidates its window and every later one: a chat edited often while a long backlog
  is summarized can restart the backlog more than once (not measured). Decision: HypaV3 Background Memory D15 and D16,
  [archive](../archived-plan/README.md).
- A select-only send leaves out the oldest uncovered history that does not fit the context (the protected tail always
  stays) until a task covers it; a task that fails or is skipped (shown in the modal; a failure also as the gap
  question's `lastTaskError`) leaves the gap for the next send's hand-off or question. Decision: HypaV3 Background
  Memory, "Modes of the V3 step" and D10, [archive](../archived-plan/README.md).
- The catalogued Transformers.js generation models use Node's `fp32` weights and do not load in the browser because they
  publish no `model_quantized.onnx`. Decision: `server/src/prompt/transformersWorker.ts` header.
- `voyageApiKey` and `hypaCustomSettings.key` are in the client-readable `secrets` section: the tab holds them, and the
  job's settings projection holds them. Only `supaMemoryKey` is write-only. The tab's keyed Voyage and custom embedding
  requests go through the `voyage-embeddings`, `voyage-contextual-embeddings`, and `custom-embeddings`
  [auxiliary operations](network-jobs.md#auxiliary-credentials), which add the key on the server; a custom server with
  no key keeps `globalFetch`. Decision: `shared/sections.ts` `secrets`.
- The server and the tab do not share vectors or model files, and their local models can differ in weights revision and
  kernels: a ranking near a tie can differ between the two paths. Decision: `server/src/prompt/embeddings.ts` header.
- The Transformers.js child process has no memory limit of its own; queue caps do not bound running model allocations.
  Decision: `server/src/prompt/transformers.ts` header.
- The no-memory trim question has gaps: the late removable-message cleanup in `assemblePrompt` (`removable`) runs after
  formatting and can still drop history without asking; an unanswered question (a timeout, a lost owner) ends the job
  with an English error, since the server has no localized channel for terminal errors; and a raw record write that
  turns `supaMemory` on does not bump `supaMemoryOnCount`, so a chat's "don't ask again" survives it. Decision: Found
  Issues Decisions (owner, 2026-11-08).
- The `deferStored` replay ([Deferred stored summaries](#deferred-stored-summaries)) approximates the ordinary plan in
  three ways: a lookahead window cut at the protected tail, or an edited or merged summary, is taken whole, up to one
  window early; a stored summary reaching into a grown `queryChatCount` tail is taken where the planner would summarize
  again; past lengths use the current rest-of-prompt size, so a lore swing can move summaries. Prepared summaries can so
  replace messages earlier than vanilla Hypa would. Decision: owner, 2026-10-27 (document, do not change).
- The HypaV3 modal fences local sends, followed jobs and known locks. A different tab can miss that job fence, and a
  plugin's whole-chat result (`applyChatResult`) can bypass it. A whole-field edit that lands after the job can replace
  its summaries. Decision: owner, 2026-11-10 (known-issues review).
- The job's own write keeps a change saved before it. A memory task's writes fence the modal of every connected tab (its
  `memoryTask` frames), but a plugin's whole-chat result that lands after a task's write still replaces its summaries.
  Decision: owner, 2026-11-10 (known-issues review).
- An edit right after a refused final job hydration can still use a stale modal or lore copy: the job fence drops before
  the idle refresh catches up, and a whole-field write can replace the job's data (`chat-store.md`, job hydration and
  idle refresh). Decision: owner, 2026-11-10 (known-issues review).
- Experimental's rate limiter is per execution: no provider-wide allowance across runs or chats. Decision: owner,
  2026-11-10 (known-issues review).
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
- A cancelled recording stays counted against the shared memory-task capacity while a tracked local encode,
  script-worker regex, or Google token count settles; its automatic chapter fetch is aborted at cancel. Decision: owner,
  2026-11-24 (known-issues review): passing the task signal to the counter would also end a running local encode.
- A manual start that landed as waiting for the next send, but whose answer was lost (a timeout included), is not shown
  as waiting until Start is pressed again. Decision: Bounded Client Waits D5, [archive](../archived-plan/README.md).

### Gotchas

- `src/ts/process/transformers.ts` `registerOnnxModel` reads members lazily, but `zipFile.ts` `readZipEntry` calls
  `inflateSync` on the tab's main thread; a large deflated ONNX member can block settings interaction during inflation.
- In `server/src/prompt/memory/memoryTasks.ts`, `endRunning` can publish a pending task's `queued` status after an abort
  callback already publishes it; status consumers must tolerate duplicate `queued` events for one task id.
- Vector eviction runs on the server thread. See the `server/src/data/vectorCache.ts` header for the byte and
  transaction bounds.
- HypaV3's dot products and sorts run on the server thread outside CBS limits. Summary separators use script workers.
  The worker deadline starts at dispatch, so queueing can extend the chunking step beyond its budget.
