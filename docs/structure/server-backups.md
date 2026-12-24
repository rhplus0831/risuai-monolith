# Server Backups and Imports

## Scope

- Server snapshots, restore, native version-2 archives, upstream `.bin` transfers, module, CharX and Realm imports, and
  the maintenance gate.
- Follow [server resources](server-resources.md) for live tables and resource kinds,
  [backup-sync-hub](backup-sync-hub.md) for the UI, archive reader and upstream conversion,
  [self-host server](self-host-server.md) for auth, request limits and the `save/` map, and
  [chat history](chat-history.md) for individual captures and the separate history file.

## Files

See each route's registration comment for request bodies, replies, limits and refusal codes.

### Snapshots and archives

- `server/src/data/snapshots.ts` defines `createSnapshotManager`, `stageCopy`, `withMaintenance` and `MaintenanceGate`.
- `server/src/data/archive.ts` defines the version-2 record framing, `indexArchive` and `copyRecordToFile`.
- `server/src/app.ts` wires the routes, shared import slots, restore runner, maintenance listeners and shutdown signals.

### Backup and import internals

- `server/src/data/restore/` validates and stages a restore ([validation](#validation)). `server/src/data/upstream/`
  runs RisuAI-compatible `.bin` transfers (`{import,export}{Runner,Stage,Worker}.ts`). The codec `risuSave.ts` and
  converters belong to [backup-sync-hub](backup-sync-hub.md).
- `server/src/data/exportScrub/` (`runner.ts`, `worker.ts`) provides `runExportScrubWorker` for credential removal and
  [asset selection](#archive-export-and-import).
- `server/src/http/spool.ts` and `server/src/http/fileImport.ts` manage staging and admission (`serveFileImport`,
  `serveStagedImport`, `createImportSlot`). `server/src/http/recordStream.ts` streams file records.
- `server/src/http/contentAsset.ts` handles content-named assets under the storage lock for file imports.
  `restoreValidated` in `server/src/routes/backups.ts` publishes under the snapshot lock and maintenance gate.

### Backup routes

`registerBackupRoutes` in `server/src/routes/backups.ts` mounts routes under `/api/backups` with `checkAuth` and the
authenticated limiter. Only restore and import require the current resource epoch.

- `GET /api/backups` lists snapshots. `POST /api/backups/snapshot` creates one. `PATCH` and `DELETE /api/backups/:id`
  edit metadata and remove a snapshot. `POST /api/backups/:id/restore` ignores its body
  ([restore](#snapshots-and-restore), [limitation](#limitations)).
- `POST /api/backups/export` and `POST /api/backups/import` transfer a [native archive](#archive-export-and-import).
  `DEFAULT_MAX_IMPORT_BYTES` (overridden by `RISU_MAX_IMPORT_BYTES`) also caps upstream, module, CharX and
  [history](chat-history.md#history-file) uploads.

### Upstream backup routes

Both use `checkAuth` and the authenticated limiter.

- `server/src/routes/backupsUpstream.ts` (`registerUpstreamImportRoutes`, `createUpstreamImportStaging`) serves
  `POST /api/backups/import-upstream/prepare` (NDJSON in `shared/upstreamBackup.ts`), `/commit` and `/cancel`. Prepare
  and commit require the current epoch.
- `server/src/routes/backupsUpstreamExport.ts` (`registerUpstreamExportRoutes`, `createUpstreamExportStaging`) serves
  `POST /api/backups/export-upstream/prepare` (`shared/upstreamExportReport.ts`), `POST` to `/cancel` and
  `GET /api/backups/export-upstream/download`. See [upstream backups](#upstream-backups).

### File import routes

`server/src/routes/importModule.ts`, `server/src/routes/importCharx.ts` and `server/src/routes/importRealm.ts` use
`checkAuth` and the authenticated limiter without an epoch. Their NDJSON contracts live in `shared/moduleImport.ts`,
`shared/charxImport.ts` and `shared/realmImport.ts`. See `POST /api/import/module`, `POST /api/import/charx` and
`POST /api/import/realm`. Realm also has `/commit` and `/cancel`. Its request bodies are capped at 4 KiB.
`createRealmStaging` keeps the staged files. `server/src/routes/importPng.ts` plans Realm PNG cards.

## Flows

### Snapshots and restore

- `createSnapshotManager` owns scheduling, rotation, pins, removal and disk checks. See [state](#state) for the
  persistent timer baseline.
- `restoreSnapshot` in `server/src/routes/backups.ts` rechecks the epoch at its turn in `createRestoreQueue`. A snapshot
  restore holds its turn through install and cleanup. Native archive imports use the same queue just for database
  validation, releasing it before maintenance.
- Restore retains the source through cleanup. `snapshots.stageCopy` links it or makes a disk-checked copy. Validation
  runs while writes are open. The safety snapshot includes writes committed before the gate closes. Installation
  replaces them and the tab's next old-epoch write gets 412.

### Archive export and import

- A native archive starts with `manifest.json` followed by `resources.sqlite` and asset records. The import's
  `planImport` checks the first record against `MAX_MANIFEST_BYTES`, the version, unique record names and exact
  agreement between listed and stored assets. See `server/src/data/archive.ts` for record limits.
- Native export reserves copy and output space in the [shared staging pool](self-host-server.md#staging-capacity)
  (`server/src/http/stagingBudget.ts`) through stream cleanup. `runExportScrubWorker` deletes `llmSecrets`, blanks
  credential leaves of `secrets`, retains readable fields, and rewrites the copy with `VACUUM INTO`. Server snapshots
  keep both records. Both formats retain `characterVersions` snapshots and `Chat.characterVersionId`.
- Omitted or false `partial` exports all stored asset keys plus references found by `exportScrub/worker.ts`.
  `collectAssetReferences` includes snapshot `card` fields. The worker also scans `chatMetadata.meta`, `messages.data`
  and any `chatRerollAttempts.payload`, and decodes JSON inside strings at most twice (`decodeNestedAssetJson`).
  Unavailable files go in `manifest.missing`.
- With `partial: true` the [client](backup-sync-hub.md#flows) requests the categories in `selectPartialBackupAssets`
  (`shared/backups.ts`), including image generation references. The database copy stays complete.
- A non-boolean `partial` or more than 100,000 partial keys (`MAX_PARTIAL_ASSETS`) returns 400. The partial cap runs
  before the general 413 check at `MAX_ARCHIVE_RECORDS - 2` keys, reserving two records for the manifest and database.
  Either mode returns 413 for a database that is larger than `MAX_ARCHIVE_RECORD_BYTES` or exhausts the scrub worker's
  heap (`HEAP_MB` in `exportScrub/runner.ts`).
- A disconnect or shutdown stops the scrub worker and awaits its exit. During a native download `iteratorStream` errors
  the response so the client aborts the partial file. Finalization waits for pending reads even when the client stops
  pulling without cancelling.
- An archive can supply mismatching bytes for a missing content-named asset. `restoreValidated` links the file and
  records the failed verification. Repair of an existing asset requires matching bytes. The importer hashes content
  while copying each named asset and reuses the digest only when the staged file's identity, size, mtime and ctime still
  match at install. Preflight retains at most `MAX_ARCHIVE_RECORDS` verification results through cache eviction until
  the import ends. Install still checks each target's current file identity. Writes and removals invalidate retained
  results.
- Native and upstream exports acquire a shared sweep hold under `snapshots.exclusive` before copying the store, narrow
  it to named assets after selection, and release it during finalization. Upstream keeps the hold across prepare,
  staging and download. The [asset mark](assets.md#asset-mark) treats these holds as roots.

### Validation

- `server/src/data/restore/stageValidatedSnapshot.ts` calls `writeValidatedStore` from `stageValidatedSnapshot`. In
  `server/src/app.ts` the default resource kinds use a worker, custom `resourceKinds` run in process, and
  `restore.runner` overrides either. See `server/src/data/restore/validateRunner.ts` for `RISU_RESTORE_HEAP_MB` and
  error handling.
- `walkSnapshotFile` checks the header and all tables, even skipped ones, before `integrity_check`. It refuses generated
  columns, table checks and virtual tables. Partial and expression indexes must match the store's definitions, including
  earlier unversioned memory writer indexes. Plain column indexes can vary.
- The walk converts legacy character TTS keys and a SupaMemory prompt before normalization. It stages converted records
  and any missing credential or preset singletons without changing the source. Restore validates checkpoint rows and
  stages their pages. [Upstream export](#upstream-backups) uses the same walk through `readSnapshotFile` with a
  count-only checkpoint sink.

### Install

`verifyStagedFile` rechecks the worker's report outside maintenance. `replaceAll(stagedFile, report)` in
`server/src/data/resourceStore.ts` documents the install transaction, seq maps and post-commit publication. Settings
come from the restored store, except that the limits the server deletes data by (`DELETION_LIMITS`) keep the value in
force where it is longer, on every restore and import path.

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
([character trash store side](server-resources.md#character-trash-store-side)). Facts and chapters have separate
optional tables. `copyStagedMemory` installs both through the chat sequence map
([memory tables](structured-memory/store.md#memory-tables)).

### Shutdown during a restore

The shutdown admission in `app.ts` refuses new backup, module, CharX and Realm requests with 503 and `Retry-After`.
`restoreShutdown` cancels a snapshot restore before install. Closing upstream staging aborts prepares and pre-install
commits. `dispose` waits for admitted version-2 imports and for tracked upstream downloads. Follow the route comments
for cancellation checks and staging cleanup.

### Upstream backups

- `createUpstreamImportStaging` and `createUpstreamExportStaging` own token lifetimes. A waiting stage holds its files
  outside the import slot. Expiry or cancellation removes a waiting stage. Commit or download takes ownership of the
  files.
- Import prepare checks disk reserve for a declared upload, then plans the archive and extracts only assets to add or
  repair. `RISU_MAX_UPSTREAM_DB_BYTES` overrides the decoded database cap in `importRunner.ts`. `importStage.ts` batches
  writes in a disposable store with `synchronous=NORMAL` before `stageValidatedSnapshot`. See
  [archived groups](characters-modules.md#archived-groups) for group records and order.
- Import commit uses `staleCommit` to check the tab and prepared epochs (412) and compare writes since review with
  `acceptWrites` (409 `changedSinceReview`). It checks at admission, then after verifying the stage and disk space,
  immediately before queuing maintenance. Under the lock it checks the epoch again. The safety snapshot covers
  intervening writes, including job aborts.
- Commit rechecks asset targets under maintenance. A kept file that now needs replacement requires a fresh space check
  and extraction. A 507 can follow publication of earlier assets. A 507 or a 409/412 on the pre-maintenance recheck
  returns the taken stage with a fresh TTL while staging stays open. See the [client](backup-sync-hub.md#flows) for
  confirmation, retry and cancellation.
- Export prepare has two 409 responses. When waiting exports and running prepares fill all four slots, `error` is
  `UPSTREAM_EXPORT_TOO_MANY_STAGED`. When concurrent prepares would exceed the worker heap budget, `code` is
  `UPSTREAM_EXPORT_PREPARATION_BUSY` and `error` asks the user to retry. The client reads only `error` from the body
  (`exportRefusal` in `src/ts/drive/upstreamBackupClient.ts`).
- `readSnapshotFile` validates resource rows before retaining only characters and singletons. It counts checkpoints as
  `checkpoints` under `excluded`. The flat save uses eligible chats' memory projections and reports omitted page and
  thread counts. A failed memory walk leaves the rest exportable
  ([projection](structured-memory/projection.md#the-upstream-export)).
- `exportStage.ts` drops the in-memory snapshot after projection and streams the encoded save to staging. Download sends
  assets by basename before `database.risudat`. Follow
  [upstream database export](backup-sync-hub.md#upstream-database-export) for omitted settings and trash filtering.
- `upstreamCharacters` in `server/src/data/upstream/exportDatabase.ts` raises a numeric `lastInteraction` to the newest
  exported chat's `lastDate` if later, keeping active characters out of upstream cold storage. An absent field stays
  absent.

### File imports

- `serveFileImport` spools module, CharX and Realm input and checks the plan before NDJSON starts. File imports publish
  assets under storage admission. The tab writes the records separately. A failure after publication can leave files for
  the [asset mark](assets.md#asset-mark).
- The module, CharX and Realm routes call `ensureFreeSpace` for a declared length before spooling and answer 507
  `Disk is full` with nothing published. Realm uses its download's `content-length`, and only when the answer has no
  content encoding. A missing or invalid length skips the check, and spooling itself has none.
- `charxLines`, the module route's lines and `pngLines` (its trimmed image included) check space again before each write
  through `createImportDiskGuard` in `importCharx.ts`, which charges decoded bytes in whole disk blocks between probes.
  The answer is already streaming, so a shortage there ends it with a `Disk is full` error line instead of a 507. Assets
  published earlier stay, and a Realm commit has consumed its staged file.
- Realm prepare returns a JSON card directly. For CharX or PNG it returns a token before publishing assets.
  `serveStagedImport` takes the file for commit only after slot and maintenance checks.
- `registerModuleImportRoutes` renews asset leases before sending the result. With `x-risu-module-result: asset-keys`
  the reply gives `assetCount` for the full list and `assetKeys` just for supplied records. `copyStoredKeys` in
  `src/ts/process/modules.ts` verifies the count and patches keys in order, keeping metadata-only entries. Older servers
  and requests without the header use the whole module.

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
- Snapshots and archives exclude the side databases under `save/data/`. Restore leaves
  [chat history](chat-history.md#state) intact. A new epoch changes every chat's examination key for the next enabled
  pass. The safety snapshot covers recent writes absent from history. History travels as a
  [file of its own](chat-history.md#history-file).
- On maintenance exit, `server/src/app.ts` synchronizes epoch-bound state. A changed epoch invalidates the
  [vector cache](embeddings.md#state), removes old [generation receipts](server-generation.md#job-receipts) and closes
  [MCP clients](mcp.md#state).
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
- [Chat history](chat-history.md#coupling) pauses its pass for maintenance. History reads stay available. Restoring a
  capture creates a live chat and checks maintenance and the epoch. Adding the history file to the native archive would
  break older builds whose importer rejects unknown record names.

## Invariants

- Restore and backup import install under maintenance. Ordinary resource reads stay admitted. In `restoreValidated`, the
  safety snapshot and asset publication precede the atomic resource replacement, so later failure can leave published
  assets. Keep the commit boundary in `replaceAll`: the epoch event and token invalidation follow a successful SQL
  commit.
- Install only the exclusively created staged file, closed before reporting and verified against that report. Keep row
  validation in `walkSnapshotFile`. The production worker does it before maintenance. `replaceAll` checks file identity
  and layout and copies rows in SQL without running their normalizers again.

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

- `restore.runner` overrides the restore staging runner, and `upstreamImport.runner` can run a prepare in process.
- `server/src/tests/stagedRestore.ts` provides `readSnapshot` for inspecting all resource kinds with the export reader,
  `stageSnapshot` for full validation including checkpoint contents, `installSnapshot` for stage and install and
  `withFailingInstallCopy` for rollback after a late SQL failure.
- `server/src/tests/backupsHarness.ts` manages servers for `backups*.test.ts`. Use `duringMaintenance` to hold the
  maintenance gate and `observeFileReads` to track bytes during hashing. `seedStagedRebuild` leaves a rebuild in
  progress. After restore or archive import, `expectNoStagedRebuild` checks the installed SQLite file read-only.
- `backups.snapshots.test.ts` covers snapshot controls, restore and maintenance. `backups.chats.test.ts` covers chat,
  checkpoint and memory round trips.
- `server/src/tests/fileImportHarness.ts` tracks clients and responses for the module, CharX and Realm suites. Cancel
  response streams before closing servers. `unreadBody` counts upload reads, `lines` checks NDJSON headers and the final
  newline, and `refused` checks the error and the `Retry-After` header on 503 responses.
- In `backups.test.ts`, export admission is `snapshots.exclusive`; staged-directory visibility alone does not prove it
  has entered the queue. `server/src/tests/serverPerfH1.test.ts` checks the precomputed rebuild count and the concurrent
  upstream export budget.
- Snapshots, archives, and imports:
  `pnpm --silent test:agent server/src/tests/backups*.test.ts server/src/tests/{snapshots,restoreStage,importModule,importCharx,importRealm}.test.ts server/src/tests/upstream`.
- `server/src/tests/exportRunnerMock.ts` supplies `createExportRunnerMock` for upstream export route and worker tests.
  It retains the real runner exports unless the case overrides them.
- `restoreWorker.test.ts`, `upstreamImportWorker.test.ts` and `upstreamExportWorker.test.ts` are entirely slow. For
  those workers and the native archive, CharX, PNG and conversion limits, run
  `pnpm --silent test:agent --tags-filter=slow server/src/tests/{restoreWorker,upstreamImportWorker,upstreamExportWorker,backups,importCharx,importPngCaps,upstreamImportCharacters}.test.ts`.
- `pnpm --silent test:agent --e2e e2e/backupRoundTrip.spec.ts` downloads a native archive through Settings and checks
  restored settings, a character, a chat and a changed epoch.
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
- See `validateRunner.ts`, `importRunner.ts`, `exportRunner.ts` and `exportScrub/runner.ts` for the scope of each
  worker's heap limit. One row far larger than the limit can abort the whole process
  ([observed](../reports/measurements/server/server-measurements-2026-11-01.md)): the store and epoch stay as they were,
  and the next start empties staging. A native archive upload can exceed the ordinary JSON body cap. Decision: a ceiling
  against a runaway file, not process isolation (`server/src/data/restore/validateRunner.ts` header; V8-only scope,
  Server Byte Budgets D5, archive).
- Upstream import and export use only default kinds. Decision: `data/upstream/importStage.ts` and `exportStage.ts`
  headers.
- Upstream export holds selected rows and the database projection in memory during conversion. `writeUpstreamDatabase`
  streams the encoded save to staging. Assets of 4 GiB or more exceed the archive record limit and are reported as
  missing (`server/src/data/archive.ts`, Upstream .bin Compatibility S7, archive).
- A version-2 export (`server/src/routes/backups.ts`) opens a custom-key asset while it streams without
  `claimAssetKey`'s lock, so a custom-key write (`server/src/routes/storage.ts`) during the export can pair the
  archive's database copy with later bytes; content-hash keys cannot change. Decision: Found Issues Clearance Q5 (owner,
  2026-11-09): custom keys are mutable by contract, and holding the lock across a stream would block the writer.
- `POST /api/backups/export` streams uncompressed. Only [capture downloads](chat-history.md#routes-and-client) among
  these backup transfers negotiate compression. At zstd level 1 a transcript-heavy native archive would shrink by about
  80%, a media-heavy one by about 6%
  ([transport audit](../reports/audits/codebase/transport-traffic-audit-2026-12-09.md)). Decision: owner, 2026-12-09,
  transport-traffic audit.

### Gotchas

- Snapshot validation repairs stored `memos` instead of refusing the restore: `walkChatSnapshot` passes `recoverMemos`,
  so `normalizeLegacyChatMemos` keeps each valid card and drops malformed ones, or the whole value when it is not an
  object or is a non-empty object with no valid card. Live writes still refuse malformed memos
  ([live-write validation](server-resources.md#chat-writes-and-checkpoints)).
- Large uploads share the Node server request timeout in `server/src/main.ts` (`REQUEST_TIMEOUT_MS`). `spool` in
  `server/src/http/spool.ts` ends one that sends nothing for `SPOOL_IDLE_TIMEOUT_MS` with a 408, so a dead connection
  does not hold an import slot until that timeout.
