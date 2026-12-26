## `shared/contextReport.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Keep as is`
- **Priority**: `P4`
- **Necessity**: **39 / 100** | **Risk**: **24 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                             | Value                                                          | Evidence                   |
| ---------------------------------- | -------------------------------------------------------------- | -------------------------- |
| Total lines                        | 1,012 (code: 658 / comment: 296 / blank: 58)                   | `[M]` dossier JSON         |
| Bytes / Est. tokens (`bytes/4`)    | 45,010 B / ~11,253 tokens                                      | `[M]` bytes / `[E]` tokens |
| Named / callable functions         | 30 / 43 (1 > 50L, 1 > 100L, 0 > 200L)                          | `[M]` dossier JSON         |
| Largest function                   | `parseContextReport` (132L, `shared/contextReport.ts:504-635`) | `[M]` source & dossier     |
| Max cyclomatic / avg / sum         | 100 (`parseContextReport`, line 504) / 7.8 / 234               | `[M]` dossier JSON         |
| Max cognitive / max nesting        | 73 (`parseContextReport`) / 3                                  | `[M]` dossier JSON         |
| Imports (total: value / type-only) | 7 (5 value / 2 type-only)                                      | `[M]` dossier JSON         |
| Exports (value / type)             | 22 / 19                                                        | `[M]` dossier JSON         |
| Fan-in (prod / prod value / test)  | 31 / 19 / 32 (29,246L, 599 cases)                              | `[M]` dossier JSON         |
| Module mutable bindings / runes    | 0 / 0                                                          | `[M]` dossier JSON         |
| Async functions / `await`          | 0 / 0                                                          | `[M]` dossier JSON         |
| Repeated 8-line windows            | 0                                                              | `[M]` dossier JSON         |
| Static value SCC / Type-only SCC   | None / 29-file `inAnyEdgeSCC`                                  | `[M]` dossier JSON         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                             | Line range(s)                      | Key symbols                                                                                                                                                                                                                                                                                                                                             | Approx. lines | Evidence |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------- |
| Report contract types, enums & truncation/sorting helpers                                                  | `shared/contextReport.ts:47-457`   | `ContextSectionKind`, `ContextMeterTurnUnit`, `ContextLoreRejected`/`CONTEXT_LORE_REJECTED`/`reportedLoreRejections`, `CONTEXT_LORE_CACHE_REASONS`, `LoreBudgetStop`, `ContextTrimEntry`, `CONTEXT_MEMORY_EXCLUSIONS`/`reportedMemoryExclusions`, `ContextMemory*`, `CONTEXT_DYNAMIC_*`, `ContextDynamicSection`, `ContextReport` (213L, lines 245–457) | 411L          | `[M]`    |
| Validation constants, primitive guards, `parseContextReport`, `parseLoreBudgetStop` & `dynamicSlotFigures` | `shared/contextReport.ts:460-717`  | `LORE_CACHE_MODES`, `SECTION_KINDS`, `TRIM_KINDS`, `MEMORY_KINDS`, `COVERAGES`, `BUDGET_FIELDS`, `isRecord`/`isNumber`/`isCount`/`counts`/`oneOf`, `parseContextReport` (132L, cyc=100, cog=73, nesting=3), `isLoreRejected`, `parseLoreBudgetStop`, `DynamicSlotFigures`, `dynamicSlotFigures`                                                         | 258L          | `[M]`    |
| Sub-object runtime schema validators (`dynamicSection`, `memory.*`)                                        | `shared/contextReport.ts:720-928`  | `isDynamicPolicy`, `optionalCount`, `isDynamicSection` (30L, cyc=24), `isBudgetReduced`, `everyRow`, `isMemoryItems`, `STORED_CHARACTER_SECTION_SLOTS`, `isMemorySlots`, `isMemoryExcluded`, `isMemoryQuietThreads`, `isMemoryLanes`, `isMemoryWriter`, `isMemoryStages`, `isMemoryPlacement`                                                           | 209L          | `[M]`    |
| History digest & meter display calculations                                                                | `shared/contextReport.ts:930-1012` | `HistoryMessage`, `historyDigest`, `historyDigestPages`, `turnCount`, `fixedShare`, `displacement` (+ `eligibleHistory` re-export at `:37`)                                                                                                                                                                                                             | 83L           | `[M]`    |

