# Test File Budgets Plan

Status: drafted 2026-11-30; Decisions D1–D7 are recommendations for the owner, with **Open questions** Q1–Q3 below. No
slice has landed yet. Measurements and code anchors were taken at `b9ac5ebc7` on `dev`; re-verify anchors before
editing (`STRUCTURE.md` protocol step 5).

Sources: the owner's 2026-11-30 request to bound test-file growth and split oversized test files without discarding
behavioral coverage; the test-suite inventory at `b9ac5ebc7` (722 test files: 699 Vitest, 23 Playwright; 416,637 test
lines vs 368,059 product lines; +196 test files over the preceding 33 days);
[test-harness](../structure/test-harness.md) (`Flows`, `Test rules`, `Slow-test table`);
[Where the gate's time goes](../reports/measurements/toolchain/test-gate-cpu-profile-2026-11-12.md) (per-file isolation
cost ~0.57 CPU-seconds, ~0.03 s wall across ~19 busy threads); and
[Guide Budgets](../archived-plan/README.md) (`9a1bf0afe:docs/plan/guide-budgets.md`, the `target`/`budget`/ratchet
precedent in `util/docsBudget.mjs`).

Owning guides: [test-harness](../structure/test-harness.md) (size rules, `check:tests` budget/ratchet and `--report`),
`docs/structure/ownership.json` (new split test files, extracted `tests/` helpers, and the temporary ratchet file), and
the domain guides whose test file names change during splits ([memory](../structure/memory.md),
[structured-memory](../structure/structured-memory/README.md) pages,
[server-generation](../structure/server-generation.md), [server-resources](../structure/server-resources.md),
[chat-store](../structure/chat-store.md), [chat-pipeline](../structure/chat-pipeline.md),
[network-jobs](../structure/network-jobs.md), [scripts-triggers](../structure/scripts-triggers.md),
[diagnostics](../structure/diagnostics.md), [plugin-chat-instances](../structure/plugin-chat-instances.md),
[llm-requests](../structure/llm-requests.md)).

## Goal

Keep Vitest test files in an agent-readable band (~300–1,500 lines) while bounding both ends of the size distribution:

- **Enforce a line-count budget with headroom.** `pnpm check:tests` (`util/testInventory.mjs`, already run in
  `util/ci/check.sh`) warns on files over a soft target (1,800 lines) and fails on files over a hard budget (2,500
  lines), using a per-file ratchet for the 18 files currently over budget so none can grow further and no new giant
  file can appear.
- **Discourage throwaway tiny files without breaking legitimate small suites.** `docs/structure/test-harness.md` states
  the sizing rule ("add regression cases to an existing related file before creating a new tiny file"), and
  `pnpm check:tests --report` lists Vitest files under 80 lines as an advisory report rather than a hard gate.
- **Split the existing giant Vitest files.** Break the 12 files over 3,000 lines (starting with the four >= 5,000-line
  files) into cohesive topic files of ~600–1,500 lines with shared `tests/` helpers, preserving every test case and
  assertion verbatim.

Not goals: deleting behavioral tests to reduce total test count; mass-merging existing `< 80`-line test files (small
wall-time savings vs high risk of mock, environment, or `agentTestScope` pollution); changing `vitest.config.ts`
isolation (left under **Later**); splitting Playwright `e2e/*.spec.ts` files (all 23 are currently <= 810 lines); or
editing product code and test assertions.

## Current state

Measured at `b9ac5ebc7` (699 Vitest files; median 314 lines, p90 1,342 lines; latest whole-gate `!slow` run took
90.5 s for 698 files / 12,859 passed + 69 skipped):

| Size band (lines) | Vitest files | Notes                                                         |
| ----------------- | -----------: | ------------------------------------------------------------- |
| `< 80`            |           65 | Advisory only (`--report`); 9 are named in `ownership.json`   |
| `80 – 299`        |          270 | Normal                                                        |
| `300 – 799`       |          229 | Sweet spot                                                    |
| `800 – 1,499`     |           79 | Upper target band                                             |
| `1,500 – 2,499`   |           38 | 25 of these are over the 1,800-line soft target               |
| `2,500 – 2,999`   |            6 | Over hard budget; kept in ratchet (opportunistic split later) |
| `3,000 – 4,999`   |            8 | Wave B split targets                                          |
| `>= 5,000`        |            4 | Wave A split targets (up to 9,423 lines)                      |

