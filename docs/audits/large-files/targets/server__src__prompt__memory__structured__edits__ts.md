## `server/src/prompt/memory/structured/edits.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **43 / 100** | **Risk**: **31 / 100**
- **Overall Confidence**: `High`

Baseline commit: `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` (2026-12-26T18:09:56+09:00).

### 1. Quantitative Profile

| Metric                                                       | Value                                          | Source                       |
| ------------------------------------------------------------ | ---------------------------------------------- | ---------------------------- |
| Total lines                                                  | 1,284                                          | `[M]` dossier / `wc -l`      |
| Code / Comment / Blank lines                                 | 1,203 / 59 / 22                                | `[M]` dossier                |
| Bytes / Est. tokens (`bytes/4`)                              | 56,855 B / ~14,214 tokens                      | `[M]` `wc -c`, `[E]` dossier |
| Callables (all) / Named functions                            | 101 / 37                                       | `[M]` dossier                |
| Max function (lines)                                         | `parseMemoryEdit` — 293L (`L178–L470`)         | `[M]` dossier                |
| Function size avg / p90 / >50L / >100L / >200L               | 29.3L / 71L / 4 / 3 / 1                        | `[M]` dossier                |
| Max cyclomatic (flat AST)                                    | **192** — `parseMemoryEdit` (`L178`)           | `[M]` dossier                |
| Max cognitive (flat AST)                                     | **260** — `parseMemoryEdit` (`L178`)           | `[M]` dossier                |
| Sum / Avg cyclomatic                                         | 443 / 11.97                                    | `[M]` dossier                |
| Max nesting                                                  | 4 (`parseMemoryEdit`)                          | `[M]` dossier                |
| Closure-inclusive AST: `parseMemoryEdit` (`L178–L470`, 293L) | cyc=196 / cog=262 / nest=4 / awaits=0          | `[M]` TS AST script          |
| Closure-inclusive AST: `applyEntryEdit` (`L558–L658`, 101L)  | cyc=48 / cog=54 / nest=3 (flat: cyc=44/cog=45) | `[M]` TS AST script          |
| Closure-inclusive AST: `applyPageEdit` (`L880–L1015`, 136L)  | cyc=43 / cog=35 / nest=2 (flat: cyc=42/cog=34) | `[M]` TS AST script          |
| Closure-inclusive AST: `editFields` (`L797–L867`, 71L)       | cyc=25 / cog=31 / nest=3 (flat: cyc=22/cog=28) | `[M]` TS AST script          |
| Imports (value / type)                                       | 5 (4 / 1)                                      | `[M]` dossier                |
| Exports (value / type)                                       | 12 / 2                                         | `[M]` dossier                |
| Fan-in (prod / test)                                         | 4 (3 val, 1 type) / 6                          | `[M]` dossier                |
| Module mutable bindings                                      | 0                                              | `[M]` dossier                |
| Async functions / `await` expressions                        | 0 / 0                                          | `[M]` dossier                |
| Repeated 8-line windows                                      | 0                                              | `[M]` dossier                |

### 2. Responsibilities & Code Locations

| Responsibility                                                    | Line Range(s) | Key Symbols                                                                                                                                                                               | Approx. Lines | Tag   |
| ----------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Edit type aliases, `EditStamp`, `MemoryEditRefusal`               | `L84–L112`    | `PageEdit`, `FactAdd`, `FactEdit`, `ThreadEdit`, `ThreadAdd`, `EventEdit`, `EditStamp`, `MemoryEditRefusal`                                                                               | 29            | `[M]` |
| Untrusted wire payload validation (all 4 record families)         | `L115–L470`   | `validGrade`, `validPageReference`, `validPageLinks`, `parseThreadTitle`, `parseRelationshipTarget`, `parseMemoryEdit` (293L)                                                             | 356           | `[M]` |
| Structured entry & relationship helpers + entry application       | `L473–L664`   | `sectionOf`, `withSection`, `resolvedRelationshipTarget`, `relationshipOf`, `withRelationship`, `relationshipEditHistory`, `entryEditHistory`, `applyEntryEdit`, `sameRelationshipTarget` | 192           | `[M]` |
| Section edits & page-level field edits + `applyPageEdit` dispatch | `L666–L1015`  | `editBody`, `addSection`, `deleteSection`, `editLock`, `keepSection`, `releaseSection`, `editFields`, `applyPageEdit` (incl. inline `relationship*` switch arms `L896–L983`)              | 350           | `[M]` |
| Thread edit & creation                                            | `L1024–L1087` | `applyThreadEdit`, `threadTitleKey`, `assertThreadTitleAvailable`, `addedThread`                                                                                                          | 64            | `[M]` |
| Event repair, text edit, release & unsupported-section flagging   | `L1101–L1202` | `applyEventRepair`, `applyEventText`, `applyEventRelease`, `flagUnsupportedSections`                                                                                                      | 102           | `[M]` |
| Fact creation & edits                                             | `L1204–L1284` | `assertFactPages`, `addedFact`, `applyFactEdit`                                                                                                                                           | 81            | `[M]` |

