# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Per-Device Plugin Off (2026-12-05)](device-plugin-off.md): a device-local list of plugins a device does not load,
  refusals for the sends and model requests that would then run without them, and a per-plugin switch for auxiliary
  requests (5 slices, D1–D13); audited 2026-12-05 ([report](../reports/audits/plan-runner/device-plugin-off-2026-12-05.md)), no P1 open; one Limitation (A2) awaits the owner.
- [Documentation Workflow and Soft Limits (2026-12-05)](docs-workflow-soft-limits.md): two-tier soft reporting for the
  40 KB guide file limit, `pnpm docs:find` and multi-guide/`--all` `pnpm docs:read` with `guideReads` tracking,
  relaxed `Read` rules with an `Answer Protocol`, and cross-cutting hook/detached facts and `Coupling` links (4 slices,
  D1–D12); audited 2026-12-05 ([report](../reports/audits/plan-runner/docs-workflow-soft-limits-2026-12-05.md)), no
  P1 open; two P2s on Slice 4's table stay open for its brief; landed: all 4 slices.

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
