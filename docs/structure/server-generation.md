# Server generation: jobs, channels, LLM and token routes

## Scope

For job admission, receipts, owner and viewer sockets, handoff, command jobs, reply streaming or completion Web Push
holds, start here. This guide also covers the token routes and the registry's connections to request, script,
translation and memory services.

- [Chat pipeline](chat-pipeline.md) owns the tab's send lifecycle and prompt semantics. [LLM requests](llm-requests.md)
  owns adapter behavior and request interception. [Memory](memory.md) and [translation](translation.md) own their jobs.
- [Network jobs](network-jobs.md) owns the tab's job socket and remote host. The separate
  [live-update feed](live-update-feed.md) broadcasts progress to every connected tab.
- [Display transforms](cbs-rendering/transforms.md) owns the server transform service, its routes, result cache and read
  guards, and the tab client. [Self-host server](self-host-server.md) owns auth and limiters.
  [Server resources](server-resources.md) owns storage.

## Files

### Runtime modules

- `server/src/jobs/generationJobs.ts` `createGenerationJobs`: the registry. Admission (`create`, `requestFingerprint`,
  `lookupRequest`, `cancel`), the chat slot (`current`, `stop`), the sockets and handoff (`handleUpgrade`, `attach`,
  `takeover`), job writes (`writeAsJob`), the job chat (`diffChat`, `hydrateAll`), failures (`markFailure`, `failureOf`,
  `errorTerminal`), and the clocks (`JOB_MAX_DURATION_MS`, `JOB_ABORT_GRACE_MS`, `OWNER_SILENT_MS`, `OWNER_ABSENT_MS`,
  `JOB_DONE_GRACE_MS`).
- `server/src/jobs/channel.ts` `createChannelHub`, `parseGenerationHooks`: every job's questions and callbacks, one lane
  per client. `server/src/jobs/commandRunner.ts` `createGenerationRunner`, `runCommand`, `finishCommand`: dispatch by
  kind and command jobs. `server/src/jobs/runSetup.ts` `createRunSetup`, `JobRunState`, `asScript`: one run's script
  services and budgets; `createDetachedRunSetup` for an extra candidate.
- `server/src/jobs/{jobScope,chatBinding,loreOverrides,generationLock,cbsHost,chatResult}.ts`: scoped reads
  (`loadJobScope`), the binding check (`checkChatBinding`), orphaned overrides (`readOrphanedOverrideEntries`), reply
  locks (`createGenerationLock`), the CBS host (`createJobCbsHost`), trigger chat results (`applyTriggerChat`).