The 18 Vitest files currently over 2,500 lines (logical line count per D1):

| File                                                            | Lines | `it`/`test` | `describe` | Env         | `resetModules` | `slow` | Owning guide(s)                                     |
| --------------------------------------------------------------- | ----: | ----------: | ---------: | ----------- | -------------: | -----: | --------------------------------------------------- |
| `server/src/tests/memoryTasks.test.ts`                          | 9,423 |         198 |         15 | `node`      |              0 |      0 | `memory` (also cited by `structured-memory/*`)      |
| `src/lib/Others/StructuredMemory/StructuredMemoryPanel.test.ts` | 6,711 |         138 |          0 | `happy-dom` |              0 |      0 | `structured-memory`                                 |
| `server/src/tests/memoryJobs.test.ts`                           | 5,615 |         100 |         13 | `node`      |              0 |      0 | `memory` (also cited by `structured-memory/*`)      |
| `server/src/tests/structuredMemoryRoutes.test.ts`               | 5,194 |         114 |          0 | `node`      |              0 |      0 | `structured-memory`                                 |
| `server/src/tests/promptRunner.test.ts`                         | 4,880 |          81 |         12 | `node`      |              0 |      1 | `server-generation`                                 |
| `server/src/tests/chatStore.test.ts`                            | 4,727 |          93 |         21 | `node`      |              0 |      0 | `server-resources`                                  |
| `src/ts/storage/tests/chatStore.test.ts`                        | 3,962 |         111 |         22 | `happy-dom` |              1 |      1 | `chat-store`                                        |
| `server/src/tests/assemble.test.ts`                             | 3,531 |          71 |          5 | `node`      |              0 |      0 | `chat-pipeline`                                     |
| `server/src/tests/generationJobs.test.ts`                       | 3,417 |          75 |         13 | `node`      |              0 |      0 | `server-generation`                                 |
| `src/ts/process/serverCommands.test.ts`                         | 3,394 |         104 |         14 | `happy-dom` |              1 |      0 | `chat-pipeline`, `network-jobs`, `scripts-triggers` |
| `server/src/tests/llmProviderAdapters.test.ts`                  | 3,249 |          70 |         10 | `node`      |              0 |      0 | `llm-requests`                                      |
| `server/src/tests/llmRequests.test.ts`                          | 3,055 |          73 |         16 | `node`      |              0 |      0 | `llm-requests`                                      |
| `src/lib/ChatScreens/DefaultChatScreen.drafts.test.ts`          | 2,790 |          61 |          0 | `happy-dom` |              1 |      0 | `draft-recovery` (ratchet only)                     |
| `server/src/tests/mcp.test.ts`                                  | 2,728 |          47 |         10 | `node`      |              0 |      0 | `plugins-mcp` (ratchet only)                        |
| `src/ts/storage/tests/resourceSyncChats.test.ts`                | 2,677 |          70 |         12 | `happy-dom` |              1 |      0 | `resource-sync` (ratchet only)                      |
| `src/ts/network/jobChannel.test.ts`                             | 2,662 |          62 |          8 | `happy-dom` |              1 |      0 | `network-jobs` (ratchet only)                       |
| `src/ts/storage/tests/resourceSyncHydration.test.ts`            | 2,585 |          55 |         13 | `happy-dom` |              1 |      1 | `resource-sync` (ratchet only)                      |
| `server/src/tests/backups.test.ts`                              | 2,510 |          58 |         10 | `node`      |              0 |      1 | `server-backups` (ratchet only)                     |

Repository constraints that any split must honor:

- **CI gate wiring.** `util/ci/check.sh` already runs `pnpm check:tests` (line 75) and `pnpm check:docs` (line 76); any
  check added to `util/testInventory.mjs` is automatically enforced in CI.
- **Exact-name ownership rules.** In `docs/structure/ownership.json`, 9 of the 12 >3,000-line files are matched by exact
  name inside brace lists (lines 158/164/170, 245, 269, 289, 294, 303, 407). Only `StructuredMemoryPanel.test.ts`
  (`src/lib/Others/StructuredMemory/**`, line 500), `generationJobs.test.ts` (`generation*`, line 289), and
  `llm*.test.ts` (line 256) match a wildcard, and extracted non-`.test.ts` helper files need ownership rules too.
