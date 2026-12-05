# Documentation Workflow and Soft Limits Plan

Status: drafted 2026-12-05 at `3d4c80032` from the owner's review of a cross-area agent answer failure
(`/home/codex/metatron-stage/claude`) and the discussion of 2026-12-05 on relaxing the 40 KB guide file cap and the
`docs:read` protocol, committed at `b7fd71a0b`, then audited against the code at that commit
([report](../reports/audits/plan-runner/docs-workflow-soft-limits-2026-12-05.md)) and corrected in the same commit as
the report; no P1 is open, and two P2s on Slice 4's table (A7, A8) are open. Landed: 1 (`84fb56972`), 2 (`d6dbb04c8`), 3 (`134dbbedf`), 4 (`82aa4bb62`). D1, D3, D4, D5, D6, D7, D8, D9, D10 and D12 are the owner's
choices of 2026-12-05; D2 and D11 are this plan's own and open to the owner's change.

Sources: `GUIDE_BYTES_BUDGET`, `GUIDE_BYTES_TARGET`, `LEAF_BYTES_BUDGET`, `LEAF_BYTES_TARGET`, `INDEX_SECTION`,
`INDEX_SECTION_BYTES_BUDGET`, `INDEX_SECTION_BYTES_TARGET`, `ITEM_CHARS_BUDGET`, `PAREN_DEPTH_BUDGET`, `parseGuide`,
`measureDocs`, `checkDocs`, `nearTarget`, `formatCheck`, `formatReport` in `util/docsBudget.mjs`;
`util/docsBudget.test.ts`; `resolveGuide`, `guideNames`, `outline`, `sectionText`, `sectionTexts`, `sectionReport` in
`util/docsRead.mjs`; `util/docsRead.test.ts`; `LINE_MARKERS`, `guideOfArgument`, `docsReadCalls`, `sedRanges`,
`guideEvents`, `emptyTally`, `countEvent`, `formatReport`, `scanTranscripts` in `util/guideReads.mjs`;
`util/guideReads.test.ts`; `package.json`; `util/ci/check.sh`; `AGENTS.md`; `CLAUDE.md`; `STRUCTURE.md`;
`docs/structure/README.md`; `docs/structure/ownership.json`; `docs/structure/build-test-platforms.md`;
`docs/structure/plugin-sandbox.md`; `docs/structure/server-generation.md`; `docs/structure/structured-memory/writer.md`;
`docs/structure/llm-requests.md`; `docs/structure/memory.md`; `docs/structure/ooc-session.md`;
`docs/structure/translation.md`; `registeredHooks` in `src/ts/network/jobChannel.ts`; `createGenerationJob` in
`src/ts/network/generationJobs.ts`; `requestChatData` in `src/ts/process/request/request.ts`; `hasHook` in
`server/src/jobs/channel.ts`; `runRequest` in `server/src/lua/bindings.ts`; `pluginHook` in
`server/src/prompt/scripts.ts`; `jobMemoryBlockingReason` and `createJobMemoryHost` in `server/src/prompt/runner.ts`;
`runMemoryRecord` and `recordInJob` in `server/src/prompt/memory/structured/recordJob.ts`; `DETACHED_MEMORY_CHANNEL` in
`server/src/prompt/memory/memoryTaskHost.ts`; `DETACHED_CHANNEL` in `server/src/translation/runner.ts`;
`NO_GENERATION_HOOKS` in `server/src/routes/ooc.ts`. The identifiers are the anchors. Re-verify each cited location
before editing (`STRUCTURE.md` protocol step 5).

## Goal

Keep section-level reading fast and bounded while removing the friction that pushes agents into line-range slices
(`sed -n`), artificial file splits, and unverified cross-area answers.

- **Two-tier soft reporting for file size (D1, D2, D3).** Whole-file size (`36,000` / `40,000` bytes) stops failing
  `pnpm check:docs`. Instead, the check emits non-failing `near` and `over-soft-limit` warnings, and the agent reports
  affected files directly to the owner so the owner decides whether to split, trim, or keep them as-is. Leaf sections
  (`8,000` bytes), `Repository-Wide Invariants` (`10,000` bytes), item length (`600` chars), parenthesis depth (`2`),
  and every structural/link/path/ownership/verified rule stay hard gates.
- **Section-level search and lower round-trip reading (D4, D5, D6).** `pnpm docs:find` locates sections by term with a
  one-line snippet (no line numbers) and the `pnpm docs:read` command to open them. `pnpm docs:read` adds `--all` for
  whole-guide reads and `<guide>:<heading>` for reading several guides in one call. `pnpm docs:reads` tracks both.
- **Pragmatic reading rules and an Answer Protocol (D7, D8, D9).** Allow `Read` on small guides (`<= 20,000` bytes) and
  during guide edits while keeping `sed -n` line-range slicing forbidden. Narrow the "one focused guide" rule to edits,
  and add an `Answer Protocol` in `STRUCTURE.md` requiring re-routing per area, checking behavior at the consumer,
  attaching `file:line` only to what that line proves, and separating `Not verified` items.
- **Close the cross-cutting documentation gaps that caused real answer errors (D10).** Document detached server work in
  `STRUCTURE.md`, add `### Where plugin hooks apply` in `plugin-sandbox.md`, promote `Record now`'s `tab-bound request`
  branch out of `Limitations` into `Flows`, and repair missing `Coupling` links across the hub guides.

Not goals: changing the leaf, index-section, item-length, or parenthesis-depth hard gates; fixing the 29 stale source
comments from the 2026-12-02 guide audit (separate sweep); modifying user-home Claude hooks or personal skills outside
the repository; merging already-split guides back together (the owner can decide per guide after Slice 1 lands).

## Terms

- **Soft limit (file size)**: `GUIDE_BYTES_BUDGET` (`40,000` bytes) for `STRUCTURE.md` and `docs/structure/**/*.md`.
  Exceeding it emits a non-failing `over-soft-limit` warning (`exit 0`) instead of a failing `ceiling` finding.
