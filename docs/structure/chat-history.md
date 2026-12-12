# Chat History

## Scope

- Owns the chat history: dated, content-addressed captures of single chats in `save/data/chat-history.sqlite`, a file of
  its own beside the resource store, the store that writes, lists, reads back, pins, and deletes them, the timed pass
  that captures changed chats and runs the cleanup, the capture the resource store asks for before a loss, and the
  `/api/chat-history` routes over them.
- The capture dialog streams a capture as a chat file or asks the server to restore it as a fresh chat in the resource
  store (downloads and restores share four reader slots with a 2-minute preparation deadline and 5-minute total download
  deadline; excess transfers return 409 and cancellation/expiry closes the private snapshot). Restore never replaces the
  source chat. The Storage page's panel shows the history's status and lineages, runs a pass, deletes captures, and
  exports or imports the history file.
- Neighbors: [server resources](server-resources.md) owns the resource store, the chat tables, and the checkpoint pages
  whose cutting rule captures share. [Structured memory](structured-memory/README.md) owns the record tables a capture
  reads. Whole-store snapshots and archives belong to [server backups](server-backups.md); the history is in neither,
  and travels as a file of its own. The chat file import (`importChatEnvelope`) belongs to
  [characters](characters-modules.md#import-results).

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
- `server/src/data/chatHistoryCapture.ts`: the download and restore path. `openCapture` holds a private read snapshot of
  one capture and validates and yields its pages; `captureStream` sends the chat JSON; `restoreCapture` sanitizes
  against live settings and creates the chat; `CaptureRefusal` carries the refusal code. The store's `read` and
  `compose` serve the store tests only: `compose` normalizes each message with `normalizeCandidateFields`, and `read`
  answers `memoryRows` beside the envelope.
- `server/src/data/chatHistoryFile/examineRunner.ts` and `examineWorker.ts`: one worker per pass, one outstanding
  examine request, with only capture results crossing threads and write-fence invalidation after commits or termination.
- `shared/chatHistory.ts`: the reasons (`CHAT_HISTORY_REASONS`), lineage states, capture and lineage summaries,
  `ChatHistoryEnvelope`, `ChatHistoryPassResult`, `ChatHistoryDeleteScope`, the list, pin and delete limits, the
  replacement token check `isChatHistoryGeneration`, the routes' paths (`CHAT_HISTORY_PATH` and one per route), answer
  types, and `ChatHistoryErrorCode`.
- `server/src/routes/chatHistory.ts`: `registerChatHistoryRoutes`. Its header states each route's answer and status
  codes, the query and body rules, why history reads have no epoch, restore's maintenance gate, and transfer lifetimes.
  `CHAT_HISTORY_POST_PATHS` are the six POST paths whose 64 KiB cap (`CHAT_HISTORY_BODY_BYTES`) replaces the app's body
  limit; the import is not one.
- `server/src/data/memoryStore.ts` `MEMORY_RECORD_TABLES`: each memory record kind's live table name, which the history
  store's reader uses on its own connection.
- `server/src/data/resourceStore.ts` `BUSY_TIMEOUT_MS`: the busy timeout the read connection shares with the main one.
- `server/src/data/chatHistoryPass.ts`: `createChatHistoryPass`. Its header states the timer, what a run does with the
  setting on and off, the free-space check, when a run stops, and how failures are kept and logged. `run` answers a
  `ChatHistoryRunAnswer`.
- `server/src/data/chatHistoryLoss.ts`: `createChatLossCapture`, the binding behind the resource store's
  `beforeChatLoss` hook. Its header states when it examines, what it never does, and why `enabled` is not caught.
  `hasHeadroom` (or an injected `admit`) is its disk admission. `errors()` is what each pass reports as `hookErrors`.
- `server/src/data/resourceStore.ts` `createResourceStore` option `beforeChatLoss`, which it hands to
  `createChatTables`; `chatStore.ts` calls it in `applyGroup`'s `replace` and `remove` cases, `deleteChat` and
  `deleteCharacter`.
- `server/src/app.ts`: builds the store, the loss capture over it and the `ui` record's `chatHistoryEnabled`, and the
  pass, wiring `afterCapture` and `snapshots.onMaintenance` to the pass; registers the routes with the authenticated
  limiter, the same setting read, `snapshots.track`, and `chatHistoryShutdown`; exempts the import from the body limit;
  classifies `/api/chat-history` with the request history for shutdown and `no-store`; starts the pass in
  `startBackgroundTasks`, and in `dispose` closes the history file after the pass and the tracked operations ended,
  before the resource store.
- The header of `src/ts/checkpoints/chatHistory.svelte.ts` covers sign-in, `no-store`, no epoch header or save
  admission, the 30 s fetch and body deadline, and why `runChatHistoryPass` and `deleteChatHistory` wait without one. It
  explains how a refusal keeps its `ChatHistoryErrorCode` and what `newChatFromCapture` and `saveCaptureFile` do.
  `exportChatHistoryFile`, `pickChatHistoryFile` and `importChatHistoryFile` handle history files. `chatHistoryDialog`
  holds the lineage and chat and character names. One dialog action at a time holds `chatHistoryBusy`.
- `src/lib/Others/ChatHistoryDialog.svelte`: the capture dialog, mounted from `src/App.svelte` and opened from the chat
  row options (`SideChatList.svelte`, the `chatOptions` dialog in `AlertComp.svelte`). Its header states the list,
  paging, and action rules. `src/ts/gui/dialogLayers.ts` names it `historyDialog`, and `src/ts/hotkey.ts` closes it on
  Escape unless `chatHistoryBusy` holds.
- `src/lib/Setting/Pages/Storage/StorageChatHistory.svelte`: the Storage page's panel, registered as
  `StorageChatHistory` in `src/lib/Setting/Pages/StorageSettings.svelte` and placed by the custom item
  `storage.chatHistoryPanel` after the four settings in `src/ts/setting/storageSettingsData.ts`. Its header states the
  read, paging, and action rules; it calls `readChatHistoryStatus`, `listChatHistoryLineages`, `runChatHistoryPass`,
  `deleteChatHistory`, and the history file's three calls, and formats through the page's controller
  (`src/lib/Setting/Pages/Storage/storageContext.ts`).
- `src/ts/drive/streamToFile.ts` `streamToFile`: the export's download into a file, shared with the backups.
- `src/lib/SideBars/SideChatList.svelte` `withHistoryNote`: the sentence the chat trash's two delete-forever questions
  end with (`storagePage.chatHistory.copiesMayRemain`).
- `src/ts/characters.ts` `importChatEnvelope`: the v2 chat file import whose sanitization rules server restore follows.
- `shared/database.ts`: `CHAT_HISTORY_MINUTES`, `CHAT_HISTORY_DAYS`, `CHAT_HISTORY_MAX_MB` and their normalizers, which
  `normalizeUi`, the pass, and the Storage page's leaves in `src/ts/setting/storageSettingsData.ts` share.

## Flows

### Capture and read

- `examine(characterId, chatId, reason)`: the store header states the examined key, what a capture reads, and how the
  key and then `contentHash` decide the outcome (`ChatHistoryExamineResult`). Its read transaction and the history write
  run in one synchronous call, so a capture is the chat as last committed, also when called from inside an open
  resource-store write transaction.
- Reading, page cutting and hashing finish before the history write takes its lock (`BEGIN IMMEDIATE`). The write reads
  the lineage again and answers `upToDate` when the main connection or the pass's worker stored the same or a newer key
  for that chat meanwhile, or a key of a later incarnation in the same epoch (a larger `chatSeq`: the chat was deleted
  and created again under its id), so a preparation for the older chat never becomes the lineage's newest capture.
- Incremental capture reuses page hashes when page text is unchanged. Unchanged chat or memory revisions reuse their
  validated page manifests without rereading the corresponding source rows; damaged reusable pages are rebuilt.
- The memory manifest page also lists the capture's dependencies: the character's asset keys and the inlay records its
  messages, metadata and captured memory pages, events, threads and facts name (each memory row decoded from its JSON
  string first). Restore uses them to recreate missing inlay records, and the asset mark keeps their assets.

### Pass and cleanup

- `chatKeys()` answers every chat's key with its lineage standing (`none`, `same`, `changed`) as a plain array, and
  `markOrphans()` stamps `orphanedAt` once when a lineage's chat is gone and clears it when the chat exists again.
  `recordPass` and `lastPass` keep a pass's result in `historyMeta`.
- `cleanup({ days, maxMb, liveChats })` takes the chats `markOrphans()` found, or reads which chats exist. Its contract
  on `ChatHistoryStore` and the store header state the protected captures, the age rule, the size rule's order (`timed`
  and `first` captures before `beforeLoss` ones, each oldest first), the over-cap flag, and the removal of empty
  orphaned lineages. The age rule deletes in write transactions of at most `TRIM_BATCH` (256) captures. Each size group
  is a keyset range query over its partial index in `HISTORY_RETENTION_INDEXES_SQL`, so no batch sorts the table.
