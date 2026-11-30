# Test File Budgets Plan

Status: drafted 2026-11-30; Decisions D1–D7 were accepted by the owner on 2026-11-30 (Q1–Q3 below, all recommended).
Landed: 0 (4471f37e4), 1 (742a14dcc), 3 (e9ae0b610), 2 (b1dea5147), 4 (c398b2212), 6 (038d1075a), 5 (407693eff), 7 (000aba872), 8 (c19292e9f).
Measurements and code anchors were taken at `b9ac5ebc7` on `dev`; re-verify anchors before
editing (`STRUCTURE.md` protocol step 5). Audited 2026-11-30
([report](../reports/audits/plan-runner/test-file-budgets-2026-11-30.md)); D2a was added by that audit.

Sources: the owner's 2026-11-30 request to bound test-file growth and split oversized test files without discarding
behavioral coverage; the test-suite inventory at `b9ac5ebc7` (722 test files: 699 Vitest, 23 Playwright; 404,468
logical lines in them, 395,540 of those in Vitest files; +196 test files over the preceding 33 days);
[test-harness](../structure/test-harness.md) (`Flows`, `Test rules`, `Slow-test table`);
[Where the gate's time goes](../reports/measurements/toolchain/test-gate-cpu-profile-2026-11-12.md) (per-file isolation
cost ~0.57 CPU-seconds, ~0.03 s wall across ~19 busy threads); and
[Guide Budgets](../archived-plan/README.md) (`9a1bf0afe:docs/plan/guide-budgets.md`; the `target`/`budget`/`near` split
lives on in `util/docsBudget.mjs`, its ceilings file does not).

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

Measured at `b9ac5ebc7` (699 Vitest files; median 313 lines, p90 1,341 lines; the
last cached whole-gate `!slow` run, of an older 698-file tree on 2026-11-29, took 90.5 s; the baseline the close-out
uses is in **Verification**):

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
| `src/lib/ChatScreens/DefaultChatScreen.drafts.test.ts`          | 2,790 |          61 |          0 | `happy-dom` |              1 |      0 | `chat-pipeline` (ratchet only)                      |
| `server/src/tests/mcp.test.ts`                                  | 2,728 |          47 |         10 | `node`      |              0 |      0 | `mcp` (ratchet only)                                |
| `src/ts/storage/tests/resourceSyncChats.test.ts`                | 2,677 |          70 |         12 | `happy-dom` |              1 |      0 | `resource-sync` (ratchet only)                      |
| `src/ts/network/jobChannel.test.ts`                             | 2,662 |          62 |          8 | `happy-dom` |              1 |      0 | `network-jobs` (ratchet only)                       |
| `src/ts/storage/tests/resourceSyncHydration.test.ts`            | 2,585 |          55 |         13 | `happy-dom` |              1 |      1 | `resource-sync` (ratchet only)                      |
| `server/src/tests/backups.test.ts`                              | 2,510 |          58 |         10 | `node`      |              0 |      1 | `server-backups` (ratchet only)                     |

Repository constraints that any split must honor:

- **CI gate wiring.** `util/ci/check.sh` already runs `pnpm check:tests` (line 75) and `pnpm check:docs` (line 76); any
  check added to `util/testInventory.mjs` is automatically enforced in CI.
- **Exact-name ownership rules.** In `docs/structure/ownership.json`, 8 of the 12 >3,000-line files are matched by exact
  name inside brace lists (lines 158/164/170, 245, 269, 289, 294, 303, 407). `StructuredMemoryPanel.test.ts`
  (`src/lib/Others/StructuredMemory/**`, line 500), `generationJobs.test.ts` (`generation*`, line 289), and both
  `llm*.test.ts` files (line 256) match a wildcard. Extracted non-`.test.ts` helper files need ownership rules too, and a
  new file no rule names falls to a broad fallback rule without any check failing.
- **Slow-test table coupling.** `docs/structure/test-harness.md` lists `slow`-tagged tests in `promptRunner.test.ts`
  (line 260) and `src/ts/storage/tests/chatStore.test.ts` (line 285). Moving a `slow`-tagged test without updating its
  row fails `pnpm check:tests`.
