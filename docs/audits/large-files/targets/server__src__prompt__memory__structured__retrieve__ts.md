## `server/src/prompt/memory/structured/retrieve.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **51 / 100** | **Risk**: **31 / 100**
- **Overall Confidence**: `High`

Baseline commit: `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` (2026-12-26T18:09:56+09:00).

### 1. Quantitative Profile

| Metric                                                                          | Value                                                                                                              | Source                                    |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| Total lines                                                                     | 1,901                                                                                                              | `[M]` dossier / `wc -l`                   |
| Code / Comment / Blank lines                                                    | 1,585 / 240 / 76                                                                                                   | `[M]` dossier                             |
| Bytes / Est. tokens (`bytes/4`)                                                 | 86,547 B / ~21,637 tokens                                                                                          | `[M]` `wc -c`, `[E]` dossier              |
| Callables (all) / Named functions                                               | 252 / 59                                                                                                           | `[M]` dossier                             |
| Max function (lines)                                                            | `prepareRetrieval` — 153L (`L1647–L1799`)                                                                          | `[M]` dossier                             |
| Function size avg / p90 / >50L / >100L / >200L                                  | 26.4L / 82L / 11 / 3 / 0                                                                                           | `[M]` dossier                             |
| Max cyclomatic (flat AST)                                                       | 28 — `characterSlots` (`L1062–L1128`)                                                                              | `[M]` dossier                             |
| Max cognitive (flat AST)                                                        | 57 — `characterSlots` (`L1062–L1128`)                                                                              | `[M]` dossier                             |
| Sum / Avg cyclomatic                                                            | 271 / 4.59                                                                                                         | `[M]` dossier                             |
| Max nesting                                                                     | 5 (`characterSlots`, `resolveRetainedCharacterLongTerm`)                                                           | `[M]` dossier + closure AST               |
| Closure-inclusive AST: `sendEmbeddings` (`L450–L531`, 82L)                      | cyc=22 / cog=43 / nest=4 / awaits=3 (flat AST: cyc=2/cog=1)                                                        | `[M]` TS AST script                       |
| Closure-inclusive AST: `prepareRetrieval` (`L1647–L1799`, 153L)                 | cyc=36 / cog=48 / nest=3 / awaits=0 (flat AST: cyc=17/cog=24)                                                      | `[M]` TS AST script                       |
| Closure-inclusive AST: `resolveRetainedCharacterLongTerm` (`L1523–L1626`, 104L) | cyc=26 / cog=42 / nest=5 / awaits=0 (flat AST: cyc=23/cog=33)                                                      | `[M]` TS AST script                       |
| Imports (value / type)                                                          | 12 (10 / 2)                                                                                                        | `[M]` dossier                             |
| Exports (value / type)                                                          | 9 / 2                                                                                                              | `[M]` dossier                             |
| Fan-in (prod / test)                                                            | 9 (8 val, 1 type) / 14                                                                                             | `[M]` dossier                             |
| Module mutable bindings                                                         | 2 genuine WeakMaps (`jobAllowances`, `environmentAllowances`); 1 false positive (`RELATED_SECTIONS` `ReadonlySet`) | `[M]` source verified `L431–L432`, `L966` |
| Async functions / `await` expressions                                           | 8 / 12 (`prepareRetrieval` is `async` with 0 awaits)                                                               | `[M]` dossier                             |
| Repeated 8-line windows                                                         | 0                                                                                                                  | `[M]` dossier                             |

### 2. Responsibilities & Code Locations