Cohesion assessment `[J]`: Highly cohesive single-contract module — only `658` code lines (`296` comment lines explaining persisted field semantics). `parseContextReport`'s high cyclomatic number (`100`) comes from sequential flat `&&`/`||` field checks (`maxNesting=3`, `maxCognitive=73`), NOT tangled control flow. Splitting out the 83-line bottom helper cluster would fragment a single contract imported by 31 prod modules for minimal gain.

### 3. Internal Call Structure & External Dependencies

- **Internal call graph** `[M]`:
  - `parseContextReport` -> `isRecord`, `isNumber`, `isCount`, `counts`, `oneOf`, `isLoreRejected`, `isDynamicSection`, `isBudgetReduced`, `isMemoryItems`, `isMemoryExcluded`, `isMemoryQuietThreads`, `isMemoryLanes`, `isMemoryWriter`, `isMemoryStages`, `isMemoryPlacement`.
  - `isDynamicSection` -> `isRecord`, `counts`, `oneOf`, `isDynamicPolicy`, `optionalCount`.
  - `isMemoryItems`, `isMemoryExcluded`, `isMemoryQuietThreads`, `isMemoryLanes`, `isMemoryStages` -> `everyRow`.
  - `isMemoryItems` -> `isMemorySlots`; `historyDigest` -> `historyDigestPages` -> `eligibleHistory`.
