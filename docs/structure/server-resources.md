# Server resources

## Scope

- Owns the server side of the resources: the SQLite resource store, chat tables, resource kinds and normalization, chat
  checkpoints, and their routes.
- Snapshots, restore, version-2 and upstream backups, and the module, CharX, and Realm import transfers belong to
  [server backups](server-backups.md).
- Shapes and revisions belong to [persistence](persistence.md), chat writes to [chat-store](chat-store.md); the backup
  UI and the client's archive reader to [backup-sync-hub](backup-sync-hub.md).
- Neighbors: [self-host server](self-host-server.md) owns the process, the middleware order, request bodies, limiters,
  auth, asset storage, and the `save/` map. [Server generation](server-generation.md) owns jobs that write the store.
  The [live-update feed](live-update-feed.md) distributes committed changes.

## Files

Each route's body, answer, statuses, and caps are the comment above its registration; the store modules' rules are their
headers and method comments.

### Store and chats

- `server/src/data/resourceStore.ts` `createResourceStore` (`ResourceStore`: `applyChanges`, `readRefs`,
  `readRefsWithinBudget`, `listRevisions`, `replaceAll`, `onChatInvalidated`, `deletePluginAndOwnedStorage`,
  `dataHealth`; `walkSnapshotFile`, `readSnapshotFile`, `writeValidatedStore`, `normalizationStamp`): the SQLite store,
  its open, and its install.
- `server/src/data/chatStore.ts` (`openChatSchema`, `createChatTables`, `chatSummary`, `applyGroup`, `copyStagedChats`)
  and `server/src/data/chats.ts` (`normalizeChatMeta`, `normalizeMessage`): the chat tables, their summaries and memos,
  and chat validation.
- `server/src/data/kinds.ts` declares normalization, projection and patch behavior in `DEFAULT_RESOURCE_KINDS`
  (`ResourceKind`), with per-kind normalizers in `server/src/data/normalize/`. For input-hook lists and the folder kinds
  (module, persona, prompt preset, model preset and plugin folders), follow `server/src/data/normalize/collections.ts`
  to `shared/inputHooks.ts` and `shared/itemFolders.ts` `normalizeItemFolders`. For plugin storage's nested dictionaries
  and the plugin list's name-keyed patches, follow `PLUGIN_STORAGE_DICTIONARIES` in `shared/pluginStorage.ts` and the
  kind declarations.
- `server/src/data/checkpointStore.ts` (`createCheckpointTables`, `walkCheckpointSnapshot`) and
  `server/src/data/checkpointService.ts` (`createCheckpointService`: `save`, `load`, `autoSave`): checkpoints.
  `server/src/data/contentPages.ts` (`cutRowPages`) shares the page boundaries with [chat history](chat-history.md).
