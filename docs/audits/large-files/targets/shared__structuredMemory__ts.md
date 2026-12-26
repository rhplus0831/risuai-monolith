## `shared/structuredMemory.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P1`
- **Necessity**: **65 / 100** | **Risk**: **35 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                         |                                      Value | Tag   | Source / Notes                                                                                                                                                                                                                                        |
| ------------------------------ | -----------------------------------------: | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total lines                    |                                      3,321 | `[M]` | AST dossier `metrics.totalLines`                                                                                                                                                                                                                      |
| Code / Comment / Blank lines   |                           3,098 / 151 / 72 | `[M]` | AST dossier                                                                                                                                                                                                                                           |
| Bytes                          |                                    145,276 | `[M]` | AST dossier `metrics.bytes`                                                                                                                                                                                                                           |
| Estimated tokens (`bytes / 4`) |                                     36,319 | `[E]` | AST dossier `metrics.estTokensChars4`                                                                                                                                                                                                                 |
| Callables / Named functions    |                                  134 / 101 | `[M]` | `avg`: 10.8L, `p90`: 26L, `fnOver50`: 2, `fnOver100`: 1, `fnOver200`: 0                                                                                                                                                                               |
| Largest named function         |        `memorySettings` (126L, L3120–3245) | `[M]` | Declarative defaults/normalizer for `StructuredMemorySettings`                                                                                                                                                                                        |
| Max cyclomatic complexity      |               28 (`memorySettings`, L3120) | `[M]` | `avgCyclomatic`: 3.84, `sumCyclomatic`: 388                                                                                                                                                                                                           |
| Max cognitive complexity       | 26 (`normalizeHeldCandidates`, L3063–3104) | `[M]` | `maxNesting`: 4                                                                                                                                                                                                                                       |
| Imports (value / type)         |                                 10 (8 / 2) | `[M]` | Strictly relative `.ts` imports (`./cbs/comments.ts`, `./chatCheckpoints.ts`, `./database.ts` [type], `./dynamicCompaction.ts`, `./eligibleHistory.ts`, `./greetings.ts`, `./memory.ts` [type], `./resources.ts`, `./textHash.ts`, `./valueKinds.ts`) |
| Exports (value / type)         |                                  134 / 145 | `[M]` | 279 exported symbols total; 0 external npm deps                                                                                                                                                                                                       |
| Fan-in (prod / direct test)    |               105 raw (96 real prod) / 106 | `[M]` | Verified directly: dossier `fanInProd` includes **9 files under `server/src/tests/fixtures/memory/structured/`**; real prod = **96** (81 value, 15 type-only). `rg -l` finds 207 total files, 93 ending in `.test.ts`                                 |
| Module mutable bindings        |                                          0 | `[M]` | Completely stateless pure module                                                                                                                                                                                                                      |
| Svelte runes total             |                                          0 | `[M]` | Zero runes; zero DOM types; zero non-erasable TS syntax verified via `rg`                                                                                                                                                                             |
| Async functions / `await`      |                                      0 / 0 | `[M]` | 100% synchronous pure module                                                                                                                                                                                                                          |
| Duplicate 8-line windows       |                                          0 | `[M]` | AST dossier `internalDuplicates8Line.totalRepeatedWindows: 0`                                                                                                                                                                                         |

**Dossier anomaly check**: `sideEffectIndicators.fsCalls: 9` and `storageDom: 1` `[M]` are verified false positives from JSDoc prose (e.g., `"Verbatim lines from the window."` at L930). Direct `rg` check confirms zero `localStorage`/`sessionStorage`/`document.`/`window.`/`HTMLElement`/`fs.` calls and zero non-erasable TS (`enum`, `namespace`, parameter properties) — compliant with Repository-Wide Invariant `T2` `[M]`.

### 2. Responsibilities & Code Locations

