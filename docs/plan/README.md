# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Windowed Chat Completion and Warm Switch Budget](windowed-chat-completion.md): drafted 2026-12-09; slices 1 (`80e0df4ba`), 2 (`4e0136f2e`), 3 (`770b3dd63`), 4 (`b9acfbf79`, fix `607b30f74`), 5 (`88bd2b477`), and 6 (`5350e3d47`) landed.

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
