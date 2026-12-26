## `server/src/prompt/memory/structured/pages.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **59 / 100** | **Risk**: **29 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                          | Value                            | Tag           | Notes                                                                                                                     |
| ------------------------------- | -------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Total lines                     | 2,663                            | `[M]`         | Baseline `433a985e0`; dossier matches `wc -l` (2,664 split lines with trailing newline)                                   |
| Code / Comment / Blank lines    | 2,217 / 326 / 120 (verified)     | `[M]`         | **Dossier discrepancy**: dossier reports `2,440 / 173 / 50`; verified script counts 326 comment lines and 120 blank lines |
| Bytes / Est. tokens (`bytes/4`) | 121,046 B / ~30,262 tokens       | `[M]` / `[E]` | Dossier `estTokensChars4`                                                                                                 |
| Named fns / Callable total      | 106 / 280                        | `[M]`         | Dossier AST; 100% pure synchronous functions                                                                              |
| Max function (lines)            | `mergedPages` (271L, L2145–2415) | `[M]`         | 3 leaf fns > 100L: `mergedPages` (271L), `revertChange` (170L, L1514–1683), `planPages` (104L, L448–551); 14 fns > 50L    |
| Max cyclomatic                  | 80 (`mergedPages`, L2145)        | `[M]`         | `revertChange` cyclomatic 57; `parseMemoryPageTool` 38; avg 7.02, sum 744                                                 |
| Max cognitive / Max nesting     | 128 (`mergedPages`) / 4          | `[M]`         | `revertChange` cognitive 66; `changedSectionTexts` cognitive 44 / nesting 4                                               |
| Imports (value / type-only)     | 9 total (6 value / 3 type)       | `[M]`         | `fanOutCount`: 8 internal (5 value, 3 type) + external `node:crypto`                                                      |
| Exports (value / type-only)     | 61 / 9                           | `[M]`         | Broad pure utility + domain API surface                                                                                   |
| Fan-in prod / direct test       | 17 (16 value) / 20 test files    | `[M]`         | 23,222 direct test lines, 462 direct test cases (dossier `[M]`)                                                           |
| Module mutable bindings         | 0                                | `[M]`         | Zero mutable state                                                                                                        |
| Async functions / `await` count | 0 / 0                            | `[M]`         | Strictly synchronous & pure                                                                                               |
| Duplicate 8-line windows        | 9                                | `[M]`         | Dossier `internalDuplicates8Line` (reverted/joined section-relationship-entry triples, Section 7)                         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                  | Line range(s) | Key symbols                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Approx. lines | Tag   |
| ------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Types, error class (`MemoryRevertRefusal`), disputed-line & constants           | L84–201       | `Warning`, `AliasSeed`, `CastRow`, `PagePlan`, `HighlightRule`, `PageStamp`, `PageChanges`, `MemoryRevertRefusal`, `SCENE_SECTIONS`, `PROMPT_TAKEN_BACK`, `DISPUTED_LINE`, `holdsDisputedLine`, `disputedStanding`, `storedText`                                                                                                                                                                                                                                                            | 118           | `[M]` |
| Name matching, script-aware mentions, lore alias seeds & prompt `castSlice`     | L204–410      | `nameKey`, `pageNames`, `namesKey`, `namedPlaces`, `prepareMentionText`, `pageNamedInTexts`, `aliasSeeds`, `castRow`, `castSlice`, `boundedAliases`                                                                                                                                                                                                                                                                                                                                         | 207           | `[M]` |
| Candidate planning & held-candidate queue                                       | L412–662      | `newPage`, `newScenePage`, `planPages` (104L), `pageNameMatcher`, `samePageNames`, `pruneHeldCandidates`, `updateHeldCandidates`, `withoutFrozenTargets`                                                                                                                                                                                                                                                                                                                                    | 251           | `[M]` |
| Visibility, legacy section conversion, vector texts, warnings & history pruning | L665–970      | `shownSections`, `shownEntries`, `shownRelationships`, `standsAsSection`, `isOldSection`, `proseSections`, `currentSectionLines`, `lineLabel`, `withSectionLines`, `sectionVectorText`, `relationshipTargetLabel`, `relationshipVectorText`, `bodyHash`, `sectionWarning`, `relationshipWarning`, `newestEvidence`, `sectionSnapshot`, `historyTargetKey`, `prunePageHistory`, `relationshipSnapshot`, `entrySnapshot`, `entryVectorText`, `entryWarning`, `ruleHighlights`, `historyEntry` | 306           | `[M]` |
| Writer mutations, scene rewrite, receipt projection & embedding texts           | L973–1394     | `putPage`, `addPage`, `changeSection`, `changeRelationship`, `changeEntry`, `addLinks`, `revertEntries`, `repeatsRevertedScene`, `withScenePlaceLink`, `rewriteScene`, `receiptPages`, `changedSectionTexts`                                                                                                                                                                                                                                                                                | 422           | `[M]` |
| History revert engine                                                           | L1396–1689    | `revertGroup`, `revertedSection`, `revertedRelationship`, `revertedEntry`, `revertChange` (170L), `laterEventCount`                                                                                                                                                                                                                                                                                                                                                                         | 294           | `[M]` |
| User page tools (parse, trash, create, promote, merge, split, rename, aliases)  | L1692–2663    | `MemoryPageToolRefusal`, `parseMemoryPageTool`, `pageToolIds`, `livePage`, `remappedIds`, `remappedEvent`, `promoteHeldCandidate`, `joinedSection`, `joinedRelationship`, `joinedEntry`, `mergedPages` (271L), `splitPages`, `renamedPage`, `aliasedPage`, `applyPageTool`                                                                                                                                                                                                                  | 972           | `[M]` |

