# Measurement Methodology and Evaluation Criteria

## 1. Baseline & Tool Versions `[M]`

| Item                                  | Value                                                                       |
| ------------------------------------- | --------------------------------------------------------------------------- |
| Repository                            | `/home/codex/risuai-metatron` (branch `dev`)                                |
| Baseline commit (`HEAD`)              | `433a985e0d7ed342f3b24d31fbf9d1e139870ec7`                                  |
| Baseline timestamp                    | `2026-12-26T18:09:56+09:00`                                                 |
| Commit subject                        | `docs(structure): consolidate prompt caching and job hydration guides`      |
| Total commits at `HEAD`               | `11,243` (repo earliest commit: `a551d8e93` on `2023-04-12T22:08:53+09:00`) |
| Node.js                               | `v24.21.0`                                                                  |
| TypeScript Compiler API               | `5.9.3`                                                                     |
| Svelte Compiler (`parse` modern mode) | `5.57.1`                                                                    |
| Git                                   | `git version 2.53.0`                                                        |

## 2. Git Change Windows & Bulk-Commit Handling `[M]`

All time windows are anchored to the baseline commit timestamp (`2026-12-26T18:09:56+09:00`) for deterministic reproducibility, run with `git log --no-merges -M --numstat` (rename-aware, excluding merge commits to avoid double counting).

| Window               | Definition                                                                                       | Raw Commits (no merges) | Filtered (excl. `.git-blame-ignore-revs`) | Merge Commits Excluded |
| -------------------- | ------------------------------------------------------------------------------------------------ | ----------------------: | ----------------------------------------: | ---------------------: |
| **Last 30 days**     | `2026-11-26T09:09:56Z` .. baseline                                                               |                 `2,350` |                                   `2,350` |                    `1` |
| **Last 90 days**     | `2026-09-27T09:09:56Z` .. baseline                                                               |                 `5,007` |                                   `5,001` |                   `88` |
| **Last 100 commits** | `1c5a00e48893c583b86f15de0b0131a285384f33` (`2026-12-25T13:54:11+09:00`) .. baseline (~28 hours) |                   `100` |                                     `100` |                    `0` |

**`.git-blame-ignore-revs` commits** (7 listed in repo):

- `058da60e5` (`2026-09-27T17:25:03+09:00`, Prettier formatting) falls **45 minutes before** the 90-day cutoff.
- The 6 commits falling inside the 90-day window were excluded from filtered 90-day commit/churn/co-change stats (raw counts retained in `commits90dRaw` and `churn90dRaw` in [03-all-files-statistics.csv](./03-all-files-statistics.csv)):
  - `e0624f671` (`2026-11-01`, `docs(structure)` wrap)
  - `133e30e09`, `a85375bd3`, `c1711ddbc`, `8bc78b7bc`, `a54f1aa36` (`2026-10-21`, `refactor(comments)` label cleanup)
- **Co-change graph**: Built from the `5,001` filtered 90-day non-merge commits, skipping commits touching `> 50` files to suppress repository-wide sweeps/renames.
- **Why `net90d ≈ totalLines` for many large files**: Verified via `git log --reverse --diff-filter=A` — the core server-migration and structured-memory files were genuinely created inside the 90-day window (e.g., `server/src/data/resourceStore.ts` `2026-09-29`, `src/ts/storage/chatStore.svelte.ts` `2026-09-29`, `server/src/prompt/assemble.ts` `2026-10-02`, `PagesTab.svelte` `2026-11-02`, `chatHistoryStore.ts` `2026-11-28`, `placement.ts` `2026-12-15`).

## 3. File Classification Rules

Every tracked file (`2,758` total) was classified into mutually exclusive categories:

