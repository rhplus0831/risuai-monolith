# Documentation Workflow and Soft Limits Plan audit, 2026-12-05

- Plan: `docs/plan/docs-workflow-soft-limits.md`
- Commit audited: `b7fd71a0b`. The confirmation turn read the uncommitted corrections in the working tree.
- Mode: `full`, then one read-only confirmation turn over the changed sentences.
- Models: GPT-6.2-Sol (`xhigh`, read-only, 2 turns, about 13 minutes and 4.3 M tokens); `read_only_violation: false`
  after both turns. No fresh-view sub-agent ran: no P1 was open after the first attempt.

**No P1 is open.** Both P1s were `method` findings in Slice 2 and are fixed in the plan. Two P2s about Slice 4's
applicability table (A7, A8) stay `open`: the confirmation turn disputed their corrections, so the plan keeps its first
wording and Slice 4's brief carries the auditor's correction. Nothing was `narrowed` or recorded as a `limitation`.

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 2           | 0                           | 0        |
| P2         | 7           | 1                           | 2        |
| P3         | 5           | 0                           | 0        |
| unverified | 2           | 0                           | 2        |

## How it went

1. **Audit.** Sol ran `pnpm check:docs` (`OK, 9 near the budget, tree 1226741 bytes`), the three utility suites
   (41 tests pass), `pnpm docs:owner` for the two new paths, and `resolveGuide` probes, and traced every row of
   Slice 4's table to the server and client code. It confirmed the plan's numbers (51 guides, 23 at or under 20,000
   bytes, `server-generation.md` at 39,935 bytes, Invariants at 7,885 bytes), that `AGENTS.md` and `CLAUDE.md` are
   byte-identical, that every link Slices 3 and 4 add resolves under the `self-link` and `unresolved-link` rules once
   the new heading exists, and that the slices' file lists are complete and disjoint as claimed.
2. **First attempt.** Every finding but A15 was answered in the plan. The confirmation turn confirmed eleven (A1–A3,
   A5, A6, A9–A14), disputed three (A4, A7, A8), left A16 unverified, and filed A17 about the corrected order. The
   disputed corrections were dropped from the plan.

## Findings

### P1

- **A1 — `--guide <area>` never reached the area branch.** `method`, introduced. Slice 2 resolved `--guide` with
  `resolveGuide` first and the area folder second, but `resolveGuide(root, "structured-memory")` already returns
  `docs/structure/structured-memory/README.md` (`util/docsRead.mjs:16–31`), so a term only a child guide holds was
  never found. Trigger: `pnpm docs:find --guide structured-memory <a term only writer.md has>`. **Fixed in plan**
  (confirmed): the area-folder check comes first, and the test covers a child-only term.
- **A2 — the `docs:find` event could not separate a whole-tree search from an unresolved scope.** `method`,
  introduced. `{ kind: "docsFind", guide }` with `guide: null` for both a bare search and a malformed `--guide`
  (`guideOfArgument`, `util/guideReads.mjs:121–129`) could not produce the promised "scoped vs whole-tree" line.
  **Fixed in plan** (confirmed): the event carries `scoped`, the tally counts whole-tree, resolved-scope, and
  unresolved-scope calls, and only the search invocation's own path mention is suppressed.

### P2

- **A3 — a typo in the first `<guide>:<heading>` token lost every other section.** `outcome`, introduced. Multi-guide
  mode was entered only when the first token's prefix resolved, so `typo:Scope memory:Scope` took the single-guide
  error path (`util/docsRead.mjs:164–182`). **Fixed in plan** (confirmed): the mode starts when the first argument
  has text on both sides of `:` and does not itself resolve; tests cover the typo first and later.
- **A4 — the tracker's multi-guide parse disagrees with the CLI.** Class changed from `outcome` to `method`: the
  promised counts are right, the per-token parse is the wrong way to build them, and only the owner's measurement
  report reads them. `guideOfArgument` checks shape while `resolveGuide` checks existence, and the CLI deduplicates
  resolved sections while a token count credits `memory:Scope memory:scope` twice (`util/docsRead.mjs:56–69`,
  `util/guideReads.mjs:287–317`). The correction (same mode rule, one call per distinct token) was **disputed** and
  dropped. **Slice note** (Slice 2): apply the CLI's mode rule, and deduplicate after resolving headings against the
  transcript's revision, counting resolved sections rather than tokens.
- **A5 — Slice 3 could name commands before they exist.** `outcome`, introduced. With Slices 2 and 3 in either order,
  `Start Here` could direct agents to `pnpm docs:find` (no such script, `package.json:16–22`) and to `--all` or
  `<guide>:<heading>` forms the reader rejects with exit 2. **Fixed in plan** (confirmed): the slices may run in
  parallel, and Slice 3 lands after Slice 2. A "Checks for every slice" line was added in the same place.
- **A6 — `preview` can reach request hooks during assembly.** `outcome`, today. A normal preview can run the start
  trigger, Lua edit callbacks, and a HypaV2 summary through the job's request service before it returns
  (`server/src/prompt/runner.ts:826–842,1794–1801`, `server/src/prompt/memory/hypav2.ts:89`), and `previewPrompt`'s
  Plugin adapter returns a stub before calling the provider (`server/src/llm/request.ts:693–711`). **Fixed in plan**
  (confirmed): the boundary is the final reply request.