Although 100% pure, the file packs **6 distinct sub-domains** (with user page tools alone at 972L — 36% of the file) split across `pages.md`, `writer.md`, and `page-updates.md` `[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal call flow** `[M]`: Clean downward layering with **minimal cross-cluster coupling**!
  - `mergedPages` (L2145) pulls from `withSectionLines`, `sectionSnapshot`, `MemoryPageToolRefusal`, `livePage`, `remappedIds`, `remappedEvent`, `joined*`, `checkMergeLimit`.
  - `revertChange` (L1514) pulls from `withSectionLines`, `sectionSnapshot`, `relationshipSnapshot`, `entrySnapshot`, `historyTargetKey`, `prunePageHistory`, `withScenePlaceLink`, `revertGroup`, `reverted*`.
  - `changeSection`/`changeRelationship`/`changeEntry` share `ruleHighlights`, `newestEvidence`, `prunePageHistory`, `putPage`, `holdsDisputedLine`.
  - `planPages` and `updateHeldCandidates` share `pageNameMatcher`, `boundedAliases`, `trashed` (`trashed` is a 1-line helper at L1804!).
- **Fan-out (8 internal)** `[M]`:
  - Value: `facts.ts:1` (`remapFactsOnMerge`), `shared/cbs/comments.ts`, `shared/chatCheckpoints.ts`, `shared/structuredMemory.ts`, `shared/valueKinds.ts`.
  - Type-only: `server/src/data/memoryStore.ts:44` (`MemoryChanges`), `edits.ts:45` (`EditStamp`), `shared/database.ts`.
- **Fan-in prod (17; 16 value)** `[M]`: `analysis`, `card`, `chapters`, `compact`, `compactPreview`, `dynamicItems`, `edits`, `facts` (type-only), `inherit`, `patches`, `prompts`, `rebuild`, `reconcile`, `retrieve`, `step`, `writer`, and `routes/structuredMemory.ts`.
- **Cycles / SCCs** `[M]`: **`inValueStaticSCC: []`, `inValueAllSCC: []`**. Appears in a **3-file type-only SCC**: `[edits.ts, facts.ts, pages.ts]` (`pages.ts:1` value-imports `facts.ts` while `facts.ts:17` type-imports `Warning` from `pages.ts`; `edits.ts:37` value-imports 6 helpers from `pages.ts` while `pages.ts:45` type-imports `EditStamp` from `edits.ts`). Safe under Node type stripping.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **100% pure & stateless** `[M]`: Zero module mutable bindings, zero async, zero I/O, zero `console.*`, zero DOM/storage.
- **Dossier side-effect false positive verified** `[M]`: Dossier reports `fsCalls: 14`; actual scan found **only the English word `rename`** in comments/tool names (L1707, L1751, L2419, L2503, L2507, L2629) — **0 real `fs` calls**.
- **Determinism**: Uses caller-injected `stamp.at` / `stamp.newId` / `EditStamp.now`. Callers mutate nothing through `pages.ts`; returned objects clone/spread arrays and use `structuredClone(kept)` only on fresh legacy-line entries (L768).
- **Ownership**: Owns pure invariants over `MemoryPage` content/history/name matching; `routes/structuredMemory.ts` and `writer.ts` own persistence, revision fencing, and `flagUnsupportedSections`.

### 5. Async Processing, Execution Order & Data Consistency

- **Strictly synchronous** (`asyncFnCount: 0`, `awaitCount: 0`) `[M]`.
- **Key data-consistency & ordering invariants** `[M]`:
  - `planPages` (L448–551): runs strong creates (`confidence >= createConfidence`) **before** `heldAutoPromote >= 2` promotion, and refuses scene pages (`sceneOwned`).
  - `changeSection` / `changeRelationship` / `changeEntry` (L1010–1224): identical text/links preserve `userCorrected` and `disputed`; a differing write clears `userCorrected` and forces highlight; `compact` / identical / `disputed` join append evidence via `newestEvidence` instead of resetting it.
  - `prunePageHistory` (L852–906): protects `minPerTarget` recent entries AND the newest `merge`/`split` blocker per target key so old entries cannot revert over a reshape, and preserves `afterText` diffs across pruned gaps.
  - `revertChange` (L1514–1683): pairs a `compact` entry with its immediate preceding non-compact entry of the same `eventId` (`revertGroup`), enforces newest-first (`superseded`), preserves live `locked`/`pinned`/`suppressed` controls while restoring snapshot text/marks.
  - `mergedPages` (L2145–2415): checks locked legacy slots first, converts legacy sections/relationships before merging, leaves source's history on the trashed source (branch-cut safety!), remaps live references in events/threads/facts/other live pages/scene `placePageId` + `placePageIdBefore`, and enforces per-page limits (`checkMergeLimit`) and `sectionBodyChars`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Churn** `[M]` (dossier `git`, last commit `a63b3e469` on `2026-12-25T05:52:56+09:00`):
  - 30d: **37 commits**, +1,847 / -569 (**net +1,278**, churn 2,416).
  - 90d: **56 commits**, +3,300 / -637 (**net +2,663**, churn 3,937).
- **Co-changed files (218 distinct in 90d)** `[M]`:
  - `shared/structuredMemory.ts` (28), `server/src/prompt/memory/structured/pages.test.ts` (25), `docs/structure/structured-memory/records.md` (20), `docs/structure/structured-memory/writer.md` (18), `prompts.ts` (18), `src/ts/process/structuredMemory.svelte.ts` (18), `src/lang/en.ts` (17), `patches.ts` (17), `writer.ts` (17), `pages.md` (16), `read.md` (15), `retrieve.ts` (14).
- **Conflict pattern** `[J]`: Active churn (`net30d +1,278L`) is heavily driven by adding structured `relationships` and `entries` alongside legacy prose `sections`, forcing parallel edits across `change*`, `revert*`, `joined*`, `mergedPages`, and `splitPages`.

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified 9 repeated 8-line windows (dossier)** `[M]`:
  - `revertedSection` / `revertedRelationship` / `revertedEntry` (L1414–1498; windows L1428, L1453, L1491 & L1450, L1488) share identical mark/provenance/live-control restoration logic.
  - `revertChange` (L1590, L1633) duplicates the `kind: "revert"` history entry construction and `page.history.map(... revertedBy: "user")` across its 3 branches (`entryId`, `relationshipId`, prose `heading`).
  - `joinedRelationship` / `joinedEntry` (L2017–2086; windows L2040, L2078) share identical `targetProtected`/`sourceProtected`/`protectedSide`/`older`/`newer`/`marks`/`userCorrected`/`disputed` joining logic.
- **Unreferenced private top-level declarations**: None (`[]`) `[M]`.
- **Re-export detail**: `patches.ts:98` re-exports `currentSectionLines` (defined here at L702), and `dynamicItems.ts:67` / `retrieve.ts:80` import it via `patches.ts` (`page-updates.md:15` names `patches.ts` as owning it — minor doc nuance, not broken).
- **Tiny helper ordering quirk**: `trashed` is defined at L1804 inside page tools even though `pruneHeldCandidates` (L576) and `updateHeldCandidates` (L598) call it 1,200 lines earlier (works via function hoisting/TDZ-free const because called at runtime, awkward for readers and splitting!).

### 8. Test Coverage & Regression Risks

- **Direct tests** `[M]`: **20 direct test files** (`23,222` lines, `462` cases per dossier), anchored by:
  - `server/src/prompt/memory/structured/pages.test.ts` (1,900L, 47 `it`/`test` / dossier 51 cases), `rebuild.test.ts` (2,080L, 41/43), `dynamicItems.test.ts` (1,812L, 50), `entries.test.ts` (1,077L, 13/16), `pageSchemas.test.ts` (567L, 5), `card.test.ts` (1,229L, 27), `patches.test.ts` (1,111L, 24), `patches.relationships.test.ts` (730L, 10), `inherit.test.ts` (1,018L, 19/21), `structuredMemoryRoutes.pages.test.ts` (1,368L, 26/28), `structuredMemoryRoutes.lifecycle.test.ts` (1,388L, 26/30), plus `e2e/structuredMemoryUi.spec.ts`.
- **Untested / subtle risk areas** `[J]`:
  - `mergedPages` (cyclomatic 80!) handles 3 content representations × legacy conversion × locked-slot refusal × ID collision on restored sources × self-loop cleanup × history `targetPageId`/`placePageIdBefore` rewriting — any refactor of `mergedPages` into sub-helpers needs careful verification of edge-case combinations (especially `mergedPages` L2240–2390).
  - **Runtime line/branch coverage not measured** (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost** `[E]`/`[J]`: ~30,262 est. tokens (`bytes/4`), 2,663L. Clean top-to-bottom section flow and zero side effects keep comprehension decent, though `mergedPages` (271L, cognitive 128) and `revertChange` (170L, cognitive 66) force full-function reads when adding a new slot or mark.
- **Owning docs checked via `node util/docsRead.mjs`** `[M]`: `docs/structure/structured-memory/pages.md` (whole, 19,160B), `page-updates.md` (`Files`, `Invariants`), `writer.md`, `records.md`.
- **Accuracy findings** `[M]`:
  - `pages.md` accurately documents `parseMemoryPageTool`, `pageToolIds`, `applyPageTool`, `reshaped`, `namedByUser`, `remappedEvent`, `remapFactsOnMerge`, and merge/split history limitations.
  - Minor nuance: `page-updates.md:15` attributes `currentSectionLines` to `patches.ts`, which only re-exports it from `pages.ts:702`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` (`P3`). Pure, well-tested, zero value cycles — no urgency or redesign needed! Incrementally split out the 972L user page-tools block (`pageTools.ts`) and 294L revert engine (`pageRevert.ts`) as flat sibling `.ts` files matching `server/src/prompt/memory/structured/` conventions, and decompose `mergedPages` (271L, cyclomatic 80) into focused phase helpers (sections, relationships, entries, cross-page reference remapping) `[J]`.
