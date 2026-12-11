# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Static Audit Data-Loss Remediation Plan](static-audit-data-loss-remediation.md) — Phase 2 of the 2026-12-10 whole-source static audit: closes all 19 Data-loss/corruption P1 defects plus the owner-approved `SCRIPTS1-D1-2` Lua read-view fix (20 items total, plus 4 directly coupled companion fixes) across slices S1–S10.

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