- `incrementalVacuum` (its contract on `ChatHistoryStore`) also stops after `maxSteps` steps (default 16). The pass then
  checkpoints the history WAL unless the run was interrupted.
- The pass's timer starts in `startBackgroundTasks`. The header of `chatHistoryPass.ts` states the timing, the run's
  refusals, the candidates, and the free-space check under `save/data/` before capturing; a known shortage skips every
  candidate and sets `shortage`, and a failed size read is the pass's `error`.
- A chat `chatHeld` holds is skipped and stays a candidate, since its key did not move. File-backed passes use
  `examineRunner.ts` / `examineWorker.ts` for each candidate's `examine`, keeping full-chat work off the serving thread.
  Only `captured` counts as a capture. The worker is terminated and awaited when the run ends, before its result is
  kept.
- The worker commits on its own connection before its reply reaches the main thread, so each request holds a capture
  flight (`beginCaptureFlight()`) from before `postMessage` until its reply was handled or the worker was terminated.
  `noteExternalWrite()` runs before the release on a reply that reports a write (`changed`), and after termination for a
  request left unanswered. While `captureFlightActive()` holds, a sweep batch deletes nothing.
- Maintenance (`snapshots.onMaintenance`) and a history file install call `pass.pause()`: it aborts the run, awaits its
  worker, and refuses runs (`maintenance`) until the returned release.