- **Two-tier soft warning**: for file size only, `near` covers `GUIDE_BYTES_TARGET + 1 .. GUIDE_BYTES_BUDGET`
  (`36,001 .. 40,000` bytes) and `over-soft-limit` covers `> GUIDE_BYTES_BUDGET` (`40,001+` bytes). Both exit `0`.
- **Small guide**: a guide file whose byte length is at most `SMALL_GUIDE_BYTES` (`20,000` bytes). `Read` and
  `pnpm docs:read <guide> --all` are allowed on small guides without first round-tripping through an outline.
- **Own text**: the lines of one heading from its heading line up to (not including) the next heading of any level,
  matching `ownBytes` in `util/docsBudget.mjs`.
- **Multi-guide read**: a `pnpm docs:read` invocation whose arguments have the form `<guide>:<heading>` (one or more
  arguments), reading sections from one or more guides in a single command.

## Current State

- **File ceiling hard gate and near warnings.** `util/docsBudget.mjs` (`pnpm check:docs`, gated in `util/ci/check.sh`)
  fails with `ceiling` whenever any file in `docs/structure/**/*.md` or `STRUCTURE.md` exceeds `GUIDE_BYTES_BUDGET`
  (`40,000` bytes). At `3d4c80032`, the tree holds 51 files under `docs/structure/` plus `STRUCTURE.md` (`23,068` bytes),
  `1,226,741` bytes total. `pnpm check:docs` prints 9 `near` warnings: 8 files over `36,000` bytes (including
  `docs/structure/server-generation.md` at `39,935` bytes, 65 bytes under the ceiling) and 1 leaf section
  (`docs/structure/memory.md` `### Limitations` at `7,011` bytes). 23 of the 51 files under `docs/structure/` (45%) are
  at or under `20,000` bytes.
- **`docs:read` is top-down and single-guide only.** `util/docsRead.mjs` supports `pnpm docs:read <guide>` (outline) and
  `pnpm docs:read <guide> <heading>...` (one or more headings in one guide). There is no term-search command, no `--all`
  flag, and no multi-guide syntax. Navigating into a nested guide takes several outline-then-section round trips, and
  searching for a concept (`detached`, `replacer`, `oocLog`) forces agents to run `rg` over `docs/structure/`, which
  prints line numbers and frequently leads into prohibited `sed -n` line-range reads that miss adjacent sections.
- **Read tracking covers `Read`, `Bash`/`sed -n`, and single-guide `docs:read`.** `util/guideReads.mjs`
  (`pnpm docs:reads`) matches `LINE_MARKERS` (`docs/structure`, `STRUCTURE`, `docs:read`, `docsRead`), parses
  `docsReadCalls` as `[guide, ...rest]`, and classifies events as `whole`, `ranged`, `bash`, `sed`, or `docsRead`. It
  does not know about `docs:find`, `docs:read --all`, or `<guide>:<heading>` tokens.
- **Ownership fallback already covers new `util/` files.** `docs/structure/ownership.json` has a final fallback rule
  `{ "match": "util/**", "guide": "build-test-platforms" }`, so new `util/docsFind.mjs` and `util/docsFind.test.ts`
  automatically map to `build-test-platforms` without a new manifest entry.
- **Strict blanket reading rules and no Answer Protocol.** `AGENTS.md` and `CLAUDE.md` are identical at `3d4c80032`.
  Both instruct agents to load "the one focused guide" and forbid `cat`, `sed`, and the `Read` tool on `STRUCTURE.md`
  and every guide regardless of file size or task type. `STRUCTURE.md` has `## Agent Read Protocol` (7 steps focused on
  edits; `## Repository-Wide Invariants` is `7,885` bytes under its `10,000`-byte budget) and no `## Answer Protocol`.
  `docs/structure/README.md` `## Size limits` says `pnpm check:docs` "reports `near` above a target and fails above a
  limit"; an edit that introduces a `near` warning names it in the change report and files the trim or split in
  `docs/backlog/found-issues.md` once per guide, and above a hard limit the split lands first in its own commit.
- **Cross-cutting facts and `Coupling` gaps.**
  - `STRUCTURE.md` `## Glossary` defines `generation job` and its owner tab callbacks, with no entry for `detached`
    server work.
  - `docs/structure/plugin-sandbox.md` has no summary table of which request paths actually invoke plugin hooks
    (`registeredHooks` in `src/ts/network/jobChannel.ts` / `createGenerationJob` in `src/ts/network/generationJobs.ts`,
    `hasHook` in `server/src/jobs/channel.ts`, `runRequest` in `server/src/lua/bindings.ts`, `pluginHook` in
    `server/src/prompt/scripts.ts`, `DETACHED_MEMORY_CHANNEL` in `server/src/prompt/memory/memoryTaskHost.ts`,
    `DETACHED_CHANNEL` in `server/src/translation/runner.ts`, `NO_GENERATION_HOOKS` in `server/src/routes/ooc.ts`, and
    `requestChatData` in `src/ts/process/request/request.ts`). Its `## Coupling` links only `tokenizers.md`,
    `global-api.md`, and `mcp.md`.
  - `docs/structure/server-generation.md` `### Generation channels` (`3,510` bytes) mentions only "Detached memory tasks
    keep running" without naming manual detached memory commands or linking the memory/plugin-hook contracts.
  - `docs/structure/structured-memory/writer.md` `### Record now` (`850` bytes) refers to "no tab-bound request" without
    naming `jobMemoryBlockingReason` (`pluginModel` or `requestTrigger` in `server/src/prompt/runner.ts`, called in
    `runMemoryRecord` in `server/src/prompt/memory/structured/recordJob.ts`) or noting that the in-job branch runs
    through the job's request service where plugin hooks apply; the only mention of plugin `beforeRequest` on a job's
    writer request is buried at the end of an unrelated `omitUserMessages` bullet in `### Limitations`.
  - `docs/structure/llm-requests.md` `## Coupling` has zero Markdown links to other guides; `docs/structure/memory.md`
    `## Coupling` links only `llm-requests.md`; `ooc-session.md` and `translation.md` `## Coupling` do not link the
    plugin-hook applicability table.

