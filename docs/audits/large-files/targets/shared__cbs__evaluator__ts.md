## `shared/cbs/evaluator.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **39 / 100** | **Risk**: **25 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                             | Value                                                                                         | Evidence                      |
| ---------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------- |
| Total lines                        | 1,117 (code: 972 / comment: 95 / blank: 50)                                                   | `[M]` dossier JSON            |
| Bytes / Est. tokens (`bytes/4`)    | 42,767 B / ~10,692 tokens                                                                     | `[M]` bytes / `[E]` tokens    |
| Named / callable functions         | 33 / 42 (3 > 50L, 3 > 100L, 2 > 200L)                                                         | `[M]` dossier JSON            |
| Largest function                   | `parseText` (315L, `shared/cbs/evaluator.ts:803-1117`)                                        | `[M]` source & dossier        |
| Max cyclomatic / avg / sum         | 92 (`parseText`, line 803) / 7.97 / 263                                                       | `[M]` dossier JSON            |
| Max cognitive / max nesting        | 205 (`parseText`) / 7                                                                         | `[M]` dossier JSON            |
| Imports (total: value / type-only) | 5 (3 value / 2 type-only)                                                                     | `[M]` dossier JSON            |
| Exports (value / type)             | 9 / 3                                                                                         | `[M]` dossier JSON            |
| Fan-in (prod / prod value / test)  | 14 / 11 / 11 (3,677L, 151 cases)                                                              | `[M]` dossier JSON            |
| Module mutable bindings / runes    | 0 / 0                                                                                         | `[M]` dossier JSON            |
| Async functions / `await`          | 0 / 0                                                                                         | `[M]` dossier JSON            |
| Repeated 8-line windows            | 0                                                                                             | `[M]` dossier JSON            |
| Static value SCC / Type-only SCC   | None / None (completely acyclic)                                                              | `[M]` dossier JSON            |
| Side-effect indicator anomaly      | Dossier reports `fsCalls: 3` — **false positive** (0 `node:fs` imports, 0 fs calls in source) | `[M]` `rg` & full source read |

### 2. Responsibilities & Code Locations

| Responsibility                                                                           | Line range(s)                      | Key symbols                                                                                                          | Approx. lines | Evidence |
| ---------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------- | -------- |
| Host & parse-option contracts, evaluator factory & lazy registry binding                 | `shared/cbs/evaluator.ts:48-151`   | `CbsHost`, `CbsParseArg`, `Evaluator`, `CbsEvaluator`, `createCbsEvaluator`, `ensureRegistered`                      | 104L          | `[M]`    |
| Escaping, `plainValues` hiding/unhiding, function dispatch & date formatting             | `shared/cbs/evaluator.ts:153-289`  | `replacements`, `risuUnescape`, `risuEscape`, `signs`, `hideCbs`, `showCbs`, `sameText`, `matcher`, `dateTimeFormat` | 137L          | `[M]`    |
| Legacy `{#if...#}` matcher, array/dict serialization & block type                        | `shared/cbs/evaluator.ts:291-375`  | `legacyBlockMatcher`, `blockMatch`, `parseArray`, `eachSlotText`, `parseDict`, `makeArray`                           | 85L           | `[M]`    |
| Block opener parser + `#when::` RPN stack expression evaluator                           | `shared/cbs/evaluator.ts:377-638`  | `blockStartMatcher` (262L, cyc=66, cog=134, nesting=4; `#when::` loop spans lines 411–572)                           | 262L          | `[M]`    |
| Block closing, whitespace trimming, `{{:else}}` splitting & `#code` escape normalization | `shared/cbs/evaluator.ts:640-772`  | `trimLines`, `blockEndMatcher` (122L, cyc=37, cog=55, nesting=4)                                                     | 133L          | `[M]`    |
| Budgeted entry wrapper, plain-text fast path & main stack-based `{{...}}` parse loop     | `shared/cbs/evaluator.ts:775-1117` | `parse`, `isCbsPlainText`, `parseText` (315L, cyc=92, cog=205, nesting=7)                                            | 343L          | `[M]`    |