| Responsibility                                                                         | Line Range(s) | Key Symbols                                                                                                                                                                                            | Approx. Lines | Tag   |
| -------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ----- |
| Contract docs, thresholds, cues, and exported/internal types                           | `L1–L329`     | `RETRIEVAL_LIMITS`, `FLOW_TARGET`, `PAST_CUES`, `PlacedEvent`, `PageReading`, `RetrievalInput`, `RetrievedLanes`                                                                                       | 329           | `[M]` |
| Shared text/turn/cosine helpers                                                        | `L335–L428`   | `readsAsPast`, `eventVectorTexts`, `lexicalTerms`, `completedTurnsByEntry`, `sendCurrentTurn`, `stageShare`, `unitCosine`, `bestSimilarities`                                                          | 94            | `[M]` |
| Foreground embedding allowance & processor adapter                                     | `L430–L531`   | `jobAllowances`, `environmentAllowances`, `shareRecordEmbeddingAllowance`, `sendEmbeddings` (`records`, `best`)                                                                                        | 102           | `[M]` |
| Flow, event ranking, lexical evidence, and thread lanes                                | `L539–L821`   | `flowItems`, `rankEvents`, `excerptOf`, `lexicalMatches`, `evidenceItems`, `threadItems`                                                                                                               | 283           | `[M]` |
| Fact/relationship filtering & background vector text collection                        | `L824–L963`   | `scoredOnce`, `knownFacts`, `unawareFacts`, `filterStructuredRelationships`, `recordVectorTexts`                                                                                                       | 140           | `[M]` |
| Page section/entry/relationship selection, slot omission reports, and tier fragmenting | `L966–L1346`  | `RELATED_SECTIONS`, `relatedSections`, `entryMatches`, `relatedEntries`, `relationshipBody`, `leftOutSections`, `characterSlots`, `toPageLineEntry`, `characterFragments`, `lineParts`, `renderedPage` | 381           | `[M]` |
| Required/discovered/related page lane offers                                           | `L1349–L1513` | `requiredPages`, `foundPages`, `relatedPages`                                                                                                                                                          | 165           | `[M]` |
| Retained long-term character profile re-verification                                   | `L1523–L1626` | `resolveRetainedCharacterLongTerm`                                                                                                                                                                     | 104           | `[M]` |
| Pre-embedding preparation & main retrieval orchestration                               | `L1647–L1901` | `prepareRetrieval`, `retrieveLanes`                                                                                                                                                                    | 255           | `[M]` |

