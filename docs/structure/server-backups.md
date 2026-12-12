# Server Backups and Imports

## Scope

- Owns the server side of snapshots, restore and its validation and install, version-2 archives, upstream `.bin`
  backups, the module, CharX, and Realm import transfers, the maintenance gate, and their routes.
- The store a restore replaces, the chat tables, and resource kinds belong to [server resources](server-resources.md);
  the backup UI, the client's archive reader, and the upstream codec to [backup-sync-hub](backup-sync-hub.md).
- [Self-host server](self-host-server.md) owns request bodies, limiters, auth, asset storage, and the `save/` map.

## Files

Each route's body, answer, statuses, and caps are the comment above its registration; the modules' rules are their
headers and method comments.

### Snapshots and archives

- `server/src/data/snapshots.ts` (`createSnapshotManager`: the timer, `stageCopy`, `withMaintenance`; `MaintenanceGate`)
  and `server/src/data/archive.ts` (the version-2 archive records).

### Backup and import internals

- `server/src/data/restore` validates a restore's database in a worker and writes its staged store
  ([Validation](#validation)); `server/src/data/upstream` reads and writes RisuAI-compatible `.bin` saves in workers
  (`{import,export}{Runner,Stage,Worker}.ts` here; `risuSave.ts`, the codec, and the converters are
  [backup-sync-hub](backup-sync-hub.md)'s).
- `server/src/data/exportScrub/` (`runner.ts` `runExportScrubWorker`, `worker.ts`) scrubs the version-2 export's
  database copy and selects its assets in a worker ([export and import](#archive-export-and-import)).
- `server/src/http/spool.ts`, `server/src/http/fileImport.ts` (`serveFileImport`, `serveStagedImport`,
  `createImportSlot`), `server/src/http/contentAsset.ts`, and `server/src/http/recordStream.ts` handle archive and card
  file transfer for the routes below.
- For the content-name rule, see `server/src/http/contentAsset.ts` and `restoreValidated` in
  `server/src/routes/backups.ts`. File imports claim the key under the storage lock. The restore install runs under the
  snapshot lock and maintenance gate.

### Backup routes

`server/src/routes/backups.ts` `registerBackupRoutes`: `checkAuth`, authenticated limiter; the epoch applies to the
restore and the import only. `GET /api/backups`; `POST /api/backups/snapshot`, `PATCH`/`DELETE /api/backups/:id`;
`POST /api/backups/:id/restore` ([restore](#snapshots-and-restore); it never reads its body,
[Limitations](#limitations)); `POST /api/backups/export` and `POST /api/backups/import`
([export and import](#archive-export-and-import)). See `registerBackupRoutes` and `DEFAULT_MAX_IMPORT_BYTES` for the raw
upload cap shared with upstream, module and CharX uploads.

### Upstream backup routes

`server/src/routes/backupsUpstream.ts` (`registerUpstreamImportRoutes`, `createUpstreamImportStaging`) and
`server/src/routes/backupsUpstreamExport.ts` (`registerUpstreamExportRoutes`, `createUpstreamExportStaging`):
`checkAuth`, authenticated limiter. `POST /api/backups/import-upstream/prepare` and `/commit` (+ epoch; NDJSON lines in
`shared/upstreamBackup.ts`) and `/cancel`; `POST /api/backups/export-upstream/prepare`
(`shared/upstreamExportReport.ts`) and `/cancel`, `GET /api/backups/export-upstream/download`
([upstream backups](#upstream-backups)).

### File import routes

`server/src/routes/importModule.ts`, `server/src/routes/importCharx.ts`, and `server/src/routes/importRealm.ts`
(`createRealmStaging`; the PNG card plan of `server/src/routes/importPng.ts`): `checkAuth`, authenticated limiter, no
epoch; NDJSON answers in `shared/moduleImport.ts`, `shared/charxImport.ts`, and `shared/realmImport.ts`.
`POST /api/import/module`, `POST /api/import/charx`, and `POST /api/import/realm` with `/commit` and `/cancel` (the
Realm bodies capped at 4 KiB).

## Flows

### Snapshots and restore

- `createSnapshotManager`'s comment has the timer, retention, pins, removal, and disk check.
- Follow `restoreSnapshot` in `server/src/routes/backups.ts` for epoch checks and the queue turn through install. It
  retains the source through cleanup. `snapshots.stageCopy` links it or falls back to a disk-checked copy.
- A write admitted before the gate closes commits without moving the epoch, so the restore's check still passes: the
  write is in the safety snapshot and is replaced by the install, and the tab's next write meets the new epoch (412).

### Archive export and import

- See the version-2 route comments in `server/src/routes/backups.ts` for manifest checks, the restore queue and install.
  Export reserves copy/output capacity in `server/src/http/stagingBudget.ts` until stream cleanup and scrubs the copy
  with `runExportScrubWorker` (disconnect or shutdown terminates and awaits the worker before staging removal): it
  deletes `llmSecrets` and blanks `secrets` credential leaves, keeping readable fields. Server snapshots keep both
  records.
- During a version-2 download, shutdown or disconnect makes `iteratorStream` error the response so the
  [client](backup-sync-hub.md#files) aborts the partial file. Cleanup waits for any pending read, even if the client
  stops pulling without cancelling the stream.
- For a full export, `exportScrub/worker.ts` scans `chats`, `messages`, and any `chatRerollAttempts.payload` rows so
  `manifest.missing` and archived assets cover referenced files.
- Snapshots and v2 archives copy every resource row and chat, so they keep `characterVersions` snapshots and
  `Chat.characterVersionId`. The full export maps each row through `collectAssetReferences`, which reads a snapshot's
  `card` as a character, so a file only a snapshot names is archived.
- The export accepts an optional boolean `partial`. The [client](backup-sync-hub.md#flows) sends `true` for the
  categories in `selectPartialBackupAssets`, including image generation references. Omitting it or sending `false`
  requests a full export. Other values return 400.
- An archive can supply mismatching bytes for a missing content-named asset. `restoreValidated` links the file and
  records the failed verification. Repair of an existing asset requires matching bytes. The importer hashes content
  while copying each named asset and reuses the digest only when the staged file's identity, size, mtime and ctime still
  match at install. Preflight retains at most `MAX_ARCHIVE_RECORDS` verification results through cache eviction until
  the import ends. Install still checks each target's current file identity. Writes and removals invalidate retained
  results.
- Both exports acquire a shared sweep hold under `snapshots.exclusive` before copying the store, narrow it to named
  assets after selection, and release it during finalization. Upstream keeps the hold across prepare, staging and
  download. The [asset mark](assets.md#asset-mark) treats these holds as roots.

### Validation

`server/src/data/restore/stageValidatedSnapshot.ts` `stageValidatedSnapshot` uses `writeValidatedStore` as the staging
entrypoint for the row walk. Restore validates checkpoint rows and stages their pages as it reads them. Upstream export
uses the same walk through `readSnapshotFile`, which only counts checkpoints. Before `integrity_check`, the walk
verifies the header and checks all tables, including skipped ones. It refuses generated columns, table checks and
virtual tables. Partial and expression indexes must match the store's definitions, including the earlier unversioned
memory writer indexes. Plain column indexes can vary. The walk pre-converts legacy character TTS keys with the startup
converter before normalizing any rows, staging the changed characters and credential records and creating missing
credential singletons. The source file stays unchanged. `server/src/data/restore/validateRunner.ts` defines worker and
in-process selection, `restore.runner`, `RISU_RESTORE_HEAP_MB` and how failures are reported.

### Install

`verifyStagedFile` rechecks the worker's report outside maintenance. `replaceAll(stagedFile, report)` in
`server/src/data/resourceStore.ts` documents the install transaction, seq maps and post-commit publication.

The walk does not carry staged memory rebuild rows. `writeValidatedStore` records their count in the staged file's
`meta`, `omittedStagedRebuilds` reads it before maintenance, and the restore, version-2 import and upstream commit
answers report a nonzero count as `omittedStagedRebuilds`.

Snapshots and v2 archives copy the chat trash mark, and `walkChatSnapshot` validates and replays any unfinished
`chatRerollAttempts` journals across snapshot restore, version-2 import, and upstream `.bin` export (applying rollback
variables and interrupted message text before install so restored chats start settled with an empty attempt table).
`assertSnapshotHeader` and `walkChatSnapshot` read version 3's inline metadata or version 4's one `chatMetadata` row per
chat. A missing trash column means all chats are active. `copyStagedChats` remaps metadata by chat seq, restores a
character's most recently trashed chat if all were trashed and restamps remaining trash at one install time. Character
trash marks restart at the restore time too
([character trash store side](server-resources.md#character-trash-store-side)). Chapter rows are checked as their own
optional group and installed by `copyStagedMemory` ([memory tables](structured-memory/store.md#memory-tables)).

### Shutdown during a restore

The shutdown admission in `app.ts` refuses new backup, module, CharX and Realm requests with 503 and `Retry-After`.
`restoreShutdown` cancels a snapshot restore before install. Closing upstream staging aborts prepares and pre-install
commits. `dispose` waits for admitted version-2 imports and for tracked upstream downloads. Follow the route comments
for cancellation checks and staging cleanup.

### Upstream backups

- Follow `createUpstreamImportStaging` and `createUpstreamExportStaging` for token lifetimes and limits.
  `RISU_MAX_UPSTREAM_DB_BYTES` in `importRunner.ts` caps the decoded database.
- Export prepare returns 409 with `UPSTREAM_EXPORT_TOO_MANY_STAGED` as its error text when waiting exports and running
  prepares fill all four slots. If another prepare leaves too little of the shared worker heap budget, the 409 has code
  `UPSTREAM_EXPORT_PREPARATION_BUSY` and asks the user to retry when the other backup finishes preparing.
- Import prepare checks the disk reserve before spooling a declared upload and extracts only assets to add or repair.
  Commit rechecks the targets under maintenance. If a kept file needs replacement, it checks space for the extra copy
  and extracts it from the upload. A 507 at this point can follow publication of earlier assets.
- Import prepare batches writes in a disposable build store with `synchronous=NORMAL` before `stageValidatedSnapshot`
  (`importStage.ts`). For archived groups and their order, see [archived groups](characters-modules.md#archived-groups).
- Import reports changes for review; the commit's recheck, its 412 and `409 changedSinceReview`, and when the import is
  handed back are the comment above the commit route.
- Commit verifies the stage and checks install space while writes stay open. A 507 preflight refusal returns the stage
  to the waiting set with a fresh TTL. The tab cancels any stage left after a definite failed commit.
- Export validates all resource rows and retains only characters and singletons for projection. It skips checkpoint
  tables, so upstream saves hold no named checkpoint history. The report counts them as `checkpoints` under `excluded`.
  The flat save uses the eligible chats' memory projections and reports the count of omitted pages and threads. A failed
  memory walk leaves the rest exportable ([projection](structured-memory/projection.md#the-hypav3-projection)).
- The projection of the saved database, including the omitted settings, trash filtering and `lastInteraction`, is
  [Upstream database export](backup-sync-hub.md#upstream-database-export)'s (`exportDatabase.ts`).

### File imports

`serveFileImport` spools module, CharX and Realm input and prepares the plan before NDJSON starts. The CharX upload
decodes entries as it publishes assets, so a later failure can leave files for the [asset mark](assets.md#asset-mark).
The same scan finds assets left unreferenced by a failed archive install. Realm prepares its card before publishing any
assets. File imports publish assets under storage admission, and the tab writes the records separately. Follow
`registerCharxImportRoutes` and `charxLines` for the distinct upload and decoded-asset disk checks.

Follow `registerModuleImportRoutes` for the final asset claims. They renew the leases before the tab writes the module
record. The tab requests `x-risu-module-result: asset-keys` and applies the returned keys in record order after checking
the full asset count. The server still returns the whole filled module by default, and the tab accepts that answer from
older servers.

### Maintenance

`withMaintenance` takes the snapshot lock, runs `onMaintenance` listeners while writes are open, then closes the
resource and storage mutation gate and waits for admitted writes. Before the gate closes, the listeners pause or end the
work that writes, among it OOC answers, translations, memory tasks, LLM requests, transforms, the chat history pass and
generation jobs. Find them as the `snapshots.onMaintenance` calls in `server/src/app.ts`, and for the jobs in
`createGenerationJobs` (`server/src/jobs/generationJobs.ts`). Restore and backup installs use maintenance. The asset
sweep uses `exclusive` without closing the gate.

The [data health repair](self-host-server.md#data-health) takes its labeled, unpinned safety snapshot through
`snapshots.snapshotNow` and runs outside maintenance, so that snapshot rotates like a manual one.

## State

- Under `save/`, `backups/` holds single-file `resources-*.sqlite` snapshots and their `pins.json`. See
  `createSnapshotManager` for retention. `scheduler.json` there holds the periodic tick's baseline (the epoch and
  `durableWriteCount`), so writes made before a restart still get a periodic snapshot. Asset bytes stay in `assets/`,
  and the [asset ledger](assets.md#asset-mark) indexes each snapshot's references.
- Not in a snapshot, a version-2 archive, or an upstream export, and left as they are by a restore and an archive
  import: the side databases under `save/data/`, the [chat history](chat-history.md#state) file among them. A restore
  gives every chat a new key, so the next chat history pass examines every chat; what changed after its last pass is in
  the restore's safety snapshot only. The history travels as a [file of its own](chat-history.md#history-file).
- Process memory: the snapshot lock, the maintenance gate, the restore queue, the backup import slot (the version-2
  import and the upstream prepare and commit), the import slot the module, CharX, and Realm imports share, the staged
  Realm imports (`realmStaging`), and the prepared upstream imports (`upstreamStaging`) and exports
  (`upstreamExportStaging`).

## Coupling

- [Server resources](server-resources.md#store-tables) owns the store tables a restore installs and
  [epoch handling](server-resources.md#epoch-and-response-rules).
- [Self-host server](self-host-server.md): [Request bodies](self-host-server.md#request-bodies), the
  [asset mark](assets.md#asset-mark), and its [Invariants](self-host-server.md#invariants) for file publication.
- [Server generation](server-generation.md#process-memory): jobs and memory tasks stop for maintenance, as do
  [display transforms](cbs-rendering/transforms.md#caches).
- [backup-sync-hub](backup-sync-hub.md) holds the client side.
- [Chat history](chat-history.md#coupling): the maintenance gate and the epoch stop its pass; its routes are outside the
  gate. Adding its file to the version-2 archive would make a backup unreadable by an earlier build, whose importer
  rejects a record name it does not know.

## Invariants

- Restore and backup import install under maintenance. Ordinary resource reads stay admitted. In `restoreValidated`, the
  safety snapshot and asset publication precede the atomic resource replacement, so later failure can leave published
  assets. Keep the commit boundary in `replaceAll`: the epoch event and token invalidation follow a successful SQL
  commit.
- A restore installs only a staged file this process wrote: exclusive, closed before it is reported, owned by its route
  until the install, and verified against the report. No row is checked on the serving thread for a restore, and
  `replaceAll` parses none; every check lives in the one walk (`walkSnapshotFile`), whatever its sink.

## Recipes

- Change the archive format: `server/src/data/archive.ts`, `planImport` and the export in `routes/backups.ts`,
  `BackupArchiveManifest`, and the client reader in `src/ts/drive/backuplocal.ts`; bump the manifest version.
- Add a table a restore carries: put its DDL in a schema string `writeValidatedStore` shares with live open, its checks
  in the walk (`walkSnapshotFile`), its row in the sinks (the staged writer's, and `readSnapshotFile`'s when upstream
  export uses it), and its copy in the install (`copyStagedChats`, `copyStagedMemory`, `copyStagedCheckpoints`, or
  `replaceAll`), through a seq map when it references a seq.

## Tests

[Shell tests](self-host-server.md#tests) describe the in-process fixture. Run worker and other timed checks through the
[slow-test table](test-harness.md#slow-test-table).

- `restore.runner` replaces what stages a restore, and `upstreamImport.runner` runs an upstream prepare in process.
- `server/src/tests/stagedRestore.ts` provides `readSnapshot` for inspecting all resource kinds with the export reader
  and `stageSnapshot` for full restore validation, including checkpoint contents.
- `backups.snapshots.test.ts` covers snapshot controls, restore and maintenance. `backups.chats.test.ts` covers chat,
  checkpoint and memory round trips. Both share the server setup in `server/src/tests/backupsHarness.ts`.
- In `backups.test.ts`, export admission is `snapshots.exclusive`; staged-directory visibility alone does not prove it
  has entered the queue.
- Snapshots, archives, and imports:
  `pnpm --silent test:agent server/src/tests/backups*.test.ts server/src/tests/{snapshots,restoreStage,importModule,importCharx,importRealm}.test.ts server/src/tests/upstream`.
- Worker coverage for `restoreWorker.test.ts`, `upstreamImportWorker.test.ts` and `upstreamExportWorker.test.ts` is
  entirely slow. The slow-test table also lists the native archive and CharX cap cases and the upstream conversion
  volume case.
- Not tested: `upstream/importRunner.ts` `runUpstreamImportWorker` rejecting a clean worker exit without a result.
  `routes/backupsUpstream.ts` `registerUpstreamImportRoutes` committing while a generation job runs and observing that
  job end through maintenance is also untested; the route tests observe a maintenance listener only.

## Known Hazards

### Limitations

- `planPngFile` in `server/src/routes/importPng.ts` reads one key prefix per `tEXt` chunk to plan a Realm PNG import.
  Decision: Large Asset Import and Export, kept limits, [archive](../archived-plan/README.md).
- The authenticated snapshot restore runs without reading the body. An over-cap chunked body is discarded by the adapter
  ([Request bodies](self-host-server.md#request-bodies)). Decision: Server Byte Budgets D1, archive.
- A snapshot, restore, or import step whose file I/O never returns holds what queues behind it, with no deadline: later
  snapshot create, pin, edit, and remove (one `exclusive` chain), every resource write (503 `Maintenance in progress`
  while a restore drains or installs), an archive validation behind a restore, and imports of the same slot (409
  `Another import is running` until staging cleanup settles). Decision: owner, 2026-11-24 (reproduction round), as for
  the [stalled disk](self-host-server.md#limitations).
- Every listed snapshot is an [asset mark](assets.md#asset-mark) root, so its assets stay until it rotates away or is
  deleted. Decision: Asset Lifecycle D3, archive.
- A restore keeps four things on the serving thread: the install's SQL copy, one synchronous transaction that blocks
  every request for its length, reads included (and leaves a WAL about the size of the database for the checkpoint after
  it); the safety snapshot's `backupTo`; the asset links; and the staged database re-hash, whose chunks yield. The
  install's time grows with the store and the longest chat
  ([measured](../reports/measurements/server/server-measurements-2026-11-01.md)). Decision: Server Byte Budgets D5,
  archive.
- See `validateRunner.ts`, `importRunner.ts` and `exportRunner.ts` for the scope of the restore and upstream worker heap
  limits. One row far larger than the limit can abort the whole process
  ([observed](../reports/measurements/server/server-measurements-2026-11-01.md)): the store and epoch stay as they were,
  and the next start empties staging. A native archive upload can exceed the ordinary JSON body cap. Decision: a ceiling
  against a runaway file, not process isolation (`server/src/data/restore/validateRunner.ts` header; V8-only scope,
  Server Byte Budgets D5, archive).
- Upstream import and export use only default kinds. Decision: `data/upstream/importStage.ts` and `exportStage.ts`
  headers.
- Upstream export holds its records and projected database in memory and streams the encoded save to its staging file
  (`writeUpstreamDatabase`). An asset of 4 GiB or more cannot fit an archive record (`server/src/data/archive.ts`) and
  is reported as missing. Decision: Upstream .bin Compatibility S7, archive.
- A version-2 export (`server/src/routes/backups.ts`) opens a custom-key asset while it streams without
  `claimAssetKey`'s lock, so a custom-key write (`server/src/routes/storage.ts`) during the export can pair the
  archive's database copy with later bytes; content-hash keys cannot change. Decision: Found Issues Clearance Q5 (owner,
  2026-11-09): custom keys are mutable by contract, and holding the lock across a stream would block the writer.
- `POST /api/backups/export` streams its archive uncompressed; only the chat history download negotiates compression. At
  zstd level 1 a transcript-heavy native archive would shrink by about 80%, a media-heavy one by about 6%
  ([transport audit](../reports/audits/codebase/transport-traffic-audit-2026-12-09.md)). Decision: owner, 2026-12-09,
  transport-traffic audit.

### Gotchas

- Snapshot validation repairs stored `memos` instead of refusing the restore: `walkChatSnapshot` passes `recoverMemos`,
  so `normalizeLegacyChatMemos` keeps each valid card and drops malformed ones, or the whole value when it is not an
  object or is a non-empty object with no valid card. Live writes still refuse malformed memos
  ([live-write validation](server-resources.md#chat-writes-and-checkpoints)).
- Large uploads share the Node server request timeout in `server/src/main.ts` (`REQUEST_TIMEOUT_MS`).
