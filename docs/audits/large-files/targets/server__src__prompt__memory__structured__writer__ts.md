## `server/src/prompt/memory/structured/writer.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P2`
- **Necessity**: **62 / 100** | **Risk**: **56 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                          | Value                                       | Tag           | Notes                                                                                                                                                                                                                                                                                             |
| ------------------------------- | ------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total lines                     | 2,324                                       | `[M]`         | Baseline `433a985e0`; dossier matches `wc -l` (2,325 split lines with trailing newline)                                                                                                                                                                                                           |
| Code / Comment / Blank lines    | 1,969 / 296 / 59 (verified)                 | `[M]`         | **Dossier discrepancy**: dossier reports `2,130 / 160 / 34`; verified script counts 296 comment lines and 59 blank lines                                                                                                                                                                          |
| Bytes / Est. tokens (`bytes/4`) | 109,316 B / ~27,329 tokens                  | `[M]` / `[E]` | Dossier `estTokensChars4`                                                                                                                                                                                                                                                                         |
| Named fns / Callable total      | 64 / 166                                    | `[M]`         | Dossier AST                                                                                                                                                                                                                                                                                       |
| Max function (lines)            | `createStructuredWriter` (502L, L1355–1856) | `[M]`         | Factory returning ~495L async runner; 4 non-wrapper fns > 100L: `flushPendingPatches` (316L), `compactStagedPages` (139L), `openRun` (128L), `compactChanges` (106L)                                                                                                                              |
| Max cyclomatic                  | 33 (`flushPendingPatches`, L1868)           | `[M]`         | `openRun` 25, `commitWindow` 22, `compactChanges` 19; avg 5.89, sum 377                                                                                                                                                                                                                           |
| Max cognitive / Max nesting     | 56 (`compactChanges`, L1157) / 6            | `[M]`         | `openRun` cognitive 48, `flushPendingPatches` cognitive 46                                                                                                                                                                                                                                        |
| Imports (value / type-only)     | 36 total (29 value / 7 type)                | `[M]`         | `fanOutCount`: 34 internal (27 value, 7 type) + external `node:crypto`, `node:util`                                                                                                                                                                                                               |
| Exports (value / type-only)     | 15 / 1 (plus `writerPaused` re-export)      | `[M]`         | `writerRequestDb`, `writerHostDeps`, `allowsAdoption`, `commitAdoptionHold`, `adoptionHold`, `chatAdoptionHold`, `writerSettingsForDb`, `writerSettings`, `pendingBatch`, `writerLanguage`, `commitWindow`, `createStructuredWriter`, `flushPendingPatches`, `compactStagedPages`, `WriterMemory` |
| Fan-in prod / direct test       | 11 (10 value) / 5 direct test files         | `[M]`         | Direct: 9,271L, 206 cases (dossier); **plus** `memoryTasks*.test.ts` (8 files, 204 `it`/`test` lines) & `memoryJobs*.test.ts` indirect `[M]`                                                                                                                                                      |
| Module mutable bindings         | 1 (`WRITER_CACHE_FLOORS` `Map`, L265)       | `[M]`         | Effectively immutable constant lookup table (never mutated in code)                                                                                                                                                                                                                               |
| Async functions / `await` count | 13 / 31                                     | `[M]`         | Dossier AST; multi-stage LLM + embedding + retry pipelines                                                                                                                                                                                                                                        |
| Duplicate 8-line windows        | 6                                           | `[M]`         | Dossier `internalDuplicates8Line` + primary/fallback stage-call pattern duplicated 3× (Section 7)                                                                                                                                                                                                 |

### 2. Responsibilities & Code Locations

