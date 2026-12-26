## `server/src/prompt/memory/hypav3.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **51 / 100** | **Risk**: **46 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                               | Value                                                                                                                                                                                 | Tag           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Total lines (code / comment / blank) | 2,794 (2,621 / 122 / 51)                                                                                                                                                              | `[M]`         |
| Bytes / Est. tokens (`bytes / 4`)    | 114,994 B / ~28,749 tokens                                                                                                                                                            | `[M]` / `[E]` |
| Named functions / All callables      | 66 / 150                                                                                                                                                                              | `[M]`         |
| Functions > 50L / > 100L / > 200L    | 11 / 4 / 3                                                                                                                                                                            | `[M]`         |
| Largest function                     | `selectExperimental` (`L1919–L2266`, 348L, CC=35, Cog=67)                                                                                                                             | `[M]`         |
| Max cyclomatic complexity            | 42 (`selectStandard`, `L1580–L1917`, 338L; avg 6.3, sum 416)                                                                                                                          | `[M]`         |
| Max cognitive complexity             | 77 (`selectStandard`)                                                                                                                                                                 | `[M]`         |
| Max nesting depth                    | 5                                                                                                                                                                                     | `[M]`         |
| Other large functions                | `prepareHypaV3` (`L396–L647`, 252L, CC=38, Cog=51), `executeHypaV3Plan` (`L1192–L1341`, 150L, CC=31, Cog=63), `HypaProcesserEx` (`L2673–L2794`, 122L)                                 | `[M]`         |
| Imports (total / value / type-only)  | 13 (10 / 3) + external `node:crypto`                                                                                                                                                  | `[M]`         |
| Exports (value / type-only)          | 14 / 21 (35 total)                                                                                                                                                                    | `[M]`         |
| Fan-in (prod / test direct)          | 5 (4 real prod + 1 test fixture) / 9 direct (7,266L, 155 cases)                                                                                                                       | `[M]`         |
| Module mutable bindings              | 0                                                                                                                                                                                     | `[M]`         |
| Async functions / `await` count      | 19 / 49                                                                                                                                                                               | `[M]`         |
| Side-effect indicators               | 0 `fetch`, 0 timers, 0 `fs`, 0 `console.*`, 10 `try/catch`, **0 real DOM/storage** (dossier `storageDom: 29` is a false positive matching variable name `window` — verified via `rg`) | `[M]`         |
| Duplicate 8-line windows             | **67** (heavily concentrated between `selectStandard` and `selectExperimental`)                                                                                                       | `[M]`         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                   | Line Range    | Key Symbols                                                                                                                                                                                         | Approx. Lines | Evidence |
| ------------------------------------------------------------------------------------------------ | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------- |
| Public types & chunk-separator splitting with 5 s budget & shared regex cache                    | `L65–L158`    | `SummaryChunk`, `HypaV3Result`, `LOCAL_SUMMARIZATION_UNSUPPORTED`, `splitBySeparator`                                                                                                               | 94            | `[M]`    |
| Ledger, prepare, plan, execution, and checkpoint contracts                                       | `L161–L390`   | `HypaV3Implementation`, `HypaV3Ledger`, `HypaV3Prepared`, `HypaV3Room`, `HypaV3Plan`, `HypaV3ExecutionResult`, `HypaV3Checkpoint`, `HypaV3ExecutionHooks`                                           | 230           | `[M]`    |
| Preparation, orphan handling, durable coverage cursor & deferred-summary replay                  | `L396–L830`   | `prepareHypaV3`, `lastStoredMemo`, `furthestStoredMemo`, `storedCoverageEnd`, `deferredSteps`, `deferredStepCount`                                                                                  | 435           | `[M]`    |
| Context-meter forecast & lookahead/ordinary window planning                                      | `L836–L1049`  | `HypaV3Forecast`, `forecastHypaV3`, `shouldSummarizeChat`, `scanHypaV3Window`, `planHypaV3Summaries`                                                                                                | 214           | `[M]`    |
| Window execution, rate-limited experimental batching, checkpoint merging & validation settlement | `L1052–L1341` | `emptyHypaV3Execution`, `RequestNotStarted`, `RequestHookError`, `checkpointCandidate`, `mergeCheckpoint`, `settleWindow`, `executeHypaV3Plan`                                                      | 290           | `[M]`    |
| Shared selection helpers & uncovered-history trimming                                            | `L1343–L1578` | `HypaV3SelectOptions`, `HypaV3Trim`, `HypaV3Selection`, `selectHypaV3`, `appliedHypaV3Summaries`, `trimHistoryToContext`, `trimUncoveredHistory`, `summaryTokenCounter`, `fixedSimilaritySelection` | 236           | `[M]`    |
| Standard selection algorithm (with similarity correction query)                                  | `L1580–L1917` | `selectStandard`                                                                                                                                                                                    | 338           | `[M]`    |
| Experimental selection algorithm (with `HypaProcessorV2` paragraph weights)                      | `L1919–L2266` | `selectExperimental`                                                                                                                                                                                | 348           | `[M]`    |
| Task-side document vector pre-warming                                                            | `L2276–L2322` | `warmHypaV3Vectors`                                                                                                                                                                                 | 47            | `[M]`    |
| Window source hashing & synchronous validation against stored chat                               | `L2331–L2457` | `HypaV3EntrySource`, `HypaV3CurrentSource`, `hypaV3SourceHash`, `createHypaV3SourceValidator`                                                                                                       | 127           | `[M]`    |
| Serialization, legacy conversion, orphan cleanup & XML helpers                                   | `L2460–L2549` | `readableSummaries`, `toHypaV3Data`, `toSerializableHypaV3Data`, `cleanOrphanedSummary`, `isSubset`, `wrapWithXml`, `sanitizeSummaryContent`                                                        | 90            | `[M]`    |
| LLM summarization call & preset lookup                                                           | `L2559–L2620` | `summarize`, `getCurrentHypaV3Preset`                                                                                                                                                               | 62            | `[M]`    |
| Ranking algorithms (`simpleCC`, `childToParentRRF`) & contextual chunk embedding processor       | `L2622–L2794` | `simpleCC`, `childToParentRRF`, `HypaProcesserEx` (`addSummaryChunks`, `addSummaryChunksContextual`, `scoreChunks`)                                                                                 | 173           | `[M]`    |

