## `server/src/prompt/memory/structured/placement.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **56 / 100** | **Risk**: **27 / 100**
- **Overall Confidence**: `High`

Baseline commit: `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` (2026-12-26T18:09:56+09:00).

### 1. Quantitative Profile

| Metric                                                                                   | Value                                                      | Source                       |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------- |
| Total lines                                                                              | 1,646                                                      | `[M]` dossier / `wc -l`      |
| Code / Comment / Blank lines                                                             | 1,610 / 26 / 10                                            | `[M]` dossier                |
| Bytes / Est. tokens (`bytes/4`)                                                          | 71,615 B / ~17,904 tokens                                  | `[M]` `wc -c`, `[E]` dossier |
| Callables (all) / Named functions                                                        | 108 / 25                                                   | `[M]` dossier                |
| Max function (lines)                                                                     | `buildPlacedMemoryCard` — **1,030L** (`L617–L1646`)        | `[M]` dossier                |
| Function size avg / p90 / >50L / >100L / >200L                                           | 74.3L / 110L / 6 / 3 / 1                                   | `[M]` dossier                |
| Max cyclomatic (flat AST)                                                                | **189** — `buildPlacedMemoryCard` (`L617`)                 | `[M]` dossier                |
| Max cognitive (flat AST)                                                                 | **394** — `buildPlacedMemoryCard` (`L617`)                 | `[M]` dossier                |
| Sum / Avg cyclomatic                                                                     | 388 / 15.52                                                | `[M]` dossier                |
| Max nesting                                                                              | **9** (`buildPlacedMemoryCard` / `tryFastReuse`)           | `[M]` dossier + source       |
| Closure-inclusive AST: `buildPlacedMemoryCard` (`L617–L1646`, 1,030L)                    | **cyc=299 / cog=729 / nest=9 / awaits=13**                 | `[M]` TS AST script          |
| Closure-inclusive AST: `validateLongTermItems` (`L800–L909`, 110L, hidden in `if` block) | cyc=29 / cog=52 / nest=4 / awaits=0                        | `[M]` TS AST script          |
| Closure-inclusive AST: `tryFastReuse` (`L1164–L1363`, 200L)                              | cyc=50 / cog=128 / nest=8 / awaits=2 (flat: cyc=24/cog=84) | `[M]` TS AST script          |
| Closure-inclusive AST: `hasPromotedStagedItem` (`L1525–L1539`, 15L)                      | cyc=5 / cog=10 / nest=3 / awaits=0                         | `[M]` TS AST script          |
| Imports (value / type)                                                                   | 5 (4 / 1)                                                  | `[M]` dossier                |
| Exports (value / type)                                                                   | 2 / 4                                                      | `[M]` dossier                |
| Fan-in (prod / test)                                                                     | 2 (1 val, 1 type) / 4                                      | `[M]` dossier                |
| Module mutable bindings                                                                  | 0                                                          | `[M]` dossier                |
| Async functions / `await` expressions                                                    | 3 / 13                                                     | `[M]` dossier                |
| Repeated 8-line windows                                                                  | 7 (3 sample groups)                                        | `[M]` dossier                |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                  | Line Range(s) | Key Symbols                                                                                                                                                                                    | Approx. Lines | Tag   |
| --------------------------------------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Public types & small key/tier/slot helpers                                                                      | `L66–L143`    | `MemoryCoalesceReason`, `PlacementOptions`, `PlacementRebuildDetail`, `PlacedMemoryCard`, `isPrefixTier`, `hasPrefixContent`, `itemPlacementKey`, `fragmentSlotKey`, `filterSlotsForFragments` | 78            | `[M]` |
| Manifest fragment re-merging & lane order stabilization                                                         | `L149–L293`   | `toManifestWithFragments`, `stabilizeLaneOrders`, `extractLaneOrders`                                                                                                                          | 145           | `[M]` |
| Prefix extraction, snapshot builder, rebuild diff & flow boundary                                               | `L295–L502`   | `requiredLongTermKeys`, `extractPrefixItems`, `buildPlacementSnapshot`, `computeRebuildDetail`, `computePrefixFlowBoundary`                                                                    | 208           | `[M]` |
| Dynamic core demand estimate & overflow prefix flow trimming                                                    | `L505–L611`   | `computeNeededDynamicCore`, `trimOverflowPrefixFlow`                                                                                                                                           | 107           | `[M]` |
| **`buildPlacedMemoryCard` — Phase A: non-split card assembly & trim**                                           | `L617–L715`   | `buildPlacedMemoryCard` (delegation if disabled + `!useDynamicSlot` loop)                                                                                                                      | 99            | `[M]` |
| **`buildPlacedMemoryCard` — Phase B: candidate indexing, retained fragment counting & long-term validation**    | `L717–L946`   | `registerCandidate`, `countedRetained`, `validateLongTermItems` (`L800–L909`)                                                                                                                  | 230           | `[M]` |
| **`buildPlacedMemoryCard` — Phase C: flow boundary drift check & staged candidate detection**                   | `L948–L1163`  | `flowBoundary`, `isNewlySettledPrefixFlow`, staging thresholds, `coalescedFromPreceding`                                                                                                       | 216           | `[M]` |
| **`buildPlacedMemoryCard` — Phase D: fast-path prefix reuse**                                                   | `L1164–L1372` | `tryFastReuse` (`L1164–L1363`, 200L)                                                                                                                                                           | 209           | `[M]` |
| **`buildPlacedMemoryCard` — Phase E: batch compaction, overflow reselection, coalescing fallback & empty card** | `L1374–L1646` | `rebuildReason`, `compactSpending`, `trimOverflowPrefixFlow` call, `hasPromotedStagedItem`, pop-to-fit loop, `intervening_prefix_changed` fallback                                             | 273           | `[M]` |

