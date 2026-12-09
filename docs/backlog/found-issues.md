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

- [Client chat store](#client-chat-store): 2
- [Guides and backlog docs](#guides-and-backlog-docs): 2

## Client chat store

### `loadChatWindow` fences metadata on a revision that includes the trash state

`loadChatWindow` (`src/ts/storage/chatStore.svelte.ts:9812`, metadata replacement at `:9891`) captures
`chatReadRevision` (`:1281`), which is the newer of the held body revision and the trash-state revision
(`latestChatRevision`). A feed notice can advance the trash-state revision while the body stays at R1; a window read
answered at R2 then equals `issued`, so the held metadata (name, bindings, memos) is not replaced, yet the chat is held
as R2 and `recordChatInstall` is skipped. Checked by running the extracted function body with stubbed dependencies; not
reproduced in a repository test.

**Why it matters:** the mirror can hold stale metadata under a newer saved base, so a later write or refresh treats it
as current until another revision moves.

**Suggested handling:** fence the metadata replacement on the held body revision (`heldChatRevision`) instead of
`chatReadRevision`, with a test that advances only the trash state before the read answers.

### `chatWindowFixture` answers anchored window requests with the wrong rows

`src/ts/storage/tests/chatWindowFixture.ts:24-28` slices a `chatWindows` answer from `request.startIndex` or
`request.beforeIndex` and `request.limit!`. `chatRefreshWindow` sends a live-tail refresh as `{ tailFromMessageId,
omitMeta }` with no `limit`, and a detached refresh with `fromMessageId`, so a refresh driven through this fixture gets an
empty or wrong slice instead of the server's anchored answer. Read only: no current test sends a refresh through it (its
users are `Chat.controls.test.ts`, `ContextMeter.svelte.test.ts`, `DevTool.test.ts`, and `hostParity.test.ts`).

**Why it matters:** a future test of refresh behavior on this fixture fails for the fixture's reason, or passes while
asserting the wrong rows.

**Suggested handling:** teach the fixture `tailFromMessageId` and `fromMessageId` as `planWindow`
(`server/src/data/chatStore.ts`) answers them, when a test first needs it.

## Guides and backlog docs

### Two guides still say a detached older window is read whole

`docs/structure/live-updates.md:87` says `readChatRefreshes` reads "a detached older window whole", and `:202-203` says a
noticed chat is read again "a tail window as a window, otherwise whole". `docs/structure/chat-pipeline.md:202` says "a
detached older window is refreshed whole" in the `prepareServerJob` preflight, and `:460` says `sendMain` and
`sendChatMain` "load the authoritative tail before reading its role". The code refreshes a detached window in place
through `chatWindows` with `fromMessageId` (`chatRefreshWindow` in `src/ts/storage/chatStore.svelte.ts`), and a send from
a detached window peeks the last row before installing a bounded live tail (`sendTail` in
`src/lib/ChatScreens/DefaultChatScreen.svelte`). Read against the code; whether the `prepareServerJob` preflight goes
through `chatRefreshWindow` was not traced.

**Why it matters:** an agent editing feed recovery or the send path reads that detached windows cost a whole-chat read,
and may rely on or "fix" behavior that no longer exists.

**Suggested handling:** check each passage against the code and rewrite it with a link to chat-store "Summaries and
refresh" and chat-screen "Composer controls".

### The fork ledger's Baseline row counts do not match its table

`docs/backlog/fork-feature-ledger.md:22` (`## Baseline`, row `Rows`) gives "129: 28 `landed`, 4 `covered`, 41 `partial`,
4 `not planned`, 4 `undecided`, 46 `open`, 2 `n/a`" next to the 2026-11-20 check, while the table's statuses have moved
since (a count of the table gives about 45 `landed`, 31 `partial`, 39 `open`). Read and counted, not recounted by a
script.

**Why it matters:** a reader takes the Baseline counts as the ledger's current state.

**Suggested handling:** ask the owner whether `Rows` is a snapshot of the 2026-11-20 check (then label it so) or a live
count (then recount it and keep it current on every status change).