Pure single-owner domain (`structured-memory/records.md`), separating cleanly into wire validation (`parseMemoryEdit`) vs pure state transitions across 4 record families (`page/section/entry/relationship`, `thread`, `event`, `fact`) `[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal call structure** `[M]`: Two largely disjoint clusters share `MemoryEditRefusal`, `validPageReference`, and `EditStamp`: (1) `parseMemoryEdit` calls only the 5 small validators (`L115–L164`); (2) `applyPageEdit` delegates to `applyEntryEdit`, `editBody`, `addSection`, `deleteSection`, `editLock`, `keepSection`, `releaseSection`, `editFields`, and inline relationship arms. `applyThreadEdit`/`addedThread`, `applyEvent*`/`flagUnsupportedSections`, and `addedFact`/`applyFactEdit` are independent leaf clusters.
- **Fan-out (5 imports: 4 value, 1 type)** `[M]`: `server/src/prompt/memory/structured/pages.ts`, `shared/database.ts` (type), `shared/resources.ts`, `shared/structuredMemory.ts`, `shared/valueKinds.ts`.
- **Fan-in prod (4 importers)** `[M]`:
  - `server/src/routes/structuredMemory.ts` (value: 12 exports, wire gate at `L2043` + `parseRelationshipTarget` at `L1631` + all apply helpers)
  - `server/src/prompt/memory/structured/reconcile.ts` (value: `applyEventRepair`, `flagUnsupportedSections`, `MemoryEditRefusal`)
  - `server/src/prompt/memory/structured/pages.ts` (type-only: `EditStamp` at `L45`)
  - `server/src/tests/fixtures/memory/structured/harness.ts` (value: `applyEventRepair`, `applyPageEdit`)
- **SCC membership** `[M]`: `inValueStaticSCC: []`, `inValueAllSCC: []`. Participates in a small 3-file `inAnyEdgeSCC`: `edits.ts` (val -> `pages.ts`), `pages.ts` (type -> `edits.ts` for `EditStamp`, val -> `facts.ts`), `facts.ts` (type -> `pages.ts` for `Warning`). Completely acyclic at runtime.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings**: 0 `[M]`.
- **Side effects**: 0 — completely synchronous, zero I/O, zero `Date.now()` / ID generation (injected via `EditStamp`), zero mutation of caller objects or arrays `[M]`.
- **Ownership**: `routes/structuredMemory.ts` owns the HTTP fence, revision check, restore maintenance gate, and `store.memory.write`. `edits.ts` owns validation bounds, `userCorrected`/`locked`/`suppressed`/`unsupported`/`gradeByUser`/`greetingKept`/`rerecord` invariants, and page history snapshots `[M]`.
- **Svelte reactivity**: N/A.

### 5. Async Processing, Execution Order & Data Consistency

- **Async / concurrency**: Fully synchronous (`asyncFnCount=0, awaitCount=0`) `[M]`.
- **Data consistency invariants (high impact!)** `[M]`:
  - `editBody` (`L666–L699`) keeps `provenance`, `sources`, and `unsupported` intact, clears `disputed`, and records `placePageIdBefore` on scene `place` edits so reverts/rewinds stay coupled.
  - `sectionCompact` (`L987–L1002`) rechecks eligibility (`!scene`, `!locked`, `!disputed`, `!userCorrected || allowUserCorrected`), `bodyHash`, and strict length shrinkage before delegating to `editBody(..., true)` to preserve `userCorrected`.
  - `applyEntryEdit` (`L558–L658`) converts legacy slot sections via `withSectionLines` and checks room/duplicate keys **before** writing, rejecting locked legacy sections and overflow.
  - `relationshipAdd` (`L898`) calls `convertLegacyRelationshipsSection` before enforcing `LIMITS.relationshipsPerPage` and duplicate target keys.
  - `applyEventRepair` (`L1101–L1139`) checks `memoryAnchorState === edit.state` for `keep` (stale-chat fence) and `greetingCited` for `keepGreeting`; `retract` strips `pendingPatch`.
- **Subtle behavioral divergence verified in source** `[M]`:
  - `entryKeep` (`L597–L604`), `keepSection` (`L765–L785`), and `relationshipKeep` (`L966–L975`) remove IDs present in `events` with `status === "retracted"` (keeping unknown/orphan event IDs in `provenance`).
  - `factKeep` (`L1269–L1276`) instead filters `provenance` to `status !== "retracted"` present in `events` (**dropping** unknown/orphan event IDs!). Worth verifying whether intentional or accidental before unifying any keep helper.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: **13 commits**, +892 / −71 (`net30d=+821`, `churn30d=963`)
  - 90d: **26 commits**, +1,393 / −109 (`net90d=+1,284`, `churn90d=1,502`)
  - Last 100 repo commits (`100c`): 0
  - Last commit: `a63b3e469` (2026-12-25T05:52:56+09:00) — `fix(memory): refuse a new entry with the name of an old list line`
- **Top co-changed files (90d; `cochangeDistinct90d=163`)** `[M]`:
  1. `docs/structure/structured-memory/records.md` (21)
  2. `shared/structuredMemory.ts` (20)
  3. `server/src/routes/structuredMemory.ts` (17)
  4. `server/src/prompt/memory/structured/edits.test.ts` (16)
  5. `src/lang/en.ts` (16)
  6. `src/ts/process/structuredMemory.svelte.ts` (15)
- **Conflict signal** `[J]`: Moderate-active churn concentrated whenever a new record family or edit kind is added (`fact*`, `entry*`, `relationship*`, `sectionCompact`). Adding any edit kind requires modifying both `parseMemoryEdit` and the corresponding apply function in the same file alongside `shared/structuredMemory.ts` and `routes/structuredMemory.ts`.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates**: 0 `[M]`.
- **Unreferenced private top-level declarations**: 0 `[M]`.
- **Noticeable repetitive patterns verified in source** `[M]`:
  - `entryKeep` (`L597–L604`), `keepSection` (`L765–L785`), `relationshipKeep` (`L966–L975`), and `factKeep` (`L1269–L1276`) repeat the `if (!unsupported) return null; ... preserve ? userCorrected : ...` pattern 4 times (with the `factKeep` orphan-ID divergence noted in Section 5).
  - `FactEdit` (`L86`) is exported but only used internally at `L1240` (`FactsTab.svelte:63` defines its own wider local `type FactEdit` independently) `[M]`.
  - No over-abstraction; every edit helper maps cleanly to one persisted mutation invariant `[J]`.

### 8. Test Coverage & Regression Risks

- **Direct tests (6 files, 7,304 lines, 179 cases)** `[M]`: `pages.test.ts` (51), `dynamicItems.test.ts` (50), `edits.test.ts` (36), `inherit.test.ts` (21), `entries.test.ts` (16), `pageSchemas.test.ts` (5).
- **Indirect route integration tests verified via `rg`** `[M]`: `structuredMemoryRoutes.test.ts` (2,311L), `lifecycle.test.ts` (1,388L), `pages.test.ts` (1,368L), `edits.test.ts` (1,140L), `rebuild.test.ts` (916L), `facts.test.ts` (365L), `entries.test.ts` (252L), `reads.test.ts` (192L), `selectedReads.test.ts` (135L).
- **Untested / thin edge paths** `[J]`:
  - Exhaustive malformed-input matrix across all 28 edit kinds in `parseMemoryEdit` (unknown field stripping, `null` vs `undefined` for `subjectPageId`/`targetPageId`/`placePageId`, hex hash case sensitivity on `sectionCompact`).
  - `factKeep` vs `keepSection`/`entryKeep`/`relationshipKeep` orphan provenance ID handling (no contract test locks the difference).
  - `applyEntryEdit` legacy-section conversion when `withSectionLines` produces duplicate keys or hits `LIMITS.entriesPerPage` mid-conversion (partially covered by `a63b3e469`, worth verifying edge cases).
- **Runtime line/branch coverage not measured** (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost**: ~14,214 est. tokens (`[E]`, 56.9 KB). Low! Fits comfortably in two `read_file` windows, laid out sequentially from types -> parser -> page/entry/rel/section -> thread -> event -> fact. Only `parseMemoryEdit` (293L inline branches) requires extra mental scanning to verify which field rules apply to a specific `kind` `[J]`.
- **Owning guide check** (`pnpm docs:owner` returns `structured-memory`; read `docs/structure/structured-memory/records.md`, 31,077 B, via `node util/docsRead.mjs`) `[M]`:
  - **Accurate**: `records.md:21` (`Files`), `records.md:107–148` (`The edit route`), `records.md:286–329` (`Invariants`), and `records.md:350–380` (`Limitations`) accurately describe `parseMemoryEdit`, `applyPageEdit`, `applyThreadEdit`, `addedThread`, `applyEventRepair`, `applyEventText`, `applyEventRelease`, `addedFact`, `applyFactEdit`, `sectionCompact`, `sectionKeep`, and `gradeByUser`.
  - **Minor note**: `records.md` mentions `flagUnsupportedSections` indirectly via lifecycle/pages and does not note the `factKeep` orphan-provenance difference vs page/entry/relationship keeps.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Partial extraction` (lightweight, pragmatic)**. This file is already easy to navigate (~14.2k tokens, zero mutable state, zero async), so splitting into 5–6 per-entity files would over-fragment it. However, `parseMemoryEdit` alone hits **cyc=192 / cog=260** (293L inline validator), and extracting wire validation into `editParsers.ts` plus pulling `relationship*` arms out of `applyPageEdit` cleanly lowers function complexity and separates untrusted wire parsing from domain transitions `[J]`.
