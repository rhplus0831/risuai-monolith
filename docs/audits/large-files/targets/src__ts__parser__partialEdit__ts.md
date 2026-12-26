## `src/ts/parser/partialEdit.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Keep as is`
- **Priority**: `P4`
- **Necessity**: **31 / 100** | **Risk**: **19 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

Baseline commit `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` (dossier + direct file reads).

| Metric                          | Value                                                                                                                                                                                     | Tag           |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Total lines                     | 1,058 (`code`: 918, `comment`: 64, `blank`: 76)                                                                                                                                           | `[M]`         |
| Bytes / est. tokens (`bytes/4`) | 36,206 bytes / ~9,052 tokens                                                                                                                                                              | `[M]` / `[E]` |
| Callables / named functions     | 37 callables / 22 named functions                                                                                                                                                         | `[M]`         |
| Max function length             | `findAllOriginalRangesFromText` — 396L (`L535–930`); `stripInlineMarkup` — 143L (`L310–452`); >50L: 5, >100L: 2, >200L: 1                                                                 | `[M]`         |
| Max cyclomatic complexity       | 77 (`findAllOriginalRangesFromText`, `L535`); avg 12.14, sum 267 (`stripInlineMarkup`: 57)                                                                                                | `[M]`         |
| Max cognitive complexity        | 201 (`findAllOriginalRangesFromText`, `L535`; `stripInlineMarkup`: 109)                                                                                                                   | `[M]`         |
| Max nesting depth               | 6                                                                                                                                                                                         | `[M]`         |
| Imports (value / type)          | 1 (`./assetSearch` `boundedDistance`, value / 0 type)                                                                                                                                     | `[M]`         |
| Exports (value / type)          | 4 value (`findAllOriginalRangesFromText`, `findAllOriginalRangesFromHtml`, `replaceRange`, `EDITABLE_BLOCK_SELECTORS`) / 3 type (`RangeResult`, `RangeResultWithContext`, `MatchingMode`) | `[M]`         |
| Fan-in (prod / test)            | 1 prod (`src/lib/ChatScreens/PartialEditController.svelte`) / 1 test (`src/ts/parser/tests/partialEdit.test.ts`, 326L, 24 cases)                                                          | `[M]`         |
| Module mutable bindings         | 0 (`svelteRunesTotal`: 0)                                                                                                                                                                 | `[M]`         |
| Async functions / `await` count | 0 / 0 (100% synchronous)                                                                                                                                                                  | `[M]`         |
| Side-effect indicators          | 0 `fetch`, 0 timers, 0 `storageDom`, 0 `fs`, 0 `console`, 0 `try/catch`, 0 `unsafeHtml`, 0 `todoFixme`                                                                                    | `[M]`         |
| Duplicate 8-line windows        | 6 (`L607/772/861/922` sort+dedup+slice; `L715/725` CBS accept; `L771/860` guard; `L824/891` refine loop)                                                                                  | `[M]`         |
| Unreferenced private top-level  | 0                                                                                                                                                                                         | `[M]`         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                                                         | Line Range(s) | Key Symbols                                                                                                                                           | Approx. Lines | Tag   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Public types & tuning constants                                                                                                                        | `L26–57`      | `CONFIDENCE_EPSILON`, `RangeResult`, `RangeResultWithContext`, `MatchingMode`, `MAX_RESULTS`, `ANCHOR_MAX_SPANS`, `FUZZY_MAX`, `CUTOFF`, `BIGRAM_MAX` | 32            | `[M]` |
| In-place DOM block text extraction (avoids reloading media)                                                                                            | `L60–79`      | `blockText`                                                                                                                                           | 20            | `[M]` |
| Two-stage position-mapped normalization (`{{ruby::A::B}}` → `A(B)`, CRLF, quotes/dashes, NBSP/ideographic space, zero-width strip, ellipsis expansion) | `L90–232`     | `transformCBSPatterns`, `normalizeText`, `normalizeWithMap`                                                                                           | 143           | `[M]` |
| Bigram Dice + prefix/suffix blended similarity scoring                                                                                                 | `L234–304`    | `BigramProfile`, `buildBigramProfile`, `diceFromProfiles`, `prefixSuffixScore`, `bigramSimilarity`                                                    | 71            | `[M]` |
| Inline markup stripping & CBS literal-bigram precision (for anchor interior scoring)                                                                   | `L310–529`    | `stripInlineMarkup`, `computeCbsPrecision`                                                                                                            | 220           | `[M]` |
| 4-stage matching pipeline (exact → anchor head/tail → fuzzy Levenshtein → bigram sliding window + `delete` line snapping)                              | `L535–930`    | `findAllOriginalRangesFromText` (+ inner `mapBack`, `addContext`, `deduplicateByRange`, `addApproximateMatch`)                                        | 396           | `[M]` |
| Public HTML entry point, bounds-checked string replace, line/context extraction & hover selector list                                                  | `L936–1058`   | `findAllOriginalRangesFromHtml`, `replaceRange`, `calculateLineNumber`, `extractContext`, `EDITABLE_BLOCK_SELECTORS`                                  | 123           | `[M]` |

