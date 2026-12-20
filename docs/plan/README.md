# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Static Audit Remediation — Phase 2 (2026-12-20)](static-audit-remediation-2026-12-20-phase2.md) — follow-up remediation of the remaining 70 `P3` defects and 13 `Med` efficiency findings (83/155 findings, 12 slices across 3 waves; product-file-disjoint from Phase 1). Landed: S2, S1, S3, S4, S5, S6, S9, S8, S7, S10, S11, S12.

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