_(Note: All responsibilities belong to one cohesive HypaV3 domain contract, split cleanly by stage except for the massive duplication between `selectStandard` and `selectExperimental` `[J]`.)_

### 3. Internal Call Structure & External Dependencies

- **Internal call flow** `[M]`:
  - Stage pipeline: `prepareHypaV3` -> `{deferredSteps, deferredStepCount, planHypaV3Summaries, cleanOrphanedSummary, toHypaV3Data, readableSummaries}` -> `forecastHypaV3` / `planHypaV3Summaries` -> `scanHypaV3Window` -> `shouldSummarizeChat` -> `executeHypaV3Plan` -> `{settleWindow, summarize, checkpointCandidate, mergeCheckpoint}` -> `selectHypaV3` -> `{selectStandard, selectExperimental}` -> `{splitBySeparator, fixedSimilaritySelection, trimUncoveredHistory, summaryTokenCounter, HypaProcesserEx, simpleCC, childToParentRRF}`.
  - `warmHypaV3Vectors` reuses `splitBySeparator` and `HypaProcesserEx` (standard) or `HypaProcessorV2` (experimental).
- **Fan-out (12 modules: 9 value, 3 type-only)** `[M]`: clean, focused dependency footprint (`../embeddings.ts`, `../llm/messages.ts`, `../../scripts/worker.ts`, `../../scripts/workerPool.ts`, `shared/{eligibleHistory,hypaV3Presets,inlayTokens,memory,taskRateLimiter}.ts`, plus type-only `host.ts`, `shared/database.ts`, `shared/openai.ts`).
- **Fan-in (5 prod entries reported; 4 real prod)** `[M]`: `server/src/prompt/assemble.ts`, `server/src/prompt/memory/memoryTasks.ts`, `server/src/prompt/memory/structured/rawBuffer.ts`, `server/src/prompt/memory/structured/step.ts`, plus test harness `server/src/tests/fixtures/memory/structured/harness.ts`.
- **SCC Membership** `[M]`: **Acyclic for all value edges** (`inValueStaticSCC: []`, `inValueAllSCC: []`). Appears in the 44-file any-edge SCC solely via type-only imports.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable state** `[M]`: **0**. Every operation is parameterized over `MemoryHost` (explicit DI).
- **Dossier anomaly verified** `[M]`: `sideEffectIndicators.storageDom: 29` is a regex false positive matching the identifier `window` (summary windows at `L282`, `L708`, `L889–L901`, `L992`, `L1066–L1076`, `L1221–L1288`, `L2403–L2428`). Verified 0 hits for `localStorage|sessionStorage|indexedDB|document\.|window\.|storage`.
- **Side effects & host boundaries** `[M]`:
  - `host.request` (summarization & standard similarity correction query), `host.embeddings` (vector cache + contextual `embedDocumentGroups`), `host.regex` + `host.sharedScriptCache` (custom `summaryChunkSeparator`), `host.progress` (UI notices), `host.random` (shuffle), `host.fence()` (abort checks), `host.signal`.
  - Per-execution `TaskRateLimiter` in `executeHypaV3Plan` (`L1251–L1254`) and `selectExperimental` (`L2082–L2085`) / `warmHypaV3Vectors` (`L2315–L2318`) — intentionally per-run, not provider-wide (`docs/structure/memory.md:382`).
  - `performance.now()` cumulative 5,000 ms chunking budget (`SEPARATOR_BUDGET_MS`, `L87`, `L96–L108`).
  - Local `new RegExp(pattern, flags)` syntax pre-check (`L136`) before delegating split execution to the worker pool.
  - `HypaProcesserEx.addSummaryChunksContextual` (`L2705–L2782`) validates returned vector group counts strictly before mutating cache via `this.store(...)`.
  - Note: random selection uses `.sort(() => host.random() - 0.5)` (`L1845`, `L2193`) — non-uniform comparator, kept intentionally for fixture parity with `hypav3Oracle.ts` `[J]`.