- **Extractable Units**:
  1. `server/src/prompt/memory/structured/editParsers.ts` (~330L): Move `validGrade`, `validPageReference`, `validPageLinks`, `parseThreadTitle`, `parseRelationshipTarget`, and `parseMemoryEdit` decomposed into 4 concise record-family helpers (`parseFactEdit`, `parseThreadEdit`, `parseEventEdit`, `parsePageEdit`: `parseEntryEdit`, `parseRelationshipEdit`, `parseSectionEdit`, `parsePageFieldsEdit`). `parseMemoryEdit` becomes a ~25-line `switch (kind)` dispatcher!
  2. Internal helper cleanup inside `edits.ts` (no new file): extract `applyRelationshipEdit` (matching `applyEntryEdit` at `L558`) so `applyPageEdit` drops from 136L/cyc=42 to ~45L, and evaluate unifying the `unsupported`-clearing helper across `entryKeep`/`keepSection`/`relationshipKeep` (resolving or documenting `factKeep`'s orphan-ID behavior first).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `applyEntryEdit`, `applyRelationshipEdit`, `editBody`, `addSection`, `deleteSection`, `editLock`, `keepSection`, `releaseSection`, `editFields`, `applyPageEdit`, `applyThreadEdit`, `applyEvent*`, `flagUnsupportedSections`, and `applyFactEdit` together in `edits.ts`: they share `MemoryEditRefusal`, `EditStamp`, `prunePageHistory` conventions, and trust-flag semantics (`userCorrected`, `unsupported`, `disputed`, `locked`).
- **Proposed File & Directory Structure**:
  ```
  server/src/prompt/memory/structured/
    edits.ts         (~950L pure record transition functions + MemoryEditRefusal + EditStamp)
    editParsers.ts   (~330L wire-payload validators + parseMemoryEdit + parseRelationshipTarget)
  ```
- **Dependencies Before vs After**:
  - Before: `edits.ts` -> (`pages.ts`, `shared/*`). `routes/structuredMemory.ts` -> `edits.ts`. `pages.ts` (type) -> `edits.ts`.
  - After: `editParsers.ts` -> `shared/*` only (pure leaf validator with zero `pages.ts` dependency!). `edits.ts` -> (`editParsers.ts`, `pages.ts`, `shared/*`) and re-exports `parseMemoryEdit` & `parseRelationshipTarget`. Optionally move `EditStamp` into `pages.ts` (or a shared type location) to break the 3-file type-edge SCC `edits.ts <-> pages.ts <-> facts.ts`.
- **Circular Dependency Prevention Strategy**: `editParsers.ts` imports only `shared/resources.ts`, `shared/structuredMemory.ts`, `shared/valueKinds.ts` — strictly below `edits.ts`. Use explicit `.ts` extensions, `import type`, and erasable TS for Node type stripping (T1/T2).
- **Preserving Existing Public APIs**: Re-export `parseMemoryEdit` and `parseRelationshipTarget` from `edits.ts` so `routes/structuredMemory.ts`, `reconcile.ts`, `pages.ts`, and all 6 direct tests need zero import updates.
- **Phased Extraction Sequence**:
  1. Verify/decide `factKeep` orphan-provenance filtering behavior vs `entryKeep`/`keepSection`/`relationshipKeep` and lock with a test.
  2. Extract `editParsers.ts` with `parseMemoryEdit` split by record family; re-export from `edits.ts`.
  3. Extract `applyRelationshipEdit` locally inside `edits.ts` (matching `applyEntryEdit`).
  4. Update `docs/structure/structured-memory/records.md#files` if adding `editParsers.ts`.
- **Tests to Reinforce Beforehand**:
  - Table-driven `parseMemoryEdit` validation matrix covering malformed `null`/`undefined`/wrong-type fields for all edit kinds (especially `factEdit`, `entryEdit`, `relationshipEdit`, `sectionCompact`, `page`).
  - Provenance-filtering test for `factKeep` when `provenance` holds an event ID absent from `events`.
- **Phase-by-Phase Verification Methods**: `pnpm check:changed`, `pnpm --silent test:agent edits entries pageSchemas structuredMemoryRoutes`, `pnpm --silent test:agent --changed`, `pnpm check:docs` (V1, V4).
- **Anticipated Side Effects & Rollback Procedures**: Wire validation is pure and stateless; main risk is subtly changing an acceptance/rejection condition while decomposing `parseMemoryEdit` (mitigated by the table-driven matrix before moving). Rollback is a clean single-PR `git revert`.
- **Tradeoffs / Drawbacks of Separation**: Splits one already-14.2k-token file into two (~950L + ~330L); adding a new edit kind still touches both files (just separate files instead of two regions of one file). Worth doing during the next edit-kind addition rather than urgently `[J]`.
- **Expected Agent Efficiency Gains** `[E]`: Validation-only edits read `editParsers.ts` (~330L, ~3.6k tokens) instead of `edits.ts` (~14.2k tokens) — ~75% reduction, while domain-transition edits drop ~25% and avoid scrolling past 293L of field-checking logic.

### 11. Scoring Breakdown

| Dimension           | Category                    |     Max |  Score | Confidence | Evidence-based Rationale                                                                                                                                                                                                 |
| ------------------- | --------------------------- | ------: | -----: | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Necessity           | Responsibility entanglement |      25 |     11 | High       | Single pure domain, zero I/O, but mixes untrusted wire validation with pure state transitions across 4 record families (band 10–14).                                                                                     |
| Necessity           | Change frequency & growth   |      20 |      8 | High       | `commits30d=13`, `commits90d=26`, `net30d=+821` (>=500 -> Active band 8–11) `[M]`.                                                                                                                                       |
| Necessity           | Function complexity         |      15 |     13 | High       | `parseMemoryEdit` is 293L, flat cyc=192/cog=260 (Severe band 13–15, bottom since nesting=4 flat union dispatch); `applyEntryEdit` 101L cyc=44, `applyPageEdit` 136L cyc=42 `[M]`.                                        |
| Necessity           | Dependencies & coupling     |      15 |      6 | High       | `fanOut=5`, `fanInProd=4`, `cochangeDistinct90d=163` (>=40, High band 6–9); 3-file type-only SCC `[M]`.                                                                                                                  |
| Necessity           | Agent navigation cost       |      15 |      3 | High       | ~14.2k est. tokens (`[E]`, <15k Low band 0–3), clean sequential sections, accurate `records.md` guide.                                                                                                                   |
| Necessity           | File size                   |      10 |      2 | High       | 1,284L (1,000–1,499 band = 2) `[M]`.                                                                                                                                                                                     |
| **Necessity Total** |                             | **100** | **43** | **High**   | **Priority P3 (38–64, Risk 31 < 55)**                                                                                                                                                                                    |
| Risk                | Data consistency & loss     |      25 |     17 | High       | Sole mutation-transition engine for persisted `MemoryPage`, `MemoryEvent`, `MemoryThread`, `MemoryFact`, and history snapshots (`userCorrected`, `unsupported`, `placePageIdBefore`, `pendingPatch` strip) (band 15–19). |
| Risk                | Shared state & side effects |      20 |      1 | High       | Pure synchronous functions, zero module state, zero I/O, zero caller mutation (band 0–3).                                                                                                                                |
| Risk                | Lack of tests               |      20 |      4 | High       | 6 direct test files (179 cases, 7,304L) + broad route integration suites; minor fuzz/orphan-ID gaps (band 4–7). Runtime coverage not measured.                                                                           |
| Risk                | Async & order dependencies  |      15 |      1 | High       | 0 async functions, 0 awaits (band 0–2).                                                                                                                                                                                  |
| Risk                | External API impact         |      10 |      6 | High       | `parseMemoryEdit` gates the persisted HTTP edit wire contract (`routes/structuredMemory.ts:2043`) + persisted record history/flags (band 5–6).                                                                           |
| Risk                | Circular dependency risk    |      10 |      2 | High       | Acyclic value graph; small 3-file type-edge SCC (`edits.ts <-> pages.ts <-> facts.ts`) (band 2–3).                                                                                                                       |
| **Risk Total**      |                             | **100** | **31** | **High**   |                                                                                                                                                                                                                          |