- On or off, the run then reads the settings again, and calls `markOrphans()`, `cleanup()` with the normalized
  `chatHistoryDays` and `chatHistoryMaxMb`, and `incrementalVacuum()`, which stops when the run would.
- After a capture before a loss, `requestCleanup()` coalesces one `markOrphans()` and `cleanup()` into a later turn,
  after the resource write returned. It skips them while the pass is closed, paused, or running, during maintenance, or
  after the epoch moved. Each step logs a failure once across deferred cleanup and passes.

### Before a loss

- The resource store calls `beforeChatLoss(characterId, chatId)` inside its write transaction before the first write of
  a `replace` op, of a `remove` op naming two or more ids, of a permanent delete (`changeChatTrash("delete")`, which the
  trash purge calls too), and of each chat of a character's delete (`applyChanges`, `delete`, and
  `changeCharacterTrash("delete")`). A one-id `remove`, the other by-id and `meta` ops, the structured memory routes and
  `replaceAll` do not call it; the pass covers them.
- The data health repair `remove_orphan_chats` ([server resources](server-resources.md#gotchas)) deletes chats of a gone
  character without the hook. Its safety snapshot holds their content, and the last timed capture, if any, holds it as
  of that pass.
- With the store available and `chatHistoryEnabled` on, the hook first checks disk headroom beside the resource
  database: free space of at least `max(256 MiB, 3 × database and WAL bytes)` plus `max(5%, 64 MiB)` of that. Without
  it, the hook captures nothing and counts nothing.
- Otherwise it calls `examine(characterId, chatId, "beforeLoss")`: the capture is the chat as last committed, without
  the batch's earlier ops, and stays when the batch rolls back. A second call for the chat in one batch answers
  `upToDate`. An examine or headroom check that throws, or an examine that answers `failed`, adds one to `errors()`, and
  only the first is logged; `unavailable` counts nothing. Any other answer calls the pass's `requestCleanup()`.

### Routes and client

- The routes (JWT, the authenticated limiter) call the store, the pass, and the file worker. The header of
  `server/src/routes/chatHistory.ts` states each route's store call, answers and status codes, including `POST run`.
- `POST download` takes `{ id, includeMemos? }`; `POST restore` takes `{ id, createdAtLabel? }`. Both go through
  `openCapture`, which validates fields, message pages, and the memory manifest and pages against their hashes before
  success, yielding with `setImmediate` between pages. Missing captures return 404 `missing`; corrupt pages or manifests
  return 422 `corrupt` before download headers or live writes.
- Download holds a private SQLite snapshot through preflight and streaming, so concurrent deletion or history import
  cannot change its pages. It emits `application/json; charset=utf-8` as a `ReadableStream<Uint8Array>`, reading one
  page at a time with backpressure. Neither a whole chat envelope nor its full JSON string is assembled. Cancellation
  and shutdown close the snapshot and release the tracked operation.
- When `Accept-Encoding` takes zstd or gzip, the download is compressed at level 1 while it streams
  (`compressedStream`). It closes the snapshot once its pages are read, but keeps its transfer slot and stream deadline
  until its output is read, cancelled or cut off.
- Both actions follow `exportChatMemory`: sealed `hypaV3Data` goes, candidates are normalized, and message and candidate
  `generationInfo.memory` receipts go only when `memoryRows` is true. Structured memory appears in files only when at
  least one page, event, thread, or fact exists.
- "New chat from backup" keeps the client character precheck, then sends only the capture id and localized date. The
  server checks maintenance (409), character existence (404 `characterGone`), and archived groups (409 `groupArchived`)
  before preparation and again inside the transaction. It assigns a UUID, appends a non-empty date label to the captured
  name (lineage name fallback), removes pin and unknown folder, keeps valid memos, and applies imported binding,
  translator, toggle, and memory preset/profile checks against live settings.
- A restored chat keeps a captured `characterVersionId` only while the capture's character lists that snapshot and its
  record is the character's ([effective character](server-generation.md#effective-character)); a missing `fmIndex`
  defaults from the card the chat then uses.
- Restore reads `store.epoch()` at admission, before the body. An epoch that moved by the body read, by the end of
  preparation, or inside the write (`assertEpoch`, `applyChanges`'s `epoch`) answers 409 `epochMismatch`, so a capture
  never lands in a store restored meanwhile.
- `store.applyChanges` creates the inlay records the capture's dependencies list and the live store lacks, prepends the
  chat, and publishes both to open tabs, leaving the current selection alone. A live record equal on every content field
  `restoreCapture` compares is reused; its `created` time is not compared. A downloaded file carries no inlay records.
- On an id conflict the captured record gets a new id. Restore rewrites `{{inlay::}}`, `{{inlayed::}}` and
  `{{inlayeddata::}}` in chat and memory text, including reroll snapshots, page entries and entry history. Ids,
  references and keys stay intact. Restore recomputes matching translation `sourceHash`, memory source hashes (same
  version) and event `keptState`. Stale values stay stale.
- Restore validates memory in page-sized chunks with `parseRestoredRecords`, removing event `rerecord` and source
  revisions. Valid records restore atomically through `tx.restoreMemory` with fresh event revisions. The answer is
  `{ chatId, characterId, name, memoryOutcome }`: `none`, `restored`, or `skipped`. Refused memory still creates the
  chat and the client shows the existing memory-import failure notice. There is no HTTP memory-body limit on this direct
  server restore, including captures over 32 MiB.
- "Save as file" prompts first when the selected summary has `hasMemos`, then posts consent and streams the response
  directly to `streamToFile(..., "json")` under a chat export's name. No character is required. Download and restore
  requests have no deadline.
- The Storage panel's header states when it reads `status` and `chats`, and how its actions run one at a time. It shows
  notices for the last pass's `shortage` and the status's `overCap`. Active or trashed chats of archived groups get
  distinct row labels. Filtering ("Deleted chats only", `notConnected=1`) and bulk deletion use the server's lineage
  state.
- Explicit deletes keep one transaction so a failure rolls back the whole selection. For selected captures and lineages
  the store removes still-referenced hashes from a temporary table, then counts bytes and deletes pages using the same
  remaining hashes. Deleting everything clears references and captures before lineages.
- The chat trash's two delete-forever questions always end with the sentence that earlier copies may remain in the
  history, removed in Settings › Storage; it reads no setting, as copies made before it was turned off stay.

### History file

- `POST export` checks free space for the live file and its WAL, then the worker writes a one-snapshot copy under
  `save/.tmp` (`copyChatHistoryFile`). It drops the copy's optional retention indexes so older servers can import it.
  The answer is that file with its `Content-Length`. A second export returns 409 `running` until cleanup completes.
- The export's tracked lifetime, its one finalizer, and why a cut download never looks whole: see the header of
  `server/src/routes/chatHistory.ts` and `stagedCopyStream`.
- Before `integrity_check`, the import checks the file version and store layout, refusing added table checks and
  generated columns. Any subset of the retention indexes may be present. Each present index must match the stored SQL
  from `HISTORY_RETENTION_INDEXES_SQL`. The destination store creates its own retention indexes on open. The
  `SCHEMA_VERSION` stays the same.
- Capture reuse, reads and file imports share `parseHistoryMemoryManifest`. Earlier version-1 manifests may omit
  `facts`. The parser supplies an empty list in memory and keeps the original page hash. The other three lists (`pages`,
  `events`, `threads`) are required. Every supplied list must contain only chunk hashes.
- `POST import[?replace=1&generation=…]`: the route header states the admission, the `replaceRequired` answer before the
  body is read, the spool under `save/.tmp`, the walk in the worker, and the disk checks. After the walk it checks for
  twice the staged file size, calls `pass.pause()`, which drains the pass's worker, and, after a last check of the
  shutdown and the client with no await after it, `install`, whose contract on `ChatHistoryStore` states the one write
  transaction. The install rotates the generation.
- So the next pass examines every chat, and the next cleanup removes captures older than the retention; `lastPass` and
  `overCap` stay this server's. The panel asks before uploading if status includes a generation and a nonzero capture
  count. Otherwise it sends the file without `replace` and asks on `replaceRequired`. Either way it names the count and
  cleanup, then sends the file once with `replace` and that count's generation on confirmation. A later challenge
  reports the change without retrying. Transfers have no deadline.

## State

- Authoritative: the history file. `historyChats` holds per lineage the names of its last capture, the key it was last
  examined at, and `orphanedAt`. A capture row holds its message page hashes in order, a field-to-page map, the memory
  manifest's page hash, `memoryRows`, `contentHash`, and a `CheckpointPreview`.
- Derived: the two retention ranges and a partial index for counting pinned captures (`HISTORY_RETENTION_INDEXES_SQL`).
  The store installs these indexes in one transaction at every open outside examine mode, existing files included. The
  import checks their stored SQL, so any change must keep the old text accepted.
- Derived: the counted bytes in `historyMeta`, the sum of `historyPages.bytes`, kept by every transaction that adds or
  removes pages and recounted at open and by an import. A list reads each lineage's state (`active`, `trashed`,
  `chatGone`, `characterGone`) from the resource store. A "not connected" delete walks lineages and keeps only the
  sequence numbers of those with no chat. A trashed chat still counts as connected.
- Capture summary `hasMemos` is derived from the fields map and a non-empty plain-object memo page, with no schema
  version change. Corrupt memo pages report false in lists and pin answers; download and restore still reject them.
- Kept in `historyMeta`: the last cleanup's over-cap answer (`overCap`), which `status()` reports, false before any
  cleanup; neither a delete nor an import resets it.
- The random `generation` in `historyMeta` rotates on capture, page or pin changes, lineage deletion and file install.
  Orphan marks and key-only moves leave it unchanged. `status()` and `replacementState()` each read it with the capture
  count. An import's `replace` must name that generation to keep the confirmation current.
- Settings, in the `ui` record (normalized by `normalizeUi`, read by the pass at each run, Metatron-only in an upstream
  export): `chatHistoryEnabled` (default on), `chatHistoryMinutes`, `chatHistoryDays`, and `chatHistoryMaxMb` (0 for no
  cap), with ranges and defaults in `CHAT_HISTORY_MINUTES`, `CHAT_HISTORY_DAYS` and `CHAT_HISTORY_MAX_MB`.
- Process memory: `writeCount()`, from 0 at each open, advanced by each commit that adds or removes a capture or page
  (an import's too), and by `noteExternalWrite()` for a worker's commit or a terminated worker request; whether a
  history file import runs; the pass's timer, its running run, and the failure kinds it has logged; the loss capture's
  error count and whether it logged one. A shortage is logged again only after a check that found space.

## Coupling

- [Asset mark](assets.md#asset-mark): `createAssetLifecycle` takes the store as `history`. Everything a capture holds
  that can name an asset (page texts, the manifest's dependencies included, previews, field names) is a live root; a new
  place a capture keeps text joins `readReferenceChunk`'s sources. An unavailable store leaves every scan incomplete, so
  no sweep runs, and `writeCount()` is the sweep's second freshness baseline. A batch whose deletion turn finds a worker
  capture in flight skips its keys and inlays (`chat history capture pending`); they stay candidates.
- [Server resources](server-resources.md#checkpoint-tables): a change to the page-cutting rule in `contentPages.ts`
  changes checkpoint pages too; the checkpoint tests guard their stored format.
- [Structured memory](structured-memory/store.md#memory-tables): a new record kind, or a renamed table, reaches the
  capture reader through `MEMORY_RECORD_TABLES`; a kind a chat file does not carry stays out of captures but counts
  toward `memoryRows`.
- [Characters](characters-modules.md#import-results): the downloaded envelope must stay one `importChatEnvelope`
  accepts. Server restoration mirrors its import sanitization and publishes the created chat through the resource feed.
- [Server backups](server-backups.md): maintenance pauses the pass, and the maintenance gate and the resource store's
  epoch stop a run and refuse a restore; a whole-store restore gives every chat another key, so the next pass examines
  every chat.
- [Settings](settings-i18n.md#invariants): the Storage page commits each number through its shared normalizer, so the
  field shows what the server keeps; a change to a range or normalizer reaches both.

## Invariants

- Capturing never writes the resource store; explicit restore creates a fresh chat. No SQLite failure in the history
  store throws into its caller: each method answers `failed` or `unavailable`, and a failed write rolls back whole.
- The store header states these file rules: an unsupported file stays byte for byte as it was, a failure to read the
  resource store answers `failed` and never `missing`, and deleting captures removes the pages only they named and
  clears the lineage's key. The import's walk refuses a page no capture names. `PRAGMA auto_vacuum = INCREMENTAL` is set
  before WAL on a new file; set after it, the file has no auto-vacuum.
- `contentHash` covers `memoryRows`: a run-only memory write that changes it writes a capture, because restoring a chat
  decides its memory receipts from it.
- A refused history file changes nothing: the whole walk precedes any write, and the install is one transaction that
  rolls back when its copied counts or bytes differ from the walk's.
- The file's export and import never outlive dispose or leave a staged file: each is `track`ed, checks the shutdown
  again after the auth, stops at `chatHistoryShutdown`, and removes its files only after the worker ended.
- The cleanup never deletes a pinned capture or the newest capture of a lineage whose chat exists, whatever its age or
  the cap: without the second rule a chat untouched past the retention would have no earlier state left when edited.
- The pass never writes the resource store and nothing it does throws out of its timer: a `failed` or `unavailable`
  outcome is the pass's `error` (an unavailable store stops it), an unexpected error is caught at the run's boundary,
  and each kind is logged once.
- A run stops before its next chat, and makes no orphan mark or cleanup, once the pass closes or is paused, maintenance
  is active, or `store.epoch()` differs from the run's start: a whole maintenance window can begin and end during one
  await.
- A settings read that fails runs nothing after it: the first read gates the captures, the second, after the last yield,
  the orphan marks and the cleanup. The defaults could delete captures a longer retention keeps.
- The routes carry no epoch header, since the history is not part of the store's epoch. History reads answer during
  whole-store maintenance; restore refuses it, and a moved epoch, because it writes a live chat. The admission
  middleware refuses them during shutdown (the history file closes at dispose) and makes every answer `no-store`, a 429
  or 413 included.
- A history store failure never fails or alters the write a capture before a loss precedes: it is caught, counted and
  logged once per server run. The `chatHistoryEnabled` read is on the resource store's connection inside that write and
  is not caught: SQLite can roll the transaction back on a read error, and a caught error would let the write's later
  statements commit on their own.

## Recipes

- Capture another chat field or record kind: extend the store's `examineChat` and `compose` in `chatHistoryStore.ts` and
  `openCapture` and `restoreCapture` in `chatHistoryCapture.ts` together, keep `contentHash` over everything a restore
  depends on, and raise `SCHEMA_VERSION` if stored rows change meaning. Extend the import's walk in
  `chatHistoryFile/validate.ts` with it.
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
  check and yield, and a held yield for maintenance, epoch and drain cases; some tests run the whole server context
  through `createResourceTestClient` (`chatHistoryPass` options), and the worker cases use a real worker.
- Before-loss disk admission, the coalesced cleanup, and the size rule's `beforeLoss` priority:
  `pnpm --silent test:agent server/src/tests/storageGc.test.ts`.
- Captures before a loss: `pnpm --silent test:agent server/src/tests/chatHistoryLoss.test.ts`, on a real resource store
  and history file.
- Asset roots: the chat history cases in `pnpm --silent test:agent server/src/tests/assetLifecycle.test.ts`, on a real
  history store beside the resource store.
- The routes: `pnpm --silent test:agent server/src/tests/chatHistoryRoutes.test.ts`, through `createResourceTestClient`
  with the pass's injected disk check and yield. Download and restore, inlay dependencies and their remapping included,
  are there, and so are the file routes' replace answers, caps, tracked lifetime, and staged-copy cleanup, with the file
  worker held by a spy.
- The history file: `pnpm --silent test:agent server/src/tests/chatHistoryFile.test.ts` (an export read back into an
  emptied store, each refused tampering, and the sweep after an import), through `createResourceTestClient`.
- The settings: their normalizers in `server/src/tests/normalizeSections.test.ts`, the cap field's commit in
  `src/ts/storage/tests/settingWrappers.test.ts`, and the upstream export's omission in
  `server/src/tests/upstreamExport.test.ts`.
- The client: `pnpm --silent test:agent src/ts/checkpoints/chatHistory.test.ts` (restore requests, memo consent before
  download, streaming handoff, failures and no deadlines), `src/lib/Others/ChatHistoryDialog.test.ts` (the dialog over a
  mocked client), the history row option and the trash questions' sentence in `src/lib/SideBars/SideChatList.test.ts`,
  and the folder-less v2 import in `src/ts/charactersImportChat.test.ts`.
- The Storage panel: `pnpm --silent test:agent src/lib/Setting/Pages/Storage/StorageChatHistory.test.ts`, over the
  client mock `createChatHistoryMock` (`src/ts/checkpoints/tests/chatHistoryMock.ts`), which the dialog's test shares.
- The page-cutting rule: the checkpoint tests in [server resources](server-resources.md#tests) guard that checkpoint
  pages did not change.
- E2E: `e2e/chatHistoryAndTrash.spec.ts` recovers a permanently deleted chat from its capture.

## Known Hazards

### Limitations

- A capture holds memory pages, events, threads and facts. It includes trashed pages, which a chat export leaves out.
  Runs, chapters, staged rebuild rows and `memory_state` are not captured.
- Only the timed pass covers what the loss hook does not precede: a text edit, a one-id `remove`, a metadata field set
  or unset, a candidate switch, a translation cleared, and a structured memory clear or rebuild. What such a change
  destroys comes back only as the chat was when last examined: one interval old at most while passes succeed, older
  while the chat is held, the store is unavailable, free space is short, or maintenance runs.
- A whole-store restore or archive import is not preceded by a pass; what changed after the last pass is in the
  restore's safety snapshot only. A timed run refused during maintenance, or stopped by one, leaves its chats to the
  next run, a whole interval later.
- A chat brought back from a capture is an imported chat: no pin, bindings to review, and, when the chat held memory
  rows, no memory receipts. Its memory has no runs, its events lose source `createdRevision` and `rerecord`, and records
  refused by `parseRestoredRecords` or the memory store are skipped with a notice while the chat is created.
- Before-loss capture runs synchronously inside the resource write transaction, once per affected chat, and a first
  capture reads all content. Timed passes use a worker, and incremental reuse avoids rewriting unchanged pages.
- A capture before a loss is skipped without a count or log line while disk headroom is short; the loss is then covered
  only by the last timed capture (SRV2-7, `f22b83c39`).
- Restore assembles the new chat and serialized memory rows page by page, yielding between pages; the final
  `applyChanges` transaction remains synchronous and its memory and write cost grow with the restored content. Download
  stays bounded by page size. A single oversized stored row is indivisible, and a long download keeps its WAL snapshot
  until it ends or is cancelled.
- The first pass stores every chat's message and metadata text once more, and its memory records encoded again as JSON
  strings. On the [measured stores](../reports/measurements/server/chat-history-2026-11-29.md) it added 57%
  (transcript-heavy) and 92% (memory-heavy) of the main database in page text. The WAL can grow past 64 MiB during a
  large write. SQLite applies `journal_size_limit` when it resets the WAL.
- Protected captures can keep page usage above the size cap. The cap counts page bytes, and the file shrinks only as the
  incremental vacuum proceeds.
- "Delete forever" does not remove every copy: captures stay until the retention passes or a person removes them, and a
  pinned capture until it is unpinned; the trash's questions say so without promising a copy exists.
- A chat created again under the id of a deleted one continues the old lineage. The names a lineage shows are those of
  its last capture.
- A capture written while only messages and metadata were scanned for dependencies lists no inlay its memory alone
  names. A capture is never rewritten, and a chat whose key did not move is not captured again, so such a mapping comes
  only with the chat's next change, and an asset already swept stays gone.
- An unavailable history file turns captures off and leaves every asset scan incomplete, so no asset sweep runs until a
  person removes or replaces the file; a captured chat keeps its assets for as long as one of its captures names them.
- A bulk delete still holds the serving thread through one atomic transaction. Its cost grows with the selection.
- Importing a history file replaces the history; nothing is merged. Its install takes one synchronous turn that grows
  with both histories' sizes.
- The history has no copy of its own: losing `save/data/chat-history.sqlite` loses it, unless it was exported.
