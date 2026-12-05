# Assets: Sources, Client, Queues, Batch Codec

## Scope

Use this guide for the tab's logical asset keys, display URLs, thumbnails, preview lifetimes, signed fetches, bulk save
and read queues, Storage cleanup client and shared batch framing. The [server](self-host-server.md#storage-routes) owns
storage routes and caching. The [service worker](build-test-platforms.md#direct-assets) signs subresources. For the
contents of an import, see [cards and modules](characters-modules.md). Their
[limitations](characters-modules.md#limitations) cover card asset replay and character asset name filtering. Inlay
storage and its media object URLs belong to [chat pipeline](chat-pipeline.md#inlays).

## Files

### Asset sources

- `src/ts/globalApi.svelte.ts` exposes `getFileSrc` for display, `holdFileSrc` for releasable previews, `getThumbSrc`
  for thumbnail variants and `getDirectAssetSrc` for inlay media. `getFileSrc` and `loadFileSrc` document direct and
  fallback errors, chat render retries (`rejectFailedReads`), worker timeouts and source lifetime.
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
  `sweepAssets` for the tab contract and the [cleanup routes](self-host-server.md#storage-routes).

### Asset queues

`src/ts/storage/assetQueue.ts`: the bounded save queues for bulk imports and the batched export reads. Its comments
state admission, batching, settlement, and failure.

- `saveAssets` (`AssetSaveItem`, `AssetSaveError`), `savePickedFiles`, `AssetSaveQueue` (the in-tab `CharXImporter`,
  `src/ts/process/processzip.ts`), and `loadAssetsInBatches`.

### Batch codec

`shared/assetBatch.ts`: the asset routes' batch framing and its client and server codec.

- `encodeAssetRecordHeader`, `AssetRecordParser` (`push`, `events`), `AssetBatchFormatError`, `MAX_ASSET_BATCH_RECORDS`,
  `MAX_ASSET_BATCH_NAME_BYTES`, `ASSET_BATCH_WRITE_PATH`, and `ASSET_BATCH_READ_PATH`.

## Flows

1. `src/ts/bootstrap.ts` probes the worker at `/sw/init` during registration. Direct display requires the ready-worker
   flag (`setUsingSw`), a positive capability (`setDirectAssets`) and a controller. Otherwise display calls use
   `loadFileSrc` for a worker cache URL or an object URL.
2. A controller change clears the capability. Loss of the controller also invalidates resolved `/sw/img` sources, unheld
   oversize blobs and fallback thumbnail blobs (`invalidateWorkerFileSources`), and the parser's `fileSrcCache`. A
   thumbnail request in flight then resolves `""`. A replacement controller is probed again.
3. If an existing direct image, audio, video or source element fails after capability loss, `recoverDirectAssetElement`
   retries it once through the fallback, keeping a `?w=` thumbnail size through `getThumbSrc`. See
   [worker signing](build-test-platforms.md#direct-assets) and [server caching](self-host-server.md#storage-routes).

- Before an upload skips an existing canonical asset, a verified `missingAssets` answer renews its one-hour sweep lease
  under the server's key lock. `saveAssets` checks the canonical keys again before the caller hands off the references.
  Keep item loaders replayable through that check and any later import hand-off.
- The Storage controller polls `readStorageStatus` and reads the report when the scan ends or the version changes.
- A failed backup or card import can leave published files. The [asset mark](self-host-server.md#asset-mark) finds them
  through the normal inventory scan and uses the usual references, leases, file age and sweep grace. The asset ledger
  ignores any legacy `failedImports` table.
- At the `loadAssetPreview` deadline, the next queued preview can start. `StorageAssetPreview.svelte` shows the fallback
  icon and can retry the same key on a newer report.
- Fallback render reads use `AssetReadError.status` to decide whether to retry.
- `readAsset` sends canonical content-named keys (`assetContentHash`) through authenticated
  `GET /api/asset/<hex of UTF-8 key>` with `cache: "no-cache"`. The browser revalidates with the server's ETag and
  reuses cached bytes on 304, while overwrites, deletions, and refusals are checked afresh. A 404 on this route or an
  empty successful body returns `null`; other non-2xx answers retain their status in `AssetReadError`. Other keys keep
  `/api/read` and its `file-path` header. Both branches share `requestWithRetry` and its retry/abort behavior.
- Chat attachments use `AssetWriteError.status` for `attachmentTooLarge` on a 413 (`src/ts/process/files/multisend.ts`).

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

### Inlay claims

Claims protect unsent attachments from the [asset sweep](self-host-server.md#asset-mark). A write renews for one lease.
The tab renews every half lease while a composer, send, or journal row owns a claim.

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
  is gone. The server's [asset mark and sweep](self-host-server.md#asset-mark) include capture references.

## Invariants

- Asset references are logical `assets/...` paths, never URLs or OS paths.
- Bulk asset writes use `saveAssets`, or `AssetSaveQueue` for arriving items, never a `saveAsset` loop: each fresh
  canonical asset makes a missing check and a write in the storage rate bucket (`server/src/app.ts`), which
  `AssetSaveQueue` bounds but still makes per item. Keep loads lazy and producers under queue admission.
- Server file imports reuse `serveFileImport` (`server/src/http/fileImport.ts`) for admission and spooling. Tab exports
  use `loadAssetsInBatches`. Bulk tab imports throttle admission and batch writes through `saveAssets`. A record over
  the batch byte cap goes alone. In-flight loads and writes can push retained bytes past that cap.

## Recipes

- For a new stored asset kind, start with `saveAsset` and `assetKey`, add the logical reference to its owning resource,
  and check the [server mark](self-host-server.md#asset-mark) retains it. Verify the appropriate MIME classification in
  `shared/assetMime.ts` and display with and without a direct-capable worker.
- For candidate cleanup previews use `loadAssetPreview` and release it on unmount. The direct display route
  (`/api/asset/<hex>`) renews the lease when the request reaches the server. The cleanup route leaves the lease
  untouched and checks that the candidate is still eligible.

## Tests

- Vitest:
  `pnpm --silent test:agent src/ts/globalApi{Retention,Thumbnails}.test.ts src/ts/screenshotCaptureCache.test.ts src/ts/storage/tests/asset{Client,Queue,ReadQueue,LifecycleClient}.test.ts shared/tests/assetBatch.test.ts`.
- Asset fixture: `src/ts/storage/tests/assetClientMock.ts` (`createAssetClientMock`) reports every asset missing.
  `src/ts/storage/tests/assetClient.test.ts` uses fake routes controlled through mocked `authFetch` and
  `answer.current`.
- Controller loss and chat-row retries:
  `pnpm --silent test:agent src/ts/bootstrap.serviceWorker.test.ts src/lib/ChatScreens/ChatBody.assetReads.svelte.test.ts`.
- Capture retention and sweep rechecks: `pnpm --silent test:agent server/src/tests/assetLifecycle.test.ts`.
- Browser specs: `pnpm --silent test:agent --e2e e2e/storedFileSrc.spec.ts` ([test-harness](test-harness.md)). Probes:
  `util/playwright/measureFileSources.mjs` and `probeDirectAssets.mjs`.
- Slow asset batch cap: `pnpm --silent test:agent --tags-filter=slow server/src/tests/assets.test.ts`
  ([slow-test table](test-harness.md#slow-test-table)).

## Known Hazards

### Limitations

- Unanswered writes can fill all of the in-tab `CharXImporter`'s `AssetSaveQueue` slots and stop ZIP input. See
  `CharXImporter` for its admission rule and its tests-only input path. Decision: Bounded Client Waits Limitations,
  [archive](../archived-plan/README.md).
- A thumbnail the server takes longer than 60 s to prepare shows as failed in the storage report. Decision: Bounded
  Client Waits D7, [archive](../archived-plan/README.md).

### Gotchas

- `loadFileSrc` types every fallback blob `image/png`. Audio and video tags get their `<source type>` from
  `parseAdditionalAssets` and `parseInlayAssets` in `src/ts/parser/parser.svelte.ts` (`assetMimeType`).