- **`production`** (`1,017` files): Authored runtime code in `src/`, `server/`, `shared/` excluding tests, fixtures, test support, `src/lang/`, `*.d.ts`, `src/ts/rpack/`, `src/etc/docs/`, and `server/assets/token/`.
- **`test`** (`982` files): `*.test.{ts,mjs,js}`, `*.spec.{ts,mjs,js}`, `*.svelte.test.ts`, and root `vitest.*.test.ts`.
- **`test_support`** (`170` files): Non-test helpers/harnesses/oracles inside `*/tests/`, `server/src/tests/`, or `src/tests/` (e.g., `server/src/tests/dynamicDevice/model.ts`).
- **`test_fixture`** (`31` files): Files under `*/fixtures/*` (including JSON fixtures like `algorithms.json`).
- **`test_e2e`** (`42` files): Files under `e2e/`.
- **`localization`** (`8` files): Non-test files in `src/lang/` (`en.ts`, `ko.ts`, `zh-Hant.ts`, `de.ts`, `es.ts`, `vi.ts`, `cn.ts`, `index.ts`).
- **`declaration_api`** (`3` files): `*.d.ts` files (notably `src/ts/plugins/apiV3/risuai.d.ts`, 2,471 lines).
- **`tooling`** (`78` files): `util/`, root `vite.config.ts`, `vitest*.ts`, `playwright.config.ts`.
- **`vendor`** (`6` files): `src/ts/rpack/*` (search-excluded in `.ignore`).
- **`config_or_data_json`** (`9` files): Non-fixture `.json` files in code roots.
- **Excluded non-code/static/payload categories** (`412` files): `documentation` (`325`), `static_public` (`25`), `tokenizer_data` (`16`, ~56.2–60.6 MB incl. `deepseek/v4`), `embedded_docs` (`4`), `deploy_config` (`2`), `repo_config` (`2`), `non_code_other` (`38`).

## 4. AST, Lexical & Graph Measurement Definitions

### AST & Lexical Metrics (1,320 AST-analyzed files; 0 parse errors)

- **Line counts** (`totalLines`, `bytes`): Exact newline count matching `wc -l`, plus disk bytes.
- **Token estimate** (`estTokensChars4` `[E]`): `Math.ceil(bytes / 4)` heuristic (explicitly labeled estimated — not run through a model tokenizer).
- **Code / comment / blank lines**: Computed via a clean lexical line classifier that tracks multi-line `/* ... */` blocks while skipping `'...'`, `"..."`, and `` `...` `` strings and `//` comments. (For `.svelte`, applies inside `<script>` and `<script module>` blocks; `scriptLines`, `markupLines`, `styleLines` are recorded from `svelte/compiler` `parse(..., { modern: true })`.)
- **Functions**:
  - `callableCountAll`: All `FunctionLike` AST nodes with bodies (including inline arrow callbacks).
  - `namedFnCount`: `FunctionDeclaration`, `MethodDeclaration`, `GetAccessor`, `SetAccessor`, `ConstructorDeclaration`, and `VariableDeclaration`/`PropertyAssignment`/assignment expressions bound to arrow/function expressions.
  - **Complexity (non-recursive / flat)**: McCabe cyclomatic (`1` + `if`, loops, `catch`, `case`, `?:`, `&&`, `||`, `??`) and Sonar-style cognitive (structural increment + nesting, `else if`/`else`/boolean-op-run `+1`). Stops at nested `FunctionLike` boundaries to prevent double-counting factory wrappers.
  - **Complexity (closure-inclusive — computed for all 55 audited targets)**: Descends into nested `FunctionLike` nodes (incrementing nesting depth by `+1` per closure boundary) so wrapper functions like `flushJournal`, `writeBatch`, `followLifecycle`, `runHook`, and `buildPlacedMemoryCard` cannot hide complexity inside `.then(async () => ...)` or `withDatabase(...)` callbacks. Recorded in CSV columns `inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`.
- **Module-level state**: `moduleMutableBindings` counts top-level `let`/`var` bindings. Per-target dossiers additionally list `const` `$state`/`$derived` runes and `new Map/Set/WeakMap/WeakSet`/store containers (verified manually in Phase 2 to separate immutable lookup `Set`/`Map` constants from truly mutable state).
- **Internal duplicate indicator** (`dupWindows8`): Count of repeated normalized 8-line non-trivial code windows inside a file (heuristic indicator verified manually in source during Phase 2).
- **Dependency graph & SCCs**: Built across all **2,169** `.ts`/`.svelte`/`.js`/`.mjs`/`.cjs` files in `src/`, `server/`, `shared/` (excluding `src/ts/rpack/`), distinguishing static value edges, dynamic `import()` value edges, and `import type` / type-only `export type` edges. Cycles computed via Tarjan's Strongly Connected Components (SCC) algorithm on production nodes only.
- **Test linkage**: `fanInTest` counts test/support/e2e files that _directly_ import the target. Phase 2 auditors additionally ran `rg` and harness checks to capture _indirect_ coverage (e.g., Hono route tests, `defaultChatScreenHarness.ts`, `projectionHarness.svelte.ts`, provider adapter suites).

### Known Limitations & Verified Corrections