| Responsibility                                                                    | Line Range(s) | Key Symbols / Functions                                                                                                                                                                                                                                                                                                                                                                                                                                   | Approx. Lines | Tag   |
| --------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------: | ----- |
| Imports, discriminators, enums & constants                                        | L1–243        | `STRUCTURED_MEMORY_ALGORITHM`, `STRUCTURED_MEMORY_PATH`, `ADOPTED_WRITER_RUN`, rebuild/page/event/thread/knowledge/fact/stale/history/patch/run/usage/receipt/lane/cadence/highlight enums, `CHARACTER_*_SLOTS`                                                                                                                                                                                                                                           |          ~243 | `[M]` |
| Page slot schemas, limits & section budgets                                       | L244–512      | `PAGE_SLOT_SCHEMAS`, `ALL_PAGE_ENTRY_SLOTS`, `allowedProseSlots`, `allowedEntrySlots`, `isFreeHeadingPageType`, `isPageProseSlot`, `isPageEntrySlot`, `STRUCTURED_MEMORY_LIMITS`, `defaultRelationshipStandingHardCap`, `resolveRelationshipStandingHardCap`, `memorySceneFieldLimit`, `MEMORY_SECTION_BUDGETS`, `memorySectionBudget`, `memorySectionOverBudget`, `memorySectionHealthBudget`                                                            |          ~269 | `[M]` |
| Evidence sources & greeting helpers                                               | L515–605      | `MemoryAnchoredSource`, `MemoryUnanchoredSource`, `MemorySource`, `MemoryGreetingSource`, `storedMemoryGreeting`, `greetingCited`, `greetingTextMatches`, `memoryChatGreeting`, `memoryGreetingHashFields`                                                                                                                                                                                                                                                |           ~91 | `[M]` |
| Axes, trust flags, facts, story dates & chapters                                  | L608–917      | `MemoryAxes`, `MemoryTrustFlags`, `MemoryFact`, `isAsymmetricMemoryFact`, `MemoryKnowledgeDraft`, `MemoryStoryDate`, `isStoryDate`, `parseStoryDate`, `formatStoryDate`, `storedStoryDate`, `MemoryChapter`, `isMemoryChapter`, `memoryChapterMark`, `memoryEventGroups`, `memoryChapterUnits`, `storyDayNumber`, `storyDateDistance`, `storyDateLabel`                                                                                                   |          ~310 | `[M]` |
| Core record shapes & legacy relationship conversion                               | L920–1498     | `MemoryEventDraft`, `MemoryHeldCandidate`, `MemoryEvent`, `MemorySection`, `MemoryPageEntry`, `MemoryRelationship`, `MemoryPageHistoryEntry`, `MemoryPage`, `relationshipTargetKey`, `parseLegacyRelationshipLines` (45L), `convertLegacyRelationshipsSection`, `MemoryThread`, `MemoryReceipt`, `MemoryRun`, `StructuredMemorySettings`                                                                                                                  |          ~579 | `[M]` |
| Health, HTTP route DTOs, edits, page tools, import & manifest                     | L1501–2400    | `MEMORY_RECORD_KINDS`, `StructuredMemoryContents*`, `StructuredMemoryHealth*`, `memoryHealthState`, `StructuredMemoryCost*`, `memoryCostTokens`, `StructuredMemory*Round`, `recentMemoryPageHits`, `StructuredMemoryEdit` (90L union), `StructuredMemoryPageTool`, `MEMORY_PACKAGE_VERSION`, `MEMORY_IMPORT_REFUSALS`, `memoryEventAdoptedLineage`, `StructuredMemoryRevisionsAnswer`, `SealedHypaV3Data`, `MemoryManifest`, `itemTag`, `itemFragmentTag` |          ~900 | `[M]` |
| HypaV3 projection & cyrb53 integrity seal                                         | L2405–2541    | `projectHypaV3Data` (55L), `hypaV3DataHoldsSummaries`, `stringDigest`, `sortedJson`, `hypaV3Seal`, `sealHypaV3Data`, `isSealedHypaV3Data`, `sealedHypaV3DataRevision`, `sealedHypaV3DataIntact`, `memoryGrade`                                                                                                                                                                                                                                            |          ~137 | `[M]` |
| Writer health, screening, coverage, `rawWindow`, `withoutMarkup` & source hashing | L2550–2855    | `memoryThreadEnded`, `writerPaused`, `writerFailing`, `isWriterRun`, `memoryWriterReads`, `memoryScreenReason`, `MEMORY_GREETING_EVIDENCE_ID`, `memoryEventCovers`, `memoryEventHasReadableFields`, `coveredMessages`, `rawWindow`, `memorySourceSpeaker`, `memorySourceText`, `withoutMarkup` (41L), `memorySourceHashVersion`, `memorySourceHashFields`, `memorySourceHashOf`, `storedMemorySources`                                                    |          ~306 | `[M]` |
| Reconciliation & anchor state                                                     | L2858–3009    | `messageAnchors`, `staleReasonOf`, `anchorStateOf`, `memoryAnchorState`, `reconcileMemoryEvents`, `memoryRerecordTarget`                                                                                                                                                                                                                                                                                                                                  |          ~152 | `[M]` |
| Held candidates & settings normalization / lane targets                           | L3014–3321    | `memberOf`/`integerIn`/`clampedIntegerIn`/`textList`/`finiteIn`/`hundredthsIn`, `readScreeningList`, `compareHeldCandidatePriority`, `normalizeHeldCandidates` (42L), `normalizeStructuredMemorySettings`, `storedStructuredMemorySettings`, `memorySettings` (126L), `resolveLaneTargets`, `structuredMemoryEmbeddingLanes`, `structuredMemory*Override`                                                                                                 |          ~308 | `[M]` |

