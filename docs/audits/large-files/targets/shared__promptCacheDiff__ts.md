## `shared/promptCacheDiff.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **40 / 100** | **Risk**: **16 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                             | Value                                                                | Evidence                                |
| ---------------------------------- | -------------------------------------------------------------------- | --------------------------------------- |
| Total lines                        | 1,096 (code: 1,010 / comment: 69 / blank: 17)                        | `[M]` dossier JSON                      |
| Bytes / Est. tokens (`bytes/4`)    | 44,725 B / ~11,182 tokens                                            | `[M]` bytes / `[E]` tokens              |
| Named / callable functions         | 16 / 32 (4 > 50L, 3 > 100L, 2 > 200L)                                | `[M]` dossier JSON                      |
| Largest function                   | `analyzePromptCacheDiff` (277L, `shared/promptCacheDiff.ts:644-920`) | `[M]` source & dossier                  |
| Max cyclomatic / avg / sum         | 72 (`analyzePromptCacheDiff`, line 644) / 16.75 / 268                | `[M]` dossier JSON                      |
| Max cognitive / max nesting        | 114 (`normalizeWirePayload`, line 292) / 6                           | `[M]` dossier JSON                      |
| Imports (total: value / type-only) | 1 (1 value / 0 type-only)                                            | `[M]` dossier JSON                      |
| Exports (value / type)             | 5 / 12                                                               | `[M]` dossier JSON                      |
| Fan-in (prod / prod value / test)  | 2* / 2* / 1 (1,383L, 26 cases — _see §3 & §8!_)                      | `[M]` dossier JSON + source check       |
| Module mutable bindings / runes    | 0 / 0                                                                | `[M]` dossier JSON                      |
| Async functions / `await`          | 0 / 0                                                                | `[M]` dossier JSON                      |
| Repeated 8-line windows            | 8 (sample starts `[662, 691]`, `[762, 901]`)                         | `[M]` dossier JSON + verified in source |
| Static value SCC / Type-only SCC   | None / None (completely acyclic)                                     | `[M]` dossier JSON                      |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                      | Line range(s)                        | Key symbols                                                                                                                                                                                                                                                               | Approx. lines | Evidence |
| --------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------- |
| Public segment, alignment, diagnosis & token-breakdown types                                        | `shared/promptCacheDiff.ts:21-168`   | `PromptSegmentKind`, `PromptSegment`, `SegmentCacheStatus`, `AlignedSegmentRow`, `CacheBreakCause`, `CacheBreakDiagnosis`, `PromptCacheDiffResult`, `BaselinePrefixSplit`, `TokenizedPrefixSplit`, `CacheTokenEstimateSource`, `CacheTokenBreakdown`, `SnapshotDiffInput` | 148L          | `[M]`    |
| Canonical JSON + Gemini/generic part/content summarizers                                            | `shared/promptCacheDiff.ts:170-285`  | `isRecord`, `stableJson`, `summarizeGeminiPart`, `summarizeGenericContent`, `makeSegment`                                                                                                                                                                                 | 116L          | `[M]`    |
| Multi-provider wire-body normalizer (Gemini, Anthropic/OpenAI Chat, OpenAI Responses, raw fallback) | `shared/promptCacheDiff.ts:292-532`  | `normalizeWirePayload` (241L, cyc=51, cog=114, nesting=6)                                                                                                                                                                                                                 | 241L          | `[M]`    |
| Diff/heuristic helpers & root-cause/alignment analyzer                                              | `shared/promptCacheDiff.ts:534-920`  | `sameSegmentContent`, `breakpointsOutOfReach`, `firstCharAndLineDiff`, `detectLeadingTurnTrim`, `detectDynamicInsertion`, `minCacheTokensForModel`, `analyzePromptCacheDiff` (277L, cyc=72, cog=95, nesting=5)                                                            | 387L          | `[M]`    |
| Tokenizer prefix splitting, UTF-8-safe chunking & token breakdown estimation                        | `shared/promptCacheDiff.ts:927-1096` | `extractBaselinePrefixSplit`, `chunkTokenTexts`, `computeCacheTokenBreakdown` (104L, cyc=20, cog=20, nesting=3)                                                                                                                                                           | 170L          | `[M]`    |

