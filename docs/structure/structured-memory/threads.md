# Structured Memory Threads and Reminders

## Scope

Thread visibility in the chat prompt, the reminder count and standing list, the Threads tab, the composer chip, and the
memory-model review. See [records](records.md#the-edit-route) for the edit and restore contracts,
[read](read.md#the-read-path) for prompt selection and reports, and [writer](writer.md#pages-and-calls) for recording.

## Files

- `server/src/prompt/memory/structured/retrieve.ts` and `server/src/prompt/memory/structured/lanes.ts` own the lane
  exclusion via `threadItems` and `ExcludedItem`. `shared/contextReport.ts` owns `CONTEXT_MEMORY_EXCLUSIONS`,
  `ContextMemoryQuietThread`, and validation in `parseContextReport`.
- `server/src/prompt/memory/structured/quietThreads.ts` owns the pure `quietThreads` calculation.
  `server/src/prompt/assemble.ts` calls it from `structuredMemoryStep` and emits the fields in `memoryManifestFields`.
- `src/ts/process/chatStatus.svelte.ts` owns the standing list and refresh triggers through `newestMemoryReport`,
  `memoryQuietThreads`, `readMemoryQuietThreads`, `noteMemoryThreadEdit`, `memoryQuietUnlisted`, and
  `watchChatVisibility`. `src/ts/process/structuredMemory.svelte.ts` owns `readThreads`, `MemoryPanelTarget`, and
  `memoryThreadReviewView`.
- `src/lib/Others/StructuredMemory/ThreadsTab.svelte` owns filtering, detail reads, and edits through `read`,
  `readOpen`, and `setState`. `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte` keeps the count through
  `keepContents`.
- `src/lib/ChatScreens/MemoryThreadReminder.svelte` owns the chip, its popover, and its revision-bound actions.
  `src/lib/ChatScreens/DefaultChatScreen.svelte` mounts it beside `ContextMeter`.
- `shared/jobs.ts` declares the `GenerationCommand`. `server/src/routes/generations.ts` validates it in `parseCommand`,
  and `server/src/jobs/commandRunner.ts` dispatches to `runMemoryThreadReview` in
  `server/src/prompt/memory/structured/threadReview.ts`.
- `server/src/prompt/memory/structured/prompts.ts` builds the review in `assembleThreadReviewPrompt`.
  `src/lib/Others/StructuredMemory/memoryRecordPress.ts` owns `pressMemoryThreadReview`, and
  `src/ts/process/serverCommands.ts` declares its `ServerJobLabel`.

## Flows

### Prompt visibility and quiet turns

`threadItems` skips ended threads and emits an `on-hold` exclusion for `paused` before checking the lane target or who
is on stage. Preview and the context meter show that reason through `MemoryManifest`. The writer's `promptThreads` still
considers threads on hold so a recording can advance or close them. The thread state label is “On hold,” including moves
rendered by `MemoryEventFacts` in Timeline and Log.

`quietThreads` places unretracted events at their latest readable source in the send, including a cited greeting when
present. Stale and suppressed events can anchor a mention. For `open`, `progress` and `partial` threads with reminders
enabled, it counts recorded turns after the latest of `openedBy`, a mention (`namedThreads`) or `reminder.from`. A
malformed thread-change block supplies no mentions.

`structuredMemoryStep` counts quiet turns after the final selection and any gap recording. It passes the same stored
records and send entries, and the `recordedMessages` set it gives `writerState`. `sendManifest` and
`memoryManifestFields` carry `memory.quietThreads` and `memory.quietTotal` into the report when any thread is due.

### Standing list and refreshes

`memoryQuietThreads` starts with the list on the carrier chosen by `newestMemoryReport`. The list is empty when the
chat's memory is off, uses another algorithm, or has reminders turned off. A detached window (`hasNewer`) hides the
list, closes the popover and cancels its record read. Returning to the tail refreshes the records for the current list.

`noteMemoryThreadEdit` suppresses a successfully changed state or reminder at once. After an accepted record read, the
standing list also drops ids whose thread is missing, on hold, ended, or set to `"never"`, or whose `reminder.from` is
at or after the report carrier in the held transcript. These observations are per chat and expire on a report in a later
message. A replacement report in the same message keeps them. If the anchor disappears, `laterReport` recognizes earlier
saved candidates by the bounded set of report ids captured by `quietAnchor` (`QUIET_REPORT_LOOKBACK`).

`readMemoryQuietThreads` asks `readThreads` for the report's named ids (up to 20) via
[`/threads?ids=`](records.md#the-read-routes). Byte-bounded rounds share a revision. The answer includes rebuild status
for action gating. The chip and popover share an in-flight read per chat and report carrier, keeping only requested ids
the current report still lists. `watchChatVisibility` reads on opening or returning to the tail, panel close and the
health page-return interval. The playground waits for the transcript to be visible. Opening the popover reads again.

The latest applicable read returns its records and revision. A later report or leaving the chat aborts it, and a read
that settles after another chat opens is superseded. Observations are kept for at most `QUIET_CHAT_LIMIT` chats, never
evicting the open one, and a chat that is removed or no longer held drops them, so an evicted chat shows its full report
list again. A failed or refused read leaves the standing observations alone, and a successful read preserves successful
edits made while it was in flight.

### Threads tab and edits

See the `ThreadsTab.svelte` component contract and `filtered` for filter order, search, and row reads. “Needs a look”
uses the standing count and falls back to Unresolved when the list empties. The panel's tab label instead uses the
unresolved count from contents. Reads publish through `beginContentsRead` and accepted edits through `onContents`.

A Log link sends a thread-id focus. After contents arrives, the tab chooses the matching state group, clears its search,
and reveals and opens the requested row, including ended threads and rows past the initial display limit.

The tab takes the last `eligibleHistory` message's valid id for a state edit's `reminder.from` and for Still going. The
popover applies the same cutoff by scanning the held tail backwards. Without a valid id either can send the state alone.
`applyThreadEdit` preserves `"never"` across a state change with `from`. See [the edit route](records.md#the-edit-route)
for revision, no-op and fence rules.

The tab follows the panel's [whole-transcript gate](panel.md#the-memory-panel) (`transcriptComplete`), because a
windowed chat's held messages are not the transcript. Until it holds, the tab lists no quiet threads and withholds focus
targets, review, add, state edits and the reminder buttons Still going, On and Never. Rename does not wait, since a
title carries no anchor.

Rename on an expanded thread sends `title` alone through the same `edit`. Its input is an editor draft keyed by thread
id (`renameDraft`). A duplicate title keeps the form open, shows a localized error and restores the starting title if
the submitted draft is still current. Other refusals preserve the typed title. A contents read with another title for
the thread closes the form and keeps the typed one as a conflicted draft (`closeOverrunRename`). A title-only edit
leaves proposals and reminders intact.

The tab's `addThread` sends `threadAdd` with the same `reminder.from`, because a thread a person adds has no opening
event to count quiet turns from. Its form offers the chat's character pages as `who`. `addedThread` in
`server/src/prompt/memory/structured/edits.ts` owns the refusals. The tab takes the new row from a contents reread,
holds edits until it answers, and opens the thread under Unresolved. The form's title and `who` are an
[editor draft](../ui-theming.md#editor-drafts) (`threadDraft`), and a successful add closes the form only when its
fields are unchanged since the press. [A rebuild](rebuild.md#what-a-rebuild-keeps) keeps such a thread and its answers.

### Chip and popover

The chip counts named threads in the standing list and can show with the meter off or the chat healthy. While its
popover is open the chip stays mounted, even if the read empties the list. See `position` and `onKeyDown` in
`MemoryThreadReminder.svelte` for placement and focus.

The popover uses the revision from its accepted read and offers actions only for still-standing rows with records. A new
standing id needs a read. `controlsOff` covers reads, edits, read failures, local sends, known generation holds, the
memory task fence and any rebuild, including a stopped one. A rebuild can change without moving the live revision, so
the open popover refreshes when a task ends or its fence drops. A successful edit adopts the returned revision and
acknowledges the id. A refusal triggers a reread.

Open memory panel queues the Threads variant of `MemoryPanelTarget` with `view: "quiet"` for that chat before mounting.
Ask for suggestions adds `review: true` and requires an enabled action and a loaded row. `takeMemoryPanelTarget` hands
the target to that chat's panel once. The Threads tab waits for contents before applying the filter and consumes each
review target once, using still-unresolved ids from the standing list.

### Review

The tab's `reviewIds` selects unresolved threads matching the filter and title search, quietest first, including matches
beyond the visible row limit. The press reserves the chat across the flush, job start, and follow, with no confirmation.
The chat job holds the send slot and the panel is read-only while it runs. The press handles busy and lost results,
including retained terminals without a payload, through `memoryThreadReviewView`.

For `{ type: "memoryThreadReview", threadIds }`, the server validates 1 to `STRUCTURED_MEMORY_LIMITS.promptThreads`
resource ids before deduplicating them. The [generation admission](../server-generation.md#prompt-job-execution) checks
apply, including the rebuild lock. `runMemoryThreadReview` uses `admitRecord` and refuses a queued or running memory
task. `jobMemoryBlockingReason(scope, ["review"])` checks both the base memory connection and `stageProfiles.review` for
Plugin models, plus request triggers needing the tab. Only unresolved ids reach the detached `memory` call. The review
profile overrides the base connection when set. The guard checks cancellation, writability, epoch and chat source
generation around the call.

The code-owned frame takes preset instructions and the language resolved by `writerLanguage`. It reuses `readEvents` and
`placedEvents` in `server/src/prompt/memory/structured/chapters.ts`: review uses the chapter order, while the quiet-turn
count uses each event's latest source. See `threadRows`, `threadReviewSlots`, and `assembleThreadReviewPrompt` for
references, bounds, and the answer shape.

A missing or non-array `reviews` field can trigger one [fallback attempt](writer.md#a-writer-run). An empty list is
valid. Within a list, `tryReadReviews` considers only the first row for each sent id, even if its verdict is invalid.
The job puts `StructuredMemoryThreadReviewResult` in `done.result`. The tab's `memoryThreadReviewView` validates the
payload as a whole. When eligible threads remain, the server attempts one settled `threadReview` append with trigger
`manual`, stage usage, and counts of accepted verdicts or a bounded, redacted error. The append leaves an existing
memory revision unchanged, so the review preserves the revision for accepting a proposal. Writer health and pause use
[writer runs](records.md#run-fields).

Only Done and Cancel proposals surface in the tab. Accept uses the ordinary state edit and Dismiss drops that row.
Starting a state or reminder edit removes its proposal even if the edit fails. Rereading drops proposals for missing,
on-hold or ended threads. A new review result replaces proposals for the ids it sent. Leaving the tab or chat clears
them.

## State

- The stored `MemoryThread` holds the reminder answer. The bound preset holds `threadReminderTurns`, an integer from 0
  to 200, default 10. Zero turns reminders off. `src/lib/Setting/Pages/MemorySettings.svelte` edits this display
  setting. `structuredMemoryFingerprint` in `server/src/jobs/jobScope.ts` omits it so changing it leaves queued
  recordings valid. See [writer settings](writer.md#state).
- The report is stored on the reply at `generationInfo.context`. See `ContextReport` and `isMemoryQuietThreads` in
  `shared/contextReport.ts` for list order, the cap, and row validation. `parseContextReport` requires an optional
  `quietTotal` to be a nonnegative integer at least as large as the list when both are present.
- The tab holds per-chat observations over the current report and proposals in the mounted Threads tab.
  `memoryQuietUnlisted` is the report's total minus its original list length, so acknowledgements do not change the
  popover's additional count.

## Coupling

- Follow [read selection](read.md#the-read-path) for the prompt budget and [writer calls](writer.md#pages-and-calls) for
  how recording sees threads on hold.
- Follow [record edits](records.md#the-edit-route) for revision and fence rules, and
  [rebuild retention](rebuild.md#what-a-rebuild-keeps) for which answers survive replacing records.
- Follow [server generation](../server-generation.md#prompt-job-execution) for command admission and dispatch, and
  [context meter](../chat-screen.md#context-meter) for the neighboring composer control.

## Invariants

- Count only nonblank recorded character replies after a positioned anchor, excluding the greeting. Prompt lane
  exclusions and spending must leave this count independent of which records make it into the card.
- Keep the report list bounded and keep the total independent of that cap. A later report must expire old observations
  without a completed read bringing them back. Any valid report is a boundary, including one with no Structured Memory
  fields.
- The review run leaves thread state unchanged. Apply a proposal only through a person's Accept press, one
  revision-bound edit at a time.

## Recipes

- For a counting change, start with `quietThreads` and check the assembly call after a gap run. For a visibility change,
  check the report parser, chip, and count in the Threads filter against the same standing list.
- For a new thread action, follow [the edit route](records.md#the-edit-route) and keep both the tab and popover on the
  returned revision. For a new review field, trace the server prompt and result through `memoryThreadReviewView`.

## Tests

- Focused server and shared checks
  `pnpm --silent test:agent quietThreads threadReview memory/structured/fallback retrieve prompts assemble promptRunner memoryJobs generations shared/contextReport.test.ts`.
- Focused tab checks
  `pnpm --silent test:agent chatStatus StructuredMemoryPanel MemoryThreadReminder DefaultChatScreen.controls ContextMeter`.
- `quietThreads.test.ts` supplies explicit transcript positions, event records, and recorded ids to the pure counter.
- `threadReview.test.ts` seeds a chat in the story fixture's temporary store, scripts the model and captures job
  results.
- `chatStatus.test.ts` holds thread and health replies for ordering and times page returns with a fake clock.
- `StructuredMemoryPanel.threads.test.ts` mounts the panel with scripted route responses and a stub job follower.
- `MemoryThreadReminder.svelte.test.ts` scripts reads and edits and stubs the trigger rectangle in happy-dom.
- `pnpm --silent test:agent --e2e e2e/structuredMemoryUi.spec.ts e2e/structuredMemoryLog.spec.ts` covers rename,
  duplicate-title rollback, opening an ended thread and accepting a proposal from a mock model. Not tested: real phone
  layout or real memory-model judgments.

## Known Hazards

### Limitations

- A regular rebuild seeds answers and renames for threads without `openedBy` and those named by retained entries'
  `targetThreadId`. Fresh rebuilds remove all old threads. Rebuilt threads can be due on the next reply. See
  [rebuild retention](rebuild.md#what-a-rebuild-keeps).
- Quiet turns reflect the last report. A record change from another device can remove a reminder on the next applicable
  read. A later report can recompute the count and add entries. Decision: report-backed reminders.
- Activity the writer omits can still leave a thread quiet. Still going adds a new anchor, as does a writer mention that
  leaves the state unchanged. Decision: count written mentions.
- A re-record carries forward old closes and ended moves the replacement does not supersede, and rebinds opening
  references. An omitted non-ended move loses its old anchor, which can make a thread due sooner. Decision: re-record
  retention.
- Edits made before reminders were stored left no reminder anchor. An edit without a valid eligible message id supplies
  no new anchor. Decision: anchor by message id.
- An event folded over several windows has one placement at its newest source present in the send, so a move in an
  earlier window can count from a later one. Decision: event placement for reminders.
- A thread with neither a placed opening or mention nor a present `reminder.from` has no count. This can happen for a
  restore without its events or after cutting away the cited history. Decision: require a positioned anchor.
- If a deletion, branch, or copy loses the message named by `reminder.from`, surviving event anchors can make the thread
  due again. Decision: resolve the anchor in the current send.
- An in-place reroll omits its reply from assembly, temporarily hiding a Still going anchor on that reply. The reroll
  can list the id again. The answering tab still filters it at the same carrier, and another tab can filter it on a
  read. A later send can use the anchor again when the message remains. A reroll that removes the message loses the
  anchor. Decision: reroll history and report-backed reminders.
- When the newest report's reply is disabled, Still going can anchor to an earlier message. The tab that answered
  filters it, but a reload can show the old reminder until another reply because the anchor precedes the report.
  Decision: use eligible history for edits.
- Reports name at most 20 quiet threads. The rest are counted and can appear on later reports when space opens.
  Acknowledging named threads does not reveal unlisted ones on the same report. Decision: cap report rows.
- The exclusion list is capped at 32. A thread on hold can contribute to the total without a named row if higher
  priority or earlier same-priority exclusions fill the list. Decision: cap report exclusions.
- A tab whose validator lacks `on-hold` can fall back to an older report until reload. Decision: validate known reasons.
- A writer run can move a thread on hold if the story advances. Decision: keep on-hold threads available to the writer.
- The remote host relay carries sends and reloads. Review starts in the chat's tab. Decision: review command scope.
