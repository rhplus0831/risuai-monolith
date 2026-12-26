## `server/src/prompt/memory/structured/dynamicItems.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Keep as is`
- **Priority**: `P4`
- **Necessity**: **38 / 100** | **Risk**: **23 / 100**
- **Overall Confidence**: `High`

Baseline commit: `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` (2026-12-26T18:09:56+09:00).

### 1. Quantitative Profile

| Metric                                                               | Value                                                                                                                                                                               | Source                               |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Total lines                                                          | 1,042                                                                                                                                                                               | `[M]` dossier / `wc -l`              |
| Code / Comment / Blank lines                                         | 1,010 / 30 / 2                                                                                                                                                                      | `[M]` dossier                        |
| Bytes / Est. tokens (`bytes/4`)                                      | 48,556 B / ~12,139 tokens                                                                                                                                                           | `[M]` `wc -c`, `[E]` dossier         |
| Callables (all) / Named functions                                    | 170 / 64                                                                                                                                                                            | `[M]` dossier                        |
| Max function (lines)                                                 | `memoryDynamicRecords` — 207L (`L550–L756`)                                                                                                                                         | `[M]` dossier                        |
| Function size avg / p90 / >50L / >100L / >200L                       | 14.9L / 27L / 2 / 1 / 1                                                                                                                                                             | `[M]` dossier                        |
| Max cyclomatic (flat AST)                                            | 22 — `pageState` (`L621–L658`)                                                                                                                                                      | `[M]` dossier                        |
| Max cognitive (flat AST)                                             | 33 — `pageState` (`L621–L658`)                                                                                                                                                      | `[M]` dossier                        |
| Sum / Avg cyclomatic                                                 | 215 / 3.36                                                                                                                                                                          | `[M]` dossier                        |
| Max nesting                                                          | 4 (`memoryDynamicRecords` / `memoryDynamicSelection`)                                                                                                                               | `[M]` dossier + closure AST          |
| Closure-inclusive AST: `memoryDynamicRecords` (`L550–L756`, 207L)    | **cyc=75 / cog=128 / nest=4 / awaits=0** (flat AST: cyc=1/cog=0)                                                                                                                    | `[M]` TS AST script                  |
| Closure-inclusive AST: `memoryDynamicRecords` inner fns              | `pageState` cyc=23/cog=34, `factState` cyc=17/cog=20, `sectionStands` cyc=12/cog=11, `state` cyc=9/cog=5, `allows` cyc=7/cog=1, `lineItem` cyc=6/cog=5, `messageSource` cyc=5/cog=5 | `[M]` TS AST script                  |
| Closure-inclusive AST: `planMemoryDynamicUpdate` (`L932–L1025`, 94L) | cyc=21 / cog=26 / nest=3 / awaits=5 (flat AST: cyc=8/cog=9/awaits=3)                                                                                                                | `[M]` TS AST script                  |
| Imports (value / type)                                               | 11 (7 / 4)                                                                                                                                                                          | `[M]` dossier                        |
| Exports (value / type)                                               | 12 (7 / 5)                                                                                                                                                                          | `[M]` dossier                        |
| Fan-in (prod / test)                                                 | 4 (4 val) / 2                                                                                                                                                                       | `[M]` dossier                        |
| Module mutable bindings                                              | **0 genuine** (dossier flagged 2 pure arrow fns as false positives!)                                                                                                                | `[M]` source verified `L117`, `L121` |
| Async functions / `await` expressions                                | 5 / 7                                                                                                                                                                               | `[M]` dossier                        |
| Repeated 8-line windows                                              | 0                                                                                                                                                                                   | `[M]` dossier                        |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                      | Line Range(s) | Key Symbols                                                                                                                                                                                                                                                          | Approx. Lines | Tag   |
| --------------------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Contract header, key/reference encoding & name-matching privacy (`pagesMeant`)                      | `L70–L157`    | `memoryKey`, `isMemoryDynamicItem`, `reference`, `isOrigin`, `pageSources`, `originSources`, `nameKeys`, `namedWithin`, `anyHidden`, `pagesMeant`                                                                                                                    | 88            | `[M]` |
| Per-record item builders (attendance, section, rel, legacy rel, entry, fact, unaware) & `pageParts` | `L160–L478`   | `attendancePart`, `legacyLines`, `textsIn`, `sectionSources`, `sectionPart`, `relationshipPart`, `legacyNames`, `legacyRelationships`, `toldRelationships`, `toldRelationshipLines`, `entryPart`, `knowledgeAt`, `factShown`, `factPart`, `unawarePart`, `pageParts` | 319           | `[M]` |
| History/absence inspection & `memoryDynamicRecords` lookup facade                                   | `L489–L756`   | `MemoryRecordState`, `absence`, `sectionChanges`, `takesOut`, `MemoryDynamicRecords`, `memoryDynamicRecords` (`messageSource`, `factState`, `pageState`, `sectionStands`, `state`, `allows`, `lineItem`)                                                             | 268           | `[M]` |
| Selection flattening, base rendering & first-memory patch rule lead                                 | `L759–L883`   | `MemoryDynamicPiece`, `MemoryDynamicSelection`, `MEMORY_ONGOING_GROUP`, `memoryDynamicSelection`, `richness`, `selectedItems`, `renderMemoryDynamicBase`, `memoryDynamicPatchLead`                                                                                   | 125           | `[M]` |
| Budget trimming, revocation check, update planning & manifest tag attribution                       | `L886–L1042`  | `MemoryDynamicUpdate`, `heldValue`, `overLimit`, `planMemoryDynamicUpdate`, `shownMemoryTags`                                                                                                                                                                        | 157           | `[M]` |