## Slice Order and Shared Files

Run **Slice 1 first**. Slice 4 touches `docs/structure/server-generation.md`, which is 65 bytes below the current
40,000-byte hard ceiling, so Slice 4 fails `pnpm check:docs` until Slice 1 lands (D11).

Shared files across slices:

- `docs/structure/build-test-platforms.md`: Slice 1 (`### Documentation check`), Slice 2 (`### Documentation check`,
  `## Tests`).
- `docs/structure/README.md`: Slice 1 (`## Size limits`), Slice 3 (`## Place the fact`).
- `STRUCTURE.md`: Slice 3 (`## Agent Read Protocol`, `## Answer Protocol`), Slice 4 (`## Glossary`).

After Slice 1, Slices 2 and 3 touch disjoint files and can run in parallel, but Slice 3 lands after Slice 2: its reading
rules name `pnpm docs:find` and the new `docs:read` forms, which exist only once Slice 2 lands. Run Slice 4 after both
Slice 1 and Slice 3.

Checks for every slice: `pnpm check`, `pnpm check:docs`, `pnpm format:check`, and the test files the slice names; Slice
2 also runs `pnpm check:tests` (it adds a test file, `STRUCTURE.md` V8).

## Slice 1. Two-tier soft file-size reporting (`build-test-platforms.md`, `README.md`)

Existing: `util/docsBudget.mjs`, `util/docsBudget.test.ts`, `docs/structure/README.md`,
`docs/structure/build-test-platforms.md`.

- **Remove `ceiling` from `checkDocs`.** Keep `GUIDE_BYTES_TARGET` (`36_000`) and `GUIDE_BYTES_BUDGET` (`40_000`) as
  exported constants (D2), and keep `measureFile` (`overBudget`, `overTarget`, `headroom`) and `totals`
  (`guidesOverBudget`, `guidesOverTarget`) intact for `--report` continuity. In `checkDocs(measure)`, stop emitting the
  `ceiling` finding for `file.overBudget`. Every other rule in `checkDocs` (`leaf`, `index-section`, `item`,
  `paren-depth`, `sections`, `hazards`, `unresolved-link`, `missing-path`, `self-link`, `label`, `ownership`,
  `verified`) stays a hard failure with exit code `1` (D1).
- **Two-tier file warnings in `nearTarget`.** Keep the `nearTarget(measure)` export name so callers and tests stay
  compatible, and emit two non-failing rules for files (`measure.guides` and `measure.index`):
  - `file.overBudget` (`file.bytes > GUIDE_BYTES_BUDGET`):
    `{ path: file.path, line: 1, rule: "over-soft-limit", message: "${file.bytes} bytes, soft limit ${GUIDE_BYTES_BUDGET}, ${-file.headroom} over (report to user)" }`.
  - `file.overTarget && !file.overBudget` (`GUIDE_BYTES_TARGET < file.bytes <= GUIDE_BYTES_BUDGET`):
    `{ path: file.path, line: 1, rule: "near", message: "${file.bytes} bytes, target ${GUIDE_BYTES_TARGET}, ${file.headroom} under the soft limit" }`.
  - Leaf (`LEAF_BYTES_TARGET .. LEAF_BYTES_BUDGET`) and `Repository-Wide Invariants`
    (`INDEX_SECTION_BYTES_TARGET .. INDEX_SECTION_BYTES_BUDGET`) keep their existing `rule: "near"` messages
    (`"... under the budget"`) because those remain hard limits.
- **Verdict formatting in `formatCheck`.** Count `rule === "over-soft-limit"` warnings separately from `rule === "near"`
  warnings. Print every warning line after any finding lines, and format the verdict line so both tiers are visible at a
  glance while remaining `OK` (exit code `0`) when `findings.length === 0`:
  - `near` only: `[check:docs] OK, 8 near the budget, tree ...` (keeps existing phrasing when no file is over the soft
    limit);
  - `over-soft-limit` only: `[check:docs] OK, 1 over soft limit, tree ...`;
  - both: `[check:docs] OK, 8 near the budget, 1 over soft limit, tree ...`;
  - with findings: `[check:docs] FAIL: N finding(s), ...` (exit code `1`).
- **`formatReport` and module header.** Update the header comment of `util/docsBudget.mjs` so it describes file size as
  a two-tier soft warning (`near` and `over-soft-limit`) rather than a failing `ceiling`. Keep the `--report` table and
  totals columns (`>${GUIDE_BYTES_BUDGET}`, `headroom`, `guides over ${GUIDE_BYTES_BUDGET} bytes`) so historical report
  comparisons remain comparable.
- **Policy update in `docs/structure/README.md` (`## Size limits`).**
  - Mark the `File` row's `Limit` column as `40,000 bytes (soft; report to user)` while leaving `Own text under one
heading`, `Repository-Wide Invariants`, list/table items, and parenthesis depth as hard limits.
  - Replace, for file size, the instruction that files an edit's new `near` warning in `docs/backlog/found-issues.md`
    once per guide and lands a split first above a limit: instead, when an edit puts a guide into `over-soft-limit` or introduces a
    new file `near` warning, the agent reports the file path, byte size, headroom/overage, and concrete options (split,
    trim, or leave as-is) directly to the owner in the change report, and waits for the owner's decision (D3). Hard
    limits (`leaf`, `index-section`, `item`, `paren-depth`) still fail CI and must be resolved before commit.
- **Guide update in `docs/structure/build-test-platforms.md` (`### Documentation check`).** Update the `docsBudget.mjs`
  bullet to note that file size uses non-failing `near` and `over-soft-limit` warnings while section, item, link, path,
  ownership, and verification rules remain failing findings.
