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
  (`{import,export}{Runner,Stage}.ts` here; `risuSave.ts`, the codec, and the converters are
  [backup-sync-hub](backup-sync-hub.md)'s).
- `server/src/http/spool.ts`, `server/src/http/fileImport.ts` (`serveFileImport`, `serveStagedImport`,
  `createImportSlot`), `server/src/http/contentAsset.ts`, and `server/src/http/recordStream.ts` handle archive and card
  file transfer for the routes below.
- An existing content-named asset (`assets/<sha256 hex>.<ext>`) is kept only when it holds its bytes
  (`holdsVerifiedAsset`): the file imports replace a damaged one by rename, and `restoreValidated` (`routes/backups.ts`)
  when the archive's copy hashes to the name. A restore never overwrites other existing names.

### Backup routes

`server/src/routes/backups.ts` `registerBackupRoutes`: `checkAuth`, authenticated limiter; the epoch applies to the
restore and the import only. `GET /api/backups`; `POST /api/backups/snapshot`, `PATCH`/`DELETE /api/backups/:id`;
`POST /api/backups/:id/restore` ([restore](#snapshots-and-restore); it never reads its body,
[Limitations](self-host-server.md#limitations)); `POST /api/backups/export` and `POST /api/backups/import`
([export and import](#archive-export-and-import)). The import's raw body has no 100 MiB limit: `RISU_MAX_IMPORT_BYTES`
(`DEFAULT_MAX_IMPORT_BYTES`, 16 GiB) caps it and the upstream, module, and CharX uploads.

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
- A restore checks the epoch, then in a `createRestoreQueue` turn (`routes/backups.ts`) retains the snapshot
  (`snapshots.retain`), checks disk (507), links it (`snapshots.stageCopy`), [validates](#validation) it outside
  maintenance, then under `withMaintenance` checks the epoch, takes a safety snapshot, and [installs](#install). A
  client that leaves does not cancel it.
- A write admitted before the gate closes commits without moving the epoch, so the restore's check still passes: the
  write is in the safety snapshot and is replaced by the install, and the tab's next write meets the new epoch (412).

### Archive export and import

The version-2 export and import contracts are the comments above their routes in `routes/backups.ts`: a
`data/exportScrub/` worker removes `llmSecrets` from the export's copy; the import checks the whole archive's records
against its manifest (`planImport`), validates its database in a restore queue turn, then installs under maintenance by
the [content-name rule](#backup-and-import-internals). Asset bytes are not part of the archive check: a content-named
asset that is added, not repaired, is linked even when it does not hash to its name, and `restoreValidated` records the
mismatch (`assetVerification.recordVerification`).

### Validation

`server/src/data/restore/stageValidatedSnapshot.ts` `stageValidatedSnapshot` runs every check in one walk
(`walkSnapshotFile`), whose sink is the raw validated-row writer (`writeValidatedStore`: what stays as stored, what is
compacted, what is left out) or, for the upstream export, `readSnapshotFile`.
`server/src/data/restore/validateRunner.ts` runs it in one `worker_threads` thread per restore under
`RISU_RESTORE_HEAP_MB` (default 2048); its header has the in-process cases, `restore.runner`, and how each failure
answers.

### Install

`verifyStagedFile` re-checks the worker's report on the serving thread, then `replaceAll(stagedFile, report)` copies the
staged rows into the live store in one `BEGIN IMMEDIATE` transaction; the order, the seq maps, and what changes only
after the commit are its comment.

Snapshots and v2 archives carry the mark. `assertSnapshotHeader` accepts both layouts at this schema version.
`walkChatSnapshot` reads older rows as active. Staging uses the current layout. `copyStagedChats` restores a character's
most recently trashed chat if all were trashed and restamps remaining trash at one install time.

### Shutdown during a restore

Shutdown aborts a restore before its install (`restoreShutdown` in `app.ts`; `restoreSignal`'s comment in
`routes/backups.ts` has where it is checked), answering 503 with its staging removed. An upstream commit stops the same
way (`staging.signal`). A version-2 import admitted before shutdown finishes, and `dispose` waits for it.

### Upstream backups

- Upstream `.bin` import and export use prepare/commit or prepare/download flows. Conversion runs in a worker with a
  heap cap; staged work expires after ten minutes. `RISU_MAX_UPSTREAM_DB_BYTES` caps the decoded database.
- Import prepare checks the disk reserve before spooling declared uploads and before worker extraction of indexed assets
  (507 on shortage); commit rechecks installation space.
- Import prepare's worker uses `stageValidatedSnapshot` on its build store and default kinds (`importStage.ts`).
- Import reports changes for review; the commit's recheck, its 412 and `409 changedSinceReview`, and when the import is
  handed back are the comment above the commit route.
- Export reads the snapshot without checkpoint tables, so upstream saves hold no named checkpoint history. The flat save
  uses the eligible chats' memory projections and reports the count of omitted pages and threads. A failed memory walk
  leaves the rest exportable ([projection](structured-memory/projection.md#the-hypav3-projection)).
- `exportDatabase.ts` omits `chatTrashDays` and filters trash before deriving `chatPage`.

### File imports

`.risum`, CharX, and Realm validate before asset publication. Module/CharX uploads spool to disk and report failures
after NDJSON starts as terminal errors; Realm stages contents before asset commit and shares their import slot. CharX,
including Realm's reader, checks the disk reserve before each decoded asset; shortages end with `Disk is full`,
retaining published assets for sweep. CharX admits declared uploads before spooling (507 `Disk is full` on shortage).

### Maintenance

Maintenance closes new resource and storage mutations and waits for admitted writes. Restore and backup imports use the
maintenance gate; the asset sweep uses only `exclusive`. Jobs, transforms, and memory tasks stop for it
([job state](server-generation.md#process-memory)).

## State

- Process memory: the snapshot lock, the maintenance gate, the restore queue, the backup import slot (the version-2
  import and the upstream prepare and commit), the import slot the module, CharX, and Realm imports share, the staged
  Realm imports (`realmStaging`), and the prepared upstream imports (`upstreamStaging`) and exports
  (`upstreamExportStaging`).

## Coupling

- [Server resources](server-resources.md): the store a restore installs into (`replaceAll`), its epoch, and the tables a
  snapshot carries.
- [Self-host server](self-host-server.md): [Request bodies](self-host-server.md#request-bodies), the
  [asset mark](self-host-server.md#asset-mark), and its [Invariants](self-host-server.md#invariants) for file
  publication.
- [Server generation](server-generation.md#process-memory): jobs, transforms, and memory tasks stop for maintenance.
- [backup-sync-hub](backup-sync-hub.md) holds the client side.

## Invariants

- Restore and import install under maintenance, after a safety snapshot, with ordinary resource reads open during
  maintenance. The store replaces its resource state atomically, in one transaction: a rollback leaves rows, epoch,
  write count, memos, and the feed as they were, and a commit makes every earlier token stale and publishes one `epoch`
  event.
- Imports and restores follow the [content-name rule](#backup-and-import-internals).
- A restore installs only a staged file this process wrote: exclusive, closed before it is reported, owned by its route
  until the install, and verified against the report. No row is checked on the serving thread for a restore, and
  `replaceAll` parses none; every check lives in the one walk (`walkSnapshotFile`), whatever its sink.

## Recipes

- Change the archive format: `server/src/data/archive.ts`, `planImport` and the export in `routes/backups.ts`,
  `BackupArchiveManifest`, and the client reader in `src/ts/drive/backuplocal.ts`; bump the manifest version.
- Add a table a restore carries: its DDL in one of the schema strings a staged store shares with the live store
  (`STORE_TABLES_SQL`, `CHAT_OPEN_SCHEMA_SQL`, `CHECKPOINT_SCHEMA_SQL`), its checks in the walk (`walkSnapshotFile`),
  its row in the sinks (the staged writer's, and `readSnapshotFile`'s when a reader uses it), and its copy in the
  install (`copyStagedChats`, `copyStagedMemory`, `copyStagedCheckpoints`, or `replaceAll`), through a seq map when it
  references a seq.

## Tests

[Shell tests](self-host-server.md#tests) describe the in-process fixture. Run worker and other timed checks through the
[slow-test table](test-harness.md#slow-test-table).

- `restore.runner` replaces what stages a restore, and `upstreamImport.runner` runs an upstream prepare in process.
- In `backups.test.ts`, export admission is `snapshots.exclusive`; staged-directory visibility alone does not prove it
  has entered the queue.
- Snapshots, archives, and imports:
  `pnpm --silent test:agent server/src/tests/{snapshots,backups,importModule,importCharx,importRealm}.test.ts server/src/tests/upstream`.
- Not tested: `upstream/importRunner.ts` `runUpstreamImportWorker` rejecting a clean worker exit without a result.
  `routes/backupsUpstream.ts` `registerUpstreamImportRoutes` committing while a generation job runs and observing that
  job end through maintenance is also untested; the route tests observe a maintenance listener only.

## Known Hazards

### Limitations

- A snapshot, restore, or import step whose file I/O never returns holds what queues behind it, with no deadline: later
  snapshot create, pin, edit, and remove (one `exclusive` chain), every resource write (503 `Maintenance in progress`
  while a restore drains or installs), an archive validation behind a restore, and imports of the same slot (409
  `Another import is running` until staging cleanup settles). Decision: owner, 2026-11-24 (reproduction round), as for
  the [stalled disk](self-host-server.md#limitations).
- Every listed snapshot is an [asset mark](self-host-server.md#asset-mark) root, so its assets stay until it rotates
  away or is deleted. Decision: Asset Lifecycle D3, archive.
- A restore keeps four things on the serving thread: the install's SQL copy, one synchronous transaction that blocks
  every request for its length, reads included (and leaves a WAL about the size of the database for the checkpoint after
  it); the safety snapshot's `backupTo`; the asset links; and the re-hash, whose chunks yield. The install's time grows
  with the store and the longest chat ([measured](../reports/measurements/server/server-measurements-2026-11-01.md)).
  Decision: Server Byte Budgets D5, archive.
- The restore worker's and the upstream workers' heap limits (`RISU_RESTORE_HEAP_MB`, `RISU_UPSTREAM_IMPORT_HEAP_MB`,
  `RISU_UPSTREAM_EXPORT_HEAP_MB`) bound the V8 heap only, not Buffers or SQLite memory, and an inherited
  `--max-old-space-size` overrides them.
- One row far larger than that limit can abort the whole process instead of ending the worker
  ([observed](../reports/measurements/server/server-measurements-2026-11-01.md)): the store and epoch stay as they were,
  and the next start empties the staging. At the default 2048 no row the 100 MiB request cap admits reaches it; a much
  lower limit can. Decision: a ceiling against a runaway file, not process isolation
  (`server/src/data/restore/validateRunner.ts` header; V8-only scope, Server Byte Budgets D5, archive).
- Validation reads as it checks and stops at the first refusal in reading order (a refused row is reported before a
  later unreadable one); a walk never holds a whole table (`walkSnapshotFile`).
- The upstream import stages on the default kinds, as the export reads with them, so a store with custom kinds is
  supported by neither. Decision: `data/upstream/importStage.ts` and `exportStage.ts` headers.
- Upstream export holds its records, projected database, and encoded save in memory; staged exports are capped at four
  (`shared/upstreamExportReport.ts`). An asset of 4 GiB or more cannot fit an archive record
  (`server/src/data/archive.ts`) and is reported as missing. Decision: Upstream .bin Compatibility S7, archive.
- A version-2 export (`server/src/routes/backups.ts`) opens a custom-key asset while it streams without
  `claimAssetKey`'s lock, so a custom-key write (`server/src/routes/storage.ts`) during the export can pair the
  archive's database copy with later bytes; content-hash keys cannot change. Decision: Found Issues Clearance Q5 (owner,
  2026-11-09): custom keys are mutable by contract, and holding the lock across a stream would block the writer.

### Gotchas

- A snapshot is refused whole when one memory event row holds a `sources` element that is not an object
  (`checkMemoryRow`), as it is for a chat whose stored `memos` is malformed (`walkChatSnapshot`). A store that already
  holds such a row produces snapshots that do not restore until the row is repaired, and a chat checkpoint holding it
  does not load.
- Large backup, module, CharX, and upstream backup uploads share Node's four-hour whole-request timeout.