- **Extractable Units (Functions, Types, Responsibilities)**:
  1. `server/src/prompt/memory/structured/pageTools.ts` (~750L -> cleaner ~550L once `joined*` shares mark-merge helper): `MemoryPageToolRefusal`, `parseMemoryPageTool`, `pageToolIds`, `PageToolRecords`, `PageToolResult`, `livePage`, `remappedIds`, `remapMembers`, `remappedEvent`, `toolEntry`, `userCreatedPage`, `promoteHeldCandidate`, `withAliases`, `joinedSection`, `joinedRelationship`, `joinedEntry`, `relationshipToolEntry`, `entryToolEntry`, `remappedRelationship`, `checkMergeLimit`, `mergedPages` (split into `mergeSections`, `mergeRelationships`, `mergeEntries`, `remapOtherLivePages`), `splitPages`, `renamedPage`, `aliasedPage`, `applyPageTool`.
  2. `server/src/prompt/memory/structured/pageRevert.ts` (~250L): `MemoryRevertRefusal`, `revertGroup`, `revertedSection`, `revertedRelationship`, `revertedEntry`, `revertChange` (split into `revertEntry`, `revertRelationship`, `revertSection`), `laterEventCount`.
  3. _(Optional, later)_ `server/src/prompt/memory/structured/pageNames.ts` (~220L): `nameKey`, `pageNames`, `namesKey`, `namedPlaces`, `prepareMentionText`, `pageNamedInTexts`, `aliasSeeds`, `castRow`, `castSlice`, `boundedAliases`, `pageNameMatcher`, `samePageNames`.
  4. **Keep** `pages.ts` (~1,100–1,400L) owning page schemas/visibility/snapshots/`prunePageHistory`, `planPages`, `updateHeldCandidates`, writer mutations (`change*`, `rewriteScene`, `receiptPages`, `changedSectionTexts`), plus re-exports for compatibility.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `changeSection` / `changeRelationship` / `changeEntry` together with `ruleHighlights` / `newestEvidence` / `prunePageHistory` so writer highlighting and history protection stay unified.
  - Keep `mergedPages` returning ONE declarative `PageToolResult` change set (all page/event/thread/fact remaps commit atomically via `store.memory.write`).
  - Keep `trashed` defined in a shared lower module (`pages.ts` or leaf) instead of buried in `pageTools.ts`.