- **Tests (`util/docsBudget.test.ts`).**
  - Replace the old `ceiling` failure test: a guide at `36,000` bytes emits no warning; `36,001 .. 40,000` emits `near`
    with `checkDocs === []`; `40,001+` emits `over-soft-limit` with `checkDocs === []`. Also update every other test
    that encodes the hard file ceiling: the nested-guide and index `ceiling` assertions, the assertion that an
    over-budget file emits no warning, and the synthetic `ceiling` fixture in the `formatCheck` verdict test. Update
    the JSDoc of the file budget constants ("over a budget it fails") to the soft limit. Section warnings keep starting
    strictly above their targets, as implemented.
  - Verify `STRUCTURE.md` and area `README.md` follow the same file soft-limit behavior, while `STRUCTURE.md`
    `## Repository-Wide Invariants` above `10,000` bytes still fails with `index-section`.
  - Verify `formatCheck` output for `near` only, `over-soft-limit` only, both together, and alongside a failing finding
    (e.g., `leaf`).
  - Keep all existing tests for `leaf`, `index-section`, `item`, `paren-depth`, `sections`, `hazards`,
    `unresolved-link`, `missing-path`, `self-link`, `label`, `ownership`, and `verified` passing unchanged.
  - Run `pnpm --silent test:agent util/docsBudget.test.ts` and `pnpm check:docs`.

## Slice 2. Search CLI (`docs:find`), extended `docs:read`, and `guideReads` tracking (`build-test-platforms.md`)

New: `util/docsFind.mjs`, `util/docsFind.test.ts`. Existing: `util/docsRead.mjs`, `util/docsRead.test.ts`,
`util/guideReads.mjs`, `util/guideReads.test.ts`, `package.json`, `docs/structure/build-test-platforms.md`.

- **New `util/docsFind.mjs` and `package.json` script (`"docs:find": "node util/docsFind.mjs"`).** Reuse `GUIDE_DIR`,
  `INDEX_DOC`, and `parseGuide` from `util/docsBudget.mjs`, and `resolveGuide` and `guideNames` from `util/docsRead.mjs`
  (D4).
  - CLI: `pnpm docs:find [--guide <name>] [--] <term>...`.
  - Target resolution: without `--guide`, search `STRUCTURE.md` and every `*.md` under `docs/structure/`. With
    `--guide <name>`, check for an area folder first: when `<name>` (a trailing `/` stripped) names a directory
    `docs/structure/<name>/` (e.g., `structured-memory`), search its `README.md` and every `*.md` under it, since
    `resolveGuide` alone returns that folder's `README.md`. Otherwise resolve `<name>` with `resolveGuide`
    (`docs/structure/<name>.md`, `STRUCTURE`, `README`, `<area>/README`, or a file path) and search that one file.
    An unknown `--guide` name, missing `--guide` argument, missing terms, or a term whose normalized text (after
    stripping backticks) is empty prints usage/guide list to stderr and exits `2`.
  - Matching: normalize text and terms by stripping backticks and lowercasing (same rule as `docsRead.mjs`). Match
    literally (no regex syntax). Multiple terms are ANDed against each section's **own text** (from `section.line`
    through the line before the next heading of any level), so hits report the narrowest section rather than every
    enclosing parent.
  - Ranking and limit: count total non-overlapping occurrences of all terms in the section's own text. Sort by hit count
    descending, then guide name ascending (`STRUCTURE` first, then lexicographical), then `section.line` ascending. Cap
    printed matches at `MAX_RESULTS = 20`; when more match, print a trailing line with the total count and suggest a
    narrower term or `--guide`.
  - Output shape (no line numbers anywhere):
    ```text
    structured-memory/writer › Record now  (2 hits, 850 bytes)
      "With a detached service and no tab-bound request, the job queues fresh manual input..."
      pnpm docs:read structured-memory/writer "Record now"
    ```
    Choose the snippet from the first non-heading line in the section's own text that matches any term (falling back to
    the first non-empty body line, or the heading itself when the match is heading-only); collapse runs of whitespace to
    one space, strip leading list/blockquote markers, and truncate to `140` characters with `...`. Shell-quote the
    heading in the suggested `pnpm docs:read` line when it contains spaces or shell metacharacters.
  - Exit codes: `0` when at least one section matches; `1` when zero sections match (printing how many guides were
    searched); `2` on invalid arguments or unknown `--guide`.
  - Export pure helpers (`findGuides`, `searchFiles`, `formatFindResults`, `MAX_RESULTS`) for unit tests.
- **Extend `util/docsRead.mjs` (D5).** Keep every existing single-guide behavior and exported function signature
  (`resolveGuide`, `guideNames`, `outline`, `sectionText`, `sectionTexts`, `sectionReport`) intact.
  - `--all` flag: `pnpm docs:read <guide> --all` prints `<rel>:1\n<text>` (whole file, trailing newline preserved).
    Export `SMALL_GUIDE_BYTES = 20_000`. In the CLI outline output (`rest.length === 0`), when
    `Buffer.byteLength(text) <= SMALL_GUIDE_BYTES`, append one hint line after the outline noting that the guide is
    small (`<= 20,000` bytes) and can be read whole with `Read` or `pnpm docs:read <name> --all`. Keep `outline(text)`
    pure (no extra line inside `outline(text)`) so existing tests stay unchanged.
  - Multi-guide syntax: `pnpm docs:read <guide>:<heading> [<guide>:<heading>...]`. Enter multi-guide mode **only** when
    the first argument has non-empty text on both sides of its first `:` and the whole first argument does not itself
    resolve through `resolveGuide(root, arg)`; every argument is then a `<guide>:<heading>` token, its guide the text
    before the first `:` resolved through `resolveGuide`. A single-guide call keeps its mode, since its first argument
    is a guide name or path, including one whose heading text contains `:` (e.g.,
    `pnpm docs:read plugin-sandbox "Plugins: v3"`), and a first-token typo (`typo:Scope memory:Scope`) still prints the
    resolved tokens.
  - Export `parseMultiSpecs(root, args)` and `multiSectionReport(root, args)`: resolve each `<guide>:<heading>` token in
    argument order, print matched sections as `<rel>:<line>\n<text>\n` (deduplicating identical `(rel, line)` entries
    while preserving argument order across guides), collect stderr warnings for any token missing `:`, naming an unknown
    guide, or matching zero/several headings, and set exit code `2` when `err` is non-empty while still printing every
    resolved section to stdout.
