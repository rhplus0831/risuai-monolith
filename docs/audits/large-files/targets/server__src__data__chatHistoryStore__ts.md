## `server/src/data/chatHistoryStore.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **51 / 100** | **Risk**: **49 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                            | Value                                                                                                                                                                                                                                         | Tag           |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Total lines                       | 2,284 (code: 2,019, comments: 207, blank: 58)                                                                                                                                                                                                 | `[M]`         |
| Bytes / Est. tokens               | 111,205 bytes / ~27,802 tokens (`bytes / 4`)                                                                                                                                                                                                  | `[M]` / `[E]` |
| Named / all callables             | 85 named / 161 all                                                                                                                                                                                                                            | `[M]`         |
| Max function (wrapper)            | `createChatHistoryStore` — 1,366 lines (`919-2284`)                                                                                                                                                                                           | `[M]`         |
| Largest inner / leaf functions    | `return { ... }` object (704L, `1567-2270`), `examineChat` (339L, `1214-1552`, wrapping `prepare` `1223-1548`), `prepareHistory` (169L, `741-909`), `cleanup` (~189L, `1843-2031`), `install` (~112L, `2131-2242`), `open` (66L, `1055-1120`) | `[M]`         |
| Functions >50 / >100 / >200 lines | 8 / 6 / 3 (avg 40.8L, p90 50L)                                                                                                                                                                                                                | `[M]`         |
| Max cyclomatic complexity         | 53 (`prepare`, line `1223`, nested inside `examineChat`); avg 3.65, sum 310                                                                                                                                                                   | `[M]`         |
| Max cognitive complexity          | 61 (`prepare`, line `1223`)                                                                                                                                                                                                                   | `[M]`         |
| Max nesting depth                 | 4                                                                                                                                                                                                                                             | `[M]`         |
| Imports (value / type)            | 19 (16 value / 3 type); 12 unique module targets (11 value / 1 type)                                                                                                                                                                          | `[M]`         |
| Exports (value / type)            | 8 (8 value / 20 type reported in dossier `exportTypeCount`)                                                                                                                                                                                   | `[M]`         |
| Fan-in (prod / test)              | 10 prod (5 value / 5 type) / 11 direct test files (10,056L, 237 cases)                                                                                                                                                                        | `[M]`         |
| Module mutable bindings           | 0 module-level + 8 factory-closure mutable bindings (`933-943`)                                                                                                                                                                               | `[M]`         |
| Async / await                     | 1 `async` function / 1 `await` (`incrementalVacuum`, `2033-2077`)                                                                                                                                                                             | `[M]`         |
| fs / try-catch / console          | 2 fs indicator sites (`mkdirSync`/`existsSync`/`lstatSync`/`statSync` in source) / 22 `try-catch` / 2 `console` (`warn` `931`, `error` `2232`)                                                                                                | `[M]`         |
| Internal 8-line duplicates        | 0 repeated windows                                                                                                                                                                                                                            | `[M]`         |
| Unreferenced private top-level    | 0                                                                                                                                                                                                                                             | `[M]`         |

_External package imports_: `node:crypto`, `node:fs`, `node:path`, `node:sqlite`, `node:url` `[M]`. Baseline commit `433a985e0d7ed342f3b24d31fbf9d1e139870ec7`.

### 2. Responsibilities & Code Locations

