# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Chat Memos](chat-memos.md): a per-chat list of the person's own notes that never enters the prompt, each able to
  point at a message; kept across checkpoint loads and left out of chat exports unless asked. Second draft;
  audited 2026-11-26, no P1 open. Landed: slices 1, 2, 3 and 6.

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
