# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Plugin Chat Instances](plugin-chat-instances.md): a per-chat sandboxed instance of an opted-in plugin, and
  storage keys private to each instance. Third draft; audited 2026-11-25, no P1 or P2 open.
- [Memory Thread Reminders](memory-thread-reminders.md): the Threads tab's filter and order, threads on hold left
  out of the prompt, a reminder for threads that stopped moving, and a review the memory model proposes. Third draft;
  audited 2026-11-25, no P1 open.

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
