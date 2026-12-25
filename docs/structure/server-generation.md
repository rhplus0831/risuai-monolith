# Server generation: jobs, channels, LLM and token routes

## Scope

Start here for generation jobs, owner and viewer sockets, handoff, command jobs, reply persistence, completion Web Push
holds and token routes.

- [Chat pipeline](chat-pipeline.md) owns the tab's send lifecycle and prompt semantics. [LLM requests](llm-requests.md)
  owns adapters and request interception. [Memory](memory.md) and [translation](translation.md) own their jobs.
- [Network jobs](network-jobs.md) owns the tab socket and remote host. The separate
  [live-update feed](live-update-feed.md) broadcasts progress to all connected tabs. For server rendering, see
  [display transforms](cbs-rendering/transforms.md).

## Files

### Runtime modules

- `server/src/jobs/generationJobs.ts` (`createGenerationJobs`) owns admission (`create`, `requestFingerprint`,
  `lookupRequest`, `cancel`), the chat slot (`current`, `stop`), sockets (`handleUpgrade`, `attach`, `takeover`), writes
  (`writeAsJob`, `diffChat`, `hydrateAll`) and failures (`markFailure`, `failureOf`, `errorTerminal`). See
  `JOB_MAX_DURATION_MS`, `JOB_ABORT_GRACE_MS`, `OWNER_SILENT_MS`, `OWNER_ABSENT_MS`, `JOB_DONE_GRACE_MS` for clocks.
- `shared/jobs.ts` defines the wire contract. `server/src/jobs/channel.ts` (`createChannelHub`, `parseGenerationHooks`)
  handles questions and callbacks. `server/src/jobs/commandRunner.ts` dispatches jobs (`createGenerationRunner`,
  `runCommand`, `finishCommand`). `server/src/jobs/runSetup.ts` binds script services and budgets (`createRunSetup`,
  `JobRunState`, `asScript`, `createDetachedRunSetup`).
- `server/src/jobs/{jobScope,chatBinding,loreOverrides,generationLock,cbsHost,chatResult}.ts` cover scoped reads
  (`loadJobScope`), binding (`checkChatBinding`), orphaned overrides (`readOrphanedOverrideEntries`), reply locks
  (`createGenerationLock`), CBS (`createJobCbsHost`) and trigger edits (`applyTriggerChat`).