- **Extend `util/guideReads.mjs` (D6).**
  - Expand `LINE_MARKERS` to `["docs/structure", "STRUCTURE", "docs:read", "docsRead", "docs:find", "docsFind"]`.
  - Update `docsReadCalls(command)`:
    - Detect `<guide> --all` and emit `{ guide, headings: [], all: true }`.
    - Detect `<guide>:<heading>` multi-guide arguments (first word contains `:` with a non-empty suffix and
      `guideOfArgument(prefix) !== null`) and emit one `{ guide, headings: [heading] }` call per token (malformed tokens
      emit `{ guide: null, headings: [] }` so they count under `unresolvedGuide`).
  - Add and export `docsFindCalls(command)`: match `pnpm [--silent|-s|--dir <d>|-C <d>] [run] docs:find` and
    `node [<path>/]util/docsFind.mjs`, parsing optional `--guide <name>` / `--guide=<name>` via `guideOfArgument`.
  - Update `guideEvents(block)`: emit `{ kind: "docsRead", guide, headings, all? }` and
    `{ kind: "docsFind", scoped, guide }`, where `scoped` says whether `--guide` was given and `guide` is the name
    `guideOfArgument` gives or null (whole-tree search, or a malformed scope). Keep `viaReader` suppression for guides
    read through `docs:read`, and suppress only the path mention belonging to a `docs:find --guide <path>` invocation,
    so it does not count as a raw `bash` guide read while a separate real Bash read in the same block still counts.
  - Update `emptyTally()`, `countEvent()`, `scanTranscripts()`, and `formatReport()`:
    - Track `tally.docsFind` (all `docs:find` calls) and per-guide `docsFind` and `docsReadAll`.
    - For `docsRead` with `all: true`, increment `stats.docsRead` and `stats.docsReadAll` without incrementing
      `stats.outline` (and without spreading across headings).
    - For `docsFind`, increment `tally.docsFind`, and count whole-tree calls (`scoped: false`), scoped calls whose guide
      resolves (increment `stats.docsFind`), and scoped calls whose guide is null or fails the same `unknown` check
      as `docs:read` guides, without creating per-guide rows for the last kind.
    - Add a `docs:find` summary line (total calls; whole-tree, scoped, and scoped with an unresolved guide) and a
      `docs:read --all` count in `formatReport`.
    - Update the report sentence "the Agent Read Protocol asks for section reads instead" to the rule Slice 3 lands
      (section reads for large guides; whole reads allowed on small guides and during guide edits).
- **Guide update (`docs/structure/build-test-platforms.md`).**
  - In `### Documentation check`, add `pnpm docs:find [--guide <name>] <term>...` (`util/docsFind.mjs`) and document the
    `--all` and `<guide>:<heading>` forms of `pnpm docs:read` plus `docs:find` tracking in `pnpm docs:reads`.
  - In `## Tests`, add `docsFind` to the `util/{...}.test.ts` brace list (`util/{docsBudget,docsFind,docsRead,...}.test.ts`)
    and mention `docs:find` / `--all` / multi-guide coverage. Narrow the line "Not tested: CLI exit codes and output
    streams for the other documentation scripts" so it no longer covers the `docs:find` and `docs:read` boundaries the
    new tests cover.
  - Confirm `pnpm docs:owner util/docsFind.mjs util/docsFind.test.ts` resolves to `build-test-platforms` via the existing
    `util/**` fallback rule in `docs/structure/ownership.json`.