1. **`ts.createScanner` bug fixed before CSV publication**: The initial Phase 1 scanner tripped on `/*` inside template literals (e.g., `` `${ASSET_PREVIEW_PATH}/*` `` in `server/src/app.ts:977`), severely inflating `codeLines` and undercounting `commentLines`/`blankLines`. Replaced by the lexical line classifier in Step 6 (`0 / 1,320` non-Svelte mismatches where `code + comment + blank !== totalLines`).
2. **Flat vs closure-inclusive complexity**: Flat metrics understate functions whose core logic sits inside callbacks (e.g., `draftJournal.ts` `writeBatch` flat `cyc=44` vs closure-inclusive `cyc=106`/`cog=331`; `resourceSync.svelte.ts` `flushJournal` flat `cyc=5` vs 56 control keywords inside `.then(...)`; `v3.svelte.ts` `withDetachedDatabaseChats` flat `cyc=42` vs closure-inclusive `cyc=104`). Both flat and closure-inclusive columns are now reported in the CSV.
3. **Regex side-effect heuristics**: Phase 1 dossier counts (`fsCalls`, `storageDom`) matched domain identifiers like `read()`/`open()`/`rename`/`window.start`/`WriterWindow` in several pure/server files. Phase 2 auditors verified and refuted false positives directly in source for every target report.
4. **Dossier truncation & fixture classification**: `fanInTests` in per-target dossiers was capped at 25 entries sorted by size, and `server/src/tests/fixtures/` files importing `shared/structuredMemory.ts` (9 files) and `shared/promptCacheDiff.ts` (1 file) appeared inside `fanInProd` in the raw graph. Corrected in Phase 2 reports and noted in [04-dependency-analysis.md](./04-dependency-analysis.md).
5. **Runtime coverage not measured**: No Istanbul/V8 coverage run was executed (out of read-only audit scope); test adequacy judgments combine direct/indirect test counts, suite inspection, and `docs/structure/` documented gaps.

## 5. Phase 1 → Phase 2 Target Selection Rules (55 Targets)

- **All** production files `>= 5,000` lines: **6** files (`T1_5000plus`)
- **All** production files `2,000–4,999` lines: **26** files (`T2_2000to4999`)
- **Selected** production files `1,000–1,999` lines meeting **any** objective rule (`T3_1000to1999_selected`): **23** of 70 files
  - **C1**: `commits90d >= 60`
  - **C2**: `commits30d >= 30`
  - **C3**: `commits100c >= 5`
  - **C4**: `maxCyclomatic >= 100` OR `maxCognitive >= 200`
  - **C5**: `net30d >= 1,000` lines

## 6. Evidence Labels

- **`[M]` Measured**: Directly computed from AST, lexical scan, `git log`, `wc`, `rg`, or exact source lines read.
- **`[E]` Estimated**: Heuristic/projection (e.g., `bytes/4` tokens, post-extraction line counts or agent-context savings).
- **`[J]` Qualitative judgment**: Architectural cohesion, risk reasoning, or priority band assignment.

## 7. Standardized 100-Point Scoring Rubric

### Necessity (100 points)

| Category                       | Max | Anchors                                                                                                                                                                                                                                                                                          |
| ------------------------------ | --: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Responsibility entanglement    |  25 | `0–4` single cohesive domain/schema · `5–9` 2 related sub-concerns · `10–14` 3 concerns or mixed pure+I/O/UI · `15–19` 4–5 concerns / multiple guide sub-owners · `20–25` 6+ orthogonal concerns / god-module                                                                                    |
| Change frequency & growth rate |  20 | `0–3` `<15c/90d, <5c/30d, 0c/100c` · `4–7` `15–34c/90d` or `5–14c/30d` · `8–11` `35–69c/90d` or `15–29c/30d` or `net30d>=500` · `12–15` `70–119c/90d` or `30–49c/30d` or `3–5c/100c` or `net30d>=1000` · `16–20` `>=120c/90d` or `>=50c/30d` or `>=6c/100c` (`-1..-2` if `net90d < 0`)           |
| Function complexity            |  15 | `0–2` `cyc<=20 & cog<=25` · `3–5` `cyc 21–40` or `cog 26–55` · `6–9` `cyc 41–75` or `cog 56–110` · `10–12` `cyc 76–140` or `cog 111–250` or 6+ leaf fns >100L · `13–15` `cyc>140` or `cog>250` or leaf fn >400L with high branching (factory wrappers scored on inner functions + closure scope) |
| Dependencies & coupling        |  15 | `0–2` `out<=5, in<=10`, acyclic · `3–5` `out 6–15` or `in 11–25` · `6–9` `out 16–30` or `in 26–60` or 2–7 file value SCC or `cochange>=40` · `10–12` `out 31–55` or `in 61–110` or 53+ file static SCC · `13–15` hub (`out>55` or `in>110`, or high both + static SCC)                           |
| Agent navigation cost          |  15 | `0–3` `<15k` est. tok, clean sections · `4–6` `15–25k` tok · `7–9` `25–40k` tok or >1.5kL closure/partial guide · `10–12` `40–60k` tok or multi-guide invariants · `13–15` `>60k` tok, exceeds targeted read windows                                                                             |
| File size (deterministic)      |  10 | `1,000–1,499`: 2 · `1,500–1,999`: 3 · `2,000–2,499`: 4 · `2,500–2,999`: 5 · `3,000–3,999`: 6 · `4,000–4,999`: 7 · `5,000–5,999`: 8 · `6,000–7,999`: 9 · `8,000+`: 10                                                                                                                             |