### 5. Async Processing, Execution Order & Data Consistency

- **Plan-order checkpoint settlement** `[M]`: `executeHypaV3Plan` (`L1192–L1341`) dispatches experimental windows concurrently after the first summary succeeds (`progress.saved > 0 && !hooks.sequential`, `L1291–L1297`), yet awaits and settles them strictly in plan order. On failure, stop, `writeSkipped`, or `sourceInvalid`, `finally` (`L1324–L1340`) cancels queued tasks, drains active promises via `Promise.allSettled(requests.values())`, removes the abort listener, closes progress, and calls `host.fence()`.
- **Source validation & rollback of in-memory execution prefix** `[M]`: `settleWindow` (`L1135–L1181`) revalidates the entire accepted prefix + current window synchronously before `hooks.checkpoint`. On `sourceInvalid`, it rewinds `state` to the valid prefix while preserving the last committed `baseline`.
- **Orphan cleanup invariant** `[M]`: `cleanOrphanedSummary` (`L2496–L2531`) keeps summaries whose surviving messages sit before the furthest message covered by a kept summary, dropping only post-rewind partial orphans; tasks pass `cleanup: false` so stale queued inputs never delete summaries.
- **Metrics identity remap** `[M]`: `checkpointCandidate` (`L1103–L1113`) calls `remapHypaV3MetricsByIdentity` before serializing checkpoints so stored `last*Summaries` chips stay aligned.
- **Chunking budget gotcha** `[M]`: `splitBySeparator` charges worker queueing and startup time against the 5,000 ms cumulative budget across all summaries in a single selection (`L1712–L1736`, `L2040–L2064`), matching `docs/structure/memory.md:397`.
- **Standard vs experimental divergence to preserve** `[M]`:
  - Empty summary list: `selectStandard` wraps an empty `<Past Events Summary>` card and reserves `emptyMemoryTokens` (`L1599–L1642`); `selectExperimental` emits no card and releases `prepared.ledger.reservation.tokens` (`L1937–L1969`).
  - Similarity correction: standard only (`L1767–L1794`).
  - Reservation release: experimental guards `if (prepared.ledger.reservation.kind !== "none")` (`L2222`).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **30 days** `[M]`: 24 commits, +551 / -564 (net **-13**, churn 1,115) — active but stabilizing (net shrinking).