The file owns one `docs/structure/` area (`structured-memory/read`), yet `buildPlacedMemoryCard` packs 5 distinct sequential/nested phases into one 1,030-line function with nesting depth 9 `[M]`/`[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal call structure** `[M]`: All 12 top-level helpers (`byCodePoint`, `isPrefixTier`, `fragmentSlotKey`, `toManifestWithFragments`, `stabilizeLaneOrders`, `extractLaneOrders`, `requiredLongTermKeys`, `buildPlacementSnapshot`, `computeRebuildDetail`, `computePrefixFlowBoundary`, `computeNeededDynamicCore`, `trimOverflowPrefixFlow`) exist solely to serve `buildPlacedMemoryCard`, plus `stabilizeLaneOrders` is exported. Inside `buildPlacedMemoryCard`, `validateLongTermItems`, `isNewlySettledPrefixFlow`, `tryFastReuse`, and `hasPromotedStagedItem` capture ~20 local variables via closure (`spending`, `reserved`, `pinnedLongTermOptional`, `countedRetained`, `committedFlowIds`, `stagedFlowFullIds`, `matchedLongTermKeys`, etc.) `[M]`.
- **Fan-out (5 imports: 4 value, 1 type)** `[M]`: `server/src/prompt/memory/host.ts` (type), `card.ts`, `lanes.ts`, `placementState.ts`, `shared/structuredMemory.ts`.
- **Fan-in prod (2 importers)** `[M]`:
  - `server/src/prompt/memory/structured/step.ts` (value: `buildPlacedMemoryCard`, types: `MemoryCoalesceReason`, `PlacedMemoryCard`, `PlacementOptions`)
  - `server/src/prompt/assemble.ts` (type-only: `PlacementOptions` at `L140`)
- **SCC membership** `[M]`: `inValueStaticSCC: []`, `inValueAllSCC: []`. Listed in the 44-file `inAnyEdgeSCC` only via upstream type-edge reachability (zero runtime cycle; `placement.ts` itself imports strictly lower-level modules `card.ts`, `lanes.ts`, `placementState.ts`, `shared/structuredMemory.ts`, `host.ts`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable state**: 0 (`moduleState: []`) `[M]`.
- **Side effects**: Pure except for async `MemoryTokenizer` invocations (`countCardLanes`, `checkRequiredLane`, `cardFrameTokens`, `cardLineTokens`, `cardPartsTokens`) and `Date.now()` default for `now` (`L625`) `[M]`.
- **Local mutations**: `trimOverflowPrefixFlow` (`L562–L611`) mutates the passed-in `admitted`, `excluded`, and `spend` arrays in place; `buildPlacedMemoryCard` mutates local `included`, `excluded`, `spend` via `included.pop()!` (`L688`, `L1354`, `L1596`). No caller inputs are mutated `[M]`.
- **Security / persistence / reactivity**: None. All returned `PlacementSnapshot` metadata is ephemeral and stored by `runner.ts` in the process-local placement store (`placementState.ts`).

### 5. Async Processing, Execution Order & Data Consistency

- **Linear tokenizer awaits (`awaitCount=13`)** `[M]`: No locks, queues, timers, or cancellation checks inside this module (caller `step.ts`/`runner.ts` owns fences and commit timing).
- **Critical ordering & consistency invariants** `[M]`:
  1. `requiredLongTermKeys` (`L308–L326`) filters only `longTerm` required items/fragments so non-`longTerm` required shifts (`scene`, `midTerm`-only `always` pages) never invalidate pinned `longTerm` ranks.
  2. `seenPrefixFlowIds` boundary validation (`L966–L1044`) compares `flowBoundary.orderById` against `previous.maxSeenPrefixFlowId` and `previous.seenPrefixFlowIds` to distinguish budget-skipped candidates from newly inserted/unsuppressed events.
  3. On batch compaction, `trimOverflowPrefixFlow` (`L1455`) drops oldest optional prefix `flow` items (protecting items depended on by admitted `evidence` via `requires`), then **re-runs `spendLanes`** (`L1486–L1490`) so retrieved `events` previously deduplicated against `fullFlow` get re-evaluated.
  4. **Double-pass coalescing rollback** (`L1563–L1572`, `L1601–L1606`): When `coalescedFromPreceding && coalesceMode === "intervening_prefix_changed"`, `buildPlacedMemoryCard` runs the full rebuild first and then calls `tryFastReuse(previous)` if `!hasPromotedStagedItem(placement.prefixItems)` (or if the rebuild hits the empty card!).
  5. **Subtle asymmetry verified in source** `[M]`: `tryFastReuse` refuses to pop `reserved`/pinned items (`L1344–L1352`), falling through to rebuild. Both the non-split loop (`L688–L691`) and the rebuild loop (`L1596–L1599`) pop `included.pop()!` all the way down to `0` (potentially popping `reserved` items if framing pushes `whole > maximum` despite `checkRequiredLane`).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: **15 commits**, +2,152 / −506 (`net30d=+1,646`, `churn30d=2,658`)
  - 90d: **15 commits**, +2,152 / −506 (`net90d=+1,646`, `churn90d=2,658`) — file was added within the last 30 days.
  - Last 100 repo commits (`100c`): 0
  - Last commit: `60fb84f8d` (2026-12-22T19:06:39+09:00) — `feat(prompt): plan record-level structured memory updates for dynamic sections`
- **Top co-changed files (90d; `cochangeDistinct90d=62`)** `[M]`:
  1. `server/src/prompt/memory/structured/placementState.ts` (10)
  2. `server/src/prompt/memory/structured/step.ts` (9)
  3. `server/src/prompt/assemble.ts` (9)
  4. `server/src/prompt/memory/structured/placement.test.ts` (8)
  5. `docs/structure/structured-memory/read.md` (6)
  6. `server/src/prompt/memory/structured/card.ts` (6)
- **Conflict signal** `[J]`: High net growth (+1,646L in 15 commits over ~1 week). Every change to cache coordination, character tier splitting, or prefix reuse edits `buildPlacedMemoryCard` directly, overlapping with `step.ts`, `assemble.ts`, and `placementState.ts`.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates (7 windows, verified in source)** `[M]`:
  - `L678` vs `L704` (non-split return card + empty `placement` object literal repeating 8 identical fields).
  - `L1191–L1199` vs `L1202–L1210` (inside `tryFastReuse`: identical `.filter(...).map(stageForReuse)` pipeline repeated verbatim for `lane.flow.full` and `lane.items`, and again at `L1213–L1221` for non-timeline `flow`!).
  - `L1316` / `L1572` (similar card return shape).
- **Unreferenced private top-level declarations**: 0 (`[]`) `[M]`.
- **Minor dead alias / duplication**: `const hadLongTerm = hasPreviousLongTerm;` (`L1514`) is a redundant local alias; `spend.find((row) => row.lane === lane)!.spent -= tokens` repeats at `L690`, `L1358`, and `L1598` with a non-null assertion `[M]`.
- **Note on AST blind spot**: The dossier's `innerFactoryDecls` caught `registerCandidate`, `isNewlySettledPrefixFlow`, `tryFastReuse`, and `hasPromotedStagedItem`, **but missed `validateLongTermItems` (`L800–L909`, 110L)** because it is declared inside an `if` block. Closure-inclusive measurement exposed cyc=299 / cog=729 (vs flat cyc=189 / cog=394) `[M]`.

### 8. Test Coverage & Regression Risks

- **Direct tests (4 files, 7,205 lines, 96 cases)** `[M]`:
  - `server/src/prompt/memory/structured/placement.test.ts` (2,497L, 29 cases)
  - `server/src/prompt/memory/structured/characterSlots.test.ts` (1,683L, 19 cases)
  - `server/src/tests/assemble.structuredMemory.test.ts` (1,646L, 32 cases, type-only import of `PlacementOptions`)
  - `server/src/prompt/memory/structured/coalesce.test.ts` (1,379L, 16 cases)
- **Indirect tests verified via `rg`** `[M]`: `assemble.structuredMemory.tiers.test.ts` (2,085L), `assemble.structuredMemory.midTermPlacement.test.ts` (810L), `tierPlacement.test.ts` (1,087L), `determinism.test.ts` (1,306L).
- **Thin / subtle untested combinations** `[J]`:
  - `intervening_prefix_changed` double-pass fallback when compaction produces the empty card (`L1601–L1606`).
  - Non-split (`L688–L691`) and rebuild (`L1596–L1599`) loops popping `reserved` items when card framing alone exceeds `maximum` after `checkRequiredLane`.
  - Direct unit tests for `validateLongTermItems` edge cases (currently exercised only end-to-end through `buildPlacedMemoryCard`).
- **Runtime line/branch coverage not measured** (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost**: ~17,904 est. tokens (`[E]`, 71.6 KB). Token size is moderate, **but structural navigability is poor**: `buildPlacedMemoryCard` spans 1,030 continuous lines (`L617–L1646`) at nesting depth 9 with ~20 closure-captured variables shared across `validateLongTermItems`, `tryFastReuse`, staging counts, and compaction. Targeted line reads easily miss invariants (such as the post-rebuild fallback into `tryFastReuse` at `L1565` and `L1601` or `validateLongTermItems` requiring `pagesLaneOpen` at `L812`) `[J]`.
- **Owning guide check** (`docs/structure/structured-memory/read.md`, 35,896 B, and cross-checked `docs/structure/dynamic-prompt.md`, 15,294 B) `[M]`:
  - **Accurate**: `read.md:24–27` (`Files`), `read.md:94–106` (`trimOverflowPrefixFlow`, `maxSeenPrefixFlowId`, `seenPrefixFlowIds`), `read.md:108–136` (`Prefix reuse and rebuilds`, `coalescePendingLongTerm`, `intervening_prefix_changed`, `characterLongTerm` metadata), and `dynamic-prompt.md#invariants` match source behavior faithfully.
  - **Minor gap**: `read.md` does not explicitly document the `intervening_prefix_changed` rebuild-then-`tryFastReuse` rollback when no staged item promotes (`placement.ts:1563–1572`, `L1601–L1606`), nor the `pop()` difference between fast reuse and rebuild (`L1344` vs `L1596`).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Partial extraction`** (highest-leverage complexity fix in this 5-file batch). Splitting `buildPlacedMemoryCard`'s 1,030-line closure into 2 cohesive pure phase modules makes every invariant readable and independently unit-testable without adding alien abstractions `[J]`.
- **Extractable Units**:
  1. `server/src/prompt/memory/structured/placementVerify.ts` (~430L): Move candidate indexing (`registerCandidate`), retained fragment counting (`countedRetained`), `requiredLongTermKeys`, `computePrefixFlowBoundary`, `validateLongTermItems` (`L800–L909`), flow-boundary drift checking (`L952–L1044`), and staged `longTerm` candidate detection (`L1046–L1140`) returning a clean typed `VerifiedPrefixState` struct.
  2. `server/src/prompt/memory/structured/placementReuse.ts` (~250L): Move `computeNeededDynamicCore` (`L505–L551`), `tryFastReuse` (`L1164–L1363`, deduplicating the 3x timeline `.filter().map(stageForReuse)` loop into a tiny local helper), and a shared `trimCardToBudget` helper reused by non-split, fast-reuse, and rebuild loops? (Keep `stopAtCount` parameter so fast reuse preserves `pinnedCount` + `stagedFlowFullIds` guard verbatim!)
  3. Keep `placement.ts` (~650L): Public types, `stabilizeLaneOrders`, `toManifestWithFragments`, `buildPlacementSnapshot`, `computeRebuildDetail`, `trimOverflowPrefixFlow`, non-split branch, batch compaction/reselection, and the thin `buildPlacedMemoryCard` orchestrator.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `trimOverflowPrefixFlow` adjacent to the rebuild `spendLanes` reselection in `placement.ts` (`L1455–L1506`): evidence `requires` protection and post-trim event deduplication re-evaluation form a single invariant.
  - Keep `toManifestWithFragments` and `filterSlotsForFragments` together with `buildPlacedMemoryCard` / `placement.ts`: manifest fragment re-merging must match exact `slots` filtering across both fast reuse and rebuild.
  - Keep `placement.ts` and `placementState.ts` cleanly separated (process-local store stays in `placementState.ts`, pure logic stays in `placement.ts` family).
- **Proposed File & Directory Structure**:
  ```
  server/src/prompt/memory/structured/
    placement.ts           (~650L orchestrator + compaction + snapshot + stabilizeLaneOrders)
    placementState.ts      (existing store/types/policy)
    placementVerify.ts     (~430L candidate indexing, long-term & boundary validation, staging)
    placementReuse.ts      (~250L fast-path reuse + needed-core estimate)
  ```
- **Dependencies Before vs After**:
  - Before: `step.ts` -> `placement.ts` -> (`card.ts`, `lanes.ts`, `placementState.ts`, `shared/structuredMemory.ts`).
  - After: `step.ts` -> `placement.ts` -> (`placementVerify.ts`, `placementReuse.ts`, `card.ts`, `lanes.ts`, `placementState.ts`, `shared/structuredMemory.ts`). Strictly acyclic DAG.
- **Circular Dependency Prevention Strategy**: Put shared tiny helpers (`isPrefixTier`, `fragmentSlotKey`, `itemPlacementKey`, `byCodePoint`) either in `placementState.ts` (already imported) or a private `placementVerify.ts` imported one-way by `placementReuse.ts` and `placement.ts`. Use explicit `.ts` extensions, `import type`, and erasable TS for Node type stripping (T1/T2).
- **Preserving Existing Public APIs**: Zero changes to `placement.ts` exports (`MemoryCoalesceReason`, `PlacementOptions`, `PlacementRebuildDetail`, `PlacedMemoryCard`, `stabilizeLaneOrders`, `buildPlacedMemoryCard`). `step.ts` and `assemble.ts` require zero edits.
- **Phased Extraction Sequence**:
  1. Deduplicate the 3x timeline filter/map inside `tryFastReuse` (`L1191–L1221`) and drop redundant `hadLongTerm` alias (`L1514`).
  2. Extract `placementVerify.ts` (replacing closure captures with explicit `VerifiedPrefixState` input/output).
  3. Extract `placementReuse.ts` (taking `VerifiedPrefixState` + `CardFrame` + `spending`/`reserved`, returning `PlacedMemoryCard | undefined`).
  4. Verify `buildPlacedMemoryCard` reads cleanly as a ~180–220L linear orchestrator.
  5. Update `docs/structure/structured-memory/read.md#files` and add a sentence on the `intervening_prefix_changed` fallback.
