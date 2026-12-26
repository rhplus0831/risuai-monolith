## `server/src/data/memoryStore.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Canonical proposed path reconciliation (main-agent final review): `server/src/data/memory/schema.ts` is the unified home for `MEMORY_*_SQL` extracted from `server/src/data/chatStore.ts` plus memory-store table helpers. Coordinate with `server/src/data/storePrimitives.ts` so `memoryStore.ts` drops its value imports from `chatStore.ts` and `resourceStore.ts`.

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P2`
- **Necessity**: **62 / 100** | **Risk**: **59 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                          | Value                                     | Tag           | Notes                                                                                                                                                                                                         |
| ------------------------------- | ----------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total lines                     | 2,805                                     | `[M]`         | Baseline `433a985e0`; dossier matches `wc -l` (2,806 split lines with trailing newline)                                                                                                                       |
| Code / Comment / Blank lines    | 2,256 / 414 / 135 (verified)              | `[M]`         | **Dossier discrepancy**: dossier reports `2,710 / 71 / 24`; verified script counts 414 comment lines and 135 blank lines                                                                                      |
| Bytes / Est. tokens (`bytes/4`) | 143,912 B / ~35,978 tokens                | `[M]` / `[E]` | Dossier `estTokensChars4`                                                                                                                                                                                     |
| Named fns / Callable total      | 126 / 189                                 | `[M]`         | Dossier AST                                                                                                                                                                                                   |
| Max function (lines)            | `createMemoryTables` (1,046L, L1378–2423) | `[M]`         | Factory wrapper (cyclomatic 4); also `createRecordSet` (350L, L736–1085) and `createChapterTables` (269L, L1103–1371)                                                                                         |
| Max cyclomatic                  | 31 (`walkMemorySnapshot`, L2549)          | `[M]`         | 127L leaf fn; avg 3.98, sum 502; inner `write` (L1653) is 44L, cyclomatic 23                                                                                                                                  |
| Max cognitive / Max nesting     | 49 (`walkMemorySnapshot`) / 4             | `[M]`         | Dossier AST                                                                                                                                                                                                   |
| Imports (value / type-only)     | 11 total (7 value / 4 type)               | `[M]`         | `fanOutCount`: 8 internal (6 value, 2 type) + external `node:crypto`, `node:sqlite`                                                                                                                           |
| Exports (value / type-only)     | 15 / 13                                   | `[M]`         | Includes `createMemoryTables`, `checkMemoryRow`, `walkMemorySnapshot`, `createMemoryStagingSink`, `copyStagedMemory`, `messageSourceHash`, `greetingSourceHash`, `projectChatMemory`, dead `keptPromptRunIds` |
| Fan-in prod / direct test       | 27 (14 value) / 47 test files             | `[M]`         | 55,811 direct test lines, 1,073 direct test cases across dossier list `[M]`                                                                                                                                   |
| Module mutable bindings         | 0                                         | `[M]`         | Zero module-level mutable state; connection-local TEMP tables/triggers created inside factories                                                                                                               |
| Async functions / `await` count | 0 / 0                                     | `[M]`         | **100% synchronous** (critical SQLite transaction invariant)                                                                                                                                                  |
| Duplicate 8-line windows        | 0                                         | `[M]`         | Dossier `internalDuplicates8Line`                                                                                                                                                                             |

### 2. Responsibilities & Code Locations

| Responsibility                                                                    | Line range(s) | Key symbols                                                                                                                                                                                                                                                                                                         | Approx. lines | Tag   |
| --------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Types, table metadata & held-candidate helpers                                    | L101–301      | `MEMORY_TABLES`, `MEMORY_RECORD_TABLES`, `MEMORY_STAGED_TABLES`, `MEMORY_TABLE_COLUMNS`, `checkedHeldText`, `heldTextOf`, `heldListing`                                                                                                                                                                             | 201           | `[M]` |
| Row SQL builders, validation & claim checks                                       | L304–512      | `listedColumns`, `writtenColumns`, `insertRecordSql`, `prepareTable`, `recordRow`, `TRASHED_PAGE_COLUMN`, `memoryRowClaims`, `checkMemoryRow`, `changedKinds`                                                                                                                                                       | 209           | `[M]` |
| Run summaries, rollups, partial indexes & receipt protection                      | L518–729      | `listedRunKind`, `prepareRunSummary`, `openMemoryRollups`, `mergeRunAggregates`, `reconcileChapters`, dead `keptPromptRunIds`, `runIndexSchema`, `snapshotRunIndexesSql`, `prepareReceiptProtection`, `prepareReceiptRollup`                                                                                        | 212           | `[M]` |
| Generic live/staged record-set factory                                            | L736–1085     | `createRecordSet` (`assertOneScene`, `prepareKind`, `pruneRunReceipts`, `pruneRunPrompts`, `listing`, `write`, `writerStatus`, `retryRun`, `bodies`, `trashedPages`)                                                                                                                                                | 350           | `[M]` |
| Timeline chapter storage & TEMP claim triggers                                    | L1088–1371    | `MemoryRebuildPlanEntry`, `RebuildRow`, `createChapterTables` (`memory_chapter_claim_ids`, `refreshClaims`, `save`, `planRemap`, `copy`)                                                                                                                                                                            | 284           | `[M]` |
| Store factory: SQL prep, health scans, `memory_record_versions`, trash & live API | L1378–2228    | `createMemoryTables`: `eventHealth`, `pageHealth`, `selectUnsupportedPages`, `selectOverBudgetPages`, `recordRevisionOf` TEMP triggers (L1756–1797), `readContents`, `readKindPage`, `readRecordRevision`, `readHealth`, `write`, `pruneTrash`, unused `pruneTrashedPages`, `appendRun`, `summarizeRuns`, `replace` | 851           | `[M]` |
| Staged rebuild state machine & swap                                               | L2229–2423    | `rebuild`: `begin`, `readContents`, `readRecord`, `write`, `advance`, `status`, `plan`, `noteStop`, `noteSourceReplaced`, `swap`, `abandon`                                                                                                                                                                         | 195           | `[M]` |
| Native snapshot layout, validation walk, staging sink & copy                      | L2425–2742    | `memoryStateLayout`, `walkMemoryChapters`, `walkMemoryFacts`, `walkMemorySnapshot`, `createMemoryStagingSink`, `copyStagedMemory`                                                                                                                                                                                   | 318           | `[M]` |
| Source hashing & HypaV3 projection helpers                                        | L2751–2805    | `messageSourceHash`, `greetingSourceHash`, `lastMemoryManifest`, `orderMemoryEvents`, `projectChatMemory`                                                                                                                                                                                                           | 55            | `[M]` |

Roughly **7–8 distinct persistence sub-concerns** live together inside one file (crossing `store.md`, `pages.md`, `projection.md`, `rebuild.md`, and `writer.md`), even though they share the `memory_*` SQLite schema `[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal call flow** `[M]`: `createMemoryTables` composes `createRecordSet` twice (live + staged) and `createChapterTables`, plus inline health, trash, rollup, `memory_record_versions`, and `rebuild` closures. `walkMemorySnapshot` calls `memoryStateLayout`, `walkMemoryChapters`, `walkMemoryFacts`, `checkMemoryRow`, `checkedHeldText`. `createMemoryStagingSink` and `copyStagedMemory` reuse `insertRecordSql`, `writtenColumns`, and `openMemoryRollups`.
- **Fan-out (8 internal)** `[M]`:
  - `server/src/data/chatStore.ts:60` (value: `STAGED_CHAT_SEQS`)
  - `server/src/data/resourceStore.ts:61-69` (value: `isValidResourceId`, `nextRevision`, `ResourceConflictError`, `ResourceValidationError`, `serialize`, `snapshotRows`, `snapshotTableGroup`)
  - `shared/contextReport.ts`, `shared/database.ts` (type), `shared/memory.ts` (type), `shared/resources.ts`, `shared/structuredMemory.ts`, `shared/valueKinds.ts`.
- **Fan-in prod (27 total; 14 value)** `[M]`:
  - `resourceStore.ts:136` (7 runtime imports), `checkpointStore.ts:31` (`checkMemoryRow`, `memoryRowClaims`), `upstream/exportDatabase.ts:62` (`projectChatMemory`), `chatHistoryCapture.ts`, `chatHistoryFile/validate.ts`, `chatHistoryStore.ts`, `routes/structuredMemory.ts` (`messageSourceHash`), `prompt/memory/structured/{analysis,chapters,reconcile,window,writer}.ts`, plus 13 type-only importers (`pages.ts`, `edits.ts`, `facts.ts`, etc.).
- **CRITICAL: 7-file static value SCC membership** `[M]` (verified multiline imports):
  - SCC: `{ chatStore.ts, chats.ts, checkpointStore.ts, dataHealth.ts, memoryStore.ts, resourceStore.ts, snapshots.ts }`.
  - Exact value edges touching `memoryStore.ts`:
    - `memoryStore.ts:60` -> `chatStore.ts` (`STAGED_CHAT_SEQS`)
    - `memoryStore.ts:61` -> `resourceStore.ts` (7 helpers/errors)
    - `resourceStore.ts:136` -> `memoryStore.ts` (`copyStagedMemory`, `createMemoryStagingSink`, `createMemoryTables`, `memoryStateLayout`, `projectChatMemory`, `snapshotRunIndexesSql`, `walkMemorySnapshot`)
    - `checkpointStore.ts:31` -> `memoryStore.ts` (`checkMemoryRow`, `memoryRowClaims`).
  - Also in 31-file `inAnyEdgeSCC` when type edges are included. Safe today only because imported functions/classes are called inside function bodies, **not** during top-level module evaluation `[M]`.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable state**: None (`moduleMutableBindings: 0`) `[M]`.
- **Dossier side-effect false positives verified** `[M]`: Dossier reports `fsCalls: 1`; actual scan finds **0 `fs` calls**, **0 DOM/storage**, **0 `console.*`**. All persistence runs through the caller-supplied `DatabaseSync`.
- **Connection-local SQLite TEMP state & triggers** `[M]`:
  - `prepareReceiptProtection` (L672–718): creates TEMP tables `memory_receipt_chat`, `memory_patch_receipts` + 3 TEMP triggers on `main.memory_events` + closure cache `let cached: { key: string; ids: string[] } | undefined` (L701).
  - `createChapterTables` (L1108–1154): registers custom deterministic JS function `memory_chapter_claim_ids`, creates TEMP tables `memory_chapter_claims`, `memory_chapter_versions`, `memory_chapter_meta` + 4 TEMP triggers on `main.memory_chapters` and `main.chats`.
  - `createMemoryTables` (L1756–1797): creates TEMP tables `memory_record_versions`, `memory_record_meta` + **13 TEMP triggers** (`insert`/`update`/`delete` on `memory_pages`, `memory_events`, `memory_threads`, `memory_facts`, plus `chats` delete).
  - All three invalidate on `PRAGMA data_version` so external SQLite commits trigger refreshes while rollbacks undo TEMP state atomically.
- **Per-call `db.prepare()` observations** `[M]`: `readRunRollup` (L1430), `removeTrashedPages` (L1596), `clearRunRollup` (L1629), and `createMemoryStagingSink.rollup` (L2697) prepare statements dynamically on each call rather than reusing prepared statements.
- **Ownership**: `resourceStore.ts` owns the connection, epoch check, and synchronous transactions; `memoryStore.ts` joins the caller's open transaction and never calls `BEGIN`/`COMMIT`.

### 5. Async Processing, Execution Order & Data Consistency

- **100% synchronous** (`asyncFnCount: 0`, `awaitCount: 0`) `[M]`. This is a core repository invariant (`server-resources.md`: keep `store.transaction` synchronous).
- **Intra-transaction write ordering invariants** `[M]`:
  - `createRecordSet.write` (L1052–1084): `prepareKind` (including `assertOneScene` and byte-size cap) runs entirely **before** any `DELETE` or `UPSERT` -> removals -> upserts -> `pruneRunPrompts` (which calls `pruneRunReceipts`) or `pruneRunReceipts`.
  - `write` (L1653–1696): `checkedBase` -> `changedKinds` -> no-op check -> `live.write` -> `clearRunRollup` (if clearing empty runs) -> `upsertRevision` -> `setDeclined` -> `setHeld` -> `reconcileChapters` (unless `remappingChapters`) -> `deleteChapters` (if `dropChapters`).
  - `rebuild.swap` (L2395–2411): `chapters.planRemap` (reads old events) -> live `write(..., { remappingChapters: true })` -> `applyChapterRemap?.()` -> `reconcileChapters` -> `deleteChapters` (only `fresh`) -> `copyStagedRuns` -> `live.pruneRunPrompts` -> `removeRun`.
  - `copyStagedMemory` (L2720–2742): must run after `copyStagedChats` and before `copyStagedCheckpoints`.
- **Subtle schema/validation invariants** `[M]`: `recordRow` sets `type = "trashed"` on trashed pages while preserving `data` verbatim (scene pages cannot be trashed); `TRASHED_PAGE_COLUMN` keeps trashed pages out of `pages` listings without JSON parsing. `selectAdoptableChat` (L1388–1396) mirrors `allowsAdoption` in `writer.ts:373` in SQL. `createdRevision` is stamped by the store and preserved on update. `walkMemorySnapshot` keeps JSON verbatim (preserving `JSON.rawJSON` spellings that re-serialization could lengthen past `MAX_READ_RESPONSE_BYTES`).
- **Build rollback sensitivity** `[M]`: `adoptionDeclined` and `heldCandidates` have legacy snapshot layouts (`MEMORY_STATE_COLUMNS_BEFORE_DECLINE`, `MEMORY_STATE_COLUMNS_BEFORE_HELD`, L270–271), but `store.md:187` notes older builds before `adoptionDeclined` refuse newer snapshots whole.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Churn** `[M]` (dossier `git`, last commit `916a6a615` on `2026-12-23T11:24:59+09:00`):
  - 30d: **44 commits**, +1,599 / -441 (**net +1,158**, churn 2,040).
  - 90d: **76 commits**, +3,680 / -875 (**net +2,805**, churn 4,555).
- **Co-changed files (334 distinct in 90d)** `[M]`:
  - `shared/structuredMemory.ts` (42), `server/src/tests/memoryStore.test.ts` (37), `docs/structure/structured-memory/records.md` (35), `server/src/data/resourceStore.ts` (32), `src/ts/process/structuredMemory.svelte.ts` (32), `server/src/routes/structuredMemory.ts` (31), `structuredMemoryRoutes.test.ts` (30), `server/src/data/chatStore.ts` (21), `server/src/prompt/memory/structured/writer.ts` (15).
- **Conflict hotspot insight** `[J]`: High co-change with `shared/structuredMemory.ts`, `resourceStore.ts`, `chatStore.ts`, and `routes/structuredMemory.ts` reflects schema/health/rebuild changes cascading through the 7-file SCC.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicate windows**: `0` `[M]`.
- **Dead / unused exports verified via `rg`** `[M]`:
  1. **`keptPromptRunIds` (L610–622)**: **Zero callers anywhere** in `src/`, `server/`, `shared/`, `util/`, or `e2e/`! Only referenced in `docs/structure/structured-memory/writer.md:165` and the 2026-12-02 stale-comments audit report (`pruneRunPrompts`'s comment now accurately cites `latestRetry` and `selectRunsHoldingPrompts`, unlike the older audit report).
  2. **`pruneTrashedPages` (L2126–2136)**: **Zero production callers** — only `server/src/tests/storageGc.test.ts:587,591,595` and pass-through wrapper `resourceStore.ts:3331`. Checks no epoch, `baseRevision`, or rebuild state (explicitly noted in `store.md:194` and `pages.md:254`).
- **Unreferenced private top-level declarations**: None (`[]`) `[M]`.
- **Cross-file logic mirror**: `selectAdoptableChat` SQL (L1388–1396) duplicates `writer.ts:373` `allowsAdoption`; `overBudgetLengthSql` (L1489–1491) uses SQLite code-point `length()` vs JS UTF-16 `memorySectionOverBudget` (documented advisory difference, L1466–1469).

### 8. Test Coverage & Regression Risks

- **Direct tests** `[M]`: **47 direct test files** (`55,811` lines, `1,073` cases across dossier):
  - Core suites: `server/src/tests/memoryStore.test.ts` (1,887L, 46 `it`/`test` lines / dossier 57 cases), `server/src/tests/memoryStore.history.test.ts` (1,185L, 33 `it`/`test` / dossier 37 cases), `server/src/tests/restoreStage.test.ts`, `server/src/tests/storageGc.test.ts`, `server/src/tests/backups.chats.test.ts`, plus `structuredMemoryRoutes*.test.ts` and `prompt/memory/structured/*.test.ts`.
  - `server/src/data/memoryStore.ts` is also indirectly hammered by `resourceStore.test.ts`, `upstreamExport.test.ts`, `chatHistoryRoutes.test.ts`.
- **Regression gaps / untested risks** `[J]`:
  - `readRecordRevision` / `memory_record_versions` (L1756–1797, L1877–1880): only consumer is `server/src/prompt/dynamicSources.ts:50` — verify dedicated tests for `PRAGMA data_version` pruning and run-write/chapter-write non-invalidation exist before moving those triggers.
  - `resourceStore.ts` + `memoryStore.ts` module load order (TDZ sensitivity in the 7-file static value SCC) is tested only implicitly by booting/importing.
  - **Runtime line/branch coverage not measured** (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost** `[E]`/`[J]`: ~35,978 est. tokens (`bytes/4`), 2,805L. Navigating `createMemoryTables` (1,046L) forces agents to load 4–5 chunks to distinguish schema validation, health SQL, TEMP triggers, rollups, chapter tables, rebuild staging, and snapshot walking.
- **Owning docs checked via `node util/docsRead.mjs`** `[M]`: `docs/structure/structured-memory/store.md` (whole, 14,683B), `pages.md`, `server-resources.md` (`Store connection`, `Coupling`, `Invariants`, `Known Hazards`).
- **Concrete doc drift verified** `[M]`:
  1. **`readRecordRevision` & `memory_record_versions` (L1756–1797, L1877–1880) are completely undocumented** — `rg -n "readRecordRevision|memory_record_versions" docs/` returns **0 matches** across all guides (even though `dynamicSources.ts:50` depends on it!).
  2. `docs/structure/structured-memory/writer.md:165` still cites dead export `keptPromptRunIds` (`L610`).
  3. `store.md` accurately documents `pruneTrashedPages` (`L194`), `TRASHED_PAGE_COLUMN`, `adoptionDeclined` rollback cost, `snapshotRunIndexesSql`, and `reconcileChapters`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` (`P2`). Wait for upfront design around the **7-file static value SCC** (don't move `memoryStore.ts` blindly!) and do **not** split the synchronous `createMemoryTables` write transaction across async boundaries. Extract self-contained leaf/domain submodules into `server/src/data/memory/` (matching `server/src/data/restore/`, `chatHistoryFile/`, `normalize/`), keeping `server/src/data/memoryStore.ts` as the stable facade `[J]`.
- **Extractable Units (Functions, Types, Responsibilities)**:
  1. `server/src/data/memory/sourceHash.ts` (~60L): `messageSourceHash`, `greetingSourceHash`, `lastMemoryManifest`, `orderMemoryEvents`, `projectChatMemory`. Zero SQLite/SCC dependency (`node:crypto` + `shared/*` only)! Immediately removes `routes/structuredMemory.ts`, `writer.ts`, `chapters.ts`, `window.ts`, and `exportDatabase.ts` from importing the SQLite store file just for hashing/projection!
  2. `server/src/data/memory/schema.ts` (~230L): `MemoryTable`, `MEMORY_TABLES`, `MEMORY_RECORD_TABLES`, `MEMORY_STAGED_TABLES`, `MEMORY_TABLE_COLUMNS`, `MEMORY_STATE_COLUMNS_BEFORE_*`, `TRASHED_PAGE_COLUMN`, `listedColumns`, `writtenColumns`, `insertRecordSql`, `recordRow`, `memoryRowClaims`, `checkMemoryRow`, `checkedHeldText`, `heldTextOf`, `heldListing`, `isPositiveSafeInteger`.
  3. `server/src/data/memory/rollups.ts` (~215L): `listedRunKind`, `prepareRunSummary`, `openMemoryRollups`, `mergeRunAggregates`, `runIndexSchema`, `snapshotRunIndexesSql`, `prepareReceiptProtection`, `prepareReceiptRollup` (drop dead `keptPromptRunIds` only after doc update and confirming no external caller).
  4. `server/src/data/memory/chapters.ts` (~290L): `reconcileChapters`, `createChapterTables`.
  5. `server/src/data/memory/snapshot.ts` (~320L): `memoryStateLayout`, `walkMemoryChapters`, `walkMemoryFacts`, `walkMemorySnapshot`, `createMemoryStagingSink`, `copyStagedMemory` (receives `STAGED_CHAT_SEQS` / `snapshotRows` / `snapshotTableGroup` via imports or parameters to avoid worsening the SCC).
  6. Keep `createRecordSet`, `createMemoryTables` (health SQL, `memory_record_versions`, trash, `write`, `replace`, `rebuild` — or optionally `rebuild.ts` once the above settle) in `server/src/data/memoryStore.ts` (~900–1,100L).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `write`, `replace`, `rebuild.swap`, `pruneTrash`, and `reconcileChapters` strictly synchronous inside the caller's `DatabaseSync` transaction.
  - Keep `recordRow` as the single shared column validator for both live writes (`prepareKind`) and snapshot walks (`checkMemoryRow`).
  - Keep `memory_tables` live & staged definitions sharing one `createRecordSet` factory so rules cannot diverge.
  - Do **not** touch `MEMORY_TABLE_COLUMNS` / `TRASHED_PAGE_COLUMN` / `JSON.rawJSON` verbatim `data` handling (persisted snapshot format).
- **Proposed File & Directory Structure**:
  ```text
  server/src/data/
    memoryStore.ts           # facade + re-exports + createRecordSet + createMemoryTables (live/health/trash/rebuild)
    memory/
      sourceHash.ts          # pure hashing + orderMemoryEvents + projectChatMemory (breaks fan-in to SCC!)
      schema.ts              # table metadata, column builders, recordRow, checkMemoryRow, held helpers
      rollups.ts             # run summaries, rollups, partial indexes, TEMP receipt protection
      chapters.ts            # reconcileChapters + createChapterTables
      snapshot.ts            # memoryStateLayout, walkMemorySnapshot, staging sink, copyStagedMemory
  ```
- **Dependencies Before vs After**:
  - Before: `memoryStore.ts` sits in the 7-file value SCC with **27 prod importers** (14 value), including hash-only callers like `window.ts`, `routes/structuredMemory.ts`, `writer.ts`, `chapters.ts`, `exportDatabase.ts`.
  - After: Hash/projection callers depend on pure leaf `memory/sourceHash.ts` (zero SCC edge). `memory/schema.ts`, `memory/rollups.ts`, `memory/chapters.ts`, `memory/snapshot.ts` sit cleanly below `memoryStore.ts`. Note: `resourceStore.ts` helpers (`ResourceValidationError`, `serialize`, `isValidResourceId`, etc.) could be passed or extracted to a tiny leaf `data/sqliteErrors.ts` / `data/serialize.ts` in a separate SCC-breaking effort to eliminate the 7-file SCC entirely.
- **Circular Dependency Prevention Strategy**: Keep all `memory/*.ts` modules importing **only** `shared/*`, `node:*`, and lower `memory/*.ts` leaves — never `resourceStore.ts` or `chatStore.ts` directly (inject `STAGED_CHAT_SEQS`, `serialize`, `snapshotRows`, `snapshotTableGroup`, or `ResourceValidationError` from `memoryStore.ts`, or extract those leaves first). Use `import type`, relative `.ts` extensions, and erasable TS syntax (`server/tsconfig.json`).
- **Preserving Existing Public APIs**: Re-export every existing public type, constant, and function from `server/src/data/memoryStore.ts` so all 27 prod and 47 test importers remain untouched during extraction.
- **Phased Extraction Sequence**:
  1. Document `readRecordRevision` / `memory_record_versions` in `docs/structure/structured-memory/store.md` and verify tests for `PRAGMA data_version` trigger invalidation; separately decide whether to remove dead `keptPromptRunIds` (and doc ref in `writer.md:165`) and unused-in-prod `pruneTrashedPages` (with `storageGc.test.ts` migration).
  2. Extract `memory/sourceHash.ts` (pure, zero SCC risk) and re-export from `memoryStore.ts`.
  3. Extract `memory/schema.ts` and `memory/rollups.ts` (injecting `serialize` / error constructors to keep leaves SCC-free!).
  4. Extract `memory/chapters.ts` and `memory/snapshot.ts` (re-export from `memoryStore.ts`).
  5. Optional follow-up: extract `readRunRollup`/`removeTrashedPages`/`clearRunRollup` cached statements and `rebuild` sub-object into `memory/rebuild.ts`.
- **Tests to Reinforce Beforehand**:
  - Dedicated test verifying `readRecordRevision` moves on `memory_{pages,events,threads,facts}` mutations, ignores `memory_runs` and `memory_chapters`, and prunes deleted chats on `data_version` bump.
  - Explicit module-load smoke test ensuring no TDZ when importing `memoryStore.ts` first vs `resourceStore.ts` first vs `chatStore.ts` first in a fresh Node process.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`
  - `pnpm --silent test:agent memoryStore restoreStage backups storageGc upstreamExport`
  - `pnpm --silent test:agent --changed`
  - `pnpm test:slow` (for `backups.test.ts` archive record cap case) when touching `snapshot.ts`
  - `pnpm check:docs`, `pnpm check:tests` when updating guides/tests.
- **Anticipated Side Effects & Rollback Procedures**:
  - Main risk: TDZ / init-order breakage in the 7-file static value SCC under Node ESM type stripping, or subtly breaking `snapshotRunIndexesSql` / `MEMORY_TABLE_COLUMNS` compatibility. Mitigation: keep `memory/*.ts` free of `resourceStore.ts`/`chatStore.ts` value imports; run `node server/src/main.ts` / fresh-process import check and `restoreStage.test.ts`. Rollback: revert PR.
- **Tradeoffs / Drawbacks of Separation**:
  - Parameterizing `serialize` / `STAGED_CHAT_SEQS` adds minor dependency plumbing unless a repo-wide leaf helper (`data/validation.ts` / `data/sqliteHelpers.ts`) is extracted first.
  - Splits SQL schema reasoning across 5 files inside `memory/`.
- **Expected Agent Efficiency Gains** `[E]`:
  - Tasks targeting hashing/projection drop from ~36k tokens to ~1k tokens (**~97% savings**); snapshot/chapter/rollup edits drop to ~4k–6k tokens (**~80–85% savings** `[E]`).

### 11. Scoring Breakdown

| Dimension     | Category                    | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                                  |
| ------------- | --------------------------- | ------- | ------ | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity     | Responsibility entanglement | 25      | 20     | High       | 7–8 distinct sub-concerns (CRUD, rollups/receipt triggers, chapters/TEMP claims, health SQL, `memory_record_versions`, trash, rebuild swap, snapshot walk/staging, source hashes/projection) `[M]`/`[J]`. |
| Necessity     | Change frequency & growth   | 20      | 15     | High       | 76 commits/90d, 44 commits/30d, net +1,158L/30d (`>= 1000`), net +2,805L/90d `[M]`.                                                                                                                       |
| Necessity     | Function complexity         | 15      | 5      | High       | `createMemoryTables` 1,046L is a factory (cyclomatic 4); max leaf `walkMemorySnapshot` 127L, cyclomatic 31, cognitive 49 `[M]`.                                                                           |
| Necessity     | Dependencies & coupling     | 15      | 9      | High       | `fanInProd: 27` (14 value), 7-file static value SCC, `cochangeDistinct90d: 334` `[M]`.                                                                                                                    |
| Necessity     | Agent navigation cost       | 15      | 8      | High       | ~35,978 est. tokens `[E]`, 2,805L, 1,046L factory, undocumented `readRecordRevision`/`memory_record_versions` `[M]`/`[J]`.                                                                                |
| Necessity     | File size                   | 10      | 5      | High       | 2,805 lines (`2,500–2,999` band) `[M]`.                                                                                                                                                                   |
| **Necessity** | **Total**                   | **100** | **62** | **High**   | **Borderline P2/P3 -> P2 by Risk & SCC**                                                                                                                                                                  |
| Risk          | Data consistency & loss     | 25      | 23     | High       | Primary SQLite source-of-truth store, transactions, snapshot admission/copy, rebuild swap, and receipt rollups `[M]`.                                                                                     |
| Risk          | Shared state & side effects | 20      | 12     | High       | 0 module mutables, 0 fs/DOM/console, **but** 20 TEMP triggers across 3 subsystems, custom SQLite function, `PRAGMA data_version` caches, persistent SQLite writes `[M]`.                                  |
| Risk          | Lack of tests               | 20      | 3      | Medium     | 47 direct test files (55,811L, 1,073 cases); minor `readRecordRevision` / load-order gaps; coverage unmeasured `[M]`.                                                                                     |
| Risk          | Async & order dependencies  | 15      | 4      | High       | 0 async/await (strictly sync), but critical intra-transaction ordering in `write`, `rebuild.swap`, `copyStagedMemory` `[M]`.                                                                              |
| Risk          | Impact on external APIs     | 10      | 9      | High       | `fanInProd: 27`, persisted SQLite schema, snapshot format & build rollback compatibility, hash versions `v1–v3`, revision token format `[M]`.                                                             |
| Risk          | Circular dependency risk    | 10      | 8      | High       | Member of 7-file static value SCC (`chatStore`, `chats`, `checkpointStore`, `dataHealth`, `memoryStore`, `resourceStore`, `snapshots`) `[M]`.                                                             |
| **Risk**      | **Total**                   | **100** | **59** | **High**   | **`>= 55` + 7-file SCC triggers `P2` upfront design**                                                                                                                                                     |
