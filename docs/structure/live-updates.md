# Live Updates: Feed Connection, Record and Chat Updates, Feed Locks, Restore Halt

## Scope

- Owns the tab's side of the live-update feed: the connection and its reconnect, what a `hello` reconciles, how a
  `change` frame's record refs and patches, chat entries, and lock lists reach the mirror, when a noticed record or chat
  is read instead, the feed locks, and the halt a restore or import causes.
- Not here: the save cycle, conflicts, and the loop's reads ([resource-sync](resource-sync.md); an update that cannot
  apply waits for [a cycle or refresh pass](resource-sync.md#save-cycle)); the server's feed, frames, and publication
  budget ([live-update-feed](live-update-feed.md)); what a chat patch does to the chat module
  ([chat-store](chat-store.md#summaries-and-refresh)); the restore journal
  ([draft-recovery](draft-recovery.md#journal-writes)); the job sockets sharing `socketLiveness.ts`
  ([network-jobs](network-jobs.md)).

## Files

Identifiers the flows below name are not repeated here.

- `src/ts/network/eventFeed.ts`: client feed socket; `stopEventFeed`, `receive`, `reconcile`, `scheduleReconnect`,
  `resumeReconnect`, `generation`, `advertised`, `RECONCILE_DEADLINE_MS`.
- `src/ts/network/socketLiveness.ts`: shared socket liveness and resume policy; `CONNECT_TIMEOUT_MS`, `STALE_AFTER_MS`,
  `RESUME_AFTER_HIDDEN_MS`, `RESUME_FOLD_MS`.
- `src/ts/storage/resourceSync.svelte.ts`, live-update part: record refresh and restore adapter; `remoteRecords`,
  `remoteCollections`, `patchedRecord`, `canApplyRemote`, `REMOTE_DELAY_MS`, `MAX_REMOTE_READS`, `beforeRestoreReload`.
- `src/ts/storage/chatStore.svelte.ts`: chat updates and feed locks, owned by [chat-store](chat-store.md);
  `stagedMetaFields`, `feedLocks`, `canRefreshChat`, `finishIdleChatRefresh`.
- `src/ts/process/generationProgress.svelte.ts`: the server's running generation jobs as the feed reports them;
  `replaceGenerations`, `noteGenerationFrame`, `resetGenerationProgress`, `runningGenerations`, `foreignGeneration`,
  `generationBadgeChatKeys`, `generationTokensPerSecond`, `generationAverageTokensPerSecond`, `OUTPUT_SAMPLE_WINDOW_MS`.

## Flows

### Feed connection

- `src/ts/bootstrap.ts` starts resource sync, imports browser-local data, registers the remote resource owners, then
  starts `/api/events/ws` with `startEventFeed`. See the `eventFeed.ts` module header for hello reconciliation,
  digest/replay fallback, read overlays, handoffs, registration, and reconnect timing.
- The first connect starts from the boot revisions and cursor ([boot load](resource-sync.md#boot-load)), captured by
  `seedResources` and consumed once through `takeBootEventFeedSeed` in `startEventFeed` before the socket opens, so a
  matching digest needs no listing read. A change to the boot listing belongs in `seedResources`. On a digest mismatch,
  a held cursor equal to the hello's skips the replay, which would select nothing, and reads the full listing.
- A same-epoch `hello` first passes its optional `build` to `noteServerBuild` for the
  [server upgrade notice](network-jobs.md#server-upgrade-notice); a different-epoch hello halts before it. `build` is
  the served client's build id, absent when the server does not know it
  ([live-update hello](live-update-feed.md#live-update-hello)).
- A replay matching the hello digest can supply patches, summaries and row manifests. `reconcileRemote` keeps hints only
  at the listed revision. Normal patch and summary checks still apply. See
  [feed chat entries](live-update-feed.md#feed-chat-entries) for retention.
- A same-epoch `hello` installs feed locks before `reconcileRemote`. The hello-time listing reaches
  [memory task fences](memory.md#background-memory-task) before the resource adapter. See `reconcile` for both reads'
  shared deadline and the advertised-map overlay.
- Each same-epoch hello triggers host command recovery, presence registration, and sender reconciliation. The
  [remote send](network-jobs.md#remote-send) flow owns the HTTP reads woken by `remoteCommand` and `remoteCommandState`.
  `feedConnected` drives the host lock screen as soon as the tab gets that hello, while revision reconciliation may
  still be pending. An immediate `resumeReconnect` replacement retains `feedConnected` and `connectedClients` until the
  replacement socket's hello arrives or the attempt fails.
- `feedConnecting` stays true while a connection is starting or waiting to retry (including that replacement), driving
  the chat marker's connecting state.
- An open connection proactively refreshes its five-minute JWT in band with an `auth` frame at `AUTH_REFRESH_MS` (also
  checked on incoming frames when a hidden tab's timers are throttled), retrying on signing failures without dropping
  presence.
- `registerClient` sends the latest device name after 250 ms of quiet. A hello or change to handoff acceptance, host
  mode or [withheld plugins](plugin-sandbox.md#off-on-this-device) sends it immediately and cancels the timer.
  [Handoff registration](network-jobs.md#job-recovery) determines the worker flag.
- See `generationProgress.svelte.ts` for the lifetime of `hello.generations` and `generation` progress, and
  `translationRuns.svelte.ts` for `hello.translations` and `translation` runs, cleared at the same points
  ([translation](translation.md#server-progress-and-cancel)). The hello task snapshot and `memoryTask` frames feed the
  [memory task fences](memory.md#background-memory-task).
- The opt-in [traffic meter](diagnostics.md#browser) counts outgoing `register` and `auth` frames on send and incoming
  frame bytes before admission, with malformed JSON counted under `other`.
- The [reroll screen](chat-pipeline.md#reroll) uses `hello.rerollInPlace` through `serverRerollsInPlace` and
  `awaitServerRerollsInPlace`. Their `eventFeed.ts` comments describe the connection lifetime and bounded wait.

### Live updates

- `noteRemoteChanges` sends `inlays`, `pluginPermissions` and `characterVersions` to owners set by
  `setRemoteResourceOwner`. `reconcileRemote` hands each owner its listed revisions, using the owner's `reconcile` or
  falling back to `apply` for each listed ref. It treats missing persisted records and held chats as deletions.
- Mirrored entries take a fitting `applyRemotePatch` (`entryPatch ?? patch`). The refresh queue retries waiting patches
  before `applyRemoteUpdates` reads eligible records through `readRefs` alongside writes. See
  [resource sync](resource-sync.md#invariants) for when unchanged modules and presets can retain their identity.
- The `characterVersions` owner only invalidates the snapshots the tab has read
  ([character versions](persistence.md#character-versions)): an older or deleted entry is dropped or held as missing,
  reactive readers read it again, and a read that began before the update fills nothing.
- `applyRemoteUpdates` requests a new character's chat summaries with its record. After insertion, `applyRemoteRecord`
  gives the list to the chat store's `applyRemoteCollection`. A chat or order ref that beats insertion keeps a list read
  pending.
- A remote character deletion crosses into `forgetCharacter({ discard: true })`. The refresh queue shows the reload
  notice when chat work was lost. See `forgetCharacter` for which work is discarded, fulfilled, or retired.
- `applyToMirror` installs every settings section and collection, the five folder collections included, through
  `applySettingsRecord`, so a new settings collection kind needs no live-update code. See `applyToMirror` for when it
  calls `reconcileSelection` in `src/ts/storage/settingsViews.svelte.ts` to resolve this tab's selection against the
  adopted list.

### Chat live updates

- The adapter passes the [`ChangeSet` entry](live-update-feed.md#feed-chat-entries) to `noteRemoteChat`. See
  [summaries and refresh](chat-store.md#summaries-and-refresh) for body and summary admission. `readIdleChats` uses
  `chatRows` for an eligible `rows` manifest, then refreshes the chat through `readChatRefreshes` if
  `finishIdleChatRows` declines the answer.
- `readSharedIdleChats` lets a [checkpoint confirmation](chat-checkpoints.md#chat-checkpoints) join a pending feed read
  that already covers the restored revision. An unknown revision requires a fresh read. Job preflights call
  `refreshStaleChat` without a checkpoint and issue their own read for an eligible chat.
- `chatRefreshWindow` anchors a live tail with `tailFromMessageId` and a detached window with `fromMessageId` and a
  fallback index. `readChatRefreshes` requests a detached window's summary alongside it. A window displaced past the end
  of a nonempty chat gets up to 80 tail rows under the same deadline, reusing metadata only at the same revision.
  Complete chats, a 400 on the window request and missing window answers use whole reads. See
  [composer controls](chat-screen.md#composer-controls) for a send from an older window.
- `applyRemoteChatPatch` stages row diffs and metadata fields before `installChatPatch`. Feed deltas skip the job path's
  `mergeChatMeta`, and feed patches and successful row reads leave job hydration alone.
- `noteRemoteChat` can install the `trashedAt` mark of a held chat before its body or summary is eligible to change.
  [Trash sync](resource-sync.md#chat-trash-sync) describes the live and reconnect deliveries. A newer bare revision
  schedules readback through the chat store's `installChatTrashState`, even when local work still holds the body.
- A list that meets this client's order work uses `canApplyRemoteCollection` and `applyRemoteCollection`; only the
  acknowledgement rebase (`keepPendingOrder`) applies a list over a queued reorder.
- `runRefresh` calls `trimLoadedChats(true)` before choosing reads so an evicted noticed chat refreshes through
  summaries. See `trimLoadedChats` for eviction eligibility.

### Feed locks

- A `change` frame's lock lists reach `noteRemoteStreaming` after its refs, so a fitting `begin` patch inserts the row
  before locking it. The lock takes its revision from that chat's ref in the same frame, or `null` when there is no ref.
  See `noteRemoteStreaming` and `replaceFeedLocks` for replacement and filtering by
  [retired generation](chat-store.md#locks-and-streaming).
- A held lock that a `hello` no longer lists ended while the tab was away, and its reply's last write is missing here.
  `awaitsLastText` counts its chat until the reconcile has compared the revision (`missedEnds`).
- `chatStatus.svelte.ts` uses `onRemoteStreaming` to recheck the named visible chat for a foreign job with no lock,
  including when a list empties. See [chat status](chat-pipeline.md#state).
- The adapter stamps whole-chat and refresh window reads with `issueChatReadStamp` before dispatch and carries it with
  `ChatReadRecord.streaming` to `dropFeedLocksOf`. The shared read type describes snapshot availability. See
  `dropFeedLocksOf` for issue-order precedence, the revision fallback, and deletion.
- Lock readers (`isMessageLocked`, `assertUnlocked`, `lockedChatKeys`), trimming, sidebar status and memory/lore-draft
  fences count feed locks. Refresh, conflict deferral, `acceptRemoteCollection` and deferred reloads use
  `isChatStreamedHere` (this tab's jobs only), so an observer keeps taking checkpoint patches. Of the character list
  reads, only `hydrate` waits on `isCharacterStreamedHere`.
- An edit sent before the lock frame can meet a server generating refusal. See
  [generating refusals](resource-sync.md#generating-refusals) and the first-frame [limitation](#limitations).

### Restore halt

- A tab detects restore/import through a different-epoch `hello` or `epoch` frame, an EpochMismatch 412, or a resource
  read of another epoch, each through `epochMismatch` and the `setEpochMismatchListener` hook in
  `src/ts/storage/resourceClient.ts`.
- `haltForRestore` captures the [restore journal](draft-recovery.md#journal-writes) synchronously before halting saving
  and opening `resourceRestored` via `alertTerminal`. Its comment gives the ordering and wait bounds, including reload
  after a journal failure.
- A restore-refused transform shows no extra toast (`src/ts/parser/transformClient.ts`). `setMutationAdmission`
  (`resourceClient.ts`) checks after signing, immediately before dispatch. A halt seen before a batch requeues chat work
  for that batch and the rest. A halt seen when a request settles returns without requeueing. Queue reads abort and late
  answers apply nothing.
- A job ended by `maintenance` calls `watchForRestore` from `src/ts/process/serverCommands.ts`, so its owner learns of
  replacement even with its socket down; only a watch finding no replacement shows the job's error.

## State

- `advertised` holds server-announced revisions independently of the tab's installed records. It retains a chat's
  `trashedAt` when supplied. `remoteRecords` holds entries awaiting adoption or a read.
- `feedLocks` holds the latest adopted message locks from the feed, whole reads or window reads after filtering retired
  generations. The job follow owns streamed text. See [locks and streaming](chat-store.md#locks-and-streaming).
- `runningGenerations` describes current jobs even before they have a message lock. The
  [progress window](ui-theming.md#other-ui) shows each job's server-measured 5 s recent `rate` (falling back to sample
  deltas) alongside overall average speed since `since`, and uses the connection's clock offset for elapsed time.
  `generationBadgeChatKeys` keeps non-preview jobs' chat keys apart from output samples, so
  [badge](chat-pipeline.md#state) membership does not change with token telemetry.
- Translator and HypaV3 preset collections share their `selectedId` across tabs. Prompt preset, model preset and persona
  selections are local to each tab. See [chat binding](chat-metadata.md#chat-binding).

## Coupling

- [Live-update feed](live-update-feed.md): the server's frames, their admission, and the publication budget; an entry's
  body and `summary` are built there.
- [Resource sync](resource-sync.md): the refresh queue reads what a patch cannot take, `canApplyRemote` keeps a record
  with a local change for its 409, and a conflict's `rebuildConflictRecord` reuses a waiting feed patch.
- [Chat store](chat-store.md): `canRefreshChat`, the lock readers, and the chat list reads; the sidebar status and the
  memory and lore-draft fences read the feed locks.
- [Draft recovery](draft-recovery.md#journal-writes): the restore journal `haltForRestore` waits for. See
  [terminal notices](global-api.md#terminal-and-reload-notices) for the modal it opens.
- [Plugin data access](plugin-data-access.md#gotchas): detached chat-cache reuse depends on `eventFeed.ts`
  `liveFeedCurrent`; preserve its module-header contract when changing reconciliation, liveness or resume
  (`src/ts/plugins/apiV3/detachedChatCache.ts` `bodyCurrent`).

## Invariants

- Live updates preserve unsent record and chat body edits. A matching feed echo of an in-doubt record write can advance
  the saved base without replacing newer mirror text (`adoptInDoubt`). The chat's trash mark has its own admission. A
  remote character deletion can discard its chats' unsent work with the reload notice.
- A feed lock is a lock only: it holds no text, retires nothing, and never holds the save loop.
- A `hello` or `epoch` frame of another epoch halts writes until reload. Other epoch-bearing frames apply only to the
  loaded epoch, including remote command notifications. Presence (`clients`) has no epoch and requires the current
  socket's same-epoch `hello`.
- One connection is current: a late answer of an older connection applies nothing, except its replay or listing's
  epoch-mismatch error.

## Recipes

- A new frame kind or entry form: the server side is [the feed guide's recipe](live-update-feed.md#recipes). Here,
  `eventFeed.ts` parses it, and `noteRemoteChanges` or `noteRemoteChat` applies it under the same rules
  (`canApplyRemote`, `canRefreshChat`), so a form that cannot apply still falls back to a read.

## Tests

- Focused:
  `pnpm --silent test:agent src/ts/network/{eventFeed,socketLiveness}.test.ts src/ts/process/generationProgress.test.ts src/ts/storage/tests/resourceSync{Live,FeedPatches,Patches,Notices,Refresh,Chats,Chats.conflicts,LazyChats}.test.ts`.
  `slow`: none of its own. `e2e`: `e2e/terminalNotice.spec.ts`, restore halt; `e2e/multiClientGeneration.spec.ts`, feed
  locks.
- See [resource-sync fixtures](resource-sync.md#tests) for `FakeResourceServer` and `StoreBackedServer`.
- `src/ts/network/tests/eventSocket.ts` (`FakeSocket`): the shared fake browser socket.
- Character version snapshot invalidation and reconnect reconciliation: `src/ts/storage/tests/characterVersions.test.ts`
  ([persistence](persistence.md#tests)).
- `resourceSyncLazyChats.test.ts` boots from summaries. `resourceSyncFeedPatches.test.ts` can also boot from summaries
  for individual cases. See [resource sync](resource-sync.md#tests) for the wider adapter's summary-boot coverage.
- `src/ts/storage/tests/networkDeltaClient.test.ts` (persistence) covers the boot-seeded first connect and replay hints,
  through `seedResources`, `takeBootEventFeedSeed`, and `startEventFeed`, the production boot path.
- `resourceSyncLive.test.ts` exercises idle and deferred window refreshes. The
  [checkpoint tests](chat-checkpoints.md#tests) cover a restore past the held window.
- Not tested: `receive` handing a same-epoch hello's `build` to `noteServerBuild`. `serverUpdateNotice.test.ts`
  ([network jobs](network-jobs.md#tests)) exercises the notice directly.

## Known Hazards

### Limitations

- Two tabs editing the same record field converge through the 409 path. `canApplyRemote` holds ordinary records with an
  unsent change. `adoptRemoteSecretRecord` holds a credential record when both sibling projections differ from the saved
  text, unless its kind merges by field (`secretSpec`) and the top-level fields do not conflict. Decision: Durable
  Drafts D11, D8, archive.
- A loaded chat noticed without a body or an applicable `rows` manifest is read again when idle (a held window as a
  window, otherwise whole). Causes include a manifest past 64 KiB, a second over-cap write before the row read, or a
  `moved` answer. Decision: Incremental Chat Transport D6, archive.
- A tab can still edit a generating reply before the job's first write's frame arrives (`hello` cannot list a message
  before `begin`), or, with an older server, after an adopted newer read released the locks, until the next write
  (`CHECKPOINT_INTERVAL_MS` while streaming; longer while a job waits). The edit is
  [dropped](resource-sync.md#generating-refusals), the mirror shows it until the next refresh read, and with no retry
  block a later edit can land over the finished reply. Decision: owner, 2026-11-10 (known-issues review): a feed
  reservation is not worth the protocol work for this window.
- The same window decides when an observer refuses a permanent character delete or different-id replace
  (`isCharacterGenerating`). A fix would announce the job's chat reservation in the feed and read lock lists, locking
  the chat's tail. Decision: owner, 2026-11-10 (known-issues review), with the entry above.