| Responsibility                                                                         | Line range(s)                              | Key symbols / functions                                                                                                                                                                                                                                                                                    | ~Lines | Tag   |
| -------------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----- |
| Schema DDL & frozen retention indexes                                                  | `109-113`, `148-206`, `208-219`, `351-357` | `SCHEMA_VERSION`, `CAPTURED_MEMORY_KINDS`, `HISTORY_TABLES_SQL`, `HISTORY_RETENTION_INDEXES_SQL`, `REFERENCE_SOURCES`                                                                                                                                                                                      | 115    | `[M]` |
| Pure validation, previewing, hashing & manifest parsing                                | `116-145`, `517-688`                       | `isValidHistoryInlay`, `validHistoryDependencies`, `errorText`, `failed`, `listLimit`, `cursorOf`, `sameKey`, `agingFrom`, `reasonOf`, `captureSummary`, `capturePreview`, `captureContentHash`, `parseStored`, `parseHashes`, `parseFields`, `parseHistoryMemoryManifest`, `validPreview`, `isPassResult` | 202    | `[M]` |
| Public result & store type contracts                                                   | `221-515`                                  | `ChatHistoryKey`, `ChatHistory*Result`, `ChatHistoryFileReport`, `ChatHistoryStore`, internal row types                                                                                                                                                                                                    | 295    | `[M]` |
| SQLite version probe & prepared statements                                             | `691-912`                                  | `readVersion`, `supported`, `prepareSource`, `prepareHistory`                                                                                                                                                                                                                                              | 222    | `[M]` |
| Connection lifecycle, verified-page LRU cache & write/guard wrappers                   | `919-1174`                                 | `createChatHistoryStore`, `rememberPage`, `validPageText`, `becomeUnavailable`, `closeSource`, `openSource`, `readSource`, `write`, `guard`, `open`, `rotateGeneration`, `initializeGeneration`, `readReplacementState`, `countedBytes`, `fileBytes`, `stateOf`                                            | 256    | `[M]` |
| Capture examination, inlay/asset dependency scanning & page repair                     | `1214-1552`                                | `examineChat`, `prepare` (326L inner closure)                                                                                                                                                                                                                                                              | 339    | `[M]` |
| Listing, pin, delete & status queries                                                  | `1554-1841`, `2272-2283`                   | `summary`, `chatKeys`, `examine`, `markOrphans`, `listLineages`, `listCaptures`, `pin`, `delete`, `status`, `replacementState`, `checkpointWal`, `readLastPass`                                                                                                                                            | 300    | `[M]` |
| Retention age/size-cap eviction & bounded incremental vacuum                           | `1181-1212`, `1843-2077`                   | `remove`, `cleanup` (with `removeCaptures` & `TRIM_BATCH=256` keyset walk), `incrementalVacuum`                                                                                                                                                                                                            | 267    | `[M]` |
| Pass recording & asset-mark reference chunk reader                                     | `2079-2129`                                | `recordPass`, `readReferenceChunk`                                                                                                                                                                                                                                                                         | 51     | `[M]` |
| Atomic history file swap (`ATTACH` / copy / recount / `DETACH`) & write-fence controls | `2131-2270`                                | `install`, `noteExternalWrite`, `beginCaptureFlight`, `captureFlightActive`, `writeCount`, `close`                                                                                                                                                                                                         | 140    | `[M]` |

