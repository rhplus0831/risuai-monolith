# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Character Versions and Per-Chat Version Pinning](character-versions.md): drafted 2026-12-08; slices 1 (`e5ac90003`), 2 (`88de312b1`), 3 (`70e25a4fe`), 4 (`df0954fe1`), and 5 (`1d498d53e`) landed, slice 6 pending.

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