- **Slow-test table coupling.** `docs/structure/test-harness.md` lists `slow`-tagged tests in `promptRunner.test.ts`
  (line 260) and `src/ts/storage/tests/chatStore.test.ts` (line 285). Moving a `slow`-tagged test without updating its
  row fails `pnpm check:tests`.
- **Guide references and focused commands.** `docs/structure/structured-memory/` (8 guides) and
  `docs/structure/memory.md` directly name `memoryTasks.test.ts`, `StructuredMemoryPanel.test.ts`, `memoryJobs.test.ts`
  (including `createFakeMemoryTasks` at `memory.md:349`), and `structuredMemoryRoutes.test.ts`. `pnpm check:docs`
  checks every backticked path with a `/` (`missing-path`).
- **One-sided gate scope.** `util/agentTestScope.mjs` tracks cross-side (`src/` <-> `server/`) references per file.
  Extracted helpers must keep client-only and server-only helpers separate so splitting never widens a file's scope.

## Decisions

- **D1. Line-count target, budget, and small-file advisory (Q1).** Measure every Vitest test file collected by
  `findTestFiles` (excluding Playwright `e2e/**/*.spec.ts`, where all 23 files are <= 810 lines) by logical line count
  (`text === "" ? 0 : text.replace(/\n$/, "").split("\n").length`). Set:
  - `TEST_LINES_TARGET = 1_800`: files over target (and within budget/ratchet) emit a non-failing `near` line in
    `pnpm check:tests` so agents know a split is due soon.
  - `TEST_LINES_BUDGET = 2_500`: files over budget (without a ratchet entry) fail `pnpm check:tests`.
  - `TEST_LINES_SMALL = 80`: advisory only in `pnpm check:tests --report`, never fails the check (many `< 80`-line
    files have valid module-isolation or smoke-test reasons).
    The 700-line headroom between `TARGET` and `BUDGET` prevents urgent bug fixes from tripping the gate mid-task or
    incentivizing throwaway tiny files just to dodge the cap.
- **D2. Ratchet file for existing oversized files (`util/testFileBudgets.json`).** Mirror `util/docsBudget.json` from
  Guide Budgets: store a JSON object mapping each existing file over `TEST_LINES_BUDGET` to its current line ceiling
  (18 entries at baseline). `checkFileBudgets` in `util/testInventory.mjs` fails when:
  - any Vitest test file without a ratchet entry exceeds `TEST_LINES_BUDGET`;
  - any ratcheted file exceeds its recorded ceiling;
  - any ratchet entry names a file that no longer exists, is no longer a Vitest file, or is now `<= TEST_LINES_BUDGET`
    (forcing slices to delete cleared entries as they split files).
    Add `util/testFileBudgets.json` to `docs/structure/ownership.json` under `test-harness`.
- **D3. `pnpm check:tests --report`.** Extend `util/testInventory.mjs` CLI to accept `--report` (always exits 0): print
  total Vitest/Playwright counts and total test lines, the size-band histogram, every file over `TEST_LINES_TARGET`
  (with lines, headroom, and ratchet ceiling if any), and the advisory list of Vitest files under `TEST_LINES_SMALL`.
  Normal `pnpm check:tests` stays fast, prints `near` lines for files over `TEST_LINES_TARGET` without failing, and
  fails on budget/ratchet mismatches alongside its existing runner, slow-table, and product-import checks.
- **D4. Test-sizing rules in `docs/structure/test-harness.md`.** Document in `Test rules` and `Test inventory`:
  - Aim for ~300–1,500 lines per Vitest file (`TARGET` 1,800, `BUDGET` 2,500, checked by `pnpm check:tests`).
  - Add small regression tests to an existing related test file rather than creating a new `< 80`-line file, unless
    distinct `vi.mock()` setup, environment (`node` vs `happy-dom`), or `agentTestScope` isolation requires a separate
    file.
  - When a file approaches `TEST_LINES_TARGET`, split by cohesive topic and place shared test setup/fakes in a sibling
    `tests/` helper module (per V7/V8), never importing from one `*.test.ts` into another.
