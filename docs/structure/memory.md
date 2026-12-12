# Long-Term Memory

## Scope

Start at `shared/chatMemory.ts` for per-chat settings, `server/src/prompt/memory/` for SupaMemory, HypaMemory V2/V3,
Hanurai and background tasks, or `server/src/prompt/runner.ts` for trim and gap questions. This guide also covers the
rate limiter, tab summaries, HypaV3 editor and progress overlay.

See [embeddings](embeddings.md) for vector caches and local Transformers.js models,
[structured-memory](structured-memory/README.md) for `structuredMemory`,
[server generation](server-generation.md#prompt-job-execution) for the surrounding job and
[settings](settings-i18n.md#pages) for UI placement.

## Files

### Algorithms

- `server/src/prompt/memory/{supaMemory,hypav2,hanurai}.ts`: `supaMemory` (including `asHyper` and the stored format),
  `hypaMemoryV2` (including `convertOldToNewHypaV2Data`), and `hanuraiMemory`.
- `shared/legacyHypa.ts` handles legacy HypaMemory checkpoints, branch selection and expansion for editors and exports.
- `shared/memory.ts`: shared HypaV2 and HypaV3 data shapes, `summaryKey` and the job and task merge helpers
  (`mergeHypaV2Write`, `mergeHypaV3Write`, `mergeHypaV3SelectionWrite`).
- `src/ts/process/memory/hypav3.ts` exports `summarize` (`SummarizeContext`), `getCurrentHypaV3Preset` and
  `SerializableSummary`. The modal captures the chat, plugin context and abort signal for resummarize and reroll.
  Cancel, replacement and unmount abort the request and suppress late results.
- `src/ts/process/memory/tests/hypav3Oracle.ts` keeps the legacy client composition for fixture checks. Its header
  describes `hypaMemoryV3` (`hypaMemoryV3Main`, `hypaMemoryV3MainExp`, and `HypaProcesserEx`). Sends use the server's
  [HypaV3 parts](#hypav3-parts).
- `src/ts/process/webllm.ts` serializes `chatCompletion` and `unloadEngine` (queued on modal teardown). Interrupting
  generation releases the engine before the queue advances. A switch clears the cache before unloading so the next
  request can load either model even if the switch failed.
- `shared/hypaV3Presets.ts`: `createHypaV3Preset` (re-exported by the tab's `hypav3.ts`), `selectedHypaV3Preset`,
  `resolveHypaV3Budget` ([State](#state)).
- `src/ts/process/memory/tests/hypamemoryv2.ts`: `HypaProcessorV2`, used by the experimental V3 oracle.
- `shared/taskRateLimiter.ts`: `TaskRateLimiter` and `TaskCanceledError` for server memory and the oracle.
  `executeBatch` returns individual task results in input order, including errors for cancelled tasks.

### UI

- `src/lib/SideBars/ChatMemoryPanel.svelte` reads the chat-list entry, including for unloaded chats. Both
  `OpenChatPanel.svelte` and `ChatBindingDialog.svelte` mount it. Its preset and connection pickers keep deleted ids
  visible until changed. `src/ts/storage/chatMemory.svelte.ts` supplies `chatMemorySettings`, the `setChatMemory*`
  writers and `initialChatMemory`.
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
  [the memory panel](structured-memory/panel.md#the-memory-panel)): orphan marks, reroll, a connected message's contents
  and translation, and the next summarization target wait for `transcriptComplete` (an expanded connected message shows
  a loading status until then). See [memory writes](#memory-writes) and the comments on `memoryWriteFence` and
  `resolveBulkTargets`.
- The modal shows missing or malformed `summaries` and `chatMemos` lists as empty without saving on open. Search
  temporarily reveals a filtered match and expands connected messages for an ID match. Covered IDs use
  [the message index](chat-store.md#by-id-ops). On an external update, `reuseRows` keeps matching rows without previews
  mounted. The new copy still has fresh summary objects for delete confirmations and bulk actions. Reroll status text
  stays read-only. Only a successful preview can be edited, translated or applied to the summary.
- `src/lib/Others/HypaV3Modal/taskStatusLine.ts` formats task status and `memoryTaskActionNotice`. The modal calls
  `startMemoryTask` and `cancelMemoryTask` in `src/ts/process/memoryTasks.svelte.ts`; `showMemoryTaskResult` handles
  their answers. `ContextMeter.svelte` and `StructuredMemoryPanel.svelte` also call `cancelMemoryTask` for live tasks.
- `src/lib/Others/HypaV3Modal/utils.ts`: `processRegexScript` adapts summary messages to the server transform.
- `src/lib/Others/HypaV3Progress.svelte`: the progress overlay mounted by `src/App.svelte`.

## Flows

### Selection, in `assemblePrompt`

`shared/chatMemory.ts` resolves two independent choices for assembly, task admission, exports and the tab, including
unloaded list entries. Assembly needs a configured algorithm and an enabled switch.

- `chatMemoryAlgorithm` maps `structuredMemory` to itself and `hypaV3` to `hypaMemoryV3`. Legacy unsets `memoryMode`.
  Absent or malformed modes follow `legacyMemoryAlgorithm` in order of priority, from explicit Structured Memory to
  Hanurai, HypaV2, HypaV3, SupaMemory (when `supaModelType` differs from `none`) and finally none.
- `chatMemoryEnabled` honors either boolean in `memoryEnabled`. Otherwise the selected preset's `alwaysToggleOn` can
  enable HypaV3 or Structured Memory, then the owner's `supaMemory` supplies the fallback. See
  [Structured Memory selection and hand-off](structured-memory/read.md#the-read-path).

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

SupaMemory and HypaV2 on `subModel`, plus server and tab HypaV3, use `summaryMessages` in `shared/memory.ts`. ChatML and
CBS parse the prompt before each `{{slot}}` receives the literal transcript. A plain prompt stays a separate system
message.

SupaMemory and HypaV2 keep imported `supaModelType` values. When a new summary is needed, `resolveSupaModel` in
`server/src/prompt/memory/supaModel.ts` accepts `distilbart`, `subModel` and `instruct35`. For any other value, the
algorithm returns an error directing the user to Settings > Memory before any summary request or memory write.

Hanurai returns the empty memory card without indexing chats when the history and its reservation fit. Hanurai, HypaV2
and standard HypaV3 batch recent queries through `getCachedQueries` and score them in their original order.

A request to a deleted named connection refuses with `missingNamedProfile`. This fails a HypaV3 send or task that calls
it. Work queued before deletion goes stale at the fingerprint check. A Structured Memory gap run leaves the gap and lets
the send continue.

### Server persistence

SupaMemory and HypaV2 write chat metadata at most once per step. Hanurai writes no memory field. HypaV3 checkpoints
summaries before writing selection. Assembly skips the final metadata write when the merged fields match storage.

SupaMemory previews can save summaries. HypaV2 previews make no summary, embedding or memory write. Over budget they
drop the oldest history while more than two entries remain, stopping at the newest nonblank user turn. See
[HypaV3 job modes](#hypav3-job-modes) for preview selection. An [OOC preview](server-generation.md#prompt-job-execution)
writes only to its detached chat and refuses with `oocMemoryAhead` when `supaMemory`, including `asHyper`, finds no
cursor in the anchored history.

Over budget, SupaMemory refuses stored `hypa:` text and legacy HypaMemory (`asHyper`) refuses plain SupaMemory text.
Both resume **at** the first unsummarized message. `cursorIndex` checks stored positions so a disabled cursor resumes at
its next eligible message. Without a successor it preserves the cursor and summary. A new chunk may exceed its size
limit to take an oversized first entry of any role or a greeting without an id. It must leave a message id for the next
cursor. If consolidation cannot make history fit and no boundary exists, the step fails without a write.

Legacy HypaMemory keeps every cursor in its newest-first `hypa:` array. On a summary write an older checkpoint whose
chunks exactly match the beginning of a newer full row can store `hypaPrefix` and an empty `hypa` array. Its chunks are
that many entries from the nearest newer full row. A branch restores a lost source before trimming cursors. The text
editor, chat files and compatible database exports expand these prefixes into independent arrays.

SupaMemory strips provider `<Thoughts>` blocks from `subModel` answers before checking or storing summaries. HypaV2
removes `<Thoughts>` blocks, tool records and inlay markers from each provider's answer. It retries the same window
after an error or a reply without visible text. A blank SupaMemory answer, either format refusal, or an exhausted HypaV2
retry returns an error before assembly persists memory. Algorithm errors go through the job's `throwError`. Hanurai's
alert raises `SendError` without an inlay error message.

### HypaV3 parts

The server splits V3 into `prepareHypaV3`, `planHypaV3Summaries`, `executeHypaV3Plan`, `selectHypaV3`, `forecastHypaV3`,
and `warmHypaV3Vectors` (`server/src/prompt/memory/hypav3.ts`). Their doc comments own the ledger, planning, checkpoint,
selection, and task-vector contracts. Jobs and tasks supply a required checkpoint. Execution reports only the accepted
prefix of windows, even when an experimental request finishes out of order. Source validation before a summary save is
described under [summary writers](#summary-writers).

### HypaV3 job modes

`hypaV3Step` in `server/src/prompt/assemble.ts` dispatches the job. Without the task service even previews block and can
save new summaries. With it, previews select only. They skip similarity correction but can retrieve vectors and write
selection metrics or orphan cleanup through `mergeHypaV3SelectionWrite`.

For input jobs a Plugin memory model or request trigger requires blocking. Otherwise a gap over `gapConfirmTokens` can
offer an initial run. `confirmMemoryGap` skips the question while a task is queued or running. Dismissal, timeout and
disconnect continue the send. Stopping the initial run leaves later steps of that job in selection-only mode even if
they would otherwise block. Compare [the no-memory trim question](#the-no-memory-trim-question).

Both implementations skip embeddings and correction after splitting if all candidates fit the Similar allocation
(chronological indices) or none fit. Ranking still runs if it can change the modal's Similar and Random chips, even when
the combined allocations cover every summary. The browser fixture keeps ranked indices.

With a local WebLLM summarization model, Memory Settings disables Similarity Correction and the gap threshold but keeps
their saved values. Standard selection searches stored summaries using recent messages alone. Select-only sends trim
uncovered history without asking to generate summaries or forecasting background work. A detached task skips with
`localSummarization`. A blocking run that needs a new summary still fails with `LOCAL_SUMMARIZATION_UNSUPPORTED`.

### Summary writers

Jobs and tasks share a per-chat summary writer lease. When sources align, `beginValidation` reads and indexes the
current chat once per window, including token-only windows. `settleWindow` checks the accepted prefix and new window
against that view. The execution drops the first invalid window and everything after it. Earlier commits stand because
each summary saves separately. See HypaV3 Background Memory D15 and D16 in the [archive](../archived-plan/README.md).

### Background memory task

`server/src/prompt/memory/memoryTasks.ts` `createMemoryTasks` runs detached on `memoryTaskHost.ts`. After the send's
final writes and before `done`, `handOffMemory` transfers its detached input for due work or a pending manual start.
Other `handOff` callers retain their input by default and the service queues a copy. The task persists through the
[chat store](chat-store.md#server-memory-writes) and warms saved vectors. See
[task routes](server-generation.md#translation-and-memory-routes) and the [live-update feed](live-update-feed.md). The
other task kind is the [Structured Memory writer](structured-memory/writer.md#the-writer-task), which also runs
[chat rebuilds](structured-memory/rebuild.md#a-run).

HypaV3 keeps the pre-step history and stored source texts for a possible hand-off. Formatting and request edits use
separate copies of retained entries. Only a window validation or a hand-off computes the source hashes.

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

At admission, `startChecks` resolves the switch, algorithm and model on a fresh scope. At window and commit boundaries
HypaV3 checks for explicit `memoryEnabled: false` (`memoryOff`) and a changed algorithm (`notHypaV3`).
`requireStructured` rechecks the algorithm for Structured Memory (`notStructuredMemory`). Both use
`server/src/prompt/memory/storedAlgorithm.ts`. A mode change resolving to the same algorithm leaves queued work valid
because `memorySettingsFingerprint` hashes resolved settings. See the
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

With a configured algorithm and the chat switch off, input jobs ask before trimming history with text (even whitespace)
or multimodals. `preview` and `previewPrompt` trim silently. `confirmMemoryTrim` rechecks the switch before comparing
`memoryTrimAck`. Unless the acknowledgement applies, the owner's `alertSelect` in
[the job channel](network-jobs.md#job-channel) offers to enable memory, trim once or record `memoryTrimAck` to ignore
future prompts. A missing or invalid answer ends the job. See [the memory toggle count](#the-memory-toggle-count) and
[Limitations](#limitations).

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
- The algorithms and tasks embed through [embeddings](embeddings.md#embedding-processors), which owns the vector cache,
  the [embedding credentials](embeddings.md#embedding-credentials) and the
  [embedding flights](embeddings.md#embedding-flights).

## Invariants

### Data and memo values

- `shared/memory.ts` owns shapes and merge identities: runtime `chatMemos` are message-id `Set`s, stored values are
  lists referencing `Message.chatId`; changing ids orphans summaries. Server readers treat missing V3 `summaries` or
  `chatMemos` and V2 `mainChunks` or `chunks` as empty at conversion, without rewriting stored metadata. V2 also treats
  a legacy `chatMemos` of `{}` as empty. Malformed lists and entries stop the step with an error before any summary
  request or memory write.
- The memory card `memo` values `supaMemory` and `hypaMemory` are special-cased in `assemblePrompt`; do not rename them.

### Memory writes

- Memory reads the selected reroll candidate and leaves the in-place carrier out
  ([server generation](server-generation.md#reroll-in-place)).
- Job and task writes merge against the stored chat. The HypaV2 merge uses chunk identity. SupaMemory gives priority to
  the job's returned summary and cursor, falling back to stored fields. Jobs remove orphaned V3 summaries unless
  `preserveOrphanedMemory` is on. Tasks prepare without cleanup.
- HypaV3 resumes after the furthest covered message in transcript order, including after nonadjacent merges. The modal
  uses this order to show the next summarization target. With `preserveOrphanedMemory`, it keeps each summary and its
  original ids, resuming at the start of history if no sources survive. Only the stored chat can establish deletion. A
  shorter task input missing an eligible boundary still goes stale.
- A checkpoint counts as `committed` only if raw stored `hypaV3Data` keeps the merge. A
  [projection](structured-memory/projection.md#the-tabs-mirror) refusal returns `skipped`. The job reselects from stored
  memory. A task stops saving and reports `writeSkipped`.
- The modal's `memoryWriteFence` covers a local send, a followed job, a known lock, and the task mirror. Keep edit
  controls read-only and preserve pending input during this fence. The copy-save guard undoes a racing edit. See
  [chat store](chat-store.md#server-memory-writes) for terminal revision and hydration rules.
- Local lore uses `loreWriteFenced` in `src/ts/storage/chatFieldDraft.svelte.ts`. Its job fence includes feed-listed
  previews and has no task fence. See [Structured Memory panel edits](structured-memory/panel.md#panel-edits) and
  [receipts](structured-memory/read.md#receipts) for their separate edit guards.
- HypaV3 reset captures the chat before confirmation and rechecks selection and fences before writing.
- HypaV3 validates the greeting from the [effective character](server-generation.md#effective-character), including a
  pinned snapshot. The owner's memory switch and count stay on the head. Keep `readCurrent` in `memoryTasks.ts` and the
  runner's `memoryJob.readSource` in step with [assembly](server-generation.md#prompt-job-execution). Both omit a
  `firstMessageDisabled` greeting. Changing the flag invalidates a window containing or immediately following it.

### Deferred stored summaries

With the task service, `deferStored` applies prepared summaries only when the ordinary plan reaches their windows;
replay is approximate, so edits, merges, or later context changes can bring raw history back into the prompt. The task's
lookahead starts at stored coverage and does not defer summaries.

### Token accounting

- `prepareHypaV3` clamps the recent and similar memory ratios to [0, 1] before checking their sum and reserving tokens
  for selection. The stored preset stays unchanged.
- Assembly starts with the reply budget in its running count. HypaV3 with a task service and the detached task keep that
  reservation, as does the context meter. HypaV2 and the legacy V3 fixture subtract it. SupaMemory and Hanurai use the
  assembly count. The [final re-check](#protection-at-the-final-re-check) reserves the reply in all modes.

### Server and tab copies

- Send-time algorithms and detached memory tasks run on the server. The tab makes summary requests for the modal and has
  live embedding callers outside the send path. The oracle exercises the legacy ratio-mode implementation against the
  frozen fixture. Decision: HypaV3 Background Memory D12, [archive](../archived-plan/README.md).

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
- Change V3 behavior in the server's parts (the job step and the task call them), `HypaV3Settings`,
  `createHypaV3Preset`, and the settings bindings.
  - A memory-relevant setting the task reads also joins `memorySettingsFingerprint` (`server/src/jobs/jobScope.ts`).
  - `createHypaV3Preset` owns validation and defaults, including for imports through server normalization. Experimental
    concurrency and requests per minute must be positive integers. Invalid values take their defaults.
    `resolveHypaV3Budget` owns the arithmetic. The oracle keeps its original ratio expressions.
  - Extend `MemoryHost`, the runner and task adapters, and the fixture's `hostOf` together. Check
    `MemoryHost.separatorLimits` and `splitBySeparator` for server regex limits. Small summaries split locally on the
    default double newline. Custom patterns run on script workers. Jobs and tasks reuse successful small splits by
    separator and summary text in the [shared regex cache](server-generation.md#process-memory). Invalid patterns fall
    back to double newlines. A worker error ends selection before embeddings.
- To add summary metadata, update the serializable types in `shared/memory.ts` alongside `HypaV3Data` and `Summary`,
  `HypaV3Modal/types.ts`, the modal, and its child components. Keep the modal's `$derived`/`$effect.pre` patterns.

## Tests

- Focused:
  - `pnpm --silent test:agent shared/tests/{chatMemory,supaMemoryOnCount}.test.ts src/lib/SideBars/ChatMemoryPanel.test.ts`
    for shared resolution and the per-chat controls.
  - `pnpm --silent test:agent src/ts/process/memory src/ts/process/{memoryTasks,webllm}.test.ts src/lib/Others/HypaV3*.test.ts src/lib/Setting/Pages/MemorySettings.*.test.ts`
    for the tab.
  - `pnpm --silent test:agent server/src/tests/{memory*,hypaV3*,assemble,assemble.hypaMemory}.test.ts` for server
    algorithms, tasks, trim and gap questions, preview behavior and resuming after an oversized greeting.
- `slow`: `pnpm --silent test:agent --tags-filter=slow server/src/tests/hypaV3Limits.test.ts`
  ([slow-test table](test-harness.md#slow-test-table)).
- `e2e/perChatSends.spec.ts` checks the stage indicator when switching between a held SupaMemory step and a streaming
  reply. `e2e/lazyChats.spec.ts` keeps the HypaV3 modal open across a cold chat switch.
- Keep `server/src/tests/fixtures/memory/algorithms.json` frozen (see its `README.md`).
  `src/ts/process/memory/memoryOracle.test.ts` uses only the client HypaV3 cases from this fixture and separately checks
  the modal's named memory connection. `server/src/tests/memoryAlgorithms.test.ts` checks every algorithm on a fake host
  (`hostOf`). `server/src/tests/hypaV3Fixture.ts` runs the checkpoint executor with browser error timing and token
  accounting.
- `createServerContext` overrides: `generationHypaV3SeparatorLimits` replaces the separator limits for jobs and tasks.
  `memoryTasks: "disabled"` removes the runner's task integration and disables manual task requests.
- `server/src/tests/memoryJobsHarness.ts` runs jobs against local providers. `job` follows the owner socket and can
  answer questions and plugin callbacks. `createFakeMemoryTasks` records hand-offs and leases and lets tests set status
  and `pendingManual`.
- `server/src/tests/memoryTasksHarness.ts` supplies a fresh store, a controlled clock and scripted summary and embedding
  providers. `memoryTasks.wiring.test.ts` covers the routes, feed and trash cancellation order.
- `src/ts/process/memoryTasks.test.ts` checks `startMemoryTask` timeouts during saves and requests, and fences across
  reconnects. `src/lib/Others/HypaV3Progress.test.ts` mounts `App` to check overlay selection and the job and run IDs
  sent by Stop.
- Fences: `src/lib/Others/HypaV3Modal.fence.test.ts` and `src/ts/storage/tests/localLoreDraft.fence.test.ts`. Legacy
  editors use `src/lib/Others/AlertComp.test.ts` and `src/lib/SideBars/CharConfig.popupEditor.test.ts`.
- Not tested in a real browser: phone-width chat memory controls, two-tab switch sync, the trim questions, overlay
  gating, the stop control, the sidebar badge, and the reconnect fence.
- Not tested in upstream: opening an export with the derived character switches.
- Not tested end to end: the completion-key check, actual image inference or local generation.

## Known Hazards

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
- In-job writers (tab-dependent Record now and gap runs, a send's own HypaV3 summaries) check the algorithm only at
  admission. A later mode change leaves them running. [Detached tasks](#background-memory-task) recheck at each window
  and commit. Decision: Per-Chat Memory plan, D17.
- Editing a message after hand-off invalidates its window and every later one. Frequent edits can restart a long backlog
  repeatedly (unmeasured). Decision: HypaV3 Background Memory D15 and D16, [archive](../archived-plan/README.md).
- A select-only send leaves out the oldest uncovered history that does not fit the context and keeps the protected tail.
  A failed or skipped task leaves the gap for the next send. The modal shows the task outcome. The gap question, when
  available, includes a failure's `lastTaskError`. See [HypaV3 job modes](#hypav3-job-modes) for local models. Decision:
  HypaV3 Background Memory, "Modes of the V3 step" and D10, [archive](../archived-plan/README.md).
- After formatting, `assemblePrompt` can drop `removable` history without a trim question. A timeout or lost owner
  during the question ends the job in English because terminal errors lack a localized channel. A raw write enabling
  `supaMemory` leaves `supaMemoryOnCount` and the chat's "don't ask again" intact. Decision: Found Issues Decisions
  (owner, 2026-11-08).
- [Deferred summaries](#deferred-stored-summaries) can replace history early. `deferStored` takes whole summaries up to
  one window early after edits, merges or a lookahead window cut at the protected tail. It reuses a summary extending
  into a larger `queryChatCount` tail where the ordinary planner would summarize again. Replay estimates past lengths
  with the current prompt size, so a lore change can shift the boundary. Decision: owner, 2026-10-27 (document, do not
  change).
- Jobs merge earlier edits, but another tab can miss a [job fence](#memory-writes) and replace summaries with a later
  whole-field edit. A task fences every connected modal via `memoryTask` frames. A plugin whole-chat result
  (`applyChatResult`) bypasses both fences and can overwrite either writer's summaries. Decision: owner, 2026-11-10
  (known-issues review).
- An edit right after a refused final job hydration can still use a stale modal or lore copy: the job fence drops before
  the idle refresh catches up, and a whole-field write can replace the job's data (`chat-store.md`, job hydration and
  idle refresh). Decision: owner, 2026-11-10 (known-issues review).
- Experimental's rate limiter is per execution: no provider-wide allowance across runs or chats. Decision: owner,
  2026-11-10 (known-issues review).
- A cancelled recording stays counted against the shared memory-task capacity while a tracked local encode,
  script-worker regex, or Google token count settles; its automatic chapter fetch is aborted at cancel. Decision: owner,
  2026-11-24 (known-issues review): passing the task signal to the counter would also end a running local encode.
- A manual start that landed as waiting for the next send, but whose answer was lost (a timeout included), is not shown
  as waiting until Start is pressed again. Decision: Bounded Client Waits D5, [archive](../archived-plan/README.md).

### Gotchas

- In `server/src/prompt/memory/memoryTasks.ts`, `endRunning` can publish a pending task's `queued` status after an abort
  callback already publishes it; status consumers must tolerate duplicate `queued` events for one task id.
- HypaV3's dot products and sorts run on the server thread outside CBS limits. A summary separator's worker deadline
  starts at dispatch. Queueing and startup count toward the cumulative 5,000 ms chunking budget. A split returning at or
  past that budget fails selection and the send, even if the worker met its own deadline.
