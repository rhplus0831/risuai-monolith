# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Per-Device Plugin Off (2026-12-05)](device-plugin-off.md): a device-local list of plugins a device does not load,
  refusals for the sends and model requests that would then run without them, and a per-plugin switch for auxiliary
  requests (5 slices, D1–D13); audited 2026-12-05 ([report](../reports/audits/plan-runner/device-plugin-off-2026-12-05.md)), no P1 open; the owner accepted its narrowings and Limitations on 2026-12-06; landed: 1, 3, 4, 2, 5 (all).

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