- **Guide references and focused commands.** `docs/structure/structured-memory/` (9 guides) and
  `docs/structure/memory.md` directly name `memoryTasks.test.ts`, `StructuredMemoryPanel.test.ts`, `memoryJobs.test.ts`
  (including `createFakeMemoryTasks` at `memory.md:349`), and `structuredMemoryRoutes.test.ts`. `pnpm check:docs`
  checks every backticked path with a `/` (`missing-path`, which resolves globs and braces) but not what a command
  selects: a filter naming `memoryTasks.test.ts` does not match `memoryTasks.pages.test.ts`, so an exact-file command
  passes while it skips the moved cases.
- **One-sided gate scope.** `util/agentTestScope.mjs` tracks cross-side (`src/` <-> `server/`) references per file.
  Extracted helpers must keep client-only and server-only helpers separate, and a cross-side import stays in the part
  that needs it, so splitting never widens a file's scope.
- **Mocks and environment.** Five of the 12 targets call `vi.mock` or `vi.hoisted`: `StructuredMemoryPanel`,
  `structuredMemoryRoutes`, client `chatStore`, `serverCommands`, and `llmProviderAdapters`. Vitest hoists them only
  within their own module, so each part keeps its own hoisted handles and registrations and loads shared factories
  inside them ([test-harness](../structure/test-harness.md), `Mock factories`). The default environment is `happy-dom`:
  every server part needs its own `// @vitest-environment node` directive.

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
- **D2. Ratchet file for existing oversized files (`util/testFileBudgets.json`).** A new file, written for this check: a
  JSON object mapping each existing file over `TEST_LINES_BUDGET` to its current line ceiling (18 entries at baseline,
  sorted by path, one per line; a missing file counts as empty, invalid JSON or a ceiling that is not a positive integer
  fails). `checkFileBudgets` in `util/testInventory.mjs` adds its failures to `checkInventory`'s list and fails when:
  - any Vitest test file without a ratchet entry exceeds `TEST_LINES_BUDGET`;
  - any ratcheted file exceeds its recorded ceiling;
  - any ratchet entry names a file that no longer exists, is no longer a Vitest file, or is now `<= TEST_LINES_BUDGET`
    (forcing slices to delete cleared entries as they split files).
- **D2a. Shared metadata (added by the plan audit).** The split slices must not edit the same rows of shared files:
  - **Ownership**: Slice 0 broadens the existing rules once so that `<base>.<topic>.test.ts` and the D5 helper of every
    split target already resolve to the original file's guide(s) (`pnpm docs:owner <path>` on the future names). It
    extends rules that match tracked files (a rule matching no tracked path fails `check:docs`) and keeps the three shared
    `serverCommands` rules' match strings identical. No split slice edits `docs/structure/ownership.json`.
  - **Guides**: Slice 1 converts every guide reference to a split target into a group form once. No split slice edits a
    guide, except Slice 4 (`docs/structure/memory.md`, the `createFakeMemoryTasks` path) and Slice 8
    (`docs/structure/llm-requests.md`, the `fakeStore` and adapter-oracle paths). `slow`-tagged cases stay in
    `<base>.test.ts`, so the slow-test table does not change.
  - **Ratchet**: `util/testFileBudgets.json` is the one file every split slice edits, and only to delete its own entries.
    It does not keep slices from running side by side. A cherry-pick conflict in it is resolved by deleting the landing
    slice's own entries from the integrated file, and nothing else; `pnpm check:tests` then proves the result.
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
  so a directory-qualified prefix filter (such as `server/src/tests/memoryTasks`) matches the entire split group. Keep
  the core/primary slice at `<base>.test.ts`, with every `slow`-tagged case. Guide commands and prose use the prefix or
  a glob (`server/src/tests/memoryTasks*.test.ts`), because the exact file name no longer covers the group (D2a). Place
  extracted shared fixtures/fakes in a sibling `tests/` helper (`server/src/tests/<base>Harness.ts`,
  `src/lib/Others/StructuredMemory/tests/panelHarness.ts`, `src/ts/storage/tests/<base>Harness.ts`,
  `src/ts/process/tests/serverCommandsHarness.ts`) so `isTestPath` recognizes them as test-only code under V8. Reuse an
  existing helper (`memoryFixtures.ts`, `testSupport.ts`, `mutationStoresHarness.ts`) where it already fits. The line
  budget does not measure helpers.