- **90 days** `[M]`: 44 commits, +4,035 / -1,241 (net +2,794, churn 5,276).
- **Last 100 repo commits** `[M]`: 0 commits (last commit `72a006246` on `2026-12-25T12:04:01+09:00`).
- **Distinct co-changed files (90d)** `[M]`: 237.
- **Top co-changed files (90d)** `[M]`: `docs/structure/memory.md` (25), `server/src/prompt/assemble.ts` (15), `server/src/tests/memoryAlgorithms.test.ts` (14), `server/src/tests/hypaV3Parts.test.ts` (11), `server/src/tests/memoryJobs.test.ts` (10), `server/src/prompt/memory/hypav2.ts` (10), `server/src/prompt/runner.ts` (9), `server/src/tests/assemble.test.ts` (9), `src/ts/process/memory/hypav3.ts` (8), `server/src/tests/hypaV3Parts.planningSelection.test.ts` (7), `server/src/prompt/embeddings.ts` (7), `shared/memory.ts` (7).

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates** `[M]`: **67 repeated windows** — verified directly in source! Nearly all represent verbatim duplication between `selectStandard` (`L1580–L1917`, 338L) and `selectExperimental` (`L1919–L2266`, 348L):
  - Preamble & empty-summary early return (`L1587–L1641` vs `L1925–L1968`)
  - Important-summary selection loop (`L1649–L1668` vs `L1976–L1995`)
  - Recent-summary selection loop (`L1670–L1694` vs `L1997–L2021`)
  - Similar-budget spillover & chunk-splitting error wrapper (`L1696–L1747` vs `L2023–L2074`)
  - Random-summary selection loop (`L1833–L1861` vs `L2181–L2209`)
  - Chronological sort, XML wrap, reservation release, `trimUncoveredHistory` / overflow check, metrics assignment, return (`L1863–L1916` vs `L2211–L2265`).
  - Minor internal catch duplication: `L1756`/`L1819`/`L2101`/`L2160` (`host.fence()` error envelopes).
- **Cross-file duplication** `[M]`: `summarize` (`L2597`) strips thoughts via `const thoughtsRegex = /<Thoughts>[\s\S]*?<\/Thoughts>/g;` instead of `stripThoughtsBlock` (`server/src/prompt/thoughts.ts`, re-exported from `shared/llm/responseChecks.ts`). Verify case-sensitivity/nested-tag differences before changing!
- **Unreferenced private top-level decls** `[M]`: **0**.
- **Dead / over-abstracted code** `[J]`: None; the clear smell is copy-paste duplication of the two selection pipelines rather than over-abstraction.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: **Not measured** (no coverage run in scope).
- **Direct importing tests** (`dossier.dependencies.fanInTests`) `[M]`: 9 files, **7,266L, 155 cases**:
  - `assemble.test.ts` (1,921L, 43), `hypaV3Parts.planningSelection.test.ts` (1,299L, 38), `assemble.hypaMemory.test.ts` (964L, 27), `memoryTasksHarness.ts` (830L, 1), `hypaV3Parts.execution.test.ts` (787L, 23), `memoryAlgorithms.test.ts` (638L, 11), `hypaV3Parts.test.ts` (520L, 12), `hypaV3PartsHarness.ts` (259L), `hypaV3Fixture.ts` (48L).
