# Active Plans

Plans live here while work is in progress. Current architecture guides describe
shipped behavior; [the archive](../archived-plan/README.md) indexes completed plans with
their last commit and path, and the [backlog](../README.md) holds what they left open.

- [Structured Memory Quality and Latency](structured-memory-quality-and-latency.md): fix page-name matching,
  unavailable health masking, stuck pending-patch batching, and Korean copy gaps; include matched extra slots
  on auto characters with per-send transparency and events-lane diagnostics; parallelize retrieval embeddings
  and card tokenization with a job embeddings meter; and add thread title editing, compare-and-apply section
  compaction, and explicit Page Trash pruning.

When a plan is completed or retired, remove its file and active link and record it
in the archive, following the archive's procedure for the plan's open items. Use `None`
here when no plans remain active.

Before a plan-runner run schedules a plan, its decisions are read against the code and
the findings are recorded in [plan-runner audits](../reports/audits/plan-runner/README.md).
