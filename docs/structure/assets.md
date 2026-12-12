# Assets: Sources, Client, Queues, Batch Codec, Server Storage

## Scope

Use this guide for asset transport, storage, verification, thumbnails, and the asset mark and sweep, browser and server:
the tab's logical asset keys, display URLs, thumbnails, preview lifetimes, signed fetches, bulk save and read queues,
Storage cleanup client and shared batch framing, and the server's asset route, content-name verification, thumbnail
cache, and asset lifecycle. The [server guide](self-host-server.md#storage-routes) owns the other storage routes, their
admission and body caps. The [service worker](build-test-platforms.md#direct-assets) signs subresources. For the
contents of an import, see [cards and modules](characters-modules.md). Their
[limitations](characters-modules.md#limitations) cover card asset replay and character asset name filtering. Inlay
storage and its media object URLs belong to [chat pipeline](chat-pipeline.md#inlays).

## Files

### Asset sources

- `src/ts/globalApi.svelte.ts` exposes `getFileSrc` for display, `holdFileSrc` for releasable previews, `getThumbSrc`
  for thumbnail variants and `getDirectAssetSrc` for inlay media. `getFileSrc` and `loadFileSrc` document direct and
  fallback errors, chat render retries (`rejectFailedReads`), worker timeouts and source lifetime.
- `holdFileSrc` with `thumbnailSize` (`LazyFileSrc` image previews) returns the direct `?w=` URL only in direct mode.
  The fallback holds the original, since `thumbnailSources` can revoke a variant a preview still shows.
- `getThumbSrc` asks for `?w=<size>&v=` plus `THUMBNAIL_VERSION` (`shared/assetThumbnails.ts`). Direct mode returns that
  URL. Otherwise, a page with no controlling worker signs its own fetch for an `assets/` key (`authFetch`), keeps the
  blob in `thumbnailSources` ([State](#state)), and falls back to `getFileSrc` on failure or an empty response. Other
  keys, and any controlled page without direct capability, get the full image.
- `fetchFileSrc` (rich copy) and `withFileSrcFetch` (screenshots) sign programmatic asset fetches of displayed URLs.
  Keep `SCREENSHOT_CAPTURE_OPTIONS` in `src/lib/ChatScreens/screenshotCapture.ts` when embedding assets so
  `html-to-image` caches each thumbnail size and the original separately. The outermost `withFileSrcFetch` run clears
  that cache on exit (`clearHtmlToImageResourceCache` in `src/ts/process/files/htmlToImageDataUrl.ts`).

### Asset client

- `src/ts/storage/assetClient.ts` owns authenticated reads and writes (`readAsset`, `writeAsset`, `readAssets`,
  `writeAssets`) and defines `AssetReadError` and `AssetWriteError`. `AssetRequestOptions` carries `signal` and
  `beforeDispatch`, a check run before each attempt's dispatch. Inlay media writes pass their caller's `check` there; a
  plugin `createInlay` supplies its abort and unload check, so a cancelled call dispatches no further presence check or
  upload ([inlays](chat-pipeline.md#inlays)).
- `src/ts/globalApi.svelte.ts` provides `saveAsset`/`assetKey`, `saveAssetBatch`, and `loadAssets`. See `missingAssets`,
  `MISSING_CHECK_DEADLINE_MS`, and `writeAssets` in the client for verification, `AssetWriteItem.sha256`, and batch
  caps.
- `src/ts/storage/assetLifecycleClient.ts` serves the Storage page. See `readStorageStatus`, `loadAssetPreview`, and
  `sweepAssets` for the tab contract and the [cleanup routes](#server-assets).

### Asset queues

`src/ts/storage/assetQueue.ts`: the bounded save queues for bulk imports and the batched export reads. Its comments
state admission, batching, settlement, and failure.

- `saveAssets` (`AssetSaveItem`, `AssetSaveError`), `savePickedFiles`, `AssetSaveQueue` (the in-tab `CharXImporter`,
  `src/ts/process/processzip.ts`), and `loadAssetsInBatches`.

### Batch codec

`shared/assetBatch.ts`: the asset routes' batch framing and its client and server codec.

- `encodeAssetRecordHeader`, `AssetRecordParser` (`push`, `events`), `AssetBatchFormatError`, `MAX_ASSET_BATCH_RECORDS`,
  `MAX_ASSET_BATCH_NAME_BYTES`, `ASSET_BATCH_WRITE_PATH`, and `ASSET_BATCH_READ_PATH`.

### Server assets

The asset routes in `server/src/routes/storage.ts` `registerStorageRoutes` and `server/src/routes/assetLifecycle.ts`.

- `server/src/http/assetVerification.ts` content-name verification: `assetVerification`, `contentNameHash`,
  `verifyFiles`, `holdsVerifiedAsset`. `server/src/http/assetThumbnails.ts` the thumbnail service and cache:
  `createThumbnailService`, `ThumbnailRequest`, `ENTRY_NAME`. It re-exports `THUMBNAIL_VERSION` from
  `shared/assetThumbnails.ts`.
- `server/src/data/assetLifecycle.ts` the [asset mark](#asset-mark) and sweep: `recognize`, `sweep`.
- `GET`/`HEAD /api/asset/*`: `assetHeaders`, `serveAssetFile`, `shared/assetMime.ts` (`assetMimeType`,
  `isActiveAssetExtension`), `assetVerification`. See `registerStorageRoutes` for the thumbnail variant's validators,
  caching, and redirects (`x-risu-thumbnail`).
- `GET /api/assets/{report,status,preview/*}`, `POST /api/assets/{scan,sweep}`: `server/src/routes/assetLifecycle.ts`,
  `registerAssetLifecycleRoutes`, `shared/assetLifecycle.ts`.

## Flows

1. `src/ts/bootstrap.ts` probes the worker at `/sw/init` during registration. Direct display requires the ready-worker
   flag (`setUsingSw`), a positive capability (`setDirectAssets`) and a controller. Otherwise display calls use
   `loadFileSrc` for a worker cache URL or an object URL.
2. A controller change clears the capability. Loss of the controller also invalidates resolved `/sw/img` sources, unheld
   oversize blobs and fallback thumbnail blobs (`invalidateWorkerFileSources`), and the parser's `fileSrcCache`. A
   thumbnail request in flight then resolves `""`. A replacement controller is probed again.
3. If an existing direct image, audio, video or source element fails after capability loss, `recoverDirectAssetElement`
   retries it once through the fallback, keeping a `?w=` thumbnail size through `getThumbSrc`. See
   [worker signing](build-test-platforms.md#direct-assets) and [server caching](#server-assets).

- Before an upload skips an existing canonical asset, a verified `missingAssets` answer renews its one-hour sweep lease
  under the server's key lock. `saveAssets` checks the canonical keys again before the caller hands off the references.
  A failed check replays all canonical items in bounded batches without `sha256` so every record is written. Keep item
  loaders replayable through that check and any later import hand-off.
- The Storage controller polls `readStorageStatus` and reads the report when the scan ends or the version changes. Its
  Scan, holding a report, starts with `startStorageScanCompact` (`compact=1`, only `{ running, version }`) and reads the
  report only when the version moved or the scan is not running.
- A failed backup or card import can leave published files. The [asset mark](#asset-mark) finds them through the normal
  inventory scan and uses the usual references, leases, file age and sweep grace. The asset ledger ignores any legacy
  `failedImports` table.
- At the `loadAssetPreview` deadline, the next queued preview can start. `StorageAssetPreview.svelte` shows the fallback
  icon and can retry the same key on a newer report. The preview route refuses an image with no WebP thumbnail over 256
  KiB (413), so that icon shows instead of the original.
- Fallback render reads use `AssetReadError.status` to decide whether to retry.
- `readAsset` sends canonical content-named keys (`assetContentHash`) through authenticated
  `GET /api/asset/<hex of UTF-8 key>` with `cache: "no-cache"`. The browser revalidates with the server's ETag and
  reuses cached bytes on 304, while overwrites, deletions, and refusals are checked afresh. A 404 on this route or an
  empty successful body returns `null`; other non-2xx answers retain their status in `AssetReadError`. Other keys keep
  `/api/read` and its `file-path` header. Both branches share `requestWithRetry` and its retry/abort behavior.
- Chat attachments use `AssetWriteError.status` for `attachmentTooLarge` on a 413 (`src/ts/process/files/multisend.ts`).

### Asset mark

- `createAssetLifecycle` starts scanning an hour after `startBackgroundTasks`, then daily. Each tick first removes
  unreferenced checkpoint pages (`store.checkpoints.sweep`). `POST /api/assets/scan` can start a scan on demand. The
  retention roots and complete-scan rules are in `server/src/data/assetLifecycle.ts`. Boot reads `RISU_ASSET_GRACE_DAYS`
  and `RISU_AGENT_DEV_ASSET_CLOCK_OFFSET_MS`.
- `GET /api/assets/report` reads the current process's report. The asset ledger keeps grace timestamps and snapshot
  indexes across restarts. Opening it drops the legacy `runs` table. A sweep requires a complete scan in this process.
  If the ledger fails to open or initialize, the server logs a warning and starts with asset cleanup disabled. Scans
  stay incomplete until a restart with a usable ledger.
- After a complete scan, a scheduled tick passes the candidates and orphan inlays past grace to `sweep`, so automatic
  deletion makes the same deletion-time checks as `POST /api/assets/sweep`. Its grace is the scan grace
  (`RISU_ASSET_GRACE_DAYS`, default seven days); the `autoSweep` and `autoReclaimGraceMs` options are test injections.
- The mark reads live and [snapshot](server-backups.md#snapshots-and-archives) chat rows, including trash, and links
  snapshots with `snapshots.stageCopy`. Storage uses the `snapshot <id>` reason prefix to flag unreadable snapshots.
  Staging, indexing and link cleanup failures leave the scan incomplete with separate reasons. Both the mark and `sweep`
  consult `createExportHolds` from `server/src/routes/backupsUpstreamExport.ts`. A pending export key set can make a
  mark incomplete or stall a batch until its wait budget expires.
- The mark walks every `resources` row, `characterVersions` snapshots included, so a file only a snapshot's card names
  stays referenced. `attribute` unions live snapshot card assets into the owning character's row under the head's name;
  legacy orphan snapshots still keep their files referenced under no owner.
- Single (`/api/write`) and batch (`/api/assets/write`) asset uploads reserve staging capacity in the shared
  `server/src/http/stagingBudget.ts` pool with incremental free-space checks, keeping failed cleanup charged until
  removed.
- The mark reads [chat history](chat-history.md) through `readReferenceChunk`. Each window returns matching rows and the
  last rowid for pagination. Only selected live and history rows count toward `fullRemarkMaxRows`.
- The scan saves the resource epoch and both stores' write counts in memory before reading its first chunk. The sweep
  uses those starting values to detect writes during the scan and refuses a changed epoch.
- The mark, snapshot indexing and the sweep's synchronous re-mark share one recognizer (`walkJson`), whose nested JSON
  decoding comes from `decodeNestedAssetJson` in `server/src/data/upstream/assetReferences.ts`. Bump
  `SNAPSHOT_RECOGNIZER_VERSION` whenever recognition widens, so the lifecycle clears the stored snapshot indexes at open
  and re-indexes the retained snapshots.
- `POST /api/assets/sweep` deletes eligible past-grace candidates. See `sweep` for the lock order and the checks in the
  synchronous deletion turn.

## State

The server stores asset bytes by logical `assets/` key. Direct display uses the browser's private HTTP cache. In the
fallback, `fileSources` in `src/ts/globalApi.svelte.ts` tracks pins and holds. See `holdFileSrc` for the release grace.

- Plain fallback reads keep their `blob:` URLs in `pinnedBlobs`, ordered by last read and capped at `PINNED_BLOB_LIMIT`
  (256) entries and `PINNED_BLOB_BYTE_LIMIT` (64 MiB). Trimming revokes the oldest URL no preview holds. The trim at a
  read spares the URL just read; while held sources keep the cache over budget, a second trim
  `FILE_SOURCE_RELEASE_GRACE_MS` later can revoke it.
- Blobs larger than 64 MiB use a separate two-entry `oversizePinnedBlobs` LRU. Reads refresh their position and no
  release timer starts while cached. Eviction and `invalidateWorkerFileSources` drop unheld blobs; held originals remain
  usable until their last preview releases, then receive the normal release grace unless read again.
- `thumbnailSources` is a 256-entry LRU of resolved variant blobs. It revokes an evicted blob after
  `FILE_SOURCE_RELEASE_GRACE_MS`; concurrent reads share one request in `pendingThumbnailSources`, which eviction never
  touches. It never caches the original fallback URL, whose lifetime belongs to `fileSources`; a later thumbnail read
  retries the variant.
- The parser's `fileSrcCache` stores no `blob:` URL, so a render asks `getFileSrc` again instead of reusing an evicted
  one.

### Thumbnail cache

Derived WebP entries and deterministic original-image decisions survive restart under `cache/thumbnails/`, outside asset
listing, exports, snapshots and restore. A requested size that would produce a long side over WebP's 16,383-pixel limit
gets an original-image marker for that size. See `server/src/http/assetThumbnails.ts` `createThumbnailService` for cache
identity and source-handle ownership, and `removeKey` and `sweep` for cleanup. Both routes check that the open source is
a regular file before calling `get`. The startup sweep rebuilds the in-memory LRU from file mtimes. Hits and
publications refresh it, and eviction skips in-flight entries. The default LRU limits are 256 MiB and 4,000 entries,
including original-image markers; `maxBytes` and `maxEntries` override them. Mutable storage writes invalidate that
key's entries, and [storage maintenance](self-host-server.md#storage-maintenance) repeats the sweep after startup.

### Inlay claims

Claims protect unsent attachments from the [asset sweep](#asset-mark). A write renews for one lease. The tab renews
every half lease while a composer, send, or journal row owns a claim.

- `src/ts/process/files/inlays.ts` provides `holdInlayClaims` and `releaseInlayClaims` for live owners and
  `setInlayClaimSource` for polled owners. `inlayClaimIds` collects composer files and inlay markers in its text.
- `src/ts/process/sendDraft.ts` owns sends until a server read settles the user message. A failed send whose message is
  missing gets one more lease.
- `DraftJournal.listComposerValues` supplies unexpired composer rows for renewal.
- Displaced recovery sends remain in the journal until a server `chatRows` read confirms their user message. A client
  mirror match alone never retires that draft or ends its claim renewal.

## Coupling

- Card and module importers use `saveAssets` or `AssetSaveQueue` for incoming items. Their exporters consume
  `loadAssetsInBatches`. Each crosses the [asset client](#asset-client) and [batch codec](#batch-codec) to reach the
  [server storage routes](self-host-server.md#storage-routes).
- An archive shares the batch record framing. A codec change also reaches `server/src/data/archive.ts` and the
  [backup importer and exporter](server-backups.md#archive-export-and-import).
- [Chat History captures](chat-history.md#coupling) keep the assets and inlays they reference even after the live chat
  is gone. The server's [asset mark and sweep](#asset-mark) include capture references.
- Browsers and the service worker follow the asset route's thumbnail redirects to the original. The page uses the same
  URL-loading path for either result.

## Invariants

- Asset references are logical `assets/...` paths, never URLs or OS paths.
- Bulk asset writes use `saveAssets`, or `AssetSaveQueue` for arriving items, never a `saveAsset` loop: each fresh
  canonical asset makes a missing check and a write in the storage rate bucket (`server/src/app.ts`), which
  `AssetSaveQueue` bounds but still makes per item. Keep loads lazy and producers under queue admission.
- Server file imports reuse `serveFileImport` (`server/src/http/fileImport.ts`) for admission and spooling. Tab exports
  use `loadAssetsInBatches`. Bulk tab imports throttle admission and batch writes through `saveAssets`. A record over
  the batch byte cap goes alone. In-flight loads and writes can push retained bytes past that cap.
- A content-addressed asset name is trusted for immutable caching only after its bytes are verified. Asset responses
  open and stat one file handle; thumbnail generation uses that same handle. Keep `/api/asset/*` authenticated and
  preserve its security headers, range, conditional-request, and thumbnail behavior.
- Asset publication and reuse follow the `claimAssetKey` contract in `server/src/routes/storage.ts`, including its
  restore/import exception. See the storage module header for verification and lease renewal on `/api/assets/missing`,
  and `claimInlayId` in `server/src/http/assetLeases.ts` for the inlay handout rule.
- Cleanup previews never serve or wrap active markup: `GET /api/assets/preview/*` returns `404` for SVG
  (`image/svg+xml`), `src/lib/Setting/Pages/Storage/StorageAssetPreview.svelte` skips preview fetches for SVG rows, and
  `loadAssetPreview` rejects `image/svg+xml`, `text/html`, `application/xhtml+xml`, and `+xml` MIME types from response
  headers or blobs before `URL.createObjectURL`. `/api/asset/*` keeps serving SVG under its sandbox CSP.

## Recipes

- For a new stored asset kind, start with `saveAsset` and `assetKey`, add the logical reference to its owning resource,
  and check the [server mark](#asset-mark) retains it. Verify the appropriate MIME classification in
  `shared/assetMime.ts` and display with and without a direct-capable worker.
- For candidate cleanup previews use `loadAssetPreview` and release it on unmount. The direct display route
  (`/api/asset/<hex>`) renews the lease when the request reaches the server. The cleanup route leaves the lease
  untouched and checks that the candidate is still eligible.
- Change thumbnail sizes together in `server/src/routes/storage.ts`, `ThumbnailRequest.size` and `ENTRY_NAME` in
  `server/src/http/assetThumbnails.ts`, and `getThumbSrc` in `src/ts/globalApi.svelte.ts`. The cleanup preview calls
  `thumbnails.get` with its own size in `server/src/routes/assetLifecycle.ts`. See `THUMBNAIL_VERSION` in
  `shared/assetThumbnails.ts` for when to bump it; the browser sends it as `v`, and the asset route answers another `v`
  with `private, no-cache`.

## Tests

- Vitest:
  `pnpm --silent test:agent src/ts/globalApi{Retention,Thumbnails}.test.ts src/ts/screenshotCaptureCache.test.ts src/ts/storage/tests/asset{Client,Queue,ReadQueue,LifecycleClient}.test.ts shared/tests/assetBatch.test.ts`.
- Asset fixture: `src/ts/storage/tests/assetClientMock.ts` (`createAssetClientMock`) reports every asset missing.
  `src/ts/storage/tests/assetClient.test.ts` uses fake routes controlled through mocked `authFetch` and
  `answer.current`.
- Controller loss and chat-row retries:
  `pnpm --silent test:agent src/ts/bootstrap.serviceWorker.test.ts src/lib/ChatScreens/ChatBody.assetReads.svelte.test.ts`.
- Browser specs: `pnpm --silent test:agent --e2e e2e/storedFileSrc.spec.ts` ([test-harness](test-harness.md)). Probes:
  `util/playwright/measureFileSources.mjs` and `probeDirectAssets.mjs`.
- Asset mark and sweep, capture retention and sweep rechecks:
  `pnpm --silent test:agent server/src/tests/assetLifecycle.test.ts`. Its timed recognizer case belongs to the
  [slow tier](test-harness.md#slow-test-table).
- Server asset route, verification, thumbnails and cleanup previews:
  `pnpm --silent test:agent server/src/tests/asset{Route,Verification,Thumbnails,Preview}.test.ts`.
  - `assetRoute.test.ts` covers content-name caching, auth, ranges, validators and `/api/assets/missing` answers; it
    fakes only `Date` so JWT validity and rate-limit windows stay fixed.
  - `assetVerification.test.ts` uses injected hashers and latches to hold file reads while fake timers control the
    queue.
  - `assetThumbnails.test.ts` wraps `sharp` in `encoder`, which gates or fails `toBuffer` while decoding stays real, to
    order concurrent, replaced and failed encodes.
  - `assetPreview.test.ts` encodes with real `sharp`, injects an unavailable or failing `loadSharp`, verifies `404`
    rejection for `.svg` previews, and uses deferred promises to order a preview against a sweep.
- `src/ts/storage/tests/assetLifecycleClient.test.ts` and `src/lib/Setting/Pages/Storage/StorageSettings.test.ts` cover
  client MIME rejection before `URL.createObjectURL` and SVG candidate icon fallback.
- Slow asset batch record cap (the only slow case in `assets.test.ts`):
  `pnpm --silent test:agent --tags-filter=slow server/src/tests/assets.test.ts`
  ([slow-test table](test-harness.md#slow-test-table)).

## Known Hazards

### Limitations

- Unanswered writes can fill all of the in-tab `CharXImporter`'s `AssetSaveQueue` slots and stop ZIP input. See
  `CharXImporter` for its admission rule and its tests-only input path. Decision: Bounded Client Waits Limitations,
  [archive](../archived-plan/README.md).
- A thumbnail the server takes longer than 60 s to prepare shows as failed in the storage report. Decision: Bounded
  Client Waits D7, [archive](../archived-plan/README.md).
- A fresh immutable copy has no `Vary` on auth, so same-origin requests can use the HTTP cache without reaching the
  server, including a plugin's `nativeFetch`. The worker lets ineligible requests pass through unsigned (`public/sw.js`,
  `ASSET_DESTINATIONS`). Reopen only with a new finding. Accepted exposure (owner decision, 2026-10-23).
- Replacing bytes under an already cached immutable content name leaves the browser using the old bytes until eviction.
  Decision: Direct Asset URLs closeout, archive.
- Swept bytes stay in a browser's immutable cache until evicted; browser-only keys are no root. Decision: Asset
  Lifecycle D11, archive.
- In `server/src/data/assetLifecycle.ts`, a `sweep` batch calls `remark` when either store's `writeCount()` changes,
  even for an unrelated write. The synchronous re-mark blocks other requests. It covers both stores when the scan's
  selected live and history rows total at most `fullRemarkMaxRows` (default zero). Otherwise it filters changed stores
  to the batch's names and keeps the baseline, so later batches repeat the check. Decision: Asset Lifecycle D6 and D13,
  [archive](../archived-plan/README.md).
- An asset path lock is held through its write's file steps, and a thumbnail slot (two by default) through its native
  encode, with no caller signal: a second write to the same path or a request for the same thumbnail waits as long as
  the first, and two encodes that never finish hold every thumbnail. Other paths proceed. Decision: owner, 2026-11-24
  (reproduction round): a stalled file step or encode is not bounded.
- `/api/asset/*` verification is in memory and stat-based; it starts empty after restart and cannot detect an outside
  same-size edit that restores the full stat. Decision: owner, 2026-11-10 (known-issues review).

### Gotchas

- `loadFileSrc` types every fallback blob `image/png`. Audio and video tags get their `<source type>` from
  `parseAdditionalAssets` and `parseInlayAssets` in `src/ts/parser/parser.svelte.ts` (`assetMimeType`).