- `server/src/data/chatTrashPurge.ts` (`createChatTrashPurge`), the [purge](#chat-trash-retention).
  `server/src/routes/characterTrash.ts` (`registerCharacterTrashRoutes`, `CHARACTER_TRASH_PATH`) and
  `server/src/data/characterTrashPurge.ts` (`createCharacterTrashPurge`):
  [character trash](#character-trash-store-side). `server/src/routes/characterVersions.ts`
  (`registerCharacterVersionRoutes`, `CHARACTER_VERSIONS_PATH`): [character versions](#character-version-store-side).
- `server/src/data/databaseProjection.ts` (the flat `Database` projection of a job's scope and the upstream export) and
  `server/src/data/recordPatchText.ts` (`diffRecordText`, the stored-text diff for record patches).
- The store publishes on the [feed](live-update-feed.md#coalescing-and-publish-order).

### Resource routes

`server/src/routes/resources.ts` `registerResourceRoutes` and `server/src/routes/resourceBoot.ts` (`parseBootRequest`,
`readBoot`): JWT (`checkAuth`) and authenticated limiter. Only writes need the [epoch](#epoch-and-response-rules).
Proxies must preserve encoded ids ([Gotchas](self-host-server.md#gotchas)). Shapes: `shared/resources.ts`
(`ResourceBootRequest`, `ResourceBootResult`, `ChatReadRecord`) and `shared/chats.ts`.

- Reads: `GET /api/resources?kinds=` (whole kinds, one committed state), `POST /api/resources/read` (named records,
  chats, chat windows, summaries, rows, and collections; the [read budget](#read-budget)), `POST /api/resources/boot`
  (skips what the tab holds; carries the feed `cursor`), `GET /api/resources/revisions` (revision refs),
  `GET /api/resources/:kind`, and `GET /api/resources/:kind/:id`.
- Writes, + epoch: `POST /api/resources/batch` (resource ops, chat groups, chat orders; a conflict applies nothing),
  `PUT` and `DELETE /api/resources/:kind/:id` (`baseRevision`; 409 with the current revision).
- The successful answers of the reads, batch and `PUT` go through `compressedJson`, which compresses an answer of at
  least `COMPRESS_MIN_BYTES` per `Accept-Encoding`; error answers are plain JSON.
- Write patches: `preparePatch` and `writePatch` apply nested and `itemKey` forms (`shared/recordPatch.ts`) and older
  clients' top-level and id-keyed ones. The feed's `entryPatch`, which older tabs ignore, carries changed entries and
  name-keyed item diffs ([client side](live-updates.md#live-updates)).
- `revisions?since=&until=&epoch=`: coalesced refs/tombstones (`ResourceChangesSince`); no `since`: whole listing.
  Bounds require nonnegative safe integers and epoch nonempty (else 400). Coverage/expiry: `resourceStore.ts`
  `listChanges`; epoch checks match listings. A key written once in the interval also carries its feed payload while the
  process still retains it (`retainPayload`, [process memory](#process-memory)).
- Reads and writes of an `inlays` record (`/read`, `GET /:kind/:id`, `PUT`, batch) claim the inlay id and renew its
  asset lease (`claimInlay`, `server/src/http/assetLeases.ts`), so the [asset sweep](assets.md#asset-mark) keeps an
  unsent composer inlay. The `inlays` kind refuses a `created` (`InlayResource`) that is not a finite timestamp within
  the `Date` range; legacy records without it stay valid.

### Credential routes

`server/src/routes/llmSecrets.ts` `registerLlmSecretRoutes`: JWT + epoch, authenticated limiter, one family per
`WRITE_ONLY_KINDS` entry. `PUT /api/llm-secrets/<path>` (or `/api/secrets/<path>`) sets and `DELETE` clears one
credential; both answer the masked record. The credential leaves and their resolvers belong to
[LLM requests](llm-credentials.md#credentials).

### Message search route

`server/src/routes/messageSearch.ts` `registerMessageSearchRoutes` validates `POST /api/chats/search` and encodes its
cursor (`MessageSearchQuery`, `MessageSearchPage` in `shared/messageSearch.ts`). `resourceStore.ts` `searchMessages`
owns the scan budget and scope. `chatStore.ts` `searchBatch` uses SQLite's ASCII-only case folding and literal matching.
Follow the [chat search client](chat-pipeline.md#slash-commands-and-search) for snippet offsets or continuation.

- Every search scope skips archived groups and trashed chats. Naming a group or a trashed chat returns an empty page.
  The all-chats scope also skips trashed characters and the playground. Pinned-chat hits show the listed snapshot card's
  name (empty label when unnamed, head name if the pin cannot be resolved).
- A missing character or chat in an eligible scope gives 404. See `searchMessages` for scope and continuation.

### Chat checkpoint routes

`server/src/routes/chatCheckpoints.ts` `registerChatCheckpointRoutes` over `createCheckpointService`: JWT, authenticated
limiter, `no-store`; writes also need the epoch. `GET /api/chat-checkpoints` and `/policy`, `PUT /policy`, and `POST`
`save`, `rename`, `delete`, `load` ([chat writes and checkpoints](#chat-writes-and-checkpoints)).

## Flows

### Epoch and response rules

- "+ epoch" means the `x-resource-epoch` header must name the current database epoch (412
  `{ error: "EpochMismatch", epoch }` otherwise).
- Resource mutations answer 503 with `Retry-After` while [maintenance](server-backups.md#maintenance) closes writes. The
  shutdown admission in `app.ts` also covers reads. A typed store-closed error maps to the same retryable response in
  `storeErrorResponse`.
- `registerResourceRoutes` sets `Cache-Control: no-store` on responses that reach its middleware. An earlier body
  refusal can bypass it. The credential routes set it on success. Resource data returned by reads and PUT uses the
  kind's `project`, including masked `llmSecrets` and `secrets`.
- Every whole chat or chat window a read returns (`/api/resources/read` `chats`, `chatWindows` and `chatCollections`,
  `/api/resources?chats=1`) carries `streaming`, the chat's generation locks taken from
  `generationJobs.streamingSnapshot()` in the same synchronous step as the store read (`ChatReadRecord`), so the list
  matches the chat's revision; a missing chat and a summary carry none.
- The tab replaces the chat's feed locks with it ([feed locks](live-updates.md#feed-locks)); a client must treat the
  field as optional.

### Read budget

`registerResourceRoutes` deduplicates `POST /api/resources/read` and calls `readRefsWithinBudget` for `continue: true`
or any `chatWindows` entry. The soft default is `MAX_READ_RESPONSE_BYTES` in `shared/resources.ts`. A tab that treats
absent entries as deletions gets the whole answer by omitting both. Continuation rounds share no store snapshot.

A `chatWindows` entry (`ChatWindowRequest`) is planned by `chatStore.ts` `planWindow` against the budget the earlier
groups left. It sizes rows with `octet_length` before reading their bodies and always keeps one row. It grows outward
from the tail, `startIndex` or `messageId`, forward from `fromMessageId`, or backward from the newest row to
`tailFromMessageId` (up to 2000 rows); the request type's comments give each anchor's fallback when its message is gone.
`omitHeavyMeta` leaves out `memos` and `oocLog`, `omitMeta` exactly the fields it names, and the answer reports the
omitted fields and their counts. `omitAllMeta`, or `metaIfNotRevision` naming the chat's current revision, leaves all
metadata out, neither read nor charged: the answer holds only `message` and says `metaOmitted`. The route refuses an
entry with more than one anchor, or `tailFromMessageId` with `startIndex` or `beforeIndex` (400), and compares
`omitMeta` as a set between windows of one chat. A server that predates an anchor ignores it, so the client relies on a
matching server. The [client selection](chat-store.md#selection) pages and hydrates the rest, and its
[refreshes](chat-store.md#summaries-and-refresh) and the [job socket](server-generation.md#job-chat-and-barriers) read
the anchored windows.

`readRefsWithinBudget` defines grouping, order and charges, including stored `memory_events` for eligible
[projections](structured-memory/projection.md#the-hypav3-projection). A served `chatRows` entry returns stored rows and
fields at the requested revision or `moved` with the current revision, which is null for a missing chat.
`unanswered.chatRows` holds deferred entries. A moved entry costs zero and still follows the group-order cutoff.

### Chat summaries

- `chatStore.ts` `chatSummary` defines the listing, collection and binding read paths. Feed summaries go through the
  same `summaryWithHead` with the write's projection, so keep the two compatible.
- List reads include per-chat translation and memory settings projected by `chatTranslationSummary` and
  `chatMemorySummary`. `lastMessageAt` and `lastMessagePreview` come from the final row by position: its finite numeric
  `time`, and its text through `formatChatMessagePreview` (`shared/chats.ts`). `lastMessageHead` reads both from one row
  and memoizes them together in `lastMessageHeads`; see `createChatTables` for the transaction rules.
- An applied by-id group publishes a feed summary when a message op changes the last row's time or preview, even without
  a metadata change. Whole-chat writes, no-op groups and deletions carry none (`chatStore.ts` `ChatFeedPayloads`). The
  [recent chats list](ui-theming.md#character-catalog-and-recent-chats) and the tab's
  [summaries](chat-store.md#last-chatted) read both fields.

### Chat activity

Ordinary send, continue and reroll jobs write chat activity without changing the character resource revision. Explicit
character effects such as memory enable, triggers and Lua setters still write it. A streamed continue refreshes the
existing row's time in its final write. `preview` and `previewPrompt` leave activity and character revision unchanged.
The tab derives [last-chatted ordering](chat-store.md#last-chatted) from chats with a frozen `lastInteraction` fallback.

### Chat writes and checkpoints

- The client save adapter batches resource, chat, and order changes through `/api/resources/batch`; conflicts roll the
  batch back.
- A chat group's ops follow the `ChatOp` contract (`shared/chats.ts`), enforced in `chatStore.ts` `applyGroup`: a group
  id its chat incarnation remembers returns its earlier result without applying again or publishing a chat feed ref, and
  a group with a non-null base below the chat's restore floor conflicts (`selectRestoreFloor`).
- Conditional OOC answer merges keep the first answer. A stale metadata op skips each `hypaV2Data` or `supaMemoryData`
  set or unset a job superseded after the group's base revision. Other eligible ops and fields still apply.
  `rememberGroup` stores the `refusedMeta` op indices and any refused memory fields so replay lets
  [Recovery Apply](draft-recovery.md#apply) retry only outstanding intent.
- A new or changed `memos` is checked with `chatMemosError` from `shared/chatMemos.ts`: on a chat create, on a
  whole-chat write whose `memos` differs from the stored value, and after a metadata op that names `memos`. A stored
  value a write leaves as it is stays as stored, malformed or not. A malformed map raises `ResourceValidationError` and
  holds the chat's queued writes behind the [refusal banner](resource-sync.md#refusals-and-quarantine).
- A group without `create`, `replace`, `patchLore`, `selectCandidate` or a reroll rollback, whose `meta` ops name at
  most 100 identifier keys, reads and writes only those keys (`readMetaFields`, the `fields` form of `ChatMetaWrite`,
  `json_set`/`json_remove`). Normalization sees only the named fields, unread fields stay as stored, and the summary
  projection is patched from its stored row. Other groups parse and rewrite the whole metadata.
- [Own chat changes](live-update-feed.md#own-chat-changes) and [feed entries](live-update-feed.md#feed-chat-entries)
  stay out of the HTTP results.
- Checkpoint load (`checkpointService.ts` `load`) checks for [orphaned overrides](chat-checkpoints.md#chat-checkpoints)
  before taking the summary-writer lease across replacement and
  [memory restore](structured-memory/lifecycle.md#a-checkpoint). Follow its comment for the safety checkpoint, restore
  floor and commit-time invalidation.
- `generationJobs.ts` calls `onChatJobDone` after terminal `done` for chat generation. `checkpointService.ts` `autoSave`
  defines the user-turn threshold, first capture without a baseline and reset when the count falls.
- By-id writes read touched rows by id (`TOUCHED_ROWS_SQL`); `messageCount` uses the `messageCounts` memo when available
  and falls back to `COUNT(*)` on a miss.
- `createResourceStore`'s `beforeChatLoss` hook runs inside the write transaction before a `replace`, a `remove` of two
  or more ids, a permanent chat delete, and each chat of a character's delete (`chatStore.ts` `applyGroup`,
  `deleteChat`, `deleteCharacter`). The [chat history capture](chat-history.md#before-a-loss) reads the last committed
  chat on a separate connection while the write transaction waits. Large chats can hold the write for seconds.
- Reroll snapshots (`scriptstateCheckpoint`, candidates' `scriptstateAfter`) follow position: after an `append` only the
  newest non-comment message or a live job's row keeps them; `setMessage`/`patchMessage` cannot restore them on a row
  holding none unless an admitted generation or the lock owner writes (`candidateRows` reports `cleared`).

### Chat Trash

- `server/src/routes/chatTrash.ts` handles `POST /api/chat-trash/{trash,restore,delete}` with
  `{ characterId, chatId, revision }` and the epoch header. `changeChatTrash` commits and publishes changes. A 200
  returns revision, mark, and summary, using pre-delete state for `delete`. An already satisfied trash or restore is a
  no-op.
- Trash and restore accept older tokens of the same incarnation. Delete needs the exact revision of a trashed chat. A
  409 reports `stale`, `notTrashed` for deleting an active chat, `lastActiveChat` for trashing the last active chat, or
  `generating` when `chatHeld` blocks trash or delete. Restore clears the mark regardless of job holds.
- After receipt replay and retry expiry, legacy batch deletes of existing chats get `useTrash`. Trashed chats reject
  writes with `chatTrashed`, including translation commits and checkpoint mutations. Checkpoint listing works and
  `autoSave` skips trash. [Tab conflict recovery](resource-sync.md#chat-and-order-conflicts). The
  [character version routes](#character-version-store-side) are the one writer of a trashed chat's metadata: they move
  it with the character's other chats, so a restored chat keeps the card it named.
- Trash blocks generation after request-id replay, manual memory tasks, and translation even on follow-up. The
  Structured Memory `fenced` predicate and rebuild abandonment check the mark. Trash invalidation cancels queued and
  running memory tasks, bypassing `noteSourceReplaced` and leaving no stop reason so paused rebuilds can resume.

### Chat Trash retention

`startBackgroundTasks` starts one timer (one minute, then hourly). Runs skip maintenance. `beginShutdown` stops the
timer and disposal drains the purge before store close. Each run scans `expiredTrashedChats` using
[`chatTrashDays`](settings-i18n.md#pages). `changeChatTrash("delete")` rechecks epoch, revision, mark, cutoff, and
`chatHeld` in the delete transaction. Eligible skips retry next run.

### Plugin uninstall store side

- `resourceStore.ts` `deletePluginAndOwnedStorage` serves the [uninstall route](self-host-server.md#routes) in one store
  transaction. A `baseRevision` that differs from the `plugins` record's revision (null when absent) is a conflict. It
  removes every entry with the name, adds the name to `pendingPluginStorageDeletion` unless `deleteOwnedStorage` is
  false, and runs `reconcilePluginStorageInTransaction`.
- The answer (`PluginUninstallResult` in `shared/pluginUninstall.ts`) carries versioned revision acknowledgements and
  bounded removal summaries (never full singleton bodies; storage summaries over 16 KiB return `null` to trigger
  readback).
- `reconcilePluginStorageInTransaction` prunes the `_ownedPluginStorage` namespaces of pending names that are no longer
  installed and deletes those rows; an installed name waits. `commitTransaction` runs it in every write while the table
  is not empty, and store open and storage maintenance (`reconcilePendingPluginStorageDeletions`) run it as well.

### Character trash store side

- `POST /api/character-trash/{trash,restore,delete}` (`registerCharacterTrashRoutes`) takes exactly
  `{ characterId, revision }` (16 KiB body cap; a body that is not JSON is 400 `Invalid JSON body`, any other shape 400
  `InvalidCharacterTrashRequest`) and the epoch header. It checks the maintenance gate before and after the body read
  (503). The [tab request](resource-sync.md#character-trash) and [UI callers](characters-modules.md#character-trash) are
  on the client side.
- `resourceStore.ts` `changeCharacterTrash` checks in one transaction the epoch (412) and the incarnation. Trash and
  restore accept an older token of that incarnation; `delete` needs the exact revision. A 409 reports `stale`,
  `notTrashed` for deleting an active character, or `generating` when `characterHeld` or a chat lock blocks trash or
  delete. Restore ignores job holds; an already satisfied trash or restore answers the current record.
- Trash stamps `trashTime` with the server clock and restore removes it; a 200 carries the revision, mark, and whole
  data, compressed if large (Decision: owner, 2026-12-09, transport-traffic audit). A delete cascades through
  `chatStore.ts` `deleteCharacter`, so `beforeChatLoss` runs per chat, and deletes every `characterVersions` record
  whose `characterId` is the character, with a tombstone each (`deleteCharacterVersions`, as `delete` and a batch delete
  do). A batch that deletes a character and also changes a snapshot it owns or would own is refused with 400, like one
  that also names its chats.
- Ordinary writes and record patches keep the stored `trashTime` (`ownCharacterTrashTime`, `preparePatch`); a created
  character that carries a valid mark is stamped with the server clock. A generic delete of a trashed character
  conflicts with `useCharacterTrash`.
- `createCharacterTrashPurge` starts with the chat trash purge in `startBackgroundTasks` (first run after 60 s, then
  hourly), skips runs and stops between candidates while maintenance is active, and drains in `dispose`. It deletes
  characters trashed longer than `CHARACTER_TRASH_RETENTION_MS` (`shared/characters.ts`), each in its own transaction
  that rechecks the scanned mark and its expiry (`expiredTrashedCharacters`).
- A whole-store replacement sets every valid character trash mark to the restore time, so retention restarts. Zero stays
  the legacy active sentinel; other invalid marks are removed.

### Character version store side

- `POST /api/character-versions/{merge,activate,delete}` (`registerCharacterVersionRoutes`) takes exactly the keys of
  its request type in `shared/characterVersions.ts` and the epoch header (16 KiB body cap; a body that is not JSON is
  400 `Invalid JSON body`, any other shape or a merge of a character into itself 400 `InvalidCharacterVersionRequest`).
  It checks the maintenance gate before and after the body read (503). A refusal answers 409 with its object, a
  change 200.
- `resourceStore.ts` `mergeCharacterVersion`, `activateCharacterVersion`, and `deleteCharacterVersion` each run one
  `store.transaction`: the epoch (412), then the record fences over every character the request names (`versionHeads`):
  a missing one is `stale`, a group `groupArchived` (merge and activate), and a valid trash mark or a revision other
  than the exact one named `stale`.
- Merge and activate then answer `generating` while `characterHeld`, a chat lock, or a memory rebuild of one of the
  character's chats (`memory.rebuild.rebuilding`, trashed chats included) holds a character they name. Every refusal
  returns before the first write, and the writes go through `put` and `delete` inside the transaction, so the refs
  publish once after commit.
- Merge and activate (`replaceHeadCard`) keep the displaced head card as a new `characterVersions` record
  (`extractCardSnapshot`, a new UUID, `createdAt` from the store clock) listed last in `versions`, and write the new
  card into the head with `overlayCharacterVersion` (absence included; the `characters` normalizer then fills its usual
  defaults, never the displaced card's values). A merge writes nothing of the source character. Activate needs
  `versionId` listed and its record naming the character (`characterVersionGone` otherwise); the promoted snapshot and
  the chats pinned to it stay.
- Chats that name a snapshot are not touched. The others, trashed ones included, are pinned to the new snapshot
  (`pinPrevious`, `pinUnpinnedChats`) or follow the new card: `transitionGreetingIndex` moves `fmIndex`, written only
  when the greeting shown under the new card changes, and an override whose entry the new card's lore lacks refuses the
  change with `chatLoreOverrideOrphaned`, naming every such chat, unless `pruneOrphanedLoreOverrides` drops it.
- `chatStore.ts` `cardChats` reads the name, pin, `fmIndex`, and `loreOverrides` of every chat of the character in SQL
  without parsing the rest of the metadata, and `writeCardChats` writes only `characterVersionId`, `fmIndex`, and
  `loreOverrides` through `writeChatMeta`, advances the revision by one, and answers the summary the store records with
  the chat's ref.
- Delete answers `characterVersionGone` for an id `versions` does not list and `versionInUse` with `chatCount` (trashed
  chats included) while a chat names it; jobs do not fence it. Otherwise it writes the head without the entry and
  deletes the record when it names the character; a listed entry whose record is missing or names another character only
  leaves the list. Live `characterVersions` PUTs, batch replacements, and field patches require a stored owner character
  (trashed or created in the same batch counts).

## State

The store lives under `save/` ([Disk layout](self-host-server.md#disk-layout)). See
[snapshot state](server-backups.md#state) for the files backed by it.

### Store tables

`data/resources.sqlite` holds the resource and chat records at schema version 3.

- `server/src/data/resourceStore.ts` `STORE_TABLES_SQL` defines resources and metadata, including the epoch,
  normalization stamp, summary projection version and `durableWriteCount`, the committed-write total that periodic
  [snapshots](server-backups.md#snapshots-and-archives) compare. `server/src/data/chatStore.ts` defines chats, ordered
  messages, generation fences, chat orders and the indexes used for by-id edits, last-message reads, character-scoped
  search and checkpoint cleanup.
- `initialize` makes `resources_kind_seq` on `resources (kind, seq)` at every open, before startup normalization, on
  existing databases as well as new ones, so by-kind reads in storage order sort nothing. The index is outside the
  snapshot layout (the header check reads tables only) and needs no schema version change.
- `chats.trashedAt INTEGER` holds server-clock milliseconds or null for active chats. `openChatSchema` adds it if
  missing (`PRAGMA table_xinfo`). Ordinary writes preserve it, and `meta.trashedAt` is custom metadata.
- The store records revision refs and tombstones in `changes` in the write's transaction. Open-time maintenance bypasses
  the log. Reconnect reads it through `listChanges`; a whole-store replacement drops its entries while preserving the
  cursor sequence. Snapshot copies include the log, and restore ignores it.
- `chatGroups` keeps idempotency receipts for a chat incarnation. The local checkpoint barrier in `chatRestoreFloors`
  also belongs to that incarnation. Both survive restart and are cleared by whole-store replacement. The
  [checkpoint](#checkpoint-tables) and [memory](structured-memory/store.md#memory-tables) groups are optional snapshot
  data.
- `chatMemoryWrites` keeps per-incarnation, per-field job write revisions for stale whole-field memory edits. It
  survives restart and starts empty after whole-store replacement.
- `chatRerollAttempts` holds an in-place reroll's rollback payload per chat: the complete earlier reply and the
  attempt-owned variables, within `MAX_REROLL_ROLLBACK_BYTES` and `MAX_REROLL_ROLLBACK_TOTAL_BYTES`. No job survives a
  restart, so `openChatSchema` restores and deletes each unfinished attempt in its open transaction, before the summary
  rebuild. Snapshot walks (`walkChatSnapshot`) apply unfinished attempts before install, leaving the restored table
  empty.
- `pendingPluginStorageDeletion` lists plugin names whose owned `pluginStorage` namespaces wait for removal
  ([plugin uninstall](#plugin-uninstall-store-side)). A whole-store replacement empties it.

### Summary projection

- `chatSummaries` is derived from `chats.meta`. See `chatStore.ts` `CHAT_SUMMARY_TABLE_SQL` and `summaryText` for its
  layout, freshness and snapshot rules. The stored text holds no last-message time, preview or trash mark;
  `summaryWithHead` adds the time and preview from `lastMessageHead` and the mark from the column at read and publish
  time.
- Reads add `ChatSummary.trashedAt` from the column when marked. `ChatRecord.trashedAt` carries the nullable mark.
- `advanceSummary` moves the projection's revision only when it matches the chat's previous revision, so a chat write
  cannot make stale projection text fresh. See [Invariants](#invariants) for metadata writers.
- `openChatSchema` runs in its own transaction after the normalization pass and before any chat statement is prepared:
  it rebuilds missing and stale rows, and every row when `summaryProjectionVersion` differs from
  `SUMMARY_PROJECTION_VERSION` (bump it when the shape changes). A `meta` that cannot be projected rolls that
  transaction back and closes the store, stopping the open.
- For summary-shape changes, follow [Boot cache](resource-sync.md#boot-cache) and the `CHAT_SUMMARY_FORMAT` contract in
  `shared/chats.ts` as well as the stored projection version.
- See `chatStore.ts` `freshSummaryText` for the read fallback and its transaction guard.

### Checkpoint tables

`server/src/data/checkpointStore.ts` `CHECKPOINT_SCHEMA_SQL` defines `chatCheckpoints`, content-addressed
`checkpointPages`, `checkpointPageRefs` and `chatCheckpointPolicy`. A snapshot may omit the entire group.
`walkCheckpointSnapshot` validates a present group with `snapshotTableGroup` and checks ordered message pages, field
hashes and the [memory manifest](structured-memory/lifecycle.md#a-checkpoint). `chatRestoreFloors` is outside that
group.

Deleting or pruning a checkpoint removes its newly unreferenced pages in the same transaction. Chat deletion can leave
pages for store open or a scheduled [asset mark](assets.md#asset-mark) to collect. Restore keeps referenced pages only.

### Store open and normalization

- `server/src/data/migrations/characterTtsCredentials.ts` preserves legacy character TTS keys as named credentials. Its
  pure conversion is shared by the every-open startup transaction and snapshot staging, before character normalization
  drops `apiKey`. Deterministic ids gain suffixes when occupied by an incompatible type or different key. Changed
  records pass their kind normalizers, advance revisions, count as writes, and publish no feed rows. Startup runs this
  even when the normalization stamp matches; newly needed singletons include their defaults.
- `resourceStore.ts` `createResourceStore`, `normalizeStoredRecords`, `normalizationStamp`: normalization and stamp
  contracts. Rewrites retain `seq` and epoch. An [install](server-backups.md#install) runs no pass.
- See `resourceStore.ts` `initialize` for startup refusals of old layouts and `assertSnapshotHeader` for the restore
  version check.

### Store connection

`initializeAutoVacuum` gives a new file incremental auto-vacuum before WAL is set
([storage maintenance](self-host-server.md#storage-maintenance)). The connection runs with `journal_mode=WAL`, explicit
`synchronous=FULL`, `busy_timeout=5000`, and `foreign_keys=ON`, so acknowledged resource writes do not depend on the
SQLite build default. `RISU_SQLITE_SYNCHRONOUS=normal` (`full` is the default) replaces `FULL` on this connection only
to reduce commit time on SD cards and other slow local volumes ([Limitations](#limitations)). Request history, job
receipts, the vector cache and the [token count cache](tokenizers.md#state) keep `synchronous=NORMAL` regardless.

### Process memory

- The resource store's epoch and committed-write counter (`writeCount`, separate from the durable count).
- Recent feed payloads for revision replay (`retainPayload`: at most 4,096 entries and 2 MiB). A restart or whole-store
  replacement drops them, and replay then answers refs only.
- See `resourceStore.ts` `chatSourceGeneration` for the process-local invalidation token. The store also owns listener
  sets for `onChatInvalidated` and `onMessagesChanged`.

## Coupling

- [Self-host server](self-host-server.md): [Routes](self-host-server.md#routes),
  [Rate limits](self-host-server.md#rate-limits), [Request bodies](self-host-server.md#request-bodies), and its
  [Invariants](self-host-server.md#invariants) for file publication and the one-process rule.
- [Live-update feed](live-update-feed.md#publication-budget): the store publishes each commit to it.
  [Server generation](server-generation.md): jobs write through the store under its
  [token rule](server-generation.md#invariants), and `onChatInvalidated` has one production listener,
  `memoryTasks.invalidate` (`app.ts`). The transform loader does not subscribe: `prompt/displayScope.ts` keys its
  transcript cache by `chatSourceGeneration`.
- Committed message rewrites and retractions reach
  [memory reconciliation](structured-memory/lifecycle.md#retraction-and-edits) via `onMessagesChanged`; speaker changes
  are identified even when a legacy content hash would miss them.
- [Resource sync](resource-sync.md) and [backup-sync-hub](backup-sync-hub.md) hold the client side.
- Search, generation and manual memory admission filter [archived groups](characters-modules.md#archived-groups) without
  removing their records. Generation checks the owner with `readCharacter` after request replay and the trash check.

## Invariants

- Mutations carry the current resource epoch; stale epochs fail without writing. Resource revisions, chat groups,
  restore floors, generation write fences, and optimistic recovery are detailed in
  [chat store](chat-checkpoints.md#restore-floor). The resource store publishes a change only after commit
  ([Publication budget](live-update-feed.md#publication-budget)).
- Write live chat metadata and its matching projection through `chatStore.ts` `writeChatMeta`. Its comment identifies
  the restore writers.
- `llmSecrets` and `secrets` are write-only: reads, boot and PUT answers return the masked projection, never credential
  values, and job hydration never sends them (`HIDDEN_HYDRATION_KINDS`). A plain write carrying a credential leaf is
  refused; trusted server writers (upstream import) still store values. Provider and auxiliary requests resolve them
  [server-side](server-generation.md#invariants).

## Recipes

- Add a resource kind: add a `ResourceKind` to `DEFAULT_RESOURCE_KINDS` with a pure, idempotent `normalize` (throw
  `ResourceValidationError` to reject), a `schemaVersion`, `singleton` if it has one record, and `materialize` if the
  store should create that record (then `normalize(undefined)` must return its default); the routes, snapshots, and
  archives pick it up. Add the kind name to `RESOURCE_KIND` and set its `BOOT_CACHE_ELIGIBILITY` in
  `shared/resources.ts`. For a settings collection, follow [field ownership](persistence.md) for section membership and
  its client view.
- A kind the tab reads only by id, such as `characterVersions`, stays out of `BOOT_RESOURCE_KINDS`.
- A kind that `jobScopeKinds` loads also needs a `DISPLAY_KIND_CLASSIFICATION` entry
  ([display transforms](cbs-rendering/transforms.md#recipes)).

## Tests

[Shell tests](self-host-server.md#tests) describe the in-process fixture. Run worker and other timed checks through the
[slow-test table](test-harness.md#slow-test-table).

- Store, chats, and checkpoints:
  `pnpm --silent test:agent server/src/tests/{resourceStore,normalizationPass,chats,chatStore*,chatSummaries,chatCheckpoint*,sqliteSynchronous,rerollRecovery}.test.ts`.
- Routes:
  `pnpm --silent test:agent server/src/tests/resources server/src/tests/{resourceCompression,resourcePatchParts,messageSearch,chatWindowEfficiency}.test.ts`.
- Kinds and normalizers:
  `pnpm --silent test:agent server/src/tests/{kinds,resourceKinds,normalizeCharacters,normalizeCollections,normalizeModules,normalizeSections}.test.ts`.
- Chat and character trash routes and timed purges with injected clock and intervals:
  `pnpm --silent test:agent server/src/tests/{chatTrash,chatTrashPurge,characterTrash,characterTrashPurge}.test.ts`.
- Character version routes: `pnpm --silent test:agent server/src/tests/characterVersions.test.ts`.
- Browser coverage for lazy chat reads and two-client resource sync lives in `e2e/lazyChats.spec.ts` and
  `e2e/multiClient.spec.ts`.

## Known Hazards

### Limitations

- An in-flight translation can commit after restore. While trashed its commit fails, wasting the model call. Decision:
  owner, 2026-11-22 (restore keeps chat identity).
- `server/src/routes/resourceBoot.ts` `bootItems` recomputes every item's hash in a stale item-kind record on each boot
  read; the client's cache saves transfer bytes, but there is no server hash cache to save this work. Decision: Boot
  Resource Cache S4, [archive](../archived-plan/README.md).
- The SQLite resource store assumes one server process and a local filesystem
  ([Invariants](self-host-server.md#invariants)). Network filesystems are unsupported. Decision: Server Byte Budgets Q1,
  archive.
- `RISU_SQLITE_SYNCHRONOUS=normal` trades durability for commit time: commits skip the WAL fsync, so a power failure or
  OS crash may lose the latest acknowledged commits (no fixed window); the database stays consistent and a process crash
  loses nothing. The client's draft journal drops what an acknowledged commit carried, so a lost commit is not
  recovered. Decision: Server Byte Budgets Q1, archive.
- `GET /api/resources?kinds=…` (the boot-cache miss path and the boot fallback) and `GET /api/resources/:kind` answer
  whole kinds outside the read budget (no `unanswered`), at a cost that grows with the data. One read must stay one
  committed state for the boot; a paged form would need `unanswered` and has no design yet.
- The [read budget](#read-budget) is soft: a chat or a collection past 16 MiB answers whole (append groups grow a chat
  with no lifetime ceiling; the 100 MiB cap is per request), a client without `continue` is answered whole, and the
  budget charges stored bytes, not wire bytes or heap. Nothing bounds how many large answers are in flight, and
  `readRefs` and `JSON.stringify` still run on the serving thread. Decision: Server Byte Budgets D2, D3, and Q3,
  archive.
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
  manifest; `readRows` has only current metadata and cannot reconstruct that diff from stored history, so preserve those
  names when changing the feed format.
- `store.dataHealth` repairs write SQL on the store's connection inside `store.transaction`, not through `chatStore.ts`.
  Its `deletedChat` hook records the feed ref and invalidation and clears the chat memos. Its orphan-chat removal skips
  `beforeChatLoss` ([chat history](chat-history.md#before-a-loss), [data health](self-host-server.md#data-health)).
- The HTTP body cap bounds input before `resourceStore.ts` `serialize`. In-process callers can spend more work before
  depth validation refuses their data.
- The running-server identity in the [normalization stamp](#store-open-and-normalization) comes from
  `resolveNormalizationIdentity` ([build info](build-test-platforms.md)). Injected kinds disable the scan skip in
  `app.ts`. Every open still runs `openChatSchema`.
- Normalizers depend only on code and the registry, not configuration or the environment; bump `NORMALIZATION_VERSION`
  for an output change git cannot see (every commit changes the stamp).
- A server from before the stamp ignores it, so running one and then returning to the very commit that wrote the stamp
  skips the pass until the next commit.
