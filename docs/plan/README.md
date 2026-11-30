# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Structured Memory Writer Cost](structured-memory-writer-cost.md): fewer writer calls and tokens for the same
  records: a patch-failure retry that reuses its analysis, patch rules chosen by row, quote tags, batch compaction,
  line changes to list sections, and two opt-in settings (a connection per stage, page updates that wait for a batch).
  Second draft, converted from an external draft; audited 2026-11-30, no P1 open. Landed: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13.

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