Overall, the file combines 3 distinct sub-concerns plus mixed pure logic and embedding-provider I/O under a single `docs/structure/structured-memory/read.md` contract `[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal flow** `[M]`: `retrieveLanes` (`L1805–L1901`) calls `prepareRetrieval` (or accepts precomputed `options.prepared`), constructs `sendEmbeddings`, warms/loads vectors with `recordVectorTexts`, calls `rankEvents`, defines a two-pass `evidence` closure wrapping `evidenceItems`, calls `threadItems`, calls `relatedPages`, scores facts, and re-runs `requiredPages(reading, factBest)`. On the page side, `requiredPages` and `relatedPages` both share `lineParts` -> `renderedPage` -> (`characterSlots`, `characterFragments`, `pageParts`).
- **Fan-out (12 imports: 10 value, 2 type)** `[M]`: `server/src/prompt/embeddings.ts`, `host.ts` (type), `card.ts`, `dynamicItems.ts` (`factShown`, `pageParts`, `toldRelationshipLines`, `toldRelationships`), `facts.ts`, `lanes.ts`, `pages.ts`, `patches.ts`, `placementState.ts` (type), `shared/chatCheckpoints.ts`, `shared/structuredMemory.ts`, `shared/valueKinds.ts`.
- **Fan-in prod (9 importers: 8 value, 1 type)** `[M]`:
  - `server/src/prompt/memory/structured/step.ts` (`prepareRetrieval`, `resolveRetainedCharacterLongTerm`, `retrieveLanes`)
  - `server/src/prompt/runner.ts` (`shareRecordEmbeddingAllowance` at `L1618`)
  - `server/src/prompt/memory/memoryTasks.ts` (`recordVectorTexts` at `L1783`)
  - `server/src/prompt/memory/structured/writer.ts` (`eventVectorTexts` at `L1136`)
  - `server/src/routes/structuredMemory.ts` (`prepareRetrieval`, `RETRIEVAL_LIMITS` at `L288`, `L300`)
  - `server/src/prompt/memory/structured/placementState.ts` (`RETRIEVAL_LIMITS` at `L4`)
  - `server/src/prompt/memory/structured/dynamicItems.ts` (type-only `PageReading`, `PlacedEvent` at `L68`)
  - Test fixture prod-path imports: `server/src/tests/fixtures/memory/structured/harness.ts` (`retrieveLanes`), `scriptedWriter.ts` (`lexicalTerms`).
- **SCC membership** `[M]`: `inValueStaticSCC: []`, `inValueAllSCC: []`. Participates in the 44-file `inAnyEdgeSCC` via the type-only reverse edge `dynamicItems.ts:68` importing `type { PageReading, PlacedEvent }` from `retrieve.ts`, while `retrieve.ts:50` value-imports `dynamicItems.ts`. No runtime circular dependency exists.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings (2 genuine)** `[M]`:
  - `jobAllowances = new WeakMap<object, RecordAllowance>()` (`L431`) and `environmentAllowances = new WeakMap<EmbeddingEnv, RecordAllowance>()` (`L432`), mutated by `shareRecordEmbeddingAllowance` (`L435–L442`) and `sendEmbeddings.records` (`L499`). WeakMap scoping avoids unbounded memory growth and isolates jobs cleanly `[J]`.
  - Dossier false positive correction: `RELATED_SECTIONS` (`L966`) is an immutable `ReadonlySet<string>` constant literal, not mutable state `[M]`.
- **Dossier side-effect indicator correction** `[M]`: `sideEffectIndicators.storageDom: 8` is a regex false positive matching `window.dropped` / `window.start` (the `window: RawWindow` parameter at `L110, L230, L246, L694, L712, L714, L1730, L1737`). `rg` confirmed zero `localStorage`, `sessionStorage`, `indexedDB`, `document.`, or browser `window.` accesses.
- **Actual side effects** `[M]`:
  - External embedding cache/provider I/O via `HypaProcesser` (`L474`, `L500`, `L512–L514`), fenced with `host.fence()` and calling `host.recoverLocalModelFailure?.()` on failure (`L459–L464`).
  - Minor local object mutation: `placed.toSorted(...).forEach((item, index) => { item.chronologicalOrder = index; })` (`L1709–L1716`) and `item.label = formatStoryDate(date)` (`L1722`) mutate newly created `PlacedEvent` records (not caller inputs).
  - Security/privacy boundary: `never` pages and suppressed/secret facts are strictly excluded from `titles`, `recordVectorTexts` (`L905–L963`), and embedding inputs; `failed()` redacts error messages via `host.embeddings.redact` (`L463`).
- **Svelte reactivity**: N/A (server TypeScript module).

### 5. Async Processing, Execution Order & Data Consistency

- **No persistent writes** `[M]`: All outputs feed prompt construction, background warming, or route slot previews. Zero DB/store writes.
- **Cancellation & allowance ordering** `[M]`: `sendEmbeddings.records` checks `host.fence()` before constructing `HypaProcesser` (`L473`) and after `await processor.addText([...selected])` (`L501`). Note that `allowance.remaining -= selected.size` executes **before** `await processor.addText` (`L499–L500`): if `addText` throws partway, the foreground allowance stays consumed (fail-closed against retry storms `[J]`).
- **Cache namespace & two-pass evidence** `[M]`: `processor.getCachedQueries(queries)` runs lazily inside `best()` (`L514`) only when `processor.vectors.length > 0`, keeping query vectors separate from documents. `vectorsByContent` re-indexes when `processor.vectors.length !== indexedVectorsLength` (`L516–L520`). The returned `evidence(trimmed)` closure (`L1828–L1835`) reuses the same `embeddings` instance, query vectors, and `scoreCache` across pre-trim and post-trim passes.
- **Notable inconsistency verified in source** `[M]`: `prepareRetrieval` sets the `flow` lane target to `targets.flow > 0 ? targets.flow : settings.flowEvents > 0 ? FLOW_TARGET : 0` (`L1774`), whereas `retrieveLanes` sets it unconditionally to `targets.flow > 0 ? targets.flow : FLOW_TARGET` (`L1861`), reporting the `Number.MAX_SAFE_INTEGER` sentinel even when `settings.flowEvents === 0` (though `flowItems` returns 0 items).
- **Spurious `async`**: `prepareRetrieval` (`L1647`) is declared `async` with 0 `await` expressions (retained for caller promise ergonomics; callers `await` it in `step.ts`, `routes/structuredMemory.ts`, and tests) `[M]`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: **31 commits**, +1,228 / −519 (`net30d=+709`, `churn30d=1,747`)
  - 90d: **52 commits**, +2,622 / −721 (`net90d=+1,901`, `churn90d=3,343`)
  - Last 100 repo commits (`100c`): 0
  - Last commit: `701e67398` (2026-12-25T05:48:45+09:00) — `fix(memory): give no hidden fact to the embedding model`
  - Recent wave: 4 fixes on 2026-12-25 (`701e67398`, `1d55031b3`, `ff93b726e`, `f71527b19`) + 2 dynamic-section feature commits on 2026-12-22 (`bd7a91c61`, `60fb84f8d`).
- **Top co-changed files (90d; `cochangeDistinct90d=210`)** `[M]`:
  1. `docs/structure/structured-memory/read.md` (27)
  2. `server/src/prompt/memory/structured/retrieve.test.ts` (24)
  3. `server/src/prompt/memory/structured/step.ts` (22)
  4. `shared/structuredMemory.ts` (19)
  5. `server/src/prompt/memory/structured/card.ts` (18)
  6. `docs/structure/structured-memory/records.md` (15)
  7. `server/src/prompt/memory/structured/lanes.ts` (15)
  8. `server/src/prompt/memory/structured/pages.ts` (14)
- **Conflict signal** `[J]`: At 31 commits/30d and 210 distinct co-changed files, `retrieve.ts` is the hottest merge-conflict file in this 5-file batch. Page/slot/fact privacy fixes (`701e67398`, `1d55031b3`, `ff93b726e`), dynamic-section item plumbing (`60fb84f8d`), and embedding changes all collide in the same 1,901-line file.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates**: 0 (`dossier.internalDuplicates8Line.totalRepeatedWindows === 0`) `[M]`.
- **Unreferenced private top-level declarations**: 0 (`[]`) `[M]`.
- **Small duplication & cleanup verified in source** `[M]`:
  - `recordVectorTexts` (`L921–L935`) and `relatedPages` (`L1443–L1451`) duplicate the same page vector-text flatMap (`proseSections` + `shownEntries` + `PAGE_SLOT_SCHEMAS[page.type].hasRelationships && page.relationships !== undefined ? shownRelationships : []`).
  - `visibleNameKeys` normalization (`retrieve.ts:1734–1741`) duplicates `nameKeys` in `dynamicItems.ts:125–126` (`flattened(name).toLowerCase()`).
  - Leftover dangling doc comment at `L199`: `/** The slots of a character page the pages lane offers. */` sits directly above `PAST_CUES` (`L201`) with no declaration underneath.
  - `readsAsPast` (`L335`) is exported for direct unit testing (`retrieve.test.ts:1125`) with zero non-test external callers `[M]`.
  - No harmful over-abstraction; helpers like `scoredOnce` (`L824–L831`) and `leftOutSections` (`L1052–L1055`) serve real memoization/DRY purposes `[J]`.

### 8. Test Coverage & Regression Risks

- **Direct tests (14 files, 15,608 lines, 307 cases)** `[M]`: `pages.test.ts` (51), `retrieve.test.ts` (40), `memoryTasks.replay.test.ts` (34), `memoryTasks.pages.test.ts` (30), `retrieve.entries.test.ts` (23), `facts.test.ts` (23), `structuredMemoryRoutes.edits.test.ts` (21), `inherit.test.ts` (21), `determinism.test.ts` (20), `entries.test.ts` (16), `tierPlacement.test.ts` (13), `retrieve.relationships.test.ts` (10), `pageSchemas.test.ts` (5), plus helper `tests/retrieveHarness.ts` (type-only).
- **Indirect tests verified via `rg`** `[M]`: `assemble.structuredMemory*.test.ts` (4,541L total across 3 files), `dynamicItems.test.ts` (1,812L), `promptRunner.dynamic*.test.ts`, and `server/src/tests/fixtures/memory/structured/structuredEval.test.ts`.
- **Untested / thin risky branches** `[J]`:
  - `retrieveLanes` (`L1861`) vs `prepareRetrieval` (`L1774`) `FLOW_TARGET` divergence when `targets.flow === 0 && settings.flowEvents === 0`.
  - Mid-flight `processor.addText` rejection after `allowance.remaining` has already been decremented (`L499–L500`) across multi-pass jobs.
  - `resolveRetainedCharacterLongTerm` (`L1523–L1626`) interaction with `withoutOldSections` on `always` vs `auto` characters (covered indirectly, fewer targeted edge assertions).
- **Runtime line/branch coverage not measured** (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost**: ~21,637 est. tokens (`[E]`, 86.5 KB). Exceeds single comfortable read slices alongside edits to `step.ts`, `placement.ts`, or `dynamicItems.ts`. Interleaving embedding I/O (`L430–L531`), event/evidence ranking (`L539–L821`), page/slot/fragment rendering (`L966–L1513`), and retained long-term verification (`L1523–L1626`) forces agents fixing a page-privacy or slot-omission bug to load unrelated embedding and evidence code `[J]`.
- **Owning guide check** (`docs/structure/structured-memory/read.md`, 35,896 B, opened section-by-section via `node util/docsRead.mjs`) `[M]`:
  - **Accurate**: `Scope`, `Files` (`L14–L16`), `The read path` (`L58–L106`), `Prefix reuse and rebuilds` (`L108–L136`, documents `resolveRetainedCharacterLongTerm` and `completedTurnsByEntry`), `Page selection and slot reports` (`L171–L192`), `Known Hazards / Gotchas` (`L351–L441`) accurately match `retrieve.ts` behavior (`evidenceItems`, `recordVectorTexts`, `RETRIEVAL_LIMITS`, `characterSlots`, `knownFacts`/`unawareFacts`, `foundPages`, `sendEmbeddings`).
  - **Minor staleness/omissions**: `read.md:14` lists `prepareRetrieval`, `retrieveLanes`, `RETRIEVAL_LIMITS`, `recordVectorTexts`, and `eventVectorTexts`, without mentioning `shareRecordEmbeddingAllowance` (`retrieve.ts:435`, called by `runner.ts:1618`) or `resolveRetainedCharacterLongTerm` (`retrieve.ts:1523`, called by `step.ts:505`) in the `Files` entry (the latter is documented later under `Prefix reuse and rebuilds`). `read.md` also does not note the `FLOW_TARGET` sentinel difference between `prepareRetrieval` (`L1774`) and `retrieveLanes` (`L1861`).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Partial extraction`**. Not because 1,901 lines is inherently bad, but because `retrieve.ts` has the highest 30-day churn in this group (31 commits) and mixes three independently evolving layers: embedding I/O/allowance state, page/slot/fragment/retained-profile assembly, and event/evidence/thread retrieval. Splitting along those two existing seams eliminates the type-only cycle with `dynamicItems.ts`, isolates the sole module-level mutable state (`jobAllowances`/`environmentAllowances`), and cuts parallel-edit collisions `[J]`.