`[J]` All 10 clusters belong to one domain contract (`structuredMemory`), **however** the file combines pure leaf types/route DTOs with substantive pure runtime algorithms (markup stripping, cyrb53 sealing, relationship line parsing, event reconciliation, chapter grouping, settings normalization) owned by 10 separate `docs/structure/structured-memory/` subguides.

### 3. Internal Call Structure & External Dependencies

- **Internal coupling** `[M]`: Very low internal call density (`internalCallGraphTopLevel` has only 9 roots; average cyclomatic complexity 3.84). Clusters mostly share only `STRUCTURED_MEMORY_LIMITS`, `isPlainObject`, `clampText`, `storedMemoryGreeting`, `storedMemorySources`, and type definitions.
- **Fan-out (10 sibling `shared/` modules, strictly relative `.ts`)** `[M]`:
  - Value (8): `cbs/comments.ts` (`withoutHiddenCalls`), `chatCheckpoints.ts` (`truncateCheckpointText as clampText`), `dynamicCompaction.ts`, `eligibleHistory.ts`, `greetings.ts`, `resources.ts`, `textHash.ts`, `valueKinds.ts`.
  - Type-only (2): `database.ts` (`Message`), `memory.ts` (`SerializableHypaV3Data`, `SerializableSummary`).
- **Fan-in (96 real prod + 9 fixture/test files misclassified as prod in dossier = 105; 93 `.test.ts` files via `rg`)** `[M]`:
  - `server/src/prompt/` (34 files, incl. 31 under `server/src/prompt/memory/structured/`), `server/src/data/` (7 files), `server/src/routes/` (2), `server/src/app.ts`, `server/src/jobs/jobScope.ts`, `server/src/tests/fixtures/memory/structured/` (9 files).
  - `shared/` (7 files: `chatCheckpoints.ts` [type], `chatMemory.ts` [val], `contextReport.ts` [val], `database.ts` [type], `hypaV3Presets.ts` [val], `jobs.ts` [type], `memory.ts` [type]).
  - `src/` (38 prod files across `App.svelte`, `ChatScreens`, `Others/StructuredMemory`, `Setting/Pages`, `SideBars`, `UI`, `ts/characters.ts`, `ts/plugins`, `ts/process`, `ts/storage`).
- **SCC / Cycle membership** `[M]`:
  - `inValueStaticSCC: []`, `inValueAllSCC: []` — **zero runtime cycles**!
  - `inAnyEdgeSCC`: 29-file `shared/` type-only SCC. Verified directly via `rg`: `shared/structuredMemory.ts` imports `chatCheckpoints.ts`, `eligibleHistory.ts`, and `resources.ts` as values and `database.ts`/`memory.ts` as `import type`, while `chatCheckpoints.ts:4`, `database.ts:34`, `jobs.ts:8`, and `memory.ts:2` ONLY `import type` from `shared/structuredMemory.ts`. _(Caution: if a future edit adds a runtime value import in `chatCheckpoints.ts`, `database.ts`, `jobs.ts`, or `memory.ts` pointing back to `shared/structuredMemory.ts`, Node ESM type-stripping will hit a runtime cycle.)_

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Mutable state** `[M]`: 0 bindings. All exported constants are `as const` tuples, strings, or frozen-by-convention literal config maps (`PAGE_SLOT_SCHEMAS`, `STRUCTURED_MEMORY_LIMITS`, `MEMORY_SECTION_BUDGETS`, `STRUCTURED_MEMORY_LANE_SHARES`).
- **Side effects & I/O** `[M]`: None. Zero DOM, zero `fs`, zero `fetch`, zero timers, zero `console.*`, zero randomness, zero wall-clock reads (explicitly documented at L872: _"no wall clock is read"_).
- **Security / integrity relevance** `[M]`: `sealHypaV3Data` / `sealedHypaV3DataIntact` (L2503–2541) uses a non-cryptographic 53-bit `cyrb` hash (`stringDigest`) strictly to detect accidental mutation of compatibility projections (explicitly states at L2476: _"tells values apart, and proves nothing about who wrote one"_). `withoutMarkup` (L2755–2795) is a linear tag stripper for hash normalization — NOT an HTML sanitizer (S1 applies to rendering, not this helper).