- `server/src/jobs/effectiveCharacter.ts` `resolveEffectiveCharacter`, `overlayPinnedVersion`: a chat's
  [effective character](#effective-character).
- `server/src/prompt/runner.ts` `runPromptJob`, `runPromptSend`, `createJobMemoryHost`;
  `server/src/prompt/outputMeter.ts` `createOutputMeter` (a streamed reply's token count);
  `server/src/prompt/assemble.ts` `assemblePrompt`, `AssemblyHost`;
  `server/src/prompt/{commands,scripts,triggers,postProcess,thoughts}.ts` (`createCommandExecutor`,
  `createScriptProcessor`, `createSharedScriptCache`, `runLuaEdit`, `createTriggerRuntime`, `runEmotionMode`,
  `stripThoughtsBlock`).
- `server/src/prompt/memory/structured/{recordJob,testRun,flushJob,chapters,threadReview,compactPreview,rebuild}.ts`:
  the memory command handlers `createGenerationRunner` dispatches to. The
  [Structured Memory](structured-memory/README.md) guides own them; `runMemoryFlush` is in
  [flushing without a window](structured-memory/page-updates.md#flushing-without-a-window).
- `server/src/data/generationReceipts.ts` `createGenerationReceipts`: the [job receipts](#job-receipts).
- `server/src/jobs/jobTiming.ts` `createJobTiming`, `meteredDeps`: a job's timed stages
  ([diagnostics](diagnostics.md#flows)).
- Runtimes other guides own: `server/src/lua/` and `server/src/scripts/`, the worker-backed script runtime
  ([scripts and triggers](scripts-triggers.md)); `server/src/llm/` ([LLM requests](llm-requests.md));
  `server/src/translation/runner.ts` ([translation](translation.md)); `server/src/data/vectorCache.ts`
  ([embeddings](embeddings.md#embedding-processors)). The job wire contract is `shared/jobs.ts`.

### Generation routes

`server/src/routes/generations.ts` `registerGenerationRoutes` documents authentication, limiter, `no-store`, and each
route's body, answer and statuses. Follow the [resource epoch rule](server-resources.md#epoch-and-response-rules) on
routes that require it.

- `POST /api/generations` and `POST /api/generations/cancel` handle
  [generation admission and request identity](#generation-admission).
- `GET /api/generations/current` and `POST /api/generations/stop` act on the [chat slot](#chat-slot-lookup-and-stop).
  `POST /api/generations/completion-release` releases a [completion hold](#completion-holds).
- `GET` and `DELETE /api/generations/:id` read status and abort. The `memory-stop` subroute stops the
  [initial memory run](memory.md#progress-and-the-stop-control). The `drained` subroute (`ChannelDrainedBody`) frees the
  dispatched lane, including for a former owner who still holds it.
- The `handoff` and `takeover` subroutes handle [job handoff](#job-handoff).
- WS upgrade `/api/generations/:id/ws` is outside the HTTP limiter. `handleUpgrade` documents authentication and the
  `shared/jobs.ts` module header lists the socket capability flags for the `GenerationEvent` stream. See
  [channels](#generation-channels) and [chat hydration](#job-chat-and-barriers).

### Translation and memory routes

JWT + epoch, authenticated limiter; each route's contract is its registration's comment.

- `POST /api/translate/message` (`server/src/routes/translate.ts` `registerTranslateRoutes`): one stored message
  translated on the server ([translation](translation.md)).
- `POST /api/memory/tasks` and `DELETE /api/memory/tasks/:characterId/:chatId` (`server/src/routes/memoryTasks.ts`
  `registerMemoryTaskRoutes`): a manual memory task start and cancel ([memory](memory.md)).

### LLM and token routes

JWT, authenticated limiter.

- `POST /api/llm/request` and `POST /api/llm/request/:id/answer` are the standalone SSE request and its callback answer,
  owned by [LLM requests](llm-requests.md#server-request-layer). The `registerLlmRoutes` contract in
  `server/src/routes/llm.ts` gives the epoch, cap and answer rules. Wire shapes are in `shared/llm/request.ts`.
- `POST /api/tokens/count` and `POST /api/tokens/encode` (`server/src/routes/tokens.ts` `registerTokenRoutes`) count for
  a `TabTokenScope` and encode for the tab's playground. See `registerTokenRoutes` for caps, the shared in-flight limit
  (taken after auth and before the body is read) and statuses, and [tokenizers](tokenizers.md#flows) for worker
  cancellation and shared counts.

## Flows

### Local model refusals

Prompt jobs and manual trigger commands preserve the queue-refusal status from `localModelRefusal` in
`server/src/prompt/transformers.ts`. Server translations preserve the status of a failed WebLLM request. A refusal the
memory step recovered from or outlived replaces no later error.

### Generation admission

- The route's limiter, authentication and body validation run before `create` checks the epoch and looks up `requestId`.
  See `create` for gate order and synchronous installation, `requestFingerprint` for identity, and `lookupRequest` and
  `cancel` for replay and cancellation. `replayStatus` strips `terminal.result` from another client's replay.
- The HTTP parser and registry refuse `kind: "group"`. Admission checks the stored owner independently of the requested
  kind, so `groupArchived` applies to commands and previews too. Stored statuses and receipts may still carry the group
  kind.
- Fresh generation admission refuses a trashed chat with 409 `chatTrashed`. Stored-message translation and manual memory
  start also refuse it. The trash route's `chatHeld` check includes the registry slot before any message lock exists.
  See [chat trash](chat-checkpoints.md#chat-trash).
- The store invalidates the chat's source when trashing it. `app.ts` sends that notice to `createMemoryTasks`'s
  `invalidate`, which cancels older detached work and discards its retained input.
- After an unanswered create, the tab accepts a decoded success/replay or a refusal recognized by `registryRefusal` in
  `src/ts/network/generationJobs.ts`. That includes `requestCancelled`, `requestIdReused`, and 404 with
  `Chat not found`. `stale` and `chatBindingMismatch` fence only this frozen request. A remote host can still prepare
  another create under the same id if the caller brought prior uncertainty.
- Other refusals keep an unanswered attempt uncertain, including `chatBusy`, `chatTrashed`, `groupArchived` and
  pre-lookup auth, limiter and body-reader errors. The server installs no identity for an ordinary refusal.
- After the binding check, `create` resolves the chat's [effective character](#effective-character). A pin whose
  snapshot is gone answers 409 `characterVersionGone { versionId }`; the orphaned-override check then reads the
  effective character's `globalLore`, so a chat pinned to an older card keeps the overrides of that card. The OOC answer
  route checks the same way ([OOC question](ooc-session.md#ooc-question)).

### Effective character

- A chat whose `Chat.characterVersionId` names a `characterVersions` snapshot uses its owner under that snapshot's card
  (`overlayCharacterVersion` in `shared/characterVersions.ts`): card fields from the snapshot, head-local fields (TTS,
  Structured Memory settings, the notification text) from the stored record. `overlayPinnedVersion` checks that the
  owner's `versions` lists the id, the record exists, and its `characterId` is the owner; otherwise it reports the id as
  missing, and no reader falls back to the head. An unpinned chat and a group owner read the stored record alone.
- `loadJobScope` and display overlay only the owner's card before request settings take its name. A missing snapshot
  raises `CharacterVersionGoneError` (409 `characterVersionGone`). `JobScope.characterVersion` tracks its id and
  revision. `loadJobScope` reuses admission's snapshot only at the same epoch, pin and revision.
- `refreshCharacter` reads the owner again when its revision, the scope chat's pin, or the snapshot's revision changed,
  using revision lookups only. A pin change reaches a running job at that refresh, as an owner edit does: objects the
  runner kept (the send owner, a round's character, request names) stay as loaded. A snapshot found gone mid-job leaves
  the projection as it was.
- Readers without a scope (Structured Memory routes and cost previews, the memory tasks' greeting checks,
  `commitWindow`, the runner's `readSource`, Chat History restore) resolve the same way. With the snapshot gone,
  Structured Memory routes answer 409 `characterVersionGone` before any memory write, detached tasks skip, and a restore
  drops the pin. `loadRequestDb` names a chat's selected character from its effective character. The transform,
  translate, OOC and Structured Memory routes map `CharacterVersionGoneError` to the same 409 body.
- On a pinned chat no job writes the owner's card: [scripts and triggers](scripts-triggers.md#invariants) and
  [internal MCP](mcp.md#invariants) refuse card fields, with the stored chat's pin read in the write's own step.

### Prompt job execution

- `createGenerationRunner` dispatches button, form and manual triggers to `runCommand` and memory commands to their own
  handlers. See `GenerationCommand` in `shared/jobs.ts`, [chapters](structured-memory/writer.md#the-chapter-call), and
  [thread review](structured-memory/threads.md#review).
- Generation admission applies the chat trash check and, except to `memoryRebuild`, the rebuild lock (`rebuildLocks`).
  Each memory command handler then runs recording admission (`admitRecord` in `recordJob.ts`) and its own checks.
  `memoryFlush` takes the writer lease and answers `StructuredMemoryFlushResult` in `done.result` without changing chat
  messages.
- `runPromptJob` documents the order for a prompt job. `runPromptSend` hands translations and due memory work to
  detached services after final chat writes and before `runPromptJob` emits `done`. A failed hand-off leaves the job's
  outcome intact.
- `runSend` checks the owner at setup and refreshes it before writing delayed input and before prompt assembly. If the
  owner is archived, it ends with status 409 and code `groupArchived`.
- `AssemblyHost` supplies the job's services to `assemblePrompt`. See [chat pipeline](chat-pipeline.md) for prompt and
  lore behavior and [memory](memory.md) for memory algorithms.
- A chat with `firstMessageDisabled` (`shared/database.ts` `Chat`) sends no greeting. `assemblePrompt` skips the
  greeting entry, its `editprocess` pass and its memory source, and the runner's `memoryJob.readSource` reports no
  greeting. The detached memory tasks ([memory](memory.md#memory-writes)) and `memoryChatGreeting` in
  `shared/structuredMemory.ts` ([Structured Memory](structured-memory/records.md#invariants)) skip it the same way.
- The final token recheck protects the newest user turn and last history entry through merges and edits. See
  [protection at the final re-check](memory.md#protection-at-the-final-re-check) for the MCP and interception reserves
  and the preview distinction. The context report keeps `toolSchemas` and `interceptions` separate from assembled input.
  See [request interception](llm-requests.md#request-interception) for insertion order.
- `runPromptJob` documents the `loreOverBudget` terminal and the writes that survive it. The tab owns the
  [lore stop and retry](chat-pipeline.md#send). `stopOverLoreBudget` and `inputOriginal` stay outside
  `requestFingerprint`. For the original text stored on the input see [translation](translation.md#send-hand-off).
- For an OOC question the tab starts a `preview` with `context.oocExchangeId`, part of its identity. After
  `presetChain`, `runSend` detaches the chat at the stored exchange's anchor, then adds `oocTail` with fresh message ids
  and applies `oocToggleValues`. `reduceChatOps` in `server/src/jobs/chatOpsReducer.ts` applies preview edits to this
  copy. The registry hydrates only the stored chat.
- OOC previews skip the start trigger and omit tools from memory requests. Character and persona writes refuse, while
  media uses ordinary storage. `risuAccessHost` in `server/src/mcp/internal.ts` also refuses resource writes on a
  detached scope.
- A successful OOC result includes `ooc: true` before the tab can request the answer. A missing exchange, missing anchor
  or legacy memory cursor ahead of the cut yields `oocExchangeGone`, `oocAnchorGone` or `oocMemoryAhead`. See
  [OOC question](ooc-session.md#ooc-question).
- The context report carries [quiet thread reminders](structured-memory/threads.md#prompt-visibility-and-quiet-turns)
  from `structuredMemoryStep` through `memoryManifestFields`. The writer's queued-input check uses
  [`memorySettingsFingerprint`](structured-memory/writer.md#invariants).

### Streamed and buffered replies

- `readReply` skips `__` metadata and sends the first raw choice to `createOutputMeter` before punctuation trimming or a
  continue's prefix. Unchanged trimmed text sends no `chunk`. The registry publishes the meter's estimate on the feed
  ([generation channels](#generation-channels)).
- In `runSpeaker`, the reply alone can request Half Streaming through `forceStreaming`. See `runPromptJob` and
  `readReply` for checkpoints and `openDeferredRow` for when a quiet reply gets a row. A quiet new reply sends no
  `accepted` for that row, so it keeps the progress estimate. A continue or in-place reroll reuses its locked row.
- Both save raw text before `editoutput` in case hooks fail. In-place rerolls restore the prior candidate on failure but
  select an error saved by Inlay Error Response. See [response checks](llm-requests.md#response-checks) for the escape
  path, full-stream failure and Half Streaming retries. The runner clears the feed estimate before retrying.
- `captureAlternatives` clones a detached scope before the selected reply's output hooks. Each extra sample then runs
  `editoutput` alone, one at a time, in `createDetachedRunSetup`: Lua and trigger writes reduce into a private scope
  copy, metadata never flushes, tab callbacks are refused, and questions answer `null`. A registered plugin `editoutput`
  hook omits the extra samples with an `alertToast`, because that hook runs in the tab.
- `writeReplyText` skips unchanged text unless it claims a new chunk. `finalizeWithTimings` stores the context report
  and timings even on a streamed continue without prior `generationInfo`.

### Reroll in place

- `context.rerollMessageId` (`reroll` only; in `requestFingerprint`; `hello` sends `rerollInPlace`): the first round
  regenerates that reply in place. `runSpeaker` writes the begin group (text cleared, variable restore, `begin` last)
  and assembles without it (`scopeHistoryChat`). Candidate list changes and eviction wait for the final write.
- The begin group's `rerollAttempt` journals the original row and attempt-owned variable writes in the
  `chatRerollAttempts` table (`server/src/data/chatStore.ts`). A payload over `MAX_REROLL_ROLLBACK_BYTES` refuses the
  begin before the text is cleared. `openChatSchema` restores an interrupted attempt's reply and variables on open.
- `finalize` commits or rolls back the reply and attempt-owned variables. At forced end the registry calls
  `prepareRerollRollback` before retiring the token. Later rounds run as after a send.
- A `reroll` without `rerollMessageId` removes the last turn (`rerollTurnStart`) and restores its variables on the
  server after admission. It refuses with 409 when the chat moved past `context.chatRevision`, so a refused create
  deletes nothing.

### Chat-slot lookup and stop

Any authenticated client may read the slot or stop its confirmed job. See `current` and `stop` for the read-only lookup
and the `jobChanged` confirmation rule. The current route answers idle with 200 `null`. `readChatGeneration` also
accepts an older server's 404 as idle. The registry attributes the first stop, including a participant's `DELETE`.

### Generation channels

`generationJobs.ts` holds the owner clock (`ownerAbsentDeadline`, `removeOwner`, `expireSilentOwners`, `attach`);
`channel.ts` applies it (`absenceDeadline`, `effectiveDeadline`), and its module header holds the deadline checks.

- The tab negotiates `liveness=1` and echoes the `ping` timestamp in a `pong` before checking the event epoch. See
  `expireSilentOwners` for when a socket leaves the owner set and the [older-tab rule](#limitations) for sockets without
  the flag.
- An owner attach checks deadlines before clearing absence, sends the snapshot, then replays channel work. See
  `effectiveDeadline` and `handleAttach` in `channel.ts` for the caps and notice order.
- A job re-sending a failed provider request reports `{ type: "retry" }` (`JobEventInput`); the registry counts the
  reports since the stage last changed and sends the `retry` event with the count, then `retry: null` after a changed
  stage's event. The snapshot replays a count only, as it does the stage.
- `publishProgress` sends a live-update `generation` frame at admission, each stage or retry change and job end. It
  includes previews, identifies the creator across handoff, and fences on the current epoch. The feed's hello snapshots
  running jobs for observers and reconnects ([live-update hello](live-update-feed.md#live-update-hello)).
- Only the feed carries the latest reply's `output` estimate. `accepted`, a transition to `preparing`, and the
  registry-only `outputReset` (a Half Streaming reply rejected by the response checks) clear it; a `retry` keeps it.
  `publishOutputProgress` coalesces count-only changes per job at `GENERATION_PROGRESS_INTERVAL_MS`. Other progress
  publishes immediately with the latest count. A late count cannot reopen an ended job. For the tab's progress store see
  [live updates](live-updates.md#files).

- `sendSocket` allows one oversized chat or window snapshot on an empty queue. Later frames use the normal limit while
  it writes. Overflow drops the socket.
- `provider` callbacks offer `chunks: "append"`: `handleMessage` joins appends for `onChunk`, asks `chunkResync` on gaps
  and holds success for the final `seq`.
- Owner absence bounds only questions and callbacks. Background memory tasks, queued `memoryRecord`, rebuild and the
  memory commands make model requests on a detached channel that refuses all callbacks. No plugin hooks run. The memory
  task service runs queued work without an owner. Test runs, flush, chapters, thread review and compaction preview use
  that channel inside their command jobs (`detachedHostDeps` in `testRun.ts`). See
  [Background memory task](memory.md#background-memory-task) and
  [Where plugin hooks apply](plugin-sandbox.md#where-plugin-hooks-apply).
- A streaming provider request with no callback outstanding, local-network streaming included
  ([Proxying](self-host-server.md#proxying)), goes on after the socket closes until it completes, its transport fails,
  the run fails (a failed checkpoint write cancels its reader; a fatal host failure aborts the run), or the job aborts
  (owner `DELETE`, `stop`, request-id cancel, `JOB_MAX_DURATION_MS`, shutdown, maintenance); the signal reaches its
  fetch through `runInJob` (`server/src/llm/requests.ts`).
- On `disconnected`, request hooks (`editinput`, `editprocess`, `replacerbeforeRequest`, `bodyIntercepter`) end the job.
  A completed reply's hooks skip and the job goes on: `editoutput` and `replacerafterRequest` keep the text (later
  scripts still run). A skipped image produces no image. See [job callbacks](network-jobs.md#job-callbacks) for tab
  routing of missed and skipped warnings and `replaySkippedListeners`.
- The hooks above are the tab's plugin callbacks; the character's and modules' Lua edit hooks run on the server and
  never wait for the tab for hook execution (`runLuaEdit`, `createScriptProcessor`). The server dispatches plugin
  callbacks by name. [Job callbacks](network-jobs.md#job-callbacks) explains which plugin instance answers.

### Job chat and barriers

- Admission seeds `sentChat` and `workingChat` with checked metadata and row JSON from `readChatSource`. `committed`
  advances `workingChat`. `jobChatEvent` rereads as needed.
- A socket negotiates its chat view at upgrade, and a `resync` naming one replaces it (`parseChatView`, `socketViews`):
  `chatView=full` or none takes the job chat whole, `chatView=tail` only as `chatWindow` events. An unknown view at
  upgrade is legacy and in a `resync` keeps the view; an invalid `tailFromMessageId` or unknown `omitMeta` field is
  dropped, not refused.
- `deliverJobChat` keeps each socket's delivered copy in `socketChats` and decides per socket (skip, patch, snapshot).
  It diffs a broadcast once per distinct baseline and reads each distinct window once. With no generated row open, a
  broadcast skips a socket that holds the revision. Attach, takeover and `resync` copies go only to the requesting
  socket. A delivery advances `sentChat` and retires finished generated ids, except a targeted one while another
  follower is open.
- A tail socket's baseline stays the whole stored chat at the delivered revision, and `SocketWindowCoverage` records
  which rows and fields it holds. It takes a `chatPatch` only when `patchFitsCoverage` holds, else its window
  (`chatWindowEvent`): from its first held row, or the last rows, through the newest, read again from any row the job
  still streams outside it. Runners request hydration through `emitRecords`, which reads the stored records and routes
  the job chat through `deliverJobChat`.
- An attach whose `chatRevision` matches the stored revision, with no generated rows, gets no chat frame (a tail socket
  only when the row it named is in the chat). An ended job, or a `chatRevision` other than `sentChat`'s, gets its
  snapshot: whole, or a window read with no whole read once the job ended. Otherwise `attachChat` sends a patch from
  `sentChat`; a tail socket only when it named that revision and a row in it and the patch fits, else its window
  ([measured](../reports/measurements/client/windowed-chat-completion-2026-12-09.md#wire-bytes)).
- A `rows=streamed` socket gets a generated row as `streamed: { generationId, seq }` when `chatPatchEvent` proves its
  raw watermark matches `streaming`, its text matches that checkpoint, and other fields match the base. Owners qualify
  at once, viewers after their attach snapshot (`replySeeded`). Other sockets get whole rows from the same diff.
- A `meta=fields` socket gets a `metaFields` delta for representable keys. The job reuses a targeted write's stored
  delta at its exact base revision and compares metadata for older copies.
- `hydrateAll` flushes pending job writes before building a callback's receipts, including on replay. With no open
  socket, `hydrateJobChat` returns the receipt without reading the chat. Otherwise it decides per socket: a
  `hydration=patch` socket whose copy is of that revision and streaming list (for a tail socket, holding every row still
  generating) gets nothing, else a patch or its snapshot. A socket without the capability gets its snapshot, whole or a
  window, on every barrier. `receiptOf` names a `chatWindow` like a patch.
- Another tracked record goes as a receipt only when every open socket advertised `records=receipt` and took that
  revision (`sentRecords`); otherwise `hydrateAll` sends it fresh. `emitRecords` skips sockets holding it.
- The tab flushes local work and retries remembered hydration. If the tab still lacks the job chat's receipt revision,
  the [callback barrier](chat-store.md#callback-hydration) permits one fenced read even while it streams (a bounded
  window unless the mirror is complete), with the job's held `streaming` list. The hook waits until the tab holds every
  receipt or a newer revision.

### Job handoff

Rules: the comments of `participantJob`, `attach`, `switchOwner`, `takeover`, `armOffer`, `noticeAudience`,
`projectTerminal` (`generationJobs.ts`) and `transferOwner` (`channel.ts`).

- A job keeps its creator (`clientId`: receipts, `owned`, device notices) and gains a current owner (`ownerClientId`:
  callbacks, lanes). Only owner sockets answer and count for `ownerAttached` (MCP included).
- Offers go on the live-update feed (`HandoffOffer`). See `armOffer` for absence and targeted offer deadlines. A
  ticketed attach waits for outstanding deliveries before changing owners. `switchOwner` sends roles and the chat
  snapshot (whole, or its window) to the new owner before `transferOwner` pumps either lane.
- `skipped` reaches only the late-replay recipient; `done.missed` lists delivered `chatOutput` callbacks that settled
  `disconnected`.
- `switchOwner` latches `everHandedOff` when the owner changes; it is never cleared (a creator that took the job back
  keeps it) and moves into the kept outcome, outside the status, whose `handedOff` says who owns the job now.

### Completion holds

`server/src/push/completionHolds.ts` `createCompletionHolds` documents replacement, expiry and overflow.

- `context.completionHoldMs` stays outside `requestFingerprint`, so retries keep the original hold. `notifyCompletion`
  can defer [Web Push](network-jobs.md#push-delivery) while sending the tab notice. Its abort guard prevents late holds.
- The registry calls `onJobEnded` from `finalize`, including forced ends. `app.ts` connects it to the hold's deadline
  and closes holds before `push.close()` in `beginShutdown`.
- The release route uses `requestJob` for current-epoch in-memory ownership history. Any authenticated tab may release a
  hold by the job's admission `requestId` before or after the job ends, provided the job is live or kept and has never
  changed owner. See `registerGenerationRoutes` for the false cases.

## State

- `JobScope` in `server/src/jobs/jobScope.ts` owns the frozen configuration and live overlay contract shared by the
  prompt runner, CBS, and Lua bindings. Only display loads extra target sources and tracks revisions for transform keys.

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
  for memory retention and [receipts](#job-receipts) for restart recovery.
- Epoch changes clear the kept outcomes, request index and cancellation tombstones. An old-epoch ended job stays through
  its grace. The feed's `generationSnapshot` lists only running jobs in the current epoch.
- The server LRU (`createSharedScriptCache` in `server/src/prompt/scripts.ts`) holds [HypaV3 splits](memory.md#recipes)
  and pure `editprocess` results. `runScriptTail` checks `sharedScriptKey` after its job cache. Scripts that parse CBS
  markup, read `@@repeat_back` or emit effects run on a worker each send ([purity](scripts-triggers.md#state)). `app.ts`
  clears the LRU on maintenance and shutdown.
- See [Memory state](memory.md#state) for the process-local memory task registry and writer leases.

## Coupling

- [Server resources](server-resources.md) owns the job's store and its whole-chat and
  [window](server-resources.md#read-budget) reads with `streaming`, plus
  [chat summaries](server-resources.md#chat-summaries) and [chat activity](server-resources.md#chat-activity).
  [Server backups](server-backups.md#maintenance) owns the maintenance gate.
- [Self-host server](self-host-server.md): [Routes](self-host-server.md#routes),
  [Rate limits](self-host-server.md#rate-limits), and [Proxying](self-host-server.md#proxying) for the local-network
  route of a streaming request; its abort rule is in [Generation channels](#generation-channels).
- [Scripts and triggers](scripts-triggers.md): Lua worker gates, trigger effects and the
  [refusal](scripts-triggers.md#command-jobs) of a job's requests under `hooks.pluginsWithheld`; [MCP](mcp.md): the MCP
  registry; [plugins](plugin-sandbox.md): plugin providers. See
  [where plugin hooks apply](plugin-sandbox.md#where-plugin-hooks-apply).
- A standalone LLM request with `channelCall` can borrow the target settings and channel of an outstanding job callback
  through `parentCallback`. Only the current owner qualifies. Callback settlement ends the child request; its fatal
  callback failure can abort the parent job. See [LLM request routing](llm-requests.md#request-routing).
- The registry begins and finishes the job timing row. The runner wraps its script, token, and embedding services with
  `meteredDeps` and changes of job stage advance the timing. See [diagnostics](diagnostics.md#flows) for the history and
  journal projections.

## Invariants

- A job writes only while its admitted epoch and live job token remain valid. Message ownership is checked in the same
  synchronous store transaction as the write. The abort grace allows a final checkpoint before the registry retires the
  token.
- Credentials for server provider requests are resolved server-side; the record stays
  [write-only](server-resources.md#invariants).

## Recipes

- For a reply progress change, follow `runSpeaker` → `createOutputMeter` → `RunningJob.emit` → `publishProgress` and
  `generationSnapshot`. Update `shared/events.ts` and the [tab progress reader](live-updates.md#files) if the feed
  payload changes. Exercise a reconnecting observer and a quiet stream as well as the owner.
- Change the job contract across `shared/jobs.ts`, `server/src/jobs/generationJobs.ts`,
  `server/src/routes/generations.ts`, and `src/ts/network/generationJobs.ts`; hydration belongs to
  [chat store](chat-store.md).
- Add a command job: `GenerationCommand` in `shared/jobs.ts`, `parseCommand` in `server/src/routes/generations.ts`, the
  dispatch in `createGenerationRunner`, and a `ServerJobLabel` in `src/ts/process/serverCommands.ts` for the caller's
  `runServerJob`.

## Tests

The [server harness](self-host-server.md#tests) supplies the authenticated HTTP and WebSocket endpoints. Registry tests
use a controlled runner and clock, and `outputMeter.test.ts` injects a counter and fake timers. For the opt-in receipt
measurement and streaming timing checks see the [slow-test table](test-harness.md#slow-test-table).

- Browser checks: `util/playwright/checkJobProtocol.mjs`, `checkJobHandoff.mjs`, and `checkServerRestartRaces.mjs`
  ([test-harness](test-harness.md)); `e2e`: `e2e/multiClientGeneration.spec.ts`, two-client lock.
- Jobs:
  `pnpm --silent test:agent server/src/tests/{generationJobs*,generationReceipts,generationDelta*,generationChatBaseline,generations,generationBarrier,generationLock,jobChannel*,promptRunner*,outputMeter,completionHolds,rerollRecovery,jobTiming}.test.ts`.
- Translation: `pnpm --silent test:agent server/src/tests/translate.test.ts`. Transform tests:
  [display transforms](cbs-rendering/transforms.md#tests).
- LLM and tokens: `pnpm --silent test:agent server/src/tests/{llmRoutes,llmRequests*,tokenRoutes,tokens}.test.ts`.
- Job modules and CBS: `pnpm --silent test:agent server/src/tests/{jobModules,dynamicAssets,cbs}.test.ts`.
- Job scope and captured memory connection: `pnpm --silent test:agent server/src/tests/jobScopeCharacters.test.ts`.
- Other scripts, memory, MCP, and CBS tests: their owner guides.
- Not tested: `firstMessageDisabled` in the runner's `memoryJob.readSource` and in the memory tasks' `readCurrent`.
  `assemble.hypaMemory.test.ts` covers the assembly side.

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
  prompt work (Jinja rendering, non-worker lore matching) also runs there; local tokenizers run in a worker
  ([tokenizers](tokenizers.md#flows)), so a read and a short count are answered while a long count runs
  ([measured](../reports/measurements/server/tokenizer-worker-2026-11-22.md#a-read-and-a-short-count-during-a-long-count)).
  Decision: owner, 2026-11-10 (known-issues review): worker isolation is a separate design.

### Gotchas

- The job receipt writes are synchronous `node:sqlite` calls on the serving thread. A slow volume delays every request
  while a receipt write runs. A throttled local disk is unmeasured
  ([measurements](../reports/measurements/server/server-measurements-2026-11-01.md)).