- **A7 — rows 5 and 6 misstate when the direct OOC route runs and what a tab request reaches.** `outcome`, today. The
  direct route needs a resource epoch, a model format other than Plugin or WebLLM, and none of the tab's active
  before/after-request replacers, body interceptors, script hooks, providers, or plugin MCP tools (`chatOutput` does
  not count); otherwise the question runs a job `preview` and then a tab `requestChatData`
  (`src/ts/ooc/oocSession.svelte.ts:349–427`). Tab `requestChatData` lists plugin MCP tools in its outer wrapper
  (`getTools`, `src/ts/process/request/request.ts:391–402`) and its dispatch can call a Plugin provider in the tab or
  reach the job's body interceptor through a live `channelCall`. The correction was **disputed**: it said "the chat"
  where the check reads the tab's active registries (`src/ts/network/jobChannel.ts:1550–1568`), and it put tool
  listing on the dispatch side. **Open**; Slice 4's brief carries the correction above.
- **A8 — the table leaves out hooks reached outside its two job rows.** `outcome`, today. Output listeners
  (`chatOutput` with late replay), transform continuations, plugin MCP listings, and a plugin's own `runLLMModel` are
  entry points the table does not cover (`docs/structure/plugin-sandbox.md:93–125`). The correction (a scope sentence
  pointing to `#hook-entry-points`, post-reply scripts in row 2) was **disputed**: `editoutput` is a script mode that
  the selected reply invokes through the job channel, so it belongs in row 2 and not with the listeners, and
  alternative candidates run in an isolated processor with an empty script list and a refusing channel, while a
  registered browser `editoutput` hook omits extra candidates (`server/src/prompt/runner.ts:2223–2242,2416–2452`,
  `server/src/jobs/runSetup.ts:283–304`). **Open**; Slice 4's brief carries the correction above.
- **A9 — the leaf budget does not bound a parent-heading read.** `outcome`, today. `parseGuide` measures own text,
  while `docs:read` prints a heading with its subsections: `test-harness` `Tests` has 1,386 own bytes and prints
  16,820 (`util/docsBudget.mjs:237–246`, `util/docsRead.mjs:78–85`). **Fixed in plan** (confirmed): the Limitation
  bounds each heading's own text and says parent-heading and `--all` reads can be larger.
- **A17 — Slice 2's output announces Slice 3's reading rule.** Filed in the confirmation turn. Class changed from
  `outcome` to `method`: the text after both slices land is what the Goal promises; only which slice states the
  `Read` allowance first is off, and this run lands Slice 3 right after Slice 2. The small-guide outline hint ("can be
  read whole with `Read`") and the updated `docs:reads` sentence would state an allowance `AGENTS.md:7–11` does not
  grant until Slice 3 lands. **Slice note** (Slice 2): word both so they hold before Slice 3 lands.

### P3

- **A10 — Slice 1 understated the policy text and the tests it changes.** **Fixed in plan** (confirmed): Current
  State quotes the `Size limits` trigger (a new `near` warning, filed once per guide), and Slice 1 names the
  nested-guide and index `ceiling` assertions, the no-warning-over-budget assertion, the `formatCheck` fixture, and
  the constants' JSDoc (`util/docsBudget.test.ts:104–149,286–319`, `util/docsBudget.mjs:55–65`).
- **A11 — Slice 2 left two statements stale and omitted `pnpm check:tests`.** **Fixed in plan** (confirmed): the
  `Tests` line "Not tested: CLI exit codes and output streams for the other documentation scripts"
  (`docs/structure/build-test-platforms.md:378`), the `docs:reads` sentence (`util/guideReads.mjs:361–366`), and
  `pnpm check:tests` (`STRUCTURE.md` V8).
- **A12 — one direction of D10's `Coupling` links was missing.** **Fixed in plan** (confirmed): Plugin Sandbox's
  `Coupling` links LLM Requests, and the LLM Requests bullet separates links to references it already cites from new
  neighbors.
- **A13 — "detached" mixed the request channel with the work's lifetime.** **Fixed in plan** (confirmed): queued work
  runs under the memory task service's controller, while flush and chapters make their requests inside their command
  job (`server/src/prompt/memory/memoryTasks.ts:1584–1606`, `server/src/prompt/memory/structured/flushJob.ts:64–69`).
- **A14 — D1's percentages lacked their denominator.** **Fixed in plan** (confirmed): section-capable reads, outlines
  excluded (`docs/reports/measurements/toolchain/guide-reads-2026-11-05-wave3.md:103–115`).

### Unverified

- **A15 — D4's 45.5% and D5's "4–7 calls to 1–2".** The replay records 8 of 23 agents reading line ranges
  (`/home/codex/metatron-stage/claude/replay.md:109–125`), a different population; no task set backs the round-trip
  figures. **Open**: decision rationale only, no slice depends on it.
- **A16 — the size of the new table section.** The estimate depends on the formatted table. Slice 4's brief asks the
  slice to measure the heading's own bytes and its logical rows at implementation (`pnpm check:docs` enforces the
  budgets; `node util/docsBudget.mjs --report` gives the exact count below the warning threshold).

## Noted, not recommended

- `docs:reads` locates invocations by regex before tokenizing, so command-looking text inside quotes can be misread; a
  full shell parser would be disproportionate for transcript sampling (`util/guideReads.mjs:66–114`).
- A Markdown path with a colon whose prefix also resolves could be read as a multi-guide token; none exists, and A3's
  rule (the whole first argument resolving wins) covers it.

## Noted in the confirmation turn

- Slice 2: carry the CLI's `--` terminator into tracking so a search term starting with `--guide` stays a term, and
  support `--guide=<name>` in both parsers or neither.
- Slice 4: say "the server's Plugin adapter returns a stub without calling the provider" in the preview bullet.

## Noted after the run

- A6's example of a HypaV2 summary during preview assembly is wrong: a preview keeps local history and never creates summaries (`server/src/prompt/assemble.ts:2088`). Slice 4 checked the code and left the example out of the guide.