- **Extractable Units**:
  1. `server/src/prompt/memory/structured/retrieveEmbeddings.ts` (~180L): Move `RecordAllowance`, `jobAllowances`, `environmentAllowances`, `shareRecordEmbeddingAllowance` (`L430–L442`), `unitCosine`, `bestSimilarities` (`L401–L428`), `sendEmbeddings` (`L450–L531`), and `recordVectorTexts` (`L905–L963`) + shared `pageVectorTexts(page, titles)` helper (also reused by `relatedPages`).
  2. `server/src/prompt/memory/structured/retrievePages.ts` (~580L): Move `PageReading`, `LineParts`, `ShownPage`, `RankedPage`, `PAGE_MATCHES`, `PAGE_MATCH_SCORES`, `RELATED_SECTIONS`, `knownFacts`, `unawareFacts`, `filterStructuredRelationships`, `relatedSections`, `entryMatches`, `relatedEntries`, `relationshipBody`, `leftOutSections`, `characterSlots`, `toPageLineEntry`, `characterFragments`, `lineParts`, `renderedPage`, `requiredPages`, `foundPages`, `relatedPages`, and `resolveRetainedCharacterLongTerm` (`L834–L898`, `L966–L1626`).
  3. Optional leaf type split (only if eliminating the `retrieve.ts <-> dynamicItems.ts` type-only cycle is desired): move `PlacedEvent` and `PageReading` into `lanes.ts` or keep `PageReading` in `retrievePages.ts` (note: `retrievePages.ts` still calls `dynamicItems.ts`, so moving `PageReading` into `lanes.ts` breaks the type cycle cleanly without duplicating types).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `prepareRetrieval` + `retrieveLanes` + `flowItems` + `rankEvents` + `evidenceItems` + `threadItems` together in `retrieve.ts`: `evidenceItems` shares `lexicalTerms`, `excerptOf`, `query`, and `RankedEvent` with `rankEvents`, and `retrieveLanes` coordinates pre-embedding `requiredPages` vs post-embedding `requiredPages(reading, factBest)`.
  - Keep `characterSlots` with `lineParts` and `characterFragments`: omission reason codes (`budget`, `empty`, `filtered`, `cold`, `not-matched`) must stay synchronized with exact rendering/filtering rules.
  - Keep `recordVectorTexts` in the same module as `sendEmbeddings` (or strictly sharing `pageVectorTexts`) so foreground warming and `relatedPages` never diverge on which hidden/suppressed records are skipped.