- **Indirect tests verified via `rg`** `[M]`: `hypaV3Budget.test.ts` (238L, 6 cases), `hypaV3Limits.test.ts` (437L, 17 cases), plus broad integration across `memoryTasks*.test.ts`, `memoryJobs*.test.ts`, and `assemble*.test.ts`; browser oracle parity exists in `src/ts/process/memory/tests/hypav3Oracle.ts`.
- **Untested / thin risky paths** `[J]`:
  - `HypaProcesserEx.addSummaryChunksContextual` partial-group cache hit & `ContextualEmbeddingCountError` paths (`L2705–L2782`).
  - `selectExperimental` progress bar closing correctly when `addTexts` succeeds and `similaritySearchScoredBatch` throws (`L2109`, `L2168`).
  - Subtle drift risk whenever a bug fix lands in only one of `selectStandard` or `selectExperimental` (e.g., `similarityMembershipOnly`, `deferredMetric`, `trimUncovered`).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. token cost**: **~28,749 tokens** `[E]` (115 KB; requires 4 sequential reads for full visibility).
- **Why agents over-read it** `[J]`: 35 exports and two ~340L near-duplicate selection functions force agents fixing any selection bug (ratio math, deferral metrics, trimming, chunking budget) to search and mirror changes carefully across both copies.
- **Owning guide check** (`docs/structure/memory.md` via `node util/docsRead.mjs`) `[M]`:
  - `Algorithms` (`L14–L18`), `HypaV3 parts` (`L131–L139`), `HypaV3 job modes` (`L140–L166`), `Invariants` (`L278–L336`), `Known Hazards` (`L370–L400`): **exceptionally accurate and up to date** — accurately reflects `LOCAL_SUMMARIZATION_UNSUPPORTED`, `deferStored`, `fixedSimilaritySelection`, `cleanOrphanedSummary`, `SEPARATOR_BUDGET_MS` (5,000 ms), per-execution `TaskRateLimiter`, and `preserveOrphanedMemory`.
  - Minor gap: does not explicitly mention `selectStandard`/`selectExperimental` duplication or `HypaProcesserEx` contextual key contract (the latter is documented on `HypaProcesserEx` doc comment at `L2664–L2672`).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Partial extraction`** — this file is already **acyclic**, cleanly DI'd via `MemoryHost`, has 0 module mutable state, and enjoys thorough tests + accurate docs. It does **not** warrant urgent structural redesign (`P3`). The highest-value, lowest-risk improvement during future HypaV3 edits is **deduplicating `selectStandard` and `selectExperimental`** around one parameterized selection runner to eliminate the 67 duplicate 8-line windows and prevent silent standard/experimental drift.
- **Extractable Units**:
  1. **Shared selection skeleton (within `hypav3.ts` or `hypav3/select.ts`)**: `runHypaV3Selection(host, prepared, execution, options, strategy)` owning: empty-summary handling (parameterized by `emptyCard: boolean`), important selection, recent selection, similar budget spillover + `splitBySeparator` loop + `fixedSimilaritySelection`, random selection (preserving `.sort(() => host.random() - 0.5)` for oracle parity), chronological sort, XML wrap, reservation release, `trimUncoveredHistory`/overflow check, and `metrics` write. Strategy callbacks supply only:
     - `standard`: `HypaProcesserEx`, optional `summarize` similarity correction (returning `correction`), `emptyCard: true`.
     - `experimental`: `HypaProcessorV2` + `TaskRateLimiter`, paragraph-weighted queries, `progress` open/close, `emptyCard: false`.
  2. **Optional incremental split (only during future feature work)** under `server/src/prompt/memory/hypav3/`:
     - `separator.ts` (`splitBySeparator`, `SEPARATOR_BUDGET_MS`, `SMALL_SPLIT_CHARS`)
     - `prepare.ts` (`prepareHypaV3`, `deferredSteps`, `deferredStepCount`, `cleanOrphanedSummary`, `toHypaV3Data`, `readableSummaries`)
     - `plan.ts` (`forecastHypaV3`, `scanHypaV3Window`, `planHypaV3Summaries`, `shouldSummarizeChat`)
     - `execute.ts` (`executeHypaV3Plan`, `settleWindow`, `checkpointCandidate`, `mergeCheckpoint`, `emptyHypaV3Execution`)
     - `select.ts` (`selectHypaV3`, shared skeleton + standard/experimental strategies, `trimHistoryToContext`, `appliedHypaV3Summaries`, `warmHypaV3Vectors`)
     - `processor.ts` (`HypaProcesserEx`, `simpleCC`, `childToParentRRF`)
     - `sourceValidation.ts` (`hypaV3SourceHash`, `createHypaV3SourceValidator`)
     - `summarize.ts` (`summarize`, `getCurrentHypaV3Preset`, `LOCAL_SUMMARIZATION_UNSUPPORTED`)
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `splitBySeparator`'s `chunkingStartedAt` passed across all chunks of one selection/warm call so the cumulative 5,000 ms budget remains exact.
  - Keep `selectStandard` vs `selectExperimental`'s `emptyCard`, `similarityCorrection`, and `reservation.kind !== "none"` behavior intact; keep `.sort(() => host.random() - 0.5)` unchanged unless fixture oracle parity is intentionally updated.
  - Keep `executeHypaV3Plan`'s `finally` cancellation + `Promise.allSettled` drain + `host.fence()` coupled to the request loop.
- **Proposed File & Directory Structure** (keeping `hypav3.ts` as re-export facade if split):
  ```text
  server/src/prompt/memory/
    hypav3.ts                 # Barrel re-exporting all 35 existing symbols (or Phase-1 host after dedup only)
    hypav3/                   # Optional Phase 2 only when touching individual stages
      types.ts
      separator.ts
      prepare.ts
      plan.ts
      execute.ts
      select.ts
      processor.ts
      sourceValidation.ts
      summarize.ts
  ```
- **Dependencies Before vs After**:
  - _Before_: Acyclic single file (`fanOut=12`, 0 static value SCCs).
  - _After_: Still acyclic! Internal DAG: `types.ts` <- `{separator, summarize, processor, sourceValidation}.ts` <- `{prepare, plan, execute, select}.ts` <- `hypav3.ts`.
- **Circular Dependency Prevention Strategy**:
  - Extract shared types into `hypav3/types.ts` (type-only imports). Keep `prepare` importing `planHypaV3Summaries` (one-way: `prepare.ts` -> `plan.ts`, never reverse). Relative `.ts` extensions, erasable TS.
- **Preserving Existing Public APIs**:
  - All 14 value exports and 21 type exports stay re-exported from `server/src/prompt/memory/hypav3.ts`; zero caller changes required.
- **Phased Extraction Sequence**:
  1. **PR 1 (Highest ROI, zero new files)**: Deduplicate `selectStandard` & `selectExperimental` via `runHypaV3Selection` inside `hypav3.ts` (eliminates ~230L & most of the 67 duplicate 8-line windows while keeping every test & oracle passing).
  2. **PR 2 (Optional, opportunistic)**: If future work edits `HypaProcesserEx` or `sourceValidation`, peel out `hypav3/processor.ts` and `hypav3/sourceValidation.ts` first, followed by other stages only as churn justifies.
- **Tests to Reinforce Beforehand**:
  - Verify `selectStandard` & `selectExperimental` edge parity on `emptySummaries` + `trimUncovered`, `similarityMembershipOnly` with 0 recent chats, and `deferredMetric` preservation.
  - Add direct unit test for `HypaProcesserEx.addSummaryChunksContextual` verifying `ContextualEmbeddingCountError` leaves cache clean.
  - Add test confirming `selectExperimental` closes progress bar if `similaritySearchScoredBatch` throws after `addTexts` succeeds.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`, focused vitest (`hypaV3Parts.test.ts`, `hypaV3Parts.planningSelection.test.ts`, `hypaV3Parts.execution.test.ts`, `hypaV3Budget.test.ts`, `hypaV3Limits.test.ts`, `assemble.hypaMemory.test.ts`, `memoryAlgorithms.test.ts`, `assemble.test.ts`), `pnpm test:agent --changed`, `pnpm check:tests`.