- **Proposed File & Directory Structure** (matches flat `server/src/prompt/memory/structured/*.ts` convention):
  ```text
  server/src/prompt/memory/structured/
    pages.ts          # core visibility, snapshots, history prune, planning, writer mutations + facade re-exports
    pageRevert.ts     # MemoryRevertRefusal, revertGroup, reverted*, revertChange, laterEventCount
    pageTools.ts      # MemoryPageToolRefusal, parseMemoryPageTool, remappedEvent, mergedPages (decomposed), split/rename/aliases, applyPageTool
  ```
- **Dependencies Before vs After**:
  - Before: `pages.ts` (2,663L) <-> `edits.ts` (type) & `facts.ts` (type).
  - After: `pageTools.ts` -> `{pages.ts, facts.ts}`; `pageRevert.ts` -> `pages.ts`. Still **zero value cycles**! (And moving `Warning` / `EditStamp` or typing `EditStamp` locally inside `pageRevert.ts`/`pageTools.ts` can break the 3-file type-only SCC too.)
- **Circular Dependency Prevention Strategy**: Strict downward imports (`pageTools.ts` & `pageRevert.ts` -> `pages.ts`; `pages.ts` re-exports from them only? **Warning**: re-exporting `pageTools.ts` from `pages.ts` while `pageTools.ts` imports `pages.ts` creates a static value cycle! Instead, either update the 2–3 callers (`routes/structuredMemory.ts`, `pages.test.ts`, etc.) to import from `pageTools.ts` / `pageRevert.ts` directly, OR move shared lower helpers into `pageCore.ts` so `pages.ts` facade sits strictly on top with zero cycle!). Follow `server/tsconfig.json` Node type-stripping `.ts` rules.
- **Preserving Existing Public APIs**: To avoid a re-export value cycle while preserving `pages.ts` exports, either (a) introduce `pageCore.ts` and have `pages.ts` re-export everything cleanly, or (b) update the small set of callers importing `applyPageTool`/`revertChange` (verify with `rg`).
- **Phased Extraction Sequence** (opportunistic, during future page-tool / revert edits):
  1. First factor small internal helpers inside `mergedPages` and `joined*`/`reverted*` to remove the 9 duplicate windows (zero file moves).
  2. Extract `pageRevert.ts` (updating callers or routing via `pageCore.ts`).
  3. Extract `pageTools.ts` (moving `trashed` into `pages.ts` core first).
