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
  `readOpen`, and `setState`. `StructuredMemoryPanel.svelte` keeps the count through `keepContents`.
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

`quietThreads` considers unresolved threads (`open`, `progress`, or `partial`) with reminders enabled. It places each
unretracted event at its latest source present in the send's entries, counting a stored greeting citation at the
greeting entry when present. Stale and suppressed events can still anchor a mention, so the function places records
independently of retrieval. The thread's anchor is the latest position among its `openedBy` event, events naming it in
`openThreads.close` or `openThreads.transitions`, and its `reminder.from` message. Malformed thread-change blocks supply
no mentions. A mention can restart the count even if the state stays the same.

The count includes only entries strictly after that anchor that are nonblank character replies other than the greeting
and whose message ids are in the recorded set passed to `writerState`. A thread is due when its count reaches
`StructuredMemorySettings.threadReminderTurns`. `structuredMemoryStep` computes this after the final selection and any
gap recording, using the same records, entries, and recorded set as that selection. `sendManifest` carries
`memory.quietThreads` and `memory.quietTotal` into the report via `memoryManifestFields`. Assembly omits both when
nothing is due.

### Standing list and refreshes

`newestMemoryReport` finds the newest valid context report and identifies its carrying message. Any valid report is a
boundary, including one with no Structured Memory fields. `memoryQuietThreads` starts with the report's list
immediately. It is empty when the chat's memory is off, uses another algorithm, or has reminders turned off.

`noteMemoryThreadEdit` suppresses a successfully edited id at once. After an accepted record read, the standing list
also drops ids whose thread is missing, on hold, ended, or set to `"never"`, or whose `reminder.from` is at or after the
report carrier in the held transcript. These observations are per chat and expire on a report in a later message. A
report that replaces one in the same message or a switch to an earlier saved candidate keeps them.

