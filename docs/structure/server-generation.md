# Server generation: jobs, channels, transforms, LLM and token routes

## Scope

For job admission, receipts, owner and viewer sockets, handoff, command jobs, reply streaming or completion Web Push
holds, start here. This guide also covers the transform and token routes and the registry's connections to request,
script, translation and memory services.

- [Chat pipeline](chat-pipeline.md) owns the tab's send lifecycle and prompt semantics. [LLM requests](llm-requests.md)
  owns adapter behavior and request interception. [Memory](memory.md) and [translation](translation.md) own their jobs.
- [Network jobs](network-jobs.md) owns the tab's job socket and remote host. The separate
  [live-update feed](live-update-feed.md) broadcasts progress to every connected tab.
- [Transform client](cbs-rendering/transforms.md#script-transform-client) covers display batching and retries.
  [Self-host server](self-host-server.md) owns auth and limiters. [Server resources](server-resources.md) owns storage.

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
- `server/src/prompt/runner.ts` `runPromptJob`, `runPromptSend`, `createJobMemoryHost`;
  `server/src/prompt/outputMeter.ts` `createOutputMeter` (a streamed reply's token count);
  `server/src/prompt/assemble.ts` `assemblePrompt`, `AssemblyHost`;
  `server/src/prompt/{commands,scripts,triggers,postProcess,thoughts}.ts` (`createCommandExecutor`,
  `createScriptProcessor`, `createSharedScriptCache`, `runLuaEdit`, `createTriggerRuntime`, `runEmotionMode`,
  `stripThoughtsBlock`).
- `server/src/prompt/memory/structured/flushJob.ts` handles `runMemoryFlush` on `acquireJobWriter`. See
  [flushing without a window](structured-memory/page-updates.md#flushing-without-a-window).
- `src/ts/process/serverCommands.ts` includes `memoryFlush` in `ServerJobLabel` for the panel's `runServerJob` call.
- `server/src/prompt/transform.ts` `createTransformService`, `partitionKnownResults`;
  `server/src/prompt/transformCache.ts` for result caching, `server/src/prompt/displayScope.ts`
  `createDisplayScopeLoader` for cached reads and the scoped key inputs (`cachedKeyInputs`), and
  `server/src/prompt/displayKinds.ts` `DISPLAY_KIND_CLASSIFICATION` for cache-key dependencies (`keep`, `drop`,
  `identity`, `scoped`, `dynamic`; [keys](cbs-rendering/transforms.md#caches)). Wire shapes: `shared/transform.ts`.
- `server/src/data/generationReceipts.ts` `createGenerationReceipts`: the [job receipts](#job-receipts).
- `server/src/jobs/jobTiming.ts` `createJobTiming`, `meteredDeps`: a job's timed stages
  ([diagnostics](diagnostics.md#flows)).
- Runtimes other guides own: `server/src/lua/` and `server/src/scripts/`, the worker-backed script runtime
  ([scripts and triggers](scripts-triggers.md)); `server/src/llm/` ([LLM requests](llm-requests.md));
  `server/src/translation/runner.ts` ([translation](translation.md)); `server/src/data/vectorCache.ts`
  ([memory](memory.md)). The job wire contract is `shared/jobs.ts`.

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

### Transform, translation, and memory routes

JWT + epoch, authenticated limiter; each route's contract is its registration's comment.

- `POST /api/transform` and `POST /api/transform/continue` (`server/src/routes/transform.ts` `registerTransformRoutes`;
  `TransformRequest`, `TransformContinueRequest`, `TransformResponse`): the script transform's two calls, with
  [confirmations](#transform-confirmations) and source elision on the first. 200 answers go through `compressedJson`
  (about a ninth of the bytes on a 30-message answer,
  [measured](../reports/measurements/server/transform-response-2026-12-03.md)); errors stay plain JSON; every answer is
  `no-store`.
- A 30-message transform miss spends about 3% of its time in per-target setup and the rest in each target's Lua and
  script stages, so its targets share only the scope load
  ([profiled](../reports/measurements/server/transform-miss-profile-2026-12-03.md)).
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

### Transform confirmations

The [tab client](cbs-rendering/transforms.md#script-transform-client) sends `knownKey` to turn an exact successful cache
hit into a `same` confirmation on the first call only; `partitionKnownResults` holds the rule and what still answers in
full. The tab's IndexedDB mirror keeps `knownKey` across reloads. The tab's lookup leaves out viewport and browser
language, so after a resize it still sends `knownKey` with the new `client`: a variant that did not read them answers
`same`, one that did answers in full. The result LRU keeps its defaults (512 entries, 16 MiB).

A `message` target with `knownKey` sends `sourceDigest` (SHA-256 hex of the prepared source's UTF-8 bytes) in place of
`source`; `targetKey` uses it as the source hash, so both forms share entries. A hit answers `same` or in full; a miss
answers `needSource` without a run, and the `cachedResults` probe does so without a load when every miss is digest-only.
The tab resends those targets with `source` at once in a new first call, under the original capture and deadline, or
settles them cancelled once they are no longer current.

### Transform read guards

- The transform cache looks results up by a stable key without the chat revision, viewport, browser language,
  `scriptstate`, `GLGlobalVariables` or the `globalChatVariables` record; a message target's `chatIndex` in it is the
  absolute transcript index the tab captured, which windowing does not move. Each target run owns a `DisplayReadTracker`
  (`server/src/prompt/transformCache.ts`), created in `prepare` and kept in the snapshot, so a two-call target's tracker
  holds the reads before and after the tab's plugin handlers; the handlers themselves set no flag.
- Readers: the CBS host's accessors and its views of the job chat and database (`createJobCbsHost`), Lua `messages()`,
  `lastMessageOf`, `setChatVarChanged` and the image getters (`createLuaBindings`, whose `classifiedDisplayBindings`
  list sends any other binding to `markDisplayFallback`), the Lua clock and random wrappers (`LUA_HARDENING`, reported
  as `LuaRunOutput.volatile`), CBS clock and random macros (`noteVolatile`), the native trigger `getVar` and `v2Random`,
  and `repeatBack` in `runScriptTail`.
- `finish` builds a `ReadGuard` from the tracker and the values the load read (never the target's overlay), then the
  confirmation key `sha256(canonical([stableKey, guardDigest]))`. A variant hits only while each recorded dependency
  matches; the chat revision counts only for transcript or clock/random reads. Up to four variants share a stable key,
  and `noCache` invalidates all of them under the stable key's generation.
- The probe and the load each build one `DisplayReadInputs` object that all their targets share, and each digest of it
  (chat revision, viewport, language, a variable key, a whole map) is computed once per object (`readDigests`): the
  probe's guard checks share the probe's digests, and the load's cache lookups and `buildReadGuard` share the load's.
- The `cachedResults` probe takes the guard inputs from `chatMeta` and the global-variable memo in `displayScope.ts`
  (keyed by that record's revision). A new chat revision still costs one scope load for the `chatCharacters` memo; the
  guarded variants then answer without running.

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
  See [chat trash](chat-store.md#chat-trash).
- The store invalidates the chat's source when trashing it. `app.ts` sends that notice to `createMemoryTasks`'s
  `invalidate`, which cancels older detached work and discards its retained input.
- After an unanswered create, the tab accepts a decoded success/replay or a refusal recognized by `registryRefusal` in
  `src/ts/network/generationJobs.ts`. That includes `requestCancelled`, `requestIdReused`, and 404 with
  `Chat not found`. `stale` and `chatBindingMismatch` fence only this frozen request. A remote host can still prepare
  another create under the same id if the caller brought prior uncertainty.
- Other refusals keep an unanswered attempt uncertain, including `chatBusy`, `chatTrashed`, `groupArchived` and
  pre-lookup auth, limiter and body-reader errors. The server installs no identity for an ordinary refusal.

### Prompt job execution

- `createGenerationRunner` dispatches button, form and manual triggers to `runCommand` and memory commands to their own
  handlers. See `GenerationCommand` in `shared/jobs.ts`, [chapters](structured-memory/writer.md#the-chapter-call), and
  [thread review](structured-memory/threads.md#review).
- `parseCommand` accepts only `{ type: "memoryFlush" }` for this command. Generation admission applies the rebuild lock
  and chat trash checks. `runMemoryFlush` shares recording admission, including memory enabled, algorithm, adoption and
  local summarization checks. A queued or running memory task, a Plugin memory, patch or compaction model, or a request
  trigger refuses it.
- The command takes the writer lease. Its write checks the job fence, epoch, chat source generation, stored algorithm,
  rebuild and adoption holds, and memory revision. `done.result` carries `StructuredMemoryFlushResult` without changing
  chat messages. See [the panel](structured-memory/read.md#the-memory-panel) for the button.
- `runPromptJob` documents the order for a prompt job. `runPromptSend` hands translations and due memory work to
  detached services after final chat writes and before `runPromptJob` emits `done`. A failed hand-off leaves the job's
  outcome intact.
- `runSend` checks the owner at setup and refreshes it before writing delayed input and before prompt assembly. If the
  owner is archived, it ends with status 409 and code `groupArchived`.
- `AssemblyHost` supplies the job's services to `assemblePrompt`. See [chat pipeline](chat-pipeline.md) for prompt and
  lore behavior and [memory](memory.md) for memory algorithms.
- The final token recheck protects the newest user turn and last history entry through merges and edits. See
  [protection at the final re-check](memory.md#protection-at-the-final-re-check) for the MCP and interception reserves
  and the preview distinction. The context report keeps `toolSchemas` and `interceptions` separate from assembled input.
  See [request interception](llm-requests.md#request-interception) for insertion order.
- `runPromptJob` documents the `loreOverBudget` terminal and the writes that survive it. The tab owns the
  [lore stop and retry](chat-pipeline.md#lore). `stopOverLoreBudget` and `inputOriginal` stay outside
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

- `readReply` hands each raw first value to `createOutputMeter` before punctuation trimming or a continue's prefix. See
  `createOutputMeter` for count scheduling and failure handling. The registry publishes the estimate on the feed
  ([generation channels](#generation-channels)).
- In `runSpeaker`, the reply alone can request Half Streaming through `forceStreaming`. See `runPromptJob` and
  `readReply` for checkpoints and `openDeferredRow` for when a quiet reply gets a row. A quiet new reply sends no
  `accepted` for that row, so it keeps the progress estimate. A continue or in-place reroll reuses its locked row.
- Both paths store the raw answer before `editoutput` so the reply survives a hook failure. A failed in-place reroll
  restores the previous candidate. See [response checks](llm-requests.md#response-checks) for the escape path,
  full-stream failure and Half Streaming retries. The runner clears the feed estimate before it requests another reply.
- `captureAlternatives` clones a detached scope before the selected reply's output hooks. Each extra sample then runs
  `editoutput` alone, one at a time, in `createDetachedRunSetup`: Lua and trigger writes reduce into a private scope
  copy, metadata never flushes, tab callbacks are refused, and questions answer `null`. A registered plugin `editoutput`
  hook omits the extra samples with an `alertToast`, because that hook runs in the tab.
- When the tail reaches `writeReplyGenerationInfo`, it checkpoints the new context report and timings before finalizing
  a streamed continue, even when the prior message has no `generationInfo`.

### Reroll in place

- `context.rerollMessageId` (`reroll` only; in `requestFingerprint`; `hello` sends `rerollInPlace`): the first round
  regenerates that reply in place. `runSpeaker` writes the begin group (text cleared, variable restore, `begin` last)
  and assembles without it (`scopeHistoryChat`). Candidate list changes and eviction wait for the final write.
- The begin group's `rerollAttempt` journals the original row and attempt-owned variable writes in the
  `chatRerollAttempts` table (`server/src/data/chatStore.ts`). A payload over `MAX_REROLL_ROLLBACK_BYTES` refuses the
  begin before the text is cleared. `openChatSchema` restores an interrupted attempt's reply and variables on open.
- The runner's `finalize` keeps the new reply or restores the original row while the store undoes the attempt-owned
  variable writes (`rerollAttempt` rollback). Later rounds run as after a send.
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

- `sendSocket` documents the queue limit and whole-chat exception. Termination at that limit follows the usual socket
  drop path.
- `provider` callbacks offer `chunks: "append"`: `handleMessage` joins appends for `onChunk`, asks `chunkResync` on gaps
  and holds success for the final `seq`.
- Owner absence bounds only questions and callbacks. Background memory tasks, queued `memoryRecord`, rebuild, flush and
  chapters make model requests on a detached channel that refuses all callbacks. No plugin hooks run. The memory task
  service runs queued work without an owner. Flush and chapters use that channel inside their command jobs. See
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

- Admission seeds `sentChat` and `workingChat` from the checked revision. The store's `committed` hook advances
  `workingChat`; `jobChatEvent` falls back to a stored read when that baseline cannot answer.
- `deliverJobChat` keeps each socket's delivered copy in `socketChats` and diffs a broadcast once per distinct baseline.
  With no generated row open, a broadcast skips a socket that holds the revision. Attach, takeover and `resync` copies
  go only to the requesting socket. A delivery advances `sentChat` and retires finished generated ids, except a targeted
  one while another follower is open.
- An attach whose `chatRevision` matches the stored revision, with no generated rows, gets no chat frame. An ended job,
  or a `chatRevision` other than `sentChat`'s, gets the chat whole. Otherwise `attachChat` sends a patch from
  `sentChat`.
- A `rows=streamed` socket gets a generated row as `streamed: { generationId, seq }` when `chatPatchEvent` proves its
  raw watermark matches `streaming`, its text matches that checkpoint, and other fields match the base. Owners qualify
  at once, viewers after their attach snapshot (`replySeeded`). Other sockets get whole rows from the same diff.
- A `meta=fields` socket gets changed metadata as a `metaFields` delta instead of `meta`, unless a key cannot be
  represented.
- `hydrateAll` flushes pending job writes before building a callback's receipts, including on replay. `hydrateJobChat`
  can send a receipt without a chat event when every attached socket advertised `hydration=patch` and the revision
  matches `sentChat`. A changed chat can go as a patch or a whole copy. With no attached sockets, or any owner or viewer
  without the capability, hydration sends a whole copy.
- Another tracked record goes as a receipt only when every open socket advertised `records=receipt` and took that
  revision (`sentRecords`); otherwise `hydrateAll` sends it fresh.
- The tab flushes local work and retries remembered hydration. If the tab still lacks the job chat's receipt revision,
  the [callback barrier](chat-store.md#callback-hydration) permits one fenced whole read even while it streams (a held
  tail window stays if its first row survives), with the job's held `streaming` list. The hook waits until the tab holds
  every receipt or a newer revision.

### Job handoff

Rules: the comments of `participantJob`, `attach`, `switchOwner`, `takeover`, `armOffer`, `noticeAudience`,
`projectTerminal` (`generationJobs.ts`) and `transferOwner` (`channel.ts`).

- A job keeps its creator (`clientId`: receipts, `owned`, device notices) and gains a current owner (`ownerClientId`:
  callbacks, lanes). Only owner sockets answer and count for `ownerAttached` (MCP included).
- Offers go on the live-update feed (`HandoffOffer`). See `armOffer` for absence and targeted offer deadlines. A
  ticketed attach waits for outstanding deliveries before changing owners. `switchOwner` sends roles and a whole chat to
  the new owner before `transferOwner` pumps either lane.
- `skipped` reaches only the late-replay recipient; `done.missed` lists delivered `chatOutput` callbacks that settled
  `disconnected`.
- `switchOwner` latches `everHandedOff` when the owner changes; it is never cleared (a creator that took the job back
  keeps it) and moves into the kept outcome, outside the status, whose `handedOff` says who owns the job now.

### Completion holds

`server/src/push/completionHolds.ts` `createCompletionHolds` documents replacement, expiry and overflow.

- `context.completionHoldMs` stays outside `requestFingerprint`, so a retry replays the admitted job with its original
  hold. `notifyCompletion` can defer Web Push while sending the tab's `notification` notice at the usual point. Its
  abort guard prevents a late hold.
- The registry calls `onJobEnded` from `finalize`, including forced ends. `app.ts` connects it to the hold's deadline
  and closes holds before `push.close()` in `beginShutdown`.
- The release route uses `requestJob` for current-epoch in-memory ownership history. Any authenticated tab may release a
  hold by the job's admission `requestId` before or after the job ends, provided the job is live or kept and has never
  changed owner. See `registerGenerationRoutes` for the false cases.

## State

- `JobScope` in `server/src/jobs/jobScope.ts` owns the frozen configuration and live overlay contract shared by the
  prompt runner, CBS, and Lua bindings.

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
- Generation jobs share a regex result LRU for `editprocess`. After the plugin hook, input CBS and the job cache lookup,
  a SHA-256 key covers the parsed text, whether it has a message index, and the ordered scripts with CBS patterns
  expanded. Only successful worker runs with no host callbacks enter the cache. It holds up to 16 MiB, with a 2 MiB
  per-entry limit, and clears on restore, import and shutdown.
- The transform service: its result LRU (up to four guarded variants per stable key, guards charged to its byte limit),
  pending two-call snapshots and pins, plus `createDisplayScopeLoader` (raw configuration and transcript caches, shared
  read-only, with a fresh projection per request, bounded memos of scoped key inputs and record digests, and the current
  global-variable values). Maintenance aborts renders and empties these caches; shutdown aborts renders and clears the
  loader ([CBS rendering](cbs-rendering/README.md), [chat pipeline](chat-pipeline.md)).
- See [Memory state](memory.md#state) for the process-local memory task registry and writer leases.

## Coupling

- [Server resources](server-resources.md) owns the job's store and whole-chat reads with `streaming`, plus
  [chat summaries](server-resources.md#chat-summaries) and [chat activity](server-resources.md#chat-activity).
  [Server backups](server-backups.md#maintenance) owns the maintenance gate.
- [Self-host server](self-host-server.md): [Routes](self-host-server.md#routes),
  [Rate limits](self-host-server.md#rate-limits), and [Proxying](self-host-server.md#proxying) for the local-network
  route of a streaming request; its abort rule is in [Generation channels](#generation-channels).
- [Scripts and triggers](scripts-triggers.md): Lua worker gates and trigger effects; [MCP](mcp.md): the MCP registry;
  [plugins](plugin-sandbox.md): plugin providers. See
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

## Tests

The [server harness](self-host-server.md#tests) supplies the authenticated HTTP and WebSocket endpoints. Registry tests
use a controlled runner and clock, and `outputMeter.test.ts` injects a counter and fake timers. For the opt-in receipt
measurement and streaming timing checks see the [slow-test table](test-harness.md#slow-test-table).

- Browser checks: `util/playwright/checkJobProtocol.mjs`, `checkJobHandoff.mjs`, and `checkServerRestartRaces.mjs`
  ([test-harness](test-harness.md)); `e2e`: `e2e/multiClientGeneration.spec.ts`, two-client lock.
- Jobs:
  `pnpm --silent test:agent server/src/tests/{generationJobs*,generationReceipts,generationDelta*,generationChatBaseline,generations,generationBarrier,generationLock,jobChannel*,promptRunner*,outputMeter,completionHolds,rerollRecovery}.test.ts`.
- Transform and translation:
  `pnpm --silent test:agent server/src/tests/{transform,transformService,transformService.identity,translate}.test.ts`.
- LLM and tokens: `pnpm --silent test:agent server/src/tests/{llmRoutes,llmRequests*,tokenRoutes,tokens}.test.ts`.
- Job modules and CBS: `pnpm --silent test:agent server/src/tests/{jobModules,dynamicAssets,cbs}.test.ts`.
- Job scope and captured memory connection: `pnpm --silent test:agent server/src/tests/jobScopeCharacters.test.ts`.
- Other scripts, memory, MCP, and CBS tests: their owner guides.

## Known Hazards

Other subsystems' runtime limits live with their owners: [chat-pipeline](chat-pipeline.md),
[LLM requests](llm-requests.md), [memory](memory.md) (the vector cache included),
[scripts and triggers](scripts-triggers.md), [plugins](plugin-sandbox.md), and [CBS/rendering](cbs-rendering/README.md).

### Issues

- Unconfirmed: a provider callback that ends `disconnected` fails the request through `endWith` in
  `server/src/llm/requests.ts` and latches a fatal runner error in `server/src/lua/bindings.ts`. The registry's abort
  grace starts only on registry abort, so the chat could stay busy past owner absence plus abort grace. The job watchdog
  still applies. Three runs on 2026-11-14 freed the chat within the absence plus grace and kept any partial reply,
  covering no delivery, disconnect before a chunk, and disconnect after a partial reply.

### Limitations

- `editprocess` scripts that call CBS, read a previous message with `@@repeat_back`, or emit an effect still run in the
  worker on a new send. The regex engine calls CBS for every changed ordinary replacement, including plain text.
- Direct API calls can name an archived group's chat for translation, display transforms, standalone LLM requests,
  Structured Memory edits, checkpoints, chat trash and resource writes. Decision: owner, 2026-11-23
  ([archive boundary](../../STRUCTURE.md#data-and-persistence)).
- For plugin-handler requests, `server/src/prompt/transform.ts` `createTransformService` checks the shared scope against
  the 8 MiB snapshot limit before preparing each cache miss; an oversized scope fails every uncached target, while
  cached hits still answer. Decision: Display Evaluation S3, [archive](../archived-plan/README.md).
- A socket without `liveness=1` never expires for silence. A frozen tab still counts as attached. Pending channel
  requests use their own deadlines and the job watchdog still applies. Decision: Job Protocol D6, archive.
- Without `hydration=patch`, each callback sends the whole job chat. Older tabs can reapply it only after local work
  settles, so traffic scales with callbacks × chat size
  ([measured](../reports/measurements/server/server-measurements-2026-11-01.md)). Decision: Per-Event Server Work D4,
  archive.
- A follower behind a `streamed` row's `seq` requests a whole chat with `resync`, once until the next whole copy. See
  `handleUpgrade` for the logging-only `proto` flag. Decision: Incremental Chat Transport D3, D4, archive.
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
- Job setup parses the whole configuration scope (`jobScopeKinds`). `emitRecords` sends records and other chats whole. A
  job socket without `meta=fields` gets changed chat metadata whole (`ChatPatchBody.meta`). A `ChannelChunk` keeps its
  recovery snapshot, and cumulative text for a tab without the `chunks: "append"` offer, beside the sequenced appends.
  Neither socket is compressed (HTTP JSON reads are). Decision: Audit Findings and Performance Leftovers, archive; Found
  Issues Clearance (owner, 2026-11-09).
- Server CBS evaluation runs on the main thread under cooperative limits, with no hard deadline or heap bound. Other
  prompt work (Jinja rendering, non-worker lore matching) also runs there; local tokenizers run in a worker
  ([tokenizers](tokenizers.md#flows)), so a read and a short count are answered while a long count runs
  ([measurements](../reports/measurements/server/tokenizer-worker-2026-11-22.md)). Decision: owner, 2026-11-10
  (known-issues review): worker isolation is a separate design.

### Gotchas

- The job receipt writes are synchronous `node:sqlite` calls on the serving thread. A slow volume delays every request
  while a receipt write runs. A throttled local disk is unmeasured
  ([measurements](../reports/measurements/server/server-measurements-2026-11-01.md)).
