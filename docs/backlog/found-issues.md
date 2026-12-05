# Issues Found During Work

Bugs, latent defects, stale docs and comments, test gaps, and test flakes that agent sessions noticed while working on
something else. Each one was outside the scope of the change that found it, so it was recorded instead of fixed.
Sessions (worktree slice sessions included) first save a finding to the agents' project memory, which every worktree
shares; it is moved here from a checkout with nothing in flight (the plan-runner skill does this when a run finishes).
Findings of a review or an audit are filed here the same way.

These are notes, not verified reports: this file is the inbox, and [known issues](known-issues.md) and the focused
guides' Known Hazards are where verified entries live. An entry is a `###` heading under its area section, a paragraph
saying what and where (`file:line`) and how far it was checked (read, reproduced, run in the app), then a **Why it
matters:** line and a **Suggested handling:** line; the Contents list counts each area's entries. Line numbers and
identifiers were right when each entry was written; some entries may already be fixed by later work. Re-check the code
before acting on one (STRUCTURE.md protocol step 5), and delete the entry in the same commit that fixes it or shows it
is gone. An entry that is re-checked and has an owning guide under `docs/structure/` moves to that guide's section of
[known issues](known-issues.md) (or to the guide's Known Hazards `Limitations`, once the owner accepts it; STRUCTURE.md
Doc Maintenance) and leaves this file.

This file holds open entries only, written in the present tense: what the code does now and what is wrong with it. Do
not add history here. Which batch moved in when, who fixed what and how, and why an entry was closed belong in the
commit message of the commit that moves, fixes, or closes it (`git log -- docs/backlog/found-issues.md`), and a review's
method and counts belong in its report. When a fix closes part of an entry, rewrite the entry to what is left; do not
narrate the fixed part.

Words the entries use:

- "Latent": no current caller reaches the bad path. "Accepted": the owner chose to keep the behavior.
- A **Decision:** line is the owner's and stands until the owner changes it.

## Contents

- [Build, test, and platforms](#build-test-and-platforms): 1

## Build, test, and platforms

### `docs:find` ranks the section a heading names no higher than a passing mention

`searchFiles` in `util/docsFind.mjs` ranks sections by total term hits, then guide name, then heading line, and counts a
hit in the heading line like one in the body. `pnpm docs:find --guide structured-memory "Record now"` returns 8 sections
with 1 hit each, and `structured-memory/writer › Record now`, the section that heading names, comes last, after the area
README's `Guides` row and six passing mentions. Run on dev after the Documentation Workflow and Soft Limits plan landed;
that plan's manual check expected the section among the top results.

**Why it matters:** a search for a concept by its section name buries the section that defines it under mentions, and
past 20 matches the result cap can drop it from the output.

**Suggested handling:** rank a match in the section heading above body hits (or list heading matches first), with a case
in `util/docsFind.test.ts`.