Cohesion assessment `[J]`: Moderate entanglement — 4 distinct pure sub-concerns (wire-format normalization across 3 providers, diff/alignment heuristics, root-cause diagnosis, and token-breakdown math) packed into 1,096 dense code lines (`1,010` code / only `17` blank).

### 3. Internal Call Structure & External Dependencies

- **Internal call graph** `[M]`:
  - `summarizeGeminiPart` (passed by reference in `.map()` at `:352`, `:373`) -> `isRecord`, `stableJson`.
  - `summarizeGenericContent` -> `isRecord`, `stableJson`.
  - `normalizeWirePayload` -> `isRecord`, `summarizeGeminiPart`, `summarizeGenericContent`, `makeSegment`.
  - `detectLeadingTurnTrim` -> `sameSegmentContent`.
  - `analyzePromptCacheDiff` -> `normalizeWirePayload`, `sameSegmentContent`, `breakpointsOutOfReach`, `firstCharAndLineDiff`, `detectLeadingTurnTrim`, `detectDynamicInsertion`, `minCacheTokensForModel`.
  - `extractBaselinePrefixSplit`, `chunkTokenTexts`, and `computeCacheTokenBreakdown` are standalone exported leaf functions.
- **Fan-out (1 value import)** `[M]`: `./llm/usage.ts` (`cacheHitRate`, `reportsCacheRead`, `type MessageGenerationCost`, `type MessageTokenUsage`). Zero external deps.
- **Fan-in (effectively 1 real runtime prod caller)** `[M]`: Dossier lists 2 `fanInProd`, but `server/src/tests/fixtures/memory/structured/cacheDiagnostics.ts` is a test fixture! The **only** real runtime prod importer is `src/lib/Others/PromptCacheInspectorModal.svelte:42`.
- **SCC membership** `[M]`: Completely acyclic (`inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- Zero module-level mutable bindings, zero Svelte runes, zero DOM/fs/fetch/timer/console/HTML side effects (`[M]`). One `try/catch` around `JSON.parse` (`:311-323`). Pure deterministic transforms over redacted wire snapshots.

### 5. Async Processing, Execution Order & Data Consistency

- Completely synchronous (`asyncFnCount: 0`, `awaitCount: 0`) `[M]`.
- Diagnostic accuracy invariants `[M]`:
  - Separates body-estimated prefix sharing (`matched`, `matchedPrefixChars`, `cacheablePrefixTokens`) from provider-reported reads (`cacheHit`, `hitRate`, `actualCachedTokens`) via `reportsCacheRead`.
  - Excludes `meta` segment chars from `baselineTotalChars` (`:717`) and `extractBaselinePrefixSplit` (`:934`).
  - Only normalizes token breakdown against `baselineUsage.inputTokens` when single-call and non-truncated (`:1022-1025`).
- **Confirmed active bug still open in baseline** `[M]` (matches `docs/backlog/found-issues.md:451`, updated line numbers): When every target segment matches a prefix of a longer baseline (`targetSegments.length < baselineSegments.length`), `analyzePromptCacheDiff` emits `baselineSegments[prefixCount]` as `first_break` (`:835-843`), computes `restPair = Math.min(baselineSegments.length, targetSegments.length)` (`:845`, which equals `prefixCount`), and then the `trimmed` loop `for (let i = restPair; i < baselineSegments.length; i++)` (`:863-870`) emits `baselineSegments[prefixCount]` a **second time** as `trimmed`. This duplicates the row in the inspector and double-counts its text as invalidated in `extractBaselinePrefixSplit`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- `[M]` Dossier git stats (baseline `433a985e0`):
  - **30d**: 5 commits (`+1,172 / -76`, net `+1,096`, churn `1,248`)
  - **90d**: 5 commits (`+1,172 / -76`, net `+1,096`, churn `1,248`)
  - **100c**: 0 commits
  - **Last commit**: `2026-12-23T00:43:09+09:00` (`3e5af7994`)
  - **Distinct co-changed files (90d)**: `60`
- **Top co-changes (90d)** `[M]`: `shared/tests/promptCacheDiff.test.ts` (5), `src/lang/en.ts` (4), `src/lang/ko.ts` (4), `src/lib/Others/PromptCacheInspectorModal.svelte` (4), `src/lib/Others/PromptCacheInspectorModal.test.ts` (4), `server/src/routes/promptSnapshots.ts` (3), `server/src/tests/promptSnapshots.test.ts` (3), `docs/structure/diagnostics.md` (2), `server/src/prompt/{assemble,runner}.ts` (2), `shared/llm/usage.ts` (2), `shared/promptSnapshots.ts` (2).
- Interpretation `[J]`: Brand-new file landed in the last few days (all 5 commits in 30d). The high `net30d=+1,096` triggers the rubric's High band (`net30d >= 1000`), though it reflects initial creation rather than sustained long-term churn.

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified internal duplication (`internalDuplicates8Line: 8` windows)** `[M]`:
  - `shared/promptCacheDiff.ts:660-673` (`missing_wire_body`) vs `:689-702` (`no_baseline` / `below_min_tokens`) repeat the exact 10-line `diagnosis: { cacheHit, hitRate, firstBreakRowIndex: null, firstBreakLabel: null, trimmedTurns: 0, matchedPrefixChars: 0, baselineTotalChars: 0, invalidatedShare: 0, elapsedMs: null, minCacheTokens }` object literal.
  - `shared/promptCacheDiff.ts:763-780` (Case A matched prefix) vs `:902-919` (Case B diverged) repeat the same `return { baselineSegments, targetSegments, rows, diagnosis: { ... } }` boilerplate. A small `buildDiagnosis(...)` helper removes all 8 repeated windows.
- **Inconsistent JSON canonicalization** `[M]`: `functionCall`, `functionResponse`, `tool_use`, and fallback blocks use `stableJson` (`:207, 212, 223, 238, 267, 272, 277`), whereas all three `tools` serializers (`:353, 407, 487`) use raw `JSON.stringify(tools, null, 2)`.
- **Subtle status label quirk** `[M]`: At `:1028-1039` (`diagnosis.firstBreakRowIndex === null`), `computeCacheTokenBreakdown` returns `estimateSource: "exact_zero"` even when `cacheablePrefixTokens` is `null` (multi-call baseline with no `tokenizedSplit`).
- **Unreferenced private top-level declarations**: 0 `[M]` (`summarizeGeminiPart` is called via `.map()` at `:352` and `:373`).
- **Previously audited issue status** `[M]`:
  - `W3-D18` (`docs/reports/audits/codebase/static-audit-2026-12-20.md:407`, `detectLeadingTurnTrim` non-turn prefix misclassification) appears **already fixed** at `shared/promptCacheDiff.ts:580-587` (guards `kind !== "turn"` and compares turn-only indices).
  - `docs/backlog/found-issues.md:451` (duplicate `first_break` + `trimmed` row at lines `845-870`) is **still live**.
  - Repo audit notes also flag `minCacheTokensForModel` (`:625-638`, hardcoded 2048/1024; `mistake-sweeps-2026-12-24/p3-count-or-price-wrong.md:67`) and missing Claude no-`cache_control` cause (`p3-other.md:175`).

### 8. Test Coverage & Regression Risks

- Runtime line/branch coverage not measured (no coverage run in scope).
- **Direct test suite — IMPORTANT dossier adjustment** `[M]`: Dossier counts 1,383L / 26 cases in `shared/tests/promptCacheDiff.test.ts`, **but lines 1–772 test `shared/llm/usage.ts`**. Only **`describe("shared/promptCacheDiff...")` at lines 773–1383 (~611L, exactly `12` `it()` cases)** tests `shared/promptCacheDiff.ts`!
- **Covered cases (12 `it` blocks)** `[M]`: Gemini clean hit, system edit offset/line, sliding-window leading turn trim, system change beating simultaneous trim, surviving turns paired across interleaved system msgs, `thoughtSignature` change + TTL miss, Anthropic `cache_control` move / hit-only-from-usage / out-of-reach markers, `extractBaselinePrefixSplit`, `chunkTokenTexts`, and `computeCacheTokenBreakdown`.
- **Untested risky/important branches** `[J]`:
  - Target strictly shorter prefix of baseline (where the live duplicate-row bug at `:845-870` triggers!).
  - OpenAI Responses API (`parsed.input` / `parsed.instructions` at `:481-518`).
  - Anthropic `tool_use`, `tool_result`, `thinking`, `image_url`/`input_image`/`image` blocks (`:247-279`).
  - `model_changed`, `tools_changed`, `dynamic_injection`, `missing_wire_body`, `no_baseline` + `below_min_tokens`, non-JSON truncated raw body fallback.
  - `computeCacheTokenBreakdown` `exact_zero` with null `cacheablePrefixTokens`.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- Est. token size: ~11,182 tokens (`[E]`, `44,725 / 4`), fits in one read, though `1,010` dense code lines with two 240–280L functions make targeted edits slower (`[J]`).
- **Owning guide check (`docs/structure/diagnostics.md`)** `[M]`:
  - `diagnostics.md:48-51` accurately summarizes `analyzePromptCacheDiff` (kind/role/text comparison, `cache_control` moving, `context_trimmed`, earlier model/tool/system wins, `matched` / `cacheablePrefixTokens` estimates, `cache_hit`, `prefix_matched`, `cache_breakpoint_changed`).
  - Partial coverage: omits `normalizeWirePayload`, `extractBaselinePrefixSplit`, `chunkTokenTexts`, `computeCacheTokenBreakdown`, and the remaining causes (`thought_signature_changed`, `dynamic_injection`, `below_min_tokens`, `ttl_or_provider_miss`).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Partial extraction`**. Because `shared/promptCacheDiff.ts` has **only 1 real runtime prod caller** (`PromptCacheInspectorModal.svelte`) and 0 SCC/persistence risk, it is one of the safest, cleanest refactoring candidates in `shared/`. First fix the live duplicate-row bug (`:845-870`) with a regression test, then split provider wire normalization from diff analysis/diagnosis and token breakdown math so adding a provider format or cache cause never touches a 277L/241L monolith.
- **Extractable Units**:
  1. `shared/promptCache/normalize.ts` — `isRecord`, `stableJson`, `summarizeGeminiPart`, `summarizeGenericContent`, `makeSegment`, plus per-provider helpers (`normalizeGeminiPayload`, `normalizeChatMessagesPayload`, `normalizeResponsesPayload`) called by `normalizeWirePayload` (`:170-532`).
  2. `shared/promptCache/tokens.ts` — `extractBaselinePrefixSplit` (`:927-958`), `chunkTokenTexts` (`:964-986`), `computeCacheTokenBreakdown` (`:993-1096`), and related types (`BaselinePrefixSplit`, `TokenizedPrefixSplit`, `CacheTokenEstimateSource`, `CacheTokenBreakdown`).
  3. **In-file cleanup of `shared/promptCacheDiff.ts`** — keep types + `analyzePromptCacheDiff`, extract `buildDiagnosis` (eliminates all 8 duplicate 8-line windows), `alignLeadingTrimRows`, and `alignDirectDivergenceRows` (fixing `:863` to `Math.max(restPair, prefixCount + 1)`), and `classifyDivergenceCause`.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `sameSegmentContent` and `CacheBreakCause` classification coupled with the alignment result types in `shared/promptCacheDiff.ts` (avoid spreading diagnosis rules across extra files).
  - Do **not** pull `minCacheTokensForModel` into `server/` — keep it in `shared/` (if later unifying with `WRITER_CACHE_FLOORS` per the 2026-12-24 audit, move that table into `shared/llm/` so browser + server both import it).
- **Proposed File & Directory Structure**:
  ```text
  shared/
    promptCacheDiff.ts        (facade: re-exports all 5 value / 12 type exports + analyzePromptCacheDiff & alignment helpers)
    promptCache/
      normalize.ts            (wire-body parsers: Gemini, Anthropic/OpenAI Chat, OpenAI Responses, raw fallback)
      tokens.ts               (extractBaselinePrefixSplit, chunkTokenTexts, computeCacheTokenBreakdown)
    tests/
      promptCacheDiff.test.ts (existing; later optionally split shared/llm/usage tests to shared/llm/tests/usage.test.ts)
  ```
- **Dependencies Before vs After**:
  - Before: `promptCacheDiff.ts` -> `shared/llm/usage.ts`.
  - After: `promptCache/normalize.ts` -> (0 internal deps!); `promptCache/tokens.ts` -> `shared/llm/usage.ts` + `import type` from `../promptCacheDiff.ts` (or leaf types in `normalize.ts`); `promptCacheDiff.ts` -> `./promptCache/{normalize,tokens}.ts` + `./llm/usage.ts`. To keep even type-only edges strictly acyclic, place `PromptSegment` & `AlignedSegmentRow` / `CacheBreakDiagnosis` types in `normalize.ts` or keep `tokens.ts` importing shared types from a leaf `shared/promptCache/types.ts` (wait — 2 files is cleaner: pass minimal structural type or keep `extractBaselinePrefixSplit` inside `promptCacheDiff.ts` and leave `tokens.ts` with 0 imports from `promptCacheDiff.ts`!).
- **Circular Dependency Prevention Strategy**: Put `extractBaselinePrefixSplit` in `promptCacheDiff.ts` (it's 32L and reads `PromptCacheDiffResult`), so `promptCache/normalize.ts` has 0 internal imports and `promptCache/tokens.ts` imports only `../llm/usage.ts` + `import type` `CacheBreakDiagnosis` (or keep `tokens.ts` receiving only `diagnosis: Pick<CacheBreakDiagnosis, "cause" | "hitRate" | "firstBreakRowIndex" | "baselineTotalChars" | "invalidatedShare">`). Zero cycles of any kind!
- **Preserving Existing Public APIs**: `shared/promptCacheDiff.ts` re-exports all 5 functions and 12 types unchanged. Zero consumer edits required.
- **Phased Extraction Sequence**:
  1. **Bugfix PR (independent)**: Fix `for (let i = Math.max(restPair, prefixCount + 1); ...)` at `:863` + add regression test (target strict prefix of baseline).
  2. **Test expansion PR**: Add tests for OpenAI Responses API, `tool_use`/`tool_result`/`image`, `model_changed`, `tools_changed`, `dynamic_injection`, `missing_wire_body`, `no_baseline` + `below_min_tokens`, malformed JSON raw fallback.
  3. **Extraction PR**: Extract `shared/promptCache/normalize.ts` + `shared/promptCache/tokens.ts` and introduce `buildDiagnosis` / `alignLeadingTrimRows` / `alignDirectDivergenceRows` / `classifyDivergenceCause` inside `promptCacheDiff.ts`.
  4. **Docs PR**: Update `docs/structure/ownership.json` glob (line 894) and `docs/structure/diagnostics.md`.
- **Tests to Reinforce Beforehand**: All missing branches listed in §8, especially the strict-prefix duplicate-row bug.
- **Phase-by-Phase Verification Methods**: `pnpm check:changed`, `pnpm --silent test:agent shared/tests/promptCacheDiff.test.ts src/lib/Others/PromptCacheInspectorModal.test.ts server/src/tests/promptSnapshots.test.ts server/src/tests/sharedImports.test.ts`, plus `pnpm --silent test:agent --changed` and `pnpm check:docs` for the docs PR.
- **Anticipated Side Effects & Rollback Procedures**: Very low risk (1 real UI caller, pure functions, 0 persistence). Revert any phase cleanly via single commit. Note: do NOT change `JSON.stringify(tools, null, 2)` to `stableJson` silently inside the extraction PR — if desired, make it its own behavioral PR with a test.
- **Tradeoffs / Drawbacks of Separation**: Adds 2 files + a `shared/promptCache/` folder for a module with only 1 prod consumer (mild extra file hops when reading end-to-end). Worthwhile _only_ because `normalizeWirePayload` (241L, cog=114) and `analyzePromptCacheDiff` (277L, cyc=72) are already large and provider formats are likely to grow.
- **Expected Agent Efficiency Gains**: Agents fixing a Gemini/OpenAI/Anthropic wire-parsing quirk read `normalize.ts` (~4k est. tokens) instead of ~11.2k tokens; agents editing diff classification read `promptCacheDiff.ts` (~5k est. tokens) (`[E]`).

### 11. Scoring Breakdown

| Dimension           | Category                        | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                                     |
| ------------------- | ------------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Necessity           | 1. Responsibility entanglement  | 25      | 11     | High       | `[J]` 4 distinct sub-concerns (multi-provider wire normalizer, diff alignment, diagnosis classification, token chunking/breakdown). Band 10–14.                                                              |
| Necessity           | 2. Change frequency & growth    | 20      | 12     | High       | `[M]` `net30d=+1,096` triggers rubric's `>=1000` High band (12–15); caveat: newly added file (`commits30d=5`, `commits90d=5`).                                                                               |
| Necessity           | 3. Function complexity          | 15      | 10     | High       | `[M]` `analyzePromptCacheDiff` 277L cyc=72 cog=95; `normalizeWirePayload` 241L cyc=51 cog=114 nesting=6; `computeCacheTokenBreakdown` 104L (3 leaf fns > 100L; `maxCognitive=114` in 111–250 band).          |
| Necessity           | 4. Dependencies & coupling      | 15      | 1      | High       | `[M]` `fanOut=1`, effective runtime `fanInProd=1` (+ 1 test fixture), 0 cycles, `cochangeDistinct90d=60`. Band 0–2.                                                                                          |
| Necessity           | 5. Agent navigation cost        | 15      | 4      | High       | `[E]`/`[J]` ~11,182 est. tokens, dense 1,010 code lines, two 240–280L fns, partial `diagnostics.md` description.                                                                                             |
| Necessity           | 6. File size                    | 10      | 2      | High       | `[M]` 1,096 lines (1,000–1,499 band).                                                                                                                                                                        |
| **Necessity Total** |                                 | **100** | **40** | **High**   | `11 + 12 + 10 + 1 + 4 + 2 = 40`.                                                                                                                                                                             |
| Risk                | 1. Data consistency & loss risk | 25      | 3      | High       | `[J]` Pure read-only diagnostics on redacted snapshots; zero persistent mutation. Band 0–4.                                                                                                                  |
| Risk                | 2. Shared state & side effects  | 20      | 0      | High       | `[M]` 0 mutable bindings, 0 runes, 0 I/O or DOM calls.                                                                                                                                                       |
| Risk                | 3. Lack of tests                | 20      | 10     | High       | `[M]` Only 12 `it()` cases actually test `promptCacheDiff.ts` (lines 773–1383; lines 1–772 test `usage.ts`); OpenAI Responses, tool/image blocks, several causes, and strict-prefix bug untested. Band 8–11. |
| Risk                | 4. Async & order dependencies   | 15      | 0      | High       | `[M]` Pure synchronous (`awaitCount=0`).                                                                                                                                                                     |
| Risk                | 5. External API impact          | 10      | 3      | High       | `[M]` 1 real runtime caller (`PromptCacheInspectorModal.svelte`) + 1 test fixture; no HTTP/Plugin/persisted contract. Band 3–4.                                                                              |
| Risk                | 6. Circular dependency risk     | 10      | 0      | High       | `[M]` Completely acyclic (not in any SCC).                                                                                                                                                                   |
| **Risk Total**      |                                 | **100** | **16** | **High**   | `3 + 0 + 10 + 0 + 3 + 0 = 16`.                                                                                                                                                                               |