- `server/src/jobs/effectiveCharacter.ts` resolves the [effective character](#effective-character)
  (`resolveEffectiveCharacter`, `overlayPinnedVersion`).
- `server/src/prompt/runner.ts` runs `runPromptJob`, `runPromptSend` and `createJobMemoryHost`.
  `server/src/prompt/outputMeter.ts` meters streamed tokens on a 1 s cadence with a 5 s recent rate
  (`createOutputMeter`, `OUTPUT_COUNT_INTERVAL_MS`, `OUTPUT_RATE_WINDOW_MS`). `server/src/prompt/assemble.ts` builds the
  prompt (`assemblePrompt`, `AssemblyHost`).
- `server/src/prompt/{commands,scripts,triggers,postProcess,thoughts}.ts` supply `createCommandExecutor`,
  `createScriptProcessor`, `createSharedScriptCache`, `runLuaEdit`, `createTriggerRuntime`, `runEmotionMode` and
  `stripThoughtsBlock`.
- `server/src/prompt/memory/structured/{recordJob,testRun,flushJob,chapters,threadReview,compactPreview,rebuild}.ts`
  handle [Structured Memory commands](structured-memory/README.md), including
  [`runMemoryFlush`](structured-memory/page-updates.md#flushing-without-a-window).
- `server/src/data/generationReceipts.ts` stores [receipts](#job-receipts) (`createGenerationReceipts`).
  `server/src/jobs/jobTiming.ts` captures [timings](diagnostics.md#flows) (`createJobTiming`, `meteredDeps`).

### Generation routes

`server/src/routes/generations.ts` (`registerGenerationRoutes`) documents JWT, the limiter, `no-store`, route bodies,
[epoch requirements](server-resources.md#epoch-and-response-rules) and statuses.

- `POST /api/generations` and `POST /api/generations/cancel` handle [admission and identity](#generation-admission).
- `GET /api/generations/current` and `POST /api/generations/stop` address the [chat slot](#chat-slot-lookup-and-stop).
  `POST /api/generations/completion-release` releases a [completion hold](#completion-holds).
- `GET` and `DELETE /api/generations/:id` read status and abort. POST subroutes handle [handoff](#job-handoff)
  (`handoff`, `takeover`), [initial memory stop](memory.md#progress-and-the-stop-control) (`memory-stop`) and lane
  release (`drained` with `ChannelDrainedBody`, even by the former owner holding that lane).
- `/api/generations/:id/ws` upgrades outside the HTTP limiter. See `handleUpgrade` and `shared/jobs.ts` for
  `GenerationEvent` capabilities, [channels](#generation-channels) and [chat hydration](#job-chat-and-barriers).

### Translation and memory routes

These routes require JWT and epoch and use the authenticated limiter.

- `POST /api/translate/message` (`server/src/routes/translate.ts`, `registerTranslateRoutes`) submits a stored message
  to [translation](translation.md) in `server/src/translation/runner.ts`; `DELETE` on
  `/api/translate/message/:characterId/:chatId/:messageId` [cancels](translation.md#server-progress-and-cancel) its run.
- `POST /api/memory/tasks` and `DELETE /api/memory/tasks/:characterId/:chatId` (`server/src/routes/memoryTasks.ts`,
  `registerMemoryTaskRoutes`) start and cancel [memory tasks](memory.md).

### LLM and token routes

Both use JWT and the authenticated limiter.

- `POST /api/llm/request` starts a standalone SSE request with an epoch. `POST /api/llm/request/:id/answer` answers a
  callback. See `registerLlmRoutes` in `server/src/routes/llm.ts`, `shared/llm/request.ts` and the
  [server request layer](llm-requests.md#server-request-layer).
- `POST /api/tokens/count` counts for a `TabTokenScope`. `POST /api/tokens/encode` serves the playground. They share
  eight slots, taken after auth and before body reads, and require no epoch. See `registerTokenRoutes` in
  `server/src/routes/tokens.ts` for caps and [tokenizers](tokenizers.md#flows) for cancellation and shared counts.

## Flows

### Local model refusals

Prompt jobs and manual trigger commands preserve the queue-refusal status from `localModelRefusal` in
`server/src/prompt/transformers.ts`. Stored-message translations also preserve local model refusal statuses. After the
memory step recovers or completes, a later error keeps its own status.

### Generation admission

- The HTTP limiter, auth and body checks precede `create`'s epoch check. The route and registry both reject
  `kind: "group"`. Old statuses and receipts can still carry it. Matching `requestId` and `requestFingerprint` replay
  the job before ordinary gates, with `terminal.result` removed for other clients by `replayStatus`. See `create` for
  synchronous installation and `lookupRequest` and `cancel` for identity lifetime.
- Fresh jobs refuse a trashed chat (`chatTrashed`) or stored group owner (`groupArchived`) with 409, even on commands
  and previews. Translation and manual memory start also refuse trash. The trash route checks `chatHeld` from slot
  admission, before message locks. On trash, `app.ts` forwards source invalidation to `createMemoryTasks`'s `invalidate`
  to cancel and discard old work. See [Chat Trash](chat-checkpoints.md#chat-trash).
- After the binding check, a missing pinned snapshot returns 409 `characterVersionGone` with `versionId`. Orphaned lore
  overrides are checked against the [effective character](#effective-character)'s `globalLore`, as on the
  [OOC answer route](ooc-session.md#answer-route-flow).
- Ordinary refusals install no identity. For which answers settle a delayed POST, including `stale` and
  `chatBindingMismatch` with prior uncertainty, see
  [`registryRefusal`](chat-pipeline.md#create-refusal-and-request-identity) in `src/ts/network/generationJobs.ts`.

### Effective character

- `overlayPinnedVersion` uses `Chat.characterVersionId` only for individual characters. The owner must list the id in
  `versions` and own the `characterVersions` record. `overlayCharacterVersion` in `shared/characterVersions.ts` replaces
  card fields only, preserving head-local TTS, Structured Memory settings and notification text. Unpinned chats and
  groups read the head. A missing snapshot never silently substitutes the head.
- `loadJobScope` and display overlay the owner alone before naming it in request settings. `JobScope.characterVersion`
  tracks the snapshot id and revision. `refreshCharacter` reloads on a changed owner revision, pin or snapshot revision.
  A vanished snapshot leaves the current projection intact. Captured objects such as a round's speaker and request names
  stay as loaded, but `runSpeaker` refreshes the card it passes to a start or output trigger (`storedSpeaker`).
- The runner's `readSource`, detached memory greeting checks, `commitWindow`, Structured Memory routes and cost previews
  resolve the same card. Detached tasks skip work when the snapshot is missing. Chat History restore drops an
  unavailable pin. `loadRequestDb` uses the effective name. Transform, translation, OOC and Structured Memory routes map
  `CharacterVersionGoneError` to 409 `characterVersionGone`.
- [Scripts](scripts-triggers.md#invariants) and [internal MCP](mcp.md#invariants) check the stored pin in the write step
  and refuse owner card changes on a pinned chat.

### Prompt job execution

- `rebuildLocks` exempts `preview`, `previewPrompt` and `memoryRebuild`. For other jobs, a rebuild run blocks admission
  while the chat selects Structured Memory. See [during a run](structured-memory/rebuild.md#during-a-run).
- `createGenerationRunner` sends buttons, forms and manual triggers to `runCommand`. Memory handlers start with
  `admitRecord` in `recordJob.ts`, then apply their own checks. `memoryFlush` takes the writer lease and returns
  `StructuredMemoryFlushResult` in `done.result` without editing messages. See `GenerationCommand`,
  [chapters](structured-memory/writer.md#the-chapter-call) and [thread review](structured-memory/threads.md#review).
- `runPromptJob` documents prompt order, including the `loreOverBudget` terminal and surviving writes. `runSend` checks
  the owner at setup and refreshes before delayed input and assembly (409 `groupArchived`). `writeOwn` clears nonempty
  `suggestMessages` in the same commit as an append. `stopOverLoreBudget` and `inputOriginal` stay outside
  `requestFingerprint`. See [lore retry](chat-pipeline.md#send) and [input translation](translation.md#send-hand-off).
- `AssemblyHost` connects `assemblePrompt` to job services. `Chat.firstMessageDisabled` skips the greeting and its
  `editprocess` and memory entry, including `memoryJob.readSource`, [detached tasks](memory.md#memory-writes) and
  [`memoryChatGreeting`](structured-memory/records.md#invariants) in `shared/structuredMemory.ts`.
- The [final re-check](memory.md#protection-at-the-final-re-check) protects the latest user turn and last history entry.
  See [image roles](tokenizers.md#invariants) for system replacements. The report separates `toolSchemas` and
  [`interceptions`](llm-requests.md#request-interception) from input and carries
  [quiet reminders](structured-memory/threads.md#prompt-visibility-and-quiet-turns) from `structuredMemoryStep` through
  `memoryManifestFields`. Queued writer input uses
  [`memorySettingsFingerprint`](structured-memory/writer.md#invariants).
- `preview` returns messages and context. `previewPrompt` returns the provider body. Ordinary previews can still apply
  start trigger edits. Both [OOC paths](ooc-session.md#ooc-question) use `preview` with `context.oocExchangeId` (part of
  job identity). After `presetChain`, `runSend` cuts a detached copy at the anchor, adds `oocTail` with fresh ids and
  applies `oocToggleValues`. Only the stored chat hydrates.
- OOC skips the start trigger and memory tools. `reduceChatOps` in `server/src/jobs/chatOpsReducer.ts` applies edits to
  the copy. The detached scope blocks character and persona writes, and `risuAccessHost` in `server/src/mcp/internal.ts`
  refuses resource writes. Media uses ordinary storage. Answers require `ooc: true`. Check `oocExchangeGone` and
  `oocAnchorGone` for a missing exchange or anchor.
- After final writes, `runPromptSend` hands translations and due memory work to detached services before `done`. A
  failed handoff leaves the outcome intact.

### Streamed and buffered replies

- `runSpeaker` locks a Continue's [eligible turn](chat-pipeline.md#send) for output and inlaid errors. `continueTurn` in
  `shared/eligibleHistory.ts` resolves the same target for the lock and variable baseline. A typed Continue can extend
  its own user input. The extended row keeps its role and speaker. In-place rerolls also reuse a locked row.
- `readReply` ignores `__` metadata and meters the first raw choice before punctuation trimming and prefixing. Unchanged
  text after the first `chunk` consumes no sequence. Only replies can request Half Streaming (`forceStreaming`). Quiet
  streams keep the [feed estimate](#generation-channels) but send no chunks or checkpoints. `openDeferredRow` waits for
  the read to end and omits `accepted`. See [response checks](llm-requests.md#response-checks) for retries and
  full-stream failure.
- Both paths save raw text before `editoutput`, with its model, request and figures (`checkpointAnswerInfo`). A streamed
  in-place reroll whose first answer is kept saves only the text, since a restart brings its previous version back.
  `writeReplyText` skips unchanged text unless claiming a chunk. `finalizeWithTimings` stores the report and timings
  even on a streamed Continue without prior `generationInfo`.
- Every closing write (`finalize`) stores `usage` and `cost` as one sum: what a continued reply held before the round
  and each request of the round, also one whose answer was dropped or failed, or that a Stop or the tool call limit
  ended (`requests` in the `services.request` options). A single request's own figures are in its
  [prompt snapshot](diagnostics.md#history-and-checked-failures).
- `captureAlternatives` saves the scope before selected output hooks, or omits extras with an `alertToast` for a tab
  `editoutput` hook. Extra samples run sequentially in `createDetachedRunSetup` with private chat and metadata edits,
  refused callbacks and `null` question answers. They run `editoutput`, CBS variable commands and inlay text processing.
  Only the selected reply generates images.

### Reroll in place

- `context.rerollMessageId` is reroll-only, part of `requestFingerprint` and gated in the tab by `hello.rerollInPlace`.
  In round one, `runSpeaker` clears the reply, restores variables and puts the `begin` lock last in the group.
  `scopeHistoryChat` hides that row during assembly. Candidate changes and eviction wait for the final write.
- `rerollAttempt` journals the original row and attempt-owned variable changes in `chatRerollAttempts`
  (`server/src/data/chatStore.ts`). Over `MAX_REROLL_ROLLBACK_BYTES`, begin fails before clearing text.
- `finalize` rolls back on failure, abort or no reply, and adds what the attempt cost to the reply's
  [`discarded`](chat-metadata.md#messages). An error saved by Inlay Error Response counts as a reply and becomes
  selected. At forced end the registry calls `prepareRerollRollback` before retiring the token. Later rounds follow
  ordinary sends.
- If that write fails too, or the process stopped, `settleRerollAttempt` restores the original before the chat's next
  write or job, or in `openChatSchema`. Text typed over the unfinished reply stays, with the original as a candidate. A
  write that would remove the reply is refused once.
- A reroll without that id removes the last turn (`rerollTurnStart`) and restores variables after admission. It refuses
  with 409 if the chat advanced past `context.chatRevision`. The first reply that `writeOwn` appends takes over what the
  removed ones had cost.

### Chat-slot lookup and stop

Any authenticated client may read the slot or stop its confirmed job. See `current` and `stop` for the read-only lookup
and the `jobChanged` confirmation rule. The current route answers idle with 200 `null`. `readChatGeneration` also
accepts an older server's 404 as idle. The registry attributes the first stop, including a participant's `DELETE`.

### Generation channels

- `generationJobs.ts` owns the clock (`ownerAbsentDeadline`, `removeOwner`, `expireSilentOwners`). A tab negotiates
  `liveness=1` and echoes `ping` in a `pong` before checking the epoch. See [legacy sockets](#limitations). `attach`
  checks deadlines before clearing absence and sends the snapshot before `handleAttach` replays pending work.
- `channel.ts` applies `absenceDeadline` and `effectiveDeadline` to questions and callbacks. One client lane serializes
  roots across jobs and allows one child. A streaming `provider` callback offers `chunks: "append"`. `handleMessage`
  joins appends for `onChunk`, requests `chunkResync` on gaps and holds success for the final `seq`.
- A provider stream without an outstanding callback survives socket loss, including on a
  [local network](self-host-server.md#proxying). A failed checkpoint cancels its reader. Transport failure, fatal host
  failure or job abort can end it. Participant `DELETE`, `stop`, request-id cancel, `JOB_MAX_DURATION_MS`, shutdown and
  maintenance reach fetch through `runInJob` in `server/src/llm/requests.ts`.
- On `disconnected`, `editinput`, `editprocess`, `replacerbeforeRequest` and `bodyIntercepter` end the job. `editoutput`
  and `replacerafterRequest` keep the text and later scripts run. A skipped image produces no image. See
  [job callbacks](network-jobs.md#job-callbacks) for plugin instance routing, warnings and `replaySkippedListeners`. Lua
  edit hooks run on the server (`runLuaEdit`, `createScriptProcessor`).
- [Background tasks](memory.md#background-memory-task), queued `memoryRecord` and rebuild use a detached channel that
  refuses callbacks. Test runs, flush, chapters, thread review and compaction preview use it inside the job
  (`detachedHostDeps` in `testRun.ts`). In-job [Record now](structured-memory/writer.md#record-now) can use the job
  channel. See [hook coverage](plugin-sandbox.md#where-plugin-hooks-apply).
- The registry counts `retry` reports from `JobEventInput`. A stage change sends the stage then `retry: null` to clear
  an existing count. Attach replays the current stage and count when present. `publishProgress` sends current-epoch
  `generation` frames at admission, stage or retry change and end, including previews. The
  [feed hello](live-update-feed.md#live-update-hello) lists running jobs by creator across handoff.
- Only the feed carries `output`. `accepted`, entry into `preparing` and `outputReset` (rejected Half Streaming reply)
  clear it. Retry alone keeps it. `publishOutputProgress` coalesces count changes at `GENERATION_PROGRESS_INTERVAL_MS`.
  Other progress publishes immediately. Late results cannot reopen ended jobs.
- `sendSocket` permits one snapshot over `MAX_BUFFERED_BYTES` on an empty queue: a chat, a window or another record
  (`sendResource`). Otherwise the next frame would drop the socket and the tab would reconnect in a loop. Later frames
  get a separate normal allowance during that write. Its overflow drops the socket. Other events stay ordinary frames.
- Keep `MAX_JOB_SOCKET_PAYLOAD_BYTES` (100 MiB inbound, the `ws` default) that high. The tab answers `bodyIntercepter`
  and `replacerbeforeRequest` here with the whole request body or prompt, inline base64 media included. A lower limit
  would close the socket on such an answer, and the tab sends its cached answer again on every reconnect.

### Job chat and barriers

- Admission seeds `sentChat` and `workingChat` with checked metadata and row JSON from `readChatSource`. `committed`
  advances `workingChat`. `jobChatEvent` rereads as needed.
- A `chunk` names a `base` sequence, a UTF-16 prefix length to `keep` and replacement text. A missing base calls for
  `resyncReply`, which can resend the current reply as a full `accepted`. A mismatched chat patch calls for `resync`
  instead. See [job recovery](network-jobs.md#job-recovery).
- `parseChatView` and `socketViews` select whole snapshots (legacy or `chatView=full`) or `chatWindow` events
  (`chatView=tail`). A `resync` can replace the view. Unknown views mean legacy on upgrade, unchanged on resync. Invalid
  `tailFromMessageId` and unknown `omitMeta` fields are ignored.
- `deliverJobChat` tracks copies in `socketChats`. A broadcast diffs each distinct baseline once, reads each distinct
  window once and skips a matching revision and streaming list with no generated rows pending. Attach, takeover and
  resync target one socket. Delivery advances `sentChat` and retires finished generated ids unless another open follower
  missed a targeted delivery.
- A running job tracks a whole baseline even for tail sockets. `SocketWindowCoverage` tells `patchFitsCoverage` whether
  the projected `chatPatch` fits. Otherwise `chatWindowEvent` reads from the first held row or the tail and can reread
  from a missing generating row. A bounded reread may have newer rows outside it.
- For a running job, `attachChat` skips a matching `chatRevision` without generated rows (tail requires a known anchor).
  It can patch from `sentChat` when revisions match or a whole-chat follower omitted its revision. Otherwise it sends a
  snapshot. After end, a tail attach reads just a window and skips the frame only for a matching revision, matching
  first row and no streaming. See
  [wire measurements](../reports/measurements/client/windowed-chat-completion-2026-12-09.md#wire-bytes).
- For `rows=streamed`, `chatPatchEvent` can send `streamed: { generationId, seq }` for a raw checkpoint matching the
  `streaming` watermark and text, with all other fields unchanged. Owners qualify immediately, viewers after
  `replySeeded`. `meta=fields` enables `metaFields` for representable deltas, reusing a stored delta at its exact base
  revision and comparing metadata for older copies.
- `hydrateAll` flushes pending writes even on replay. `hydrateJobChat` needs only a revision without open sockets. With
  `hydration=patch`, a matching revision and streaming list need no delivery if the window covers all generating rows.
  Otherwise send a patch or snapshot. Older sockets always get snapshots. `receiptOf` treats a window like a patch.
- Other tracked records need only receipts when every open socket advertised `records=receipt` and received that
  revision (`sentRecords`). Otherwise the barrier sends fresh records. `emitRecords` skips current copies and uses
  `deliverJobChat` for the job chat.
- The tab flushes, retries remembered hydration and requires every receipt revision or newer. The
  [callback barrier](chat-store.md#callback-hydration) permits one fenced job chat read with the held `streaming` list,
  bounded unless the mirror is complete.

### Job handoff

- The creator (`clientId`) keeps receipts, `owned` and device notices. Only current owner sockets (`ownerClientId`)
  answer callbacks, including MCP, and count for `ownerAttached`. See `participantJob`, `noticeAudience` and
  `projectTerminal`.
- `armOffer` controls the live-update feed's `HandoffOffer` deadlines. After `takeover`, a ticketed attach waits for
  outstanding deliveries. `switchOwner` sends roles and the new owner's chat snapshot before `transferOwner` pumps
  either lane.
- `skipped` goes only to the late-replay recipient. `done.missed` lists delivered `chatOutput` callbacks that settled
  `disconnected`.
- A change of owner latches `everHandedOff` even after the creator takes back the job. Kept outcomes retain it
  separately from status, whose `handedOff` reflects current ownership.

### Completion holds

- `notifyCompletion` sends the tab notice immediately. `context.completionHoldMs` can defer
  [Web Push](network-jobs.md#push-delivery) and stays outside `requestFingerprint`. The abort check prevents late holds.
  `stampCompletionRevision` in `shared/notifications.ts` adds the final chat revision only when the notification still
  fits and names a chat. Earlier delivery during a tail callback has no revision.
- `finalize` calls `onJobEnded` even at forced end. `app.ts` arms the deadline and closes holds before `push.close()` in
  `beginShutdown`. See `createCompletionHolds` in `server/src/push/completionHolds.ts` for replacement and overflow.
- Any authenticated tab can request release with the current epoch and admission `requestId`. `releaseLookup` uses
  `requestJob` for the live or kept job's ownership history. Disk receipts lack that history. The route returns
  `released: false` if the history is unavailable, `everHandedOff` is true or there is no hold.

## State

- `JobScope` in `server/src/jobs/jobScope.ts` freezes settings and overlays live chat and character data for the runner,
  CBS and Lua. The chat's bound `personaId` supplies both the forwarded persona fields and request persona. The
  generation route accepts `selectedPersonaId`, but the scope ignores it. Only display loads extra target sources and
  tracks revisions for transform keys.
- `loadRunScope` consumes the admission snapshot once. `loadJobScope` rechecks epoch and record revisions, the chat's
  source generation and the pin before reuse. `refreshChatAfterWrite` adopts the job's stored change at its exact base
  if still current, falling back to `refreshChat` and preserving pending metadata. Detached copies never adopt stored
  changes.

### Job receipts

`data/generation-jobs.sqlite` (plus `-wal`, `-shm`) holds the receipts outside snapshots and archives.

- The registry writes receipts on admission and terminal and uses `keptTerminal` for the trimmed outcome.
  `createGenerationReceipts` documents the schema, degraded mode, and conversion of running rows to `shutdown` on open.
- Status reads prefer memory, where the creator and current owner can read kept outcomes. A disk fallback is
  creator-only and current-epoch. Request lookup is shared across clients and can replay an identity with `status: null`
  after payload pruning. An unadmitted cancellation leaves an identity tombstone only.
- The maintenance end in `app.ts` and the registry's `keptOutcomes` synchronize the receipt epoch. The registry's GC
  tick prunes disk rows and payloads. See `createGenerationReceipts` for read-time expiry and prune bounds.

### Process memory

- Jobs, chat slots, sockets, handoff offers and tickets, locks and the request-id index are process-local. `startGc`
  collects ended jobs after `JOB_DONE_GRACE_MS` and installs trimmed outcomes. See `keepOutcome` and `expireCancelled`
  for retention and [receipts](#job-receipts) for restart recovery.
- Epoch changes clear kept outcomes, the request index and cancellation tombstones. An old-epoch ended job stays through
  its grace. The feed's `generationSnapshot` lists only running jobs in the current epoch.
- `createStringCache` in `server/src/prompt/stringCache.ts` bounds the separate [inlay caches](chat-pipeline.md#inlays)
  and the shared script LRU (`createSharedScriptCache`) by bytes. `app.ts` clears both on maintenance and shutdown.
- The script LRU holds [HypaV3 splits](memory.md#recipes) and pure `editprocess` results. `runScriptTail` checks
  `sharedScriptKey` after its job cache. Scripts that parse CBS markup, read `@@repeat_back` or emit effects run on a
  worker each send ([purity](scripts-triggers.md#state)).
- See [memory state](memory.md#state) for the task registry and writer leases.

## Coupling

- [Server resources](server-resources.md) owns [chat reads](server-resources.md#read-budget) with `streaming`,
  [summaries](server-resources.md#chat-summaries) and [activity](server-resources.md#chat-activity). On `done` for send,
  Continue and reroll, `app.ts` wires `onChatJobDone` to
  [automatic checkpoints](server-resources.md#chat-writes-and-checkpoints).
  [Server backups](server-backups.md#maintenance) owns the maintenance gate.
- See [self-host routes](self-host-server.md#routes) and [rate limits](self-host-server.md#rate-limits) for HTTP
  admission and [generation channels](#generation-channels) for local-network stream aborts.
- [Scripts and triggers](scripts-triggers.md) covers `server/src/lua/`, `server/src/scripts/`, worker gates and
  [request refusal](scripts-triggers.md#command-jobs) under `hooks.pluginsWithheld`. See [MCP](mcp.md) for the registry,
  [plugins](plugin-sandbox.md) for providers and [embeddings](embeddings.md#embedding-processors) for
  `server/src/data/vectorCache.ts`.
- In `server/src/llm/`, a standalone request with `channelCall` can borrow a pending callback's targets and channel
  through `parentCallback`. Only the current owner qualifies. Settlement ends the child request. Fatal callback failure
  can abort the parent job. See [request routing](llm-requests.md#request-routing).
- The registry starts and finishes each timing row. Stage changes advance timing. `meteredDeps` wraps script, token and
  embedding services. See [diagnostics](diagnostics.md#flows) for history and journal projections.

## Invariants

- A job writes only while its admitted epoch and live job token remain valid. Message ownership is checked in the same
  synchronous store transaction as the write. The abort grace allows a final checkpoint before the registry retires the
  token.
- The server resolves provider credentials from [write-only records](server-resources.md#invariants).

## Recipes

- For a reply progress change, follow `runSpeaker` → `createOutputMeter` → `RunningJob.emit` → `publishProgress` and
  `generationSnapshot`. Update `shared/events.ts` and the [tab progress reader](live-updates.md#files) if the feed
  payload changes. Exercise a reconnecting observer and a quiet stream as well as the owner.
- Change the job contract across `shared/jobs.ts`, `server/src/jobs/generationJobs.ts`,
  `server/src/routes/generations.ts`, and `src/ts/network/generationJobs.ts`. For hydration, see
  [chat store](chat-store.md).
- To add a command job, update `GenerationCommand` in `shared/jobs.ts`, `parseCommand` in
  `server/src/routes/generations.ts`, the dispatch in `createGenerationRunner`, and a `ServerJobLabel` in
  `src/ts/process/serverCommands.ts` for the caller's `runServerJob`.

## Tests

- `generationJobsHarness.ts` controls the runner and clock over a temporary store.
- `jobChannelHarness.ts` records deliveries and hydration with separate clock and timer controls.
- `generationSocketHarness.ts` runs a listening server. `step` queues a runner action. `follow` returns a `fence` that
  waits for earlier socket frames. In `generations.test.ts`, `runStep` waits for the action itself.
- `setupMetadataJob` in `generationMetadataHarness.ts` holds a command on an in-memory store. Use `openOwner` to observe
  socket events and `reads` to count transcript reads during metadata updates.
- `boundChatBatch` in `promptResources.ts` binds chats to each job's presets and persona. `promptTailHarness.ts` and
  `memoryJobsHarness.ts` use `settingsWriter` for revisioned settings writes.
- `promptRunnerHarness.ts` uses the [server harness](self-host-server.md#tests), production workers and bindings, and a
  fake SSE or JSON provider. `promptRunner.test.ts` advances a stalled stream's clock to check the 3 s checkpoint.
- `outputMeter.test.ts` injects a counter and fake timers.
- `promptRunner.dynamicSectionScenario.test.ts` sends a Structured Memory chat with lore through jobs, changing records
  between sends, and compacts its [dynamic section](chat-screen.md#dynamic-section-compaction) through the routes. Its
  preset records only on request, so no writer run moves the memory revision between a preview and its confirmation.
- `dynamicDevice/` is a seeded test device for the dynamic section. `generator.ts` draws user actions from a seed,
  `driver.ts` runs them through jobs with `promptRunnerHarness.ts`, and `judge.ts` checks every recorded request against
  `rules.ts` without calling the product's selection code. `dynamicDevice*.test.ts` test the judge, generator and
  shrinker without a server. `promptRunner.dynamic{Cases,Controls*,Driver,Shipped}.test.ts` hold fixed sequences.
- `promptRunner.dynamicSweep.test.ts` runs `PINNED_SEEDS` in the gate; its header lists the `DYNAMIC_*` variables for
  seed ranges, the second action tier, the card before the last message, and message edits. `KNOWN_DEFECTS` in
  `shrink.ts` names product defects that a run counts without failing. Remove an entry and its `DYNAMIC_ACCEPTANCE=1`
  case in `promptRunner.dynamicCases.test.ts` with the fix.

See the [slow-test table](test-harness.md#slow-test-table) for receipt timing.

- Registry, sockets and receipts use
  `pnpm --silent test:agent server/src/tests/{generation*,chatMetadata*,jobChannel*,jobTiming,completionHolds,rerollRecovery}.test.ts`.
- Prompt and delivery use
  `pnpm --silent test:agent server/src/tests/{promptRunner*,promptTail*,outputMeter,thoughts,jobModules,dynamicAssets,dynamicDevice*,cbs}.test.ts`.
- Bindings, scope and model selection use
  `pnpm --silent test:agent server/src/tests/{chatBinding,jobScope*,jobMetadataScope,jobRequestModelPreflight}.test.ts`.
- Translation, LLM and token routes use
  `pnpm --silent test:agent server/src/tests/{translate*,llmRoutes,llmRequests*,tokenRoutes,tokens}.test.ts`. See
  [display transforms](cbs-rendering/transforms.md#tests) and the script, memory, MCP and CBS guides for related tests.
- [Browser checks](playwright-harness.md#check-and-measurement-scripts) include
  `util/playwright/{checkJobProtocol,checkJobHandoff,checkServerRestartRaces}.mjs`. `e2e/multiClientGeneration.spec.ts`
  covers the two-client lock.
- Not tested: `firstMessageDisabled` in the runner's `memoryJob.readSource` and the memory tasks' `readCurrent`.
  `assemble.hypaMemory.test.ts` covers assembly.

## Known Hazards

Other subsystems' runtime limits live with their owners: [chat-pipeline](chat-pipeline.md),
[LLM requests](llm-requests.md), [memory](memory.md), [embeddings](embeddings.md) (the vector cache),
[scripts and triggers](scripts-triggers.md), [plugins](plugin-sandbox.md), and [CBS/rendering](cbs-rendering/README.md).

### Issues

- Unconfirmed: a provider callback that ends `disconnected` fails the request through `endWith` in
  `server/src/llm/requests.ts` and latches a fatal runner error in `server/src/lua/bindings.ts`. The registry's abort
  grace starts only on registry abort, so the chat could stay busy past owner absence plus abort grace. The job watchdog
  still applies. Three runs on 2026-11-14 freed the chat within the absence plus grace and kept any partial reply,
  covering no delivery, disconnect before a chunk, and disconnect after a partial reply.

### Limitations

- Direct API calls can name an archived group's chat for translation, display transforms, standalone LLM requests,
  Structured Memory edits, checkpoints, chat trash and resource writes. Decision: owner, 2026-11-23
  ([archive boundary](../../STRUCTURE.md#data-and-persistence)).
- A socket without `liveness=1` never expires for silence. A frozen tab still counts as attached. Pending channel
  requests use their own deadlines and the job watchdog still applies. Decision: Job Protocol D6, archive.
- Without `hydration=patch`, each callback sends the job chat snapshot (whole, or a tail socket's window). Older tabs
  can reapply it only after local work settles, so traffic scales with callbacks × chat size
  ([measured](../reports/measurements/server/server-measurements-2026-11-01.md)). Decision: Per-Event Server Work D4,
  archive.
- A follower behind a `streamed` row's `seq` asks for its chat again with `resync`, once until the next copy (whole, or
  a window for a tail view). See `handleUpgrade` for the logging-only `proto` flag. Decision: Incremental Chat Transport
  D3, D4, archive.
- Restart ends a running job as `shutdown`; reply text since its last checkpoint (3 s target, `CHECKPOINT_INTERVAL_MS`)
  is lost, and its message fence stays open until an ordinary write. An in-place reroll gets its original reply back
  instead ([reroll in place](#reroll-in-place)). Decision: Job Protocol D1, D8, and Q3, archive.
- A quiet (Half Streaming) stream writes no checkpoint: a graceful shutdown finalizes the text so far inside its grace,
  but a process lost without it (a crash, a kill) leaves the reply as last stored: no row for a new reply, the prefix
  for a continue. A checkpoint would show the hidden text on every client. Decision: Generation Progress Window D23.
- If receipt storage degrades, outcomes stay in memory and are lost on restart; without a persisted receipt, request
  deduplication also ends at the memory caps. WAL `synchronous=NORMAL` may lose recent writes on power loss, and the tab
  shows `serverJob.endedAway` when no outcome receipt remains. Decision: Job Protocol D1, archive.
- A callback delivered to an owner whose device then sleeps is not handed over; `handoff: "prefer"` only opens an offer.
  `server/src/jobs/generationJobs.ts` `create` starts the job without waiting for a worker to claim that offer, so the
  first callback can run on the creator. Decision: Job Handoff Q4 and D3, [archive](../archived-plan/README.md).
- A callback cancelled before a switch may still run its hook, writes included, on the old tab beside the worker's next
  one; `holdDraining` keeps only the old lane busy. Decision: Found Issues Sweep Q5.
- With the default callback timeout and offer delay, an `absent` offer leaves up to 50 s for a callback dispatched when
  owner absence starts. A shorter parent deadline can reduce that window. A queued root settled `disconnected` by
  another job's expired root can end sooner. See `createChannelHub`. Decision: Job Handoff D3.
- Lua stuck in native code cannot reach its abort hook; worker termination waits for abort grace, and queued work waits
  for a replacement. Decision: Server-Owned Data script worker spike, archive; `server/src/lua/runtime.ts`.
- Job setup parses the whole configuration scope (`jobScopeKinds`). `emitRecords` sends records and other chats whole,
  to tail sockets too. A job socket without `meta=fields` gets changed chat metadata whole (`ChatPatchBody.meta`). A
  `ChannelChunk` keeps its recovery snapshot, and cumulative text for a tab without the `chunks: "append"` offer, beside
  the sequenced appends. Neither socket is compressed. Decision: Audit Findings and Performance Leftovers, archive;
  Found Issues Clearance (owner, 2026-11-09); Windowed Chat Completion (Limitations); owner, 2026-12-09,
  transport-traffic audit.
- Server CBS evaluation runs on the main thread under cooperative limits, with no hard deadline or heap bound. Other
  prompt work (Jinja rendering, non-worker lore matching) also runs there. Lore matching yields every 50 ms, up to
  `MAX_LORE_STEPS`. Local tokenizers run in a worker ([tokenizers](tokenizers.md#flows)), so a read and a short count
  are answered while a long count runs
  ([measured](../reports/measurements/server/tokenizer-worker-2026-11-22.md#a-read-and-a-short-count-during-a-long-count)).
  Decision: owner, 2026-11-10 (known-issues review): worker isolation is a separate design.

### Gotchas

- The job receipt writes are synchronous `node:sqlite` calls on the serving thread. A slow volume delays every request
  while a receipt write runs. A throttled local disk is unmeasured
  ([measurements](../reports/measurements/server/server-measurements-2026-11-01.md)).