- **Fan-out (7 imports: 5 value, 2 type-only)** `[M]`: Relative `.ts` imports (`STRUCTURE.md` T2): value imports from `./dynamicCompaction.ts`, `./eligibleHistory.ts`, `./resources.ts`, `./structuredMemory.ts`, `./textHash.ts`; `import type` from `./database.ts` (`Message`) and `./hypaV3Presets.ts` (`HypaV3BudgetReduction`). Zero external deps.
- **Fan-in (31 prod, 19 value)** `[M]`: Server (`data/{chatStore,memoryStore}.ts`, `jobs/generationJobs.ts`, `prompt/{assemble,dynamicPlacement,lorePlacement}.ts`, `prompt/memory/structured/{prompts,quietThreads,recordJob,step,window}.ts`), `shared/` (`database.ts`, `jobs.ts`, `remoteCommands.ts` [type], `promptSnapshots.ts`, `rerollCandidates.ts`), and client (`ContextMeter.svelte`, `AlertComp.svelte`, `DynamicSectionDetails.svelte`, `dynamicSectionRows.ts`, `StructuredMemory/{MemoryManifest,PreviewTab}.svelte`, `src/ts/process/{chatStatus.svelte,index.svelte,jobLoreStop,loreBudgetStop,serverGeneration,structuredMemory.svelte}.ts`, `stores.svelte.ts`).
- **SCC membership** `[M]`: Zero value SCCs (`inValueStaticSCC: []`, `inValueAllSCC: []`). Participates in the 29-file type-only `inAnyEdgeSCC` (`shared/contextReport.ts:1` imports `type { Message }` from `shared/database.ts`, which imports `type { ContextMeterTurnUnit, ContextReport }` at `:3`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- Zero module-level mutable bindings, zero Svelte runes, zero DOM/fs/fetch/timer/console/HTML side effects (`[M]`).
- All runtime exports are immutable `as const` arrays/objects and pure deterministic functions (`[M]`).

### 5. Async Processing, Execution Order & Data Consistency

- Completely synchronous (`asyncFnCount: 0`, `awaitCount: 0`) `[M]`.
- **Persisted-data invariants** `[M]`:
  - `parseContextReport` (`:504-635`) is the strict compatibility gate for `Message.generationInfo.context` in chats, checkpoints, JSON exports, and backups: rejects unknown fields' bad types, negative/non-finite counts, duplicate `sections[].kind`, sparse array holes (`Object.hasOwn`), `summarized > history.total - history.kept`, `prepared > history.kept`, and `quietTotal < quietThreads.length`.
  - Preserves legacy `"knowledge"` in `STORED_CHARACTER_SECTION_SLOTS` (`:819`) so pre-rename stored reports keep parsing.
  - `historyDigestPages` (`:943-955`) shares `eligibleHistory` with prompt assembly so digest resets (`allBefore`) match exactly without buffering earlier pages.

### 6. Git Change Frequency, Churn & Co-Changed Files

- `[M]` Dossier git stats (baseline `433a985e0`):
  - **30d**: 14 commits (`+355 / -36`, net `+319`, churn `391`)
  - **90d**: 37 commits (`+1,149 / -137`, net `+1,012`, churn `1,286`)
  - **100c**: 0 commits
  - **Last commit**: `2026-12-23T01:46:20+09:00` (`1d4320349`)
  - **Distinct co-changed files (90d)**: `232`
- **Top co-changes (90d)** `[M]`: `server/src/prompt/assemble.ts` (26), `shared/contextReport.test.ts` (20), `server/src/tests/assemble.test.ts` (19), `docs/structure/chat-pipeline.md` (17), `src/lang/en.ts` (17), `src/lang/ko.ts` (15), `src/lib/ChatScreens/ContextMeter.svelte` (14), `server/src/prompt/runner.ts` (12), `docs/structure/structured-memory/read.md` (11), `src/lib/ChatScreens/ContextMeter.svelte.test.ts` (10), `server/src/prompt/memory/structured/step.ts` (9), `shared/structuredMemory.ts` (8).
- Interpretation `[J]`: Active growth tracks Structured Memory, dynamic section, and lore cache diagnostics being added to `ContextReport`. Every addition updates schema, parser, tests, `assemble.ts`, and meter UI together.

### 7. Duplication, Dead Code & Over-Abstraction

- **Repeated 8-line windows**: 0 `[M]`.
- **Unreferenced private top-level declarations**: 0 `[M]`.
- **Mild internal validator inconsistency** `[M]`: `everyRow` (`:790-801`) already encapsulates the sparse-array `Object.hasOwn` + `isRecord` loop, yet `sections` (`:528-538`), `trim.queue` (`:574-585`), `isLoreRejected` (`:641-658`), and `isBudgetReduced` (`:768-787`) write the `for` + `Object.hasOwn` loop manually (admittedly `sections` and `isBudgetReduced` also track a uniqueness `Set` and `trim.queue`/`isLoreRejected` check length caps, which `everyRow` still supports cleanly — see `isMemoryQuietThreads:869-881` and `isMemoryLanes:884-893`).
- **Large flat boolean chain** `[M]`: `if (value.memory !== undefined)` in `parseContextReport` (`:594-633`) is a single 40-line `||` expression — easy to turn into a readable `isMemoryReport(memory, history)` internal helper _in place_.

### 8. Test Coverage & Regression Risks

- Runtime line/branch coverage not measured (no coverage run in scope).
- **Direct dedicated unit suite** `[M]`: `shared/contextReport.test.ts` (776L, 33 `it()` cases) tests `parseLoreBudgetStop`, `parseContextReport` (legacy reports, holes, duplicates, lore cache, `memory.dynamic`, `memory.placement`, `dynamicSection` + later fields, `dynamicSlotFigures`, `lore.rejected`, trim ledger, `replyPrefix`, `memory` block, legacy `"knowledge"`, stale reasons, on-hold threads), `eligibleHistory` & `historyDigest` (exact base-36 vectors, non-quadratic prepend, edit/delete/disabled/cut sensitivity), `turnCount`, `fixedShare`, `displacement`, `reportedLoreRejections` (8 entries / 80 code points), and `reportedMemoryExclusions` (32 cap & sort order).
- **Indirect coverage** `[M]`: 31 additional importing test files (total 29,246L / 599 cases including `assemble.test.ts`, `assemble.structuredMemory{,.tiers}.test.ts`, `assemble.hypaMemory.test.ts`, `ContextMeter{,.memory,.lookahead}.svelte.test.ts`, `PromptCacheInspectorModal.test.ts`, `promptSnapshots.test.ts`, `resourcesChats.test.ts`, `chatStatus.test.ts`, `structuredMemory.test.ts`).
- **Minor edge gaps** `[J]`: `isLoreRejected` exact 80-codepoint / surrogate-pair boundary, `turnCount` / `fixedShare` edge inputs (`maxContext <= maxResponse`), and `historyDigestPages` multi-page `reset` crossing page boundaries could use 1–2 extra assertions if touched.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- Est. token size: ~11,253 tokens (`[E]`, `45,010 / 4`), fits in one read with 296 lines of clear JSDoc explaining every field's provenance and backward-compatibility rule.
- **Owning guides check** `[M]`:
  - `docs/structure/chat-pipeline.md#context-report` (`:58-63`) is concise (only 3 lines naming `ContextReport`, `parseContextReport`, `historyDigest`, `memory.placement`, `lore.cache`).
  - `docs/structure/structured-memory/read.md#files` & `#state` accurately detail `memory.dynamic`, `memory.placement`, `reportedMemoryExclusions`, and `CONTEXT_MEMORY_EXCLUDED`.
  - No inaccurate or stale statements found in the opened sections; field-level details live cleanly in `shared/contextReport.ts` itself as the single source of truth.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Keep as is`** (preserve the single module boundary; do **not** split into multiple files). At `658` code lines (~11.3k est. tokens), 0 mutable state, 0 async, and 33 dedicated unit tests, splitting out the 83-line digest/meter cluster or separating types from validators would fragment one authoritative persisted-report contract imported by 31 prod and 32 test files (`[J]`).
- **Optional In-File Cleanup (NOT a file split)**: When next adding a field to `ContextReport.memory`, extract internal private helpers inside `shared/contextReport.ts` (`isTrimReport`, `isLoreReport`, `isMemoryReport`) and reuse `everyRow` for `sections`, `trim.queue`, `isLoreRejected`, and `isBudgetReduced`. That cuts `parseContextReport`'s cyclomatic score from `100` to `~20–25` without moving a single export or touching any caller (`[E]`).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `ContextReport` type definitions right beside `parseContextReport` and the `is*` validators so schema additions and runtime validation stay coupled in one diff (preventing silent drift where a reader rejects a newly added field).
  - Keep `STORED_CHARACTER_SECTION_SLOTS` legacy `"knowledge"` handling inside `isMemorySlots`.
- **Proposed File & Directory Structure**: Unchanged (`shared/contextReport.ts`).
- **Dependencies Before vs After**: Unchanged (5 value + 2 type-only relative `.ts` imports).
- **Circular Dependency Prevention Strategy**: Keep `./database.ts` and `./hypaV3Presets.ts` strictly `import type` (`STRUCTURE.md` T2).
- **Preserving Existing Public APIs**: All 22 value exports and 19 type exports remain at `shared/contextReport.ts`.
- **Phased Extraction Sequence**: None. Optional 1-commit in-file refactor of `parseContextReport` during next `ContextReport.memory` schema change.
- **Tests to Reinforce Beforehand**: Existing `shared/contextReport.test.ts` (33 cases) already locks the contract. Optionally add multi-page `historyDigestPages` reset + `fixedShare` (`budget <= 0`) cases before editing those helpers.
- **Phase-by-Phase Verification Methods**: For optional in-file cleanup: `pnpm check:changed`, `pnpm --silent test:agent shared/contextReport.test.ts`, and `pnpm --silent test:agent --changed`.
- **Anticipated Side Effects & Rollback Procedures**: None for `Keep as is`; trivial revert for in-file validator cleanup.
- **Tradeoffs / Drawbacks of Separation**: Splitting types/validators/helpers across 2–3 files would double navigation hops during every `assemble.ts` / `ContextMeter.svelte` change while saving < 4k tokens per read and raising drift risk between types and parsers.
- **Expected Agent Efficiency Gains**: `0` tokens from file splitting (in-file extraction of `isMemoryReport`/`isLoreReport`/`isTrimReport` improves local readability of `parseContextReport` when editing validation rules `[J]`).

### 11. Scoring Breakdown

| Dimension           | Category                        | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                   |
| ------------------- | ------------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Necessity           | 1. Responsibility entanglement  | 25      | 6      | High       | `[J]` One cohesive contract (types + runtime validator) plus small closely related derived meter/digest helpers (83L). Band 5–9.                                                           |
| Necessity           | 2. Change frequency & growth    | 20      | 9      | High       | `[M]` `commits90d=37`, `commits30d=14`, `net90d=+1,012`, `net30d=+319`. Active band 8–11.                                                                                                  |
| Necessity           | 3. Function complexity          | 15      | 10     | High       | `[M]` `parseContextReport` cyc=100 (132L, 76–140 High band), though flat schema-guard branching keeps `maxCognitive=73` and `maxNesting=3`.                                                |
| Necessity           | 4. Dependencies & coupling      | 15      | 8      | High       | `[M]` `fanOut=7`, `fanInProd=31`, `cochangeDistinct90d=232`, 0 value SCC. High band 6–9.                                                                                                   |
| Necessity           | 5. Agent navigation cost        | 15      | 4      | High       | `[E]`/`[J]` ~11,253 est. tokens, crisp comments; mild spread across `chat-pipeline.md` (3 lines) and 5+ referencing guides.                                                                |
| Necessity           | 6. File size                    | 10      | 2      | High       | `[M]` 1,012 lines (1,000–1,499 band).                                                                                                                                                      |
| **Necessity Total** |                                 | **100** | **39** | **High**   | `6 + 9 + 10 + 8 + 4 + 2 = 39`.                                                                                                                                                             |
| Risk                | 1. Data consistency & loss risk | 25      | 11     | High       | `[J]` Persisted inside `Message.generationInfo.context` in chats/checkpoints/exports/backups; overly strict validation breaks display of historical reports. No direct writes. Band 10–14. |
| Risk                | 2. Shared state & side effects  | 20      | 0      | High       | `[M]` 0 mutable bindings, 0 runes, 0 I/O or DOM calls.                                                                                                                                     |
| Risk                | 3. Lack of tests                | 20      | 4      | High       | `[M]` Dedicated 776L / 33-case `shared/contextReport.test.ts` + 31 indirect suites (599 cases); only tiny edge gaps (`fixedShare` zero budget, multi-page reset). Band 4–7.                |
| Risk                | 4. Async & order dependencies   | 15      | 0      | High       | `[M]` Pure synchronous (`awaitCount=0`).                                                                                                                                                   |
| Risk                | 5. External API impact          | 10      | 7      | High       | `[M]` `fanInProd=31`, persisted format inside `Message.generationInfo.context` and `LoreBudgetStop` wire shape. Band 7–8.                                                                  |
| Risk                | 6. Circular dependency risk     | 10      | 2      | High       | `[M]` Zero value SCC; 29-file type-only `inAnyEdgeSCC` (`import type` only).                                                                                                               |
| **Risk Total**      |                                 | **100** | **24** | **High**   | `11 + 0 + 4 + 0 + 7 + 2 = 24`.                                                                                                                                                             |
