# Request History and Diagnostics

## Scope

Owns durable LLM request history and generation job timing, checked job failures, content-free server/browser
diagnostics, combined reports, user-selected support copies, the opt-in browser log and debug console output, and the
opt-in traffic meter.

Paths: `shared/{requestHistory,diagnostics,diagnosticsReport}.ts`, `server/src/data/requestHistory.ts`,
`server/src/diagnostics/`, `server/src/routes/{requestHistory,diagnostics}.ts`, `src/ts/diagnostics/`,
`src/ts/network/requestHistory.ts`, `src/lib/Others/RequestLogs/`,
`src/lib/Setting/Pages/Advanced/{DiagnosticsPanel,BrowserLogPanel,TrafficPanel}.svelte`.

The tab's `fetchLog` belongs to [network jobs](network-jobs.md#state). Follow
[LLM requests](llm-requests.md#server-request-layer) for capture, [LLM credentials](llm-credentials.md#redaction) for
credential redaction, and [self-host server](self-host-server.md#boot) for startup and disposal. The server's console
verbosity (`RISU_LOG_LEVEL`) belongs to [self-host server](self-host-server.md#entrypoints-and-configuration);
`logEvent` prints through `console.error`, and the journal records at every level. The redacted settings report export
belongs to [backup and sync hub](backup-sync-hub.md#files).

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
  `listRequestHistoryJobs`, `readRequestHistoryJob`. Lists and details negotiate zstd or gzip through
  `server/src/http/compressedJson.ts`.
- At `REQUEST_HISTORY_STREAM_BYTES`, `detailResponse` streams one exchange per turn from one in-memory snapshot. UTF-8
  bodies and responses are decoded as each exchange drains.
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
  import routes under `server/src/routes/`, runtime through `logEvent` in `server/src/diagnostics/log.ts` (which also
  defines `recordSafely` for other callers), `recordFatal` in `server/src/main.ts` and `dispose` in `app.ts`, push in
  `server/src/push/pushService.ts`, and command relay transitions in `server/src/remoteCommands.ts`.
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
  console wrapping, flush, masking, and limits. `BrowserLogPanel.svelte` is its switch, Download, and Clear.
- `src/ts/diagnostics/debugLog.ts` `debugLog`, `setDebugLogEnabled`: the opt-in debug console output. The module header
  owns the switch and what stays on `console.warn` and `console.error`. Its checkbox is in `BrowserLogPanel.svelte`.
- `src/ts/diagnostics/consoleOutput.ts` formats, masks and bounds browser log entries and production console output. The
  [client build](build-test-platforms.md#config-files) keeps app warnings, errors, status and the explicit `console.log`
  sites listed in `vite.config.ts` (`logSites`). Review that list when moving a site.
- `src/ts/diagnostics/trafficMeter.ts` `startTrafficMeter`, `meterFetch`, `meterSocketFrame`, `meterFeedFrame`,
  `noteBatchSplit`, `trafficGroup`, `summarizeTraffic`: the opt-in traffic meter, this browser's bytes by route template
  or frame kind as daily rows in IndexedDB. The module header owns what is counted and where, the keys, the groups, and
  the limits. `TrafficPanel.svelte` is its switch, period totals, Download, and Clear.
- The meter's taps: the collector's fetch wrapper, `src/ts/network/eventFeed.ts`, `src/ts/network/generationJobs.ts`,
  `batchBody` in `src/ts/storage/resourceSync.svelte.ts`, and the `risu-traffic` report of `public/sw.js`.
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
  `src/lib/Others/RequestLogs/TabRequestLogs.svelte`, `src/lib/Others/RequestLogs/LogField.svelte`,
  `src/lib/Others/RequestLogs/requestLogView.ts`: this tab's `getFetchLogs` view.
- `src/lib/Others/RequestLogs/ServerJobHistory.svelte`: the Jobs tab. `src/lib/Others/RequestLogs/JobTimeline.svelte`:
  the shared job timing view. `src/lib/Others/RequestLogs/chatLabel.ts` `historyChatLabel`: a row's chat name.

## Flows

- `createHistoryObserver` records each admitted `start`/`runInJob` attempt, including retries. `begin` stores admission
  metadata and `describe` adds model and interception details. Capture adds the redacted JSON via `setPrompt` and the
  first 32 exchanges, counting later ones. Both modes track HTTP status and sizes and check the last response for a
  provider code only on failure, after redaction. `finish` writes history before the content-free `request` event. Tab
  requests also emit [tab log events](network-jobs.md#state) for the popup and plugin views.
- The registry writes a `running` history row before it starts the runner. `createGenerationRunner` in
  `server/src/jobs/commandRunner.ts` wraps the runner's script, token, and embedding services with `meteredDeps`. The
  registry records stage changes and finalizes timing before writing the job row and journaling the terminal event.
- Job timings cover admitted previews, early failures, and aborts even without a request. Translation runs and detached
  memory tasks can group request rows, but have no registry job row. See `SHARE_JOB_ID` for accepted group IDs.
- The journal's terminal `job` event carries `jobTimingTotals` from the same timing the registry writes to SQLite.
  Reports and support `events` can retain those totals even if the job row is pruned. A support copy's `job` holds the
  retained timing and outcome projection, or null when that row is absent. See `shareChunks` in
  `server/src/diagnostics/share.ts`.
- A checked failure shown on the tab reaches `alertJobError` in `src/ts/alert.ts`. For ordinary non-abort failures,
  `reportEnd` in `src/ts/process/serverCommands.ts` collects `jobErrorText` for the Remote Host sender when reporting is
  enabled. Maintenance and caller-handled refusals have their own paths.
- `src/lib/Others/AlertComp.svelte` calls `jobDebugInfo` for Copy debug info. Open in request history passes the job ID
  through `alertRequestLogs` to the popup's Server history filter. Jobs passes the same filter through Show its
  requests. Both tabs use `JobTimeline`. Server history fetches timing separately and ignores a result from a superseded
  filter or unmounted view.
- `createDiagnosticReport` combines checked server events and state, this tab's ring, and the worker's push records.
  When the server read fails, the panel still shows the browser report. Only Save submits the shown report to
  `registerDiagnosticsRoutes` for canonical validation and persistence.
- A combined report puts the delivery outcomes in the server's journal beside the worker's IndexedDB records and the
  page's events. `SERVER_PUSH_PHASES` and `BROWSER_PUSH_PHASES` explain what each side observes.
- `ServerRequestHistory.svelte` sends a share or withdrawal by job ID when the row belongs to a group, and by request ID
  otherwise. `registerRequestHistoryRoutes` waits for earlier journal appends before a share, then checks shutdown and
  store availability before the synchronous snapshot. See `createRequestShares` for what the copy retains and
  `REQUEST_HISTORY_SHARE_OLDER_COPIES_REMAIN` for the older-copy failure the viewer localizes.
- The Shared copies list reads the diagnostics folder independently of SQLite, so copies remain withdrawable through
  that list after their request rows are pruned. Withdrawal still requires an available history store.

## State

- Request history lives at `data/request-history.sqlite` under the configured save directory, separate from resources.
  It survives restore, import, and maintenance. A missing `providers.requestHistoryContent` field reads as off, so a new
  install records summaries only; installs whose stored record already holds `true` keep capturing. `server/src/app.ts`
  wires `RISU_REQUEST_HISTORY_MAX_BYTES` and the provider settings. See `createRequestHistory` for the store's row and
  byte limits.
- `createRequestHistory` owns the independent `jobs` table and the schema compatibility rules for `jobs` and
  `interceptions`. Entries with `running` status at reopen become `interrupted` with no timing. On open the store
  upgrades the single and paired chat indexes to omit missing ids and use SQLite's rowid for paging.
- Version 1 keeps existing inline prompts in `requests`. New prompts live in `request_prompts` so summary updates avoid
  rewriting them. Their bytes still count toward each request and deleting the request removes its prompt. Details and
  shares read both formats. A downgraded server can display only inline prompts.
- The module header of `server/src/data/requestHistory.ts` and `pruneTo` own the caps, the in-memory totals that skip a
  prune within them, and which table is pruned. `server/src/app.ts` caches the row cap until a providers write or epoch
  change. Both invalidate it immediately and call `pruneNow` (deferred after an epoch change).
  [Storage maintenance](self-host-server.md#storage-maintenance) also prunes, vacuums and checkpoints the file.
- The `interceptions` count from `requestChatDataMain` is summary metadata. It survives disabled content capture and
  goes into support shares. The viewer's expanded row shows a positive count as "Inserted prompts".
- The diagnostics root defaults to `diagnostics/` under the configured save directory. `RISU_DIAGNOSTICS_DIR` resolves
  against `rootDir`, so an absolute path or `..` can place it elsewhere. `RISU_DIAGNOSTICS_MAX_BYTES` sets the day-file
  cap. See `DIAGNOSTICS_MAX_BYTES` and `createDiagnosticsJournal` in `server/src/diagnostics/journal.ts` for the default
  and the file and ring rules.
- `GET /api/diagnostics` builds state on demand and reads the ring even when the folder cannot be written. The ring can
  hold events restored from the last process ahead of the new `boot` marker. The previous state is a separate file on
  disk. See `restore` and `keepPreviousState` in `server/src/diagnostics/journal.ts`.
- The server journal samples up to 12 HTTP 4xx responses per rolling minute across all routes, including misses. The
  ring keeps at most 30 of these samples among its 300 events, including on restart. If the day files and queued writes
  would exceed half the disk budget, the journal skips the sample's disk write and keeps it in the ring. Other events
  use the full budget. The `dropped` count still measures queue overflow.
- The files in `shared/` are authoritative for existing support copies. `sharedAt` on a request row is a viewer mark.
  `reconcileShares` in `server/src/diagnostics/journal.ts` keeps only a target's newest copy at creation and after a
  share.
- `ServerRequestHistory.svelte` keeps up to 8 ended request details, 4 MiB in all, for 60 s after each is read
  (`detailCache`). A changed summary, Delete all, or unmount drops them; a share drops the shared rows' details. A
  filter change keeps them and does not reread the shares. Collapsing a row or unmount aborts its detail read in flight.
- `LogField.svelte` shows large fields in both request log tabs one plain-text page at a time (`LOG_FIELD_PAGE_SIZE` in
  `requestLogView.ts`). Copy uses the entire stored field. When the stored row fits the detail cache,
  `readRequestHistory` reports the uncompressed JSON response size before parsing so the viewer can enforce the byte cap
  without serializing the record again.
- Browser storage contracts are in `src/ts/diagnostics/collector.ts` and `src/ts/diagnostics/workerRecords.ts`;
  `public/sw.js` writes the push records that reports read. The browser log keeps its switch in `localStorage` and its
  entries in its own IndexedDB database (`browserLog.ts`); reports never read it. The debug output switch is a
  per-browser `localStorage` key (`DEBUG_LOG_ENABLED_KEY`), not a synchronized setting. The traffic meter does the same
  with its own switch and database (`trafficMeter.ts`), shared by the browser's tabs.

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
- Client code that prints prompt, reply, request or response bodies, file text, or parsed values to the console calls
  `debugLog`, not `console.log`, so the output stays silent until this browser turns it on. Failures keep `console.warn`
  and `console.error`. Output a user or plugin asks for stays on `console.log`: the `test_lorebook` command
  (`src/ts/process/command.ts`), the plugin `log()` and chat-instance `alert` (`src/ts/plugins/apiV3/v3.svelte.ts`), and
  the develop-mode recorder (`src/ts/plugins/apiV3/developMode.ts`).
- Key a traffic row by a route template or a known frame kind only, never by a path, an id, or a frame's text.
- Content capture is sampled per request. Turning it off preserves earlier rows and still keeps bounded redacted errors
  in history. Support copies of those new rows carry summaries only. Plugin consent for the tab log grants access only
  to that log.
- `shared/logRedaction.ts` defines credential header names and URL userinfo and query masking. Server capture and
  support copies use these rules through `server/src/llm/redact.ts`. Tab request logs and the settings report
  (`buildSettingsReport`) reuse the shared helpers.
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
- Use Share for support, Update, and Withdraw in the expanded request. See the [sharing flow](#flows) for grouping and
  the Shared copies list.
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
  updates the providers record through the resource routes.
- Journal tests use temporary directories and injected filesystem and writer behavior to control I/O failures and
  ordering.
- `server/src/tests/promptRunner*.test.ts` checks timing through the real send runner.
- Browser Vitest:
  `pnpm --silent test:agent src/ts/diagnostics src/ts/network/{pushNotifications,generationJobs}.test.ts src/ts/process/serverCommands*.test.ts src/ts/storage/tests/resourceSyncDiagnostics.test.ts`.
- Worker reads and the push records in `src/ts/sw.share.test.ts` use fake IndexedDB, as does
  `src/ts/diagnostics/browserLog.test.ts`. `src/ts/alertBrowserLog.test.ts` covers the alert helpers' entries.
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
- Slow: `server/src/tests/diagnosticsCrash.test.ts` starts fresh Node processes; select it through
  [test-harness](test-harness.md).
- E2E: `e2e/settingsPages.spec.ts` opens Advanced settings and its accordions with page-error checks.
  `e2e/settingsSpacing.spec.ts` checks the history settings and Diagnostics panel item layout.
- Not tested end to end: report actions, the viewer's job filter, failure alert buttons, copy-failure feedback, and the
  traffic meter's worker-reported asset loads in the built app. No automated test covers production Docker+sftp
  isolation, pulling and withdrawing a shared job, or saving a phone browser report.
- No focused test asserts an `http` event for a successful response above `HTTP_SLOW_MS`.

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