- **D5. Naming and helper layout on splits (Q3).** Keep the base prefix on every split file (`<base>.<topic>.test.ts`)
  so existing substring filters in guide commands (such as `pnpm --silent test:agent memoryTasks` or `memoryJobs`) still
  match the entire split group. Keep the core/primary slice at `<base>.test.ts` when guides name that exact path and the
  file has a clear core slice; where a file splits evenly into peer subsystems, still keep the primary subsystem at
  `<base>.test.ts` (or update every exact-path guide reference and verify with `pnpm check:docs`). Place extracted
  shared fixtures/fakes in a sibling `tests/` helper (`server/src/tests/<base>Harness.ts`,
  `src/lib/Others/StructuredMemory/tests/panelHarness.ts`, `src/ts/storage/tests/<base>Harness.ts`,
  `src/ts/process/tests/serverCommandsHarness.ts`) so `isTestPath` recognizes them as test-only code under V8.
- **D6. Pure-move invariant for every split slice.** Split slices touch **no product code** and **change no test
  assertions**: only move `describe`/`it`/`test` blocks, extract shared setup helpers, and update `ownership.json`,
  `util/testFileBudgets.json`, `docs/structure/` references, and the slow-test table if a `slow`-tagged test moves.
  Every split slice records the original file's Vitest `passed` + `skipped` count before splitting and proves the exact
  same sum across the resulting files after splitting. Each slice lands in its own commit naming the original file so
  `git log` remains traceable.
- **D7. Split scope: Wave A + Wave B (Q2).** Split all 12 Vitest files over 3,000 lines in two waves:
  - **Wave A (Slices 2–5)**: the four `>= 5,000`-line files (highest context-cost reduction).
  - **Wave B (Slices 6–8)**: the eight `3,000–4,999`-line files, grouped into three non-overlapping slices.
    Leave the six `2,500–2,999`-line files in `util/testFileBudgets.json` to split opportunistically when next touched.

## Open questions

- **Q1 (D1): Target / budget thresholds.**
  - _(Recommended)_ `1,800` soft target / `2,500` hard budget / `80` small-file `--report` advisory (18 files ratcheted
    at baseline).
  - Alternative: `1,500` / `2,000` (stricter, starts with 30 files ratcheted).
- **Q2 (D7): Split scope for existing giant files.**
  - _(Recommended)_ Wave A (`>= 5,000` lines, 4 files) + Wave B (`3,000–4,999` lines, 8 files) = 12 files total.
  - Alternative: Wave A only (4 files), leaving the eight `3,000–4,999`-line files ratcheted until touched.
- **Q3 (D5): Keeping `<base>.test.ts` on split.**
  - _(Recommended)_ Keep the core slice at `<base>.test.ts` and move topic slices to `<base>.<topic>.test.ts`, updating
    guide prose where topics moved. Preserves exact-path focused commands in guides.
  - Alternative: rename all parts to `<base>.<topic>.test.ts` and remove `<base>.test.ts`, updating every exact-path
    guide reference (verified by `pnpm check:docs`).

## Slices

Every split slice (Slices 2–8):

- Work on a branch or worktree off `dev` (not directly on `dev`, so `agentTestScope` stays active and unrelated edits on
  `dev` stay isolated).
- Record the before/after Vitest `passed` + `skipped` counts of the split file(s) in the commit message (must match
  exactly) and keep every resulting file `<= TEST_LINES_TARGET` (1,800 lines) where natural seams allow (always
  `<= TEST_LINES_BUDGET`, 2,500 lines).
- Remove cleared entries from `util/testFileBudgets.json`, update `docs/structure/ownership.json` and any `docs/structure/`
  references found by `rg`, and run `pnpm check`, `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`, and
  focused `pnpm --silent test:agent` on the split files.

### Slice 0: test-size check, ratchet, and `--report` (D1–D3; needs nothing) — _small_

- Files: `util/testInventory.mjs`, `util/testInventory.test.ts`, `util/testFileBudgets.json`,
  `docs/structure/ownership.json`.
- Add `TEST_LINES_TARGET` (1,800), `TEST_LINES_BUDGET` (2,500), `TEST_LINES_SMALL` (80), `checkFileBudgets`, and
  `--report` to `util/testInventory.mjs`, exporting the pure helpers for unit tests.