- **Tests (`util/docsFind.test.ts`, `util/docsRead.test.ts`, `util/guideReads.test.ts`).**
  - `util/docsFind.test.ts`: case/backtick-insensitive literal matching, multi-term AND, own-text-only scoping (parent
    heading does not match a child's text), hit-count sorting, 20-result cap with total count notice, snippet truncation
    and absence of line numbers, shell-safe `docs:read` command formatting, `--guide` single-file vs area-folder scope
    (an area name finds a term that only a child guide of the area holds), exit codes `0` / `1` / `2`.
  - `util/docsRead.test.ts`: `--all` whole-file output, small-guide outline hint (CLI boundary), `<guide>:<heading>`
    across two guides, partial miss with the unknown guide as the first and as a later token (valid sections on
    stdout, warning on stderr, exit `2`), colon inside a single-guide heading staying in single-guide mode.
  - `util/guideReads.test.ts`: `docs:find` whole-tree, resolved `--guide`, and malformed or unknown `--guide`
    counting, `docs:read --all` counted separately from `outline`, multi-guide `<guide>:<heading>` splitting and
    per-heading mapping, no double-count under `bash`.
  - Run `pnpm --silent test:agent util/docsFind.test.ts util/docsRead.test.ts util/guideReads.test.ts`,
    `pnpm check:tests`, and `pnpm check:docs`.

## Slice 3. Reading-rule relaxation and Answer Protocol (`AGENTS.md`, `CLAUDE.md`, `STRUCTURE.md`, `README.md`)

Existing: `AGENTS.md`, `CLAUDE.md`, `STRUCTURE.md`, `docs/structure/README.md`.

- **Synchronize `AGENTS.md` and `CLAUDE.md` (`# Start Here`) (D7, D8, D9).** Keep both files byte-identical, as today.
  Update `# Start Here` to:
  - Narrow "the one focused guide" to single-area edits (`For an edit, read ... then the one focused guide ... Do not
dump every guide`).
  - Add the Answer Protocol pointer: before telling the owner what the code does (a question, a design discussion, or a
    plan's Current State), follow `## Answer Protocol` in `STRUCTURE.md` — read a relevant guide section for each area
    stated and verify behavior at the consumer.
  - Add `pnpm docs:find <term>` as the way to locate a term across guides before opening the named section with
    `pnpm docs:read`.
  - Relax the `Read` ban without reopening whole-tree dumps or line-range slicing:
    - Large guides (`> 20,000` bytes) and `STRUCTURE.md`: navigate with `pnpm docs:find` and `pnpm docs:read`
      (supporting `<guide> [heading...]`, `<guide>:<heading>...`, and `<guide> --all`).
    - Small guides (`<= 20,000` bytes) and guide editing: `Read` (or `pnpm docs:read <guide> --all`) is allowed.
    - Never slice a guide by line range (`sed -n`, `head`, `tail`) or dump large guides with `cat`: line-range slicing
      drops adjacent sections and exceptions.
- **Update `STRUCTURE.md` (`## Agent Read Protocol` and new `## Answer Protocol`) (D7, D8, D9).**
  - In `## Agent Read Protocol`, update steps 2–3 to cover `pnpm docs:find <term>`, multi-guide `pnpm docs:read`, and
    the small-guide / guide-edit `Read` allowance while keeping line-range slicing prohibited; note that cross-area
    questions and design discussions follow `## Answer Protocol` instead of stopping at one guide.
  - Add `## Answer Protocol` directly after `## Agent Read Protocol` (a peer `##` section, so
    `## Repository-Wide Invariants` stays unchanged at `7,885` bytes under its `10,000`-byte hard budget):
    1. Route again whenever the conversation enters an area not yet opened in this session: read at least one relevant
       guide section per area you make a statement about. "One guide" is an edit rule, not a cross-area answer rule.
    2. Check a behavior where it is consumed. Passing a value (a manifest, a hook list, a flag, an option) proves
       nothing about its effect: read the consumer on the path in question before stating what changes.
    3. Separate what you read from what you inferred. Put `file:line` only next to the sentence that line directly
       proves. Put every other assumption the answer relies on under a **Not verified** heading, stating what check
       would settle it.
    4. When enumerating paths across areas ("every path that ..."), verify each entry your recommendation relies on as
       in step 2, or place it under **Not verified**.
    5. Do not base a recommendation on a **Not verified** item: verify the item first, or state explicitly that the
       recommendation is conditional on it.
- **Update `docs/structure/README.md` (`## Place the fact`) (D10).** Add one bullet stating that a cross-cutting fact
  joining several areas (such as which requests reach a hook or which paths persist output) moves into the owning guide
  as a compact table once an answer or a plan's Current State establishes it, with links from the other guides'
  `Coupling` sections, so the join is not lost when a plan is archived.
- **Verification.** Confirm `diff -u AGENTS.md CLAUDE.md` is empty, `STRUCTURE.md` `## Repository-Wide Invariants` stays
  below `10,000` bytes (and below `8,000` target), and `pnpm check:docs` and `pnpm format:check` pass.

## Slice 4. Cross-cutting guide facts and `Coupling` links (depends on Slices 1 and 3)

Existing: `STRUCTURE.md`, `docs/structure/plugin-sandbox.md`, `docs/structure/server-generation.md`,
`docs/structure/structured-memory/writer.md`, `docs/structure/llm-requests.md`, `docs/structure/memory.md`,
`docs/structure/ooc-session.md`, `docs/structure/translation.md`.

- **`STRUCTURE.md` (`## Glossary`).** Right after the **generation job** bullet, add **Detached** server work: server
  memory tasks and stored-message translation run without an owner tab on a channel that refuses every callback, so no
  plugin hook runs and a plugin provider model fails; link
  `[where plugin hooks apply](docs/structure/plugin-sandbox.md#where-plugin-hooks-apply)` and distinguish it from a
  detached copy (a snapshot) of data.
- **`docs/structure/plugin-sandbox.md` (`## Scope`, `## Flows`, `## Coupling`).**
  - In `## Scope`, add a link to `[Where plugin hooks apply](#where-plugin-hooks-apply)` next to the
    `[hook entry points](#hook-entry-points)` sentence.
  - Under `## Flows`, between `### Hook entry points` and `### Deferred reload`, add `### Where plugin hooks apply`
    (leaf ~2.3 KB, well under the `7,000`-byte leaf target and `600`-char row budget):
    - Explain that a job carries `registeredHooks` from its creating tab and the server calls back only for hooks on
      that list (`hasHook` in `server/src/jobs/channel.ts`), while whether a request invokes hooks depends on its path.
    - Include the 6-row applicability table verified against source:
      1. Job request through the job's request service (reply, Lua/trigger model call, in-job memory request) — runs on
         the job calling its owner tab; replacers, body interceptor, provider, and plugin MCP tools on the job's list
         (`runRequest` in `server/src/lua/bindings.ts`).
      2. Script stage of job assembly — runs on the job calling its owner tab; script modes on the job's list
         (`pluginHook` in `server/src/prompt/scripts.ts`).
      3. Detached memory work (background tasks, queued `memoryRecord`, rebuild, and the model requests of flush,
         chapters, test run, thread review and compaction preview) — its model requests use a callback-refusing
         channel; none (`DETACHED_MEMORY_CHANNEL` in `server/src/prompt/memory/memoryTaskHost.ts`). Queued work runs in
         the memory task service under its own controller; the others make those requests inside their command job.
      4. Stored-message translation — runs on the server with no tab; none (`DETACHED_CHANNEL` in
         `server/src/translation/runner.ts`).
      5. Server OOC answer route (used when the tab has no hook registered) — runs on the server's answer route; none
         (`NO_GENERATION_HOOKS` in `server/src/routes/ooc.ts`).
      6. Tab request through `requestChatData` (`src/ts/process/request/request.ts`) — runs in the tab; its
         before-request replacers, and its after-request replacers on a buffered success.
    - Add three concise bullets below the table: the preview boundary is the final reply request, since `preview`
      returns before it while `previewPrompt` sends the reply body through the request service with `previewBody` (a
      Plugin provider answers with a stub and is not called), and assembly itself can make job requests and run
      script-stage hooks in both (trigger and Lua model calls, a HypaV2 summary); `jobMemoryBlockingReason` (Plugin
      memory model or `request` trigger) refuses detached memory commands and runs `Record now` inside the job (linking
      `[Record now](structured-memory/writer.md#record-now)`); any path not listed here must be checked at its consumer
      of `job.hooks` before stating what reaches it.
  - In `## Coupling`, add links to `[Memory](memory.md#background-memory-task)`,
    `[Structured Memory writer](structured-memory/writer.md#record-now)`,
    `[Server generation](server-generation.md#generation-channels)`, `[LLM requests](llm-requests.md)`,
    `[Translation](translation.md)`, `[OOC](ooc-session.md)`, and `[Where plugin hooks apply](#where-plugin-hooks-apply)`.
- **`docs/structure/server-generation.md` (`### Generation channels`, `## Coupling`).**
  - In `### Generation channels`, expand `"Owner absence bounds only questions and callbacks. Detached memory tasks keep
running."` to state that the model requests of background memory tasks and of manual memory commands (queued
    `memoryRecord`, rebuild, flush, chapters) use a callback-refusing detached channel with no plugin hooks; queued
    tasks run in the memory task service, while flush and chapters make those requests inside their own command job.
    Link `[Background memory task](memory.md#background-memory-task)` and
    `[Where plugin hooks apply](plugin-sandbox.md#where-plugin-hooks-apply)`.
  - In `## Coupling`, link `[where plugin hooks apply](plugin-sandbox.md#where-plugin-hooks-apply)` alongside the
    existing `[plugins](plugin-sandbox.md)` entry.
  - If editing pushes `server-generation.md` past `40,000` bytes (it starts at `39,935` bytes), verify `pnpm check:docs`
    exits `0` with `over-soft-limit` and report the new byte count to the owner per Slice 1 (D1, D3, D11).
- **`docs/structure/structured-memory/writer.md` (`### Record now`, `## Coupling`).**
  - In `### Record now`, replace the undefined phrase `"no tab-bound request"` with the explicit condition from
    `runMemoryRecord` (`server/src/prompt/memory/structured/recordJob.ts`) and `jobMemoryBlockingReason`
    (`server/src/prompt/runner.ts`): `pluginModel` or `requestTrigger`. State directly that when `memoryTasks` is absent
    or `jobMemoryBlockingReason` returns non-null, `recordInJob` runs the writer on the job's own request service, where
    the job's `[plugin hooks](../plugin-sandbox.md#where-plugin-hooks-apply)` (including `beforeRequest` replacers) apply;
    otherwise it queues fresh manual input on the detached service (no plugin hooks). Keep `### Limitations`'s
    `omitUserMessages` caveat focused on why user messages can still enter the prompt.
  - In `## Coupling`, link `[where plugin hooks apply](../plugin-sandbox.md#where-plugin-hooks-apply)`.
- **Repair missing `Coupling` links in hub guides.**
  - `docs/structure/llm-requests.md` (`## Coupling`): turn the Global API and MCP references it already cites into
    links (`[Global API](global-api.md)`, `[MCP](mcp.md)`), and add links to the neighboring contracts it does not cite
    yet: `[plugin hooks](plugin-sandbox.md#where-plugin-hooks-apply)`,
    `[server generation](server-generation.md#generation-channels)`, and `[persistence](persistence.md)`.
  - `docs/structure/memory.md` (`## Coupling`): link `[where plugin hooks apply](plugin-sandbox.md#where-plugin-hooks-apply)`
    for detached memory work and `[server generation](server-generation.md#generation-channels)` for job hand-off.
  - `docs/structure/ooc-session.md` (`## Coupling`): link
    `[where plugin hooks apply](plugin-sandbox.md#where-plugin-hooks-apply)` for the `NO_GENERATION_HOOKS` direct route
    vs the tab's `requestChatData` path.
  - `docs/structure/translation.md` (`## Coupling`): link
    `[where plugin hooks apply](plugin-sandbox.md#where-plugin-hooks-apply)` for detached stored-message translation vs
    tab `requestChatData`.
- **Verification.** Run `pnpm format:check` and `pnpm check:docs` (must return `0` findings; leaf/item/link/path rules
  all pass; any file `over-soft-limit` or new `near` warning is reported to the owner in the slice report).

## Decisions

- **D1. Only the file size limit becomes a two-tier soft warning; leaf and structural gates stay hard.** (Owner,
  2026-12-05.) The whole-file share of section-capable guide reads (whole-file and ranged `Read` calls plus `docs:read`
  heading reads; outlines excluded) dropped from 30.6% to 5.7% once `docs:read` and leaf budgets landed
  (`docs/reports/measurements/toolchain/guide-reads-2026-11-05-wave3.md`); keeping a hard
  40 KB file ceiling no longer bounds read size and instead forces artificial splits and over-compression. Leaf
  (`8,000` B), `Repository-Wide Invariants` (`10,000` B), item length (`600` chars), parenthesis depth (`2`), and
  integrity checks still protect section-level readability and stay CI-blocking.
- **D2. Keep the file thresholds at `36,000` / `40,000` bytes.** (This plan's choice, open to owner adjustment.) Keeping
  the existing thresholds preserves comparability with earlier `docsBudget.mjs --report` measurements while using them
  purely as reporting triggers (`near` and `over-soft-limit`) rather than CI blockers.
- **D3. Report file soft-limit warnings directly to the owner instead of auto-splitting or queueing `found-issues.md`.**
  (Owner, 2026-12-05.) When an edit triggers `over-soft-limit` or a new file `near` warning, the agent presents the size
  and options (split, trim, or keep) in its report so the owner chooses the right domain boundary.
- **D4. Add a dedicated `pnpm docs:find` CLI that prints a one-line snippet without line numbers.** (Owner, 2026-12-05.)
  Without a search command, 45.5% of recent guide-reading sessions fell back to `rg` plus `sed -n` line-range reads.
  Omitting snippets entirely forces guessing across 10–20 hits; printing a single truncated snippet without line numbers
  lets the agent pick the right section while keeping the follow-up inside `pnpm docs:read`.
- **D5. Extend `pnpm docs:read` with `--all` and `<guide>:<heading>` multi-guide reads.** (Owner, 2026-12-05.) Cuts
  cross-area lookup round trips from 4–7 calls to 1–2 and makes small-guide full reads explicit, while gating
  multi-guide parsing on `resolveGuide(root, prefix)` so colons inside single-guide headings remain unaffected.
- **D6. Track `docs:find`, `docs:read --all`, and multi-guide `docs:read` in `util/guideReads.mjs`.** (Owner,
  2026-12-05.) Ensures follow-up transcript measurements can directly verify whether `sed -n` bypass rates drop after
  the new tooling ships.
- **D7. Allow `Read` on small guides (`<= 20,000` bytes) and during guide edits; keep `sed -n` line-range slicing
  forbidden.** (Owner, 2026-12-05.) 23 of 51 guides are at or under 20 KB, where outline-then-section round trips add
  friction without saving meaningful context; line-range slicing remains the direct cause of missed adjacent sections.
- **D8. Limit "the one focused guide" to edits.** (Owner, 2026-12-05.) Cross-area questions and design discussions need
  one relevant section per area mentioned; treating an edit token-budget rule as a conversation-wide cap caused the
  session to stop re-routing after turn 1.
- **D9. Add `## Answer Protocol` to `STRUCTURE.md` and reference it from `AGENTS.md` and `CLAUDE.md`.** (Owner,
  2026-12-05.) Places verification obligations (re-routing, consumer check, `file:line` discipline, `Not verified`
  separation) alongside `## Agent Read Protocol` without eating into the `10,000`-byte `Repository-Wide Invariants`
  budget.
- **D10. Promote cross-cutting joins into owning-guide tables and repair bidirectional `Coupling` links.** (Owner,
  2026-12-05.) Fixes the concrete missing links and buried branches exposed by the incident (`plugin-sandbox.md`,
  `server-generation.md`, `structured-memory/writer.md`, `llm-requests.md`, `memory.md`, `ooc-session.md`,
  `translation.md`, `STRUCTURE.md`) and encodes the table-promotion habit in `docs/structure/README.md`.
- **D11. Slice 1 precedes Slice 4.** (Technical dependency.) `docs/structure/server-generation.md` sits 65 bytes under
  the 40,000-byte hard ceiling at `3d4c80032`, so removing the hard `ceiling` check in Slice 1 unblocks Slice 4 without
  an artificial pre-split.
- **D12. This work stops at the active plan and index entry.** (Owner, 2026-12-05.) Implementation follows the
  repository's normal plan-runner pre-audit and slice execution workflow.

## Limitations

- **Unchecked drift in file sizes if soft warnings are ignored.** Removing the hard file ceiling relies on agents
  surfacing `over-soft-limit` warnings in their change reports and the owner deciding when to split. Leaf (`8,000` B)
  and item (`600` chars) hard limits still bound each heading's own text even if a file grows beyond 40 KB; a read of a
  parent heading prints its subsections, and `--all` the whole file, so those reads can be larger.
- **Rule decay in long conversations.** `AGENTS.md`, `CLAUDE.md`, and `STRUCTURE.md` are read at session start, so
  `Answer Protocol` compliance can weaken over many turns unless paired with lower-friction search (`docs:find`) or
  optional user-side turn reminders outside this repository.
- **`Not verified` over-hedging.** Replays showed that an Answer Protocol alone can make an agent mark items
  `Not verified` rather than checking them. Pairing Slice 3 with Slice 2 (`docs:find`, multi-guide `docs:read`, small
  guide `Read`) lowers the cost of actually checking, but does not enforce verification mechanically.
- **Transcript blind spots in `pnpm docs:reads`.** `util/guideReads.mjs` scans local Claude Code JSONL transcripts only
  and misses Codex and Luna worker sessions, as well as `rg` hits that do not use `sed -n` or a guide path command.
- **Remaining stale source comments.** Guides delegate module-level contracts to source comments, and 29 contradicting
  source comments recorded in `docs/reports/audits/guides/structure-audit-2026-12-02/stale-comments.md` are untouched by
  this plan.

## Not In This Plan

- Fixing the stale source comments in `docs/reports/audits/guides/structure-audit-2026-12-02/stale-comments.md` (tracked
  as a separate code-comment cleanup sweep).
- Adding or modifying user-home Claude hooks (`~/.claude/` `UserPromptSubmit`) or personal skills (`answer-check`),
  which live outside the repository.
- Re-merging already-split guides such as `docs/structure/cbs-rendering/` or `docs/structure/plugin-*.md` (left to the
  owner after Slice 1 lands).
- Raising or softening the `8,000`-byte leaf budget, the `10,000`-byte `Repository-Wide Invariants` budget, the
  `600`-character item budget, or the `2`-level parenthesis depth budget.
- Adding a regex or semantic search engine to `docs:find` (literal case/backtick-insensitive AND matching is enough for
  guide terms and keeps zero external dependencies).

## Manual Checks

Run after Slices 1–4 land (unrun checks go to `docs/backlog/manual-checks.md` at close-out):

- Run `pnpm check:docs` with a temporary guide edit pushing one file over `40,000` bytes and confirm exit code `0`,
  `over-soft-limit` line output, and the updated verdict summary; revert the temporary edit.
- Run `pnpm docs:find detached`, `pnpm docs:find pluginModel requestTrigger`, and
  `pnpm docs:find --guide structured-memory "Record now"` and verify the top results name the expected sections with
  one-line snippets, zero line numbers, and copy-pasteable `pnpm docs:read` commands that open the exact sections.
- Run `pnpm docs:read plugin-sandbox:Scope memory:"Background memory task"` and `pnpm docs:read ooc-session --all` and
  verify clean output and exit code `0`.
- Re-run the cross-area replay suite from `/home/codex/metatron-stage/claude/replay.md` against the updated repo and
  compare:
  - `sed -n` line-range guide reads (baseline: 8 of 23 runs);
  - unverified factual assertions on cross-area hook/memory/preview questions (baseline: 2 of 3 in `HA1`–`HA3`);
  - verified correct answers reached through `docs:find` / `docs:read` rather than bypassing the guides.
- After a week of normal Claude Code sessions, run `pnpm docs:reads` and check `docs:find` adoption alongside the
  `sed -n` share of Bash guide reads.
