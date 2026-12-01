# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Audit Remediation — Phase 2 (2026-12-02)](audit-remediation-phase2-2026-12-02.md) — in progress (2026-12-02, Phase 1 archived at `91386ef53`); Waves 5–8 covering all remaining P2/P3 data-loss, network/token/UI/server optimizations, storage GC, and compatibility-gated cleanup (Q10–Q15 approved).

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