`readMemoryQuietThreads` uses `readThreads` for a revision-consistent walk through `/threads` for the selected chat, and
runs only with a nonempty report list. Reads happen when the loaded chat opens (the playground's transcript included),
when the memory panel closes, when the page returns after the health reread interval, and when the reminder popover
opens. The send supplies the report without requesting thread records from the client.

The latest applicable read returns its records and revision. A newer read, a later report, or leaving the chat can
supersede it. A failed or refused read leaves the standing observations alone, and a successful read preserves
successful edits made while it was in flight.

### Threads tab and edits

Unresolved opens by default. The state filters show Unresolved, On hold, Ended, and All with counts. “Needs a look”
shows the standing count while it is nonzero, and falls back to Unresolved when it disappears. Each group is newest
first by reversed storage order. All puts unresolved before on-hold and ended threads. Title search matches as you type,
and Show more applies to the filtered list.

Rows show state, title, last-send use via `memoryItemsUsed`, and quiet turns from the standing list. Unresolved rows
offer Done and Cancel. Expanding a row reads its full record and shows the six-state select, links to `who`, `openedBy`
and `closedBy`, and the reminder controls. An unresolved thread can use Still going or Don't remind again while
reminders are enabled for the thread, or Remind again when it is set to `"never"`. Contents reads and successful edits
update the panel's unresolved count through `onContents`, and the Threads label shows a count when positive.

Both the tab and the popover use `eligibleHistory` to select the latest eligible message id for a state edit's
`reminder.from` and for Still going. A chat without a valid id can send the state alone. The tab applies an edit to its
copy first, using the contents revision and serializing requests. The reply supplies the record and next revision. On
refusal, the tab restores its copy and rereads. See [the edit route](records.md#the-edit-route) for the no-op rule,
reminder values, and server fences.

### Chip and popover

The chip counts named threads in the standing list and can show with the meter off or the chat healthy. While its
popover is open the chip stays mounted, even if the read empties the list. The `Portal` dialog prefers space above the
chip, then below, and clamps to the viewport. It repositions on resize, scroll, and composer height changes. Outside
press, focus leaving, or Escape can close it. Escape restores focus to the chip.

The popover reads thread records and uses the returned memory revision. It shows only rows that are still standing, with
title, state and quiet turns, or shows the empty or read-failure message. The row actions are Done, Cancel, On hold,
Still going when a source is eligible, and Don't remind again. Actions are disabled during a read or edit and when chat
generation or a memory task fences the chat. Each successful edit advances the revision and acknowledges the id. A
refusal triggers a reread. New ids appearing in an open popover also trigger a read before they can be offered.

`MemoryPanelTarget` has a Threads variant `{ tab: "threads"; view?: "quiet"; review?: true }`. Open memory panel queues
`{ tab: "threads", view: "quiet" }` for that chat with `requestMemoryPanelTarget` before mounting. Ask for suggestions
adds `review: true`, requires a loaded row, and is off whenever the popover's row buttons are off. The destination
applies the filter after contents arrive and consumes the review request once per target, using only still-unresolved
ids from the standing list. A page target is narrowed to `pages` before `PagesTab` reads its id.

### Review

Review uses unresolved threads matching the current filter and title search, quietest first and at most 40. The press
reserves the chat across the flush, job start, and follow, with no confirmation. It reports busy, lost, and malformed
results through the client command path. The chat job holds the send slot and the panel is read-only while it runs.

For `{ type: "memoryThreadReview", threadIds }`, the server validates 1 to `STRUCTURED_MEMORY_LIMITS.promptThreads`
resource ids before deduplicating them. The job cannot start in a busy or rebuilding chat. `runMemoryThreadReview` uses
`admitRecord` and refuses a Plugin memory model, a request trigger that needs the tab, or a queued or running memory
task. It skips unknown and non-unresolved ids and returns empty reviews without contacting the model when none remain.
Otherwise it makes one logical call in mode `memory` through the detached host, with normal retry policy and request
history.

The code-owned frame includes bounded preset instructions, JSON thread rows with available participant page titles and
the opening event title, and the last `STRUCTURED_MEMORY_LIMITS.threadReviewEvents` (20) placed events as dates, titles
and summaries. It reuses `readEvents` and `placedEvents` in `server/src/prompt/memory/structured/chapters.ts`, so
unretracted events with a placement are ordered by their earliest surviving source, with stored greeting citations
placed first. Text and participant counts are bounded even for restored records. The prompt asks for a reason in the
language resolved by `writerLanguage`.

`answerJson` must yield an object with a `reviews` list. Only the first mention of a sent id can supply a verdict, even
when that row is malformed. Valid verdicts are `done`, `cancelled`, and `keep`; the reason must be a string and is
clipped to `STRUCTURED_MEMORY_LIMITS.threadReviewReasonChars` (200). Unknown ids and unusable rows contribute nothing.
The job puts `StructuredMemoryThreadReviewResult` in `done.result`.

Only Done and Cancel proposals surface in the tab. Accept uses the ordinary state edit and Dismiss drops that row.
Proposals disappear on edit, when a reread finds the thread absent or no longer unresolved, or when the mounted tab or
chat changes. A new review replaces proposals for the ids it sent.

## State

- The stored `MemoryThread` holds the reminder answer. The bound memory preset holds `threadReminderTurns`, an integer
  from 0 to 200, default 10. Zero turns reminders off. `src/lib/Setting/Pages/MemorySettings.svelte` edits this display
  setting. It is excluded from `structuredMemoryFingerprint` so changing it leaves queued recordings valid. See
  [writer settings](writer.md#state).
- The report is stored on the reply at `generationInfo.context`. `memory.quietThreads` contains distinct resource ids
  and positive integer turn counts, highest first, capped at `STRUCTURED_MEMORY_LIMITS.reportedQuietThreads` (20). The
  optional `memory.quietTotal` is a nonnegative integer at least as large as the list when both are present.
- The tab holds per-chat observations over the current report and proposals in the mounted Threads tab.
  `memoryQuietUnlisted` is the report's total minus its original list length, so acknowledgements do not change the
  popover's additional count.

## Coupling

- Follow [read selection](read.md#the-read-path) for the prompt budget and [writer calls](writer.md#pages-and-calls) for
  how recording sees threads on hold.
- Follow [record edits](records.md#the-edit-route) for revision and fence rules, and
  [rebuild retention](rebuild.md#what-a-rebuild-keeps) for which answers survive replacing records.
- Follow [server generation](../server-generation.md#prompt-job-execution) for command admission and dispatch, and
  [context meter](../ui-theming.md#context-meter) for the neighboring composer control.

## Invariants

- Count only recorded turns after a positioned anchor, using the final send's entries. Prompt lane exclusions and
  spending must leave this count independent of which records make it into the card.
- Keep the report list bounded and keep the total independent of that cap. A later report must expire old observations
  without a completed read bringing them back.
- A review writes neither chat nor memory records. Apply a proposal only through a person's Accept press, one
  revision-bound edit at a time.

## Recipes

- For a counting change, start with `quietThreads` and check the assembly call after a gap run. For a visibility change,
  check the report parser, chip, and count in the Threads filter against the same standing list.
- For a new thread action, follow [the edit route](records.md#the-edit-route) and keep both the tab and popover on the
  returned revision. For a new review field, trace the server prompt and result through `memoryThreadReviewView`.

## Tests

- Focused server and shared checks
  `pnpm --silent test:agent quietThreads threadReview retrieve prompts assemble memoryJobs generations shared/contextReport.test.ts`.
- Focused tab checks
  `pnpm --silent test:agent chatStatus StructuredMemoryPanel MemoryThreadReminder DefaultChatScreen.drafts ContextMeter`.
- `quietThreads.test.ts` supplies explicit transcript positions, event records, and recorded ids to the pure counter.
- `threadReview.test.ts` uses the Structured Memory story fixture and its real temporary store to seed a chat and
  records.
- The review harness fakes the job's model request to control the answer.
- Its fake emitter captures the job result.
- `chatStatus.test.ts` scripts the thread and health route replies and holds responses to control read ordering.
- Its fake clock controls when a page return qualifies for a refresh.
- `StructuredMemoryPanel.test.ts` mounts the real panel with scripted memory route responses.
- Its job follower stub supplies review results.
- `MemoryThreadReminder.svelte.test.ts` scripts the thread read and edit transport.
- Its trigger rectangle stub supplies layout for the popover in happy-dom.
- No dedicated slow or e2e coverage. Real phone layout and real memory-model judgments still need
  [manual checks](../../backlog/manual-checks.md).

## Known Hazards

### Limitations

- A regular rebuild discards answers on threads with `openedBy`. Threads it retains without `openedBy` carry their
  answers, and a fresh rebuild removes all old threads. Rebuilt threads can be due on the next reply. Decision: rebuild
  retention.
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
- A streaming continue of a reply without generation info leaves no new report. `writeReplyGenerationInfo` in
  `server/src/prompt/runner.ts` requires existing metadata, so the standing list keeps the previous report. Decision:
  use stored reply reports.
- Reports name at most 20 quiet threads. The rest are counted and can appear on later reports when space opens.
  Acknowledging named threads does not reveal unlisted ones on the same report. Decision: cap report rows.
- The exclusion list is capped at 32. A thread on hold can contribute to the total without a named row if higher
  priority or earlier same-priority exclusions fill the list. Decision: cap report exclusions.
- A tab from before the `on-hold` reason was added rejects a report containing it and can fall back to an older report.
  Reloading loads the updated validator. Decision: validate known reasons.
- A writer run can move a thread on hold if the story advances. Decision: keep on-hold threads available to the writer.
- The remote host relay carries sends and reloads. Review starts in the chat's tab. Decision: review command scope.
