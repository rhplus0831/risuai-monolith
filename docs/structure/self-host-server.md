# Self-Host Server (Hono on Node), Docker

## Scope

The Hono/Node process, HTTP middleware, static client, authentication, storage routes, proxy, Web Push, remote-command
relay, TLS, Docker and launch scripts.

- For record routes, use [server resources](server-resources.md#files). For backup and file-import routes, use
  [server backups](server-backups.md#files). For generation jobs, their socket and completion holds, use
  [server generation](server-generation.md). The provider routes belong to
  [LLM requests](llm-requests.md#server-request-layer), and history, diagnostic reports and shares to
  [diagnostics](diagnostics.md).
- The [live-update feed](live-update-feed.md#presence) owns socket presence and addressed notices.
  [Network jobs](network-jobs.md#remote-send) owns the sending and host tabs.
- [Assets](assets.md#scope) owns asset transport on both sides: the asset route, content-name verification, thumbnails,
  and the asset mark and sweep.

## Files

See [Production](build-test-platforms.md#production) for the Node entry command and client build. `server/tsconfig.json`
strictly checks the server and `shared/`.

### Entrypoints and configuration

- `server/src/main.ts` the process entry (HTTP or HTTPS, upgrades, shutdown): `startServer`, `REQUEST_TIMEOUT_MS`,
  `SHUTDOWN_GRACE_MS`, `TRUST_PROXY`.
- `server/src/v8Flags.ts` V8 options that keep Node 24 from crashing while workers run WebAssembly. It is the first
  import of `main.ts`, so they hold for every start command and worker. Its header explains them.
- `server/src/listenConfig.ts` bind, storage, and development-auth settings: `readListenConfig`, `ListenConfig` (`PORT`,
  `RISU_HOST`, `RISU_SAVE_DIR`, `RISU_AGENT_DEV_AUTH_BYPASS`), `isLoopbackHost`, `parsePasswordSeed`,
  `parseAssetClockOffset`. See `parsePasswordSeed` for `RISU_PASSWORD_SHA256`. `--local-only`
  (`pnpm run server:local-only`, `server.sh --local-only`, `server.bat --local-only`) defaults to `LOCAL_ONLY_HOST`.
- `server/src/logLevel.ts` `parseLogLevel`, `applyLogLevel`: `RISU_LOG_LEVEL`. Its header says what each level prints.
  `startServer` applies the level before anything logs, so call sites keep plain `console.*`. Use `console.debug` for
  per-request and per-connection lines, as `checkAuth` in `server/src/routes/auth.ts` does when logging failed JWT
  checks. These lines print only at `debug`.
- `server/src/app.ts` assembles state and routes in `createServerContext` (`RouteLimits`, `attachWebSocket`,
  `startBackgroundTasks`, `beginShutdown`, `dispose`). `server/src/types.ts` defines Hono's `AppEnv`.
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
  `MAX_PUSH_SUBSCRIPTIONS`, `MAX_PUSH_AUTH_FAILURES`. See [completion holds](server-generation.md#completion-holds) for
  deferred job pushes.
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
  modules opt in per answer
  ([measured](../reports/measurements/client/transport-traffic-remediation-2026-12-10.md#http-route-compression-slice-1)).
  Only [chat history downloads](chat-history.md#routes-and-client) and large
  [request details](diagnostics.md#history-and-checked-failures) use `pickEncoding` with `compressedStream`.
- `server/src/http/staticCache.ts` the client and `dist/` caching: `createStaticCache`, `serveCachedIndex`,
  `STATIC_COMPRESSIBLE_EXTENSIONS`.
- `server/src/http/diskSpace.ts` measures available space (`freeBytes`, `ensureFreeSpace`).
  `server/src/http/stagingBudget.ts` reserves it across concurrent [uploads and exports](#staging-capacity).
- `server/src/data/sqliteMaintenance.ts` the [storage maintenance](#storage-maintenance) helpers for SQLite stores:
  `initializeAutoVacuum`, `incrementalVacuum`, `checkpointWal`, `vacuumMetrics`.
- [Diagnostics](diagnostics.md#files) owns request history, the journal, reports, and support shares.
- Packaging: `server/ssl/` generates local certificates; `Dockerfile`, `.dockerignore`, `deploy/`, `server.sh`, and
  `server.bat` define deployment and launch behavior.

### Routes

`createServerContext` in `server/src/app.ts` registers these handlers in order. Check both the middleware and the route
module when changing a path, [body cap](#request-bodies) or [shutdown admission](#boot).

1. `GET`/`HEAD /health` (`server/src/routes/health.ts`) checks `resources.cursor()` before the global body limiter. This
   unauthenticated, unthrottled readiness probe uses `no-store` and answers 503 on shutdown or a closed store.
2. GET/HEAD requests for `/`, `/index.html` and `isClientRoutePath` paths (`shared/routes.ts`,
   [URL routes](app-shell.md#url-routes)) get the flagged client via `serveCachedIndex` in
   `server/src/http/staticCache.ts`.
3. Registered API and proxy routes handle matching requests without probing `dist/`.
4. Remaining GET/HEAD requests fall through to `createStaticCache` and then `serveStatic`.

This guide covers [proxy](#proxy-routes), [push](#push-routes), [remote commands](#remote-command-routes),
[request history and diagnostics](#request-history-and-diagnostics-routes), [chat history](#chat-history-routes),
[auth](#auth-routes) and [storage](#storage-routes) admission. Follow [server resources](server-resources.md#files),
[server backups](server-backups.md#files), [server generation](server-generation.md#files),
[display transforms](cbs-rendering/transforms.md#transform-routes), [live-update feed](live-update-feed.md#files) and
[structured memory](structured-memory/README.md#files) for their route contracts.

- Resource admission includes `server/src/routes/characterTrash.ts` (`CHARACTER_TRASH_PATH`,
  [purge](server-resources.md#character-trash-store-side)), `server/src/routes/characterVersions.ts`
  (`CHARACTER_VERSIONS_PATH`, [versions](server-resources.md#character-version-store-side)) and
  `server/src/routes/ooc.ts` (`OOC_ANSWER_PATH`, [OOC session](ooc-session.md#answer-route-flow)).
- `POST /api/plugins/uninstall` (`server/src/routes/pluginUninstall.ts`, `shared/pluginUninstall.ts`) uses resource
  admission and the authenticated limiter. After JWT, a 16 KiB body cap, the maintenance gate and the epoch,
  [`deletePluginAndOwnedStorage`](server-resources.md#plugin-uninstall-store-side) removes the plugin and, with
  `deleteOwnedStorage`, its owned storage in one transaction. A stale `baseRevision` answers 409.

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
header owns target, auth, and response policy. All three routes strip upstream `Set-Cookie`, `Clear-Site-Data`, `NEL`,
`Report-To`, and `Reporting-Endpoints` so the app retains control of its origin. `/hub-proxy/*` passes the browser's
validators to the hub on its first request, so a hub `304` reaches the browser without a body. `hubHeaders` and
`assetHeaders` share `UNTRUSTED_CONTENT_CSP` from `server/src/http/securityHeaders.ts`. Stored-credential operations use
`server/src/llm/auxOps.ts` ([auxiliary credentials](network-jobs.md#auxiliary-credentials)).

`server/src/http/pluginProxyGuard.ts` (`PluginProxyBlockedError`, `PluginProxyGuardOptions`,
`validatePluginProxyTarget`, `fetchWithPluginProxyGuard`) handles marked plugin requests in the shared `reverseProxy`
handler for both `/proxy` and `/proxy2`. `allowPluginPrivateNetwork` reads `RESOURCE_KIND.pluginPermissions` in
`server/src/app.ts`. See [Proxying](#proxying).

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

`server/src/routes/storage.ts` `registerStorageRoutes` uses `decodeKeyHeader` and `resolveStorageKey` from
`server/src/data/storageKey.ts`. The route module header owns admission, wire keys, body caps, and response policy.

- `GET /api/{read,list}`, `POST /api/write`, and `GET /api/remove` (no product client calls it).
- `POST /api/assets/{write,read,missing}` (`shared/assetBatch.ts` framing; `ASSET_MISSING_PATH`).
- `/api/asset/*` and the cleanup routes `/api/assets/{report,status,preview/*,scan,sweep}`: see
  [server assets](assets.md#server-assets).
- `POST /api/storage/health/{scan,repair}`: `server/src/routes/dataHealth.ts`, `server/src/data/dataHealth.ts`
  (`createDataHealth`, `createDataHealthAdapter`), `shared/dataHealth.ts` (paths, repair actions, report types). They
  use the storage limiter and JWT but are admitted as resource routes. See [Data health](#data-health).

## Flows

### Boot

- `startServer` in `server/src/main.ts` owns listener setup, then upgrade attachment and background task startup.
  Opening the store runs [normalization](server-resources.md#store-open-and-normalization). The context starts the
  [asset mark](assets.md#asset-mark), [storage maintenance](#storage-maintenance), the
  [chat trash purge](server-resources.md#chat-trash-retention), the
  [character trash purge](server-resources.md#character-trash-store-side), and the
  [chat history pass](chat-history.md#flows) after listener setup.
- On SIGINT, SIGTERM, or SIGHUP, `main.ts` calls `beginShutdown` before draining HTTP, then awaits `dispose`. The app
  tracks admitted resource, auth state-write, push state-write, and asset lifecycle handlers before their first await.
  Chat trash, character trash, character versions, the OOC answer, plugin uninstall and data health are resource routes
  for this gate and answer with `no-store`, including on refusal. See
  [shutdown during a restore](server-backups.md#shutdown-during-a-restore) for backup and import behavior.
- Shutdown also refuses transforms, single-file `/api/write` uploads, and credentialed requests to `/proxy` and
  `/proxy2` with 503, `Retry-After: 5`, and `no-store`. Those handlers recheck shutdown after reading the body.
- `privateNoStore` covers legacy storage, batch assets, both proxies, credential writes, auth and backups even on early
  refusals. The `assetLifecycleRoute` check also makes cleanup previews `no-store`. Direct asset URLs and static files
  keep their own cache policies.
- See `dispose` in `server/src/app.ts` for the shutdown order. Diagnostics finish after admitted handlers and queued
  subscription writes settle, while the stores they read are open.
- The browser reads the `serveCachedIndex` flags during [client boot](app-shell.md#boot). A disclosure change needs a
  restart and a page reload. See `serveCachedIndex` for why its ETag includes the flag.

### Storage maintenance

- `maintainStorage` in `server/src/app.ts` runs every fifteen minutes inside `snapshots.exclusive`. It skips a run
  during a restore, during shutdown, or while the previous run is pending, and `dispose` waits for a running pass.
- See `maintainStorage` for the order of its steps. They reach the resource store and request history (vacuum, WAL
  checkpoint, pruning, `reconcilePendingPluginStorageDeletions`), the [thumbnail cache](assets.md#thumbnail-cache)
  sweep, `evictModelCache` in `server/src/prompt/transformers.ts`, and `retryStagingCleanup` in
  `server/src/http/spool.ts`.
- `cleanupStaging` queues up to 1,024 failed removals process-wide. Maintenance and the next `makeStaging` retry only
  queued paths. If the queue remains full, `makeStaging` refuses new staging directories until a removal succeeds.

### Staging capacity

`createServerContext` shares one `createStagingBudget` between [asset uploads](assets.md#file-reads-and-writes) and
[version-2 exports](server-backups.md#archive-export-and-import). Its 16 GiB reservation ceiling is independent of
`RISU_MAX_IMPORT_BYTES` and [request body caps](#request-bodies). A failed disk probe skips the free-space check for
that reservation. A known shortage or a reservation over the ceiling raises `InsufficientStorageError` (507).

- `/api/write` reserves in 4 MiB increments. `/api/assets/write` reserves one whole record at a time and rechecks disk
  space before writing beyond each 4 MiB interval, regardless of body chunk boundaries.
- An export holds capacity for its database copy and output until stream cleanup. A path left behind by a failed cleanup
  stays charged until a later reservation finds it gone.

### Data health

The Storage › Data health page ([settings](settings-i18n.md#pages)) calls these routes through
`src/ts/storage/dataHealthClient.ts` ([persistence](persistence.md#settings-records)).

- `createDataHealth` in `server/src/data/dataHealth.ts` admits a scan or a repair only outside shutdown, with the
  maintenance gate open and `x-resource-epoch` equal to the store's epoch. A repair also answers 409 while a generation
  job is live (`hasActiveGenerations`, `generationJobs.live()` in `server/src/app.ts`).
- Scans and repairs share one scan slot (409 when busy). Each scan starts a cancellable worker
  (`server/src/data/dataHealthWorker.ts`) with a read-only SQLite transaction for `PRAGMA integrity_check(10)` and
  chat/order/plugin checks. File checks use live asset `lstat` calls. The worker handles disconnect or shutdown and
  returns up to `DATA_HEALTH_LIST_CAP` findings with counts for the rest.
- A repair validates its actions and holds both the repair and scan slots from before `snapshots.snapshotNow` (labeled
  safety snapshot, 507 on insufficient space) through the post-commit rescan. Disconnect cancels before the snapshot
  starts and before the transaction. Recheck admission and `store.writeCount()` immediately before writing. A change
  during snapshotting answers 409.
- Deleted chats and changed orders publish like other writes. `remove_orphan_chats` deletes rows directly, without
  [`beforeChatLoss`](chat-history.md#before-a-loss), because the safety snapshot holds them. The answer carries the
  snapshot id, repaired counts, and a fresh scan (or `report: null` with `rescanError` if the post-commit rescan fails).
- The worker and writer share `server/src/data/dataHealthOrders.ts`. Both active and trashed chats belong to
  `chatOrders`. The writer reads only the rows and fields needed for the selected actions. `repair_chat_orders` restores
  missing active or trashed entries without dropping trashed chats.

### Login flow

1. [Boot](app-shell.md#boot) can start the [shared sign-in check](persistence.md#access) before mount. Only a prompt
   waits for the app. `runAuthCheck` in `src/ts/storage/serverAuth.ts` probes `/api/test_auth` with the IndexedDB key.
   `success` skips login, `unset` requires password setup then login, and `incorrect` prompts for login after any clock
   retry. Login validates the P-256 public key before registering its hash (400 if malformed).
2. The tab uses the `Date` header on a completed check to offset its clock for five-minute JWTs. If the check says
   `incorrect` and the clocks differ by at least that lifetime, the tab checks once more before prompting. The
   [asset worker](build-test-platforms.md#direct-assets) learns its own offset from a 401 before its single retry.
3. The tab's `createAuth` signs the JWT for authenticated HTTP and WebSocket upgrades. See `verifyJwt`, `failureBodies`,
   and `isAuthorizedToken` in `server/src/routes/auth.ts` for expiry checks and failures. Each auth store reuses up to
   64 imported public keys. Each request still checks registration, expiration and signature.

### Request bodies

`server/src/routes/limitedBody.ts` `limitedBody` and `RequestBodyError` enforce the streaming body limit. A new
self-capping route must install its cap at the required point relative to authentication and join `ownLimit` in
`server/src/app.ts` to bypass the global 100 MiB cap. Read `ownLimit` for the exceptions, including chat trash and
message search, and the route module for its cap.

- Finish reading a capped request before returning a response stream. `limitedBody` can check only the declared length
  when a route skips the body. See [snapshot restore](server-backups.md#limitations) for a route that skips it.
- `/api/assets/read` and `/api/assets/write` use the global cap. `/api/assets/missing` applies its own 64 KiB cap after
  authentication. See `registerStorageRoutes` for partial writes and overflow, [staging capacity](#staging-capacity) for
  disk reservations and [backup imports](server-backups.md#backup-routes) for their separate limit.
- Credential `PUT` requests to `/api/llm-secrets/*` and `/api/secrets/*` cap JSON at 128 KiB after authentication.

### Proxying

- The tab's `globalFetch` can use `/proxy2` for a local-network URL. Non-plugin `/proxy` and `/proxy2` `POST` bodies
  with a verified outer `Content-Length` over 1 MiB stream upstream via `duplex: "half"`, while smaller or chunked
  bodies buffer with `arrayBuffer()` for `307`/`308` redirect replay; `risu-aux-op` request bodies and inspected
  response bodies assemble chunks into a single allocation via `collectBytes`. See
  [network clients](network-jobs.md#network-clients) for tab routing and [Proxy routes](#proxy-routes) for server
  admission.
- Plugin `risuFetch` requests arrive with outer header `risu-plugin-fetch: 1`, which is stripped before upstream
  dispatch. While `pluginPermissions.allowPrivateNetwork` is false, `fetchWithPluginProxyGuard` validates scheme,
  hostname, and resolved IPs via `isRestrictedNetworkHost` before reading POST bodies, pins each hop's connection to the
  validated IP with a per-hop `undici` `Agent`, and checks up to 5 manual redirects, stripping `authorization`,
  `proxy-authorization`, `cookie`, and common API-key headers cross-origin and returning `403` JSON on
  `PluginProxyBlockedError`.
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
- `cache/thumbnails/`: the [thumbnail cache](assets.md#thumbnail-cache).
- `data/resources.sqlite`: [the resource store](server-resources.md#store-tables).
- `backups/`: [resource snapshots](server-backups.md#state).
- `data/generation-jobs.sqlite`: [the job receipts](server-generation.md#job-receipts).
- `data/` also holds [request history](diagnostics.md#state), the [vector cache](embeddings.md#embedding-processors),
  the [token count cache](tokenizers.md#state), and the [chat history](chat-history.md#state)
  (`data/chat-history.sqlite`). `data/asset-lifecycle.sqlite` is the ledger for the [asset mark](assets.md#asset-mark).
- `models/transformers/`: the server's local model files, used by `createTransformers` in
  `server/src/prompt/transformers.ts`. The [model cache](embeddings.md#embedding-processors) has a 2 GiB LRU budget
  (`RISU_TRANSFORMERS_MAX_CACHE_BYTES`) plus room for one oversized model. Loaded and in-flight models are protected.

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

`server/src/data/storageKey.ts` `STORAGE_NAMESPACES`, `encodeFileName` and `decodeFileName` define the on-disk mapping
in `save/assets/`. Asset listing, backup asset selection and [sweep](assets.md#asset-mark) use this mapping. The flat
asset layout has no reader or migration.

### Process memory

- `assetVerification` and `server/src/http/assetLeases.ts` are process-wide. File locks, leases and verification use
  absolute paths, while inlay claims use the inlay ID. A context holds the auth state, rate counters, thumbnail work and
  [cleanup](assets.md#asset-sweep) report and scan baseline. See [backup state](server-backups.md#state) for export
  staging, [store state](server-resources.md#process-memory) and [job state](server-generation.md#process-memory).
- The [remote-command registry](#remote-command-routes) is process-local. See `createRemoteCommands` for retention and
  retry state and [Presence](live-update-feed.md#presence) for what goes over the socket.

## Coupling

- The runtime stage in `Dockerfile` copies `node_modules` from the production-only `deps` stage. Asset thumbnails use
  the `sharp` binary. If the encoder is unavailable, the asset route redirects to the original.
- The browser signs requests in `src/ts/storage/serverAuth.ts`, reads and writes through the [asset client](assets.md),
  and reaches the [Realm hub](backup-sync-hub.md#realm-access) through `hubURL`. Proxy requests originate in
  [network jobs](network-jobs.md).
- [Resource maintenance](server-backups.md#maintenance) also closes storage mutations. Imports and restores share the
  [content-name verification rule](server-backups.md#backup-and-import-internals) with asset storage.

## Invariants

- Resolve user storage through `decodeKeyHeader` and `resolveStorageKey`. Their hex and filename contracts keep the wire
  key reversible and file names distinct on case-insensitive filesystems.
- Keep `save/.tmp/` and asset targets on the same filesystem for atomic rename. See `server/src/data/durableWrite.ts`
  for publication and directory sync ordering.
- Auth, push and diagnostics share one `createOrderedWriter` per context. Keep each state change and its durable write
  in the same operation. The auth and push handlers wait for that operation before acknowledging.
- Preserve route status codes, error bodies, and wire spellings, including the `Invaild Path` response. Use
  `readJsonBody` in `server/src/http/body.ts` and preserve its UTF-8 and content-type rules.
- Keep the [four client-IP buckets](#rate-limits) separate. Preserve the Express behavior documented by `compileTrust`
  and `rateLimitKey`.
- Preserve [route order](#routes) and `setCacheHeaders` for static files. `attachWebSocket` dispatches generation and
  live-update upgrades from one Node listener.
- The server uses one local `save/` directory and one process. Docker persistence depends on the `/app/save` volume;
  removing it loses user data and registered keys.
- Preserve the global cap and route-specific exceptions in [Request bodies](#request-bodies). Keep JSON decoding
  independent of the request charset and leave compressed bodies undecoded.
- Strip `risu-plugin-fetch` from upstream proxy headers and keep `registerProxyRoutes`'s `allowPluginPrivateNetwork`
  callback reading server-owned `pluginPermissions` so plugins cannot disable `/proxy2` SSRF enforcement.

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
- Change proxy policy: server `server/src/routes/proxy.ts` `registerProxyRoutes`, client `fetchWithProxy` in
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
  `remoteCommandOptions` injects the clock through `createTestServer`. Relay tests set caps directly on
  `createRemoteCommands`.
- Boot, auth, limits, and in-process shutdown admission:
  `pnpm --silent test:agent server/src/tests/{app,listenConfig,logLevel,limitedBody,shutdownAdmission}.test.ts`. Check
  [tab sign-in](persistence.md#tests) and [worker signing](build-test-platforms.md#tests) together after a login or
  clock change.
- Health probe, data health, and plugin uninstall:
  `pnpm --silent test:agent server/src/tests/{health,dataHealth,pluginUninstall}.test.ts`.
- Process shutdown: `shutdown.test.ts` starts a real Node child and signals it. The whole file is
  [slow](test-harness.md#slow-test-table).
- Storage and HTTP: `pnpm --silent test:agent server/src/tests/{assets,proxy}.test.ts` (`proxy.test.ts` also covers
  `/proxy2` plugin SSRF blocking, DNS/redirect checks, and the `allowPrivateNetwork` opt-in). The asset route, preview,
  verification and thumbnail tests are in [asset tests](assets.md#tests).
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
- `/api/set_password` and `/api/crypto` are unauthenticated by design and rate limited. A server has one password and
  registered browser keys, not separate users. Decision: Static Audit Fixes Q6 and Server-Owned Data non-goals, archive.
- JWT validation checks the registered key, ES256, the signature, and `exp`, not issuer, audience, `typ`, or `iat`: the
  browser signs its own tokens and the server issues none. Decision: owner, 2026-11-10 (known-issues review).
- `/hub-proxy` is unauthenticated: the Realm icons load it from `<img>`, which cannot carry `risu-auth`, so anyone who
  reaches the server can read the public hub through it (GET only, rate limited, an allowlist of request headers).
  Decision: owner, 2026-11-10 (known-issues review): the sandbox and `nosniff` headers on its answers are the
  protection.

### Gotchas

- Storage namespace folders are trusted: a symlinked `save/assets` directory is followed, although individual file opens
  reject symlinks where the OS supports it.
- Keep API paths out of the Vite public and build output. Unmatched GET and HEAD requests still fall through to static
  serving, including under `/api/`.
- Reverse proxies must preserve encoded path segments. Decoding `%2F` can split a resource id containing a slash.
- The `Dockerfile` `HEALTHCHECK` fetches plain HTTP from `127.0.0.1:$PORT`. A container that mounts certificates into
  the certificate folder `server/src/main.ts` reads (HTTPS listener), or sets `RISU_HOST` to an address `127.0.0.1` does
  not reach (anything but `127.0.0.1` or a wildcard, loopback `::1` included), reports unhealthy, and the Caddy compose
  service then never starts.
- In `deploy/docker-compose.caddy.yml`, `RISU_SAVE_DIR` is the host folder mounted at `/app/save` (default `save` beside
  the compose file, excluded by `.dockerignore`). The server inside the container does not receive it.
- [Caddy Compose builds](../../README.md#caddy-compose-builds) take fresh Git metadata from explicit build arguments. A
  plain `up --build` ignores saved build IDs so a stale commit cannot suppress normalization after an upgrade.