- **Anticipated Side Effects & Rollback Procedures**:
  - Subtle floating-point/token-accounting or `host.progress` ordering drift between standard and experimental if strategy hooks fire at different points (especially `emptyCard` & `progress` close timing). Revert single PR via `git revert` if oracle or part tests diverge.
- **Tradeoffs / Drawbacks of Separation**:
  - Over-splitting an already acyclic, well-documented 2.8kL file into 8 small modules would add unnecessary file hops for agents tracing the end-to-end prepare->plan->execute->select contract. **Prefer PR 1 (in-place deduplication) immediately during future edits, deferring the multi-file split unless `hypav3.ts` regains high churn.**
- **Expected Agent Efficiency Gains** `[E]`:
  - In-place deduplication cuts ~230–260L (~2.5k–3k est. tokens, ~10% of file) and eliminates dual-edit verification overhead.
  - Optional full split lets agents read only ~2k–5k est. tokens per stage instead of ~28.7k tokens `[E]`.

### 11. Scoring Breakdown

| Dimension           | Category                     | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                 |
| ------------------- | ---------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Necessity           | Responsibility entanglement  | 25      | **14** | High       | `[M]`/`[J]` One HypaV3 domain, but bundles 6 distinct stages + `HypaProcesserEx` + source validation + LLM summarize + massive duplicate selection impls.                |
| Necessity           | Change frequency & growth    | 20      | **10** | High       | `[M]` Active: `commits90d=44` (35–69), `commits30d=24` (15–29), `net30d=-13`, `commits100c=0`.                                                                           |
| Necessity           | Function complexity          | 15      | **8**  | High       | `[M]` Elevated: `maxCyclomatic=42` (`selectStandard`, 41–75 band), `maxCognitive=77` (56–110), 4 leaf fns > 100L (3 > 200L).                                             |
| Necessity           | Dependencies & coupling      | 15      | **6**  | High       | `[M]` `fanOut=12`, `fanInProd=5` (4 real prod), acyclic, but `cochangeDistinct90d=237` (>= 40 threshold -> High band).                                                   |
| Necessity           | Agent navigation cost        | 15      | **8**  | High       | `[E]`/`[J]` ~28,749 est. tokens (25k–40k band), 35 exports, 67 duplicate 8-line windows forcing mirrored edits; guide itself is accurate.                                |
| Necessity           | File size                    | 10      | **5**  | High       | `[M]` 2,794L (2,500–2,999 band = 5).                                                                                                                                     |
| **Necessity Total** |                              | **100** | **51** | **High**   | **P3** (`38 <= 51 <= 64`, `Risk 46 < 55`, acyclic).                                                                                                                      |
| Risk                | Data consistency & loss risk | 25      | **17** | High       | `[M]`/`[J]` Core persisted `hypaV3Data`, orphan cleanup, memo identity, metrics remap, `mergeHypaV3Write` checkpoints, source validation.                                |
| Risk                | Shared state & side effects  | 20      | **8**  | High       | `[M]` 0 module mutable bindings; DI via `MemoryHost` with LLM/embedding/worker-regex/cache/rate-limiter side effects. (`storageDom: 29` is false positive for `window`.) |
| Risk                | Lack of tests                | 20      | **4**  | High       | `[M]` 9 direct test files (155 cases, 7,266L) + indirect budget/limits/task/job suites + oracle fixture; minor contextual/error gaps. Runtime coverage not measured.     |
| Risk                | Async & order dependencies   | 15      | **10** | High       | `[M]` 19 async / 49 awaits, concurrent `TaskRateLimiter` settled in plan order, `finally` drain + abort listener, cumulative 5 s chunking deadline.                      |
| Risk                | Impact on external APIs      | 10      | **6**  | High       | `[M]` 35 exports, persisted `SerializableHypaV3Data` & `"supaMemory"` memo contract, 4 real prod callers.                                                                |
| Risk                | Circular dependency risk     | 10      | **1**  | High       | `[M]` Acyclic (`inValueStaticSCC: []`, `inValueAllSCC: []`).                                                                                                             |
| **Risk Total**      |                              | **100** | **46** | **High**   | Low risk to deduplicate in place behind strong tests & oracle.                                                                                                           |