All responsibilities serve one SQLite store, making it markedly more cohesive than `generationJobs.ts`, though pure validators/hashing, DDL/SQL prep, dependency scanning, retention eviction, and file install are cleanly separable `[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal calls** `[M]`: `validPreview -> parseStored`; `createChatHistoryStore` uses all 20 top-level helper functions. Inside `createChatHistoryStore`, `examineChat` wraps `prepare` (`1223-1548`), which reads source rows outside `BEGIN IMMEDIATE`, scans inlays/assets, then commits via `write()`. `delete`, `cleanup` (age + size + empty orphan passes) all share `remove()` (`1181-1212`) and temp table `temp.historyRemovalHashes`.
- **Key fan-out (12 modules; 11 value / 1 type)** `[M]`:
  - _Value_: `server/src/data/{chatStore,contentPages,memoryStore,resourceStore,sqliteMaintenance}.ts`, `server/src/data/upstream/assetReferences.ts`, `server/src/routes/storage.ts` (`isAssetStorageKey`), `shared/{chatCheckpoints,chatHistory,resources,valueKinds}.ts`.
  - _Type-only_: `shared/database.ts`.
  - _Architectural observation_: importing `isAssetStorageKey` from `server/src/routes/storage.ts` creates a mild data -> routes layer inversion `[J]`.
- **Key fan-in (`fanInProd=10`: 5 value / 5 type)** `[M]`:
  - _Value (5)_: `server/src/app.ts`, `server/src/data/assetLifecycle.ts`, `server/src/data/chatHistoryCapture.ts`, `server/src/data/chatHistoryFile/examineWorker.ts`, `server/src/data/chatHistoryFile/validate.ts`.
  - _Type-only (5)_: `server/src/data/chatHistoryFile/{examineRunner,runner}.ts`, `server/src/data/chatHistoryLoss.ts`, `server/src/data/chatHistoryPass.ts`, `server/src/routes/chatHistory.ts`.
- **SCC membership** `[M]`: **Completely acyclic** (`inValueStaticSCC=[]`, `inValueAllSCC=[]`, `inAnyEdgeSCC=[]`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable state**: 0 `[M]`.
- **Factory closure mutable state (8 bindings)** `[M]`: `db` (`933`), `statements` (`934`), `source` (`935`), `reason` (`936`), `writes` (`937`), `captureFlights` (`938`), `verifiedPageTexts` (`942`), `verifiedPageBytes` (`943`, bounded 8 MiB / 4 MiB per page entry).
- **SQLite temp-table state**: `temp.historyRemovalHashes` (`751`) lives on the connection for single-transaction removals and rolls back with failed writes `[M]`.
- **Side effects**: Synchronous `node:sqlite` read-write handle (`PRAGMA auto_vacuum = INCREMENTAL` before WAL, `journal_size_limit = 67108864`, `synchronous = FULL`, `foreign_keys = ON`), separate read-only `databaseFile` connection (`BUSY_TIMEOUT_MS`), filesystem probes/stats/mkdir (`mkdirSync`, `existsSync`, `lstatSync`, `statSync`), `console.warn` (`931`, injectable), `console.error` (`2232`) `[M]`.
- **Ownership**: Only `createChatHistoryStore` mutates `chat-history.sqlite` on the main thread; the worker opens the same file with `mode: "examine"` (`916`, `1056`, `1076-1081`) skipping initialization and recounting. Asset GC coordinates via `writeCount()`, `noteExternalWrite()`, and `beginCaptureFlight()` / `captureFlightActive()` `[M]`.

### 5. Async Processing, Execution Order & Data Consistency

- **Durable-open order invariant**: Existing files are probed read-only first (`1058-1071`) so an unsupported `user_version` or non-empty `user_version=0` DB is never modified by WAL checkpointing; fresh files set `PRAGMA auto_vacuum = INCREMENTAL` _before_ `journal_mode = WAL` (`1082-1089`). Both main and worker connections use `synchronous = FULL` `[M]`.
- **Prepare-then-lock-recheck (`examineChat`, `1214-1552`)**: Reads source rows, cuts pages, computes hashes/manifest/inlays, and retains full page text in `staged` _before_ `BEGIN IMMEDIATE`. Inside `write()` (`1452-1546`), it rechecks the lineage key (never regressing `chatSeq`, `revision`, or `memoryRevision`), repairs missing or corrupted pages even on equal `contentHash`, updates `countedBytes`, rotates `generation`, and increments `writes` only if `changed` `[M]`.
- **Rollback safety**: `write()` (`1025-1041`) catches failures, rolls back, and transitions the store to `unavailable` if `open.isTransaction` remains true after rollback. `readSource()` (`1008-1019`) runs one deferred `BEGIN`..`COMMIT` snapshot and closes the read-only connection on any throw `[M]`.
- **Retention invariants (`cleanup`, `1843-2031`)**: Reads live chats first (never deletes on source-read failure), protects every pinned capture and every live chat's newest capture (trashed or not), ages replaced captures from replacement time and gone chats' newest from `orphanedAt`, evicts `ordinary` before `beforeLoss` via keyset ranges over `HISTORY_RETENTION_INDEXES_SQL` inside `TRIM_BATCH=256` write transactions, recomputes exact shared-page prefix via `batchFreedBytes`, rechecks `unpinnedBySeqs` inside each write lock, and persists `overCap` `[M]`.
- **Atomic file install (`install`, `2131-2242`)**: Verifies `lstatSync` matches `report` (`isFile`, `size`, `mtimeMs`, `ino`), attaches `mode=ro&immutable=1`, checks `user_version`, verifies `expectedGeneration` and `replace`, checks pin limit, wipes and copies all 4 tables in one transaction, recounts `bytes` and throws to roll back on any count/byte mismatch, clears lineage keys, rotates `generation`, and detaches _outside_ the transaction (`finally`, `2228-2235`) `[M]`.
- **Single async loop (`incrementalVacuum`, `2033-2077`)**: Yields via `yieldTurn` (default `setImmediate`) between bounded steps (`maxSteps ?? 16`) with no transaction held open across yields; re-reads `db` after every yield in case `close()` ran `[M]`.
- **Latent error-handling bug spotted**: `checkpointWal()` (`1834-1840`) calls `failed(error)` inside `catch` without returning or logging it! Since `failed()` (`525-527`) is pure and returns `{ outcome: "failed", error }`, WAL checkpoint errors are silently swallowed `[M]`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Brand-new module in 30d**: All 25 commits are within the last 30 days (`4bbe9ac4b` initial commit through `850dd1f38` at 2026-12-25T02:21:25+09:00) `[M]`.
- **30d / 90d**: 25 commits, +2,927 / -643 (net +2,284, churn 3,570) `[M]`.
- **100c**: 0 commits `[M]`.
- **Distinct co-changed files (90d)**: 154 `[M]`.
- **Top co-changes (90d)** `[M]`: `docs/structure/chat-history.md` (14), `server/src/tests/chatHistoryStore.test.ts` (11), `server/src/data/assetLifecycle.ts` (9), `server/src/tests/chatHistoryFile.test.ts` (8), `server/src/data/resourceStore.ts` (8), `server/src/app.ts` (8), `server/src/tests/chatHistoryPass.test.ts` (7), `server/src/tests/chatHistoryRoutes.test.ts` (7), `shared/chatHistory.ts` (7), `server/src/data/chatHistoryPass.ts` (7), `server/src/tests/chatHistoryRetention.test.ts` (6), `server/src/tests/assetLifecycle.test.ts` (6).
- **Hotspot assessment**: Rapid initial feature delivery (capture -> retention -> asset mark -> file import/export -> worker offload -> streaming restore -> GC/vacuum) explains the 25 commits and 154 co-changes; churn should settle now that the core contract is in place `[J]`.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates**: 0 `[M]`.
- **Unreferenced private top-level declarations**: 0 `[M]`.
- **Verified minor defect**: `checkpointWal()` (`1834-1840`) calls `failed(error)` and discards the returned object (compare `promptSnapshots.ts:474`, which logs via `warnOnce("checkpointWal", error)`) `[M]`.
- **Cross-file duplication**: `errorText(error)` (`517-523`) is duplicated in `chatHistoryLoss.ts:42`, `chatHistoryPass.ts:93`, `llm/requests.ts:1992`, `mcp/jobTools.ts:83`, and `prompt/embeddings.ts:239` (though `chatHistoryStore.ts`'s wraps `String(error.message)` in `try-catch`) `[M]`.
- **Minor inline repetition**: `JSON.stringify([row.characterId, row.chatId])` lineage key encoding repeats in `chatKeys`, `markOrphans`, and `cleanup` (`1597, 1606, 1632, 1644, 1906, 1927`), and `liveChats` set building repeats in `markOrphans` (`1629-1635`) and `cleanup` (`1856-1863`) `[M]`.
- **Inlay regex scanner**: The forward-only `{{(?:inlay|inlayed|inlayeddata)::` loop inside `examineChat` (`1369-1399`) is subtle, self-contained, and cleanly extractable so it can be unit-tested independently `[J]`.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: Runtime line/branch coverage not measured.
- **Direct importing tests (dossier)**: 11 files, 10,056 total lines, 237 cases `[M]`:
  - `server/src/tests/chatHistoryRoutes.test.ts` (2,351L, dossier: 52; `rg -c` `it|test`: 37) `[M]`
  - `server/src/tests/assetLifecycle.test.ts` (2,042L, 51 cases) `[M]`
  - `server/src/tests/storageGc.test.ts` (1,051L, 19 cases) `[M]`
  - `server/src/tests/chatHistoryPass.test.ts` (941L, dossier: 23; `rg -c`: 20) `[M]`
  - `server/src/tests/chatHistoryStore.test.ts` (868L, dossier: 28; `rg -c`: 22) `[M]`
  - `server/src/tests/serverPerfH1.test.ts` (857L, 18 cases), `chatHistoryFile.test.ts` (671L, dossier: 13; `rg -c`: 10), `chatHistoryRetention.test.ts` (632L, dossier: 20; `rg -c`: 17), `chatHistoryLoss.test.ts` (464L, dossier: 11; `rg -c`: 9), `sqliteSynchronous.test.ts` (102L, 2 cases), `chatHistoryFixtures.ts` (77L, type-only) `[M]`.
- **Additional `rg`-verified e2e / indirect coverage**: `e2e/chatHistoryAndTrash.spec.ts`, `e2e/settingsSpacing.spec.ts` `[M]`.
- **Untested / subtle risk areas**:
  - `checkpointWal()` failure path is unlogged/untested (`1834-1840`), and `chatHistoryPass.ts:300` calls `history.checkpointWal?.()` ignoring any failure `[M]`.
  - `install()` post-commit `DETACH` failure (`2229-2235`) and stale attached-schema cleanup (`2147-2153`) are tricky to reproduce deterministically `[J]`.
  - Any refactor that changes `HISTORY_RETENTION_INDEXES_SQL` formatting/whitespace would break import validation of existing exported history files (`197-206`) `[M]`.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. tokens**: ~27,802 tokens (`bytes / 4`) `[E]` — moderate-to-high, mainly due to the 1,366L factory, 704L inline `return { ... }` object, and 339L `examineChat` nesting a 326L `prepare` function.
- **Owning docs checked** (via `node util/docsRead.mjs`): `docs/structure/chat-history.md` (31,720 bytes): `Scope`, `Capture and retention`, `Capture and read`, `Pass and cleanup`, `State`, `Invariants`, `Known Hazards` `[M]`.
- **Accuracy assessment**:
  - High accuracy: `HISTORY_TABLES_SQL`, `HISTORY_RETENTION_INDEXES_SQL`, `readReferenceChunk`, `examine`, `markOrphans`, `cleanup` (`TRIM_BATCH = 256`, `ordinary` before `beforeLoss`), `incrementalVacuum` (`maxSteps = 16`), `beginCaptureFlight`, `noteExternalWrite`, `synchronous = FULL`, `auto_vacuum = INCREMENTAL`, `generation` rotation, and `writeCount` all match source verbatim `[M]`.
  - Minor omission: the guide states "An uninterrupted run then checkpoints the history WAL" without mentioning that `checkpointWal()` (`1834-1840`) silently discards errors via unused `failed(error)` `[M]`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` during future feature changes (`P3`). Because the module is brand new, acyclic, strongly tested, and reasonably cohesive around one SQLite store, a sweeping redesign is unwarranted `[J]`. Extracting the pure schema/validation/inlay-scanner helpers and optionally the SQL prep and `cleanup` eviction routine will keep `chatHistoryStore.ts` well-bounded (~1,100–1,300L) with zero behavioral risk.
- **Extractable Units (Functions, Types, Responsibilities)**:
  1. `server/src/data/chatHistorySchema.ts` — `SCHEMA_VERSION`, `CAPTURED_MEMORY_KINDS`, `HISTORY_TABLES_SQL`, **verbatim untouched** `HISTORY_RETENTION_INDEXES_SQL`, `HistoryDependencies`, `validHistoryDependencies`, `isValidHistoryInlay`, `captureContentHash`, `capturePreview`, `parseHistoryMemoryManifest`, `validPreview`, `isPassResult`, `readVersion`, `supported`, `prepareSource`, `prepareHistory` (`109-206`, `517-912`). Re-export public items from `chatHistoryStore.ts`.
  2. `server/src/data/chatHistoryInlays.ts` (or inside `chatHistorySchema.ts`) — the pure forward-only inlay scanner (`findInlays` loop at `1369-1399`) + dependency collection helper, making it directly unit-testable against malformed `{{inlay::` inputs.
  3. Separate tiny bugfix PR (NOT mixed into extraction): fix `checkpointWal()` (`1834-1840`) to log via `warn` (matching `promptSnapshots.ts:474`) or return a `Refusal` if `chatHistoryPass.ts` wants to surface it.
  4. Optional later slice if retention evolves further: `server/src/data/chatHistoryRetention.ts` receiving `{ s, write, readSource, remove, rotateGeneration, countedBytes, now, bumpWrites }` for `cleanup` (`1843-2031`).
- **Parts That Must NOT Be Separated (& Why)**:
  - `db`, `statements`, `source`, `write()`, `guard()`, `becomeUnavailable()`, `writes`, and `captureFlights`: these enforce the single-connection transaction, rollback-to-unavailable, and asset-sweep write-fence invariants `[M]`.
  - `examineChat`'s `prepare()` -> `write()` handoff (`1452-1546`): splitting read vs commit risks weakening the staged-text repair guarantee and key monotonicity check `[J]`.
  - `HISTORY_RETENTION_INDEXES_SQL` text: **must remain byte-for-byte identical** because `chatHistoryFile/validate.ts` compares SQLite's stored SQL text `[M]`.
  - `install()` (`2131-2242`): single-transaction swap + `recount` verification + post-transaction `DETACH` should stay together.
- **Proposed File & Directory Structure**:
  ```text
  server/src/data/
    chatHistorySchema.ts     # extracted: DDL, frozen indexes, validators, hashing, prepared statements
    chatHistoryStore.ts      # slim store factory (~1,200–1,400L): connections, examine, CRUD, cleanup, vacuum, install
    chatHistoryPass.ts       # unchanged
    chatHistoryLoss.ts       # unchanged
    chatHistoryCapture.ts    # unchanged
    chatHistoryFile/         # unchanged
  ```
- **Dependencies Before vs After**:
  - _Before_: `chatHistoryStore.ts` imports `chatStore.ts`, `contentPages.ts`, `memoryStore.ts`, `resourceStore.ts`, `sqliteMaintenance.ts`, `upstream/assetReferences.ts`, and `routes/storage.ts`.
  - _After_: `chatHistorySchema.ts` holds static SQL & pure validators (still leaf relative to `chatHistoryStore.ts`); `chatHistoryStore.ts` imports `chatHistorySchema.ts` and re-exports all existing public symbols. Optionally move `isAssetStorageKey` to `shared/resources.ts` or `server/src/data/` in a separate cleanup to remove the data -> routes edge.
- **Circular Dependency Prevention Strategy**: Pure relative `.ts` imports with `import type` and erasable TS (T1/T2); `chatHistorySchema.ts` never imports `chatHistoryStore.ts`, preserving 0 SCCs.
- **Preserving Existing Public APIs**: Re-export `SCHEMA_VERSION`, `CAPTURED_MEMORY_KINDS`, `HISTORY_TABLES_SQL`, `HISTORY_RETENTION_INDEXES_SQL`, `validHistoryDependencies`, `captureContentHash`, `parseHistoryMemoryManifest`, all exported types, and `createChatHistoryStore` from `chatHistoryStore.ts`. Note `chatHistoryStore.test.ts` and `chatHistoryFile/validate.ts` continue working unchanged.
- **Phased Extraction Sequence**:
  1. **PR 1 (bugfix, standalone)**: Log or report `checkpointWal()` failure (`1834-1840`), with a focused test.
  2. **PR 2**: Extract `chatHistorySchema.ts` (DDL, pure validators, hashing, statement prep) + pure inlay scanner helper; re-export from `chatHistoryStore.ts`.
  3. **PR 3 (only if retention keeps churning)**: Extract `chatHistoryRetention.ts` and small `chatKeyId(characterId, chatId)` helper.
  4. **PR 4 (docs)**: Update `docs/structure/chat-history.md` file list and note `checkpointWal` error handling.
- **Tests to Reinforce Beforehand**:
  - Add a test for `checkpointWal()` error handling (PR 1).
  - Add direct unit tests for malformed/escaped `{{inlay::` scanning (multiline break inside `\\u2028`, repeated openings) once extracted, and a guard confirming `HISTORY_RETENTION_INDEXES_SQL` matches existing fixture exports byte-for-byte.
- **Phase-by-Phase Verification Methods**: `pnpm check:changed`, `pnpm --silent test:agent chatHistory assetLifecycle storageGc sqliteSynchronous`, `pnpm --silent test:agent --changed`, `pnpm check:tests`, `rg` for changed exports, and `pnpm check:docs` after PR 4.
- **Anticipated Side Effects & Rollback Procedures**: Zero runtime/schema risk if `HISTORY_RETENTION_INDEXES_SQL` is copied verbatim and `prepareHistory` still creates `temp.historyRemovalHashes` on the main connection. Rollback is a clean `git revert` per PR.
- **Tradeoffs / Drawbacks of Separation**: Splits `HISTORY_TABLES_SQL` and `prepareHistory` away from the methods executing them, adding one file hop when reading query SQL alongside callers. For a 2,284L store with 0 cycles, aggressive further splitting would hurt SQL locality.
- **Expected Agent Efficiency Gains** `[E]`: Pure schema/validation/file-import tasks read `chatHistorySchema.ts` (~7k tokens) instead of ~28k tokens (~75% reduction); store lifecycle/retention reads drop from ~28k to ~16–18k tokens (~35–40% reduction).

### 11. Scoring Breakdown

| Category                        | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                              |
| ------------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Necessity**                   |         |        |            |                                                                                                                                                                                       |
| 1. Responsibility entanglement  | 25      | 15     | High       | `[M]`/`[J]` 4–5 distinct sub-concerns (DDL/SQL prep, pure validation/hashing, `examine` dependency scanner, retention/eviction/vacuum, atomic `install`) under one store contract.    |
| 2. Change frequency & growth    | 20      | 12     | High       | `[M]` Brand-new in 30d: `commits30d=25`, `net30d=2284`, `churn30d=3570` -> High band (`net30d >= 1000`).                                                                              |
| 3. Function complexity          | 15      | 7      | High       | `[M]` `prepare` (`1223`) cyc 53 / cog 61 inside 339L `examineChat`; 6 fns >100L; factory closure 1,366L (<2,000L, no surcharge) -> Elevated band (6–9).                               |
| 4. Dependencies & coupling      | 15      | 6      | High       | `[M]` Moderate fan-out (12) / fan-in (10), 0 SCCs, but `cochangeDistinct90d=154` (>=40 threshold) -> lower High band (6–9).                                                           |
| 5. Agent navigation cost        | 15      | 7      | High       | `[E]`/`[J]` ~27,802 est. tokens (25k–40k band); 1,366L factory + 704L inline `return { ... }`; accurate guide.                                                                        |
| 6. File size                    | 10      | 4      | High       | `[M]` 2,284 lines -> `2,000–2,499` band (4).                                                                                                                                          |
| **Necessity Total**             | **100** | **51** | **High**   | `15 + 12 + 7 + 6 + 7 + 4 = 51` -> **P3** (since Risk < 55 and Lack of tests < 12).                                                                                                    |
| **Risk**                        |         |        |            |                                                                                                                                                                                       |
| 1. Data consistency & loss risk | 25      | 21     | High       | `[M]`/`[J]` Primary source-of-truth store for `chat-history.sqlite`; `readReferenceChunk` also fences live asset GC sweeps, so bugs can lose captures or live assets.                 |
| 2. Shared state & side effects  | 20      | 11     | High       | `[M]` 0 module bindings, 8 closure mutable bindings, SQLite temp table, 2 SQLite connections (`synchronous=FULL`), fs stats/mkdir, `console.warn`/`error` -> Moderate band (8–11).    |
| 3. Lack of tests                | 20      | 5      | High       | `[M]` 11 direct test files (10,056L, 237 cases) + e2e `chatHistoryAndTrash.spec.ts`; minor gap on `checkpointWal` silent failure and post-commit detach; runtime coverage unmeasured. |
| 4. Async & order dependencies   | 15      | 5      | High       | `[M]` 1 async fn / 1 await (`incrementalVacuum`), synchronous SQLite with ordering invariants (read-only probe, `auto_vacuum` before WAL, prepare-then-recheck, `captureFlights`).    |
| 5. Impact on external APIs      | 10      | 7      | High       | `[M]` `fanInProd=10`, persisted `SCHEMA_VERSION=1` format, and frozen `HISTORY_RETENTION_INDEXES_SQL` text validated verbatim on import.                                              |
| 6. Circular dependency risk     | 10      | 0      | High       | `[M]` Acyclic across value and type-only graphs (`[]`, `[]`, `[]`).                                                                                                                   |
| **Risk Total**                  | **100** | **49** | **High**   | `21 + 11 + 5 + 5 + 7 + 0 = 49`.                                                                                                                                                       |
