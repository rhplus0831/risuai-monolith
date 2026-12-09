# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Browser-Server Transport Traffic Remediation](transport-traffic-remediation.md): drafted 2026-12-09; slices 1 (`752ac39ad`), 2 (`9c8433d48`), 3 (`e78fc0982`), 4 (`c87bc93d7`), 5 (`137776287`), 6 (`e15c0239b`), 7 (`84710db49`), 8 (`361e65f92`), and 9 (`3b69ac5e6`) landed.

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