Cohesion assessment `[J]`: Single cohesive subsystem (`cbs-rendering/runtime`), so a full redesign is unwarranted. However, 62% of the file sits in three high-complexity functions (`parseText` 315L, `blockStartMatcher` 262L, `blockEndMatcher` 122L), making targeted `#when`/block extraction and `parseText` handler decomposition clearly worthwhile.

### 3. Internal Call Structure & External Dependencies

- **Internal call graph** `[M]`:
  - `createCbsEvaluator` -> `parse` -> `parseText`
  - `parseText` -> `isCbsPlainText`, `legacyBlockMatcher`, `blockStartMatcher`, `blockEndMatcher`, `parseArray`, `eachSlotText`, `matcher`, `parse` (recursive for `call::`)
  - `matcher` -> `ensureRegistered` -> `registerCBS` (with `parse` callback)
  - `blockEndMatcher` -> `trimLines`, `risuEscape`
- **Fan-out (5 imports: 3 value, 2 type-only)** `[M]`: Value imports from `./comments.ts` (`withoutHiddenCalls`), `./limits.ts` (budget/work/clock helpers), `./registry.ts` (`registerCBS`); `import type` from `../database.ts` (`groupChat`) and `./types.ts`. Zero external deps.
- **Fan-in (14 prod, 11 value)** `[M]`: Client (`src/ts/parser/parser.svelte.ts`, `src/ts/parser/safeHtml.ts`, `src/lib/ChatScreens/{Chat,BackgroundDom}.svelte`), server (`server/src/llm/outer.ts`, `server/src/lua/bindings.ts`, `server/src/prompt/{scripts,memory/memoryTaskHost}.ts`, `server/src/translation/runner.ts`, `server/src/jobs/cbsHost.ts` [type], `server/src/prompt/assemble.ts` [type], `server/src/tests/fixtures/memory/structured/loreReplay.ts`), and `shared/` (`shared/scripts/regex.ts` [`isCbsPlainText`], `shared/cbs/historyProof.ts` [type]).
- **SCC membership** `[M]`: Completely acyclic (`inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- Zero module-level mutable bindings, zero Svelte runes, zero DOM/fetch/timer/fs/HTML side effects (`[M]`).
- **Dossier anomaly verified** `[M]`: Dossier reports `sideEffectIndicators.fsCalls: 3`, which is a **false positive** (no `node:fs` import and `rg -n "fs\.|readFile|writeFile|readdir|statSync|openSync|unlink|mkdir" shared/cbs/evaluator.ts` returns zero matches).
- **Per-evaluator instance state** `[M]`: `createCbsEvaluator` (`:114-122`) allocates an isolated `ev` object holding `host`, `matchers: Map`, `registered: boolean`, and `budget: CbsBudget | null`. Lazy registration happens on the first `matcher` call (`:218`), so plain-text parses never touch `registerCBS`.
- **Host side effects delegated**: Variable reads/writes (`getChatVar`, `getGlobalChatVar`, `calcString`, callback registry entries) execute purely through `CbsHost`.

### 5. Async Processing, Execution Order & Data Consistency

- Completely synchronous (`asyncFnCount: 0`, `awaitCount: 0`) `[M]`.
- **Critical synchronous ordering & budget invariants** `[M]`:
  - `callStack` depth limit of `20` (`:821-824`), never mutating the caller's `arg`, so sibling `call::` / `history` parses do not add up.
  - Plain-text fast path (`:828-838`) still charges 1 work unit per UTF-16 code unit in clock-check batches (`budget.nextClock - budget.work`).
  - `forStorage` (`:888`) is a closure function rather than a getter to avoid V8 retaining working strings until full GC, and checks `!stackType.subarray(2, nested.length + 1).includes(1)` so comments/hidden keys inside macro arguments stay disabled.
  - `pureModeNest` suppresses ordinary macro dispatch inside false `#if`, `#pure`, `#pure_display`, `#each`, `#func`, `#escape` bodies, **while still running `call::` of already-defined functions** (`:1058-1077`, documented at `:24-25`).
  - `#each` splices expanded text back into `da` (`:1019-1022`) and charges `da.length >> 7` (`:1025`) to account for string copying.
  - `CbsLimitError` is re-thrown out of `matcher`'s `try/catch` (`:240-242`) while all other host callback errors collapse to literal text (`null`).
  - `plainValues` replaces `{}#<$\n` via `hideCbs`/`showCbs` (`:199-204`) so injected values stay text rather than becoming template syntax or HTML confusion markers.

### 6. Git Change Frequency, Churn & Co-Changed Files

- `[M]` Dossier git stats (baseline `433a985e0`):
  - **30d**: 13 commits (`+151 / -93`, net `+58`, churn `244`)
  - **90d**: 19 commits (`+1,237 / -119`, net `+1,118`, churn `1,356`)
  - **100c**: 2 commits (`+55 / -23`, net `+32`, churn `78`)
  - **Last commit**: `2026-12-25T23:51:22+09:00` (`1efbfb6de`)
  - **Distinct co-changed files (90d)**: `162`
- **Top co-changes (90d)** `[M]`: `shared/cbs/registry.ts` (12), `src/ts/parser/parser.svelte.ts` (8), `shared/cbs/types.ts` (8), `server/src/tests/cbs.test.ts` (6), `docs/structure/cbs-rendering/runtime.md` (5), `docs/structure/cbs-rendering.md` (5), `shared/cbs/historyProof.ts` (4), `src/ts/parser/tests/cbs/hostParity.test.ts` (4), `server/src/jobs/cbsHost.ts` (4), `server/src/tests/cbsLimits.test.ts` (4).
- Interpretation `[J]`: Active steady maintenance (~13 commits/30d, recent commit 2026-12-25) focused on parity, limits, `plainValues`, and `forStorage` correctness rather than explosive growth.

### 7. Duplication, Dead Code & Over-Abstraction

- **Repeated 8-line windows**: 0 `[M]`.
- **Unreferenced private top-level declarations**: 0 `[M]`.
- **Small readability/correctness quirks observed in source** `[M]`:
  - `parseText:813-819` shadows outer `const db` (`:805`) inside `if (arg.tokenizeAccurate)` with the identical `arg.db ?? ev.host.getDatabase()` expression.
  - `blockStartMatcher:411-572` repeats `statement.push("1")` / `statement.push("0")` across 15+ switch branches instead of `statement.push(cond ? "1" : "0")`, accounting for much of `blockStartMatcher`'s 262L / cog=134! Also `statement.pop()!` lacks a length check for malformed arity (e.g., `{{#when::is::a}}` passes `undefined` into `===` or `readVar(undefined)`).
  - `blockEndMatcher:756-757` has `case "a": return "\a";` — in JS/TS `"\a"` is not an escape character and evaluates to literal `"a"` (note: preserve behavior unless covered by parity decision).
  - `parseText:852` declares `pureModeNest: Map<number, boolean>` used purely as a `Set<number>` (`set(..., true)`, `delete(...)`, `.size > 0`).
  - `parseText:962-971` and `:984-993` repeat the exact 6-variant `blockType.type === "ignore" | "pure" | "each" | "function" | "pure-display" | "escape"` check (could be a single `isPureBlockType(type)` helper).
  - `parseText:900` rewrites `<(user|char|bot)>` unconditionally even when the string contains no `<`.

### 8. Test Coverage & Regression Risks

- Runtime line/branch coverage not measured (no coverage run in scope).
- **Direct importing tests** `[M]`: 11 test files (3,677L, 151 cases), including:
  - `server/src/tests/cbs.test.ts` (460L, 23 cases): browser parity baseline (`markdown.json`, `cbs-parity.json`), `dateTimeFormat`, `forStorage` comments/hidden keys, evaluator isolation, throwing callback literal fallback.
  - `server/src/tests/cbsLimits.test.ts` (760L, 37 cases) & `cbsLimitsHost.test.ts` (619L, 12 cases): work/time budgets, plain text charging, `#each` splice charging, `pure-display` escape charging.
  - `src/ts/parser/tests/cbs/loop.test.ts` (189L, 17 cases): `#each`, `as`, `::keep`, `plainValues`.
  - `src/ts/parser/tests/cbs/hostParity.test.ts` (296L, 10 cases), `server/src/tests/cbsCallDepth.test.ts` (141L, 9 cases), `server/src/tests/cbsToggles.test.ts` (100L, 2 cases), `server/src/tests/greetings.test.ts` (146L, 9 cases), `src/ts/process/request/tests/requestPresetScope.test.ts` (734L, 23 cases), `shared/llm/tests/responseChecks.test.ts` (107L, 9 cases).
- **Untested / thin edge paths to verify before refactoring** `[J]`:
  - `#when::` RPN operator matrix: odd/malformed operand stacks (`statement.pop()!` yielding `undefined`), `legacy` and `keep` mode interaction, numeric `<` / `<=` / `>` / `>=` with non-numeric strings (`NaN`), `default:` branch.
  - `#code` escape normalization (`\uXXXX`, `\n`, `\a`, `\x`, `plainValues` interaction).
  - `#escape::keep` vs trimmed `#escape`, `#each` legacy space syntax with missing space (`subind === -1` at `:1004`).
  - Unclosed syntax reconstruction (`<` vs `{{` at `:1106-1116`).
  - `parseDict` malformed JSON fallback (`:354-360`).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- Est. token size: ~10,692 tokens (`[E]`, `42,767 / 4`) — well under 15k, but `parseText` (315L, maxNesting 7) and `blockStartMatcher` (262L) make localized reasoning dense (`[J]`).
- **Owning guide check (`docs/structure/cbs-rendering/runtime.md`)** `[M]`:
  - Accurately describes `shared/cbs/evaluator.ts` (`createCbsEvaluator`, `CbsHost`, `CbsParseArg`, `callStack`, `risuEscape`/`risuUnescape`, `isCbsPlainText`), plain-text fast path + budget charging (`runtime.md:54`), `setStackType` unbounded nesting stopped by work/time limits (`runtime.md:56-58`), `plainValues` + `showCbs` (`runtime.md:109-111`), `dateTimeFormat` English month/weekday formatting (`runtime.md:112`), and `forStorage` (`runtime.md:167`).
  - Minor nuance: `runtime.md` does not explicitly warn about the `call::` executing inside `pureModeNest` bodies (though the module header in `evaluator.ts:24-25` does!).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Partial extraction`** (keep `shared/cbs/evaluator.ts` as the public entry facade and `parseText` coordinator, while extracting pure block/RPN matching and array/escape/date helpers into cohesive sibling modules under `shared/cbs/`). Not a redesign — the evaluator architecture is clean, pure, and acyclic.
- **Extractable Units**:
  1. `shared/cbs/blocks.ts` — `blockMatch` type, `legacyBlockMatcher` (`:291-313`), `evalWhenCondition` (extracted from `#when::` loop `:400-597` using concise `statement.push(cond ? "1" : "0")` helper), `blockStartMatcher` (`:377-638`), `trimLines` (`:640-649`), `blockEndMatcher` (`:651-772`), and `isPureBlockType` helper (deduping `:962-971` and `:984-993`).
  2. `shared/cbs/values.ts` — `risuUnescape` (`:168-173`), `risuEscape` (`:176-191`), `hideCbs`/`showCbs`/`sameText` (`:199-205`), `dateTimeFormat` (`:249-289`), `parseArray` (`:330-340`), `eachSlotText` (`:343-352`), `parseDict` (`:354-360`), `makeArray` (`:366-375`).
  3. **In-file decomposition inside `evaluator.ts`**: split `parseText` (`:803-1117`) closing-brace branches into small internal helpers (`expandEachBlock`, `invokeFuncCall`) operating on a tiny scan context, replace `pureModeNest: Map<number, boolean>` with `Set<number>`, and remove shadowed `const db` (`:814`).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `parse`, `parseText`, `createCbsEvaluator`, `ensureRegistered`, `matcher`, and `isCbsPlainText` together in `evaluator.ts`: `isCbsPlainText` comment explicitly notes it must stay in step with `parseText`'s scanner (`:798`), and `forStorage` closure + `stackType` live tightly inside the single-pass scan loop to preserve V8 GC and work-budget invariants (`:888`, `:918-922`).
- **Proposed File & Directory Structure**:
  ```text
  shared/cbs/
    evaluator.ts     (facade + re-exports all 9 value / 3 type exports; parse + parseText + matcher)
    blocks.ts        (legacyBlockMatcher, evalWhenCondition, blockStartMatcher, blockEndMatcher, trimLines, isPureBlockType)
    values.ts        (risuEscape, risuUnescape, hideCbs, showCbs, sameText, dateTimeFormat, parseArray, eachSlotText, parseDict, makeArray)
    comments.ts      (existing)
    limits.ts        (existing)
    registry.ts      (existing)
    types.ts         (existing)
    historyProof.ts  (existing)
    calc.ts          (existing)
  ```
- **Dependencies Before vs After**:
  - Before: `evaluator.ts` -> `{comments, limits, registry, types, ../database}` (5 edges).
  - After: `values.ts` -> (0 internal deps!); `blocks.ts` -> `{values, comments, types}`; `evaluator.ts` -> `{blocks, values, comments, limits, registry, types, ../database}`. Strict DAG, 0 cycles, all relative `.ts` + `import type` (`STRUCTURE.md` T2).
- **Circular Dependency Prevention Strategy**: `values.ts` is a pure zero-import leaf. `blocks.ts` receives `readVar`/`readGlobalVar` callbacks instead of importing `Evaluator` or `evaluator.ts`.
- **Preserving Existing Public APIs**: `shared/cbs/evaluator.ts` re-exports `risuUnescape`, `risuEscape`, `showCbs`, `dateTimeFormat`, `parseArray`, `parseDict`, `makeArray`, `isCbsPlainText`, `createCbsEvaluator`, `CbsHost`, `CbsParseArg`, `CbsEvaluator`. Zero caller changes across the 14 prod + 11 test importers.
- **Phased Extraction Sequence**:
  1. Add missing unit tests for `#when::`, `#code`, `#escape::keep`, `#each` missing-space, unclosed syntax, and `parseDict` malformed JSON.
  2. Extract `shared/cbs/values.ts` (zero-import pure leaf) and re-export from `evaluator.ts`.
  3. Extract `shared/cbs/blocks.ts` (simplifying `#when::` push arms _without_ changing semantics, passing `readVar`/`readGlobalVar` callbacks) + deduplicate `isPureBlockType`.
  4. In-file tidy of `parseText`: extract `expandEachBlock`/`invokeFuncCall`, drop shadowed `const db` (`:814`), switch `pureModeNest` to `Set<number>`.
- **Tests to Reinforce Beforehand**: Add focused `shared/cbs/tests/blocks.test.ts` (or extend `loop.test.ts` / `cbs.test.ts`) covering all `#when::` operators + `keep`/`legacy` + malformed odd stacks, `#code` escapes with `plainValues`, `#escape::keep`, unclosed `<`/`{{`, and `parseDict` error path.
- **Phase-by-Phase Verification Methods**: Each phase runs `pnpm check:changed`, `pnpm --silent test:agent server/src/tests/cbs.test.ts server/src/tests/cbsLimits.test.ts server/src/tests/cbsLimitsHost.test.ts server/src/tests/cbsCallDepth.test.ts src/ts/parser/tests/cbs/loop.test.ts src/ts/parser/tests/cbs/hostParity.test.ts server/src/tests/sharedImports.test.ts`, plus `pnpm --silent test:agent --changed`.
- **Anticipated Side Effects & Rollback Procedures**: Low risk due to strict parity baseline (`markdown.json`, `cbs-parity.json`) and zero runtime mutable state. Watch V8 allocation/GC behavior on hot `forStorage` and `plainValues` loops if `parseText` helpers allocate closure objects per iteration — pass `state` by reference or keep helpers top-level! Each PR reverts cleanly independently.
- **Tradeoffs / Drawbacks of Separation**: Adds 2 small files under `shared/cbs/` (which must be listed in `docs/structure/cbs-rendering/runtime.md#files` and checked against `docs/structure/ownership.json` globs) and introduces 2 extra hops when tracing a block statement end-to-end.
- **Expected Agent Efficiency Gains**: Agents editing `#when::` operators or `#code` formatting read ~3.5k est. tokens (`blocks.ts`) instead of ~10.7k (`evaluator.ts`), and `parseText` shrinks from ~315L (cyc=92, cog=205) to ~150L (cyc ~35–40) (`[E]`).

### 11. Scoring Breakdown

| Dimension           | Category                        | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                        |
| ------------------- | ------------------------------- | ------- | ------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | 1. Responsibility entanglement  | 25      | 8      | High       | `[J]` 2–3 closely related sub-concerns inside one CBS evaluator (value/escaping utils, block/`#when::` RPN engine, stack parse loop). Band 5–9.                                                 |
| Necessity           | 2. Change frequency & growth    | 20      | 8      | High       | `[M]` `commits90d=19`, `commits30d=13`, `commits100c=2`, `net90d=+1,118`, `net30d=+58`. Active band 8–11.                                                                                       |
| Necessity           | 3. Function complexity          | 15      | 12     | High       | `[M]` `parseText` 315L cyc=92 cog=205 nesting=7; `blockStartMatcher` 262L cyc=66 cog=134; `blockEndMatcher` 122L cyc=37 cog=55 (3 leaf fns > 100L). Band 10–12 High.                            |
| Necessity           | 4. Dependencies & coupling      | 15      | 5      | High       | `[M]` `fanOut=5`, `fanInProd=14`, `cochangeDistinct90d=162`, 0 cycles. Moderate band 3–5.                                                                                                       |
| Necessity           | 5. Agent navigation cost        | 15      | 4      | High       | `[E]`/`[J]` ~10,692 est. tokens, accurate guide, bumped to Moderate band (4) for dense deeply nested 315L + 262L functions spanning 52% of the file.                                            |
| Necessity           | 6. File size                    | 10      | 2      | High       | `[M]` 1,117 lines (1,000–1,499 band).                                                                                                                                                           |
| **Necessity Total** |                                 | **100** | **39** | **High**   | `8 + 8 + 12 + 5 + 4 + 2 = 39`.                                                                                                                                                                  |
| Risk                | 1. Data consistency & loss risk | 25      | 8      | High       | `[J]` Pure string evaluator; `forStorage` rewrites stored message text via callers, `plainValues` separates values from markup before display sanitization. Band 5–9.                           |
| Risk                | 2. Shared state & side effects  | 20      | 3      | High       | `[M]` 0 module mutable state, 0 fs/DOM/fetch/timer calls (dossier `fsCalls: 3` verified false positive); isolated per-evaluator `Map`/budget closure.                                           |
| Risk                | 3. Lack of tests                | 20      | 5      | High       | `[M]` 11 direct importing test files (3,677L, 151 cases) incl. parity fixtures & limit tests; minor edge gaps (`#when::` malformed stack, `#code` escapes, `#escape::keep`, `parseDict` error). |
| Risk                | 4. Async & order dependencies   | 15      | 2      | High       | `[M]` Synchronous (`awaitCount=0`); subtle eval-order invariants (`call::` inside `pureMode`, `forStorage`, shared budget).                                                                     |
| Risk                | 5. External API impact          | 10      | 6      | High       | `[M]` `fanInProd=14`, shared client/server card-compatibility contract (11–40 band).                                                                                                            |
| Risk                | 6. Circular dependency risk     | 10      | 1      | High       | `[M]` Completely acyclic (not in any SCC).                                                                                                                                                      |
| **Risk Total**      |                                 | **100** | **25** | **High**   | `8 + 3 + 5 + 2 + 6 + 1 = 25`.                                                                                                                                                                   |