### Risk (100 points)

| Category                     | Max | Anchors                                                                                                                                                                                                                                                                                      |
| ---------------------------- | --: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data consistency & loss risk |  25 | `0–4` read-only/pure UI/diagnostics · `5–9` ephemeral/cached/preview · `10–14` persisted config/transforms with validation · `15–19` core persisted records or merge/epoch/revision/seal/trash invariants · `20–25` primary source-of-truth store/journal/sync/recovery/durable-write engine |
| Shared state & side effects  |  20 | `0–3` pure/types, 0 state & I/O · `4–7` local state / 1–5 bindings · `8–11` 6–20 bindings or significant I/O · `12–15` 21–50 bindings, reactive cascades, or security/credential/`lowLevelAccess` · `16–20` >50 bindings or deeply aliased caches/locks/pins + persistent I/O/security       |
| Lack of tests                |  20 | `0–3` strong direct + integration coverage · `4–7` good coverage, minor gaps · `8–11` moderate (happy paths covered, edge/race/indirect gaps) · `12–15` thin (major untested tabs/branches/providers) · `16–20` very weak / missing core or security tests                                   |
| Async & order dependencies   |  15 | `0–2` sync/pure (`await<=2`) · `3–5` linear async (`await 3–15`) · `6–9` multi-step/retries/debounces (`await 16–40`) · `10–12` concurrent queues, locks, streaming, WS order, pin-across-await · `13–15` cross-tab/distributed/re-entrant async state machine                               |
| Impact on external APIs      |  10 | `0–2` leaf / 1 UI importer · `3–4` `fanInProd 2–10` · `5–6` `fanInProd 11–40` or internal wire types · `7–8` `fanInProd 41–100` or HTTP routes/MCP/import-export formats · `9–10` `fanInProd>100` or public Plugin API v3 / persisted format / wire protocol                                 |
| Circular dependency risk     |  10 | `0–1` acyclic · `2–3` type-only SCC or clean leaf types · `4–5` dynamic-value SCC or 2–3 file static value SCC · `6–8` 7-file static value SCC or mutual-calling core hub · `9–10` embedded in 53-file client static value SCC with bidirectional calls                                      |

### Priority Groups

- **P0**: `Necessity >= 80`, or `Necessity >= 75` with active high recent churn (`commits30d >= 30` or `commits100c >= 5`).
- **P1**: `Necessity 65–79` (unless blocked by missing tests/design → P2).
- **P2**: `Necessity 50–64` AND (`Risk >= 55` OR `Lack of tests >= 12` OR documented qualitative hub/divergence override).
- **P3**: `Necessity 38–64`, manageable risk/cohesion (incremental improvement during future feature edits).
- **P4**: `Necessity < 38` OR Verdict = `Keep as is`.

## 8. Uniform 11-Section Per-Target Report Structure

Every report under [`targets/`](./targets/) follows the exact same 11-section layout:

1. Quantitative Profile · 2. Responsibilities & Code Locations · 3. Internal Call Structure & External Dependencies · 4. Shared State, Reactivity, Side Effects & Ownership · 5. Async Processing, Execution Order & Data Consistency · 6. Git Change Frequency, Churn & Co-Changed Files · 7. Duplication, Dead Code & Over-Abstraction · 8. Test Coverage & Regression Risks · 9. AI Agent Navigation Cost & Architectural Documentation Accuracy · 10. Refactoring Design (incl. non-separable parts, tradeoffs, verification, rollback) · 11. 12-Category Scoring Breakdown with Confidence & Rationale.
