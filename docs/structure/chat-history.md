# Chat History

## Scope

- Owns the chat history: dated, content-addressed captures of single chats in `save/data/chat-history.sqlite`, a file of
  its own beside the resource store, the store that writes, lists, reads back, pins, and deletes them, the timed pass
  that captures changed chats and runs the cleanup, the capture the resource store asks for before a loss, and the
  `/api/chat-history` routes over them.
- A capture comes back only as a chat file envelope; nothing on the server writes the resource store, and no route
  creates or replaces a chat from a capture. The client's capture dialog brings one back as a new chat through the chat
  file import, or saves it as a chat file. The Storage page's panel shows the history's status and lineages, runs a
  pass, deletes captures, and exports or imports the history file.
- Neighbors: [server resources](server-resources.md) owns the resource store, the chat tables, and the checkpoint pages
  whose cutting rule captures share. [Structured memory](structured-memory/README.md) owns the record tables a capture
  reads. Whole-store snapshots and archives belong to [server backups](server-backups.md); the history is in neither,
  and travels as a file of its own. The chat file envelope and its import belong to [chat store](chat-store.md).

## Files

- `server/src/data/chatHistoryStore.ts`: `createChatHistoryStore` and the `ChatHistoryStore` contract. Its header states
  what a capture holds and leaves out, the examined key, the read connection rule, the unavailable state, and the
  counted bytes. `HISTORY_TABLES_SQL` defines `historyChats` (one row per lineage), `historyCaptures`, `historyPages`,
  `historyPageRefs` and `historyMeta`. `readReferenceChunk` reads one rowid window of the page texts, the capture
  previews, or the capture field maps (the only place a metadata field's name is kept) for the asset mark.
- `server/src/data/chatHistoryFile/`: `copy.ts` `copyChatHistoryFile` (the export's `VACUUM INTO` copy), `validate.ts`
  `validateChatHistoryFile` and `ChatHistoryFileRefusal` (the import's walk; its header lists every check, and it shares
  `HISTORY_TABLES_SQL`, `SCHEMA_VERSION`, `CAPTURED_MEMORY_KINDS` and `captureContentHash` with the store, whose
  `install` copies a walked file in), and `runner.ts` `runChatHistoryFileWorker`, which runs either in `worker.ts` and
  settles after the worker ended.
- `server/src/data/contentPages.ts`: `cutRowPages`, `contentPageHash`, `MAX_PAGE_ROWS` and `MAX_PAGE_BYTES`, the
  page-cutting rule `checkpointStore.ts` and the history store both call.
- `shared/chatHistory.ts`: the reasons (`CHAT_HISTORY_REASONS`), lineage states, capture and lineage summaries,
  `ChatHistoryEnvelope`, `ChatHistoryPassResult`, `ChatHistoryDeleteScope`, the list, pin and delete limits, and the
  routes' paths (`CHAT_HISTORY_PATH` and one per route), request and answer types, and `ChatHistoryErrorCode`.
- `server/src/routes/chatHistory.ts`: `registerChatHistoryRoutes`. Its header states each route's answer and status
  codes, the query and body rules, why no route checks the epoch or the maintenance gate, and the history file's
  lifetimes. `CHAT_HISTORY_POST_PATHS` are the five POST paths whose 64 KiB cap (`CHAT_HISTORY_BODY_BYTES`) replaces the
  app's body limit; the import is not one.
- `server/src/data/memoryStore.ts` `MEMORY_RECORD_TABLES`: each memory record kind's live table name, which the history
  store's reader uses on its own connection.
- `server/src/data/resourceStore.ts` `BUSY_TIMEOUT_MS`: the busy timeout the read connection shares with the main one.
- `server/src/data/chatHistoryPass.ts`: `createChatHistoryPass`. Its header states the timer, what a run does with the
  setting on and off, the free-space check, when a run stops, and how failures are kept and logged. `run` answers a
  `ChatHistoryRunAnswer`.
- `server/src/data/chatHistoryLoss.ts`: `createChatLossCapture`, the binding behind the resource store's
  `beforeChatLoss` hook. Its header states when it examines, what it never does, and why `enabled` is not caught.
  `errors()` is what each pass reports as `hookErrors`.
- `server/src/data/resourceStore.ts` `createResourceStore` option `beforeChatLoss`, which it hands to
  `createChatTables`; `chatStore.ts` calls it in `applyGroup`'s `replace` and `remove` cases, `deleteChat` and
  `deleteCharacter`.
- `server/src/app.ts`: builds the store, the loss capture over it and the `ui` record's `chatHistoryEnabled`, and the
  pass; registers the routes with the authenticated limiter, the same setting read, `snapshots.track`, and
  `chatHistoryShutdown`; exempts the import from the body limit; classifies `/api/chat-history` with the request history
  for shutdown and `no-store`; starts the pass in `startBackgroundTasks`, and closes the history file after the pass
  drained, the tracked operations ended, and before the resource store in `dispose`.
- `src/ts/checkpoints/chatHistory.svelte.ts`: the client. Its header states the request rule (sign-in, one 30 s deadline
  over the fetch and the body, `no-store`, no epoch header or save admission), why `runChatHistoryPass` has none, how a
  refusal keeps its `ChatHistoryErrorCode`, and what `newChatFromCapture` and `saveCaptureFile` do;
  `exportChatHistoryFile`, `pickChatHistoryFile` and `importChatHistoryFile` are the history file's. `chatHistoryDialog`
  holds the open dialog's lineage with its chat and character names; `chatHistoryBusy` is held by one dialog action at a
  time.
- `src/lib/Others/ChatHistoryDialog.svelte`: the capture dialog, mounted from `src/App.svelte` and opened from the chat
  row options (`SideChatList.svelte`, the `chatOptions` dialog in `AlertComp.svelte`). Its header states the list,
  paging, and action rules. `src/ts/gui/dialogLayers.ts` names it `historyDialog`, and `src/ts/hotkey.ts` closes it on
  Escape unless `chatHistoryBusy` holds.
- `src/lib/Setting/Pages/Storage/StorageChatHistory.svelte`: the Storage page's panel, registered as
  `StorageChatHistory` in `src/ts/setting/customComponents.ts` and placed by the custom item `storage.chatHistoryPanel`
  after the four settings in `src/ts/setting/storageSettingsData.ts`. Its header states the read, paging, and action
  rules; it calls `readChatHistoryStatus`, `listChatHistoryLineages`, `runChatHistoryPass`, `deleteChatHistory`, and the
  history file's three calls, and formats through the page's controller
  (`src/lib/Setting/Pages/Storage/storageContext.ts`).
- `src/ts/drive/streamToFile.ts` `streamToFile`: the export's download into a file, shared with the backups.
- `src/lib/SideBars/SideChatList.svelte` `withHistoryNote`: the sentence the chat trash's two delete-forever questions
  end with (`storagePage.chatHistory.copiesMayRemain`).
- `src/ts/characters.ts` `importChatEnvelope`: the v2 chat file import, which `importChat` and the client share.
- `shared/database.ts`: `CHAT_HISTORY_MINUTES`, `CHAT_HISTORY_DAYS`, `CHAT_HISTORY_MAX_MB` and their normalizers, which
  `normalizeUi`, the pass, and the Storage page's leaves in `src/ts/setting/storageSettingsData.ts` share.

## Flows

### Capture and read

- `examine(characterId, chatId, reason)` reads the chat's key,
  `(epoch, chats.seq, chats.revision, memory_state.revision)`. A key equal to the lineage's, with a capture present,
  answers `upToDate`. Otherwise, in the same read transaction, it reads the message rows in position order, every
  top-level field of `chats.meta`, and the memory pages, events and threads, and cuts them into pages.
- It then compares `contentHash` with the lineage's newest capture: equal content moves only the key (`unchanged`);
  different content, or no capture, writes one (`captured`). A `timed` capture of a chat without a lineage is recorded
  as `first`.
- The read transaction and the history write both run in one synchronous call, so a capture is the chat as last
  committed, also when called from inside an open resource-store write transaction.
- `read(captureId)` composes the envelope `{ type: "risuChat", ver: 2, data, folders: [], structuredMemory? }`, with
  each page checked against its hash. Candidates are normalized with `normalizeCandidateFields` as a checkpoint's
  `compose` does. It answers `memoryRows` beside the envelope; removing memory receipts and a sealed `hypaV3Data` is
  left to the client that writes the chat or file.

### Pass and cleanup

- `chatKeys()` answers every chat's key with its lineage standing (`none`, `same`, `changed`) as a plain array, and
  `markOrphans()` stamps `orphanedAt` once when a lineage's chat is gone and clears it when the chat exists again.
  `recordPass` and `lastPass` keep a pass's result in `historyMeta`.
- `cleanup({ days, maxMb })` first reads which chats exist; a failed read answers `failed` and deletes nothing.
  Protected captures are every pinned one and the newest capture of every lineage whose chat exists, trashed or not.
- In one write transaction, the cleanup's age rule deletes unprotected captures older than `days`; the newest capture of
  a lineage whose chat is gone ages from `orphanedAt` instead, and is kept while that is unset. The size rule then
  deletes the oldest unprotected captures (`createdAt`, then `seq`) one at a time while the counted bytes exceed `maxMb`
  MiB (0: no cap), and sets the over-cap flag when only protected captures are left over it.
- Last, the cleanup removes lineages with no capture and an `orphanedAt`. Only a lineage whose newest capture went has
  its key cleared, so a lineage that lost older captures only is not read again.
- `incrementalVacuum({ stepPages, shouldStop, yieldTurn })` runs `PRAGMA incremental_vacuum` in steps of one synchronous
  turn each, yielding between them, until the free-page count is 0, `shouldStop` answers true, the store closes, or a
  step frees nothing (a file without incremental auto-vacuum).
- The pass runs two minutes after `startBackgroundTasks`, then, after each timed run ends, after the `ui` record's
  `chatHistoryMinutes` read at that moment. A manual `run` starts no timer. A run answers `running`, `closed`,
  `maintenance`, or `unavailable` without doing anything, otherwise `ran` with the result it kept through `recordPass`.
- With `chatHistoryEnabled` on, a run lists `chatKeys()`; the chats whose lineage is not `same` are candidates. Before
  capturing, it asks `ensureFreeSpace` under `save/data/` for twice `liveDatabaseBytes` if a chat has no lineage,
  allowing for the copy and its WAL, or 256 MiB otherwise. A known shortage skips every candidate and sets `shortage`. A
  failed size read is the pass's `error`.
- Then one candidate per turn: a chat `chatHeld` holds is skipped and stays a candidate, since its key did not move;
  another goes through `examine(characterId, chatId, "timed")`. Only `captured` counts as a capture.
- On or off, the run then calls `markOrphans()`, `cleanup()` with the normalized `chatHistoryDays` and
  `chatHistoryMaxMb`, and `incrementalVacuum()`, which stops when the run would.

### Before a loss

- The resource store calls `beforeChatLoss(characterId, chatId)` inside its write transaction before the first write of
  a `replace` op, of a `remove` op naming two or more ids, of a permanent delete (`changeChatTrash("delete")`, which the
  trash purge calls too), and of each chat of a character's delete (`applyChanges` and `delete`). A one-id `remove`, the
  other by-id and `meta` ops, the structured memory routes and `replaceAll` do not call it; the pass covers them.
- With the store available and `chatHistoryEnabled` on, the hook calls `examine(characterId, chatId, "beforeLoss")`: the
  capture is the chat as last committed, without the batch's earlier ops, and stays when the batch rolls back. A second
  call for the chat in one batch answers `upToDate`. An examine that throws or answers `failed` adds one to `errors()`,
  and only the first is logged; `unavailable` counts nothing.

### Routes and client

- The routes (JWT, the authenticated limiter) call the store, the pass, and the file worker: `GET status` answers
  `status()` with the `chatHistoryEnabled` setting, and an unavailable store as a 200 with its reason; `GET chats` is
  `listLineages` (`characterId`, `notConnected=1`), `GET captures` is `listCaptures`, and `POST read`, `pin` and
  `delete` are `read`, `pin` and `delete`. A list's `limit` over `MAX_CHAT_HISTORY_LIST_LIMIT` is clamped to it.
- The client reads a capture again for each action, since an import changes the envelope it gets. Both actions apply
  `exportChatMemory` to the read chat as a successful memory read whose `rows` is `memoryRows`: a sealed `hypaV3Data`
  always goes, and the `generationInfo.memory` receipts of messages and candidates go only when the chat held memory
  rows, so a `notAutomatic` receipt written without a run stays otherwise.
- "New chat from backup" then, without an await, checks the lineage's character (`characterGone` or `groupArchived`
  writes nothing), names the chat `<name> (<capture's local date and time>)`, drops an unknown `folderId`, and calls
  `importChatEnvelope` with a fresh chat ID, no pin, bindings to review, captured memos, and memory restored through
  `restoreChatMemory`. The dialog hides this action for archived groups and deleted characters.
- "Save as file" downloads a `risuChat` v2 file under a chat export's name. No character is required. Non-empty memos
  are included only when the user opts in through the JSON chat export prompt.
- `POST run` awaits `pass.run()` and answers when the pass ends: 409 for `running` and `maintenance`, 503 for `closed`
  (with `Retry-After: 5`) and `unavailable`. On every route but `status`, an unavailable store is 503 and a failed one
  500; a refusal names a `ChatHistoryErrorCode`.
- The Storage panel reads `status`, then, for an available store only, the first page of `chats`: on mount, from
  Refresh, when "Deleted chats only" (`notConnected=1`) changes, after its actions, and when a capture dialog it opened
  closes. "Load more" follows `next`; a newer read drops an older one's answer.
- It shows the setting, the counts, both byte totals, the last pass or none, and notices for `shortage` and `overCap`;
  an unavailable store or a failed status read leaves only Refresh. A row shows a lineage's names, state, capture count
  and newest capture's time, and opens its capture dialog through `chatHistoryDialog`. Active or trashed chats of
  archived groups get distinct row labels. Filtering and bulk deletion use the server's lineage state.
- Its actions run one at a time: "Run now", a lineage's delete, the `notConnected` and `all` deletes, each delete after
  one `alertConfirm`, and the file's export and import. The run request has no deadline, so "Run now" stays disabled
  until the pass ends; a pass running already, timed or from another tab, is refused `running`.
- The chat trash's two delete-forever questions always end with the sentence that earlier copies may remain in the
  history, removed in Settings › Storage; it reads no setting, as copies made before it was turned off stay.

### History file

- `POST export` checks free space for the live file and its WAL, then the worker writes a `VACUUM INTO` copy under
  `save/.tmp` on a read-only connection of its own: one snapshot, so a capture committed meanwhile is wholly in or out,
  with `user_version` and auto-vacuum kept and a rollback journal. The answer is that file with its `Content-Length`. A
  second export returns 409 `running` until the first export's cleanup completes.
- Its preparation and send are one `track`ed lifetime with one finalizer, which removes the copy once the worker ended
  and the body closed, failed, or was cancelled. The client leaving or a shutdown terminates the worker, and during the
  send errors the body instead of ending it, so a cut download never looks whole.
- `POST import[?replace=1]` takes the file as the raw body under `maxImportBytes`, one import at a time. While the
  history holds captures and `replace=1` is absent it answers 409 `replaceRequired` with their count before reading the
  body. It then spools the body under `save/.tmp` and walks it in the worker; a refusal is 400 `invalidFile`.
- Import checks disk space for a declared length up front or in allowances of up to 4 MiB while spooling an
  unknown-length body. After validation it checks for twice the staged file size before install. Transfer disk shortages
  return 507 `insufficientStorage`, including `ENOSPC`.
- After a last check of the shutdown and the client, with no await after it, `install` checks the file is the one walked
  and attaches it read-only. One write transaction reads the capture count again (`replaceRequired` without `replace`),
  deletes every row, copies the file's with their seqs, clears every pin and lineage key, and recounts the counted
  bytes. It detaches after the transaction, and `writeCount` advances.
- So the next pass examines every chat, and the next cleanup removes captures older than the retention; `lastPass` and
  `overCap` stay this server's. The panel sends the picked `File` once without `replace`, asks on `replaceRequired`
  naming the count and the cleanup, then sends it again with `replace`. Neither transfer has a deadline.

## State

- Authoritative: the history file. `historyChats` holds per lineage the names of its last capture, the key it was last
  examined at, and `orphanedAt`. A capture row holds its message page hashes in order, a field-to-page map, the memory
  manifest's page hash, `memoryRows`, `contentHash`, and a `CheckpointPreview`.
- Derived: the counted bytes in `historyMeta`, the sum of `historyPages.bytes`, kept by every transaction that adds or
  removes pages and recounted at open and by an import. A lineage's state (`active`, `trashed`, `chatGone`,
  `characterGone`) is read from the resource store when a list or a "not connected" delete asks.