- Generate `util/testFileBudgets.json` with the 18 existing files `> 2,500` lines at their current line counts, and
  register `util/testFileBudgets.json` in `docs/structure/ownership.json` (`test-harness`, line 785).
- Cover normal budget pass/fail, `near` warnings, ratchet pass/fail, stale ratchet entry failure, Playwright exclusion,
  and `--report` output in `util/testInventory.test.ts`.
- Verification: `pnpm check:tests`, `pnpm check:tests --report`, `pnpm check:docs`, `pnpm check`,
  `pnpm --silent test:agent util/testInventory.test.ts`.

### Slice 1: test-harness rules and docs (D4; needs 0) — _small_

- Files: `docs/structure/test-harness.md` (`Files` / `Test inventory`, `Recipes`, `Test rules`).
- Document the line target/budget, `util/testFileBudgets.json`, `pnpm check:tests --report`, and the sizing guidelines
  (extend existing related files before creating `< 80`-line files; split before `TEST_LINES_BUDGET` into
  `<base>.<topic>.test.ts` + sibling `tests/` helpers).
- Verification: `pnpm check:docs`, `pnpm check:tests`, `pnpm format:check`.

### Slice 2 (Wave A): split `server/src/tests/memoryTasks.test.ts` (9,423 lines, 198 tests; D5–D6; needs 0) — _medium_

- Files: `server/src/tests/memoryTasks.test.ts` -> `server/src/tests/memoryTasksHarness.ts` + ~5–6 topic files (natural
  seams at `b9ac5ebc7`: HypaV3 queue/lease/wiring L720–2701 kept in `memoryTasks.test.ts`; Structured Memory core tasks
  L2702–2871; batched page updates L2872–3938; automatic Timeline chapters L3939–9423 split into 2–3 sub-topics by
  `describe`/scenario), `util/testFileBudgets.json`, `docs/structure/ownership.json` (L269), and referencing guides
  (`docs/structure/memory.md`, `docs/structure/structured-memory/{page-updates,read,rebuild,lifecycle,writer}.md`).
- Verification: exact 198-test parity (`pnpm --silent test:agent server/src/tests/memoryTasks`), `pnpm check`,
  `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`.

### Slice 3 (Wave A): split `src/lib/Others/StructuredMemory/StructuredMemoryPanel.test.ts` (6,711 lines, 138 tests; D5–D6; needs 0) — _medium_

- Files: `src/lib/Others/StructuredMemory/StructuredMemoryPanel.test.ts` ->
  `src/lib/Others/StructuredMemory/tests/panelHarness.ts` (covered by `ownership.json` L500 `**`) + ~4–5
  `StructuredMemoryPanel*.test.ts` files by tab/flow (core/tabs in `StructuredMemoryPanel.test.ts`, plus pages/export,
  threads, rebuild/reset, receipts/controls), `util/testFileBudgets.json`, and referencing guides
  (`docs/structure/structured-memory/{pages,read,rebuild,threads,lifecycle,projection}.md`).
- Verification: exact 138-test parity (`pnpm --silent test:agent src/lib/Others/StructuredMemory`), `pnpm check`,
  `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`.

### Slice 4 (Wave A): split `server/src/tests/memoryJobs.test.ts` (5,615 lines, 100 tests; D5–D6; needs 0) — _medium_

- Files: `server/src/tests/memoryJobs.test.ts` -> `server/src/tests/memoryJobsHarness.ts` (holding the real-stack
  helpers and `createFakeMemoryTasks`) + ~3–4 files (natural seams at `b9ac5ebc7`: HypaV3/HypaV2/SupaMemory/Hanurai/
  per-chat/no-memory-trim L735–1751 in `memoryJobs.test.ts`; HypaV3 with memory task service L1817–3330; Structured
  Memory hand-offs, candidates, gaps, story-date anchors, and receipts L3331–5615 in 1–2 files),
  `util/testFileBudgets.json`, `docs/structure/ownership.json` (L269), `docs/structure/memory.md` (update
  `createFakeMemoryTasks` path at L349), and `docs/structure/structured-memory/{page-updates,read,lifecycle,writer}.md`.