Highly cohesive single-owner adapter translating Structured Memory records into `dynamicSection.ts` items under one shared key/source/richness contract (`memoryKey`, `reference`, `richness`) `[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal call structure** `[M]`: Half A (`pageParts`, `toldRelationships`, `toldRelationshipLines`, `factShown`, `memoryDynamicRecords`) shares `memoryKey`, `pageSources`, `originSources`, `textsIn`, and `pagesMeant`. Half B (`memoryDynamicSelection`, `renderMemoryDynamicBase`, `memoryDynamicPatchLead`, `planMemoryDynamicUpdate`, `shownMemoryTags`) consumes `MemoryDynamicRecords` and `richness`. Zero tangled cross-calls.
- **Fan-out (11 imports: 7 value, 4 type)** `[M]`: `dynamicSection.ts`, `host.ts` (type), `card.ts`, `facts.ts`, `lanes.ts` (type), `pages.ts`, `patches.ts`, `retrieve.ts` (type: `PageReading`, `PlacedEvent`), `shared/chatCheckpoints.ts`, `shared/database.ts` (type), `shared/structuredMemory.ts`.
- **Fan-in prod (4 value importers)** `[M]`:
  - `server/src/prompt/dynamicPlacement.ts` (`isMemoryDynamicItem`, `MEMORY_ONGOING_GROUP`, `memoryDynamicPatchLead`, `planMemoryDynamicUpdate`, `shownMemoryTags`)
  - `server/src/prompt/loreDynamicItems.ts` (`isMemoryDynamicItem`, `MEMORY_ONGOING_GROUP`, `renderMemoryDynamicBase`)
  - `server/src/prompt/memory/structured/retrieve.ts` (`factShown`, `pageParts`, `toldRelationshipLines`, `toldRelationships`)
  - `server/src/prompt/memory/structured/step.ts` (`memoryDynamicRecords`, `memoryDynamicSelection`, `MemoryDynamicSelection`)
- **SCC membership** `[M]`: `inValueStaticSCC: []`, `inValueAllSCC: []`. Participates in the 44-file `inAnyEdgeSCC` solely through the type-only import of `PageReading, PlacedEvent` from `retrieve.ts:68`.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings**: **0** `[M]`.
  - Dossier false positive correction: `pageSources` (`L117–L118`) and `originSources` (`L121–L122`) were flagged as `mutable_container` because their arrow-function bodies construct temporary `new Set(...)` instances; they are pure functions, holding zero shared state `[M]`.
- **Side effects**: Pure except for async `cardTextTokens(tokenizer, text)` calls inside `overLimit` (`L910–L923`) and `planMemoryDynamicUpdate` (`L932–L1025`). Zero DB, fs, HTTP, DOM, or timer calls `[M]`.
- **Security / privacy boundary**: Strictly enforces revocation of `never` pages, trashed page names (`pagesMeant`, `L144–L157`), suppressed records, secret facts made private (`factSource`, `L412–L413`), person-deleted history (`sectionStands`, `L665–L688`), and changed/removed message quotations (`messageSource`, `L577–L582`) `[M]`.
- **Svelte reactivity**: N/A.

### 5. Async Processing, Execution Order & Data Consistency

- **Linear tokenizer awaits (`awaitCount=7` closure-inclusive)** `[M]`: Inside `planMemoryDynamicUpdate`, a sequential `for (;;)` loop (`L967–L976`) composes a fresh base and calls `await spentWith(section)`, dropping the last admitted non-required manifest `tag` group until `tokens <= maximum` (or returning `RequiredOverLimit`). No concurrency primitives or timers.
- **Revocation & state-tracking invariants** `[M]`:
  - `mayStand` (`L1000–L1009`) checks **all** sent versions (`sentDynamicItems(committed)`), not just the latest, so a patch cannot mask revoked earlier text.
  - `sectionStands` (`L665–L688`): For a replaced version (`newest === false`), if bounded history pruned the change (`from === -1`), it returns `true` (comment explains: "A replaced version passed this when it was replaced."). For the newest version, missing history forces rebuild.
  - Verified minor subtlety at `L603–L606` (`factState` for `commonFact`): when `fact.subjectPageId` points to a non-live/missing page ID (so `pagesById.get(second)` is `undefined`), `page = subject ?? scene` falls back to `scene` if `scene` is visible (matching `knownFacts` only for holderless facts; worth double-checking when a subject page is trashed while its `commonFact` survives, though `commonFact` lines usually reference live subjects).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: **7 commits**, +1,070 / −28 (`net30d=+1,042`, `churn30d=1,098`)
  - 90d: **7 commits**, +1,070 / −28 (`net90d=+1,042`, `churn90d=1,098`)
  - Last 100 repo commits (`100c`): 0
  - Context: **Brand-new module** created 2026-12-22 (`60fb84f8d`) with 3 small surgical fixes on 2026-12-25 (`89bfb5e51`, `73fc53b3e`, `ff93b726e`), **not** chronic churn `[M]`.
- **Top co-changed files (90d; `cochangeDistinct90d=56`)** `[M]`:
  1. `server/src/prompt/memory/structured/dynamicItems.test.ts` (6)
  2. `docs/structure/structured-memory/read.md` (4)
  3. `docs/structure/chat-pipeline.md` (4)
  4. `server/src/prompt/dynamicSection.ts` (4)
  5. `server/src/prompt/memory/structured/retrieve.ts` (3)
  6. `server/src/prompt/loreDynamicItems.ts` (3)
- **Conflict signal** `[J]`: Low ongoing conflict risk once the initial rollout settles; recent commits are focused 1-issue bug fixes.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates**: 0 `[M]`.
- **Unreferenced private top-level declarations**: 0 `[M]`.
- **All 7 value exports have active production callers** (`dynamicPlacement.ts`, `loreDynamicItems.ts`, `retrieve.ts`, `step.ts`) `[M]`.
- **Cross-file duplication spotted**: `nameKeys` (`L125–L126`) duplicates the `flattened(name).toLowerCase()` normalization in `retrieve.ts:1734–1741` (`visibleNameKeys`).
- **AST blind spot flagged**: Dossier reported `memoryDynamicRecords` as `cyc=1/cog=0`; closure-inclusive AST shows `cyc=75/cog=128` across 7 inner helpers/methods. Individual inner functions are well-scoped (max `pageState` 38L, cyc=23/cog=34) `[M]`.
- **Over-abstraction**: None — tight, readable, idiomatic TypeScript `[J]`.

### 8. Test Coverage & Regression Risks

- **Direct tests (2 files, 2,774 lines, 74 cases)** `[M]`:
  - `server/src/prompt/memory/structured/dynamicItems.test.ts` (1,812L, 50 cases)
  - `server/src/prompt/loreDynamicItems.test.ts` (962L, 24 cases)
- **Indirect integration & property tests verified via `rg`** `[M]`: `promptRunner.dynamicControlsMemory.test.ts` (123L), `promptRunner.dynamicControlsMemoryEdits.test.ts` (132L), `promptRunner.dynamicControlsMixed.test.ts` (170L), `promptRunner.dynamicSectionScenario.test.ts` (504L), `promptRunner.dynamicCases.test.ts` (299L), `promptRunner.dynamicSweep.test.ts` (65L, seeded `dynamicDevice/` harness checking `rules.ts` independently of product code).
- **Thin edge paths** `[J]`:
  - `commonFact` fallback to `scene` (`L603–L606`) if `subjectPageId` references a trashed page while the scene is visible.
  - `sectionStands` interaction when a heading has duplicate sections (`oneOfSeveral`, `L681`) combined with bounded history eviction across 3+ consecutive edits.
- **Runtime line/branch coverage not measured** (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost**: ~12,139 est. tokens (`[E]`, 48.6 KB). Low! Well under 15k tokens, reads completely in 2 slices (or targeted 1 slice per half), with an exemplary 30-line top-of-file invariant contract (`L70–L99`) `[J]`.
- **Owning guide check** (`docs/structure/structured-memory/read.md`, 35,896 B, section `Dynamic section items` `L138–L164` + `Files` `L28–L30` + `Limitations` `L365–L377`) `[M]`:
  - **Accurate**: Every single invariant in `read.md#dynamic-section-items` (`MemoryRecordState`, `sectionStands`, `revoked`/`promoted`/`budget`, `rebuildItems`, `shownMemoryTags`, `toldRelationships`, `pagesMeant`) matches actual source line-for-line, including the known limitation on unchanged-message quotations (`read.md:375–377` vs `messageSource` at `L577–L582`).
  - No staleness detected `[M]`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Keep as is`**. Splitting a brand-new, 1,042-line (~12.1k token), zero-state, zero-duplication, single-owner adapter with 74 direct tests plus a seeded property sweep would be premature line-count reduction `[J]`. Both halves share the exact `memoryKey`/`reference`/`richness` encoding; splitting them across two files creates drift risk on privacy/revocation keys without reducing cognitive load.
- **Extractable Units (Future Trigger Only — Do Not Extract Now)**:
  - None recommended right now. If future growth pushes `dynamicItems.ts` past ~1,600L or adds new record kinds, the clean seam would be `dynamicRecords.ts` (`L101–L756`: item encoding + `memoryDynamicRecords`) vs `dynamicItems.ts` (`L759–L1042`: selection, base rendering, `planMemoryDynamicUpdate`, `shownMemoryTags`), sharing `memoryKey`/`reference` in `dynamicRecords.ts`.
  - Optional minor local hygiene (no split) only when next editing `retrieve.ts`/`dynamicItems.ts`: move `PageReading` and `PlacedEvent` types into `lanes.ts` (breaking the type-only cycle with `retrieve.ts:68`), and double-check `factState` (`L603–L606`) fallback when `subjectPageId` is non-empty and not live.
- **Parts That Must NOT Be Separated (& Why)**:
  - `memoryKey`, `reference`, `sectionSources`, `sectionStands`, `pageParts`, and `memoryDynamicRecords` MUST stay coupled so producer key/source encoding and consumer revocation checks can never drift.
  - `planMemoryDynamicUpdate` (`L932–L1025`) and `shownMemoryTags` (`L1031–L1042`) share `richness` semantics and tag-atomic drop ordering.
- **Proposed File & Directory Structure**: Unchanged (`server/src/prompt/memory/structured/dynamicItems.ts`).
- **Dependencies Before vs After**: Unchanged. (If `PageReading`/`PlacedEvent` move to `lanes.ts` as part of a `retrieve.ts` refactor, `dynamicItems.ts:68` flips to `./lanes.ts`, breaking the 44-file `inAnyEdgeSCC` edge.)
- **Circular Dependency Prevention Strategy**: Keep `dynamicItems.ts` strictly free of value imports from `retrieve.ts` (Node type-stripping `.ts` rules, `import type`).
- **Preserving Existing Public APIs**: Unchanged (all 7 value exports and 5 types stay in place).
- **Phased Extraction Sequence**: None required. Monitor size/churn after the feature settles.
- **Tests to Reinforce Beforehand** (opportunistic, not blocking): Case for `commonFact` with a trashed `subjectPageId` in `dynamicItems.test.ts` verifying intended visibility.
- **Phase-by-Phase Verification Methods**: N/A (no refactor proposed). For opportunistic edits: `pnpm check:changed`, `pnpm --silent test:agent dynamicItems loreDynamicItems promptRunner.dynamic`, `pnpm --silent test:agent --changed`.
- **Anticipated Side Effects & Rollback Procedures**: N/A.
- **Tradeoffs / Drawbacks of Separation**: Splitting now would add cross-file hops for `memoryKey`/`reference`/`richness` invariants, complicate reviewing revocation fixes, and risk silent key mismatch bugs for zero current navigation gain `[J]`.
- **Expected Agent Efficiency Gains** `[E]`: 0 today (already ~12.1k est. tokens, single-read friendly). Keeping cohesive avoids unnecessary cross-file token overhead.

### 11. Scoring Breakdown

| Dimension           | Category                    |     Max |  Score | Confidence | Evidence-based Rationale                                                                                                                                                            |
| ------------------- | --------------------------- | ------: | -----: | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement |      25 |      8 | High       | 2 tightly linked halves (record projection/revocation + update planning) sharing one `memoryKey`/`reference`/`richness` contract (band 5–9).                                        |
| Necessity           | Change frequency & growth   |      20 |     12 | High       | `net30d=+1,042` (>=1,000 triggers rubric High band 12–15), though brand-new 4-day-old file with only 7 commits total `[M]`.                                                         |
| Necessity           | Function complexity         |      15 |      6 | High       | Flat AST max cyc=22/cog=33 (`pageState`), closure-inclusive `memoryDynamicRecords` is cyc=75/cog=128/nest=4 across 7 well-scoped inner helpers (bottom of Elevated band 6–9) `[M]`. |
| Necessity           | Dependencies & coupling     |      15 |      7 | High       | `fanOut=11`, `fanInProd=4`, `cochangeDistinct90d=56` (>=40, High band 6–9); no value SCC `[M]`.                                                                                     |
| Necessity           | Agent navigation cost       |      15 |      3 | High       | ~12.1k est. tokens (`[E]`, <15k Low band 0–3), clear top docstring, accurate `read.md` guide.                                                                                       |
| Necessity           | File size                   |      10 |      2 | High       | 1,042L (1,000–1,499 band = 2) `[M]`.                                                                                                                                                |
| **Necessity Total** |                             | **100** | **38** | **High**   | **Priority P4 (Verdict = `Keep as is`)**                                                                                                                                            |
| Risk                | Data consistency & loss     |      25 |      9 | High       | Ephemeral prompt projection (no DB writes), but revocation bugs can leak deleted/hidden/secret/trashed text into prompts (top of band 5–9).                                         |
| Risk                | Shared state & side effects |      20 |      1 | High       | Zero genuine module state (corrected 2 dossier false positives on `pageSources`/`originSources`), only injected tokenizer awaits (band 0–3).                                        |
| Risk                | Lack of tests               |      20 |      3 | High       | 2 direct test files (74 cases, 2,774L) + `promptRunner.dynamic*` + seeded `dynamicDevice/` sweep (band 0–3). Runtime coverage not measured.                                         |
| Risk                | Async & order dependencies  |      15 |      4 | High       | 5 async fns, 7 awaits (tokenizer counts only), simple sequential tag-drop loop (band 3–5).                                                                                          |
| Risk                | External API impact         |      10 |      4 | High       | `fanInProd=4` internal prompt pipeline callers (band 3–4).                                                                                                                          |
| Risk                | Circular dependency risk    |      10 |      2 | High       | Acyclic value graph; reverse type-only import of `retrieve.ts:68` in 44-file `inAnyEdgeSCC` (band 2–3).                                                                             |
| **Risk Total**      |                             | **100** | **23** | **High**   |                                                                                                                                                                                     |
