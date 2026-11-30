# Test File Budgets Plan audit, 2026-11-30

- Plan: `docs/plan/test-file-budgets.md`
- Commit audited: `fa88ae5e7` (first draft). The confirmation turn read the uncommitted corrections in the working tree;
  the revised plan is the one committed with this report.
- Mode: `full`, then one confirmation turn over the changed sentences
- Models: GPT-6-Astra (`xhigh`), read-only, two turns, about 26 minutes, 5.8 M tokens; corrections and this report by the
  orchestrator (Claude Opus 5.5)

**No P1 is `open`.** The audit's counts and line numbers are the auditor's; the orchestrator re-ran `check:docs`,
`check:tests`, and the whole-gate baseline.

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 1           | 0                           | 0        |
| P2         | 5           | 1 (A10)                     | 0        |
| P3         | 2           | 0                           | 0        |
| unverified | 1           | 0                           | 0        |

## Findings

- **A1** (P1, `method`, introduced; `fixed in plan`, confirmed). D6 and Slices 2–8 made fixed test counts (198, 138, ...)
  the acceptance number. They were static occurrences (including `RegExp.test` calls); `it.each` and registration loops
  expand them (`server/src/tests/memoryTasks.test.ts:1129,1355,1435`; the suite has 257 instances, not 198). The plan now
  measures one `--all <directory-qualified prefix>` run before and after per target and compares title lines. Slice 3's and
  Slice 8's filters were too wide (`TimelineTab.test.ts`; ten `llm*` files).
- **A2** (P2, `method`, introduced; `fixed in plan`). D5/Q3 said keeping `<base>.test.ts` preserves exact-path commands. A
  Vitest filter is a substring match: `memoryTasks.test.ts` does not match `memoryTasks.pages.test.ts`, so an unchanged
  command passes while it skips the moved cases. Slice 1 converts every guide reference to a prefix or glob. The
  confirmation turn disputed one sentence of it (A10).
- **A3** (P2, `method`, today; `fixed in plan`, confirmed). `util/docsBudget.json` does not exist (it did historically, with
  another shape and no stale-entry rule). D2 specifies its own loading, validation, and failures.
- **A4** (P2, `method`, introduced; `fixed in plan`, confirmed). The 90.5 s baseline belongs to an older 698-file tree. The
  baseline is now `--whole --force` on `fa88ae5e7`: 13,055 passed, 69 skipped, 699 files, 115.6 s reporter time.
- **A5** (P2, `method`, introduced; `fixed in plan`, confirmed). The automatic-chapters describe of `memoryTasks.test.ts`
  ends at L4105, not L9423, and `memoryJobs.test.ts` has five cases before L735. Both seams were rewritten.
- **A6** (P2, `method`, introduced; `fixed in plan`, confirmed). Wave A only leaves 14 ratcheted files, not 6.
- **A7** (P3; `fixed in plan`, confirmed). Slices 6, 7, and 8 shared four guides the plan did not name, and so did Slices
  2–5. D2a removes the sharing: Slice 0 broadens the ownership rules once, Slice 1 converts the guide references once, and
  each split slice edits only its files plus its own entries of `util/testFileBudgets.json`. The auditor simulated the
  ownership change: zero owner changes over 2,107 paths, and the 21 split pairs share only the ratchet.
- **A8** (P3; `fixed in plan`, confirmed). Median 313, p90 1,341; 8 targets are matched by exact name and 4 by wildcard;
  nine Structured Memory guides; two owner labels.
- **A9** (`unverified`, then `fixed in plan`, confirmed). The product-line total was not reproducible. The plan states the
  D1-definition totals: 404,468 logical lines in all test files, 395,540 in Vitest files.
- **A10** (P2, `outcome`, introduced; `fixed in plan` in the auditor's wording, not re-read). Slice 1's exception for "a
  reference that is true of one case only" would have left `structured-memory/projection.md:174` pointing at the core after
  Slice 3 moves the reset case. The exception is limited to `createFakeMemoryTasks`, `fakeStore`, the adapter oracle, and
  the slow-table rows.

The last turn also noted the Q3 sentence, the timing field, and the method for comparing title lines; the plan now names
them.

## Claims verified

The 18 logical line counts, all size bands, the 18/12/4 counts, the cited ownership and slow-table lines, `check.sh`
lines 75–76, the `isTestPath` classification of the four helper locations, the `--whole`/`--force`/`--all` flags, and that
no file imports a split target. Noted by the auditor, not recommended: an assertion-fingerprint framework, and a budget
for helper files.
