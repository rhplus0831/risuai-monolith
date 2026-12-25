# Request History and Diagnostics

## Scope

Start here for request history, job timing and failure alerts, the diagnostic journal, reports, support copies, browser
logging and the traffic meter. Choose the data source by what you need.

- [Server history and Jobs](#history-and-checked-failures) keep request attempts and job outcomes separately.
  [This tab](network-jobs.md#state) shows the live fetch log.
- [Reports](#reports-and-support-copies) combine content-free events across the server, tab and worker. A support copy
  can include captured request content. The [settings report](backup-sync-hub.md#files) is a separate export.
- The [browser log and traffic meter](#browser) are opt-in. The server's
  [console level](self-host-server.md#entrypoints-and-configuration) (`RISU_LOG_LEVEL`) does not gate journal recording.
  `logEvent` prints through `console.error`.

## Files

### History and checked failures

- `server/src/data/requestHistory.ts` `createRequestHistory`, `RequestHistory`: the SQLite/WAL store. Its module header
  and member comments own row lifecycle, limits, pruning, and failure behavior. Wire shapes: `shared/requestHistory.ts`
  (`RequestHistoryRecord`, `RequestHistorySummary`, `RequestHistoryShareResult`).
- `server/src/llm/historyObserver.ts` `createHistoryObserver`: the request layer's per-attempt history and journal
  observer.
- `server/src/diagnostics/log.ts` `logEvent`, `formatLogEvent`, `recordSafely`, `errorFields`: checked console and
  runtime journal events. For job failure attribution, see `markFailure` in `server/src/jobs/generationJobs.ts` and
  `runPromptJob` in `server/src/prompt/runner.ts`.
- `server/src/routes/requestHistory.ts` `registerRequestHistoryRoutes` documents query shapes, status codes and write
  order. Client entrypoints in `src/ts/network/requestHistory.ts`: `listRequestHistory`, `readRequestHistory`,
  `deleteRequestHistory`, `shareRequestHistory`, `listRequestHistoryShares`, `RequestHistoryError`,
  `listRequestHistoryJobs`, `readRequestHistoryJob`. Lists and request details negotiate zstd or gzip through
  `server/src/http/compressedJson.ts`. A single job uses ordinary JSON.
- When total `record.bytes` reaches `REQUEST_HISTORY_STREAM_BYTES` and the row has exchanges, `detailResponse` streams
  one exchange per turn from one SQLite snapshot. UTF-8 bodies and responses are decoded as each exchange drains. A
  large prompt alone still uses `compressedJson`.
- `server/src/data/promptSnapshots.ts` `createPromptSnapshots` keeps the redacted wire body, usage and cost of chat
  sends for `src/lib/Others/PromptCacheInspectorModal.svelte`, even with history content capture off. See its header for
  limits. Store whole character and chat ids, since the per-chat list, delete and prune match them exactly.
  `orderChatSnapshotItems` in `server/src/routes/promptSnapshots.ts` lists replies in transcript order and places
  detached snapshots among them by time.
- `extractPromptSnapshotCachePlacement` (`shared/promptSnapshots.ts`) projects each reply's stored report, so a row
  shows the values its send had. Its `dynamic` field is `dynamicSlotFigures`, the context meter's own figures, which the
  inspector renders with `DynamicSectionDetails.svelte` and marks in the overview when the section was compacted.
- In the inspector, long-term memory, lorebook mode, provider cache reads and writes, and the first break carry tooltips
  saying what each means. A row without usage says so instead of showing a cache figure, and the overview shows its sums
  as unknown without any usage, with their coverage when only some replies had it.
- Costs come from `calculateGenerationCost` in `shared/llm/pricing.ts`. `createLlmRequests` adds up the price of each
  exchange, because some models charge more for a long prompt. It prices Custom API (`reverse_proxy`) requests by
  `profileId` via `reverseProxyProfilePrices` over `modelProfiles`; valid input+output rates record
  `pricingSource: "custom"` over `providerCostUsd`, while unpriced ones skip catalog estimation. The snapshot chat list
  keeps stored `cost` and prices uncosted `reverse_proxy` rows via `matchReverseProxyProfileRates`, leaving ambiguous
  multi-rate matches uncosted.
- A row of that list shows its own request's figures. The totals take each reply's sum over its requests, its other
  versions and its [discarded replies](chat-metadata.md#messages).
- `shared/promptCacheDiff.ts` `analyzePromptCacheDiff` finds where a request's body first differs from the last one's.
  It reports `context_trimmed` only if the segments at the first difference are both turns. If a model, tools or system
  segment differs first, that is the cause even when turns were dropped too.
- The diff compares kind, role and text, so a moved `cache_control` marker ends no shared prefix. `matched` rows and
  `cacheablePrefixTokens` are estimates from the bodies. Only the provider's usage is a hit: `cache_hit` needs a
  reported cache read, `prefix_matched` is the same match without usage, and `cache_breakpoint_changed` means no target
  marker stands at or behind the baseline's first.
- Every parser in `shared/llm/usage.ts` sets `cacheReadReported`: `false` when OpenAI or Anthropic usage has no cache
  read count, `true` otherwise and always for Gemini, which omits a 0. `mergeTokenUsages` is `true` only when every
  exchange is. `reportsCacheRead` gates every cache figure and reads usage stored before the mark as counted only with
  reads above 0. Without a count `cacheHitRate` is null, the diff calls a match `prefix_matched`, totals skip its reads
  (`turnsWithCacheReport`) but keep its writes, and the UI shows it as unknown.
- Job timings: `server/src/jobs/jobTiming.ts` `createJobTiming` and `meteredDeps`. See `timings` in
  `server/src/jobs/generationJobs.ts` for registry integration and `shared/requestHistory.ts` for `RequestHistoryJob`,
  `RequestHistoryJobTiming`, `parseJobTiming`, and `REQUEST_HISTORY_JOB_METERS`.

### Journal, reports, and support copies

- `shared/diagnostics.ts`: event kinds, field allowlists, meanings and emitters, projections, stack checks,
  `DIAGNOSTIC_EVENT_KINDS`, `projectDiagnosticEvent`, `projectBrowserEvent`, `projectServerEvent`, `isJobFailureEvent`,
  `isDiagnosticErrorEvent`, `sanitizeStack`, `ROUTE_TEMPLATES`, and `DiagnosticsState`.
- `server/src/diagnostics/journal.ts` `createDiagnosticsJournal`, `DiagnosticsJournal`: the folder, queued writes, state
  publications, terminal fence, durability, and trust rules; its contract also covers the server's event ring.
- Server emitters: jobs in `server/src/jobs/generationJobs.ts`, requests in `server/src/llm/historyObserver.ts`, HTTP,
  `boot`, `shutdown` and maintenance in `server/src/app.ts`, the restore and import `LIFECYCLE_PHASES` in the backup and
  import routes under `server/src/routes/`, push in `server/src/push/pushService.ts` and command relay transitions in
  `server/src/remoteCommands.ts`.
- `server/src/diagnostics/log.ts` defines `logEvent` for runtime events, `recordSafely` and `installFatalDiagnostics`.
  After creating the server context, `server/src/main.ts` calls `installFatalDiagnostics` once. Its
  `uncaughtExceptionMonitor` calls `recordFatal` synchronously for uncaught exceptions and fatal unhandled rejections,
  preserving Node's default crash handling. The server's `error` listener calls `recordFatal` separately.
  `server/src/app.ts` records disposal failures.
- For remote sends and reloads, see `record` in `server/src/remoteCommands.ts` and `SCHEMAS.remoteCommand` in
  `shared/diagnostics.ts` for the relay data the journal accepts.
- `server/src/diagnostics/share.ts` `createRequestShares`: support-copy content, redaction, ordering, and synchronous
  lifetime.
- `server/src/routes/diagnostics.ts` `registerDiagnosticsRoutes`: `GET /api/diagnostics` reads memory;
  `POST /api/diagnostics/report` accepts `canonicalDiagnosticReport`.

### Browser

- `src/ts/diagnostics/collector.ts` `startDiagnosticsCollector`, `recordClientEvent`, `flushClientDiagnostics`,
  `clientDiagnosticEvents`: this tab's ring, session mirror, fetch wrapper, and window listeners.
- `src/ts/diagnostics/browserLog.ts` `startBrowserLog`, `recordBrowserLog`, `setBrowserLogEnabled`: the opt-in browser
  log of console output, toasts, and error alerts, with their text, in IndexedDB. `src/main.ts` starts it after the
  collector; `alertToast` and `errorAlert` in `src/ts/alert.ts` record into it. The module header owns the switch,
  console wrapping, flush, masking, and limits. `src/lib/Setting/Pages/Advanced/BrowserLogPanel.svelte` controls
  recording, Download and Clear.
- `src/ts/diagnostics/debugLog.ts` `debugLog`, `setDebugLogEnabled`: the opt-in debug console output. The module header
  owns the switch and what stays on `console.warn` and `console.error`. Its checkbox is in `BrowserLogPanel.svelte`.
- `src/ts/diagnostics/consoleOutput.ts` formats, masks and bounds browser log entries and production console output. The
  [client build](build-test-platforms.md#config-files) keeps app warnings, errors, status and the explicit `console.log`
  sites listed in `vite.config.ts` (`logSites`). Review that list when moving a site.
- `src/ts/diagnostics/trafficMeter.ts` `startTrafficMeter`, `meterFetch`, `meterSocketFrame`, `meterFeedFrame`,
  `noteBatchSplit`, `trafficGroup`, `summarizeTraffic`: the opt-in traffic meter, this browser's bytes by route template
  or frame kind as daily rows in IndexedDB. The module header owns what is counted and where, the keys, the groups, and
  the limits. `src/lib/Setting/Pages/Advanced/TrafficPanel.svelte` owns the switch, period totals, Download and Clear.
- The collector's fetch wrapper, `src/ts/network/eventFeed.ts`, `src/ts/network/generationJobs.ts`, `batchBody` in
  `src/ts/storage/resourceSync.svelte.ts` and `public/sw.js` feed the [traffic meter](#browser-diagnostics-and-traffic).
- Browser emitters record through `recordClientEvent`. See the phase constants in `shared/diagnostics.ts` for meanings:
  - `jobLink`: `src/ts/network/generationJobs.ts` and `src/ts/process/serverCommands.ts`; `feed`:
    `src/ts/network/eventFeed.ts`; the stale and connect deadlines are in `src/ts/network/socketLiveness.ts`.
  - `sync`: `src/ts/storage/resourceSync.svelte.ts` and `src/ts/bootstrap.ts` for the save loop and reloads. See
    `SYNC_PHASES` for draft journal and recovery emitters.
  - `serviceWorker`: `src/ts/bootstrap.ts`. For `bootCache`, see `BOOT_CACHE_PHASES` and the
    [boot cache](resource-sync.md#boot-cache).
  - `notice`: see `NOTICES` for the job, reload, and transform sites.
  - `push`: `src/ts/network/pushNotifications.ts` records `dismissedByPage`. See `BROWSER_PUSH_PHASES` for the window
    and worker record meanings and `public/sw.js` `showPushNow` for display decisions.
- `src/ts/diagnostics/report.ts` `createDiagnosticReport`, `readServerDiagnostics`, `saveDiagnosticReport`;
  `src/ts/diagnostics/workerRecords.ts` `readWorkerRecords`; `shared/diagnosticsReport.ts` `buildDiagnosticReport`,
  `canonicalDiagnosticReport`, `projectDiagnosticsState` own the report format and projections;
  `src/lib/Setting/Pages/Advanced/DiagnosticsPanel.svelte` is Settings → Advanced → Developer & diagnostics.
- `src/ts/diagnostics/jobDebugInfo.ts` `jobDebugInfo`: the "Copy debug info" text of a failure alert.
- `src/lib/Others/RequestLogs/RequestLogsPopup.svelte` (`alertRequestLogs`): the tabs and their job filter. See
  `src/lib/Others/RequestLogs/ServerRequestHistory.svelte` for the durable viewer and sharing.
  `src/lib/Others/RequestLogs/TabRequestLogs.svelte` reads `getFetchLogs`. Both request tabs use
  `src/lib/Others/RequestLogs/LogField.svelte` and `src/lib/Others/RequestLogs/requestLogView.ts` for paged fields and
  copying.
- `src/lib/Others/RequestLogs/ServerJobHistory.svelte`: the Jobs tab. `src/lib/Others/RequestLogs/JobTimeline.svelte`:
  the shared job timing view. `src/lib/Others/RequestLogs/chatLabel.ts` `historyChatLabel`: a row's chat name.

## Flows

### Request capture and job timing

Each admission in `server/src/llm/requests.ts` gives `createHistoryObserver` one request id. One row can cover several
provider exchanges.

| Path                                                                              | History for outer retries                              | [Tab log events](network-jobs.md#state)  |
| --------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------- |
| Generation job through `server/src/lua/bindings.ts`                               | A new `runInJob` row per attempt under the same job id | None                                     |
| Ordinary `/api/llm/request`                                                       | Each retry in the tab calls `start` again              | Enabled independently of history capture |
| [Direct OOC](ooc-session.md#answer-route-flow) through `server/src/routes/ooc.ts` | One `start` row across `requestChatDataOuter` attempts | Suppressed by `emitFetchLogs: false`     |

- `begin` samples content capture. `describe` adds model and interception metadata. With capture on, `setPrompt` stores
  redacted JSON. Once the store holds 32 exchanges, subsequent exchanges take the summary path and `countOverflow`
  increments the exchange count.
- With capture on or off, the observer tracks HTTP status and original byte counts. On error, `providerCodeOf` reads the
  last response after redaction, even in summary mode. `finish` writes history before the content-free `request` event.
- The registry writes a `running` history row before it starts the runner. `createGenerationRunner` in
  `server/src/jobs/commandRunner.ts` wraps the runner's script, token, and embedding services with `meteredDeps`. The
  registry records stage changes and finalizes timing before writing the job row and journaling the terminal event. Each
  meter counts overlapping calls once for elapsed time. Different meters can overlap.
- Job timings cover admitted previews, early failures, and aborts even without a request. Translation runs and detached
  memory tasks can group request rows, but have no registry job row. See `SHARE_JOB_ID` for accepted group IDs.
- The journal's terminal `job` event carries `jobTimingTotals` from the same timing the registry writes to SQLite.
  Reports and support `events` can retain those totals even if the job row is pruned. A support copy's `job` holds the
  retained timing and outcome projection, or null when that row is absent. See `shareChunks` in
  `server/src/diagnostics/share.ts`.

### Failure alerts and the history viewer

- For ordinary non-abort failures, `reportEnd` in `src/ts/process/serverCommands.ts` routes `jobErrorText` to the Remote
  Host sender when collecting reports. Otherwise `alertJobError` in `src/ts/alert.ts` adds the job's failure fields to
  the alert. Maintenance and caller-handled errors have separate paths.
- `src/lib/Others/AlertComp.svelte` calls `jobDebugInfo` for Copy debug info. Open in request history passes the job id
  through `alertRequestLogs`. Jobs sets the same filter through Show its requests. Both tabs use `JobTimeline`. Server
  history fetches timing separately and ignores results for a superseded filter or unmounted view.
- `RequestLogsPopup.svelte` retains the job filter across tabs. Switching away unmounts the viewer and clears its
  [detail cache](#viewer-and-browser-storage). Changing filters inside Server history keeps the cache and the list of
  support copies.

### Reports and support copies

- `createDiagnosticReport` combines checked server events and state with this tab's ring and worker push records. A
  failed server read still leaves the browser report. Worker read failures count as one omitted event. See
  `SERVER_PUSH_PHASES` and `BROWSER_PUSH_PHASES` for delivery, display and page events.
- Only Save submits the displayed report to `registerDiagnosticsRoutes` for canonical validation and persistence.
  `saveDiagnosticReport` bounds the whole save, including auth and the response body. A timeout after dispatch leaves
  the outcome unknown. Do not retry automatically.
- `ServerRequestHistory.svelte` shares or withdraws by job id for grouped requests, otherwise by request id.
  `registerRequestHistoryRoutes` waits for earlier journal appends before sharing and rechecks shutdown and store
  availability before taking a synchronous snapshot. See `createRequestShares` for content and
  `REQUEST_HISTORY_SHARE_OLDER_COPIES_REMAIN` for failed cleanup.
- Shared for support lists files independently of SQLite. After request pruning, withdraw from that list while the
  history store is available. Delete all removes every support copy before clearing requests and jobs.

### Browser diagnostics and traffic

- On self-hosted boot, `src/main.ts` starts the collector, browser log and traffic meter in order before importing the
  app and boot data. The collector calls the original fetch once. It observes same-origin API failures at response time
  and passes dispatched requests to `meterFetch`, except those with a signal already aborted.
- `syncWorkerMeter` sends `risu-traffic-meter` to the controller at boot, on switch changes and on replacement. A
  [restarted worker](build-test-platforms.md#direct-assets) initially reports `risu-traffic` to one window. A page with
  metering off and a confirmed shared off switch tells it to stop again.
- For direct assets under worker control, count element loads from worker reports and page fetches or XHR from the
  page's Resource Timing entries. See `workerAnswers` for attribution and `noteBatchSplit` for uploads combining records
  and chats.

## State

### History storage and limits

- Request history lives at `data/request-history.sqlite` under the configured save directory, separate from resources.
  It survives restore, import, and maintenance. A missing `providers.requestHistoryContent` field reads as off, so a new
  install records summaries only; installs whose stored record already holds `true` keep capturing. `server/src/app.ts`
  wires `RISU_REQUEST_HISTORY_MAX_BYTES` and the provider settings. See `createRequestHistory` for the store's row and
  byte limits.
- At reopen, pending requests and running jobs become `interrupted`. `createRequestHistory` adds `jobs` and
  `interceptions` to older schemas and upgrades both lists' single and paired chat indexes to skip missing ids and use
  SQLite rowid for paging.
- Version 1 keeps existing inline prompts in `requests`. New prompts live in `request_prompts` so summary updates avoid
  rewriting them. Their bytes still count toward each request and deleting the request removes its prompt. Details and
  shares read both formats. A downgraded server can display only inline prompts.
- `pruneTo` in `server/src/data/requestHistory.ts` checks the request and job tables independently. Each gets the full
  row and byte caps. Pruning one can leave the other intact. Logical bytes exclude indexes and WAL. `server/src/app.ts`
  caches the row cap until a providers write or epoch change. Both invalidate it immediately and call `pruneNow`
  (deferred after an epoch change). [Storage maintenance](self-host-server.md#storage-maintenance) also prunes, vacuums
  and checkpoints the file.
- The `interceptions` count from `requestChatDataMain` is summary metadata. It survives disabled content capture and
  goes into support shares. The viewer's expanded row shows a positive count as "Inserted prompts".

### Journal and support files

- The diagnostics root defaults to `diagnostics/` under the configured save directory. `RISU_DIAGNOSTICS_DIR` resolves
  against `rootDir`, so an absolute path or `..` can place it elsewhere. `RISU_DIAGNOSTICS_MAX_BYTES` sets the day-file
  cap. See `DIAGNOSTICS_MAX_BYTES` and `createDiagnosticsJournal` in `server/src/diagnostics/journal.ts` for the default
  and the file and ring rules.
- `GET /api/diagnostics` builds state on demand and reads the ring even when the folder cannot be written. The ring can
  hold events restored from the last process ahead of the new `boot` marker. The previous state is a separate file on
  disk. See `restore` and `keepPreviousState` in `server/src/diagnostics/journal.ts`.
- `server/src/app.ts` records HTTP responses when the status is at least 400 or the duration rounded to the nearest
  millisecond exceeds `HTTP_SLOW_MS` (5,000 ms). Timing ends when the response is ready, before a streamed body drains.
- The server journal samples up to 12 HTTP 4xx responses per rolling minute across all routes, including misses. The
  ring keeps at most 30 of these samples among its 300 events, including on restart. If the day files and queued writes
  would exceed half the disk budget, the journal skips the sample's disk write and keeps it in the ring. Other events
  use the full budget. The `dropped` count still measures queue overflow.
- The diagnostics directory's `shared/` files are authoritative for existing support copies. `sharedAt` on a request row
  is a viewer mark. `reconcileShares` in `server/src/diagnostics/journal.ts` keeps only a target's newest copy at
  creation and after a share.

### Viewer and browser storage

- `ServerRequestHistory.svelte` caches up to 8 ended request details for 60 s from each read, 4 MiB total
  (`detailCache`). Expansion checks `summaryFingerprint` and expiry. Collapsing a row aborts its detail read. Filter
  reset, Delete all and unmount stop all detail reads. Share and withdrawal evict affected ids and block pending reads
  from caching them.
- `readRequestHistory` measures the uncompressed JSON response via `onBodyBytes` before parsing, only when the listed
  row could fit. The cache checks both stored and response bytes, including JSON overhead, without serializing the
  record again.
- `LogField.svelte` renders large fields one plain-text page at a time (`LOG_FIELD_PAGE_SIZE` in `requestLogView.ts`).
  Copy uses the entire stored field, including off-screen pages.
- The tab mirrors its ring to `sessionStorage` (`src/ts/diagnostics/collector.ts`). `public/sw.js` writes push records
  in IndexedDB for `src/ts/diagnostics/workerRecords.ts`.
- Browser log entries and traffic counts live in separate IndexedDB databases outside reports. Their switches and the
  debug switch (`DEBUG_LOG_ENABLED_KEY`) use `localStorage`. The meter follows other tabs' `storage` events. The log
  reads its switch at boot. Debug output checks its own on first use. See `browserLog.ts` and `trafficMeter.ts`.

## Coupling

- [LLM requests](llm-requests.md#server-request-layer) covers observer lifecycle, and
  [LLM credentials](llm-credentials.md#redaction) covers redaction before history writes. Follow
  [response checks](llm-requests.md#limitations) when a successful request row belongs to a failed job.
- [Self-host server](self-host-server.md#request-history-and-diagnostics-routes) owns admission, and its
  [boot flow](self-host-server.md#boot) orders the journal's final publication before store closure.
- Follow [app boot](app-shell.md#boot) for collector startup, [job recovery](network-jobs.md#job-recovery) for job
  follows, and [push delivery](network-jobs.md#push-delivery) for subscription and delivery behavior.
- [Memory](memory.md#background-memory-task) owns detached tasks. `createMemoryTaskHost` in
  `server/src/prompt/memory/memoryTaskHost.ts` documents their separate request-history grouping and task failures.

## Invariants

- Keep journal events and reports content-free through `projectBrowserEvent`, `projectServerEvent`, and
  `canonicalDiagnosticReport`. The browser log holds text, so keep it out of reports and off unless the user turns it
  on. Preserve report v1 compatibility as documented in `shared/diagnosticsReport.ts`.
- Route client traces of prompt, reply, request or response bodies, files and parsed values through `debugLog`. Failures
  keep `console.warn` and `console.error`. Reserve `console.log` for requested output from `test_lorebook`
  (`src/ts/process/command.ts`), plugin `log()` and chat-instance `alert` (`src/ts/plugins/apiV3/v3.svelte.ts`) and the
  develop-mode recorder (`src/ts/plugins/apiV3/developMode.ts`).
- Key a traffic row by a route template or a known frame kind only, never by a path, an id, or a frame's text.
- Content capture is sampled per request. Turning it off preserves earlier rows and still keeps bounded redacted errors
  in history. Support copies of those new rows carry summaries only. Plugin consent for the tab log grants access only
  to that log.
- `shared/logRedaction.ts` names the masked headers (`SECRET_HEADERS`) and query parameters (`SECRET_QUERY_FIELDS`, and
  any name containing a word of `SECRET_QUERY_NAME`) and removes URL userinfo. Server capture and support copies use
  these rules through `server/src/llm/redact.ts`. Tab request logs reuse the shared helpers.
- A file that leaves the app does not mask addresses by name, since a key can have any name. The RisuAI-compatible
  export without keys cuts them with `shortenAddress` and `shortenMcpAddress` in the same module. The settings report
  (`buildSettingsReport`) has none.
- Add a new credential name to those lists and to `src/ts/diagnostics/consoleOutput.ts`. Console and browser log text
  gets the shared URL masking, but JSON fields in that text match only the module's own `SECRET_PATTERNS`. The names of
  object fields and string-keyed `Map` entries match only `isSecretKey` (`SECRET_HEADERS` plus its own names). A new
  name in `SECRET_QUERY_FIELDS` also changes the [custom embedding digest](embeddings.md#embedding-credentials) of a URL
  carrying it, so its vectors are computed again. `SECRET_QUERY_NAME` has no such effect.
- Preserve JWT, the shared limiter, `no-store`, and shutdown admission for history and diagnostics, which remain outside
  the resource epoch and maintenance gates. See `registerDiagnosticsRoutes` and `registerRequestHistoryRoutes` for the
  write rechecks.
- Preserve the trust rules and terminal fence documented by `createDiagnosticsJournal`, including the synchronous fatal
  path in `recordFatal`. The server boot and disposal order is in [self-host server](self-host-server.md#boot).
- A diagnostics-only sftp account is the support-access boundary: restrict it to this folder and prevent access to
  `save/data/` or the wider `save/`. The app creates no sftp account/chroot. Support copies require explicit user action
  and retain `createRequestShares`' redaction/write/mark/remove ordering.

## Recipes

- Investigate a failure through the job filter and Copy debug info. Use Advanced → Requests & tools for capture and row
  count. The settings entries are in `src/ts/setting/advancedSettingsData.ts`.
- Collect a report through Settings → Advanced → Developer & diagnostics. Follow `DiagnosticsPanel.svelte` and
  `saveDiagnosticReport` for report actions and save outcomes.
- Use Share for support, Update share and Withdraw share in the expanded request. See
  [reports and support copies](#reports-and-support-copies) for grouping and withdrawal after pruning.
- Configure sftp for only the resolved diagnostics directory, with group read access compatible with the file modes. In
  Docker, map the actual diagnostics directory and verify the restriction from that account.
- Add a diagnostic kind/field in shared projection/validation, the emitting source, report canonicalization if
  applicable, and focused tests. For a new or changed route, update `ROUTE_TEMPLATES` with the registered template and
  check matching order in `apiRouteTemplate`. `server/src/tests/diagnostics.wiring.test.ts` fails when a registered
  route is missing from it.

## Tests

- Server Vitest:
  `pnpm --silent test:agent shared/tests/diagnostics{,Report}.test.ts server/src/tests/{requestCapture,requestHistory,requestHistoryRoutes,requestHistoryJobs,jobTiming,requestShare,diagnostics,diagnostics.wiring,logEvent,push}.test.ts`.
  See [ordered writer tests](self-host-server.md#tests) for the shared scheduler.
- Request history tests use real SQLite. `server/src/tests/requestHistoryFixture.ts` builds admission metadata and
  updates the providers record through the resource routes. Its `createCommandJob` seeds a bound chat and submits its
  current revision to `/api/generations` for history and diagnostics tests.
- `server/src/tests/diagnosticsHarness.ts` opens journals with a controlled clock and temporary directories. Journal
  tests inject filesystem and writer behavior to control I/O failures and ordering. `shutdownDuringBodyRead` starts
  shutdown on the first body read, then releases a valid report or share request.
- `diagnostics.wiring.test.ts` controls `performance.now` for a streamed 200. The journal skips the response at 5,000.25
  ms and records an `http` event at 5,000.5 ms with `durationMs` 5001 before the body drains.
- `server/src/tests/promptRunner*.test.ts` checks timing through the real send runner.
  `server/src/tests/oocRoute.test.ts` drives direct OOC retries with a fake provider.
- Browser Vitest:
  `pnpm --silent test:agent src/ts/diagnostics src/ts/network/{pushNotifications,generationJobs}.test.ts src/ts/process/serverCommands*.test.ts src/ts/storage/tests/resourceSyncDiagnostics.test.ts`.
- Worker push records and `src/ts/diagnostics/browserLog.test.ts` use fake IndexedDB. Include alert helper entries and
  worker reports with `pnpm --silent test:agent src/ts/alertBrowserLog.test.ts src/ts/sw.{share,traffic}.test.ts`.
- `src/ts/diagnostics/productionConsole.test.ts` builds an in-memory client with the real Vite config and a probe plugin
  host to check masking and opt-in logging after stripping.
- `src/ts/diagnostics/trafficMeter.test.ts` uses fake IndexedDB, a stubbed `PerformanceObserver`, and a fake worker
  container; `src/ts/sw.traffic.test.ts` covers the worker's report. `src/ts/diagnostics/tests/trafficMeterMock.ts` is
  the typed meter double of the tap sites' tests (the collector, both sockets, the save adapter).
- `src/ts/diagnostics/tests/collectorMock.ts` is the typed collector double used by browser emitters' tests.
- UI Vitest:
  `pnpm --silent test:agent src/lib/Setting/Pages/Advanced/{DiagnosticsPanel,BrowserLogPanel,TrafficPanel}.test.ts src/lib/Others/RequestLogs/Server{RequestHistory,JobHistory}.test.ts`.
  The panels mount with mocked report and history clients.
- Run `pnpm --silent test:agent src/ts/network/requestHistory.test.ts src/lib/Others/RequestLogs/LogField.test.ts`. The
  transport test stubs `authFetch`.
- `LogField.test.ts` stubs `copyText` to control clipboard feedback.
- The slow crash test calls `installFatalDiagnostics` directly in fresh Node processes. It checks stderr, exit code 1,
  sanitized events and final state, including queued events when the asynchronous writer stalls. Run
  `pnpm --silent test:agent --tags-filter=slow server/src/tests/diagnosticsCrash.test.ts` (see
  [test-harness](test-harness.md#recipes)).
- E2E: `e2e/settingsPages.spec.ts` opens Advanced settings and its accordions with page-error checks.
  `e2e/settingsSpacing.spec.ts` checks the history settings and Diagnostics panel item layout.
- Not tested end to end: report actions, the viewer's job filter, failure alert buttons, copy-failure feedback, and the
  traffic meter's worker-reported asset loads in the built app. No automated test covers production Docker+sftp
  isolation, pulling and withdrawing a shared job, or saving a phone browser report.

## Known Hazards

### Limitations

- See `createRequestShares` for which credentials and encodings the second redaction can catch. Decision: the Request
  History and Diagnostics plan (`ab11ea9d0`, [archive](../archived-plan/README.md)).
- Auxiliary `/proxy2` operations are outside durable LLM history; failures can appear as checked HTTP diagnostics.
  Decision: Out of scope of the Request History and Diagnostics plan (`ab11ea9d0`,
  [archive](../archived-plan/README.md)).
- A plugin iframe's runtime faults are outside the window collector. Decision: Out of scope of the Request History and
  Diagnostics plan (`ab11ea9d0`, [archive](../archived-plan/README.md)).
- `writeAtomic` and `eventsFor` run on the serving thread. `SHARE_MAX_BYTES` bounds stored row bytes, while the share
  also reads events and writes and syncs the copy. See `saveDiagnosticReport` for a dispatched save whose outcome is
  uncertain. Decision: a share stays one synchronous step, since an await inside it lets a withdrawal be undone;
  asynchronous copies would need a queue across a whole share (`server/src/diagnostics/journal.ts`).
- Request history keeps these trade-offs (decided with the Request History and Diagnostics plan, `ab11ea9d0`,
  [archive](../archived-plan/README.md); recorded by Found Issues Clearance, owner, 2026-11-09):
  - Store: an invalid `firstByte` or `completedAt` time falls back to `now()`; `setShared` returns the matched count,
    not the changed count; a missing JWT answers 400, not 401 (server-wide). The viewer (`src/lib/Others/RequestLogs/`)
    keeps a list row's old summary after re-expanding it loads a fresh detail, until the list reloads.
  - Structured failures: a memory request failure surfaced by prompt assembly is `assembly` with no `requestId`. An
    [OpenAI Responses stream error](llm-requests.md#limitations) fails the stream. Its provider code depends on
    `providerCodeOf` recognizing an error in the captured response. `APP_PATH` (`server/src/diagnostics/log.ts`) would
    accept a `node_modules/*/shared/*.ts` frame.
  - Journal: the journal has no `script` event for a swallowed Lua or trigger failure. See `createDiagnosticsJournal`
    for the stray-entry trust rules and `startServer` in `server/src/main.ts` for the caught startup fault boundary. One
    failed state write can count two failures.
  - Browser collector: see `browserStack` for frame trust and parsing. V8 `at async <url>` frames are dropped (`FRAME`
    in `shared/diagnostics.ts`). `foldTarget` can independently fold alternating `hidden` and `visible` phases within
    its event and time bounds. A folded event keeps its first `at`.
  - Reports: see `canonicalDiagnosticReport` and the module header in `shared/diagnosticsReport.ts` for shape and
    catalog checks. `saveReport` succeeds after a landed write even if pruning fails. The journal counts the failure.
  - Shares: boot leaves `sharedAt` marks as stored. Withdrawal is idempotent. Marks stay if `deleteAll` fails after the
    copies were removed. `eventsFor` does not detect pruned day files. See `createRequestShares` for retired keys and
    expired tokens.
- See `REQUEST_HISTORY_JOB_METERS` for what the wall-time meters include. Vector cache reads and CBS on the main thread
  have no meter. Formatting between the memory step and the request is part of the second `preparing` span. Decision:
  owner, 2026-11-26: the four stages first, with only the meters that are cheap to take.
- Both sockets' protocol number reaches only the server console at the debug level (`RISU_LOG_LEVEL=debug`;
  `[Live-update socket] proto=…`, `[Generation socket] proto=…`): the Diagnostics events (`DIAGNOSTIC_EVENT_KINDS`,
  `shared/diagnostics.ts`) and `logEvent` carry none, so a protocol floor decision would read console logs. Decision:
  Found Issues Clearance Q8 (owner, 2026-11-09): no floor is planned.
- Daily event appends are unsynced, so a power loss can lose recent events. See `publishState` and `writeAtomic` in
  `server/src/diagnostics/journal.ts` for staged-file durability. Decision: owner, 2026-11-10 (known-issues review):
  events are diagnostics, not user data.
- The traffic meter counts what Resource Timing and its taps see: a revalidated or cached load counts its header
  transfer or `cached`, not its body; a `Request` object's own body is not counted (no app path sends one; native
  `fetch` locks it first); `public/sw.js` posts its entries to one window, whose tab adds them to the rows the browser's
  tabs share
  ([measured](../reports/measurements/client/transport-traffic-remediation-2026-12-10.md#traffic-meter-against-cdp-slice-8)).
  Decision: owner, 2026-12-09, transport-traffic audit; Transport Traffic Remediation (Not In This Plan).

### Gotchas

- `GET /api/generations/current` answers 200 `null` for an idle slot to keep polling out of browser failure diagnostics.
  The [job client](network-jobs.md#job-recovery) also accepts a legacy 404, which the collector can still record.
- The browser's `observeFetch` records fetch failures before the caller reads the body. The
  [Web Push deadline](network-jobs.md#push-delivery) can expire during the VAPID key body read. A pending push fetch
  aborted by `readWithDeadline` also uses a plain `Error` signal reason, so the collector does not label that abort
  `timeout`.
