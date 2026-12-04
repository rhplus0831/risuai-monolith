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

- [Chat display](#chat-display): 1
- [Scripts and triggers](#scripts-and-triggers): 1

## Chat display

### A warm return to a long chat still has one long main-thread task

On a warm A → B → A switch over 100 rows every row hits the finished-row cache in `src/lib/ChatScreens/ChatBody.svelte`
(no Markdown, DOMPurify or style restoration runs), yet the longest Long Task is still about 260–300 ms (295.34 ms with
plain styled rows, 262.39 ms with auto-translated rows, against 328.74 and 286.71 ms before the cache). `ParseMarkdown`
(`src/ts/parser/parser.svelte.ts`) still runs its entry path for each of the 101 rows before the cache lookup; the rest
is probably mounting 101 row components (`Chat.svelte`, `ChatBody.svelte`) in one task. Measured in a browser on the
Vite dev stack ([measurement](../reports/measurements/client/runtime-seam-phase2-2026-12-04.md), "Warm chat switch");
the cause is not attributed.

**Why it matters:** switching back to a long chat feels about as janky as before; the remount work the cache removed
was not the bulk of the task.

**Suggested handling:** profile one warm return with the sampling profiler to attribute the task before proposing a
fix (mounting rows in chunks, or a cache hit before the `ParseMarkdown` entry path).

## Scripts and triggers

### The server transform cache under-counts the memory it retains

`server/src/prompt/transformCache.ts` `sizeOf` (`:122-130`) charges an entry's text, confirmation key and guard JSON as
UTF-8 bytes and its emotions by string `.length`, plus a flat 512 bytes. It leaves out the stable key and the variant
map key (`JSON.stringify([stableKey, guardDigest])`, `:204`) and the per-emotion object overhead, and a non-ASCII text
that is 100 KB in UTF-8 can take about 200 KB as a V8 string. So the 16 MiB bound (512 entries, 512 KiB per entry,
`:22`) under-counts the retained heap. Read, not measured. The tests in `server/src/tests/transformService.test.ts`
pin today's accounting (the "transform cache" byte tests assume one byte per ASCII character and a key-independent
overhead, and "answers an evicted knownKey in full" fills exactly 512 entries).

**Why it matters:** the tab now persists confirmed `knownKey`s across reloads, and a `same` answer needs the server
entry to still be retained; switching among many chats (about 17 chats of 30 visible messages fill 512 entries) evicts
entries and brings back full downloads, while the byte bound does not reflect real memory.

**Suggested handling:** charge strings at two bytes per UTF-16 unit, include both keys and a per-entry object
overhead, then weigh raising the defaults (for example 2,048 entries, 32 to 48 MiB, 1 MiB per entry) against a
measurement of multi-chat switching; update those tests in the same change.
