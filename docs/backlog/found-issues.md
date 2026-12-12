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

- [Chat screen](#chat-screen): 1
- [Client chat store](#client-chat-store): 1
- [Client job channel](#client-job-channel): 1
- [Guides and backlog docs](#guides-and-backlog-docs): 3
- [Structured Memory](#structured-memory): 1
- [Test tooling](#test-tooling): 2

## Chat screen

### Suggestions stay after a reroll candidate switch or a last-message edit

`switchCandidate` (`src/ts/process/rerollCandidates.ts:43`) selects another candidate of the last reply through
`selectCandidate` without taking a `localSends` reservation (`beginLocalSend`, `src/ts/process/localSends.ts:43`).
`src/lib/ChatScreens/Suggestion.svelte` clears or compares the stored `suggestMessages` only around reservations (its
`localSends` subscription and the input snapshots a reservation owns), and no effect watches the transcript, so the
strip keeps the replies written for the previous candidate. An edit of the last message does the same. Traced in code,
not reproduced in a test.

**Why it matters:** the suggestion strip offers replies to a message the chat no longer shows, until the next send or a
manual reroll of the suggestions.

**Suggested handling:** clear the selected chat's stored suggestions when its prompt inputs (`suggestionInputs` in
`Suggestion.svelte`) change outside a reservation.

## Client chat store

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

## Client job channel

### A callback receipt for an owner-held kind never passes `holds()`

`holds()` (`src/ts/network/jobChannel.ts:671`) decides a non-chat receipt by `heldRecordRevision`
(`src/ts/storage/resourceSync.svelte.ts:6210`), which reads only the `persisted` mirror. Kinds a remote owner holds
(`inlays`, `pluginPermissions`, `characterVersions`, registered with `setRemoteResourceOwner` in
`src/ts/bootstrap.ts:169`) never enter `persisted`, so the receipt of an inlay a job's Lua script wrote
(`emitRecords` in `server/src/lua/bindings.ts:1058`, `receiptOf` in `server/src/jobs/generationJobs.ts:2207`) stays
unheld after `applyHydration` forwarded the record to its owner, and callback recovery replays it and checks the barrier
again (`:712-783`). Traced in code, not reproduced in a test.

**Why it matters:** a callback whose job wrote an inlay can fail with `CallbackFailed("barrier", ...)` although the tab
has nothing left to apply.

**Suggested handling:** let `holds()` treat an owner kind as held once its record was forwarded, or ask the owner for
its revision.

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

### The measurements index misses five reports

`docs/reports/measurements/README.md` indexes each report in its `client`, `server` or `toolchain` table, but
`client/chat-instances-2026-11-25.md`, `client/warm-chat-switch-profile-2026-12-04.md`,
`server/preparing-and-card-counting-2026-12-04.md`, `server/transform-cache-memory-2026-12-04.md` and
`server/transform-miss-profile-2026-12-03.md` have no row. `pnpm check:docs` does not measure that folder, so nothing
flags a missing row. Checked by listing every report against the README's links.

**Why it matters:** the README is the folder's only index; a reader or agent looking for those figures by scope does
not find them.

**Suggested handling:** add one row per file to the matching table, written from each report's own header.

## Structured Memory

### A newer Facts panel can lose scene participants after a server rollback

The mounted panel treats a facts response without `sceneParticipants` as an empty set
(`src/lib/Others/StructuredMemory/FactsTab.svelte:247–260`). Substituting the response shape from `a8cd798b5`
hid an on-stage non-holder. The same-build control passes. An actual rollback while a tab stays open is unverified.

**Why it matters:** the Relevant matrix and the unaware indicator can omit a person during mixed-version use.

**Suggested handling:** decide whether a tab must work across this rollback. If supported, read the matching
scene revision when the optional field is absent. Otherwise make the required refresh explicit.

## Test tooling

### Message position tests miss a reactive insertion

Removing `notifyMissing` at `src/ts/storage/messagePositions.ts:27` leaves 38 tests passing. The fixture at
`src/ts/storage/tests/chatStore.messages.test.ts:755` covers the tail path. A temporary subscriber test observed
only `[-1]` with the notification removed and `[-1, 1]` with the unmodified implementation.

**Why it matters:** a regression in a middle insertion could leave consumers using a stale missing index.

**Suggested handling:** subscribe to a missing ID, insert it after the first row of a longer chat and assert
the subscriber receives the new index. Check that the test fails without the notification.

### `--e2e-since` selects no spec for Suggestion and Structured Memory Pages changes

`util/agentE2e.mjs` selects a spec when its text names a changed file. `e2e/perChatSends.spec.ts` turns on
`useAutoSuggestions` (`:262`) and asserts the per-chat suggestion requests and stored `suggestMessages`, and
`e2e/structuredMemoryUi.spec.ts` drives the Pages tab, but neither names `src/lib/ChatScreens/Suggestion.svelte`,
`src/lib/Others/StructuredMemory/PagesTab.svelte`, `src/ts/process/structuredMemory.svelte.ts` or
`server/src/routes/structuredMemory.ts`, so `pnpm --silent test:agent --e2e --e2e-since=<rev>` answers "no spec is
selected" for a change to them. Run: `perChatSends.spec.ts`, named by hand, failed on a Suggestion regression that the
`--e2e-since` selection skipped.

**Why it matters:** a session that runs only `--e2e-since` skips the browser specs that cover its change.

**Suggested handling:** name the covered files where the selector reads them (the specs' text), then check that
`--e2e-since` selects those specs.