- Kept in `historyMeta`: the last cleanup's over-cap answer (`overCap`), which `status()` reports, false before any
  cleanup; neither a delete nor an import resets it.
- Settings, in the `ui` record (normalized by `normalizeUi`, read by the pass at each run, Metatron-only in an upstream
  export): `chatHistoryEnabled` (default on), `chatHistoryMinutes` (10 to 1440, default 60), `chatHistoryDays` (1 to
  3650, default 30), and `chatHistoryMaxMb` (0 for no cap, or 64 to 1048576; default 2048).
- Process memory: `writeCount()`, from 0 at each open, advanced by each commit that adds or removes a capture or page
  (an import's too); whether a history file import runs; the pass's timer, its running run, and the failure kinds it has
  logged; the loss capture's error count and whether it logged one. A shortage is logged again only after a check that
  found space.

## Coupling

- [Asset mark](self-host-server.md#asset-mark): `createAssetLifecycle` takes the store as `history`. Everything a
  capture holds that can name an asset (page texts, previews, field names) is a live root; a new place a capture keeps
  text joins `readReferenceChunk`'s sources. An unavailable store leaves every scan incomplete, so no sweep runs, and
  `writeCount()` is the sweep's second freshness baseline.
- [Server resources](server-resources.md#checkpoint-tables): a change to the page-cutting rule in `contentPages.ts`
  changes checkpoint pages too; the checkpoint tests guard their stored format.
- [Structured memory](structured-memory/records.md): a new record kind, or a renamed table, reaches the capture reader
  through `MEMORY_RECORD_TABLES`; a kind a chat file does not carry stays out of captures but counts toward
  `memoryRows`.
- [Chat store](chat-store.md): the envelope must stay one the chat file import accepts; the client writes the new chat
  through `importChatEnvelope` ([characters](characters-modules.md)), so every write goes through `chatStore.svelte.ts`.
- [Server backups](server-backups.md): the maintenance gate and the resource store's epoch stop a run; a restore gives
  every chat another key, so the next pass examines every chat.
- [Settings](settings-i18n.md#invariants): the Storage page commits each number through its shared normalizer, so the
  field shows what the server keeps; a change to a range or normalizer reaches both.

## Invariants

- A capture never writes the resource store, and no SQLite failure in the history store throws into its caller: each
  method answers `failed` or `unavailable`, and a failed write rolls back whole.
- An unsupported file (not a database, another `user_version`, or version 0 with tables) stays byte for byte as it was:
  an existing file is checked on a read-only connection before the read-write open.
- `PRAGMA auto_vacuum = INCREMENTAL` is set before WAL on a new file; set after it, the file has no auto-vacuum.
- `contentHash` covers `memoryRows`: a run-only memory write that changes it writes a capture, because restoring a chat
  decides its memory receipts from it.
- A failure to read the resource store answers `failed`, never `missing`: no lineage is marked orphaned or deleted as
  not connected on a failed read.
- Deleting captures removes, in the same transaction, the pages only they named, lowers the counted bytes by those
  pages' bytes, and clears the lineage's key, so a stored key always names content its newest capture holds. A file thus
  holds no page no capture names, and the import's walk refuses one.
- A refused history file changes nothing: the whole walk precedes any write, and the install is one transaction that
  rolls back when its copied counts or bytes differ from the walk's.
- The file's export and import never outlive dispose or leave a staged file: each is `track`ed, checks the shutdown
  again after the auth, stops at `chatHistoryShutdown`, and removes its files only after the worker ended.
- The cleanup never deletes a pinned capture or the newest capture of a lineage whose chat exists, whatever its age or
  the cap: without the second rule a chat untouched past the retention would have no earlier state left when edited.
- The pass never writes the resource store and nothing it does throws out of its timer: a `failed` or `unavailable`
  outcome is the pass's `error` (an unavailable store stops it), an unexpected error is caught at the run's boundary,
  and each kind is logged once.
- A run stops before its next chat, and makes no orphan mark or cleanup, once the pass closes, maintenance is active, or
  `store.epoch()` differs from the run's start: a whole maintenance window can begin and end during one await.
- A settings read that fails runs nothing: the defaults could delete captures a longer retention keeps.
- The routes carry no epoch header and are not behind the maintenance gate, since the history is not part of the store's
  epoch: they answer during a whole-store restore. The admission middleware refuses them during shutdown (the history
  file closes at dispose) and makes every answer `no-store`, a 429 or 413 included.
- A history store failure never fails or alters the write a capture before a loss precedes: it is caught, counted and
  logged once per server run. The `chatHistoryEnabled` read is on the resource store's connection inside that write and
  is not caught: SQLite can roll the transaction back on a read error, and a caught error would let the write's later
  statements commit on their own.

## Recipes

- Capture another chat field or record kind: extend the reader in `examineChat` and the composer in `compose` together,
  keep `contentHash` over everything a restore depends on, and raise `SCHEMA_VERSION` if stored rows change meaning.
  Extend the import's walk in `chatHistoryFile/validate.ts` with it.
- Change the history tables: the walk compares an uploaded file's layout with `HISTORY_TABLES_SQL`, so earlier exports
  are refused unless `SCHEMA_VERSION` rises and the walk and `install` take the earlier version too.
- Add a route: register it in `registerChatHistoryRoutes`, add its path to `shared/chatHistory.ts` and its template to
  `ROUTE_TEMPLATES` in `shared/diagnostics.ts`; a POST that reads a body under the routes' cap joins
  `CHAT_HISTORY_POST_PATHS`, and one with a cap of its own needs its own body-limit exemption in `server/src/app.ts`.

## Tests

- Store: `pnpm --silent test:agent server/src/tests/chatHistoryStore.test.ts`, on a real resource store and history file
  in the Node environment with a fixed clock.
- Retention, the pin cap and the vacuum: `pnpm --silent test:agent server/src/tests/chatHistoryRetention.test.ts`, with
  a clock passed in.
- The pass: `pnpm --silent test:agent server/src/tests/chatHistoryPass.test.ts`, with fake timers, an injected disk
  check and yield, and a held yield for maintenance, epoch and drain cases; its last two tests run the whole server
  context through `createResourceTestClient` (`chatHistoryPass` options).
- Captures before a loss: `pnpm --silent test:agent server/src/tests/chatHistoryLoss.test.ts`, on a real resource store
  and history file.
- Asset roots: the chat history cases in `pnpm --silent test:agent server/src/tests/assetLifecycle.test.ts`, on a real
  history store beside the resource store.
- The routes: `pnpm --silent test:agent server/src/tests/chatHistoryRoutes.test.ts`, through `createResourceTestClient`
  with the pass's injected disk check and yield; the file routes' replace answers, caps, tracked lifetime, and
  staged-copy cleanup are there too, with the file worker held by a spy.
- The history file: `pnpm --silent test:agent server/src/tests/chatHistoryFile.test.ts` (an export read back into an
  emptied store, each refused tampering, and the sweep after an import), through `createResourceTestClient`.
- The settings: their normalizers in `server/src/tests/normalizeSections.test.ts`, the cap field's commit in
  `src/ts/storage/tests/settingWrappers.test.ts`, and the upstream export's omission in
  `server/src/tests/upstreamExport.test.ts`.
- The client: `pnpm --silent test:agent src/ts/checkpoints/chatHistory.test.ts` (a new chat or a file from a capture, on
  the real chat store with `authFetch` mocked), `src/lib/Others/ChatHistoryDialog.test.ts` (the dialog over a mocked
  client), the history row option and the trash questions' sentence in `src/lib/SideBars/SideChatList.test.ts`, and the
  folder-less v2 import in `src/ts/charactersImportChat.test.ts`.
- The Storage panel: `pnpm --silent test:agent src/lib/Setting/Pages/Storage/StorageChatHistory.test.ts`, over the
  client mock `createChatHistoryMock` (`src/ts/checkpoints/tests/chatHistoryMock.ts`), which the dialog's test shares.
- The page-cutting rule: the checkpoint tests in [server resources](server-resources.md#tests) guard that checkpoint
  pages did not change.

## Known Hazards

### Limitations

- A capture holds memory pages, events and threads, trashed pages included, which a chat export leaves out; runs,
  chapters, staged rebuild rows and `memory_state` are not captured.
- Only the timed pass covers what the loss hook does not precede: a text edit, a one-id `remove`, a metadata field set
  or unset, a candidate switch, a translation cleared, and a structured memory clear or rebuild. What such a change
  destroys comes back only as the chat was when last examined: one interval old at most while passes succeed, older
  while the chat is held, the store is unavailable, free space is short, or maintenance runs.
- A whole-store restore or archive import is not preceded by a pass; what changed after the last pass is in the
  restore's safety snapshot only. A timed run refused during maintenance, or stopped by one, leaves its chats to the
  next run, a whole interval later.
- A chat brought back from a capture is an imported chat: no pin, bindings to review, and, when the chat held memory
  rows, no memory receipts. Its memory has no runs, its events lose `createdRevision` and `rerecord`, and memory over
  `MEMORY_RESTORE_BODY_BYTES` (32 MiB) or records `parseRestoredRecords` refuses (stored rows are checked less strictly
  than a file's) are not restored: the chat is created and the import's notice says so.
- Reading a chat for a capture takes one synchronous turn that grows with the chat's size, once per changed chat in a
  pass. Before a loss that turn is inside the resource store's write transaction, once per chat of a character's delete.
  [Measured](../reports/measurements/server/chat-history-2026-11-29.md) on 2026-11-29: 0.6 to 0.9 s for a chat of 20,000
  messages and 1.9 to 2.7 s for one with 131 MB of memory records, during which the server answers nothing else; a
  capture after a small change costs about 80% of a first, since the whole chat is read and hashed again.
- The first pass stores every chat's message and metadata text once more, and its memory records encoded again as JSON
  strings. On the measured stores it added 57% (transcript-heavy) and 92% (memory-heavy) of the main database in page
  text. The WAL can grow past 64 MiB during a large write. SQLite applies `journal_size_limit` when it resets the WAL.
- Protected captures can keep page usage above the size cap. The cap counts page bytes, and the file shrinks only as the
  incremental vacuum proceeds.
- "Delete forever" does not remove every copy: captures stay until the retention passes or a person removes them, and a
  pinned capture until it is unpinned; the trash's questions say so without promising a copy exists.
- A chat created again under the id of a deleted one continues the old lineage. The names a lineage shows are those of
  its last capture.
- An unavailable history file turns captures off and leaves every asset scan incomplete, so no asset sweep runs until a
  person removes or replaces the file; a captured chat keeps its assets for as long as one of its captures names them.
- Importing a history file replaces the history; nothing is merged. Its install takes one synchronous turn that grows
  with both histories' sizes.
- The history has no copy of its own: losing `save/data/chat-history.sqlite` loses it, unless it was exported.
