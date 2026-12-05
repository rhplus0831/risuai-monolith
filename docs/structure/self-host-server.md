# Self-Host Server (Hono on Node), Docker

## Scope

The Hono/Node process, HTTP middleware, static client, authentication, asset storage and cleanup, thumbnails, proxy, Web
Push, remote-command relay, TLS, Docker and launch scripts.

- For record routes, use [server resources](server-resources.md#files). For backup and file-import routes, use
  [server backups](server-backups.md#files). For generation jobs, their socket and completion holds, use
  [server generation](server-generation.md). The provider routes belong to
  [LLM requests](llm-requests.md#server-request-layer), and history, diagnostic reports and shares to
  [diagnostics](diagnostics.md).
- The [live-update feed](live-update-feed.md#presence) owns socket presence and addressed notices.
  [Network jobs](network-jobs.md#remote-send) owns the sending and host tabs. For the browser side of asset transport,
  use [assets](assets.md).

## Files

See [Production](build-test-platforms.md#production) for the Node entry command and client build. `server/tsconfig.json`
strictly checks the server and `shared/`.

### Entrypoints and configuration

- `server/src/main.ts` the process entry (HTTP or HTTPS, upgrades, shutdown): `startServer`, `REQUEST_TIMEOUT_MS`,
  `SHUTDOWN_GRACE_MS`, `TRUST_PROXY`.
- `server/src/listenConfig.ts` bind, storage, and development-auth settings: `readListenConfig`, `ListenConfig` (`PORT`,
  `RISU_HOST`, `RISU_SAVE_DIR`, `RISU_AGENT_DEV_AUTH_BYPASS`), `isLoopbackHost`, `parsePasswordSeed`,
  `parseAssetClockOffset`. See `parsePasswordSeed` for `RISU_PASSWORD_SHA256`. `--local-only`
  (`pnpm run server:local-only`, `server.sh --local-only`, `server.bat --local-only`) binds `LOCAL_ONLY_HOST`.
- `server/src/logLevel.ts` `parseLogLevel`, `applyLogLevel`: `RISU_LOG_LEVEL`. Its header says what each level prints;
  its "failed logins" line is the failed JWT check in `checkAuth` (`server/src/routes/auth.ts`). `startServer` applies
  it before anything logs, so call sites keep plain `console.*`. Give a new per-request or per-connection line
  `console.debug`, which prints only at `debug`.
- `server/src/app.ts` the assembly of state, routes, and lifecycle: `createServerContext`, `RouteLimits`,
  `attachWebSocket`, `startBackgroundTasks`, `beginShutdown`, `dispose`.
- `server/src/app.ts` `parseAiDisclosure` reads `RISU_AI_DISCLOSURE` once per context. The flag enables the empty-chat
  warning and request-info disclaimer. It also shows the model button on rows with generation model metadata. See
  [Boot](#boot) for when a change reaches the browser.
- `RISU_MAX_IMPORT_BYTES` sets the shared raw [import cap](server-backups.md#backup-routes). See
  [upstream backups](server-backups.md#upstream-backups) for the decoded cap and `RISU_UPSTREAM_IMPORT_HEAP_MB` and
  `RISU_UPSTREAM_EXPORT_HEAP_MB` for the upstream [worker heaps](server-backups.md#limitations).
- See [restore validation](server-backups.md#validation),
  [SQLite synchronous mode](server-resources.md#store-connection), and [diagnostics settings](diagnostics.md#state) for
  their environment options. `Dockerfile` sets `HEALTHCHECK` on `GET /health`, and `deploy/docker-compose.caddy.yml`
  (`deploy/Caddyfile`) fronts the server with Caddy HTTPS (`TRUST_PROXY=1`, server port not published). Caddy starts
  once that health check passes.

### Services and helpers

- `server/src/push/pushService.ts` Web Push for completions: `createPushService`, `completionTopic`, `PushService`,
  `MAX_PUSH_SUBSCRIPTIONS`. See [completion holds](server-generation.md#completion-holds) for deferred job pushes.
- `server/src/remoteCommands.ts` `createRemoteCommands`: the process-local command registry, deadlines and retry
  identity. `shared/remoteCommands.ts` owns the HTTP contract, states, refusal codes, action identity and caps.
- `server/src/data/orderedWriter.ts` the auxiliary-write scheduler: `createOrderedWriter`, `OrderedWriter`.
- `server/src/data/durableWrite.ts` durable file publication and directory creation: `writeFileDurable`,
  `writeFileDurableSync`, `mkdirDurable`, `mkdirDurableSync`, `syncDir`, `createdDirectories` (Windows path spelling and
  root termination).
- `server/src/http/body.ts` JSON bodies: `readJsonBody`. `server/src/http/rateLimit.ts` the buckets:
  `createRateLimiter`, `rateLimitKey`. `server/src/http/clientIp.ts` client IPs: `parseTrustProxyEnv`, `compileTrust`,
  `getClientIp`.
- `server/src/http/compressedJson.ts` `compressedJson`, `COMPRESS_MIN_BYTES`: zstd or gzip for large JSON answers. Route
  modules opt in per answer; streams, sockets and proxies never use it. `server/src/http/staticCache.ts` the client and
  `dist/` caching: `createStaticCache`, `serveCachedIndex`, `STATIC_COMPRESSIBLE_EXTENSIONS`.
- `server/src/http/assetVerification.ts` content-name verification: `assetVerification`, `contentNameHash`,
  `verifyFiles`, `holdsVerifiedAsset`. `server/src/http/assetThumbnails.ts` the thumbnail service and cache:
  `createThumbnailService`, `ThumbnailRequest`, `ENTRY_NAME`. It re-exports `THUMBNAIL_VERSION` from
  `shared/assetThumbnails.ts`.
- `server/src/data/assetLifecycle.ts` the [asset mark](#asset-mark) and sweep: `recognize`, `sweep`.
  `server/src/http/diskSpace.ts` `freeBytes`.
- `server/src/data/sqliteMaintenance.ts` the [storage maintenance](#storage-maintenance) helpers for SQLite stores:
  `initializeAutoVacuum`, `incrementalVacuum`, `checkpointWal`, `storageMetrics`.
- [Diagnostics](diagnostics.md#files) owns request history, the journal, reports, and support shares.
- Packaging: `server/ssl/` generates local certificates; `Dockerfile`, `.dockerignore`, `deploy/`, `server.sh`, and
  `server.bat` define deployment and launch behavior.

### Routes

`server/src/app.ts` `createServerContext` registers HTTP and WebSocket services. Check its middleware and the named
route module before changing a path, [body cap](#request-bodies), or [shutdown admission](#boot). The static handlers
precede the API routes:

1. `GET /`, `GET /index.html`, and `isClientRoutePath` paths (`shared/routes.ts`,
   [URL routes](app-shell.md#url-routes)): `server/src/http/staticCache.ts` `serveCachedIndex`.
2. Other `dist/*` GET/HEAD: `server/src/http/staticCache.ts` `createStaticCache`, then `serveStatic` in `app.ts`.
3. Route families and their owners:
   - This guide: [proxy](#proxy-routes), [push](#push-routes), [remote commands](#remote-command-routes),
     [request history and diagnostics](#request-history-and-diagnostics-routes), [chat history](#chat-history-routes),
     [auth](#auth-routes), and [storage](#storage-routes).
   - [Server resources](server-resources.md#files), [server backups](server-backups.md#files),
     [server generation](server-generation.md#files), [live-update feed](live-update-feed.md#files), and
     [structured memory](structured-memory/README.md#files).
   - [Server resources](server-resources.md#character-trash-store-side) also owns `server/src/routes/characterTrash.ts`
     (`CHARACTER_TRASH_PATH`) and its purge. [OOC session](ooc-session.md#answer-route-flow) owns
     `server/src/routes/ooc.ts` (`OOC_ANSWER_PATH`). Both are resource routes for [shutdown admission](#boot).
   - `GET`/`HEAD /health` (`server/src/routes/health.ts`): unauthenticated, unthrottled readiness probe (`no-store`)
     checking `resources.cursor()` (`503` on shutdown or closed store).
   - `POST /api/plugins/uninstall` (`server/src/routes/pluginUninstall.ts`, `shared/pluginUninstall.ts`): a resource
     route on the authenticated limiter. After JWT, a 16 KiB body cap, the maintenance gate and the epoch,
     `deletePluginAndOwnedStorage` ([plugin uninstall store side](server-resources.md#plugin-uninstall-store-side))
     removes the plugin and, with `deleteOwnedStorage`, its owned storage in one store transaction. A stale
     `baseRevision` answers 409.

### Remote-command routes

`server/src/routes/remoteCommands.ts` mounts the relay at `REMOTE_COMMANDS_PATH`. `registerRemoteCommandRoutes` owns
authentication, the body and epoch checks, and participant visibility. `server/src/remoteCommands.ts`
`createRemoteCommands` owns admission, retry, attempt numbers, transitions and expiry. The wire types, action identity,
host compatibility and size limits live in `shared/remoteCommands.ts` (`remoteCommandAction`,
`remoteCommandNeedsActionSupport`).

- The sender posts a send or reload, polls `/:id/status` and can post `/:id/cancel`. The target host receives an
  [addressed notice](live-update-feed.md#presence), reads `/:id` with its contract version, and posts `/:id/state` with
  the attempt it read. See `remoteCommandNeedsActionSupport` for the fields that require a compatible host.
- Pickup is GET-only. `HEAD` returns 405 without advancing the attempt. An omitted `contractVersion` defaults to 1. An
  explicit version must be a positive safe integer written in decimal without leading zeroes.
- The relay checks the original sender and action before retargeting or replay. Retrying an open command preserves the
  first body and clears its stop request. A sender's cancel can close a queued command or request a stop from its host.
  The host owns execution and cancellation. See the [tab recovery rules](network-jobs.md#remote-send) for an absent
  command.
- Keep `parsePost` validation in step with `remoteCommandAction` and the generation's `requestFingerprint`. Reject
  unused action fields before checking retry identity. The HTTP handler checks the epoch after reading the body, so a
  post that arrives across a restore cannot enter the replacement epoch.

### Rate limits

See the `server/src/app.ts` module header for the four independent client-IP buckets and defaults. The storage bucket
keeps bursts of asset reads and writes from starving resource sync. WebSocket upgrades bypass the HTTP limiters.

### Proxy routes

`server/src/routes/proxy.ts` `registerProxyRoutes` serves `GET`/`POST /proxy` and `/proxy2`, and `GET /hub-proxy/*`. Its
header owns target, auth, and response policy. `hubHeaders` and `assetHeaders` share `UNTRUSTED_CONTENT_CSP` from
`server/src/http/securityHeaders.ts`. Stored-credential operations use `server/src/llm/auxOps.ts`
([auxiliary credentials](network-jobs.md#auxiliary-credentials)).

### Push routes

`server/src/routes/push.ts` `registerPushRoutes` serves `GET /api/push/key`, `PUT /api/push/subscription`, and
`DELETE /api/push/subscription`. Its header covers admission and no-store. Both the service and the browser use
`PUSH_REGISTRATION_REFRESH_MS` from `shared/notifications.ts` ([push delivery](network-jobs.md#push-delivery)).

### Request history and diagnostics routes

`/api/request-history*` and `/api/diagnostics*` use the admission and cap wiring in `server/src/app.ts`. See
[history routes](diagnostics.md#history-and-checked-failures) and
[report routes](diagnostics.md#journal-reports-and-support-copies).

### Chat history routes

`/api/chat-history*` (`server/src/routes/chatHistory.ts` `registerChatHistoryRoutes`) shares the request history's
admission in `server/src/app.ts`: refused during shutdown and `no-store`, with no epoch header. The POST paths in
`CHAT_HISTORY_POST_PATHS` cap their own bodies; the file import streams under `maxImportBytes`. See
[chat history routes](chat-history.md#routes-and-client) for maintenance, epoch and tracking rules.

### Auth routes

`server/src/routes/auth.ts` `createAuthStore` (`registerRoutes`, `verifyJwt`, `checkAuth`, `MAX_AUTH_BODY_BYTES`); its
module header owns authentication, limiter selection, and body caps.

- `GET /api/test_auth`; `POST /api/login`.
- `POST /api/crypto`; `POST /api/set_password`.

### Storage routes

`server/src/routes/storage.ts` `registerStorageRoutes` (`decodeKeyHeader`, `resolveStorageKey`); its module header owns
admission, wire keys, body caps, and response policy.

- `GET /api/{read,list}`, `POST /api/write`, and `GET /api/remove` (no client calls it).
- `GET`/`HEAD /api/asset/*`: `assetHeaders`, `serveAssetFile`, `shared/assetMime.ts` (`assetMimeType`,
  `isActiveAssetExtension`), `assetVerification`. See `registerStorageRoutes` for the thumbnail variant's validators,
  caching, and redirects (`x-risu-thumbnail`).
- `POST /api/assets/{write,read,missing}` (`shared/assetBatch.ts` framing; `ASSET_MISSING_PATH`).
- `GET /api/assets/{report,status,preview/*}`, `POST /api/assets/{scan,sweep}`: `server/src/routes/assetLifecycle.ts`,
  `registerAssetLifecycleRoutes`, `shared/assetLifecycle.ts`.
- `POST /api/storage/health/{scan,repair}`: `server/src/routes/dataHealth.ts`, `server/src/data/dataHealth.ts`
  (`createDataHealth`, `createDataHealthAdapter`), `shared/dataHealth.ts` (paths, repair actions, report types). They
  use the storage limiter and JWT but are admitted as resource routes. See [Data health](#data-health).

## Flows

### Boot

- `startServer` in `server/src/main.ts` owns listener setup, then upgrade attachment and background task startup.
  Opening the store runs [normalization](server-resources.md#store-open-and-normalization). The context starts the
  [asset mark](#asset-mark), [storage maintenance](#storage-maintenance), the
  [chat trash purge](server-resources.md#chat-trash-retention), the
  [character trash purge](server-resources.md#character-trash-store-side), and the
  [chat history pass](chat-history.md#flows) after listener setup.
- On SIGINT or SIGTERM, `main.ts` calls `beginShutdown` before draining HTTP, then awaits `dispose`. The app tracks
  admitted resource, auth state-write, push state-write, and asset lifecycle handlers before their first await. Chat
  trash, character trash, the OOC answer, plugin uninstall and data health are resource routes for this gate and answer
  with `no-store`, including on refusal. See [shutdown during a restore](server-backups.md#shutdown-during-a-restore)
  for backup and import behavior.
- The same middleware marks the legacy storage, batch asset, `/proxy` and `/proxy2`, auth and backup routes `no-store`
  on every answer, early refusals included, without changing their admission (`privateNoStore` in `server/src/app.ts`).
  `/api/asset/*`, previews, and static files keep their own cache policies.
- See `dispose` in `server/src/app.ts` for the shutdown order. Diagnostics finish after admitted handlers and queued
  subscription writes settle, while the stores they read are open.
- The browser reads the `serveCachedIndex` flags during [client boot](app-shell.md#boot). A disclosure change needs a
  restart and a page reload. See `serveCachedIndex` for why its ETag includes the flag.

### Asset mark

- `createAssetLifecycle` starts scanning an hour after `startBackgroundTasks`, then daily. Each tick first removes
  unreferenced checkpoint pages (`store.checkpoints.sweep`). `POST /api/assets/scan` can start a scan on demand. The
  retention roots and complete-scan rules are in `server/src/data/assetLifecycle.ts`. Boot reads `RISU_ASSET_GRACE_DAYS`
  and `RISU_AGENT_DEV_ASSET_CLOCK_OFFSET_MS`.
- After a complete scan, a scheduled tick passes the candidates and orphan inlays past grace to `sweep`, so automatic
  deletion makes the same deletion-time checks as `POST /api/assets/sweep`. Its grace is the scan grace
  (`RISU_ASSET_GRACE_DAYS`, default seven days); the `autoSweep` and `autoReclaimGraceMs` options are test injections.
- The mark reads live and [snapshot](server-backups.md#snapshots-and-archives) chat rows, including trash, and links
  snapshots with `snapshots.stageCopy`. Both the mark and `sweep` consult `createExportHolds` from
  `server/src/routes/backupsUpstreamExport.ts`. A pending export key set can make a mark incomplete or stall a batch
  until its wait budget expires.
- The mark also reads the [chat history](chat-history.md) through `readReferenceChunk`; see the module header for its
  roots and for what makes a run incomplete.
- The mark, snapshot indexing and the sweep's synchronous re-mark share one recognizer (`walkJson`), whose nested JSON
  decoding comes from `decodeNestedAssetJson` in `server/src/data/upstream/assetReferences.ts`. Bump
  `SNAPSHOT_RECOGNIZER_VERSION` whenever recognition widens, so the lifecycle clears the stored snapshot indexes at open
  and re-indexes the retained snapshots.
- `POST /api/assets/sweep` deletes eligible past-grace candidates. See `sweep` for the lock order and the checks in the
  synchronous deletion turn.

### Storage maintenance

- `maintainStorage` in `server/src/app.ts` runs every fifteen minutes inside `snapshots.exclusive`. It skips a run
  during a restore, during shutdown, or while the previous run is pending, and `dispose` waits for a running pass.
- See `maintainStorage` for the order of its steps. They reach the resource store and request history (vacuum, WAL
  checkpoint, pruning, `reconcilePendingPluginStorageDeletions`), the [thumbnail cache](#thumbnail-cache) sweep,
  `evictModelCache` in `server/src/prompt/transformers.ts`, and `retryStagingCleanup` in `server/src/http/spool.ts`.
- `cleanupStaging` keeps a failed staging removal in a process-wide queue. Maintenance and the next `makeStaging` retry
  it; with 1,024 queued paths `makeStaging` throws, so staged imports, exports and restores fail until removals succeed.

### Data health

The Storage › Data health page ([settings](settings-i18n.md#pages)) calls these routes through
`src/ts/storage/dataHealthClient.ts` ([persistence](persistence.md#settings-records)).

- `createDataHealth` in `server/src/data/dataHealth.ts` admits a scan or a repair only outside shutdown, with the
  maintenance gate open and `x-resource-epoch` equal to the store's epoch. A repair also answers 409 while a generation
  job is live (`hasActiveGenerations`, `generationJobs.live()` in `server/src/app.ts`).
- A scan runs on the store's writer connection: `PRAGMA integrity_check(10)`, the chat, order, plugin storage and
  asset-reference checks, and an `lstat` of each referenced file under `save/assets/`. It returns at most
  `DATA_HEALTH_LIST_CAP` findings and counts the rest.
- A repair validates its actions, takes a labeled safety snapshot with `snapshots.snapshotNow` (507 when the disk
  preflight fails), then admits again and answers 409 if `store.writeCount()` moved meanwhile. Nothing awaits between
  that check and the store transaction that runs the actions. Deleted chats and changed orders publish like other
  writes. `remove_orphan_chats` deletes rows directly, without [`beforeChatLoss`](chat-history.md#before-a-loss): the
  safety snapshot holds them. The answer carries the snapshot id and a fresh scan.

### Login flow

1. The tab keeps an ES256 key pair in IndexedDB. `runAuthCheck` in `src/ts/storage/serverAuth.ts` uses `/api/test_auth`
   to decide whether to set the password first or proceed to login. Login validates the P-256 public key before
   registering its hash. A malformed key returns 400.
2. The tab's `createAuth` signs the JWT for authenticated HTTP and WebSocket upgrades. See `verifyJwt`, `failureBodies`,
   and `isAuthorizedToken` in `server/src/routes/auth.ts` for expiry checks and failures.

### Request bodies

`server/src/routes/limitedBody.ts` `limitedBody` and `RequestBodyError` enforce the streaming body limit. A new
self-capping route must install its cap at the required point relative to authentication and join `ownLimit` in
`server/src/app.ts` to bypass the global 100 MiB cap. Read `ownLimit` for the exceptions, including chat trash and
message search, and the route module for its cap.

- Finish reading a capped request before returning a response stream. `limitedBody` can check only the declared length
  when a route skips the body. See [snapshot restore](server-backups.md#limitations) for a route that skips it.
- For partial batch writes and overflow handling, see the `registerStorageRoutes` module header. Batch storage and
  [backup imports](server-backups.md#backup-routes) have different limits.

### Proxying

- The tab's `fetchNative` can use `/proxy2` for a local-network URL. See
  [network clients](network-jobs.md#network-clients) for tab routing and [Proxy routes](#proxy-routes) for server
  admission.
- `createTransport` in `server/src/llm/transport.ts` fetches providers directly. For local OpenAI streams,
  `getLocalNetworkRequestOptions` supplies the profile timeout and the transport consumes `requestTimeoutMs`. A job's
  stream follows the job's [abort and owner-absence rules](server-generation.md#generation-channels).

## State

### Disk layout

Runtime data defaults to `save/`. See `readListenConfig` for the save path and [diagnostics state](diagnostics.md#state)
for its independent directory override. `assets/` is the only storage namespace.

- `server/`: the [auth and push files](#auth-and-push-files).
- `assets/`: the [user files](#user-files).
- `.tmp/`: staged writes and the per-operation export/import/restore staging folders, emptied at startup.
- `cache/thumbnails/`: the [thumbnail cache](#thumbnail-cache).
- `data/resources.sqlite`: [the resource store](server-resources.md#store-tables).
- `backups/`: [resource snapshots](server-backups.md#state).
- `data/generation-jobs.sqlite`: [the job receipts](server-generation.md#job-receipts).
- `data/` also holds [request history](diagnostics.md#state), the [vector cache](memory.md#embedding-processors), the
  [token count cache](tokenizers.md#state), and the [chat history](chat-history.md#state) (`data/chat-history.sqlite`).
  `data/asset-lifecycle.sqlite` is the ledger for the [asset mark](#asset-mark).
- `models/transformers/`: the server's local model files, used by `createTransformers` in
  `server/src/prompt/transformers.ts`. Their LRU budget is 2 GiB (`RISU_TRANSFORMERS_MAX_CACHE_BYTES`); loaded and
  in-flight models are never evicted.

### Auth and push files

- `save/server/password` holds the SHA-256 password digest. See `server/src/routes/auth.ts` `createAuthStore` for
  seeding and damaged-file behavior. Registered keys still work with an empty password file.
- `save/server/known_public_key_hashes.json` holds registered browser keys independently of the password. To revoke
  those keys during a password reset, remove the key file too and restart. See `readKnownPublicKeys` for invalid files.
- `save/server/web_push_vapid.json` and `save/server/push_subscriptions.json` persist the VAPID identity and browser
  subscriptions outside resource backups. Changing the key pair requires browsers to subscribe again.
  `server/src/push/pushService.ts` `createPushService` owns environment overrides, file modes, subscription refresh,
  eviction, and delivery bookkeeping. See [push delivery](network-jobs.md#push-delivery) for re-registration.

### User files

`server/src/routes/storage.ts` `STORAGE_NAMESPACES`, `encodeFileName` and `decodeFileName` define the on-disk mapping in
`save/assets/`. Asset listing, backup asset selection and [sweep](#asset-mark) use this mapping. The flat asset layout
has no reader or migration.

### Thumbnail cache

Derived WebP entries and deterministic original-image decisions survive restart under `cache/thumbnails/`, outside asset
listing, exports, snapshots and restore. See `server/src/http/assetThumbnails.ts` `createThumbnailService` for cache
identity and source-handle ownership, and `removeKey` and `sweep` for cleanup. The default LRU limits are 256 MiB and
4,000 entries, including original-image markers; `maxBytes` and `maxEntries` override them. Mutable storage writes
invalidate that key's entries, and [storage maintenance](#storage-maintenance) repeats the sweep after startup.

### Process memory

- `assetVerification` and `server/src/http/assetLeases.ts` are process-wide. File locks, leases and verification use
  absolute paths, while inlay claims use the inlay ID. A context holds the auth state, rate counters, thumbnail work,
  asset mark's last report and run identity. See [backup state](server-backups.md#state) for export staging,
  [store state](server-resources.md#process-memory) and [job state](server-generation.md#process-memory).
- The [remote-command registry](#remote-command-routes) is process-local. See `createRemoteCommands` for retention and
  retry state and [Presence](live-update-feed.md#presence) for what goes over the socket.

## Coupling

- The runtime stage in `Dockerfile` copies `node_modules` from the production-only `deps` stage. Asset thumbnails use
  the `sharp` binary. If the encoder is unavailable, the asset route redirects to the original.
- The browser signs requests in `src/ts/storage/serverAuth.ts`, reads and writes through the [asset client](assets.md),
  and reaches the [Realm hub](backup-sync-hub.md#realm-access) through `hubURL`. Proxy requests originate in
  [network jobs](network-jobs.md).
- Browsers and the service worker follow the asset route's thumbnail redirects to the original. The page uses the same
  URL-loading path for either result.
- [Resource maintenance](server-backups.md#maintenance) also closes storage mutations. Imports and restores share the
  [content-name verification rule](server-backups.md#backup-and-import-internals) with asset storage.

## Invariants

- Resolve user storage through `decodeKeyHeader` and `resolveStorageKey`. Their hex and filename contracts keep the wire
  key reversible and file names distinct on case-insensitive filesystems.
- A content-addressed asset name is trusted for immutable caching only after its bytes are verified. Asset responses
  open and stat one file handle; thumbnail generation uses that same handle. Keep `/api/asset/*` authenticated and
  preserve its security headers, range, conditional-request, and thumbnail behavior.
- Asset publication and reuse follow the `claimAssetKey` contract in `server/src/routes/storage.ts`, including its
  restore/import exception. See the storage module header for verification and lease renewal on `/api/assets/missing`,
  and `claimInlayId` in `server/src/http/assetLeases.ts` for the inlay handout rule.
- Keep `save/.tmp/` and asset targets on the same filesystem for atomic rename. See `server/src/data/durableWrite.ts`
  for publication and directory sync ordering.
- Auth, push and diagnostics share one `createOrderedWriter` per context. Keep each state change and its durable write
  in the same operation. The auth and push handlers wait for that operation before acknowledging.
- Preserve route status codes, error bodies, and wire spellings, including the `Invaild Path` response. Use
  `readJsonBody` in `server/src/http/body.ts` and preserve its UTF-8 and content-type rules.
- Keep the [four client-IP buckets](#rate-limits) separate. Preserve the Express behavior documented by `compileTrust`
  and `rateLimitKey`.
- Serve the flagged page through `serveCachedIndex` before the static handler and preserve `setCacheHeaders` for the
  other files. `attachWebSocket` dispatches generation and live-update upgrades from one Node listener.
- The server uses one local `save/` directory and one process. Docker persistence depends on the `/app/save` volume;
  removing it loses user data and registered keys.
- Preserve the global cap and route-specific exceptions in [Request bodies](#request-bodies). Keep JSON decoding
  independent of the request charset and leave compressed bodies undecoded.

## Recipes

- Add or rename an API route. Check [shutdown admission](#boot) and [body caps](#request-bodies) in `app.ts`, then
  update `ROUTE_TEMPLATES` in `shared/diagnostics.ts` so the journal can name the route.
- Add a storage operation:
  - Add a route in `routes/storage.ts` with `auth.checkAuth`, the storage limiter, `decodeKeyHeader`, and
    `resolveStorageKey`.
  - Add the matching client function in `src/ts/storage/assetClient.ts`.
- Add a storage namespace: add it to `STORAGE_NAMESPACES`; the client key prefix is the folder name. The folders in
  [Disk layout](#disk-layout) are taken.
- Change auth:
  - Client: `src/ts/storage/serverAuth.ts` (`createAuth`, `checkAuth`, `digestPassword`).
  - Server: `routes/auth.ts` (`verifyJwt`, the `/api/login` route).
  - Verify first run, restart, token expiry, and unknown keys.
- Change thumbnail sizes together in `server/src/routes/storage.ts`, `ThumbnailRequest.size` and `ENTRY_NAME` in
  `server/src/http/assetThumbnails.ts`, and `getThumbSrc` in `src/ts/globalApi.svelte.ts`. The cleanup preview calls
  `thumbnails.get` with its own size in `server/src/routes/assetLifecycle.ts`. See `THUMBNAIL_VERSION` in
  `shared/assetThumbnails.ts` for when to bump it; the browser sends it as `v`, and the asset route answers another `v`
  with `private, no-cache`.
- Change proxy policy: server `server/src/routes/proxy.ts` `registerProxyRoutes`, client `fetchNative` in
  `src/ts/globalApi.svelte.ts`. For local-network classification, edit `shared/localNetwork.ts`, which
  `src/ts/network/localNetwork.ts` re-exports.
- Change packaging: `Dockerfile`, `deploy/docker-compose.caddy.yml`, the README Docker steps, and `package.json`
  `server` together. Any new root folder the server imports at runtime (like `shared/`) needs a `COPY` in the `runtime`
  stage.

## Tests

The focused Vitest files in `server/src/tests/` use the Node environment. See the [test harness](test-harness.md#tests)
for runner and timing rules.

- `testSupport.ts` `createTestServer` is the in-process server for route and lifecycle tests: a temporary root with a
  minimal `dist/index.html`, or a reused one for a restart, with injected kinds, clocks, limits, and services.
  `testRestoreRunner` stages a restore in process, so a gate test starts no worker.
- Remote relay and presence: `pnpm --silent test:agent server/src/tests/{remoteCommands,events}.test.ts`.
  `remoteCommandOptions` injects the clock and caps through `createTestServer`.
- `assetVerification.test.ts` uses injected hashers and latches to hold file reads while fake timers control the queue.
- Boot, auth, limits, and in-process shutdown admission:
  `pnpm --silent test:agent server/src/tests/{app,listenConfig,logLevel,shutdownAdmission}.test.ts`.
- Health probe, data health, and plugin uninstall:
  `pnpm --silent test:agent server/src/tests/{health,dataHealth,pluginUninstall}.test.ts`.
- Process shutdown: `shutdown.test.ts` starts a real Node child and signals it. The whole file is
  [slow](test-harness.md#slow-test-table).
- Storage and HTTP:
  `pnpm --silent test:agent server/src/tests/{assets,assetRoute,assetPreview,assetVerification,assetThumbnails,proxy}.test.ts`.
- Asset mark and sweep: `pnpm --silent test:agent server/src/tests/assetLifecycle.test.ts`. The batch record-cap case in
  `assets.test.ts` and the timed recognizer case in `assetLifecycle.test.ts` belong to the
  [slow tier](test-harness.md#slow-test-table).
- Storage reclamation: `pnpm --silent test:agent server/src/tests/storageGc.test.ts` covers automatic asset reclamation,
  SQLite vacuum, the model and thumbnail cache budgets, and the staging retry queue, beside other areas' cleanup.
  `serverPerfH1.test.ts` covers streamed `/api/write` uploads and the sweep's snapshot inventory cache.
- Web Push: `pnpm --silent test:agent server/src/tests/push.test.ts`. Its fake transport controls subscription delivery
  outcomes.
- Ordered, durable writes: `pnpm --silent test:agent server/src/tests/{orderedWriter,durableWrite}.test.ts`.
- Browser coverage of signed asset URLs, cache reuse and thumbnails is in [asset tests](assets.md#tests). See
  [diagnostics tests](diagnostics.md#tests) and [network tests](network-jobs.md#tests) for their focused commands.
- Not tested: encoded resource IDs through a production reverse proxy.

## Known Hazards

### Limitations

- Directory fsync may be unsupported on a mount (`EINVAL`/`EPERM`); in that case a successful rename or link is not
  guaranteed to survive power loss, for the auth password and known-key files and the push subscriptions too. Decision:
  Server Byte Budgets D7, archive.
- A stalled disk holds a login, a subscription write, a share (its event barrier), and a dispose that waits for them,
  since each owes a durable answer; only the journal's own drain has a deadline (`finish`, 1 s), and its synchronous
  takeover can still block. Neither the queue nor a request is cancelled. A process that ends mid-write leaves a
  temporary file beside its target. Decision: a hung volume already stalls the store's synchronous commits; Docker's
  stop timeout is the bound.
- `orderedWriter` frees a key and its slot only when the write settles, so four stalled keys hold every later auth,
  push, and diagnostics write. The tab's sign-in check gives up at its 20 s step bound, and an admitted registration can
  still land later. Decision: owner, 2026-11-24 (reproduction round): a stalled local file step is not bounded.
- A fresh immutable copy has no `Vary` on auth, so same-origin requests can use the HTTP cache without reaching the
  server, including a plugin's `nativeFetch`. The worker lets ineligible requests pass through unsigned (`public/sw.js`,
  `ASSET_DESTINATIONS`). Reopen only with a new finding. Accepted exposure (owner decision, 2026-10-23).
- Replacing bytes under an already cached immutable content name leaves the browser using the old bytes until eviction.
  Decision: Direct Asset URLs closeout, archive.
- Swept bytes stay in a browser's immutable cache until evicted; browser-only keys are no root. Decision: Asset
  Lifecycle D11, archive.
- In `server/src/data/assetLifecycle.ts`, a `sweep` batch calls `remark` when `store.writeCount()` or the chat history's
  `writeCount()` moved since the scan, so an unrelated committed write or capture triggers it. By default the re-mark
  reads only the changed store, filtered to the batch's names; it never advances the baseline, so each later batch
  re-marks again. It runs synchronously on the serving thread, so every request waits until it finishes. Decision: Asset
  Lifecycle D6 and D13, [archive](../archived-plan/README.md).
- `/api/set_password` and `/api/crypto` are unauthenticated by design and rate limited. A server has one password and
  registered browser keys, not separate users. Decision: Static Audit Fixes Q6 and Server-Owned Data non-goals, archive.
- An asset path lock is held through its write's file steps, and a thumbnail slot (two by default) through its native
  encode, with no caller signal: a second write to the same path or a request for the same thumbnail waits as long as
  the first, and two encodes that never finish hold every thumbnail. Other paths proceed. Decision: owner, 2026-11-24
  (reproduction round): a stalled file step or encode is not bounded.
- JWT validation checks the registered key, ES256, the signature, and `exp`, not issuer, audience, `typ`, or `iat`: the
  browser signs its own tokens and the server issues none. Decision: owner, 2026-11-10 (known-issues review).
- `/hub-proxy` is unauthenticated: the Realm icons load it from `<img>`, which cannot carry `risu-auth`, so anyone who
  reaches the server can read the public hub through it (GET only, rate limited, an allowlist of request headers).
  Decision: owner, 2026-11-10 (known-issues review): the sandbox and `nosniff` headers on its answers are the
  protection.
- `/api/asset/*` verification is in memory and stat-based; it starts empty after restart and cannot detect an outside
  same-size edit that restores the full stat. Decision: owner, 2026-11-10 (known-issues review).

### Gotchas

- Storage namespace folders are trusted: a symlinked `save/assets` directory is followed, although individual file opens
  reject symlinks where the OS supports it.
- Static serving precedes the asset route. A file emitted under `dist/api/asset/` would be served before asset
  authentication and headers. Keep API paths out of the Vite public and build output.
- Reverse proxies must preserve encoded path segments. Decoding `%2F` can split a resource id containing a slash.
- The `Dockerfile` `HEALTHCHECK` fetches plain HTTP from `127.0.0.1:$PORT`. A container that mounts certificates into
  the certificate folder `server/src/main.ts` reads (HTTPS listener), or sets `RISU_HOST` to an address `127.0.0.1` does
  not reach (anything but `127.0.0.1` or a wildcard, loopback `::1` included), reports unhealthy, and the Caddy compose
  service then never starts.
- In `deploy/docker-compose.caddy.yml`, `RISU_SAVE_DIR` is the host folder mounted at `/app/save` (default `save` beside
  the compose file, excluded by `.dockerignore`). The server inside the container does not receive it.
- A data health scan blocks the event loop for its whole run: the integrity check reads the entire resource database.
