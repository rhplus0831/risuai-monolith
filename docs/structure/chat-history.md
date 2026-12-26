# Chat History

## Scope

- Chat history keeps dated, content-addressed captures in `save/data/chat-history.sqlite`. A lineage groups captures by
  `(characterId, chatId)`. This guide covers the timed pass, retention, captures before destructive writes, the
  `/api/chat-history` routes, the capture dialog and the Storage panel.
- A capture can become a new chat or a [chat file](characters-modules.md#import-results). A history file import replaces
  the history alone. [Server backups](server-backups.md) covers whole-store snapshots and archives, which exclude
  history.
- Follow [server resources](server-resources.md) for live chats and checkpoint pages, and
  [Structured Memory](structured-memory/README.md) for the records a capture reads.

## Files

### Capture and retention

- `server/src/data/chatHistoryStore.ts` defines `createChatHistoryStore` and `ChatHistoryStore`. See its header for
  capture contents, examination keys, read connections, unavailable files and byte accounting. `HISTORY_TABLES_SQL`
  defines `historyChats`, `historyCaptures`, `historyPages`, `historyPageRefs` and `historyMeta`. `readReferenceChunk`
  scans page texts, previews and field maps in rowid windows for the [asset mark](#coupling).
- `server/src/data/contentPages.ts` shares `cutRowPages`, `contentPageHash`, `MAX_PAGE_ROWS` and `MAX_PAGE_BYTES` with
  `checkpointStore.ts`. `server/src/data/memory/schema.ts` maps live tables through `MEMORY_RECORD_TABLES` (re-exported
  by `memoryStore.ts`).
- `server/src/data/chatHistoryPass.ts` runs the timer and manual passes (`createChatHistoryPass`, `run`,
  `ChatHistoryRunAnswer`) and deferred cleanup. `server/src/data/chatHistoryFile/examineRunner.ts` and
  `examineWorker.ts` handle examination and worker shutdown.
- `server/src/data/resourceStore.ts` supplies `BUSY_TIMEOUT_MS` for the reader and forwards `beforeChatLoss` from
  `createResourceStore` to `createChatTables`. `chatStore.ts` calls it from `applyGroup` (`replace`, `remove`),
  `deleteChat` and `deleteCharacter`.
- `server/src/data/chatHistoryLoss.ts` implements that hook in `createChatLossCapture`. See `hasHeadroom` or the
  injected `admit` for disk admission, `errors()` for the cumulative `hookErrors` the pass reports.
- `server/src/app.ts` reads `chatHistoryEnabled` from `ui`, wires `afterCapture` and `snapshots.onMaintenance` to the
  pass, and registers routes with the authenticated limiter, `snapshots.track` and `chatHistoryShutdown`. It starts the
  pass in `startBackgroundTasks`. In `dispose` it drains the pass and tracked operations before closing the history,
  then the resource store.

### Routes and transfers

- `shared/chatHistory.ts` defines `CHAT_HISTORY_PATH` and route constants, `CHAT_HISTORY_REASONS`, states, summaries,
  `ChatHistoryPassResult`, `ChatHistoryDeleteScope`, list, pin and delete limits, `isChatHistoryGeneration`, answer
  types and `ChatHistoryErrorCode`.
- `server/src/routes/chatHistory.ts` defines `registerChatHistoryRoutes`. See its header for queries, bodies, status
  codes and transfer lifetimes. The app exempts the six `CHAT_HISTORY_POST_PATHS` (64 KiB under
  `CHAT_HISTORY_BODY_BYTES`) and the separately capped file import from its body limit.
- `server/src/data/chatHistoryCapture.ts` opens the private snapshot (`openCapture`), streams JSON (`captureStream`) or
  creates a chat (`restoreCapture`). `CaptureRefusal` carries the refusal code.
- `server/src/data/chatHistoryFile/` holds `copy.ts` (`copyChatHistoryFile`, `VACUUM INTO`) and `validate.ts`
  (`validateChatHistoryFile`, `ChatHistoryFileRefusal`). The validator shares `HISTORY_TABLES_SQL`, `SCHEMA_VERSION`,
  `CAPTURED_MEMORY_KINDS` and `captureContentHash` with the store. `runner.ts` runs either task in `worker.ts` through
  `runChatHistoryFileWorker` and awaits worker exit before returning.

### Client

- `src/ts/checkpoints/chatHistory.svelte.ts` signs in, requests `no-store` without a resource epoch or save admission,
  and distinguishes coded refusals from request and response failures. The 30 s fetch and JSON body deadline applies to
  lists, status and pin. `runChatHistoryPass`, `deleteChatHistory`, `newChatFromCapture`, `saveCaptureFile` and file
  transfers wait for an answer or connection failure.
- `src/lib/Others/ChatHistoryDialog.svelte` opens from `SideChatList.svelte` (`chatOptions` in `AlertComp.svelte`) or
  Storage via `chatHistoryDialog`, which holds the lineage and names. `src/App.svelte` mounts it. See
  `src/ts/gui/dialogLayers.ts` (`historyDialog`) and `src/ts/hotkey.ts` for Escape, blocked by `chatHistoryBusy`.
- `src/lib/Setting/Pages/Storage/StorageChatHistory.svelte` calls `readChatHistoryStatus`, `listChatHistoryLineages`,
  the pass and delete actions, `exportChatHistoryFile`, `pickChatHistoryFile` and `importChatHistoryFile`. It uses
  `src/lib/Setting/Pages/Storage/storageContext.ts` for formatting. `src/lib/Setting/Pages/StorageSettings.svelte`
  registers `StorageChatHistory` for `storage.chatHistoryPanel` after the four settings in
  `src/ts/setting/storageSettingsData.ts`.
- `shared/database.ts` defines `CHAT_HISTORY_MINUTES`, `CHAT_HISTORY_DAYS`, `CHAT_HISTORY_MAX_MB` and normalizers shared
  by `normalizeUi`, the pass and the Storage fields.
- `src/ts/drive/streamToFile.ts` shares `streamToFile` with [backups](backup-sync-hub.md#files). `src/ts/characters.ts`
  owns `importChatEnvelope`, the v2 chat file import whose sanitization rules restore follows.
- `src/lib/SideBars/SideChatList.svelte` appends `storagePage.chatHistory.copiesMayRemain` to both permanent deletion
  prompts through `withHistoryNote`. Copies can remain even with captures off.

## Flows

### Capture and read

- `examine(characterId, chatId, reason)` reads the last committed chat in a synchronous transaction on a separate
  connection. The key is the resource epoch, `chatSeq` and the chat and memory revisions. The same key with a newest
  capture returns `upToDate`. A changed key with equal `contentHash` moves the key without another capture (`unchanged`
  in `ChatHistoryExamineResult`).
- For the same chat and epoch, an unchanged chat or memory revision can reuse validated pages without rereading its
  source rows. The store prepares hashes and keeps the page text before `BEGIN IMMEDIATE`. Inside the lock it rechecks
  the lineage, keeps an equal or newer key (including a later incarnation with a larger `chatSeq`), and repairs or
  reinserts missing or damaged pages even for equal content.
- The memory manifest lists dependencies from the live character's asset keys and valid inlay records named by messages,
  metadata or memory pages, events, threads and facts. Scan memory rows after decoding their JSON strings. A dependency
  change alone leaves the examination key unchanged. Restore can recreate missing records and the asset mark retains
  their assets.

### Pass and cleanup

- The timer starts in `startBackgroundTasks`. With captures on, `chatKeys()` lists each chat's standing (`none`, `same`,
  `changed`). A candidate with no lineage gets reason `first`, a changed one `timed`. A job's `chatHeld` check defers a
  chat without moving its key. See `chatHistoryPass.ts` for timing, refusals and disk estimates under `save/data/`. A
  known shortage skips all candidates and sets `shortage`. A failed size read sets `error`.
- File-backed passes reuse one worker, one outstanding `examine` at a time. Each reply carries the result and write flag
  (`changed`). Only `captured` counts as a capture. Worker termination precedes `recordPass`, which stores the result as
  `lastPass` in `historyMeta`.
- A worker can commit before its reply arrives. `beginCaptureFlight()` blocks asset deletion from before `postMessage`
  through reply handling or worker termination. `noteExternalWrite()` advances the write counter before release for a
  changed reply or after termination for an unanswered request. See `captureFlightActive()`.
- Maintenance (`snapshots.onMaintenance`) and history installation call `pass.pause()` to abort and drain the run. The
  pass refuses new work (`maintenance`) until released.
- Even with captures off, the run rereads settings and applies retention. `markOrphans()` sets `orphanedAt` once when a
  chat disappears and clears it on return. `cleanup({ days, maxMb, liveChats })` uses the live set from that mark or
  rereads it after a failed mark. An unavailable store stops the pass.
- Both rules age a capture from the time the next one of its lineage replaced it, a gone chat's newest from
  `orphanedAt`. After the age rule, size eviction visits `timed` and `first` together before `beforeLoss`, in each group
  what began to age first. Both use batches up to `TRIM_BATCH` (256). The size queries use keyset ranges over
  `HISTORY_RETENTION_INDEXES_SQL` and stop when enough shared pages are freed. See `ChatHistoryStore` for protection and
  `overCap`.
- `incrementalVacuum` stops on interruption or after `maxSteps` (default 16). An uninterrupted run then checkpoints the
  history WAL.
- The loss hook calls `requestCleanup()` to coalesce retention into a later turn after the resource write. It skips work
  while closed, paused, running, in maintenance or past the original epoch. Both paths share `applyRetention` and log
  failures once per step. A deferred cleanup skips vacuum and pass reporting.

### Before a loss

- The resource store calls `beforeChatLoss(characterId, chatId)` inside its write transaction before the first write of
  a `replace` op, of a `remove` op naming two or more ids, of a permanent delete (`changeChatTrash("delete")`, which the
  trash purge calls too), and of each chat of a character's delete (`applyChanges`, `delete`, and
  `changeCharacterTrash("delete")`). A one-id `remove`, the other by-id and `meta` ops, the structured memory routes and
  `replaceAll` skip this hook. See [limitations](#limitations) for recovery coverage.
- The data health repair `remove_orphan_chats` ([server resources](server-resources.md#gotchas)) deletes chats of a gone
  character without the hook. Its safety snapshot holds their content, and the last timed capture, if any, holds it as
  of that pass.
- With the store available and `chatHistoryEnabled` on, the hook checks disk headroom beside the resource database. It
  requires `max(256 MiB, 3 × database and WAL bytes)` plus the larger of 5% of that estimate or 64 MiB.
- `examine(characterId, chatId, "beforeLoss")` excludes earlier ops of the open batch. The capture survives a rollback.
  Another call at the same key returns `upToDate`. If an availability check, disk check or examination throws, or an
  examination returns `failed`, the hook increments `errors()`. Only the first failure is logged. A shortage or
  `unavailable` adds nothing. Only a `captured` outcome schedules `requestCleanup()`.

### Routes and client

- The routes require JWT and the authenticated limiter. `POST download` takes `{ id, includeMemos? }` and `POST restore`
  takes `{ id, createdAtLabel? }`. They share four server slots (excess requests get 409 `running`). Preparation has a
  two-minute deadline (503 `failed`). A download starts a separate five-minute stream deadline after preflight. The
  client sets neither timer.
- Both use `openCapture` to hold a private SQLite snapshot across validation and consumption. It checks field, message
  and memory pages and their manifests against the hashes, yielding with `setImmediate` between pages. Missing captures
  return 404 `missing`, corrupt pages or manifests 422 `corrupt` before headers or live writes.
- Download streams `application/json; charset=utf-8` one page at a time with backpressure
  (`ReadableStream<Uint8Array>`). Concurrent deletion or history import cannot change the pages. When `Accept-Encoding`
  permits zstd or gzip, `compressedStream` compresses at level 1. The snapshot closes once the source ends. The transfer
  slot, deadline and tracked operation last until the output ends or is cancelled. Shutdown and expiry also release
  them.
- Both actions mirror `exportChatMemory`. They omit sealed `hypaV3Data`, normalize candidates and remove message and
  candidate `generationInfo.memory` receipts only when `memoryRows` is true. Files include structured memory only when
  at least one page, event, thread or fact exists.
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
- Restore checks memory in chunks (`parseRestoredRecords`, `checkMemoryRow`), dropping event `rerecord` and original
  event revisions. A record validation refusal skips all memory, creates the chat and prompts a client notice. Valid
  rows commit with fresh event revisions through `tx.restoreMemory` in the same transaction as the chat. A write failure
  rolls back both. The direct restore bypasses the 32 MiB HTTP memory-body cap. The answer is
  `{ chatId, characterId, name, memoryOutcome }` with `none`, `restored` or `skipped`.
- "Save as file" prompts for memo consent when the summary has `hasMemos` and streams to `streamToFile(..., "json")`
  under a chat export's name even after character deletion. Cancelling stops the download and aborts the writer.
- Both the dialog and Storage keep fetched rows but mount one `ROWS_PER_WINDOW` slice. The dialog shows two pages per
  window, patches pins and deletes in place, and skips the post-action reload after more than two pages were fetched.
  Storage refreshes when a dialog it opened closes.
- The panel shows `shortage` and `overCap` warnings and labels active and trashed archived-group chats separately.
  Filtering ("Deleted chats only", `notConnected=1`) and bulk deletion use the server's lineage state.
- Explicit deletes include pins and run in one transaction. For selected captures and lineages the store excludes
  still-referenced hashes from a temporary table before counting freed bytes and deleting pages. Deleting all clears
  references and captures before lineages.

### History file

- `POST export` checks space for the live file and WAL before `copyChatHistoryFile` makes a compact snapshot under
  `save/.tmp`. It drops the optional retention indexes for older servers. `stagedCopyStream` sends the file with
  `Content-Length` and errors on a short read or disconnect. Other exports get 409 `running` until finalization.
- For `POST import[?replace=1&generation=…]` the panel asks before upload when status supplies a nonzero count and
  generation. Otherwise it sends without `replace` and asks on `replaceRequired`. Confirmation names the count and
  cleanup, then sends once with `replace` and that count's generation. Another challenge reports the change.
- The server checks replacement at admission before reading the body and again inside `install`. The route spools under
  `save/.tmp`, validates in a worker, checks for twice the staged file size, then drains the pass via `pass.pause()`.
  The last client and shutdown check directly precedes the synchronous install.
- Before `integrity_check` the validator checks the version and store layout, refusing added table checks and generated
  columns. It accepts any subset of the optional indexes with matching SQL and columns. The destination creates its own
  indexes on open without changing `SCHEMA_VERSION`.
- Capture reuse, reads and imports share `parseHistoryMemoryManifest`. Early v1 manifests may omit `facts`. The parser
  supplies an empty list in memory and keeps the original page hash. `pages`, `events` and `threads` are required. All
  lists must contain only chunk hashes.
- `validateChatHistoryFile` and `openCapture` both refuse a capture whose `fields` name `message`, since its messages
  are its pages. Keep the two checks alike, or an import can install a capture that never opens.
- Installation preserves pins, rotates the generation, clears lineage keys and keeps this server's `lastPass` and
  `overCap`. The next enabled pass examines every chat. Retention applies at the next cleanup.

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
- `writeCount()` starts at zero on open. It advances on capture, page or lineage writes (including repairs, removals and
  imports) and on `noteExternalWrite()` for worker writes or unanswered requests. Pin, orphan and key-only moves do not
  advance it.
- Process memory also holds transfer slots, export and import flags, timer, active pass, logged failures and the loss
  hook's error count. A shortage is logged again only after a check that found space.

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
- [Server backups](server-backups.md#maintenance) pauses the pass before maintenance. The gate and epoch changes stop a
  run and refuse a capture restore. After whole-store replacement the next enabled pass reexamines every chat.
- [Settings](settings-i18n.md#invariants): the Storage page commits each number through its shared normalizer, so the
  field shows what the server keeps; a change to a range or normalizer reaches both.

## Invariants

- Capturing reads the resource store. Explicit restore creates a fresh chat. A SQLite failure during a history write
  rolls back the current transaction. Callers handle `failed` and `unavailable`.
- An unsupported file stays untouched. A resource read failure answers `failed` and never `missing`. On a new file set
  `PRAGMA auto_vacuum = INCREMENTAL` before WAL. Both main and worker connections use `synchronous = FULL`.
- Deletion removes pages only the deleted captures named. Import rejects unreferenced pages. Explicit capture deletes
  clear the key of each touched lineage. Retention clears the key only when the newest capture goes.
- `contentHash` covers `memoryRows`: a run-only memory write that changes it writes a capture, because restoring a chat
  decides its memory receipts from it.
- A refused history file changes nothing: the whole walk precedes any write, and the install is one transaction that
  rolls back when its copied counts or bytes differ from the walk's.
- `track` keeps file transfers alive through finalization before dispose. Check shutdown again after authentication,
  abort on `chatHistoryShutdown` and await worker exit before `cleanupStaging`. Failed removals can be retried by
  `makeStaging` and storage maintenance (`server/src/http/spool.ts`, `retryStagingCleanup`).
- The cleanup never deletes a pinned capture or the newest capture of a lineage whose chat exists, whatever its age or
  the cap: without the second rule a chat untouched past the retention would have no earlier state left when edited. An
  earlier capture ages from its replacement, not its own time, because the pass that captures the edit also cleans up.
- The pass never writes the resource store and nothing it does throws out of its timer: a `failed` or `unavailable`
  outcome is the pass's `error` (an unavailable store stops it), an unexpected error is caught at the run's boundary,
  and each kind is logged once.
- A run stops before its next chat, and makes no orphan mark or cleanup, once the pass closes or is paused, maintenance
  is active, or `store.epoch()` differs from the run's start: a whole maintenance window can begin and end during one
  await.
- A failed settings read stops the remaining work. The first gates captures, the second gates orphan marks and cleanup.
  Falling back to defaults could delete captures a longer retention keeps.
- The routes carry no epoch header, since the history is not part of the store's epoch. History reads answer during
  whole-store maintenance; restore refuses it, and a moved epoch, because it writes a live chat. The admission
  middleware refuses them during shutdown (the history file closes at dispose) and makes every answer `no-store`, a 429
  or 413 included.
- A history store failure never fails or alters the write a capture before a loss precedes: it is caught, counted and
  logged once per server run. The `chatHistoryEnabled` read is on the resource store's connection inside that write and
  is not caught: SQLite can roll the transaction back on a read error, and a caught error would let the write's later
  statements commit on their own.

## Recipes

- Capture another chat field or record kind: extend the store's `examineChat` in `chatHistoryStore.ts` and `openCapture`
  and `restoreCapture` in `chatHistoryCapture.ts` together, keep `contentHash` over everything a restore depends on, and
  raise `SCHEMA_VERSION` if stored rows change meaning. Extend the import's walk in `chatHistoryFile/validate.ts` with
  it.
- Change the history tables: the walk compares an uploaded file's layout with `HISTORY_TABLES_SQL`, so earlier exports
  are refused unless `SCHEMA_VERSION` rises and the walk and `install` take the earlier version too.
- Add a route: register it in `registerChatHistoryRoutes`, add its path to `shared/chatHistory.ts` and its template to
  `ROUTE_TEMPLATES` in `shared/diagnostics.ts`; a POST that reads a body under the routes' cap joins
  `CHAT_HISTORY_POST_PATHS`, and one with a cap of its own needs its own body-limit exemption in `server/src/app.ts`.

## Tests

- `pnpm --silent test:agent server/src/tests/chatHistoryStore.test.ts` exercises a real resource store and history file
  with a fixed clock. `server/src/tests/chatHistoryFixtures.ts` reads captures through `openCapture` and the download
  stream, and checks stored memory flags directly.
- `pnpm --silent test:agent server/src/tests/chatHistoryRetention.test.ts` injects a clock for retention, pins and
  vacuum. `server/src/tests/serverPerfH1.test.ts` checks live-chat inventory reuse and eviction with shared pages.
  `server/src/tests/sqliteSynchronous.test.ts` checks both connections' durability.
- `pnpm --silent test:agent server/src/tests/chatHistoryPass.test.ts` uses fake timers, injected disk checks and held
  yields. Some cases run real workers or a server via `createResourceTestClient` (`chatHistoryPass` options).
- `pnpm --silent test:agent server/src/tests/chatHistoryLoss.test.ts` covers destructive writes on real files.
  `pnpm --silent test:agent server/src/tests/storageGc.test.ts` covers disk admission and `beforeLoss` priority.
- `pnpm --silent test:agent server/src/tests/assetLifecycle.test.ts` checks asset roots with a real history store. See
  [checkpoint tests](server-resources.md#tests) for shared page boundaries.
- `pnpm --silent test:agent server/src/tests/chatHistoryRoutes.test.ts` exercises download, restore, inlay remapping,
  replacement checks, caps, tracking and cleanup via `createResourceTestClient`. A spy can hold the file worker. The
  route tests round-trip a fact on its own and check rollback when a memory write fails.
- `pnpm --silent test:agent server/src/tests/chatHistoryFile.test.ts` checks the export/import round trip, tampered
  files and asset sweeping after import. The suite covers missing and invalid `facts` lists.
- `server/src/tests/normalizeSections.test.ts` checks normalizers, `src/ts/storage/tests/settingWrappers.test.ts` checks
  the size field's commit, and `server/src/tests/upstreamExport.test.ts` checks omission from upstream exports.
- `pnpm --silent test:agent src/ts/checkpoints/chatHistory.test.ts` covers client restore, memo consent, download
  handoff, wait ownership, failures and timeouts. `src/lib/SideBars/SideChatList.test.ts` covers history and trash
  actions. `src/ts/charactersImportChat.test.ts` covers v2 import without folders.
- `pnpm --silent test:agent src/lib/Setting/Pages/Storage/StorageChatHistory.test.ts src/lib/Others/ChatHistoryDialog.test.ts`
  uses `createChatHistoryMock` in `src/ts/checkpoints/tests/chatHistoryMock.ts` to control panel and dialog requests.
- `pnpm --silent test:agent --e2e e2e/chatHistoryAndTrash.spec.ts` recovers a permanently deleted chat from its capture.

## Known Hazards

### Limitations

- Captures include memory pages (even trashed pages), events, threads and facts. Runs, chapters, staged rebuild rows and
  `memory_state` are excluded ([deferred work](../backlog/deferred-work.md#chat-history), `7de7717a5`).
- Text edits, single-message removals, metadata changes, candidate switches, clearing translations and memory clears or
  rebuilds rely on the next pass. Recovery reaches only the last examination, potentially older than one interval during
  a job hold, shortage, outage or maintenance (`467ff0ff4`).
- Whole-store restores and archive imports run without a prior pass. The safety snapshot covers recent writes absent
  from history. A skipped or interrupted timed run waits another interval (`b4ca22906`).
- Restored chats have no chat pin, require binding review and lose memory receipts if the chat held memory rows. See
  [restore](#routes-and-client) for character version pins and skipped memory (`ce885a20f`, `70e25a4fe`).
- A before-loss capture runs synchronously inside the resource write, once per affected chat. First capture reads all
  content. Timed passes can use a worker ([deferred work](../backlog/deferred-work.md#chat-history)).
- Insufficient disk headroom silently skips before-loss captures. Only the last timed capture may remain (`f22b83c39`).
- Restore assembles the chat and memory page by page, then runs one synchronous `applyChanges`. Download streams pages
  but a single oversized row stays indivisible. A slow reader can hold a WAL snapshot until cancellation or expiry
  (`ce885a20f`, `0bdf47b73`).
- First capture stores message and metadata text again and encodes memory rows as JSON strings. Allow room for page text
  and the WAL, which can exceed 64 MiB before reset applies `journal_size_limit`
  ([measurement](../reports/measurements/server/chat-history-2026-11-29.md), `f22b83c39`).
- Protected captures can exceed the page-byte cap. The file shrinks only as incremental vacuum proceeds (`50bc9e42b`).
- "Delete forever" leaves history intact. Copies may remain until cleanup or explicit deletion. Pinning protects against
  cleanup only (`8074d3555`).
- Recreating a deleted chat under the same owner and id continues its lineage, named by its last capture (`4bbe9ac4b`).
- Older captures lack inlays referenced only by memory. A new mapping requires another capture. A swept asset stays gone
  (`d9ecc90ef`).
- Unavailable history prevents captures and asset sweeps until the file is removed or replaced. A capture protects its
  assets while retained (`2a37f7f03`).
- An atomic bulk delete holds the serving thread for the whole selection (`4d5062055`).
- History imports replace all history in one synchronous install. Cost grows with both histories. The SQLite file has no
  backup of its own unless exported ([deferred work](../backlog/deferred-work.md#chat-history), `e86dd230d`).