### 5. Async Processing, Execution Order & Data Consistency

- **Async**: None (`asyncFnCount: 0`, `awaitCount: 0`) `[M]`.
- **Data consistency invariants encoded here** `[M]`:
  - Persisted discriminator `STRUCTURED_MEMORY_ALGORITHM = "structuredMemory"` (L23) and closed enum tuples (`MEMORY_PAGE_TYPES`, `MEMORY_EVENT_STATUSES`, `MEMORY_THREAD_STATES`, `MEMORY_HISTORY_CHANGE_KINDS`, `MEMORY_IMPORT_REFUSALS`) — renaming breaks stored SQLite rows, chat-file restores, and older builds (`pages.md:195-210`).
  - Source-hash versioning (`MemorySourceHashVersion = 1 | 2 | 3`, L2798–2831): v1 bare, v2 `v2:` with speaker, v3 `v3:` with `memorySourceText`/`withoutMarkup`. Any accidental change to `withoutMarkup` invalidates every v3 message anchor across existing chats!
  - `staleReasonOf` (L2892–2924) ordered checks (`missing` -> `changed` -> `moved` -> `inserted`) and `reconcileMemoryEvents` (L2952–2984) guarantee client and server compute identical staleness.
  - `memorySettings` (L3120–3245) guarantees `normalizeStructuredMemorySettings` (drops invalid screening phrases) vs `storedStructuredMemorySettings` (preserves legacy screening phrases for editing/export).
  - `memorySectionOverBudget` / `memorySectionHealthBudget` (L503–512) must remain aligned with the SQL in `pageHealth` (`docs/structure/structured-memory/store.md:127`).
  - `normalizeHeldCandidates` (L3063–3104) enforces retention priority and caps at `heldCandidates`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **30-day** `[M]`: 59 commits | +1,137 / -186 lines (net +951, churn 1,323).
- **90-day** `[M]`: 140 commits | +3,695 / -374 lines (net +3,321, churn 4,069). _(Highest commit count of all 3 audited files!)_
- **100-commit repo tail** `[M]`: 0 commits | Last commit `1d55031b3` (2026-12-25T05:44:44+09:00).
- **Co-change breadth** `[M]`: 385 distinct files in 90d (widest blast radius of the 3!). Top co-changes:
  - `src/lang/en.ts` (70), `src/ts/process/structuredMemory.svelte.ts` (66), `docs/structure/structured-memory/records.md` (64), `server/src/routes/structuredMemory.ts` (56), `src/lang/ko.ts` (53), `server/src/tests/structuredMemoryRoutes.test.ts` (50), `docs/structure/structured-memory/read.md` (48), `src/ts/process/structuredMemory.test.ts` (43), `StructuredMemoryPanel.test.ts` (42), `server/src/data/memoryStore.ts` (42), `docs/structure/structured-memory/writer.md` (41), `server/src/prompt/memory/structured/writer.ts` (33).
- **Conflict hotspot assessment** `[J]`: Extreme churn (140 commits/90d, 59/30d) in a single contract file guarantees constant append-at-bottom merge conflicts and unnecessary server+client re-typechecking/re-testing whenever unrelated sub-areas (chapters, held candidates, facts, relationships, settings) evolve in parallel.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal duplicates (`internalDuplicates8Line`)** `[M]`: 0 repeated 8-line windows.
- **Unreferenced private top-level declarations** `[M]`: 0 (`unreferencedPrivateTopLevel: []`).
- **Minor cleanliness observations** `[J]`:
  - `memorySettings` (L3120–3245, 126L) is a flat field-by-field normalizer (high AST cyclomatic 28 simply due to one ternary per setting field) — idiomatic, readable, and NOT an algorithmic monster. Splitting it further would hurt readability; simply isolating settings normalization into its own module suffices.
  - `parseLegacyRelationshipLines` (L1220–1264) contains a tiny local `normalizeName` helper that duplicates the inline `.trim().replace(/\s+/g, " ").toLocaleLowerCase()` in `relationshipTargetKey` (L1216) — minor micro-duplication.
  - No over-abstraction or pass-through bloat found.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: Not measured (no coverage run in scope).
