# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Static Audit Remediation Plan (2026-12-19)](static-audit-remediation-2026-12-19.md) — all 56 kept findings (`1 P1`, `8 P2`, `26 P3`, `9 Med`, `12 Low`) from [static-audit-2026-12-19.md](../reports/audits/codebase/static-audit-2026-12-19.md) in 3 waves (`S1`–`S13`); landed: S1 (`070549108`), S2 (`afee62d6a`), S3 (`2f7805d07`), S4 (`422ff1029`), S5 (`af0c76c54`), S6 (`3ba9e3105`), S7 (`e30ac5b02`, `316690eca`), S8 (`3e9b68c9b`), S9 (`c811feeee`), S10 (`c4472988f`), S11 (`9b7f50575`), S12 (`1d20a2fc9`), S13 (`0c223691d`).

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