| Responsibility                                                 | Line range(s)         | Key symbols                                                                                                                                                                                                                                                 | Approx. lines | Tag   |
| -------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Types, cache-floor map & request cache-marker decoration       | L237–340              | `isRebuildTrigger`, `WriterMemory`, `WriterStore`, `WRITER_CACHE_FLOORS`, `writerRequestMessages`, `OpenedRun`, `Recording`, `WRITE_ATTEMPTS`, `RUN_RECORD_MARGIN_BYTES`                                                                                    | 104           | `[M]` |
| Host/settings helpers & HypaV3 adoption-hold predicates        | L348–430              | `writerRequestDb`, `writerHostDeps`, `allowsAdoption`, `adoptableCount`, `commitAdoptionHold`, `adoptionHold`, `chatAdoptionHold`, `writerSettingsForDb`, `writerSettings`, `highlightRule`                                                                 | 83            | `[M]` |
| Prompt assembly, replay validation & pending-batch helpers     | L433–714              | `sameWindow`, `parsedInput`, `speakerLabels`, `readPages`, `pendingBatch`, `shownPendingEvents`, `settlePendingTargets`, `writerLanguage`, `writerOwnerInstructions`, `buildPrompt`, `matchesAnalysisSettings`, `replayedInput`, `recordStage`, `failedRun` | 282           | `[M]` |
| Window commit barrier & run-opening/admission helpers          | L745–1127, L1309–1315 | `commitWindow` (99L), `openRun` (128L), `commitFresh` (overloaded L992–1031), `admissionState`, `chatSeeds`, `admitRecording`, `historicalAnalysis`                                                                                                         | 390           | `[M]` |
| Vector warming, compaction chunk runner & patch prompt helpers | L1134–1306            | `warmRecords`, `compactChanges` (106L, nesting 6), `patchEvidence`, `buildPatchPrompt`                                                                                                                                                                      | 173           | `[M]` |
| Main window recording writer orchestrator                      | L1355–1856            | `createStructuredWriter` (502L; inner `fail`, `hostFailed`, `call`, `attempt`, `close`)                                                                                                                                                                     | 502           | `[M]` |
| Standalone pending-patch flush orchestrator                    | L1868–2183            | `FlushNoop`, `flushPendingPatches` (316L; inner `noChange`, `settledRun`, `recordFailure`, `call`, `attempt`)                                                                                                                                               | 316           | `[M]` |
| Standalone staged-page compaction orchestrator                 | L2186–2324            | `compactStagedPages` (139L)                                                                                                                                                                                                                                 | 139           | `[M]` |

