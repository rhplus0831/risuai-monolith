# Server resources

## Scope

This guide covers the SQLite resource store, normalization, chat tables and checkpoints, search, trash, character
versions and their routes. For record shapes see [persistence](persistence.md), for tab writes see
[chat store](chat-store.md), and for snapshots, restore, backups and file imports see
[server backups](server-backups.md). [Coupling](#coupling) links the server shell, jobs and client owners.

## Files

### Store and chats

- `server/src/data/storePrimitives.ts` holds shared store errors (`ResourceValidationError`, `ResourceConflictError`),
  validators (`isValidResourceId`, `nextRevision`), JSON serialization (`serialize`, `MAX_JSON_DEPTH`), snapshot-walk
  helpers (`snapshotRows`, `snapshotTableGroup`) and chat SQL constants (`MESSAGE_ROLE_SQL`, `COUNT_USER_TURNS_SQL`,
  `STAGED_CHAT_SEQS`), re-exported by `resourceStore.ts` and `chatStore.ts`.
- `server/src/data/resourceStore.ts` opens SQLite (`createResourceStore`, `normalizationStamp`). `ResourceStore` owns
  reads (`readRefs`, `readRefsWithinBudget`, `listRevisions`), writes (`applyChanges`, `deletePluginAndOwnedStorage`,
  `dataHealth`), invalidation (`onChatInvalidated`) and install (`replaceAll`). Snapshots use `walkSnapshotFile`,
  `readSnapshotFile`, `writeValidatedStore`.
- `server/src/data/chatStore.ts` owns chat tables, summaries and memos (`openChatSchema`, `createChatTables`,
  `chatSummary`, `applyGroup`, `copyStagedChats`). `server/src/data/chats.ts` validates chats (`normalizeChatMeta`,
  `normalizeMessage`) with `shared/chatValidation.ts`.
- `server/src/data/kinds.ts` registers normalizers from `server/src/data/normalize/`, projections and `ResourceKind`
  patch options in `DEFAULT_RESOURCE_KINDS`. Follow `server/src/data/normalize/collections.ts` to `shared/inputHooks.ts`
  for input hook lists and to `normalizeItemFolders` in `shared/itemFolders.ts` for module, persona, prompt preset,
  model preset and plugin folders. Plugins patch by name. `PLUGIN_STORAGE_DICTIONARIES` in `shared/pluginStorage.ts`
  declares nested storage fields.
- `server/src/data/checkpointStore.ts` owns tables and validation (`createCheckpointTables`, `walkCheckpointSnapshot`).
  `checkpointService.ts` owns operations (`createCheckpointService`, `save`, `load`, `autoSave`). `contentPages.ts`
  shares `cutRowPages` with [chat history](chat-history.md).
- [Chat](#chat-trash-retention) and [character](#character-trash-store-side) purges live in
  `server/src/data/{chatTrashPurge,characterTrashPurge}.ts` (`createChatTrashPurge`, `createCharacterTrashPurge`).
  [Character versions](#character-version-store-side) and trash use
  `server/src/routes/{characterVersions,characterTrash}.ts` (`registerCharacterVersionRoutes`,
  `CHARACTER_VERSIONS_PATH`, `registerCharacterTrashRoutes`, `CHARACTER_TRASH_PATH`).
- `server/src/data/databaseProjection.ts` builds a flat `Database` for job scopes and upstream export.
  `server/src/data/recordPatchText.ts` diffs stored text (`diffRecordText`).

### Resource routes

`server/src/routes/resources.ts` (`registerResourceRoutes`) uses JWT (`checkAuth`) and the authenticated limiter.
Proxies must preserve [encoded ids](self-host-server.md#gotchas). See `shared/resources.ts` and `shared/chats.ts`.

- `GET /api/resources/:kind` (`epoch`, `items`) and `GET /api/resources?kinds=` project `readKinds` in creation order.
  The latter can add orders with chats (`chats=1`) or summaries (`chatSummaries=1`). `GET /api/resources/:kind/:id`
  reads one record.
- `POST /api/resources/read` returns named records, chats, windows, summaries, rows and collections
  ([budget](#read-budget)). `POST /api/resources/boot` skips cached data and returns the feed `cursor`
  (`server/src/routes/resourceBoot.ts`, `parseBootRequest`, `readBoot`, `ResourceBootRequest`, `ResourceBootResult`).
- `GET /api/resources/revisions` lists refs. `revisions?since=&until=&epoch=` requests coalesced refs and tombstones
  (`ResourceChangesSince`). Both bounds must be nonnegative safe integers and the epoch nonempty (400 otherwise). See
  `listChanges` for coverage, expiry and [retained payloads](#process-memory).
- Writes require the [epoch](#epoch-and-response-rules). `PUT` and `DELETE /api/resources/:kind/:id` take `baseRevision`
  (409 with current revision on conflict). `POST /api/resources/batch` combines resource ops, chat groups and orders.
- `preparePatch` and `writePatch` support nested and `itemKey` forms (`shared/recordPatch.ts`) plus legacy top-level and
  id-keyed patches. The feed uses `entryPatch` for changed entries and name-keyed diffs
  ([client](live-updates.md#live-updates)). Older tabs ignore it.
- Successful reads, batch and `PUT` negotiate compression at `COMPRESS_MIN_BYTES` (`compressedJson`, `Accept-Encoding`).
  Errors use plain JSON.
- `/read`, single-record GET, PUT and batch claim each returned or saved `inlays` id and renew its asset lease
  (`claimInlay`, `server/src/http/assetLeases.ts`) so unsent inlays survive [cleanup](assets.md#asset-mark).
  `InlayResource` allows a missing `created` or a finite timestamp in the `Date` range.

### Credential routes

`server/src/routes/llmSecrets.ts` (`registerLlmSecretRoutes`) registers one family per `WRITE_ONLY_KINDS` entry.
`PUT /api/llm-secrets/<path>` or `/api/secrets/<path>` sets a [credential](llm-credentials.md#credentials). `DELETE`
clears it. Both require JWT, the authenticated limiter, epoch and revision, and return the masked record.

### Message search route

`server/src/routes/messageSearch.ts` (`registerMessageSearchRoutes`) validates `POST /api/chats/search` and encodes its
cursor (`MessageSearchQuery`, `MessageSearchPage` in `shared/messageSearch.ts`). `searchMessages` owns scope, scan
budget and continuation. `chatStore.ts` `searchBatch` matches NFC text literally with ASCII-only case folding. The
[client](chat-pipeline.md#slash-commands-and-search) highlights UTF-16 offsets in NFC snippets.

- Groups and trashed chats give no hits in any scope. Global search also skips trashed characters and the playground.
  Missing ids in an eligible scope give 404.
- Pinned hits show the listed snapshot's name, blank if unnamed. An unresolved pin uses the head name.

### Chat checkpoint routes

`server/src/routes/chatCheckpoints.ts` (`registerChatCheckpointRoutes`) uses `createCheckpointService`, JWT and the
authenticated limiter. Under `/api/chat-checkpoints`, GET lists checkpoints or reads `/policy`. Writes require the epoch
for `PUT /policy` and `POST` to `save`, `rename`, `delete` or `load` ([flow](#chat-writes-and-checkpoints)).

## Flows

### Epoch and response rules

- Mutations require the current `x-resource-epoch` or return 412 `{ error: "EpochMismatch", epoch }`.
  [Maintenance](server-backups.md#maintenance) blocks writes. Shutdown in `app.ts` also blocks reads. Maintenance,
  shutdown and a closed store return 503 with `Retry-After` (`storeErrorResponse`).
- `registerResourceRoutes` sets `Cache-Control: no-store` after early body checks. `app.ts` covers all credential,
  checkpoint, trash and character version responses, including refusals.
- Trash and character-version routes check maintenance before and after `readJsonBody`, cap input at 16 KiB, reject
  unexpected keys (400) and return 409 on store conflict. Malformed JSON gives `Invalid JSON body`. An empty body or
  other media type becomes an empty object and fails shape validation.
- `addStreaming` samples `generationJobs.streamingSnapshot()` synchronously with reads. Whole chats and windows
  (`chats`, `chatWindows`, `chatCollections`, `/api/resources?kinds=…&chats=1`) carry authoritative generation locks.
  Summaries and missing chats omit them. Tabs replace [feed locks](live-updates.md#feed-locks) when the optional
  `ChatReadRecord.streaming` is present.

### Read budget

- `registerResourceRoutes` deduplicates `POST /api/resources/read`. Only `continue: true` or a nonempty `chatWindows`
  list enables `readRefsWithinBudget` (`MAX_READ_RESPONSE_BYTES`). It always serves the first group. A character and its
  collections stay together. Resend `unanswered` for the next round, which can see newer writes. Legacy tabs that
  interpret absence as deletion must omit both options.
- Whole chats and collections can carry [HypaV3 projections](structured-memory/projection.md#the-hypav3-projection),
  charged for eligible `memory_events`. Windows and `chatRows` use stored metadata. Row reads require the requested
  revision or return `moved` with the current revision (null if missing). Even zero-cost moves obey the group cutoff
  (`unanswered.chatRows`). `historyDigestBeforeLast` charges all rows.
- `chatStore.ts` `planWindow` sizes rows with `octet_length` before reading bodies. A nonempty slice keeps at least one
  row. It grows from the tail, `startIndex` or `messageId`, forward from `fromMessageId`, or backward from the newest
  row toward `tailFromMessageId` (up to 2000). See `ChatWindowRequest` for fallback after deletion. Multiple message
  anchors or a tail anchor with `startIndex` or `beforeIndex` give 400.
- `omitHeavyMeta` excludes `memos` and `oocLog`. An explicit `omitMeta` set overrides it, even if empty. The answer
  lists exclusions in `omittedMeta`. `omitAllMeta` or a matching `metaIfNotRevision` sets `metaOmitted`, returns only
  `message` in `data` and charges no metadata bytes. SQLite still reads metadata for `memoCount` and `oocCount`.
- Follow [selection](chat-store.md#selection), [refreshes](chat-store.md#summaries-and-refresh) and
  [job reads](job-hydration.md#attach-and-delivery) for consumers. Older servers ignore unknown anchors.

### Chat summaries

- `chatStore.ts` `chatSummary` and the feed use `summaryWithHead` for the same [projection](#summary-projection).
  Listings include the optional `characterVersionId` and fields from `chatTranslationSummary` and `chatMemorySummary`.
  `lastMessageHead` derives `lastMessageAt` and `lastMessagePreview` from the final row by position (finite `time`, text
  through `formatChatMessagePreview` in `shared/chats.ts`). The `lastMessageHeads` memo is bypassed in transactions.
- Applied by-id groups publish a summary when the projection, time or preview changes, otherwise `summaryBase`.
  Whole-chat writes, no-ops and deletions carry neither (`ChatFeedPayloads`).
  [Recent chats](ui-theming.md#character-catalog-and-recent-chats) and [tab summaries](chat-store.md#last-chatted)
  consume both activity fields.

### Chat activity

Send, continue and reroll update chat activity. A streamed continue refreshes the existing row's time on final write.
Character effects such as memory enable, triggers and Lua setters can advance the character revision. Without script
effects, `preview` and `previewPrompt` leave both unchanged. Ordinary previews can persist start trigger edits.
[OOC previews](server-generation.md#prompt-job-execution) skip that trigger. Tab [ordering](chat-store.md#last-chatted)
falls back to the frozen `lastInteraction`.

### Chat writes and checkpoints

- A conflict rolls back the entire `/api/resources/batch`. The 409 lists every conflict, but not a new chat that lacks
  only a character the same batch creates. `chatStore.ts` `applyGroup` enforces `ChatOp` in `shared/chats.ts`. A
  remembered group id replays its result without writing or publishing. Otherwise a non-null base below the checkpoint
  floor conflicts (`selectRestoreFloor`).
- `omitUnchangedMessageIds` suppresses the `create` or `replace` id list, including on replay, unless ids changed.
  `setText`, `patchText`, `patchMessage` and a `remove` of one message check supplied `TextEditExpectation` fields (text
  length and hash, selected candidate id, candidate revision) against the stored row. A mismatch conflicts even on an
  otherwise eligible by-id edit. So does a `meta` field, memo or lore entry whose stored value has another `heldHash`
  than the op names for it (`expect`, `expectMemos`).
- Removing a message, memo or lore entry that is gone passes, and so does setting what is already stored, except by
  `patchText`, which holds only a span. The same first edit of a lore entry without an id from two devices conflicts,
  since the editor gives it a random id on each (`giveLoreIds`).
- Conditional OOC merges keep the first answer. A stale metadata op skips each `hypaV2Data` or `supaMemoryData` set or
  unset superseded by a job since the base. Other eligible fields still apply. `rememberGroup` stores `refusedMeta`
  indices and refused memory fields for [Recovery Apply](draft-recovery.md#apply).
- `chatMemosError` in `shared/chatMemos.ts` checks `memos` on create, changed maps on replacement and the resulting map
  after set, unset, merge or removal. `memoPins` alone changes only the pin flags of existing memos. Unrelated edits
  preserve even malformed maps. `ResourceValidationError` holds queued writes behind the
  [refusal banner](resource-sync.md#refusals-and-quarantine).
- `targetedMeta` reads up to 100 identifier keys once (`readMetaFields`), carries normalized values across ops and
  patches the projection and stored fields (`ChatMetaWrite`, `json_set`, `json_remove`). A lone one-entry `toolCalls`
  merge into a map handles only that entry. Structural writes, `patchLore`, `selectCandidate`, reroll rollback and
  unsupported keys use whole metadata as needed.
- By-id writes fetch touched rows (`TOUCHED_ROWS_SQL`). `messageCount` uses `messageCounts` or `COUNT(*)` on a miss.
  HTTP results omit [own changes](live-update-feed.md#own-chat-changes) and
  [feed entries](live-update-feed.md#feed-chat-entries).
- After `append`, only the newest non-comment message or a live job's row keeps `scriptstateCheckpoint` and candidates'
  `scriptstateAfter`. Restoring absent snapshots via `setMessage` or `patchMessage` requires an admitted generation or
  lock owner. See `candidateRows` for `cleared`.
- Within the transaction, `beforeChatLoss` precedes `replace`, a multi-id `remove`, permanent `deleteChat` and each chat
  in `deleteCharacter`. An admitted [history capture](chat-history.md#before-a-loss) reads the last commit on another
  connection while the write waits, potentially seconds.
- Checkpoint `load` checks the captured pin and [orphaned overrides](chat-checkpoints.md#chat-checkpoints) before taking
  the summary-writer lease. The safety checkpoint, replacement,
  [memory restore](structured-memory/lifecycle.md#a-checkpoint) and restore floor commit together. See
  `checkpointService.ts` for invalidation and `shared/chatCheckpoints.ts` for `CHECKPOINT_CHAT_FIELDS`.
- After terminal `done` for send, continue or reroll, `generationJobs.ts` calls `onChatJobDone`. `autoSave` stages a due
  capture before the transaction, rechecks the chat revision and memory source (revision and latest run), and retries on
  conflict. Its comment covers the user-turn threshold, initial capture and baseline reset.

### Chat Trash

- `server/src/routes/chatTrash.ts` handles `POST /api/chat-trash/{trash,restore,delete}` with
  `{ characterId, chatId, revision }` and epoch. `changeChatTrash` returns revision, mark and summary (pre-delete for
  `delete`). Satisfied trash or restore is a no-op.
- Trash and restore accept older tokens of this incarnation. Delete requires the exact revision of a trashed chat
  (`stale`, `notTrashed`). `chatHeld` blocks trash and delete (`generating`). The last active chat cannot be trashed
  (`lastActiveChat`). Restore ignores job holds.
- After replay and retry expiry checks, legacy batch deletes of existing chats get `useTrash`. Trashed chats refuse
  edits and checkpoint mutations (`chatTrashed`), allow checkpoint listing and skip `autoSave`.
  [Character versions](#character-version-store-side) can still change card-dependent metadata. See
  [tab conflicts](resource-sync.md#chat-and-order-conflicts).
- Trash blocks generation after request-id replay, manual memory tasks, OOC answers and translation (including
  follow-up). Structured Memory checks the mark in `fenced` and rebuild abandonment. Invalidation cancels queued and
  running memory tasks, skipping `noteSourceReplaced` and leaving no stop reason so paused rebuilds can resume.

### Chat Trash retention

`startBackgroundTasks` schedules both trash purges after one minute and then hourly. Each yields between candidates and
stops for maintenance. `beginShutdown` stops the timers and `dispose` drains both before store close.
`expiredTrashedChats` uses [`chatTrashDays`](settings-i18n.md#pages). Each `changeChatTrash("delete")` transaction
rechecks epoch, revision, mark, cutoff and `chatHeld`. Skips retry next run.

### Plugin uninstall store side

- The [uninstall route](self-host-server.md#routes) calls `deletePluginAndOwnedStorage`. One transaction requires a
  matching `plugins` record and `baseRevision` plus the `deleteOwnedStorage` flag, removes every matching entry and
  queues the name in `pendingPluginStorageDeletion` when the flag is true.
- `reconcilePluginStorageInTransaction` prunes pending `_ownedPluginStorage` namespaces and clears their rows unless the
  name is installed. It runs on uninstall, at `commitTransaction` while pending, and via
  `reconcilePendingPluginStorageDeletions` on open and storage maintenance.
- `PluginUninstallResult` (`shared/pluginUninstall.ts`) carries revision acknowledgements and removal summaries. Storage
  key lists over 16 KiB return `null` for readback. Full singleton bodies stay off this route.

### Character trash store side

- `POST /api/character-trash/{trash,restore,delete}` takes `{ characterId, revision }` and epoch (bad shape gives
  `InvalidCharacterTrashRequest`). See [tab sync](resource-sync.md#character-trash) and
  [UI](characters-modules.md#character-trash).
- `changeCharacterTrash` accepts older tokens of this incarnation for trash and restore. Repeating either is a no-op.
  Delete requires exact revision and a trash mark (`stale`, `notTrashed`). `characterHeld` or chat locks block trash and
  delete (`generating`). Trash stamps `trashTime` with server time and restore removes it.
- Trash and restore return revision, mark and full data, compressed if large (owner, 2026-12-09, transport-traffic
  audit). Delete returns the old revision and mark with `deleted: true`.
- Character deletion cascades through `deleteCharacter` and `deleteCharacterVersions`, publishing a tombstone per owned
  snapshot. This includes generic and batch deletes. A batch deleting a character cannot also change its chats or a
  snapshot it owns or would own (400).
- Ordinary writes preserve `trashTime` (`ownCharacterTrashTime`, `preparePatch`). A valid mark on create uses server
  time. Generic deletion of a trashed character conflicts with `useCharacterTrash`.
- The [purge](#chat-trash-retention) scans `expiredTrashedCharacters` and rechecks each mark and expiry in its own
  transaction (`CHARACTER_TRASH_RETENTION_MS`, `shared/characters.ts`). Whole-store replacement restarts retention at
  restore time for valid marks, preserves zero as active and removes other invalid marks.

### Character version store side

- `POST /api/character-versions/{merge,activate,delete}` takes the exact `shared/characterVersions.ts` request and
  epoch. Self-merge, extra keys and the retired `pruneOrphanedLoreOverrides` boolean give
  `InvalidCharacterVersionRequest`.
- In one `store.transaction`, `versionHeads` checks every named character for existence, active status and exact
  revision (`stale`). Merge and activation reject groups (`groupArchived`) and jobs, locks or memory rebuilds even on
  trashed chats (`generating`, `versionChangeHeld`). Refusals precede writes. Refs publish together after commit.
- `mergeCharacterVersion` leaves the source untouched. `activateCharacterVersion` requires a listed, owned `versionId`
  (`characterVersionGone`) and retains that snapshot. Both call `replaceHeadCard`, which saves the displaced head
  (`extractCardSnapshot`, new UUID and server `createdAt`) last in `versions`. `overlayCharacterVersion` replaces card
  fields including absences, then `put` applies character defaults.
- `cardChats` reads names, pins, greeting indices and overrides, including trash. Pinned chats stay unchanged. Others
  pin to the displaced card (`pinPrevious`, `pinUnpinnedChats`) or follow the new one. `transitionGreetingIndex` updates
  `fmIndex` only for a different displayed greeting.
- Removing orphaned `loreOverrides` requires a `pruneToken` matching operation, character revisions, affected chats and
  the full overrides to remove. Mismatch or omission gives `chatLoreOverrideOrphaned` with current chats, entries and
  token. `writeCardChats` updates only `characterVersionId`, `fmIndex` and overrides via `writeChatMeta`, advancing each
  changed chat one revision and publishing its summary.
- `deleteCharacterVersion` refuses an unlisted id (`characterVersionGone`) or a pin (`versionInUse`, `chatCount`
  includes trash). Jobs do not block it. It unlists the snapshot and deletes only an owned record.
- Only these two change the `versions` of a stored character (`versionChange` on `put`). Every other write of it keeps
  the stored list, an older copy's included (`ownCharacterVersions`, `preparePatch`). A create keeps its own.
- Live `characterVersions` PUTs, batch replacements and field patches require a stored owner, including one trashed or
  created in the batch. `server/src/data/normalize/characterVersions.ts` checks card keys without filling defaults. See
  [effective character](server-generation.md#effective-character) and [tab sync](resource-sync.md#character-versions).

## State

The store lives under `save/` ([Disk layout](self-host-server.md#disk-layout)). See
[snapshot state](server-backups.md#state) for the files backed by it.

### Store tables

`data/resources.sqlite` uses schema version 4. `openChatSchema` moves version 3's inline metadata to
`chatMetadata(chatSeq, meta)` alongside the projection rebuild. Revisions and trash marks stay in `chats`, so
message-only writes leave metadata untouched. Missing metadata stops open and preserves recovery journals. Older servers
refuse version 4.

- `resourceStore.ts` `STORE_TABLES_SQL` defines resources and metadata, including the epoch, normalization stamp,
  summary projection version and `durableWriteCount` for periodic [snapshots](server-backups.md#snapshots-and-archives).
  Before normalization, `initialize` ensures `resources_kind_seq` on `resources (kind, seq)` for ordered reads. The
  index sits outside the snapshot layout.
- `chatStore.ts` defines chats, ordered messages, generation fences, chat orders and indexes. `openChatSchema` adds
  `chats.trashedAt` if missing and indexes marks for expiry. This nullable server timestamp survives ordinary writes.
  `meta.trashedAt` is custom metadata.
- `changes` records refs and tombstones within each write transaction for `listChanges`. Startup normalization bypasses
  the log. Snapshots include it. Whole-store replacement ignores the copy and clears entries while keeping the cursor
  sequence.
- `chatGroups` receipts, `chatRestoreFloors` checkpoint barriers and `chatMemoryWrites` job revisions per memory field
  belong to one chat incarnation. All survive restart and clear on whole-store replacement, as does
  `pendingPluginStorageDeletion` ([plugin uninstall](#plugin-uninstall-store-side)).
- `chatRerollAttempts` holds the previous reply and attempt-owned variables, bounded by `MAX_REROLL_ROLLBACK_BYTES` and
  `MAX_REROLL_ROLLBACK_TOTAL_BYTES`. `settleRerollAttempt` restores the reply and each variable that still holds what
  the attempt left, then clears the row. It runs before the next write or job of a chat whose job ended without a final
  write, and in `openChatSchema` before summaries are rebuilt. `walkChatSnapshot` applies the same before install.
- A journal row whose original has no room among the candidates stays, without its variables, and a restore drops it. A
  row that cannot be read never stops the open. It is deleted unless its reply is unfinished, and a restore refuses a
  malformed payload.
- [Checkpoint](#checkpoint-tables) and [memory](structured-memory/store.md#memory-tables) tables are optional groups in
  snapshots.

### Summary projection

- `chatSummaries` derives from `chatMetadata.meta` (`CHAT_SUMMARY_TABLE_SQL`, `summaryText`). At read and publish time
  [summaries](#chat-summaries) gain time, preview and any trash mark. `ChatRecord.trashedAt` carries the nullable mark.
- `advanceSummary` advances only from the previous chat revision. See `freshSummaryText` for fallback and its
  transaction guard. After normalization, `openChatSchema` rebuilds missing and stale rows. A projection failure rolls
  back the schema transaction and closes the store.
- Bump `SUMMARY_PROJECTION_VERSION` for stored shape changes to force a full rebuild on open
  (`summaryProjectionVersion`). Update `CHAT_SUMMARY_FORMAT` in `shared/chats.ts` for all summary changes, including
  derived fields, to invalidate [boot cache](resource-sync.md#boot-cache) claims.

### Checkpoint tables

`server/src/data/checkpointStore.ts` `CHECKPOINT_SCHEMA_SQL` defines `chatCheckpoints`, content-addressed
`checkpointPages`, `checkpointPageRefs` and `chatCheckpointPolicy`. A snapshot may omit the entire group.
`walkCheckpointSnapshot` validates a present group with `snapshotTableGroup` and checks ordered message pages, field
hashes and the [memory manifest](structured-memory/lifecycle.md#a-checkpoint). `chatRestoreFloors` is outside that
group.

Deleting or pruning a checkpoint removes its newly unreferenced pages in the same transaction. Chat deletion can leave
pages for store open or a scheduled [asset mark](assets.md#asset-mark) to collect. Restore keeps referenced pages only.

### Store open and normalization

- Before normalization drops `apiKey`, startup and snapshot staging use
  `server/src/data/migrations/characterTtsCredentials.ts` to preserve legacy character TTS keys as named credentials.
  Deterministic ids gain suffixes on type or key conflicts. `supaMemoryPromptRewrites` keeps a nonblank
  `supaMemoryPrompt` the same way, as a new unselected HypaV3 preset.
- Every open runs both migrations, deletes retired kinds and creates missing `materialize` singletons with defaults. A
  matching `normalizationStamp` skips only the full `normalizeStoredRecords` scan. Rewrites advance revisions, retain
  `seq` and epoch, count as writes and publish no feed rows. [Install](server-backups.md#install) runs no pass.
- See `initialize` for layout checks and `assertSnapshotHeader` for restore checks.

### Store connection

`initializeAutoVacuum` sets new files to incremental auto-vacuum before WAL
([storage maintenance](self-host-server.md#storage-maintenance)). The connection uses `journal_mode=WAL`, explicit
`synchronous=FULL`, `busy_timeout=5000` and `foreign_keys=ON`. Acknowledged writes do not depend on SQLite's build
default. `RISU_SQLITE_SYNCHRONOUS=normal` changes only this connection on slow local volumes
([Limitations](#limitations)). [Chat history](chat-history.md) remains `FULL`. Request history, job receipts, vector and
[token count](tokenizers.md#state) caches use `synchronous=NORMAL`.

### Process memory

- The store keeps its epoch and `writeCount` (committed writes since open, separate from the durable count).
- `retainPayload` holds at most 4,096 feed entries and 2 MiB for replay. Only keys written once in the interval can
  replay base-dependent payloads. A chat written more than once can still carry its latest retained summary and mark.
  Restart and whole-store replacement drop the cache.
- `patchBases` caches cut records for `writePatch`. Reuse requires identical stored text even after rollback.
- `chatSourceGeneration` tracks invalidation in this process, and `withdrawals` counts withdrawals. The store also holds
  listeners for `onChatInvalidated`, `onMessagesChanged` and `onWithdrawn`.

## Coupling

- [Self-host server](self-host-server.md) owns [routes](self-host-server.md#routes),
  [limits](self-host-server.md#rate-limits), [request bodies](self-host-server.md#request-bodies), and
  [file publication and the one-process rule](self-host-server.md#invariants). See [resource sync](resource-sync.md) and
  [backup UI](backup-sync-hub.md) for tab behavior.
- [Generation jobs](server-generation.md#invariants) write under a job token. `app.ts` connects `onChatInvalidated` to
  `memoryTasks.invalidate`. `server/src/prompt/displayScope.ts` keys its transcript cache by `chatSourceGeneration`.
- `onWithdrawn` tells the [Claude cache warmer](llm-requests.md#server-request-layer) which requests a committed write
  may have taken something back from. `server/src/data/withdrawals.ts` lists the records and chat fields that count. A
  writer that is part of an exchange passes `automatic` to `applyChanges` or `memory.write`, and the scheduled sweep of
  unused pictures passes it to `delete`. They then report nothing.
- `onMessagesChanged` sends committed rewrites and retractions to
  [memory reconciliation](structured-memory/lifecycle.md#retraction-and-edits), including speaker changes a legacy
  content hash could miss.
- Search, generation and manual memory filter [archived groups](characters-modules.md#archived-groups). Generation
  admission reads the owner via `readRefs` after request replay and the trash check.

## Invariants

- Reject stale [epochs](#epoch-and-response-rules) before writing. Keep `store.transaction` synchronous and publish
  [feed changes](live-update-feed.md#coalescing-and-publish-order) only after commit. Keep the
  [publication budget](live-update-feed.md#publication-budget) separate from the writer's own changes. See
  [chat writes](chat-store.md#chat-writes), [restore floors](chat-checkpoints.md#restore-floor) and
  [conflict recovery](resource-sync.md#conflicts).
- Write live chat metadata and its matching projection through `chatStore.ts` `writeChatMeta`. Its comment identifies
  the restore writers.
- `llmSecrets` and `secrets` are write-only. Reads, boot and PUT mask values via `project`. Job hydration excludes these
  kinds (`HIDDEN_HYDRATION_KINDS`). Plain writes reject credential leaves. Trusted server writers such as upstream
  import can store values. Provider and auxiliary requests resolve them [server-side](server-generation.md#invariants).

## Recipes

1. Register a `ResourceKind` in `DEFAULT_RESOURCE_KINDS` with `schemaVersion` and a pure, idempotent `normalize` (throw
   `ResourceValidationError` to reject). Set `singleton` for one record and `materialize` to create it from
   `normalize(undefined)`. Avoid route names, including `revisions`.
2. Routes, snapshots and archives pick up registered kinds. For the tab, add `RESOURCE_KIND` and
   `BOOT_CACHE_ELIGIBILITY` entries in `shared/resources.ts`. Exclude kinds read only by id, such as
   `characterVersions`, from `BOOT_RESOURCE_KINDS`. For settings follow [field ownership](persistence.md).
3. For kinds in `jobScopeKinds`, add a `DISPLAY_KIND_CLASSIFICATION` entry
   ([display transforms](cbs-rendering/transforms.md#recipes)).

## Tests

- [Shell tests](self-host-server.md#tests) describe the in-process server.
- `server/src/tests/chatStoreHarness.ts` creates memory and file stores, seeds chats and cleans up via
  `registerChatStoreHooks`.
- `server/src/tests/chatDeletion.ts` uses two commits to trash and delete, passing the first revision to the second.

### Focused checks

- Store, chats and checkpoints
  `pnpm --silent test:agent server/src/tests/{storePrimitives,resourceStore,normalizationPass,chats,chatStore*,chatPatch,chatSourceGeneration,chatSummaries,chatCheckpoint*,sqliteSynchronous,rerollRecovery}.test.ts`.
- Routes and patches
  `pnpm --silent test:agent server/src/tests/{resources*,resourceCompression,resourcePatchParts,recordPatchText,auxiliarySecrets,messageSearch,chatWindowEfficiency}.test.ts`.
  Use `--all` for the [slow](test-harness.md#slow-test-table) production cache budget in `resourcePatchParts.test.ts`.
- Kinds and normalizers
  `pnpm --silent test:agent server/src/tests/{kinds,resourceKinds,normalizeCharacters,normalizeCollections,normalizeModules,normalizeSections}.test.ts`.
- Trash routes and purges with injected clock and intervals
  `pnpm --silent test:agent server/src/tests/{chatTrash,chatTrashPurge,characterTrash,characterTrashPurge}.test.ts`.
- Character versions `pnpm --silent test:agent server/src/tests/characterVersions.test.ts`.
- Lazy chat reads and two-client sync `pnpm --silent test:agent --e2e e2e/lazyChats.spec.ts e2e/multiClient.spec.ts`.

## Known Hazards

### Limitations

- An in-flight translation can commit after restore. While trashed its commit fails, wasting the model call. Decision:
  owner, 2026-11-22 (restore keeps chat identity).
- `server/src/routes/resourceBoot.ts` `bootItems` recomputes every item's hash in a stale item-kind record on each boot
  read. The cache saves transfer bytes only. Decision: Boot Resource Cache S4, [archive](../archived-plan/README.md).
- The SQLite resource store assumes one server process and a local filesystem
  ([Invariants](self-host-server.md#invariants)). Network filesystems are unsupported. Decision: Server Byte Budgets Q1,
  archive.
- `RISU_SQLITE_SYNCHRONOUS=normal` trades durability for commit time: commits skip the WAL fsync, so a power failure or
  OS crash may lose the latest acknowledged commits (no fixed window). The database stays consistent and a process crash
  loses nothing. The client's draft journal drops what an acknowledged commit carried, so a lost commit is not
  recovered. Decision: Server Byte Budgets Q1, archive.
- `GET /api/resources?kinds=…` (boot fallback) and `GET /api/resources/:kind` return whole kinds outside the read
  budget. Boot needs one committed state. Paging would require `unanswered`. Decision: Server Byte Budgets, Later,
  archive.
- The soft [read budget](#read-budget) charges stored bytes. A first chat or collection can exceed 16 MiB (appends have
  a 100 MiB per-request cap and no lifetime cap). Reads with neither `continue: true` nor chat windows return in full.
  The budget leaves wire size, heap use and concurrency uncapped. `readRefs` and `JSON.stringify` run on the serving
  thread. Decision: Server Byte Budgets D2, D3, and Q3, archive.
- The change log is bounded by rows ([Store tables](#store-tables)): ids may be 512 UTF-16 units, so 20,000 rows made an
  82 MB database in a 2026-11-05 probe (a few MB with UUID ids), and pruning with `DELETE` leaves the file allocated.
  Size [retained snapshots](server-backups.md#state) and native archives for the log as well. Decision: Found Issues
  Clearance Q4 (owner, 2026-11-09): a byte bound costs a `SUM(length(id))` per prune, and a VACUUM would stall every
  commit.
- Keep the legacy folder handling in `server/src/data/normalize/collections.ts` `normalizeCharacterOrder` compatible
  with the client boot repair. Decision: owner, 2026-11-10 (known-issues review): a normalizer does not drop legacy
  data.

### Gotchas

- `server/src/data/chatStore.ts` `chatFeedChange` captures changed metadata field names at write time for its row
  manifest. Preserve those names when changing the feed format. `readRows` sees only current metadata and cannot
  reconstruct that diff.
- `store.dataHealth` removes orphan chats with SQL inside `store.transaction`. Its `deletedChat` hook records the feed
  ref and invalidation and clears the chat caches. Removal skips `beforeChatLoss`
  ([chat history](chat-history.md#before-a-loss), [data health](self-host-server.md#data-health)).
- The HTTP body cap bounds input before `storePrimitives.ts` `serialize`. In-process callers can spend more work before
  depth validation refuses their data.
- The running-server identity in the [normalization stamp](#store-open-and-normalization) comes from
  `resolveNormalizationIdentity` ([build info](build-test-platforms.md)). Injected kinds disable the scan skip in
  `app.ts`. Every open still runs `openChatSchema`.
- Keep normalization independent of configuration and environment. Bump `NORMALIZATION_VERSION` for an output change git
  cannot see (every commit changes the stamp).
- A server from before the stamp ignores it, so running one and then returning to the very commit that wrote the stamp
  skips the pass until the next commit.