- **Tests to Reinforce Beforehand**:
  - Add targeted unit cases in `placement.test.ts` / `coalesce.test.ts` for: (a) `intervening_prefix_changed` fallback returning `tryFastReuse` when compaction yields empty card; (b) `validateLongTermItems` boundary inversion + budget-skipped event restoration; (c) required framing overflow behavior in non-split vs rebuild vs fast-reuse paths.
- **Phase-by-Phase Verification Methods**: `pnpm check:changed`, `pnpm --silent test:agent placement characterSlots coalesce tierPlacement determinism assemble.structuredMemory`, `pnpm --silent test:agent --changed`, `pnpm check:docs` (V1, V4).
- **Anticipated Side Effects & Rollback Procedures**: Passing explicit `VerifiedPrefixState` objects replaces implicit closures — low behavioral risk, zero persisted state impact. Pure single-PR `git revert` rollback.
- **Tradeoffs / Drawbacks of Separation**: Introduces 2 sibling files and 1–2 explicit parameter/return structs (`VerifiedPrefixState`, ~15 fields) replacing closure captures. Slightly more boilerplate up front, repaid immediately in readability, diff isolation, and unit-testability `[J]`.
- **Expected Agent Efficiency Gains** `[E]`: Agents debugging prefix invalidation or boundary drift read `placementVerify.ts` (~430L, ~4.7k tokens) instead of `placement.ts` (~1,646L, ~17.9k tokens) — ~74% reduction. Fast-reuse edits read `placementReuse.ts` (~250L, ~2.8k tokens) — ~84% reduction. Eliminates the 1,030L nesting-9 function entirely.