- **Proposed File & Directory Structure**:
  ```
  server/src/prompt/memory/structured/
    retrieve.ts              (~750L facade + orchestration + flow/events/evidence/threads)
    retrieveEmbeddings.ts    (~180L allowance WeakMaps, sendEmbeddings, recordVectorTexts)
    retrievePages.ts         (~580L page filtering, facts, slots, fragments, retained long-term)
  ```
  Matches sibling conventions (`placement.ts` / `placementState.ts`, `compact.ts` / `compactPreview.ts`) `[J]`.
- **Dependencies Before vs After**:
  - Before: `retrieve.ts` (val -> `dynamicItems.ts`), `dynamicItems.ts` (type -> `retrieve.ts`); `runner.ts`/`memoryTasks.ts`/`writer.ts`/`step.ts`/`routes/structuredMemory.ts` all import `retrieve.ts`.
  - After: `retrieve.ts` -> `retrieveEmbeddings.ts`, `retrievePages.ts` -> `dynamicItems.ts` (and `lanes.ts` if `PageReading`/`PlacedEvent` move there for a zero-cycle DAG). `retrieve.ts` re-exports moved public symbols so zero callers break.
- **Circular Dependency Prevention Strategy**: Keep `retrieveEmbeddings.ts` leaf (imports only `embeddings.ts`, `pages.ts`, `facts.ts`, `shared/structuredMemory.ts`, `eventVectorTexts` passed or in `lanes.ts`/small helper). Move `PageReading` & `PlacedEvent` type definitions into `lanes.ts` (already imported by both `retrieve.ts` and `dynamicItems.ts`) and use `import type` with explicit `.ts` extensions and erasable TS for Node type stripping (T1/T2).
- **Preserving Existing Public APIs**: Re-export `shareRecordEmbeddingAllowance`, `recordVectorTexts`, `resolveRetainedCharacterLongTerm`, `RETRIEVAL_LIMITS`, `PlacedEvent`, `PageReading`, `eventVectorTexts`, `lexicalTerms`, `readsAsPast`, `prepareRetrieval`, `retrieveLanes` from `retrieve.ts`. Zero breaking changes to `step.ts`, `runner.ts`, `memoryTasks.ts`, `writer.ts`, `routes/structuredMemory.ts`, or tests.
- **Phased Extraction Sequence**:
  1. Remove dangling comment at `L199` and extract `pageVectorTexts` locally inside `retrieve.ts` (tiny parity refactor). Add regression tests for `FLOW_TARGET` parity when `flowEvents === 0` (decide/lock intentional behavior first).
  2. Extract `retrieveEmbeddings.ts` and re-export `shareRecordEmbeddingAllowance` and `recordVectorTexts` from `retrieve.ts`.
  3. Move `PageReading` and `PlacedEvent` types to `lanes.ts` (type-only), update `dynamicItems.ts:68` to import from `./lanes.ts`, breaking the 44-file `inAnyEdgeSCC` edge for `retrieve.ts`.
  4. Extract `retrievePages.ts` and re-export `resolveRetainedCharacterLongTerm` from `retrieve.ts`.
  5. Update `docs/structure/structured-memory/read.md#files` with the new paths (keep `pnpm check:docs` green).
