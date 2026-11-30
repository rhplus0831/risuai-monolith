# Test file sizes and gate time before and after the splits — 2026-11-30

What was measured: the Vitest file sizes, and the whole `!slow` gate, before and after the Test File Budgets plan split 12
Vitest files over 3,000 lines. The plan's last text is in the [archive](../../../archived-plan/README.md).

How: `pnpm --silent test:agent --whole --force` (reporter time) and `pnpm check:tests --report`, on the same machine, one
run each. Both runs shared the machine with other sessions, so the two times are not a controlled comparison.

|                                  | Before (`fa88ae5e7`) | After (`bbc5e1bac`) |
| -------------------------------- | -------------------: | ------------------: |
| Vitest files                     |                  699 |                 735 |
| Logical lines in Vitest files    |              395,540 |             392,721 |
| Files at 5,000 lines or more     |                    4 |                   0 |
| Files at 3,000 to 4,999 lines    |                    8 |                   0 |
| Files over the 2,500-line budget |                   18 |                   6 |
| Files under 80 lines             |                   65 |                  65 |
| Whole gate, passed / skipped     |          13,055 / 69 |         13,063 / 69 |
| Whole gate, reporter time        |              115.6 s |              99.2 s |

- The 8 more passed tests are the ones the plan added to `util/testInventory.test.ts`. The 12 split groups kept their
  counts (`--all`, one run per group before and after): 257, 151, 117, 132, 113, 85, 82, 98, 114, 117, 84, 78.
- The before run had one flaky file rerun alone, `DefaultChatScreen.screenshot.test.ts` (3.0 s more). The after run
  waited 62 s for the whole-suite lock first, which the time leaves out.
- `pnpm --silent test:agent --all --force` (slow tests included) at `bbc5e1bac`: 13,129 passed, 3 skipped, 735 files,
  132.4 s.
- The line total fell because shared setup moved to harness helpers, which the budget does not count.