Single cohesive domain (rendered message text → source markdown character ranges) with clean sequential pipeline stages `[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal call graph** `[M]`: `findAllOriginalRangesFromHtml` → `blockText` + `findAllOriginalRangesFromText` → `{ normalizeWithMap, buildBigramProfile, diceFromProfiles, bigramSimilarity, stripInlineMarkup, computeCbsPrecision, calculateLineNumber, extractContext }`. `normalizeWithMap` → `transformCBSPatterns` + `normalizeText`.
- **Fan-out (1 file)** `[M]`: `src/ts/parser/assetSearch.ts` (`boundedDistance` only — pure UTF-16 distance helper). Zero external npm dependencies.
- **Fan-in (prod)** `[M]`: Single consumer — `src/lib/ChatScreens/PartialEditController.svelte:2,193–199,512,514,634,710`.
- **SCC membership** `[M]`: Completely acyclic leaf module (`inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Zero module mutable state, zero reactivity, zero I/O, zero timers, zero mutations** `[M]`.
- **Read-only DOM access**: `blockText` (`L60–79`) traverses an already-mounted `Element`'s `childNodes` reading `nodeType`, `matches`, and `textContent` in place specifically to avoid cloning nodes (which would reload media).
- **`S1` sanitization applicability check** `[M]`: **Not applicable.** `partialEdit.ts` performs **no** HTML rendering, **no** `DOMPurify` calls, **no** `innerHTML` assignments, and **no** security sanitization. `stripInlineMarkup` (`L310–452`) strips markdown/HTML syntax solely in memory to score interior bigram similarity against plain text, never to produce HTML for DOM insertion. Output is plain `{ start, end }` integer offsets consumed by `replaceRange` (`L950–956`) to edit raw markdown source text.

### 5. Async Processing, Execution Order & Data Consistency

- **100% synchronous** (`0` async, `0` awaits, `0` timers) `[M]`.
- **Deterministic work bounds** `[M]`: Anchor pairing caps work by span count (`ANCHOR_MAX_SPANS = 4000`) and span chars (`ANCHOR_MAX_SPAN_CHARS = 1_000_000`) rather than wall-clock time (`L675–686`), sorting by `lenDelta` then `headPos` for deterministic output. Fuzzy caps at `FUZZY_MAX = 500` and `CUTOFF = 20`; bigram caps at `BIGRAM_MAX = 2000`.
- **Data consistency guardrails** `[M]`:
  - `mapBack` (`L547–557`) rejects non-finite or empty ranges (`end <= start`).
  - `replaceRange` (`L950–956`) returns `original` unchanged if bounds are non-finite, negative, reversed, or past `original.length`.
  - Anchor confidence is capped at `0.94` (`L737`), deliberately below `PartialEditController.svelte`'s `0.95` auto-proceed threshold so ambiguous anchor matches force user review `[M]`/`[J]`.
  - In `PartialEditController.svelte:512`, dragged selections always pass mode `"edit"` even for deletions, reserving `"delete"` line-boundary snapping (`L786–795`) strictly for whole-block deletions (`docs/structure/cbs-rendering/display.md:128–131`).