- Verification: exact 100-test parity (`pnpm --silent test:agent server/src/tests/memoryJobs`), `pnpm check`,
  `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`.

### Slice 5 (Wave A): split `server/src/tests/structuredMemoryRoutes.test.ts` (5,194 lines, 114 tests; D5–D6; needs 0) — _medium_

- Files: `server/src/tests/structuredMemoryRoutes.test.ts` -> `server/src/tests/structuredMemoryRoutesHarness.ts` +
  ~3–4 `structuredMemoryRoutes*.test.ts` files by route group (read/projection, pages/import/export,
  rebuild/chapters/commands, lifecycle/restore/fence), `util/testFileBudgets.json`, `docs/structure/ownership.json`
  (L303), and `docs/structure/structured-memory/{records,pages,read,rebuild,lifecycle,writer,projection}.md`.
- Verification: exact 114-test parity (`pnpm --silent test:agent server/src/tests/structuredMemoryRoutes`), `pnpm check`,
  `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`.

### Slice 6 (Wave B): split `promptRunner`, `assemble`, and `generationJobs` tests (D5–D6; needs 0) — _medium_

- Files:
  - `server/src/tests/promptRunner.test.ts` (4,880 lines, 81 tests, 1 `slow` tag) -> `promptRunnerHarness.ts` + ~3 files.
    Keep the `slow`-tagged checkpoint test in `promptRunner.test.ts` or update `docs/structure/test-harness.md` L260.
  - `server/src/tests/assemble.test.ts` (3,531 lines, 71 tests) -> `assembleHarness.ts` + ~2–3 files.
  - `server/src/tests/generationJobs.test.ts` (3,417 lines, 75 tests) -> `generationJobsHarness.ts` + ~2–3 files.
  - `util/testFileBudgets.json`, `docs/structure/ownership.json` (L245, L289), and guide mentions
    (`docs/structure/{server-generation,chat-pipeline,scripts-triggers,diagnostics,llm-requests,test-harness}.md`,
    `docs/structure/structured-memory/{read,writer}.md`).
- Verification: exact per-file test-count parity (81 / 71 / 75),
  `pnpm --silent test:agent --tags-filter=slow server/src/tests/promptRunner`, `pnpm check`, `pnpm check:tests`,
  `pnpm check:docs`, `pnpm format:check`.

### Slice 7 (Wave B): split server `chatStore`, client `chatStore`, and `serverCommands` tests (D5–D6; needs 0) — _medium_

- Files:
  - `server/src/tests/chatStore.test.ts` (4,727 lines, 93 tests) -> `chatStoreHarness.ts` + ~3 files.
  - `src/ts/storage/tests/chatStore.test.ts` (3,962 lines, 111 tests, 1 `slow` tag, 1 `vi.resetModules`) ->
    `src/ts/storage/tests/chatStoreHarness.ts` + ~2–3 files. Keep the `slow`-tagged chat-create test in
    `chatStore.test.ts` or update `docs/structure/test-harness.md` L285. Avoid multiplying `vi.resetModules()` calls.
  - `src/ts/process/serverCommands.test.ts` (3,394 lines, 104 tests, 1 `vi.resetModules`) ->
    `src/ts/process/tests/serverCommandsHarness.ts` + ~2–3 files.
  - `util/testFileBudgets.json`, `docs/structure/ownership.json` (L158/164/170, L294, L407), and guide mentions
    (`docs/structure/{chat-store,network-jobs,diagnostics,plugin-chat-instances,test-harness}.md`,
    `docs/structure/structured-memory/{lifecycle,projection}.md`).
- Verification: exact per-file test-count parity (93 / 111 / 104),
  `pnpm --silent test:agent --tags-filter=slow src/ts/storage/tests/chatStore`, `pnpm check`, `pnpm check:tests`,
  `pnpm check:docs`, `pnpm format:check`.

### Slice 8 (Wave B): split `llmProviderAdapters` and `llmRequests` tests (D5–D6; needs 0) — _small_

