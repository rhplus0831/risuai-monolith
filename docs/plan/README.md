# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Runtime Seam & Cache Remediation — Phase 2 (2026-12-03)](runtime-seam-remediation-phase2.md): follow-up Waves 4–6 (6 slices + close-out, Q1–Q5) covering consumer-scoped bounded chat residency (`PERF-01`), client CBS absolute coordinates (`CS-05`), cold embedding coalescing (`CHAL-LLM-07`), two-step `knownKey` upload elision, reusable finished row rendering (`F6`), and residual P3 lifecycle items (`8/46` items; 100% combined coverage); landed: P2-2, P2-3, P2-1, P2-5, P2-4, P2-6.

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