- **Tests to Reinforce Beforehand**: Existing 462 direct cases are strong; add targeted cases only for any newly factored `mergedPages` helper boundary (e.g., locked legacy slot + restored source relationship ID collision).
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`
  - `pnpm --silent test:agent structured/pages.test.ts structured/entries.test.ts structured/pageSchemas.test.ts structured/rebuild.test.ts structured/inherit.test.ts structuredMemoryRoutes.pages structuredMemoryRoutes.lifecycle`
  - `pnpm --silent test:agent --changed`
  - `pnpm check:tests`, `pnpm check:docs` when paths/guides change.
- **Anticipated Side Effects & Rollback Procedures**:
  - Low risk (pure synchronous code, zero I/O, strong test suite). Main watch-out: introducing a static value cycle via barrel re-exports (prevented by strategy above). Rollback: revert PR.
- **Tradeoffs / Drawbacks of Separation**:
  - Slightly more sibling files in `structured/` (already 28+ `.ts` files), and updating callers of `applyPageTool`/`revertChange` if avoiding a `pageCore.ts` split.
- **Expected Agent Efficiency Gains** `[E]`:
  - Editing page-tool or revert logic loads ~6k–10k tokens instead of ~30k tokens (**~65–80% reduction** `[E]`).

### 11. Scoring Breakdown

| Dimension     | Category                    | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                    |
| ------------- | --------------------------- | ------- | ------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity     | Responsibility entanglement | 25      | 17     | High       | 6 distinct pure sub-concerns (names/cast, planning/held, visibility/snapshots/history prune, writer mutations, revert engine, user page tools) `[M]`/`[J]`. |
| Necessity     | Change frequency & growth   | 20      | 13     | High       | 56 commits/90d, 37 commits/30d, net +1,278L/30d (`>= 1000`) `[M]`.                                                                                          |
| Necessity     | Function complexity         | 15      | 10     | High       | `mergedPages` 271L (cyclomatic 80, cognitive 128), `revertChange` 170L (57, 66), `planPages` 104L (27, 39) `[M]`.                                           |
| Necessity     | Dependencies & coupling     | 15      | 7      | High       | `fanOut: 8`, `fanInProd: 17` (16 value), `cochangeDistinct90d: 218`, zero value SCC `[M]`.                                                                  |
| Necessity     | Agent navigation cost       | 15      | 7      | High       | ~30,262 est. tokens `[E]`, 2,663L, pure clean flow offset by dense `mergedPages`/`revertChange` `[M]`/`[J]`.                                                |
| Necessity     | File size                   | 10      | 5      | High       | 2,663 lines (`2,500–2,999` band) `[M]`.                                                                                                                     |
| **Necessity** | **Total**                   | **100** | **59** | **High**   | **P3 band (`38–64`, low risk)**                                                                                                                             |
| Risk          | Data consistency & loss     | 25      | 16     | High       | Pure transforms, but output directly replaces persisted pages, history blockers, and cross-record references on merge/split/revert `[M]`.                   |
| Risk          | Shared state & side effects | 20      | 1      | High       | 100% pure, 0 module mutables, 0 fs/DOM/console (dossier `fsCalls: 14` = word `"rename"`) `[M]`.                                                             |
| Risk          | Lack of tests               | 20      | 3      | Medium     | 20 direct test files (23,222L, 462 cases) + UI E2E; runtime coverage unmeasured `[M]`.                                                                      |
| Risk          | Async & order dependencies  | 15      | 1      | High       | 0 async/await; pure synchronous intra-fn ordering only `[M]`.                                                                                               |
| Risk          | Impact on external APIs     | 10      | 6      | High       | `fanInProd: 17`, 61 exports; internal server layer enforcing `/page-tools` & persisted history shape `[M]`.                                                 |
| Risk          | Circular dependency risk    | 10      | 2      | High       | Zero value cycles; 3-file type-only SCC (`edits.ts`, `facts.ts`, `pages.ts`) `[M]`.                                                                         |
| **Risk**      | **Total**                   | **100** | **29** | **High**   | **Very safe opportunistic refactoring**                                                                                                                     |