- **D6. Pure-move invariant for every split slice.** Split slices touch **no product code** and **change no test
  assertions**: only move `describe`/`it`/`test` blocks, extract shared setup helpers, delete their own
  entries of `util/testFileBudgets.json`, and update the references D2a leaves to them. A test keeps its full name: a part
  repeats the enclosing `describe` titles.
  Every split slice measures the original file's count before splitting with one `pnpm --silent test:agent --all
<directory-qualified prefix>` run (`--all` so `slow`-tagged cases run and nothing is counted twice) and proves the
  same `passed` and `skipped` counts for the same prefix after splitting. The static counts in this plan (`it`/`test`
  column) are source occurrences, not test instances: `it.each` and registration loops expand, so they are no acceptance
  number. The sorted source lines that open a test (`it(`, `test(`, `it.each(` and the like, trimmed) are identical before and after as well. Each slice lands in its own commit naming the original file so
  `git log` remains traceable.
- **D7. Split scope: Wave A + Wave B (Q2).** Split all 12 Vitest files over 3,000 lines in two waves:
  - **Wave A (Slices 2–5)**: the four `>= 5,000`-line files (highest context-cost reduction).
  - **Wave B (Slices 6–8)**: the eight `3,000–4,999`-line files, grouped into three non-overlapping slices.
    Leave the six `2,500–2,999`-line files in `util/testFileBudgets.json` to split opportunistically when next touched.

## Open questions

Owner's answers, 2026-11-30: the recommended option of Q1, Q2, and Q3. D1–D7 stand as written.

- **Q1 (D1): Target / budget thresholds.**
  - _(Recommended)_ `1,800` soft target / `2,500` hard budget / `80` small-file `--report` advisory (18 files ratcheted
    at baseline).
  - Alternative: `1,500` / `2,000` (stricter, starts with 30 files ratcheted).
- **Q2 (D7): Split scope for existing giant files.**
  - _(Recommended)_ Wave A (`>= 5,000` lines, 4 files) + Wave B (`3,000–4,999` lines, 8 files) = 12 files total.
  - Alternative: Wave A only (4 files), leaving the eight `3,000–4,999`-line files ratcheted until touched.
- **Q3 (D5): Keeping `<base>.test.ts` on split.**
  - _(Recommended)_ Keep the core slice at `<base>.test.ts` and move topic slices to `<base>.<topic>.test.ts`, updating
    guide references to group prefixes (D2a).
  - Alternative: rename all parts to `<base>.<topic>.test.ts` and remove `<base>.test.ts`. D2a's group references would
    still hold; the slow-table rows would change with the two `slow`-tagged cases.

## Slices

Every split slice (Slices 2–8):

- Work on a branch or worktree off `dev` (not directly on `dev`, so `agentTestScope` stays active and unrelated edits on
  `dev` stay isolated).
- Record the before/after Vitest counts of the split file(s) in the commit message (D6, must match exactly) and keep every
  resulting file `<= TEST_LINES_TARGET` (1,800 lines) where natural seams allow (always `<= TEST_LINES_BUDGET`, 2,500
  lines). Check each target by its own directory-qualified prefix: `chatStore` alone selects both sides, and
  `server/src/tests/llm` selects ten files.
- Remove only its own cleared entries from `util/testFileBudgets.json`; edit no ownership rule and no guide beyond D2a.
  A comment in another file that names a moved scenario is updated by the slice that moves it (`rg` for the basename).
- Run `pnpm check`, `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`, and focused
  `pnpm --silent test:agent --all <prefix>` on the split files.

### Slice 0: test-size check, ratchet, and `--report` (D1–D3; needs nothing) — _small_

- Files: `util/testInventory.mjs`, `util/testInventory.test.ts`, `util/testFileBudgets.json`,
  `docs/structure/ownership.json`.
- Add `TEST_LINES_TARGET` (1,800), `TEST_LINES_BUDGET` (2,500), `TEST_LINES_SMALL` (80), `checkFileBudgets`, and
  `--report` to `util/testInventory.mjs`, exporting the pure helpers for unit tests.
- Generate `util/testFileBudgets.json` with the 18 existing files `> 2,500` lines at their current line counts, and
  register `util/testFileBudgets.json` in `docs/structure/ownership.json` (`test-harness`, line 785).
- Broaden the ownership rules of the 12 split targets (D2a) and check the future names with `pnpm docs:owner`.
- Reject an unknown CLI argument; today the script ignores all arguments.
- Cover normal budget pass/fail, `near` warnings, ratchet pass/fail, stale ratchet entry failure, Playwright exclusion,
  and `--report` output in `util/testInventory.test.ts`.
- Verification: `pnpm check:tests`, `pnpm check:tests --report`, `pnpm check:docs`, `pnpm check`,
  `pnpm --silent test:agent util/testInventory.test.ts`.

### Slice 1: test-harness rules and guide references (D2a, D4; needs 0) — _small_

- Files: `docs/structure/test-harness.md` (`Files` / `Test inventory`, `Recipes`, `Test rules`), and the guides that name
  a split target: `docs/structure/{chat-pipeline,chat-store,diagnostics,llm-requests,network-jobs,plugin-chat-instances,scripts-triggers,server-generation,server-resources}.md`
  and `docs/structure/structured-memory/{records,pages,read,rebuild,threads,lifecycle,writer,page-updates,projection}.md`.
- Convert every reference to one of the 12 split targets into a form that also covers its future parts: a
  directory-qualified prefix or a `*` glob in a command, a glob in prose. A bare `<base>.test.ts` file name in prose
  becomes `<base>*.test.ts`. Single-scenario prose is
  converted too. Only these stay as they are, for Slices 4 and 8: `createFakeMemoryTasks` in `memory.md`, `fakeStore` and
  the adapter oracle in `llm-requests.md`, and the slow-table rows. Run each converted command's filter once on today's tree to confirm it still selects at least the files it
  selected before. Keep the guides inside their byte budgets.
- Document the line target/budget, `util/testFileBudgets.json`, `pnpm check:tests --report`, and the sizing guidelines
  (extend existing related files before creating `< 80`-line files; split before `TEST_LINES_BUDGET` into
  `<base>.<topic>.test.ts` + sibling `tests/` helpers).
- Verification: `pnpm check`, `pnpm check:docs`, `pnpm check:tests`, `pnpm format:check`.

### Slice 2 (Wave A): split `server/src/tests/memoryTasks.test.ts` (9,423 lines; D5–D6; needs 0, 1) — _medium_

- Files: `server/src/tests/memoryTasks.test.ts` -> `server/src/tests/memoryTasksHarness.ts` + ~5–6 topic files,
  `util/testFileBudgets.json`. Natural seams at `b9ac5ebc7`: the HypaV3 suites L720–2701 kept in `memoryTasks.test.ts`
  (they may need a part of their own to stay under the target); the single `structured memory tasks` describe from L2702
  (its hooks and shared helpers first), which holds `batched page updates` (L2872), `automatic Timeline chapters`
  (L3939–4105), and from L4107 many ordinary cases on recording, rebuild, page text, and task lifecycle, to be grouped by
  scenario into several parts, each repeating that `describe`.
- Verification: D6 parity (static anchors 197 declarations / 257 expanded; `pnpm --silent test:agent --all
server/src/tests/memoryTasks`), `pnpm check`, `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`.

### Slice 3 (Wave A): split `src/lib/Others/StructuredMemory/StructuredMemoryPanel.test.ts` (6,711 lines; D5–D6; needs 0, 1) — _medium_

- Files: `src/lib/Others/StructuredMemory/StructuredMemoryPanel.test.ts` ->
  `src/lib/Others/StructuredMemory/tests/panelHarness.ts` + ~4–5 `StructuredMemoryPanel.<topic>.test.ts` files by tab/flow
  (core/tabs in `StructuredMemoryPanel.test.ts`, plus pages/export, threads, rebuild/reset, receipts/controls),
  `util/testFileBudgets.json`. Keep each part's `vi.mock`/`vi.hoisted` registrations in the part.
- Verification: D6 parity (`pnpm --silent test:agent --all src/lib/Others/StructuredMemory/StructuredMemoryPanel`, which
  leaves out `TimelineTab.test.ts`; 136 declarations / 151 expanded), `pnpm check`, `pnpm check:tests`, `pnpm check:docs`,
  `pnpm format:check`.

### Slice 4 (Wave A): split `server/src/tests/memoryJobs.test.ts` (5,615 lines; D5–D6; needs 0, 1) — _medium_

- Files: `server/src/tests/memoryJobs.test.ts` -> `server/src/tests/memoryJobsHarness.ts` (holding the real-stack
  helpers and `createFakeMemoryTasks`) + ~3–4 files, `util/testFileBudgets.json`, `docs/structure/memory.md` (the
  `createFakeMemoryTasks` path at L349). Natural seams at `b9ac5ebc7`: HypaV3/HypaV2/SupaMemory/Hanurai/per-chat/
  no-memory-trim L735–1816 in `memoryJobs.test.ts`, with the five missing-metadata cases at L709 that precede them;
  HypaV3 with the memory task service L1817–3330; Structured Memory hand-offs, candidates, gaps, story-date anchors, and
  receipts L3331–5615 in 1–2 files.
- Verification: D6 parity (`pnpm --silent test:agent --all server/src/tests/memoryJobs`; 98 declarations / 117
  expanded), `pnpm check`, `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`.

### Slice 5 (Wave A): split `server/src/tests/structuredMemoryRoutes.test.ts` (5,194 lines; D5–D6; needs 0, 1) — _medium_

- Files: `server/src/tests/structuredMemoryRoutes.test.ts` -> `server/src/tests/structuredMemoryRoutesHarness.ts` +
  ~3–4 `structuredMemoryRoutes.<topic>.test.ts` files by route group (read/projection, pages/import/export,
  rebuild/chapters/commands, lifecycle/restore/fence), `util/testFileBudgets.json`. Keep the `vi.mock`/`vi.hoisted`
  registrations in each part that uses them.
- Verification: D6 parity (`pnpm --silent test:agent --all server/src/tests/structuredMemoryRoutes`; 109 declarations /
  132 expanded), `pnpm check`, `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`.

### Slice 6 (Wave B): split `promptRunner`, `assemble`, and `generationJobs` tests (D5–D6; needs 0, 1) — _medium_

- Files:
  - `server/src/tests/promptRunner.test.ts` (4,880 lines, 1 `slow` tag) -> `promptRunnerHarness.ts` + ~3 files. Keep the
    `slow`-tagged checkpoint test in `promptRunner.test.ts`.
  - `server/src/tests/assemble.test.ts` (3,531 lines) -> `assembleHarness.ts` + ~2–3 files.
  - `server/src/tests/generationJobs.test.ts` (3,417 lines) -> `generationJobsHarness.ts` + ~2–3 files.
  - `util/testFileBudgets.json`, and comments naming a moved scenario (`shared/contextReport.test.ts`,
    `server/src/tests/{generations,generationDeltaChunks,generationLock,regexScriptsTask}.test.ts`,
    `server/src/tests/fixtures/baseline/README.md`).
- Verification: D6 parity per file (81/113, 71/85, 75/82 declarations/expanded), each by its directory-qualified prefix,
  `pnpm --silent test:agent --tags-filter=slow server/src/tests/promptRunner`, `pnpm check`, `pnpm check:tests`,
  `pnpm check:docs`, `pnpm format:check`.

### Slice 7 (Wave B): split server `chatStore`, client `chatStore`, and `serverCommands` tests (D5–D6; needs 0, 1) — _medium_

- Files:
  - `server/src/tests/chatStore.test.ts` (4,727 lines) -> `chatStoreHarness.ts` + ~3 files.
  - `src/ts/storage/tests/chatStore.test.ts` (3,962 lines, 1 `slow` tag, 1 `vi.resetModules`) ->
    `src/ts/storage/tests/chatStoreHarness.ts` + ~2–3 files. Keep the `slow`-tagged chat-create test in
    `chatStore.test.ts`. Avoid multiplying `vi.resetModules()` calls, and keep `vi.mock`/`vi.hoisted` in each part.
  - `src/ts/process/serverCommands.test.ts` (3,394 lines, 1 `vi.resetModules` in `beforeEach`) ->
    `src/ts/process/tests/serverCommandsHarness.ts` + ~2–3 files, same rules.
  - `util/testFileBudgets.json`.
- Verification: D6 parity per file (87/98, 109/114, 103/117 declarations/expanded), each by its directory-qualified
  prefix (`server/src/tests/chatStore`, `src/ts/storage/tests/chatStore`, `src/ts/process/serverCommands`),
  `pnpm --silent test:agent --tags-filter=slow src/ts/storage/tests/chatStore`, `pnpm check`, `pnpm check:tests`,
  `pnpm check:docs`, `pnpm format:check`.

### Slice 8 (Wave B): split `llmProviderAdapters` and `llmRequests` tests (D5–D6; needs 0, 1) — _small_

- Files:
  - `server/src/tests/llmProviderAdapters.test.ts` (3,249 lines) -> `llmProviderAdaptersHarness.ts` + ~2 files.
  - `server/src/tests/llmRequests.test.ts` (3,055 lines) -> `llmRequestsHarness.ts` + ~2 files.
  - `util/testFileBudgets.json`, `docs/structure/llm-requests.md` (the `fakeStore` and adapter-oracle references), and
    comments naming a moved scenario (`server/src/tests/{llmResponsesApi,llmRoutes,requestCapture,luaBindings}.test.ts`,
    `src/ts/process/request/tests/transport.test.ts`).
- Verification: D6 parity per file (68/84, 69/78 declarations/expanded), prefixes
  `server/src/tests/llmProviderAdapters` and `server/src/tests/llmRequests`, `pnpm check`, `pnpm check:tests`,
  `pnpm check:docs`, `pnpm format:check`.

### Slice 9: close and gate check (needs all selected slices) — _small_, run by the plan-runner orchestrator

- Run `pnpm check:tests --report`, `pnpm check:tests`, `pnpm check:docs`, `pnpm check`, `pnpm format:check`, and
  `pnpm --silent test:agent --whole --force` (plus `--tags-filter=slow` on `promptRunner` and client `chatStore`).
- Verify total executed Vitest tests match or exceed the fresh baseline in **Verification** with zero dropped cases, and
  compare whole-gate wall time against it (same arguments and the reporter's time, machine load noted).
- Archive this plan per [Archive Procedure](../archived-plan/README.md#archive-procedure).

## Recommended order

1. Land **Slice 0**, then **Slice 1**, so the budget check, ratchet, ownership rules, and guide references are in place
   before any split.
2. Land **Slices 2–8** in any order. Besides `util/testFileBudgets.json` (D2a) they share no file, so they can run side by
   side in worktrees. Skip Slices 6–8 if Q2 chooses Wave A only.
3. Finish with **Slice 9**.

## Verification

Baseline at `b9ac5ebc7`:

- `pnpm check:tests`: 722 test files (699 Vitest, 23 Playwright), 18 Vitest files `> 2,500` lines, 12 files `> 3,000`
  lines, 4 files `>= 5,000` lines.
- Whole gate (`pnpm --silent test:agent --whole --force`) at `fa88ae5e7`, measured 2026-11-30: 13,055 passed, 69 skipped,
  699 files, 115.6 s reporter time (one flaky file rerun alone: `DefaultChatScreen.screenshot.test.ts`, 3.0 s).
- Dated history, not the baseline: the 2026-11-29 cached run of an older 698-file tree took 90.5 s for 12,859 passed and
  69 skipped.

Per-slice checks:

- Before/after test count parity on the split file(s) (D6).
- `pnpm check`, `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`.
- Focused `pnpm --silent test:agent <split prefix>` (`--all` for the split files, so `slow` tags run).
- `rg` check for renamed test file basenames across `src`, `server`, `shared`, `public`, `util`, `e2e`, and `docs`
  (invariant V4).

Close-out check (Slice 9):

- `pnpm --silent test:agent --whole --force` passes with no lost tests and comparable wall time.
- `pnpm check:tests --report` shows 0 files `> 3,000` lines and at most 6 ratcheted files in `util/testFileBudgets.json`
  (Wave A only: 0 files `>= 5,000` lines and at most 14 ratcheted files).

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
