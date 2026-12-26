## `server/src/app.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Priority calibration note (main-agent final review): numeric Necessity (63) and Risk (53) sit in the P3 band by strict threshold; promoted to **P2** via documented qualitative override because `app.ts` is the highest fan-out hub in the repository (`fanOut=116`, `cochangeDistinct90d=891`, `commits90d=152`) and requires upfront lifecycle/ordering design (`onMaintenance`/`dispose()`) before extraction.

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P2` _(score `Necessity 63 / Risk 53` sits on the P2/P3 boundary; promoted to `P2` due to extreme coupling/churn hotspot `fanOut=116`, `cochangeDistinct90d=891`, `commits90d=152`, and upfront design needed to preserve `snapshots.onMaintenance` registration order, route order, and `dispose()` close sequence)_
- **Necessity**: **63 / 100** | **Risk**: **53 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                         | Value                                         | Tag   | Notes                                                                                                                                                                                                            |
| ------------------------------ | --------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total lines                    | 1,880                                         | `[M]` | Dossier & `wc` baseline (`433a985e0`)                                                                                                                                                                            |
| Code / Comment / Blank         | 1,531 / 317 / 33                              | `[M]` | Direct line scan; dossier misreports `935 / 930 / 15` because `app.use(\`${ASSET_PREVIEW_PATH}/_\`, assetHeaders)`at`:977`contains`/_` and likely tripped a naive block-comment scanner for the rest of the file |
| Bytes                          | 94,298                                        | `[M]` | Dossier                                                                                                                                                                                                          |
| Estimated tokens (`bytes / 4`) | ~23,575                                       | `[E]` | Dossier `estTokensChars4`                                                                                                                                                                                        |
| Named fns / All callables      | 78 / 145                                      | `[M]` | Dossier                                                                                                                                                                                                          |
| Max function                   | `createServerContext` — 1,519 L (`:275-1793`) | `[M]` | Factory/composition root wrapper; largest inner fn is `beginShutdown` (50 L, `:884-933`)                                                                                                                         |
| Max cyclomatic                 | 37 (`createServerContext`, `:275`)            | `[M]` | Sum 184, avg 2.36; inner fns are 1–4 (`maintainStorage` 4, `beginShutdown` 3, `serveIndex` 3)                                                                                                                    |
| Max cognitive                  | 40 (`createServerContext`)                    | `[M]` | Inner fns 0–2                                                                                                                                                                                                    |
| Max nesting                    | 2                                             | `[M]` | Very flat control flow                                                                                                                                                                                           |
| Imports (value / type)         | 124 (115 / 9)                                 | `[M]` | 116 unique internal fan-out paths (109 value, 7 type-only) + 8 external/Node packages                                                                                                                            |
| Exports (value / type)         | 1 / 1                                         | `[M]` | `createServerContext`, `RouteLimits`                                                                                                                                                                             |
| Fan-in (prod / test)           | 1 / 8                                         | `[M]` | Prod: `server/src/main.ts`; 8 direct test files (`7,164 L`, 204 dossier cases)                                                                                                                                   |
| Module mutable bindings        | 0                                             | `[M]` | All state lives inside `createServerContext` closure                                                                                                                                                             |
| Async fns / `await` count      | 15 / 11                                       | `[M]` | Mostly middleware, `onMaintenance` callbacks, and `dispose()` `.then()` chain                                                                                                                                    |
| Duplicate 8-line windows       | 0                                             | `[M]` | Dossier (note: 3 similar env parsers exist at `:1829-1870`, shorter than 8-line exact match after function signature)                                                                                            |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                                                     | Line Range(s)                                | Key Symbols                                                                                                                                                                                      | Approx. Lines | Tag   |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ----- |
| Imports & module architecture JSDoc                                                                                                                | `:1-220`                                     | `HTTP_SLOW_MS` (`:218`)                                                                                                                                                                          | 220           | `[M]` |
| Public `RouteLimits` contract & `createServerContext` options/JSDoc                                                                                | `:221-348`                                   | `RouteLimits`, `createServerContext` options                                                                                                                                                     | 128           | `[M]` |
| Startup env resolution & trust-proxy setup                                                                                                         | `:349-365`, `:511`, `:592-606`, `:1553-1604` | `parseAssetGraceDays`, `parseAiDisclosure`, `parseAssetClockOffset`, `parsePasswordSeed`, `RISU_PROMPT_SNAPSHOTS_*`                                                                              | ~75           | `[M]` |
| Core stores, diagnostics, snapshots, staging & maintenance listeners                                                                               | `:367-594`, `:608-680`                       | `writer`, `auth`, `resources`, `chatHistory`, `chatLossCapture`, `eventSockets`, `remoteCommands`, `snapshots`, `maintainStorage`                                                                | ~300          | `[M]` |
| LLM, tokenizers, embeddings, MCP, scripts, push, memory tasks, runner & transforms wiring                                                          | `:574-875`                                   | `tokenCounter`, `vectorCache`, `requestHistory`, `promptSnapshots`, `llmRequests`, `translationRunner`, `mcpRegistry`, `memoryTasks`, `defaultRunner`, `transforms`                              | ~300          | `[M]` |
| Rate limiters, Hono app, `shuttingDown`, `beginShutdown`, error handler                                                                            | `:842-950`                                   | `authenticatedRouteLimiter`, `storageRouteLimiter`, `authRouteLimiter`, `loginRouteLimiter`, `assertRunning`, `beginShutdown`, `app.onError`                                                     | ~110          | `[M]` |
| Global middleware: HTTP diagnostics, preview headers, shutdown admission, `no-store`, body limits                                                  | `:951-1193`                                  | `registeredRoutes`, `resource`/`history`/`privateNoStore` classification, `ownLimit`                                                                                                             | ~243          | `[M]` |
| Index/SPA handler & route registration with inline domain adapters (`auxRecords`, `auxCredential`, `fenced`, `googleAccessToken`, `modelProfiles`) | `:1195-1653`                                 | `serveIndex`, `chatHeld`, `characterHeld`, `register*Routes(...)`, `backupImportSlot`, `importSlot`                                                                                              | ~459          | `[M]` |
| Static fallback, boot diagnostics & returned context API (`attachWebSocket`, `startBackgroundTasks`, `dispose`)                                    | `:1654-1793`                                 | `attachWebSocket`, `startBackgroundTasks`, `dispose`                                                                                                                                             | ~140          | `[M]` |
| Top-level env & `version.json` parser helpers                                                                                                      | `:1795-1880`                                 | `parseAssetGraceDays`, `parseAiDisclosure`, `parsePositiveInteger`, `parseMaxImportBytes`, `readAppVersion`, `parseDiagnosticsMaxBytes`, `parseRequestHistoryMaxBytes`, `parseSqliteSynchronous` | 86            | `[M]` |

`[J]` Legitimately the server's single composition root, but currently mixes five distinct sub-concerns inside one 1,519-line function body: env parsing, service construction & maintenance wiring, declarative route-policy middleware, inline domain adapter closures, and shutdown/dispose lifecycle orchestration.

### 3. Internal Call Structure & External Dependencies

- **Internal call graph `[M]`**: `createServerContext` calls all 8 top-level helpers (`parseAssetGraceDays`, `parseAiDisclosure`, `parsePositiveInteger`, `parseMaxImportBytes`, `readAppVersion`, `parseDiagnosticsMaxBytes`, `parseRequestHistoryMaxBytes`, `parseSqliteSynchronous`) and defines 10 inner helpers (`clientIp`, `readCheckoutBuild`, `chatHistoryEnabled`, `readProviders`, `maintainStorage`, `assertRunning`, `beginShutdown`, `serveIndex`, `chatHeld`, `characterHeld`). The returned API exposes 26 members (`:1660-1792`).
- **Fan-out `[M]`**: 116 internal paths (109 value, 7 type-only) spanning every server subsystem (`data/*`, `diagnostics/*`, `http/*`, `jobs/*`, `llm/*`, `mcp/*`, `prompt/*`, `push/*`, `routes/*`, `scripts/*`, `translation/*`, `shared/*`). External deps (8): `node:fs`, `node:http`, `node:path`, `node:stream`, `@hono/node-server/serve-static`, `hono`, `hono/http-exception`, `hono/route`.
- **Fan-in `[M]`**: Prod = 1 (`server/src/main.ts`, 142 L, calls `createServerContext` at `:56`). Tests = 8 direct importers (`app.test.ts`, `normalizationPass.test.ts`, `assetThumbnails.test.ts`, `messageSearch.test.ts`, `tokenRoutes.test.ts`, `testSupport.ts`, `assetPreview.test.ts`, `listenConfig.test.ts`). Note `server/src/tests/testSupport.ts` re-exposes `createTestServer` to many indirect route tests.
- **Cycles `[M]`**: Acyclic (`inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`).
- **Runtime vs type-only edges `[M]`**: 109 value / 7 type-only internal paths; `server/src/types.ts`, `http/pluginProxyGuard.ts`, `jobs/cbsHost.ts`, `jobs/runSetup.ts`, `prompt/memory/host.ts`, `shared/database.ts`, `shared/jobs.ts` are type-only imports.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings `[M]`**: 0.
- **Per-context closure mutable bindings `[M]`**: `appVersion` (`:370`), `checkoutBuild` (`:373`), `chatLossCapture` (`:404`, late-bound at `:440`), `helloDigestMemo` (`:449`), `oocMaintenance` (`:498`, swapped on maintenance end at `:515`), `historyLimit` (`:589`, cleared on `epoch`/providers change at `:613`, `:621`), `assetOffsetLogged` (`:644`), `thumbnailSweep` (`:646`), `maintenanceTimer` (`:647`), `storageMaintenance` (`:648`), `upgradeListeners` (`:729`, `Map<http.Server, ...>`), `shuttingDown` (`:877`), `disposing` (`:878`), `registeredRoutes` (`:953`).
- **Side effects & I/O `[M]`**: 4 `fs` calls (`mkdirDurableSync` at `:356`, `readFileSync` for `version.json` at `:1843`, plus transitive SQLite/file opens via services), 2 timers (`setTimeout(..., 0).unref?.()` at `:614` and `setInterval(maintainStorage, 15 * 60_000)` at `:1712`), 5 `console` calls (`console.error` at `:674`, `:944`, `:1719`; `console.debug` at `:1201`; `console.log` at `:1716`), 6 `try/catch` blocks.
- **Security boundaries `[M]`**: Owns `authBypass` pass-through (`:366`), `trustProxy` client-IP resolution (`:358-359`), `allowPluginPrivateNetwork` reading server-owned `pluginPermissions` (`:1233-1239`), `privateNoStore` header enforcement (`:1052-1123`), four separate IP rate-limit buckets (`:842-872`), and unauthenticated `/health` + static/SPA routes.
- **Ownership `[J]`**: Single-context ownership is clean (no process-wide singletons inside `app.ts`), and `auth`/`push`/`diagnostics` share one `createOrderedWriter` (`:364`).

### 5. Async Processing, Execution Order & Data Consistency

- **Strict initialization / late-binding order `[M]`**:
  - `diagnostics` (`:376-401`) references `readProviders`, `requestHistory`, `scriptWorkers`, `generationJobs` lazily before they exist.
  - `chatLossCapture` (`:404`, bound `:440`) is invoked inside `resources`'s `beforeChatLoss` callback; `afterCapture` calls `chatHistoryPass.requestCleanup()` (built later at `:1347`).
  - `eventSockets` (`:450-478`) references `generationJobs`, `translationRunner`, `remoteCommands`, `memoryTasks` lazily.
  - `generationJobs` (`:535-568`) references `defaultRunner`, `checkpoints`, `completionHolds`, `requestHistory` lazily.
- **`snapshots.onMaintenance` registration order `[M]`** (load-bearing!):
  1. `diagnostics` (`:504-510`) — first so `maintenanceStart` logs first.
  2. `oocMaintenance` abort/replace (`:512-517`).
  3. `translationRunner.pause/resume` (`:522-525`).
  4. `memoryTasks?.pause/resume` (`:529-532`).
  5. `llmRequests.pause/resume` (`:712-715`).
  6. `vectorCache.sync`, `generationReceipts.sync`, `mcpRegistry.sync` (`:718-725`).
  7. `sharedScriptCache.clear`, `inlayImages.clear` (`:735-738`).
  8. `transforms.pause` (`:840`).
  9. `chatHistoryPass.pause` (`:1357`).
- **Shutdown / `dispose()` order `[M]`**: `beginShutdown()` (`:884-933`) flips `shuttingDown`, aborts `oocShutdown`/`thumbnailSweepController`/`restoreShutdown`/`chatHistoryShutdown`, stops timers, closes staging & sockets & limiters. `dispose()` (`:1735-1792`) runs `Promise.all` drain over 10 tasks, then a strict 18-step `.then()` chain: `generationJobs.dispose()` -> `tokenizers.dispose()` -> `snapshots.stop()` -> staging closes -> `push.drain()` -> `diagnostics.finish()` (while stores are still open!) -> workers/transformers/mcp -> cache & history SQLite closes -> `chatHistory.close()` **before** `resources.close()`. Idempotent via `disposing ??= ...`.
- **Middleware order `[M]`**: HTTP diagnostics (`:954`) -> `ASSET_PREVIEW_PATH/*` `assetHeaders` (`:977`) -> shutdown admission/`snapshots.track`/`no-store` (`:981-1124`) -> `/health` (`:1126-1135`) -> global body limit skipping `ownLimit` (`:1153-1193`) -> SPA index (`:1198-1213`) -> API/proxy routes -> static fallback (`:1653-1654`).
- **Consistency risk `[J]`**: `app.ts` does not mutate SQLite rows directly, but reordering `onMaintenance`, `dispose()`, or `snapshots.track` admission can lose in-flight writes, break `diagnostics`' final `state.json`, or race database close against `chatHistory`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git stats `[M]`** (last commit `a7f47476f`, 2026-12-25):
  - `30d`: **49 commits**, +611 / -168 (net +443, churn 779).
  - `90d`: **152 commits**, +2,391 / -511 (net +1,880, churn 2,902).
  - `100c`: 1 commit, +1 / -0.
  - `cochangeDistinct90d`: **891 distinct files**.
- **Top co-changed files (90d) `[M]`**: `docs/structure/self-host-server.md` (85), `shared/diagnostics.ts` (45), `src/lang/en.ts` (39), `src/lang/ko.ts` (28), `server/src/data/resourceStore.ts` (24), `server/src/tests/testSupport.ts` (24), `server/src/jobs/runSetup.ts` (21), `server/src/jobs/generationJobs.ts` (20), `server/src/prompt/runner.ts` (20), `docs/structure/build-test-platforms.md` (20), `server/src/tests/app.test.ts` (19), `server/src/routes/storage.ts` (18).
- **Hotspot insight `[J]`**: Every new server route, env var, store service, or `onMaintenance` hook touches `app.ts` (avg ~1.7 commits/day over 90d), making it the server's primary merge-conflict hub across parallel feature work.

### 7. Duplication, Dead Code & Over-Abstraction

- **Dossier internal 8-line duplicates `[M]`**: 0.
- **Unreferenced private top-level decls `[M]`**: 0.
- **Verified code duplication `[M]`**:
  - `parseMaxImportBytes` (`:1829-1838`), `parseDiagnosticsMaxBytes` (`:1850-1859`), and `parseRequestHistoryMaxBytes` (`:1861-1870`) are 3 exact clones of `parsePositiveInteger(name, raw, fallback)` (`:1818-1827`) that do not call it.
  - Inline `Number.isFinite(Number(process.env.RISU_PROMPT_SNAPSHOTS_*))` parsing at `:597-606` duplicates positive-integer parsing with **inconsistent semantics**: it accepts non-integers (e.g., `2.5`) and silently falls back on invalid values rather than throwing, contradicting `app.ts:272-274`'s JSDoc ("Invalid parsed startup environment overrides throw with their variable name before the context is returned").
  - Route classification paths are repeated across 3 overlapping lists inside the middleware block (`resource`/`history`/`assetLifecycleRoute`/`privateNoStore` at `:986-1121` and `ownLimit` at `:1153-1192`), creating drift hazards when adding a route.
- **Dead code / over-abstraction `[J]`**: None significant; the file is under-structured rather than over-abstracted.
- **Notable gap verified `[M]`**: `DYNAMIC_COMPACTION_PATH` is grouped under `memoryTask` (`:986-987`) for shutdown refusal and `no-store`, and `server/src/routes/dynamicSection.ts:144` registers its own `limitBody`, yet `DYNAMIC_COMPACTION_PATH` is omitted from `ownLimit` (`:1153-1192`), so the global 100 MiB limiter runs first (harmless while `limitBody` < 100 MiB, inconsistent with sibling routes).

### 8. Test Coverage & Regression Risks

- **Direct importing tests `[M]`** (8 files, `7,164 L`, 204 dossier test cases):
  - `server/src/tests/app.test.ts` (2,071 L, 64 `it()` calls): `GET /`/`/index.html`, AI disclosure, request body limits, auth routes & JWT expiry, `rateLimitKey`, storage rate limiter, private route `no-store`, storage key codec, storage routes, serialized auth persistence.
  - `server/src/tests/normalizationPass.test.ts` (1,236 L, 35 dossier cases).
  - `server/src/tests/assetThumbnails.test.ts` (1,149 L, 26 dossier cases).
  - `server/src/tests/messageSearch.test.ts` (1,145 L, 35 dossier cases).
  - `server/src/tests/tokenRoutes.test.ts` (601 L, 17 dossier cases).
  - `server/src/tests/testSupport.ts` (450 L, shared test server factory).
  - `server/src/tests/assetPreview.test.ts` (321 L, 7 dossier cases).
  - `server/src/tests/listenConfig.test.ts` (193 L, 18 `it()` calls including `createServerContext` `savePath`/`authBypass`).
- **Indirect lifecycle tests `[M]`**: `server/src/tests/shutdownAdmission.test.ts` (390 L, 4 `it()`), `server/src/tests/shutdown.test.ts` (246 L, 3 `it()`, tagged `slow` — spawns real Node child), `server/src/tests/health.test.ts` (53 L, 3 `it()`).
- **Untested / lightly tested paths `[J]`**:
  - `RISU_PROMPT_SNAPSHOTS_PER_CHAT` and `RISU_PROMPT_SNAPSHOTS_MAX_BYTES` invalid-value behavior (`:597-606`).
  - Route-policy table completeness (no single assertion verifying that newly added routes declare shutdown admission, `no-store`, and body-cap ownership in sync with `app.ts`).
  - Inline adapters `auxRecords` / `auxCredential` (`:1241-1293`) are tested only indirectly via `llmRoutes.test.ts` (not imported directly).
- **Coverage note**: Runtime line/branch coverage not measured (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost `[E]`/`[J]`**: ~23,575 est. tokens (`94,298` bytes) exceeds a single 800-line / 46,080-byte read window (`read_file` truncated lines `1-800` at byte 46,080!). Agents adding one route or env var must scan three separated regions (`:349-650` construction, `:979-1193` middleware, `:1215-1653` registration, plus `:1735-1792` dispose).
- **Owning guide checked `[M]`**: `docs/structure/self-host-server.md` (`Scope`, `Entrypoints and configuration`, `Routes`, `Boot`, `Process memory`, `Invariants`, `Tests`, `Known Hazards`).
  - **Accurate**: `Entrypoints and configuration` (`:23-49`), `Routes` (`:80-100` ordering matches `:977-1654`), `Boot` (`:191-218` matches `beginShutdown`/`dispose` and `privateNoStore`), `Invariants` (`:362-390`).
  - **Stale / missing `[M]`**:
    - `docs/structure/self-host-server.md` has **zero mentions** of `promptSnapshots` / `prompt-snapshots`, `dynamicSection` / `dynamic-compaction`, or `RISU_PROMPT_SNAPSHOTS_*` (verified via `rg`).
    - `app.ts`'s own header JSDoc (`:183-216`) omits `pluginUninstall`, `dataHealth`, `promptSnapshots`, and `dynamicSection` (`DYNAMIC_COMPACTION_PATH`) from its admission/`no-store` lists (lines `:186-196`) and omits `PLUGIN_UNINSTALL_PATH` / `DATA_HEALTH_REPAIR_PATH` from its `ownLimit` prose (`:201-212`), even though all are wired in the code (`:986-1006`, `:1119-1120`, `:1157-1158`).
    - `app.ts:272-274` JSDoc promises invalid parsed startup env overrides throw, which `:597-606` violates.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction`. Keep `createServerContext` in `server/src/app.ts` as the explicit, linear composition root (no DI container, no dynamic plugin discovery, no auto-routing — all alien to this repo's explicit Node type-stripping Hono architecture). Extract only the four self-contained sub-concerns that drive boilerplate, merge conflicts, and silent drift.
- **Extractable Units**:
  1. `server/src/serverConfig.ts` — Move env parsers (`parseAssetGraceDays`, `parseAiDisclosure`, `parsePositiveInteger`, `readAppVersion`, `parseSqliteSynchronous`, replacing the 3 clones at `:1829-1870` with `parsePositiveInteger` and fixing `RISU_PROMPT_SNAPSHOTS_*` via `parsePositiveInteger` after confirming desired behavior with a test).
  2. `server/src/http/routePolicy.ts` — Pure declarative policy table & matcher helper replacing the 3 overlapping path lists (`:986-1192`), returning `{ resource, backup, fileImport, history, assetLifecycle, token, stateWrite, singleFileWrite, proxy, transform, privateNoStore, ownBodyLimit }`, so adding a route updates one table instead of 3 boolean blocks.
  3. `server/src/http/proxyAdapters.ts` (or inline factory in `server/src/routes/proxy.ts` / `server/src/llm/auxAdapters.ts`) — Extract `auxRecords` and `auxCredential` closures (`:1241-1293`) out of `createServerContext`.
  4. `server/src/lifecycle.ts` (optional, later) — Extract `beginShutdown` + `dispose` step orchestration (`:884-933`, `:1735-1792`) taking the typed context services bag, preserving the exact `.then()` order.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `snapshots.onMaintenance(...)` registrations visible in linear order inside `createServerContext` (or one ordered `registerMaintenance` block) — order between diagnostics, OOC, translationRunner, memoryTasks, llmRequests, cache syncs, and chatHistoryPass is load-bearing.
  - Keep middleware registration order (`diagnostics` -> `assetHeaders` -> shutdown admission -> `/health` -> body limit -> SPA index -> API routes -> static fallback) in one contiguous sequence in `app.ts`.
  - Keep `RouteLimits` exported from `server/src/app.ts` (re-export if moved).
- **Proposed File & Directory Structure**:
  ```text
  server/src/
    app.ts                  (slim composition root, ~1,100-1,250 L, re-exports RouteLimits & createServerContext)
    serverConfig.ts         (env parsing + version.json reader; pure Node/shared)
    http/
      routePolicy.ts        (declarative route admission, no-store & own-body-limit table)
      proxyAdapters.ts      (auxRecords & auxCredential builders for registerProxyRoutes)
  ```
- **Dependencies Before vs After**:
  - Before: `main.ts -> app.ts -> 116 internal modules` (with env parsing, route matching, and proxy credential lookup embedded inline).
  - After: `main.ts -> app.ts -> { serverConfig.ts, http/routePolicy.ts, http/proxyAdapters.ts, ...routes/services }`. Extracted helpers depend only on leaf constants (`shared/*`, route path constants, `data/kinds.ts`, `llm/credentials.ts`), never on `app.ts`.
- **Circular Dependency Prevention Strategy**: Keep `routePolicy.ts` importing path constants only (or receive path constants from `app.ts` if any route module imports middleware types — verify zero cycle with `import type` and relative `.ts` extensions per `STRUCTURE.md` T1/T2). Ensure Node erasable TypeScript (no enums/parameter properties).
- **Preserving Existing Public APIs**: Keep `export { createServerContext }` and `export type { RouteLimits }` in `server/src/app.ts` with identical option and return shapes; preserve all HTTP paths, headers (`Cache-Control: no-store`, `Retry-After: 5`, `Connection: close`), status codes, and `RISU_*` env names/errors.
- **Phased Extraction Sequence**:
  1. **PR 1 (Low risk)**: Extract `server/src/serverConfig.ts`, deduplicate the 3 `parsePositiveInteger` clones, and update `app.ts` JSDoc + `docs/structure/self-host-server.md` (`promptSnapshots`, `dynamicSection`, `RISU_PROMPT_SNAPSHOTS_*`). _(Decide first whether invalid `RISU_PROMPT_SNAPSHOTS_*` should throw per JSDoc or stay silent fallback.)_
  2. **PR 2 (Policy centralization)**: Extract `server/src/http/routePolicy.ts` with table-driven parity tests asserting every path matches pre-extraction behavior (`no-store`, shutdown 503, `snapshots.track`, `ownLimit`, including explicit decision on `DYNAMIC_COMPACTION_PATH`).
  3. **PR 3 (Optional)**: Extract `auxRecords`/`auxCredential` to `server/src/http/proxyAdapters.ts` to decouple `app.ts` from `credentialSlots`/`resolveModelInfo`/`resolveCredential`/`mergeCredentials`.
- **Tests to Reinforce Beforehand**:
  - Add a matrix test in `server/src/tests/app.test.ts` (or `routePolicy.test.ts`) checking shutdown 503, `Cache-Control: no-store`, and `ownLimit` exemption across every route family (`pluginUninstall`, `dataHealth`, `dynamicSection`, `promptSnapshots`, `ooc`, `memoryTasks`, `structuredMemory`, `chatHistory`, `chatTrash`, `characterTrash`, `characterVersions`, `remoteCommands`).
  - Add tests for `RISU_PROMPT_SNAPSHOTS_PER_CHAT` / `RISU_PROMPT_SNAPSHOTS_MAX_BYTES` (valid/blank/invalid).
- **Phase-by-Phase Verification Methods**: `pnpm check:changed`, `pnpm --silent test:agent server/src/tests/{app,listenConfig,shutdownAdmission,health,llmRoutes,dataHealth,pluginUninstall}.test.ts`, `pnpm --silent test:agent --changed`, `pnpm --silent test:agent --tags-filter=slow server/src/tests/shutdown.test.ts` (for PR 2/lifecycle edits), `pnpm check:tests`, and `pnpm check:docs` after guide updates.
- **Anticipated Side Effects & Rollback Procedures**:
  - Risk: accidentally dropping `no-store` or `snapshots.track` on a route or changing path trailing-slash normalization (`c.req.path.replace(/\/+$/, "")`), or changing `parsePositiveInteger` behavior for `RISU_PROMPT_SNAPSHOTS_*`.
  - Rollback: each PR is a pure single-responsibility revert with no persisted format or wire change.
- **Tradeoffs / Drawbacks of Separation**: Adds 2–3 small files to navigate when tracing a single request from env -> middleware -> handler; does **not** eliminate `app.ts`'s `fanOut` (a composition root must still import its services/routes). Over-splitting `register*Routes` calls into grouped files would obscure Hono registration order and add indirection without reducing merge conflicts.
- **Expected Agent Efficiency Gains `[E]`**: Extracting `serverConfig.ts` (~110 L), `routePolicy.ts` (~220 L), and `proxyAdapters.ts` (~60 L) trims `app.ts` by ~350–400 L (~4.5k–5.5k est. tokens, ~20–23%) and — more importantly — drops `app.ts` below the 46 KB / 800-line pair read boundary and gives route-policy edits a single ~150 L target (~1.5k est. tokens vs reading ~23.6k tokens of `app.ts`).

### 11. Scoring Breakdown

| Dimension           | Category                            | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                                           |
| ------------------- | ----------------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Necessity           | Responsibility entanglement         | 25      | 17     | High       | `[J]`/`[M]` 5 concerns in `createServerContext` (env parsing, service/maintenance wiring, global middleware policy, inline proxy/memory/token adapters, shutdown/dispose), though legitimately a composition root. |
| Necessity           | Change frequency and growth rate    | 20      | 17     | High       | `[M]` `commits90d=152` (>=120, Extreme band), `commits30d=49`, `net90d=+1,880`, `churn90d=2,902`, `commits100c=1`.                                                                                                 |
| Necessity           | Function complexity                 | 15      | 4      | High       | `[M]` Factory wrapper 1,519 L (`cyc=37`, `cog=40`, `nesting=2`); inner fns small (`beginShutdown` 50 L/cyc 3, `maintainStorage` 28 L/cyc 4); no leaf fn > 100 L; closure < 2,000 L.                                |
| Necessity           | Dependencies and coupling           | 15      | 14     | High       | `[M]` `fanOut=116` (109 value), `cochangeDistinct90d=891` (hub/bottleneck band), `fanInProd=1`, acyclic.                                                                                                           |
| Necessity           | Agent navigation cost               | 15      | 8      | High       | `[E]`/`[M]` ~23.6k est. tokens (truncates 800 L read at 46 KB), 1,519 L single function spanning 4 regions, plus stale JSDoc & `self-host-server.md` omitting `promptSnapshots`/`dynamicSection`.                  |
| Necessity           | File size                           | 10      | 3      | High       | `[M]` 1,880 lines (1,500–1,999 band).                                                                                                                                                                              |
| **Necessity Total** |                                     | **100** | **63** | **High**   | `17 + 17 + 4 + 14 + 8 + 3 = 63`                                                                                                                                                                                    |
| Risk                | Data consistency and loss risk      | 25      | 14     | High       | `[J]`/`[M]` No direct SQLite mutation, but owns `beforeChatLoss`, `orderedWriter` sharing, `snapshots.track` admission, maintenance ordering, and `chatHistory.close()`-before-`resources.close()` teardown.       |
| Risk                | Shared state and side effects       | 20      | 13     | High       | `[M]` 0 module mutable bindings, ~14 mutable closure bindings + ~25 services, 4 `fs` calls, 2 timers, 5 `console` calls, auth/`trustProxy`/`allowPluginPrivateNetwork` security boundary.                          |
| Risk                | Lack of tests                       | 20      | 6      | High       | `[M]` 8 direct tests (`7,164 L`, 204 dossier cases) + `shutdownAdmission`/`shutdown`/`health`; minor gaps on `RISU_PROMPT_SNAPSHOTS_*` and policy matrix completeness.                                             |
| Risk                | Asynchronous and order dependencies | 15      | 11     | High       | `[M]` 15 async / 11 awaits, 9 ordered `onMaintenance` hooks, 4 late-bound service callbacks, 5 `AbortController`s, 18-step sequential `dispose()` chain.                                                           |
| Risk                | Impact on external APIs             | 10      | 8      | High       | `[M]` `fanInProd=1`, but wires all HTTP routes, WS upgrades, `/health`, `RouteLimits`, `RISU_*` env contracts, and `no-store`/`Retry-After`/`Connection: close` headers.                                           |
| Risk                | Circular dependency risk            | 10      | 1      | High       | `[M]` Acyclic (`inAnyEdgeSCC: []`), top-level composition root.                                                                                                                                                    |
| **Risk Total**      |                                     | **100** | **53** | **High**   | `14 + 13 + 6 + 11 + 8 + 1 = 53`                                                                                                                                                                                    |