- **Direct & indirect test coverage** `[M]`:
  - Dedicated unit suite: `shared/structuredMemory.test.ts` (1,150L, ~42 test cases).
  - Total test files importing `shared/structuredMemory.ts`: **93 `.test.ts` files** via `rg` (dossier reports `fanInTestCount: 106` with **105,361 total test lines / 2,291 cases**, plus 9 files in `server/src/tests/fixtures/memory/structured/`).
  - Covered heavily across client (`src/ts/process/structuredMemory*.test.ts`, `StructuredMemoryPanel*.test.ts`) and server (`memoryStore*.test.ts`, `structuredMemoryRoutes*.test.ts`, `structured/*.test.ts`, `structuredEval.test.ts`).
- **Main regression risk during refactoring** `[J]`: NOT logic bugs (pure functions with massive test coverage), but **Node ESM / type-stripping import-extension mistakes** (forgetting `.ts`, dropping `import type`, introducing a cycle between submodules or with `shared/chatCheckpoints.ts`), or accidentally altering `withoutMarkup` / `hypaV3Seal` / persisted constant values.
- **Source-text readers verified via `rg`** `[M]`: Zero `readFileSync` source-text readers target `shared/structuredMemory.ts` (all non-import matches are JSDoc comments or dynamic `await import("../../../shared/structuredMemory.ts")` calls in 3 test files).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Estimated token cost**: ~36,319 tokens `[E]` (`bytes / 4`). Exceeds targeted single-read windows by ~4.1× `[M]` (3,321L).
- **Why agents over-read it**: Clean JSDoc and logical grouping make individual functions easy to read, _yet_ finding where a type/validator/helper lives across 3,321 lines and 10 guides (`records`, `pages`, `page-updates`, `read`, `panel`, `writer`, `projection`, `threads`, `lifecycle`, `rebuild`, `store`) takes multiple `rg` + windowed reads.
- **Owning docs checked** (`node util/docsRead.mjs`):
  - `docs/structure/structured-memory/README.md` (`--all`).
  - `docs/structure/structured-memory/records.md` (`Scope`, `Files`, `State`, `Invariants`, `Tests`, `Known Hazards`).
  - `docs/structure/structured-memory/pages.md` (`Files`), `store.md` (`rg` check on `memorySectionOverBudget`).