- Files:
  - `server/src/tests/llmProviderAdapters.test.ts` (3,249 lines, 70 tests) -> `llmProviderAdaptersHarness.ts` + ~2 files.
  - `server/src/tests/llmRequests.test.ts` (3,055 lines, 73 tests) -> `llmRequestsHarness.ts` + ~2 files.
  - `util/testFileBudgets.json`, `docs/structure/ownership.json` (L256 for any extracted helper), and
    `docs/structure/llm-requests.md`.
- Verification: exact per-file test-count parity (70 / 73), `pnpm --silent test:agent server/src/tests/llm`,
  `pnpm check`, `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`.

### Slice 9: close and gate check (needs all selected slices) — _small_

- Run `pnpm check:tests --report`, `pnpm check:tests`, `pnpm check:docs`, `pnpm check`, `pnpm format:check`, and
  `pnpm --silent test:agent --whole --force` (plus `--tags-filter=slow` on `promptRunner` and client `chatStore`).
- Verify total executed Vitest tests match or exceed baseline with zero dropped cases and compare whole-gate wall time
  against the `b9ac5ebc7` baseline (90.5 s).
- Archive this plan per [Archive Procedure](../archived-plan/README.md#archive-procedure).

## Recommended order

1. Land **Slice 0** then **Slice 1** first so the budget check, ratchet, and sizing rules guard every split slice.
2. Land **Wave A (Slices 2–5)**. Each slice splits a disjoint test file, though Slices 2–5 share
   `util/testFileBudgets.json`, `docs/structure/ownership.json`, and `docs/structure/structured-memory/*.md`; running
   them sequentially avoids merge conflicts in those shared metadata files, or run them in parallel worktrees with a
   short merge reconciliation.
3. Land **Wave B (Slices 6–8)** (skip if Q2 chooses Wave A only). Slices 6, 7, and 8 touch disjoint source trees and
   overlap only on `util/testFileBudgets.json`, `docs/structure/ownership.json`, and `docs/structure/test-harness.md`
   (only if a `slow`-tagged test moves).
4. Finish with **Slice 9**.

## Verification

Baseline at `b9ac5ebc7`:

- `pnpm check:tests`: 722 test files (699 Vitest, 23 Playwright), 18 Vitest files `> 2,500` lines, 12 files `> 3,000`
  lines, 4 files `>= 5,000` lines.
- Whole gate (`!slow`, 2026-11-29 cached run): 90.5 s wall, 698 files, 12,859 passed, 69 skipped.

Per-slice checks:

- Before/after test count parity on the split file(s) (`passed` + `skipped` identical).
- `pnpm check`, `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`.
- Focused `pnpm --silent test:agent <split prefix>` (plus `--tags-filter=slow` when touching a file with `slow` tags).
- `rg` check for renamed test file basenames across `src`, `server`, `shared`, `public`, `util`, `e2e`, and `docs`
  (invariant V4).

Close-out check (Slice 9):

- `pnpm --silent test:agent --whole --force` passes with no lost tests and comparable wall time.
- `pnpm check:tests --report` shows 0 files `> 3,000` lines (or 0 files `>= 5,000` lines if Wave A only) and at most 6
  ratcheted files in `util/testFileBudgets.json`.

## Out of scope

- Deleting behavioral tests or reducing coverage to shorten the gate.
- Mass-merging the 65 existing `< 80`-line Vitest files (low wall-time savings vs mock, environment, and
  `agentTestScope` coupling risks).
- Splitting Playwright `e2e/*.spec.ts` specs (all 23 are currently <= 810 lines).
- Splitting the six `2,500–2,999`-line files in this run (left ratcheted for opportunistic splitting).

## Later

- Opportunistically split the six remaining ratcheted files (`DefaultChatScreen.drafts.test.ts`, `mcp.test.ts`,
  `resourceSyncChats.test.ts`, `jobChannel.test.ts`, `resourceSyncHydration.test.ts`, `backups.test.ts`) when touched,
  then delete `util/testFileBudgets.json` once empty.
- If whole-gate wall time crosses ~2 minutes as the suite grows, evaluate the two-project `isolate: false` split left
  open in [Where the gate's time goes](../reports/measurements/toolchain/test-gate-cpu-profile-2026-11-12.md).
- Fix the flaky test entries recorded in `node_modules/.cache/agent-test/flaky.jsonl`
  (`DefaultChatScreen.screenshot.test.ts`) in a separate bug-fix task.