- **Residual correctness risk**: A wrong range returned by `findAllOriginalRangesFromText` can cause user edits/deletions to target the wrong passage in a persisted chat message (mitigated by the controller's `0.95` threshold, chooser modal, delete confirmation dialog, and server-side `TextEditExpectation`).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Stats** `[M]`: `commits30d: 5`, `+528 / -228`, `net30d: +300`, `churn30d: 756`; `commits90d: 7`, `+560 / -239`, `net90d: +321`, `churn90d: 799`; `commits100c: 0`. Last commit `b865c012a` (`2026-12-25T03:15:23+09:00`).
- **Top co-changed files (90d; 34 distinct total)** `[M]`: `src/ts/parser/tests/partialEdit.test.ts` (5), `src/lib/ChatScreens/PartialEditController.svelte` (4), `src/lib/ChatScreens/PartialEditController.test.ts` (4), `docs/structure/cbs-rendering/display.md` (2), `docs/structure/cbs-rendering.md` (2), plus single-count sweep commits (`f9ec5ccf6` touched `stableDiff.ts`, `command.ts`, `characters.ts`, etc.).
- **Conflict risk** `[J]`: Low. Only co-changes tightly with its own test and single controller.

### 7. Duplication, Dead Code & Over-Abstraction

- **Dossier anomalies verified** `[M]`: `internalDuplicates8Line.totalRepeatedWindows: 6`, `unreferencedPrivateTopLevel: []`. Every reported window is genuinely duplicated inside `findAllOriginalRangesFromText`:
  1. **4× identical sort + dedup + slice exit block**: `L607–615` (after exact), `L772–780` (after anchor), `L861–869` (after fuzzy), `L922–930` (after bigram). A 10-line local `finalizeResults(results)` helper eliminates all 4 copies.
  2. **2× identical CBS-precision acceptance branch**: `L715–721` (`plMiddle.length < 2`) and `L725–731` (`else`) inside anchor scoring — differs only in the primary condition (`sim >= 0.7` vs `sim >= 0.65 && middleDice >= 0.5`).
  3. **2× nearly identical coarse-scan + neighborhood-refinement loop**: fuzzy (`L824–845`) vs bigram (`L891–911`) — same `refinedPositions` ± `Math.floor(step / 2)` pattern.
- **No dead code or over-abstraction** `[J]`.

### 8. Test Coverage & Regression Risks

**Runtime line/branch coverage not measured (no coverage run in scope).**

- **Direct test file** `[M]`: `src/ts/parser/tests/partialEdit.test.ts` (326L, 24 cases):
  - Occurrences (5): two identical on one line, different lines, rendered HTML blocks, ruby & media blocks, cap at 10.
  - Ellipsis (2+): ASCII dots vs typographic ellipsis, full ruby source retention.
  - Anchor pairing & fuzzy cutoff (9): paragraph 3 shared opening, inner span, emphasis fallthrough, unrelated interior rejected, long links & CBS macros, unclosed brackets/repeated emphasis no-stall, repeated tail full span, two identical emphasis paragraphs `< 0.95`, 220-char unmatched rejected.
  - Fallback bounds (3): fuzzy distance 20 vs 21 bigram fallback, bigram window at 2,000 chars, delete line snapping.
  - Non-existent ranges (zero-width selection/source, invalid `replaceRange` NaN/Infinity/negative/reversed/past-end + insert/full-replace).
  - Repetitive message anchor limits (4,000 spans and 1,000,000 source chars).
- **Indirect tests verified via `rg`** `[M]`:
  - `src/lib/ChatScreens/PartialEditController.test.ts` (25 `it` cases): block hover, translation writes, occurrence targeting (edit/delete 2nd identical block, drag ending in ellipsis, block-delete paragraph 3, long-block approximate delete question, identical emphasis chooser), retained paragraph edits, dialog hover hide, shared document listener.
  - `src/lib/ChatScreens/tests/PartialEditControllerIme.test.ts` (`it.each` keyboard shortcuts).
  - `src/lib/ChatScreens/Chat.draft.test.ts` (exercises `openPartialEditorDraft` integration).
- **Minor untested edge cases** `[J]`:
  - `extractContext` (`L970–1041`): empty-line skipping, 200-char `...` truncation at both ends, line-0 boundary.
  - `computeCbsPrecision` (`L506–515`): `total === 0` fallback (single-char / pure-macro literal segments).
  - `stripInlineMarkup` (`L310–452`): escaped punctuation, standalone `*`, snake_case `_` preservation, nested `[text](url)` with `![img](url)`.
  - `normalizeText` (`L142–222`): typographic quotes/dashes, NBSP, ideographic space `U+3000`, standalone `\r`.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost** `[E]`/`[M]`: ~9,052 est. tokens (36,206 bytes) — fits cleanly in a **single** `read_file` call (< 46 KB limit), zero reactivity, zero external I/O. Only internal nesting inside `findAllOriginalRangesFromText` (396L, `cyc=77`, `cog=201`) slows reasoning during matching-bug fixes.
- **Owning structure guide checked** `[M]`: `docs/structure/cbs-rendering/display.md` (`### Other parsers and editors`, `L51–55`; `### Partial edits`, `L112–145`; `## Tests`, `L241–271`).
- **Guide accuracy** `[M]`: Highly accurate — matches `blockText`, `0.95` threshold, `maxSpanLen`, `stripInlineMarkup`, `bigramSimilarity`, `computeCbsPrecision`, `FUZZY_MAX=500`, `CUTOFF=20`, `BIGRAM_MAX=2000`, `"edit"` vs `"delete"` mode behavior, and `PartialEditController` shared document listeners.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Keep as is` (`P4` — do **NOT** split into multiple files). At 1,058L (~9k tokens), completely pure, synchronous, acyclic, with `fanOut=1`, `fanInProd=1`, and an accurate guide, creating multiple files would add cross-file indirection with zero architectural benefit. Instead, if a future PR modifies matching behavior, perform a small **in-file** cleanup to eliminate the verified duplication and drop `findAllOriginalRangesFromText`'s `cyc=77 / cog=201`!
- **Extractable Units (In-File Private Functions Only, Not New Files)**:
  - `finalizeResults(results)` replacing the 4× identical blocks (`L607–615`, `L772–780`, `L861–869`, `L922–930`).
  - `matchExactStage`, `matchAnchorStage`, `matchFuzzyStage`, `matchBigramStage` extracted as module-private helpers beside `findAllOriginalRangesFromText` (so the public entry point becomes a crisp ~30L pipeline orchestrator).
  - Unify the 2× CBS-precision fallback (`L713–732`) into one clean `if (!accepted)` block after the primary condition.
  - Optional `refineCandidates(...)` helper shared by fuzzy (`L824–845`) and bigram (`L891–911`).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `transformCBSPatterns` + `normalizeText` + `normalizeWithMap` together — their index-mapping invariant (every normalized UTF-16 unit maps back to an exact source offset, including all 3 dots of `\u2026`) is fragile and tested as one contract.
  - Keep `blockText`, `EDITABLE_BLOCK_SELECTORS`, `replaceRange`, and matching stages in one file (`src/ts/parser/partialEdit.ts`) so `PartialEditController.svelte` keeps a single import edge.
- **Proposed File & Directory Structure**: Unchanged (`src/ts/parser/partialEdit.ts` stays a single file).
- **Dependencies Before vs After**: Identical (`./assetSearch` → `partialEdit.ts` ← `PartialEditController.svelte`).
- **Circular Dependency Prevention Strategy**: Already acyclic leaf; keep it that way.
- **Preserving Existing Public APIs**: Zero signature changes to `findAllOriginalRangesFromText`, `findAllOriginalRangesFromHtml`, `replaceRange`, `EDITABLE_BLOCK_SELECTORS`, `RangeResult`, `RangeResultWithContext`, `MatchingMode`.
- **Phased Extraction Sequence**: No proactive refactor needed (`P4`). Opportunistically during the next `partialEdit.ts` bug fix: (1) add edge tests for `extractContext`/`computeCbsPrecision`/`stripInlineMarkup`, (2) deduplicate `finalizeResults` + CBS accept branch, (3) optionally hoist stage helpers within the same file.
- **Tests to Reinforce Beforehand**: `extractContext` truncation/empty lines, `computeCbsPrecision` `total === 0`, `stripInlineMarkup` escapes/snake_case/standalone `*`, and `normalizeText` typographic chars.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`
  - `pnpm --silent test:agent src/ts/parser/tests/partialEdit.test.ts src/lib/ChatScreens/PartialEditController.test.ts src/lib/ChatScreens/tests/PartialEditControllerIme.test.ts src/lib/ChatScreens/Chat.draft.test.ts`
- **Anticipated Side Effects & Rollback Procedures**: Pure internal refactor; preserve exact tie-breaking order (`CONFIDENCE_EPSILON`, `lenDelta`, `headPos`, `start`). Revert single PR if any regression appears.
- **Tradeoffs / Drawbacks of Separation**: Splitting into multiple files would increase file count and agent hops for a file that already fits in one 9k-token read. In-file decomposition gives 100% of the readability gain with 0% of the fragmentation cost.
- **Expected Agent Efficiency Gains** `[E]`: Total read cost stays ~8.5–9k tokens (1 call); in-file cleanup mainly cuts reasoning/bug-fix time inside `findAllOriginalRangesFromText` by reducing `cog` from `201` to ~40–60 per stage helper.

### 11. Scoring Breakdown

| Dimension     | Category                       | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                                                                 |
| ------------- | ------------------------------ | ------- | ------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity     | Responsibility entanglement    | 25      | 9      | High       | Single cohesive domain (rendered text → source markdown ranges) with 4 closely related internal stages sharing one contract. Band 5–9. `[M]`/`[J]`                                                                                       |
| Necessity     | Change frequency & growth rate | 20      | 4      | High       | `commits90d=7`, `commits30d=5`, `commits100c=0` (Moderate 4–7 low end). `[M]`                                                                                                                                                            |
| Necessity     | Function complexity            | 15      | 11     | High       | `findAllOriginalRangesFromText` (`L535–930`, 396L, `cyc=77`, `cog=201`, `nesting=6`), `stripInlineMarkup` (`L310–452`, 143L, `cyc=57`, `cog=109`). High band (10–12). `[M]`                                                              |
| Necessity     | Dependencies & coupling        | 15      | 2      | High       | Pure leaf: `fanOut=1` (`./assetSearch`), `fanInProd=1` (`PartialEditController.svelte`), acyclic, `cochangeDistinct90d=34`. `[M]`                                                                                                        |
| Necessity     | Agent navigation cost          | 15      | 3      | High       | ~9,052 est. tokens (36 KB, single read!), clean sequential pipeline, accurate guide (`cbs-rendering/display.md`). `[M]`/`[E]`                                                                                                            |
| Necessity     | File size                      | 10      | 2      | High       | 1,058 lines (1,000–1,499 band). `[M]`                                                                                                                                                                                                    |
| **Necessity** | **Total**                      | **100** | **31** | **High**   | **P4 (Necessity < 38 AND Verdict = `Keep as is`).**                                                                                                                                                                                      |
| Risk          | Data consistency & loss risk   | 25      | 10     | High       | No direct persistence, but wrong returned ranges can cause user-triggered edits/deletions to modify the wrong passage in persisted chat messages (mitigated by `replaceRange` bounds, `0.95` gate, chooser, delete confirm). `[M]`/`[J]` |
| Risk          | Shared state & side effects    | 20      | 1      | High       | 0 module mutable bindings, 0 I/O/timers; read-only DOM `textContent` walk in `blockText` (`L60–79`). `S1` sanitization not applicable. `[M]`                                                                                             |
| Risk          | Lack of tests                  | 20      | 6      | High       | 24 direct cases (`partialEdit.test.ts`) + 25 indirect controller tests (`PartialEditController.test.ts`) + IME/draft tests; minor edge gaps in `extractContext`, `computeCbsPrecision(total===0)`, `stripInlineMarkup`. `[M]`            |
| Risk          | Async & order dependencies     | 15      | 0      | High       | 100% synchronous (`0` async, `0` awaits, `0` timers). `[M]`                                                                                                                                                                              |
| Risk          | Impact on external APIs        | 10      | 2      | High       | 1 internal prod importer (`PartialEditController.svelte`), no public/Plugin/MCP/persisted format contract. `[M]`                                                                                                                         |
| Risk          | Circular dependency risk       | 10      | 0      | High       | Completely acyclic leaf module. `[M]`                                                                                                                                                                                                    |
| **Risk**      | **Total**                      | **100** | **19** | **High**   | **Low risk; optional in-file dedup only on future changes.**                                                                                                                                                                             |