- **Concrete documentation accuracy checks**:
  - `README.md:37-38` and `records.md:14-16`: accurately designate `shared/structuredMemory.ts` as the cross-guide contract hub.
  - `store.md:127`: accurately instructs keeping `pageHealth` SQL aligned with `memorySectionOverBudget` (`shared/structuredMemory.ts:503`).
  - `pages.md:13-17`: accurately lists page-tool and import exports.
  - **Observation** `[J]`: Because `shared/structuredMemory.ts` has zero runtime bugs and clear purity, splitting it is **primarily a navigation, build-scope, and merge-conflict optimization**, not an urgent correctness fix — keep `shared/structuredMemory.ts` as the public barrel so none of the 10+ guide references break!

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` — Do **not** rewrite callers or rename any export (207 importers!). Instead, follow the repo's own `shared/` subdirectory convention (`shared/cbs/`, `shared/llm/`, `shared/lore/`, `shared/mcp/`, `shared/prompt/`, `shared/scripts/`, `shared/translation/`) by moving cohesive pure clusters into `shared/structuredMemory/*.ts` (strictly relative `.ts` imports, `import type`, erasable TS per `T2`) and leaving `shared/structuredMemory.ts` as a thin zero-logic barrel (`export * from ...` / `export type * from ...`). Because Risk is low (35/100) and Necessity is right at the P1 boundary (65/100), schedule **after** `structuredMemory.svelte.ts` and `PagesTab.svelte` (or in a quiet window to minimize rebase churn against active feature branches).
- **Extractable Units (Target Path, Symbols/Lines, Cohesive Purpose)**:
  1. `shared/structuredMemory/constants.ts` — Discriminators, enums, `CHARACTER_*_SLOTS`, `PAGE_SLOT_SCHEMAS`, slot predicates, `STRUCTURED_MEMORY_LIMITS`, `MEMORY_SECTION_BUDGETS`, `memorySectionBudget`/`OverBudget`/`HealthBudget` (L23–512).
  2. `shared/structuredMemory/records.ts` — Evidence sources & greeting helpers (`storedMemoryGreeting`, `memoryChatGreeting`, etc.), `MemoryAxes`, `MemoryTrustFlags`, `MemoryFact`, `MemoryEvent*`, `MemoryPage*`, `MemoryThread`, `MemoryReceipt`, `MemoryRun`, `StructuredMemorySettings`, `relationshipTargetKey`, `parseLegacyRelationshipLines`, `convertLegacyRelationshipsSection` (L515–662, L920–1498).
  3. `shared/structuredMemory/storyDates.ts` — `MemoryStoryDate`, `isStoryDate`, `parseStoryDate`, `formatStoryDate`, `storedStoryDate`, `MemoryChapter`, `isMemoryChapter`, `memoryChapterMark`, `memoryEventGroups`, `memoryChapterUnits`, `storyDayNumber`, `storyDateDistance`, `storyDateLabel` (L665–917).
  4. `shared/structuredMemory/routes.ts` — `MEMORY_RECORD_KINDS`, contents/health/cost/round/find/edit/page-tool/import/inherit/adopt/decline/remove/reset/restore/revisions/runs/manifest types & helpers (`memoryHealthState`, `memoryCostTokens`, `recentMemoryPageHits`, `memoryEventAdoptedLineage`, `itemTag`, `itemFragmentTag`) (L1501–2400).
  5. `shared/structuredMemory/projection.ts` — `projectHypaV3Data`, `hypaV3DataHoldsSummaries`, `stringDigest`, `sortedJson`, `hypaV3Seal`, `sealHypaV3Data`, `isSealedHypaV3Data`, `sealedHypaV3DataRevision`, `sealedHypaV3DataIntact`, `memoryGrade` (L2405–2541).
  6. `shared/structuredMemory/reconcile.ts` — Writer pause/failure/screen rules, coverage/`rawWindow`, `memorySourceSpeaker`/`memorySourceText`/`withoutMarkup`, source hashing v1/v2/v3, `storedMemorySources`, `messageAnchors`, `staleReasonOf`, `memoryAnchorState`, `reconcileMemoryEvents`, `memoryRerecordTarget` (L2550–3009).
  7. `shared/structuredMemory/settings.ts` — `memberOf`/`integerIn`/coercion helpers, `readScreeningList`, `compareHeldCandidatePriority`, `normalizeHeldCandidates`, `normalizeStructuredMemorySettings`, `storedStructuredMemorySettings`, `memorySettings`, `resolveLaneTargets`, `structuredMemoryEmbeddingLanes`, `structuredMemory*Override` (L3014–3321).
- **Parts That Must NOT Be Separated (& Why)**:
  - `shared/structuredMemory.ts` itself MUST remain as the full re-export barrel preserving all 279 exports identically (changing 207 importers across `src/`, `server/`, `shared/`, and `e2e/` creates gratuitous conflict risk).
  - `withoutMarkup`, `memorySourceText`, `memorySourceHashVersion`, `memorySourceHashFields`, and `memorySourceHashOf` stay together in `reconcile.ts` so v1/v2/v3 hash compatibility is reviewed as one atomic contract.
  - `stringDigest`, `sortedJson`, `hypaV3Seal`, `sealHypaV3Data`, and `sealedHypaV3DataIntact` stay together in `projection.ts`.
  - Keep `STRUCTURED_MEMORY_LIMITS` & `PAGE_SLOT_SCHEMAS` together in `constants.ts` (avoid circular import between records and limits).
  - Do NOT split `memorySettings` into per-field micro-helpers (unnecessary indirection).
- **Proposed File & Directory Structure**:
  ```text
  shared/
    structuredMemory.ts               # Pure re-export barrel (all 134 value + 145 type exports, ~20–40L)
    structuredMemory.test.ts          # Unchanged import from "./structuredMemory.ts"
    structuredMemory/
      constants.ts                    # Discriminators, enums, slot schemas, limits, budgets
      storyDates.ts                   # Calendar dates, distances, chapters, event groups
      records.ts                      # Core record interfaces, greeting helpers, legacy relationship conversion
      routes.ts                       # Route DTOs, edits, page tools, import refusals, manifest tags
      projection.ts                   # HypaV3 projection & cyrb53 seal
      reconcile.ts                    # Writer health, coverage/rawWindow, withoutMarkup, source hashing, reconciliation
      settings.ts                     # Coercion helpers, held candidates, settings normalization, lane targets
  ```
- **Dependencies Before vs After**:
  - _Before_: 10 `shared/` imports -> 1 monolithic 3,321L file <- 96 real prod + 9 fixture + 93 test files.
  - _After_: Acyclic internal DAG: `constants` <- `storyDates`, `records` <- `routes`, `projection`, `reconcile`, `settings`; `shared/structuredMemory.ts` re-exports all 7 submodules. External `shared/` imports stay strictly scoped per submodule (e.g., `chatCheckpoints.ts` & `cbs/comments.ts` only needed in `records`/`reconcile`/`settings`, `memory.ts` type-only in `projection`, `database.ts` type-only in `records`/`reconcile`, `dynamicCompaction.ts` only in `settings`).
- **Circular Dependency Prevention Strategy**:
  - Enforce strict one-way DAG inside `shared/structuredMemory/`: `constants` imports **nothing** from `shared/structuredMemory/` (only `valueKinds` if needed — actually zero internal deps!). `records` imports `constants` + `storyDates`. `routes`/`projection`/`reconcile`/`settings` import only lower layers.
  - Use **relative `.ts` extensions**, **`import type`**, and **erasable TS** everywhere (`T2` + Node type-stripping!).
  - No submodule may import `../structuredMemory.ts` (the barrel) — prevents self-cycles!
  - Note on existing 29-file type-only SCC: splitting leaves `chatCheckpoints.ts`, `database.ts`, `jobs.ts`, and `memory.ts` type-only; optionally, those 4 files can later switch to `import type` from specific leaf submodules (`./structuredMemory/constants.ts`, `./structuredMemory/routes.ts`, `./structuredMemory/records.ts`) to break even the type-only SCC if desired.
- **Preserving Existing Public APIs**: Barrel `shared/structuredMemory.ts` uses `export *` (and `export type *` for type-only modules) so every single one of the 134 value + 145 type exports keeps identical names, runtime identities, and TypeScript types. Zero persisted spelling/discriminator/hash changes. Zero edits needed in any of the 207 importers.
- **Phased Extraction Sequence**:
  1. Single-shot extraction of `constants.ts` and `storyDates.ts` (purest leaf modules, zero internal back-deps) with barrel re-exports in `shared/structuredMemory.ts`.
  2. Extract `settings.ts` (clean self-contained tail L3014–3321).
  3. Extract `projection.ts` (clean 137L HypaV3/seal unit).
  4. Extract `reconcile.ts` (306L+152L hashing/reconciliation unit — double-check `withoutMarkup` untouched byte-for-byte!).
  5. Extract `records.ts` and `routes.ts`, leaving `shared/structuredMemory.ts` as the pure barrel.
  6. Update `docs/structure/structured-memory/README.md` and `records.md#files` (keeping existing guide pointers accurate).
- **Tests to Reinforce Beforehand**:
  - Existing coverage (`shared/structuredMemory.test.ts` + 92 other test files) is already strong; add a tiny Node-runtime import check (`@vitest-environment node`) if not already covered by `shared/structuredMemory.test.ts` asserting barrel exports match Node type-stripping without TDZ/cycle errors. _(First verify `shared/structuredMemory.test.ts` environment.)_
- **Phase-by-Phase Verification Methods**:
  - After every phase: `pnpm check:changed` (verifies both client and strict server `tsconfig`s compile `shared/` with erasable TS + relative `.ts`!), focused `pnpm --silent test:agent shared/structuredMemory`, and `pnpm --silent test:agent --changed` (per `V1`, note cross-layer shared edits warrant bare `pnpm test:agent` before merge!).
  - After final phase: `node` import smoke check on `shared/structuredMemory.ts` under native type-stripping, `pnpm check:docs`, and `pnpm format:changed`.
- **Anticipated Side Effects & Rollback Procedures**:
  - Watch out for Vite/Rollup vs Node ESM ordering if a module accidentally imports from the barrel instead of a leaf module (caught immediately by `node` import check + `pnpm build` / server startup).
  - Rollback: revert the single PR cleanly; zero wire/DB/caller changes.
- **Tradeoffs / Drawbacks of Separation**:
  - Pure re-export barrels can slightly increase initial module count in Node cold starts (+7 tiny local files — negligible) and add one extra jump-to-definition hop if callers keep importing the barrel.
  - Extracting this file offers **zero** runtime correctness/bug fix value compared to `PagesTab.svelte` and `structuredMemory.svelte.ts`; its ROI is strictly merge-conflict reduction (across 140 commits/90d & 385 co-changes) and smaller agent read windows.
- **Expected Agent Efficiency Gains** `[E]`:
  - Reading a focused contract area (e.g., `projection.ts` ~1.5k tokens, `settings.ts` ~3.5k tokens, `reconcile.ts` ~5k tokens, `constants.ts` ~5.5k tokens) drops token load from ~36.3k tokens to **~1.5k–8k tokens (~75–90% reduction per targeted task)**, while keeping the barrel itself tiny (~0.5k tokens).

### 11. Scoring Breakdown

| Dimension     | Category                       |     Max |  Score | Confidence | Evidence-Based Rationale                                                                                                                                                                                                                                                      |
| ------------- | ------------------------------ | ------: | -----: | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Necessity** | Responsibility entanglement    |      25 |     18 | High       | `[M]`/`[J]` Band 15–19: single Structured Memory contract domain, but interleaves leaf types/DTOs with substantive algorithms across 10 subguides (dates/chapters, legacy relationship parser, cyrb53 seal, `withoutMarkup`/hashing, reconciliation, settings normalization). |
| **Necessity** | Change frequency & growth rate |      20 |     17 | High       | `[M]` Band 16–20: 59 commits/30d (>=50), 140 commits/90d (>=120), +951 net/30d, +3,321 net/90d. Highest churn frequency of all 3 files.                                                                                                                                       |
| **Necessity** | Function complexity            |      15 |      4 | High       | `[M]` Band 3–5: `maxCyclomatic` 28 (`memorySettings` 126L declarative normalizer), `maxCognitive` 26 (`normalizeHeldCandidates`), `maxNesting` 4, avg cyclomatic 3.84.                                                                                                        |
| **Necessity** | Dependencies & coupling        |      15 |     12 | High       | `[M]` Band 10–12: 96 real prod importers (+9 fixtures = 105 raw), 93 test files, 10 `shared/` deps, 385 cochanged files in 90d, 29-file type-only SCC.                                                                                                                        |
| **Necessity** | Agent navigation cost          |      15 |      8 | High       | `[E]`/`[M]` Band 7–9: ~36,319 est. tokens (25k–40k), 3,321L (~4.1× read window), clean pure code & JSDoc, but scattered across 10 guides.                                                                                                                                     |
| **Necessity** | File size                      |      10 |      6 | High       | `[M]` Exact band `3,000–3,999`: 3,321L.                                                                                                                                                                                                                                       |
|               | **Necessity Total**            | **100** | **65** | **High**   | **Lower edge of P1 (65–79); high-churn conflict reducer, not correctness emergency**                                                                                                                                                                                          |
| **Risk**      | Data consistency & loss risk   |      25 |     18 | High       | `[M]`/`[J]` Band 15–19: owns all persisted record schemas, `STRUCTURED_MEMORY_ALGORITHM`, v1/v2/v3 source-hash compatibility (`withoutMarkup`), `reconcileMemoryEvents`, `sealHypaV3Data`, and settings normalization; no direct DB writes.                                   |
| **Risk**      | Shared state & side effects    |      20 |      0 | High       | `[M]` Band 0–3: 0 mutable bindings, 0 runes, 0 DOM/fs/fetch/timers/console; 100% pure synchronous module (dossier flags are verified comment false positives).                                                                                                                |
| **Risk**      | Lack of tests                  |      20 |      4 | High       | `[M]` Band 4–7: `shared/structuredMemory.test.ts` (1,150L / ~42 cases) + 92 other `.test.ts` files (105k+ test lines / 2,291 cases per dossier).                                                                                                                              |
| **Risk**      | Async & order dependencies     |      15 |      0 | High       | `[M]` Band 0–2: 0 async functions, 0 `await`, 0 locks/timers/queues.                                                                                                                                                                                                          |
| **Risk**      | Impact on external APIs        |      10 |     10 | High       | `[M]` Band 9–10: core cross-client/server contract hub (96 real prod + 9 fixture + 93 test files), 134 value + 145 type exports, HTTP route contract, persisted formats & discriminators, `MEMORY_PACKAGE_VERSION`.                                                           |
| **Risk**      | Circular dependency risk       |      10 |      3 | High       | `[M]` Band 2–3: 0 runtime cycles (`inValueStaticSCC: []`, `inValueAllSCC: []`); 29-file `inAnyEdgeSCC` is strictly type-only back-edges.                                                                                                                                      |
|               | **Risk Total**                 | **100** | **35** | **High**   | **Low extraction risk if barrel preserved & `T2` rules enforced**                                                                                                                                                                                                             |
