# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Static Audit Remediation — Phase 1 (2026-12-20)](static-audit-remediation-2026-12-20-phase1.md) — priority remediation of all 36 `P2` defects, 1 `High` efficiency finding, and 35 same-file/cluster companions (72/155 findings, 14 slices across 3 waves; run first). Landed: S1, S3, S4, S2, S7, S6, S8, S5, S9, S11, S10, S13, S12, S14.
- [Static Audit Remediation — Phase 2 (2026-12-20)](static-audit-remediation-2026-12-20-phase2.md) — follow-up remediation of the remaining 70 `P3` defects and 13 `Med` efficiency findings (83/155 findings, 12 slices across 3 waves; product-file-disjoint from Phase 1).

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