### 11. Scoring Breakdown

| Dimension           | Category                    |     Max |  Score | Confidence | Evidence-based Rationale                                                                                                                                                 |
| ------------------- | --------------------------- | ------: | -----: | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Necessity           | Responsibility entanglement |      25 |     12 | High       | One docs owner, but `buildPlacedMemoryCard` interleaves 4–5 distinct phases (non-split, verify/boundary, staging/fast-reuse, compaction/coalesce rollback) (band 10–14). |
| Necessity           | Change frequency & growth   |      20 |     12 | High       | `commits30d=15`, **`net30d=+1,646`** (>=1,000 triggers High band 12–15), `churn30d=2,658` `[M]`.                                                                         |
| Necessity           | Function complexity         |      15 |     15 | High       | **Severe**: `buildPlacedMemoryCard` is 1,030L, flat cyc=189/cog=394/nest=9, closure-inclusive **cyc=299/cog=729/nest=9** (band 13–15) `[M]`.                             |
| Necessity           | Dependencies & coupling     |      15 |      6 | High       | Low AST fan-out (5) / fan-in (2), but `cochangeDistinct90d=62` (>=40, bottom of High band 6–9) `[M]`.                                                                    |
| Necessity           | Agent navigation cost       |      15 |      8 | High       | ~17.9k tokens (`[E]`), but 1,030L single function with nesting 9 & implicit closure coupling breaks targeted reading (band 7–9) `[J]`.                                   |
| Necessity           | File size                   |      10 |      3 | High       | 1,646L (1,500–1,999 band = 3) `[M]`.                                                                                                                                     |
| **Necessity Total** |                             | **100** | **56** | **High**   | **Priority P3 (50–64, Risk 27 < 55, Lack-of-tests 4 < 12; highest complexity priority in batch)**                                                                        |
| Risk                | Data consistency & loss     |      25 |      9 | High       | Ephemeral process-local placement snapshot (no DB writes), but bugs break prefix pinning or drop/stale-pin prompt memory (top of band 5–9).                              |
| Risk                | Shared state & side effects |      20 |      2 | High       | Zero module state, zero I/O besides injected `MemoryTokenizer`, pure local mutations (band 0–3).                                                                         |
| Risk                | Lack of tests               |      20 |      4 | High       | 4 direct test files (96 cases, 7,205L) + heavy indirect assemble/tier/determinism tests; minor edge gaps (band 4–7). Runtime coverage not measured.                      |
| Risk                | Async & order dependencies  |      15 |      7 | High       | 3 async fns, 13 awaits, tight rank/boundary/`trimOverflowPrefixFlow` -> reselect/`intervening_prefix_changed` rollback ordering (band 6–9).                              |
| Risk                | External API impact         |      10 |      3 | High       | `fanInProd=2` (`step.ts` val, `assemble.ts` type), narrow internal API (band 3–4).                                                                                       |
| Risk                | Circular dependency risk    |      10 |      2 | High       | Acyclic value graph; in 44-file `inAnyEdgeSCC` via upstream types only (band 2–3).                                                                                       |
| **Risk Total**      |                             | **100** | **27** | **High**   |                                                                                                                                                                          |