Combines **5 distinct responsibilities** across `writer.md` and `page-updates.md` — including tiny pure adoption/settings helpers imported by `routes/structuredMemory.ts` alongside 3 separate async multi-stage LLM orchestrators `[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal call flow** `[M]`:
  - `createStructuredWriter`, `flushPendingPatches`, and `compactStagedPages` all share `writerRequestMessages`, `writerSettings`, `highlightRule`, `readPages`, `commitFresh`, `warmRecords`, and `compactChanges`.
  - `createStructuredWriter` and `flushPendingPatches` also share `pendingBatch`, `shownPendingEvents`, `settlePendingTargets`, `failedRun`, `patchEvidence`, and `buildPatchPrompt`.
  - `openRun` calls `chatAdoptionHold`, `writerSettings`, `writerLanguage`, `buildPrompt`, `replayedInput`, `recordStage`, `failedRun`.
- **Fan-out (34 internal; 27 value)** `[M]`:
  - `server/src/data/`: `kinds.ts` (type), `memoryStore.ts` (value: `messageSourceHash`; types), `resourceStore.ts` (`ResourceBatchConflictError`, `ResourceConflictError`, type).
  - `server/src/jobs/`: `cbsHost.ts`, `effectiveCharacter.ts`, `generationJobs.ts`, `jobScope.ts`.
  - `server/src/prompt/`: `embeddings.ts`, `memory/host.ts` (type), `memory/memoryTaskHost.ts`, `memory/memoryTasks.ts` (type), plus 12 siblings in `structured/` (`adopt`, `analysis`, `compact`, `facts`, `pages`, `patches`, `prompts`, `quoteTags`, `reconcile`, `retrieve`, `usage`, `window`).
  - `shared/`: `chatCheckpoints.ts`, `chats.ts` (type), `database.ts` (type), `hypaV3Presets.ts`, `jobs.ts` (type), `llm.ts`, `llm/models.ts`, `openai.ts` (type), `resources.ts`, `structuredMemory.ts`, `valueKinds.ts`.
- **Fan-in prod (11; 10 value)** `[M]`:
  - `memoryTasks.ts`, `chapters.ts`, `compactPreview.ts`, `flushJob.ts`, `rebuild.ts`, `reconcile.ts` (type), `recordJob.ts`, `step.ts`, `testRun.ts`, `threadReview.ts`, and **`routes/structuredMemory.ts:144`** (only `allowsAdoption`, `chatAdoptionHold`!).
- **Cycles / SCCs** `[M]`: `inValueStaticSCC: []`, `inValueAllSCC: []` (acyclic at runtime). Appears in a **44-file `inAnyEdgeSCC`** spanning `jobs/`, `llm/`, `lua/`, `mcp/`, `prompt/`, `translation/` via `import type` edges (`memoryTasks.ts`, `host.ts`, etc.).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable state**: `WRITER_CACHE_FLOORS` (L265, `new Map<string, number>`) is classified as `mutable_container` by AST, but is **read-only** in code (`.get()` only at L297) — zero actual mutation `[M]`.
- **Dossier side-effect false positives verified** `[M]`: Dossier reports `storageDom: 27`; actual scan finds **0 browser DOM/storage references** — every hit is parameter/property access on `WriterWindow` (`window.`). Real `console.warn` calls: **2** (L839 receipt conflict log, L1149 warming failure log).
- **Real external side effects** `[M]`:
  - LLM provider calls (`host.request`) with Anthropic prompt-cache marking (`writerRequestMessages`, L282–308).
  - Embeddings (`new HypaProcesser(...).addText(...)` in `warmRecords`, L1134–1152).
  - Tokenizer calls (`host.tokenize`), CBS greeting expansion (`arg.host.parse`, L926).
  - Persistent SQLite writes through injected `WriterMemory` (`live` or `rebuild` staged tables) and receipt writeback to assistant chat messages via `arg.writeReceipt` (`commitWindow`, L830–840).

### 5. Async Processing, Execution Order & Data Consistency

- **Rich multi-stage async pipeline** (13 async fns, 31 `await`s) `[M]`:
  1. `openRun` (L854–981): expand greeting CBS once -> build `quoteTags` -> check `replayedInput` -> build/validate prompt -> check `MAX_READ_RESPONSE_BYTES - RUN_RECORD_MARGIN_BYTES` (4 MiB margin) -> tokenize -> commit `pending` row (closing stale `pending` rows as `skipped interrupted`).
  2. Analysis LLM call (+ fallback via `stageFallback("analysis")`, re-read fresh pages on parse).
  3. Optional deferral (`patchBatchEvents`, `patchFlushImportant`, `LIMITS.pendingPatchPages`) vs batched patch call (+ fallback; margin checked for `fineTuning` or `promptEarlier.length > 0`).
  4. Dry commit -> optional `compactChanges` chunked calls (+ fallback + single retry on unreadable batch).
  5. `commitFresh` (up to `WRITE_ATTEMPTS = 3`): re-checks `pendingBatch` equality via `isDeepStrictEqual` (`windowChanged` on mismatch), stamps per-page evidence (`patchEvidence`), writes event + settled pending events + threads + facts + pages + recorded run + `heldCandidates` in one commit.
  6. `warmRecords`: preserves committed record on non-abort/non-host failures; propagates `host.signal.aborted` and `MemoryHostFailure` (and `flushPendingPatches`/`compactStagedPages` distinguish caller `signal.aborted`).
- **Commit barrier (`commitWindow`, L745–843)** `[M]`: Re-verifies `readMessageEvidence`, effective character greeting (pin-safe), `windowStillConfirmed`, `messagesLocked`, `rebuild.status`, and `commitAdoptionHold` synchronously before `store.memory.write(..., { automatic: true, pruneRunPrompts: true })`, then attempts receipt `patchMessage` (conflicts logged via `console.warn` without rolling back memory).
- **Subtle error-handling divergence** `[M]`: `createStructuredWriter` (`call`, L1423–1496) records stages directly on `run` and keeps `stageModels`; `flushPendingPatches` (`call`, L1939–1983) wraps `requestMemoryStage` and mutates `patchUsage`/`compactUsage`; `compactStagedPages` (L2211–2254) also wraps `requestMemoryStage` with a local `requestError` latch. Note `compactStagedPages` uses `catch` nowhere around `compactChanges` (unlike `flushPendingPatches:2125` which calls `recordFailure("hostFailure", ...)`).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Churn** `[M]` (dossier `git`, last commit `46922aef0` on `2026-12-25T09:24:39+09:00`):
  - 30d: **43 commits**, +1,944 / -688 (**net +1,256**, churn 2,632).
  - 90d: **71 commits**, +3,286 / -962 (**net +2,324**, churn 4,248).
- **Co-changed files (318 distinct in 90d)** `[M]`:
  - `docs/structure/structured-memory/writer.md` (48), `shared/structuredMemory.ts` (33), `server/src/tests/memoryTasks.test.ts` (28), `prompts.ts` (27), `src/lang/en.ts` (25), `memoryTasks.ts` (24), `prompts.test.ts` (21), `records.md` (20), `routes/structuredMemory.ts` (18), `rebuild.ts` (17), `pages.ts` (17), `src/lang/ko.ts` (16).
- **Hotspot insight** `[J]`: Very high 30d churn (2,632L) because cache markers, stage fallbacks, batch patching, deferred flushes, and standalone compaction all landed in the same file.

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified 6 duplicate 8-line windows (dossier)** `[M]`: Union return types / closing braces across `flushPendingPatches` & `compactStagedPages` (L1874/2193, L2172/2313).
- **Semantic duplication across 3 orchestrators** `[M]`:
  - `writerRequestMessages` adapter wrapping `requestMemoryStage` is duplicated in `flushPendingPatches` (L1953–1965) and `compactStagedPages` (L2218–2228).
  - Primary -> fallback -> parse/validate branching is written out 4 times (analysis L1523–1547, writer patch L1625–1647, flush patch L2001–2039, and inside `compactChanges` for single & batch L1172–1258).
  - Post-commit `warmRecords` abort/hostFailure guard is duplicated verbatim in `flushPendingPatches` (L2175–2181) and `compactStagedPages` (L2316–2322).
- **Unreferenced private top-level declarations**: None (`[]`) `[M]`.
- **Minor dead-branch note**: `WRITER_CACHE_FLOORS` is a `Map` that could be `ReadonlyMap` (cosmetic). `compactStagedPages` (L2186) has **1 production caller**: `server/src/prompt/memory/memoryTasks.ts:1641`.

### 8. Test Coverage & Regression Risks

- **Direct importing tests** `[M]`: 5 files (`9,271` lines, `206` cases per dossier): `rebuild.test.ts` (2,080L, 43), `memoryTasks.batch.test.ts` (1,943L, 43), `pages.test.ts` (1,900L, 51), `memoryTasks.replay.test.ts` (1,792L, 34), `memoryTasks.rebuild.test.ts` (1,556L, 35).
- **Indirect integration tests verified via `rg`** `[M]`: `memoryTasks*.test.ts` (8 files, **204 `it`/`test` lines**), `memoryJobs*.test.ts`, `assemble*.test.ts`, `e2e/structuredMemoryLog.spec.ts` (checks deferred patches & flush in Log).
- **Untested / risky edge paths** `[J]`:
  - `compactStagedPages` fallback error latching (`requestError`) and `warmRecords` `signal.aborted` vs `host.signal.aborted` edge cases across `flushPendingPatches` and `compactStagedPages`.
  - Deep nesting (6) inside `compactChanges` (batch fallback + parse failure + single retry combinations).
  - `WRITER_CACHE_FLOORS` custom-model spoofing guard (L290–296: checks catalogue `id`/`internalID`/`provider`/`format`).
  - **Runtime line/branch coverage not measured** (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost** `[E]`/`[J]`: ~27,329 est. tokens (`bytes/4`), 2,324L. Slightly smaller than the other 3 targets, yet cognitively heavier due to nested retry/replay/defer/compaction/warm invariants split across 2 guides (`writer.md` and `page-updates.md`) and 3 async runners sharing `commitFresh`.
- **Owning docs checked via `node util/docsRead.mjs`** `[M]`: `docs/structure/structured-memory/writer.md` (`Scope`, `State`, `Coupling`, `Invariants`, `Tests`, `Known Hazards`), `page-updates.md` (`Files`, `Flushing without a window`, `Invariants`).
- **Accuracy findings** `[M]`:
  - `writer.md` and `page-updates.md` accurately describe `WRITER_CACHE_FLOORS`, `commitWindow`, `flushPendingPatches`, `compactStagedPages`, `pendingBatch`, and replay rules.
  - **One stale doc ref** (also flagged in `memoryStore.ts` report): `writer.md:165` cites `keptPromptRunIds` in `server/src/data/memoryStore.ts:610`, which has **0 callers** anywhere in code.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` (`P2`). Reinforce targeted edge tests for `compactChanges` nesting/fallback and `flushPendingPatches`/`compactStagedPages` abort guards first, then split the pure adoption/settings helpers (breaking `routes/structuredMemory.ts`'s value edge to `writer.ts`!), compaction/warming stage helper, and standalone flush/compact runners into flat sibling `.ts` modules matching `server/src/prompt/memory/structured/` `[J]`.
- **Extractable Units (Functions, Types, Responsibilities)**:
  1. `server/src/prompt/memory/structured/writerSettings.ts` (~120L): `writerRequestDb`, `writerHostDeps`, `allowsAdoption`, `adoptableCount`, `commitAdoptionHold`, `adoptionHold`, `chatAdoptionHold`, `writerSettingsForDb`, `writerSettings`, `highlightRule`, `writerLanguage`, `writerOwnerInstructions`, `WRITER_CACHE_FLOORS`, `writerRequestMessages`. **Zero dependency on `patches.ts`, `compact.ts`, `embeddings.ts`, or `writer.ts`!** Eliminates `routes/structuredMemory.ts`'s value import of `writer.ts` AND lets `chapters.ts`, `compactPreview.ts`, `threadReview.ts`, `step.ts` drop their heavy import of `writer.ts`!
  2. `server/src/prompt/memory/structured/writerBatch.ts` (~250L): `pendingBatch`, `shownPendingEvents`, `settlePendingTargets`, `patchEvidence`, `buildPatchPrompt`, `readPages`, `warmRecords`, `compactChanges` (flatten nesting from 6 -> 2–3 via `runStageWithFallback` helper!), `StageCallOutcome`, `warmAfterCommit` helper (deduping L2175–2181 & L2316–2322).
  3. `server/src/prompt/memory/structured/writerFlush.ts` (~360L): `FlushArg`, `FlushNoop`, `flushPendingPatches`, `compactStagedPages` (sharing the `requestMemoryStage` + `writerRequestMessages` wrapper helper).
  4. **Keep** in `writer.ts` (~1,150L): `commitWindow`, `openRun`, `commitFresh`, `buildPrompt`, `replayedInput`, `admissionState`, `chatSeeds`, `admitRecording`, `historicalAnalysis`, `failedRun`, `recordStage`, `createStructuredWriter` (plus re-exports for compatibility).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `commitWindow`'s synchronous verification + `store.memory.write` + receipt patch logic atomic in one function (no intervening `await`).
  - Keep `openRun`'s greeting CBS expansion + `quoteTags` + `replayedInput` + `buildPrompt` + `pending` write together (the prompt tag map must match replay and parsing).
  - Keep `flushPendingPatches`'s `commitFresh` re-verification (`isDeepStrictEqual` on `pendingBatch`) inline with its closing write.
- **Proposed File & Directory Structure** (matches flat `server/src/prompt/memory/structured/*.ts` convention):
  ```text
  server/src/prompt/memory/structured/
    writerSettings.ts   # leaf: settings, host deps, adoption hold, language/instructions, cache-floor markers
    writerBatch.ts      # shared: pendingBatch, settlePendingTargets, patchEvidence, buildPatchPrompt, warmRecords, compactChanges
    writerFlush.ts      # standalone runners: flushPendingPatches, compactStagedPages
    writer.ts           # core recording writer: commitWindow, openRun, commitFresh, createStructuredWriter
  ```
- **Dependencies Before vs After**:
  - Before: `routes/structuredMemory.ts`, `chapters.ts`, `compactPreview.ts`, `threadReview.ts`, `step.ts`, `flushJob.ts` all value-import `writer.ts` (34 fan-out).
  - After: `routes/structuredMemory.ts`, `chapters.ts`, `compactPreview.ts`, `threadReview.ts`, `step.ts` import only `writerSettings.ts` (tiny leaf!); `writer.ts` and `writerFlush.ts` -> `{writerBatch.ts, writerSettings.ts}`.
- **Circular Dependency Prevention Strategy**: Strict DAG (`writer.ts` & `writerFlush.ts` -> `writerBatch.ts` -> `writerSettings.ts`). Move `WriterMemory`, `WriterStore`, `WriterContext`, `FlushArg`, `commitFresh`, `failedRun` types/helpers into a leaf or `writerBatch.ts` so `writerFlush.ts` never imports `writer.ts`. Use `import type`, relative `.ts` extensions, and erasable TS syntax (`server/tsconfig.json`).
- **Preserving Existing Public APIs**: Re-export `writerRequestDb`, `writerHostDeps`, `allowsAdoption`, `commitAdoptionHold`, `adoptionHold`, `chatAdoptionHold`, `writerSettingsForDb`, `writerSettings`, `writerLanguage`, `pendingBatch`, `flushPendingPatches`, `compactStagedPages`, `writerPaused`, `WriterMemory` from `writer.ts` so callers stay working, while migrating `routes/structuredMemory.ts` to `writerSettings.ts` to drop the heavy edge.
- **Phased Extraction Sequence**:
  1. Reinforce focused unit tests for `compactChanges` fallback/batch-retry matrix, `WRITER_CACHE_FLOORS` spoofing guard, and `compactStagedPages` abort semantics.
  2. Extract `writerSettings.ts` (immediately update `routes/structuredMemory.ts`, `chapters.ts`, `compactPreview.ts`, `threadReview.ts`, `step.ts` imports!).
  3. Factor internal `warmAfterCommit` & `requestStageWithFallback` helpers in place; flatten `compactChanges` nesting (6 -> <=3).
  4. Extract `writerBatch.ts` and `writerFlush.ts` cleanly, keeping `writer.ts` re-exports.
- **Tests to Reinforce Beforehand**:
  - `compactChanges`: primary fail + fallback parse fail + batch parse fail -> single retry matrix.
  - `compactStagedPages`: `signal.aborted` vs `host.signal.aborted` vs `MemoryHostFailure` during `warmRecords`.
  - `WRITER_CACHE_FLOORS`: custom Anthropic descriptor borrowing built-in `internalID` receives no cache marker.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`
  - `pnpm --silent test:agent server/src/prompt/memory/structured/ server/src/tests/memoryTasks*.test.ts memoryJobs assemble structuredMemoryRoutes`
  - `pnpm --silent test:agent --changed`
  - `pnpm --silent test:agent --e2e e2e/structuredMemoryLog.spec.ts`
  - `pnpm check:tests`, `pnpm check:docs` when paths/guides change.
- **Anticipated Side Effects & Rollback Procedures**:
  - Main risk: subtly altering fallback call counting (`usage.calls`), `stageModels`, or `cutOff` error precedence when unifying stage-call wrappers. Mitigation: keep `createStructuredWriter`'s `call` vs `requestMemoryStage` differences covered by existing `memoryTasks.batch`/`replay`/`rebuild` tests before unifying. Rollback: revert PR.
- **Tradeoffs / Drawbacks of Separation**:
  - Adds 3 sibling modules to `server/src/prompt/memory/structured/`, and unifying stage-call helpers requires passing small accounting callbacks.
- **Expected Agent Efficiency Gains** `[E]`:
  - Settings/adoption/cache-floor edits drop from ~27k tokens to ~2k tokens (**~90% savings**); flush/compact edits drop to ~6k–8k tokens (**~70–75% savings** `[E]`).

### 11. Scoring Breakdown

| Dimension     | Category                    | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                          |
| ------------- | --------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity     | Responsibility entanglement | 25      | 17     | High       | 5 distinct responsibilities (settings/adoption/cache-floor, prompt/replay, commit barrier, batch/compaction/warming, 3 async orchestrators) across `writer.md` & `page-updates.md` `[M]`/`[J]`.   |
| Necessity     | Change frequency & growth   | 20      | 15     | High       | 71 commits/90d, 43 commits/30d, net +1,256L/30d (`>= 1000`), churn 2,632/30d `[M]`.                                                                                                               |
| Necessity     | Function complexity         | 15      | 8      | High       | `createStructuredWriter` 502L factory; 4 non-wrapper fns > 100L (`flushPendingPatches` 316L/cyc 33, `compactChanges` 106L/cog 56/nest 6, `openRun` 128L/cog 48, `compactStagedPages` 139L) `[M]`. |
| Necessity     | Dependencies & coupling     | 15      | 10     | High       | `fanOutCount: 34` (27 value), `cochangeDistinct90d: 318`, 44-file type-including SCC, heavy fan-in for tiny adoption/settings helpers `[M]`.                                                      |
| Necessity     | Agent navigation cost       | 15      | 8      | High       | ~27,329 est. tokens `[E]`, 2,324L, retry/replay/defer/compaction/warm invariants split across 2 guides + 3 runners `[M]`/`[J]`.                                                                   |
| Necessity     | File size                   | 10      | 4      | High       | 2,324 lines (`2,000–2,499` band) `[M]`.                                                                                                                                                           |
| **Necessity** | **Total**                   | **100** | **62** | **High**   | **P2 band (`50–64` AND `Risk >= 55`)**                                                                                                                                                            |
| Risk          | Data consistency & loss     | 25      | 19     | High       | Orchestrates all memory commits, pending settlement, adoption holds, receipts, replay, and rebuild staging `[M]`.                                                                                 |
| Risk          | Shared state & side effects | 20      | 11     | High       | 1 read-only module `Map`, 0 DOM/storage (dossier `storageDom: 27` = `WriterWindow` param), 2 `console.warn`, LLM/embedding/tokenizer/DB/chat-receipt side effects `[M]`.                          |
| Risk          | Lack of tests               | 20      | 6      | Medium     | 5 direct test files (9,271L, 206 cases) + 8 `memoryTasks*.test.ts` (204 `it`/`test`) + E2E; thin fallback/abort matrix; coverage unmeasured `[M]`.                                                |
| Risk          | Async & order dependencies  | 15      | 11     | High       | 13 async fns / 31 `await`s; multi-stage retry/fallback/abort/fence/commit-barrier state machine `[M]`.                                                                                            |
| Risk          | Impact on external APIs     | 10      | 6      | High       | `fanInProd: 11`, 15 exports; internal orchestrator defining persisted `MemoryRun`/`MemoryReceipt` payloads `[M]`.                                                                                 |
| Risk          | Circular dependency risk    | 10      | 3      | High       | Zero value SCC; in 44-file `inAnyEdgeSCC` via `import type` — clean DAG achievable with `writerSettings.ts` leaf `[M]`.                                                                           |
| **Risk**      | **Total**                   | **100** | **56** | **High**   | **`>= 55` triggers `P2` test reinforcement + seam design**                                                                                                                                        |