- **Tests to Reinforce Beforehand**:
  - `FLOW_TARGET` sentinel test for `prepareRetrieval` vs `retrieveLanes` when `targets.flow === 0 && settings.flowEvents === 0`.
  - Test verifying `allowance.remaining` behavior when `processor.addText` throws mid-round across two selection passes.
  - Direct unit test for `resolveRetainedCharacterLongTerm` when `withoutOldSections` is true and an `always` page switches to `auto` or vice versa.
- **Phase-by-Phase Verification Methods**: `pnpm check:changed`, `pnpm --silent test:agent memory/structured memoryTasks structuredMemoryRoutes`, `pnpm --silent test:agent --changed`, `pnpm check:tests`, and `pnpm check:docs` after doc updates (V1, V4, V8).
- **Anticipated Side Effects & Rollback Procedures**: Pure file moves + re-exports; main subtle risk is splitting `jobAllowances`/`environmentAllowances` WeakMaps (must remain a single module instance in `retrieveEmbeddings.ts`, never duplicated). Rollback is a clean single-PR `git revert` with zero schema/data impact.
- **Tradeoffs / Drawbacks of Separation**: Adds 2 sibling files and 2 extra import hops when tracing a full `selectMemory` pass from end to end; `retrievePages.ts` still shares `byCodePoint` and `RETRIEVAL_LIMITS` with `retrieve.ts` (or imports `RETRIEVAL_LIMITS` from `retrieve.ts` — keep constants in a leaf or pass explicitly to avoid `retrieve.ts <-> retrievePages.ts` value cycle).
- **Expected Agent Efficiency Gains** `[E]`: Agents fixing page-privacy/slot/fragment bugs read `retrievePages.ts` (~580L, ~6.5k tokens) instead of `retrieve.ts` (~1,901L, ~21.6k tokens) — ~70% token reduction on page-focused tasks. Embedding allowance tasks read `retrieveEmbeddings.ts` (~180L, ~2k tokens) — ~90% reduction.

### 11. Scoring Breakdown

| Dimension           | Category                    |     Max |  Score | Confidence | Evidence-based Rationale                                                                                                                                      |
| ------------------- | --------------------------- | ------: | -----: | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement |      25 |     14 | High       | 3 distinct sub-concerns (embedding I/O + WeakMaps, event/evidence/thread ranking, page/slot/fragment/retained verification) sharing one read contract.        |
| Necessity           | Change frequency & growth   |      20 |     13 | High       | `commits30d=31` (High band 12–15), `commits90d=52`, `net30d=+709`, `churn30d=1,747` `[M]`.                                                                    |
| Necessity           | Function complexity         |      15 |      7 | High       | `characterSlots` cyc=28/cog=57, 3 fns >100L; closure-inclusive `sendEmbeddings` cyc=22/cog=43 and `prepareRetrieval` cyc=36/cog=48 (Elevated band 6–9) `[M]`. |
| Necessity           | Dependencies & coupling     |      15 |      8 | High       | `fanOut=12`, `fanInProd=9`, `cochangeDistinct90d=210` (>=40, High band 6–9); no value SCC `[M]`.                                                              |
| Necessity           | Agent navigation cost       |      15 |      6 | High       | ~21.6k est. tokens (`[E]`, 15k–25k band 4–6), interleaved concerns force over-reading; guide `read.md` accurate aside from 2 minor `Files` omissions.         |
| Necessity           | File size                   |      10 |      3 | High       | 1,901L (1,500–1,999 band = 3) `[M]`.                                                                                                                          |
| **Necessity Total** |                             | **100** | **51** | **High**   | **Priority P3 (38–64, Risk 31 < 55)**                                                                                                                         |
| Risk                | Data consistency & loss     |      25 |      8 | High       | Read-only prompt selection (no DB writes); bugs can omit or leak `never`/secret facts into prompts (band 5–9).                                                |
| Risk                | Shared state & side effects |      20 |      8 | High       | 2 WeakMaps (`jobAllowances`, `environmentAllowances`) + `HypaProcesser` embedding I/O + `host.fence()` (band 8–11).                                           |
| Risk                | Lack of tests               |      20 |      3 | High       | 14 direct test files (307 cases, 15,608L) + indirect assemble/eval suites; minor edge gaps. Runtime coverage not measured.                                    |
| Risk                | Async & order dependencies  |      15 |      6 | Medium     | 8 async fns, 12 awaits, `host.fence()` barriers, pre-await allowance decrement, two-pass evidence reuse (band 6–9).                                           |
| Risk                | External API impact         |      10 |      4 | High       | `fanInProd=9` internal server callers; no public Plugin/HTTP wire schema change (band 3–4).                                                                   |
| Risk                | Circular dependency risk    |      10 |      2 | High       | Acyclic in value graphs; reverse type-only edge from `dynamicItems.ts:68` in 44-file `inAnyEdgeSCC` (band 2–3).                                               |
| **Risk Total**      |                             | **100** | **31** | **High**   |                                                                                                                                                               |
