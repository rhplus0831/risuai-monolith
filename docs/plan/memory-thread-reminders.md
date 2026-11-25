# Memory Thread Reminders Plan

Status: first draft, 2026-11-25, with the owner's answers of the same day (Owner decisions). Not yet audited. Landed:
none.

Sources: the [Structured Memory guides](../structure/structured-memory/README.md) (read, records, writer, rebuild,
lifecycle) and the source, read at `118d6c762`; an eight-question read-only fan-out over the same commit (the thread
record and its edit route, where a thread's last change can be read, `paused` in the prompt, the meter and the health
badge, preset settings, the model calls a person can start, lifecycle operations on threads, the Threads tab and its
tests). Identifiers are the anchors; re-verify each cited location before editing (STRUCTURE.md protocol step 5).

## Goal

A person can see which of a chat's threads are still unresolved, notices the ones that have stopped moving without
opening the panel, and can clear them in a few presses.

- The Threads tab shows unresolved threads first, newest first, with a filter, counts and a title search.
- A thread on hold is no longer put in the chat prompt.
- A thread whose state has not changed for a set number of recorded turns (10 by default) is marked, and a chip beside
  the context meter counts such threads for the open chat. From the chip a person closes a thread, puts it on hold,
  answers "still going", or turns its reminder off.
- A button asks the memory model once which threads look finished or moot. It only proposes; a person accepts each
  proposal.

Not goals: the writer closing more threads by itself (a writer rule, rotation of old threads into its list, automatic
hold); editing a thread's title, deleting, adding or merging threads; keeping a person's thread changes across a
rebuild. See [Outside this plan](#outside-this-plan).

Words: the records call these **threads** and the Korean UI calls them 미결 사항. A thread is **unresolved** while
its state is `open`, `progress` or `partial`, **on hold** while `paused`, and **ended** while `done` or `cancelled`. A
**quiet** thread is an unresolved one whose reminder is due (D5).

## Current State

Evidence labels: **read** (source read at `118d6c762` and the cited identifier confirmed), **traced** (source reading
by a fan-out worker, its citations spot-checked).

- **The tab lists storage order** (read). `ThreadsTab.svelte` renders `contents.threads` as received, oldest first,
  dims ended rows, and offers one `SelectInput` of all six states per row. It has no filter, order, count or search.
  The panel's tab label is a plain string; `Unsupported` already shows a count
  (`StructuredMemoryPanel.svelte`, `TABS` and the derived `tabs`) (traced).
- **A contents row has no body field** (read). `StructuredMemoryContentsAnswer.threads` carries `id`, `title`,
  `state` and `bytes`. `who`, `openedBy` and `closedBy` are inside the JSON body; `memory_threads` has the columns
  `seq`, `chatSeq`, `id`, `title`, `state`, `data` (traced). The tab reads a full record only for the row it opens.
- **A thread edit changes the state only** (read). The edit is `{ kind: "thread", threadId, state }`;
  `parseMemoryEdit` rebuilds the known fields and `applyThreadEdit` spreads the stored record, clearing `closedBy`
  only when an ended thread reopens. The route applies one edit per request against the named contents revision and
  is fenced during a send, a memory task and a rebuild (`server/src/routes/structuredMemory.ts`, the `/edits` route).
- **`paused` is in the prompt** (read). `memoryThreadEnded` is true for `done` and `cancelled` only. `threadItems`
  (`retrieve.ts`) offers every other thread to the threads lane unless its people are all off stage, and `threadLine`
  (`card.ts`) prints the state after the title. The writer's list (`promptThreads`, 40 at most, people on stage
  first) uses the same test, and the writer can move a thread to any state, `paused` included
  (`admitAnalysis`) (traced).
- **Nothing says when a thread last changed** (traced). A thread stores `openedBy` and `closedBy`. An event's
  `openThreads.close` and `transitions` name real thread ids, so the newest event that moved a thread can be found by
  reading event bodies; `openThreads.add` holds titles only, and the thread's `openedBy` is the link back. A manual
  edit leaves no trace of when it happened.
- **A send already holds what the count needs** (read). `readMemoryRecords` (`step.ts`) reads every event and every
  thread that has not ended once per send; `prepareRetrieval` places each event at its newest cited entry; the send
  has the set of recorded messages (`writerState`'s `recorded`). The health route reads no message and is not called
  on a send (traced).
- **The report reaches the screen without a fetch** (traced). The meter reads the newest valid
  `generationInfo.context` report of the open chat; `memoryItemsUsed` reads the same report for the "used in the last
  send" badges and already returns thread ids for the kind `thread`, though no tab asks for them. `DefaultChatScreen`
  draws the health badge beside the meter's chip whether or not `settings.ui.contextMeter` is on.
- **Model calls a person starts** (traced). `memoryChapters`, `memoryRecord` and `memoryTest` are command jobs
  (`GenerationCommand` in `shared/jobs.ts`, `parseCommand` in `server/src/routes/generations.ts`,
  `server/src/jobs/commandRunner.ts`). `memoryTest` is the one that returns a parsed answer in
  `done.result` and writes no record; `memoryChapters` uses a code-owned prompt frame with the preset's bounded
  `instructions` and parses with `answerJson`. A single call is not confirmed first: record now asks only from two
  calls up.
- **Lifecycle** (traced). Reconciliation, re-recording, a page merge, a branch copy, a chat file and a package all
  spread or pass a thread's unknown fields through; `restore.ts`'s `isThread` checks the known fields. A rebuild
  replaces every thread that has `openedBy` and keeps the others whole (`retainedThreads`, read); a fresh rebuild
  removes all; a backfill touches none.
- **Settings** (traced). A count such as `eventsPerGroup` is a field of `StructuredMemorySettings`, defaulted and
  bounded in `normalizeStructuredMemorySettings`, edited in `MemorySettings.svelte`, and listed in
  `MemorySettings.structuredMemory.test.ts`. The server reads a chat's preset with `readWriterSettings`.

## Decisions

### On hold

- **D1. On hold stays out of the chat prompt.** `threadItems` leaves a `paused` thread out of the threads lane and
  reports it as excluded with the new reason `on-hold`, added to the reason union in `lanes.ts` and to
  `CONTEXT_MEMORY_EXCLUSIONS` (`shared/contextReport.ts`) after `never`. `MemoryManifest` shows it with a new string.
  `memoryThreadEnded` and everything built on it (replay, edit rules, the records read) are unchanged.
- **D2. The writer still sees it.** `promptThreads` keeps listing `paused` threads, so the writer can close one the
  story settles, pick one up again, and not open a duplicate. No writer prompt text changes.
- **D3. The state's name.** The label of `paused` becomes "On hold" (`보류`).

### The reminder

- **D4. One field a person sets.** `MemoryThread` gains `reminder?: "never" | { from: string }`. `never` turns the
  thread's reminder off; `from` is a message id, where the count starts again. The thread edit becomes
  `{ kind: "thread", threadId, state?, reminder? }` with at least one of the two, where the edit's `reminder` is
  `"never"`, `"on"` or `{ from }`. `applyThreadEdit` stores `never`; removes the field for `on`; stores `{ from }`
  unless the stored value is `never`, which stays. The client names `from`: the newest message of the chat it holds.
  It sends `{ from }` with every state change and alone for "still going". `from` must be a valid resource id;
  whether the message exists is not checked. `isThread` (`restore.ts`) gains the optional check. No column is added.
- **D5. When a reminder is due.** For an unresolved thread whose `reminder` is not `never`:
  - its **anchor** is the latest entry position among the place of its `openedBy` event, the place of every event
    that is not retracted and names it in `openThreads.close` or `transitions`, and the entry `reminder.from` names.
    An event or message that is not among the send's entries gives no position. A thread with no position has no
    reminder.
  - its **quiet turns** are the entries after the anchor that are a character's message with text, not the greeting,
    and in the send's recorded set. Turns the writer has not recorded do not count.
  - the reminder is due when the quiet turns reach the chat preset's `threadReminderTurns`.
- **D6. The setting.** `StructuredMemorySettings.threadReminderTurns`: an integer from 0 to 200, default 10; 0 turns
  reminders off. It sits with the display settings in `MemorySettings.svelte`.
- **D7. Computed by the send.** A new `server/src/prompt/memory/structured/quietThreads.ts` holds the pure function
  of D5. The send computes it from the records and entries it already holds and puts it in the report:
  `memory.quietThreads?: { id, turns }[]`, most quiet turns first, at most
  `STRUCTURED_MEMORY_LIMITS.reportedQuietThreads` (20), and `memory.quietTotal?: number`. Both are absent when none is
  due. The report validator checks them. No route computes this and nothing is stored.
- **D8. What stands on the client.** `memoryQuietThreads(ref)` in `src/ts/process/chatStatus.svelte.ts` answers the
  open chat's list: the newest valid report's `quietThreads` (the boundary `memoryItemsUsed` uses), less every thread
  that has since ended, gone on hold, been removed, has `reminder: "never"`, or has a `reminder.from` naming the
  report's message or a later one in the held chat. To know that, when the list is not empty the client reads the
  chat's thread records once (the `/threads` rounds the package export reads) as the chat becomes the open chat, when
  the memory panel closes, and when the page returns after 60 seconds (the health read's triggers); never on a send.
  An edit this tab made applies to the list at once. The answer is empty for a chat whose memory is off or is not
  Structured Memory, and it is not rolled up to character or folder badges.

### The Threads tab

- **D9. Filter and order.** Above the list, a `SegmentedControl`: Unresolved, On hold, Ended, All, each with its
  count, and "Needs a look" with the count of quiet threads when there is one. Unresolved is chosen on mount. Rows
  are newest first; All orders unresolved, on hold, ended. A `TextInput` filters by title as it is typed, as Pages
  does. "Show more" applies to the filtered list.
- **D10. A row.** A state badge, the title, a "used in the last send" badge (`memoryItemsUsed(..., "thread")`), a
  "quiet for N turns" mark for a thread in `memoryQuietThreads`, and on an unresolved row the buttons Done and
  Cancel. The opened row keeps the `SelectInput` of all six states (`data-memory-thread-state`), the links (`who`,
  `openedBy`, `closedBy`), and the reminder controls: "Still going" and "Don't remind again" on an unresolved thread
  whose reminder is on, "Remind again" on one whose reminder is `never`. The edit contract is unchanged: one edit at
  a time against the tab's revision, applied to the tab's copy first, undone and reread on a refusal.
- **D11. The label and the target.** The panel's Threads label shows the unresolved count when it is not zero, from
  the contents the panel already holds. `MemoryPanelTarget` gains `{ tab: "threads"; view?: "quiet"; review?: true }`.

### The chip

- **D12. A chip beside the meter.** A new `src/lib/ChatScreens/MemoryThreadReminder.svelte`, drawn by
  `DefaultChatScreen` next to the health badge under the same conditions (so with the meter off too), when
  `memoryQuietThreads` is not empty. It shows the count. Pressing it opens a popover: portaled, placed above the chip
  from its bounding rectangle, placed again on resize and scroll, closed by an outside press or Escape (the rules of
  `ContextMeter`'s popover).
- **D13. The popover.** Opening reads the contents (titles, states, the revision). Each quiet thread has its title,
  state and quiet turns, and the buttons Done, Cancel, On hold, Still going, Don't remind again. Each press is one
  edit as in D10; a refusal shows the panel's refusal text and reads again. Below the list: "Ask for suggestions",
  which opens the panel at `{ tab: "threads", view: "quiet", review: true }`, and "Open memory panel", which opens it
  at `{ tab: "threads", view: "quiet" }`. When the report's total is larger than its list, a line says how many more
  are quiet.

### The review

- **D14. One call, nothing written.** A new command `{ type: "memoryThreadReview", threadIds }` with 1 to
  `STRUCTURED_MEMORY_LIMITS.promptThreads` ids. Its handler in a new
  `server/src/prompt/memory/structured/threadReview.ts` admits like `runMemoryTest` (Structured Memory on, no plugin
  memory model or request trigger, no queued or running memory task, no rebuild), drops ids that are unknown or not
  unresolved, and makes one request in mode `memory` through the detached memory host.
- **D15. The prompt.** A code-owned frame `assembleThreadReviewPrompt` in `prompts.ts` with the preset's bounded
  `instructions`, as the chapter call. It lists each thread as JSON (`id`, `title`, `state`, the titles of its `who`
  pages, the title of its opening event) and the newest `STRUCTURED_MEMORY_LIMITS.threadReviewEvents` (20) events
  that are not retracted as the chapter call's rows (story date, title, summary). It asks for
  `{ "reviews": [{ "threadId", "verdict": "done" | "cancelled" | "keep", "reason" }] }`, the reason in the language
  the chapter call writes in.
- **D16. The answer.** Parsed with `answerJson`. A review with an unknown or repeated `threadId` or an unknown
  verdict is dropped; `reason` is cut to `STRUCTURED_MEMORY_LIMITS.threadReviewReasonChars` (200). A thread the
  answer leaves out gets no review. The job's `done.result` is
  `StructuredMemoryThreadReviewResult { reviews: { threadId, verdict, reason }[] }`; an answer that is not an object
  with a `reviews` list fails the job.
- **D17. In the tab.** A "Review" button above the list, off while the panel is read-only or a review runs, sends the
  unresolved threads of the current filter, quiet ones first, 40 at most. It asks no confirmation: one call. The
  result stays in the tab: a row with a `done` or `cancelled` review shows the proposal and its reason with Accept and
  Dismiss, and "Accept all" sits above the list. Accept sends the ordinary state edit; accept all sends them one
  after another, each with the revision the last answered, and stops at the first refusal. A lost result shows the
  lost-result toast the test run uses. Proposals are dropped when the tab unmounts or the chat changes.

### Limitations

- A rebuild replaces the threads the writer opened, so their reminder answers go with them; a long chat can show many
  quiet threads after one (owner decision).
- A reply's report is fixed when it is sent. Until the next reply the chip counts turns as of that send, and a change
  made on another device shows after one of D8's reads.
- "Changed" means a state change. A thread the story keeps working on without a change of state becomes quiet; "Still
  going" answers it.
- An event recorded over several windows has one place, its newest source, so a thread it moved in an earlier window
  counts from the later one.
- A thread with no opening event in the chat and no `reminder.from` has no reminder: one kept by a rebuild from a
  package or a chat file whose events did not come with it.
- The report lists at most 20 quiet threads. The rest are only counted; a later send lists them once the listed ones
  are answered.
- The writer can move a thread that is on hold (D2).
- The review cannot be started through the remote host relay, which carries only sends and reloads.

### Owner decisions (2026-11-25)

- On hold is left out of the prompt (D1).
- The review runs only when a person presses its button, and a person decides on every proposal (D14, D17).
- In scope: the tab, the quiet mark and chip, the review button.
- The count starts at the thread's last state change and counts recorded turns; the default is 10 (D5, D6).
- The chip shows with the meter off (D12).
- A rebuild need not keep reminder answers.
- The buttons: Done, Cancel, On hold, Still going, Don't remind again (D13).
- The review starts on the press, with no confirmation (D17).
- The writer keeps seeing threads on hold and may move them (D2).

## Rules For Every Slice

- Read `STRUCTURE.md`, then the guide of each file the slice touches (`pnpm docs:owner <path>`), with
  `pnpm docs:read`.
- With `threadReminderTurns` at 0 and no thread on hold, a send's prompt and report are what they are today: the
  existing retrieve, card and step tests pass with no change to their expectations, except the one case slice 1
  names.
- Tests use fake timers and held promises; none waits in real time (V3). A new test is shown failing with its guarded
  line broken (V6). After adding a test file, run `pnpm check:tests` (V8).
- Each slice runs its focused tests
  (`pnpm --silent test:agent structuredMemory StructuredMemory memory/structured` plus the files its section names),
  `pnpm --silent check:changed`, and `pnpm --silent format:check`.
- User-visible strings go in `src/lang/en.ts` and `src/lang/ko.ts` (U2); colors use theme tokens (U1).
- Comments and test titles describe behavior, never this plan or its slices (T5).

## Slices

Order: 1 to 8, one after the other (1, 2, 3 and 4 edit `shared/structuredMemory.ts` or the language files; 5, 6 and 7
edit `ThreadsTab.svelte` or build on it).

### 1. On hold out of the prompt (_small_)

- `server/src/prompt/memory/structured/retrieve.ts` (`threadItems`), `lanes.ts` (the reason union),
  `shared/contextReport.ts` (`CONTEXT_MEMORY_EXCLUSIONS`), `src/lib/Others/StructuredMemory/MemoryManifest.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts` (`structuredMemory.meter.exclusions`, `structuredMemory.threads.states.paused`):
  D1, D3.
- Tests: `retrieve.test.ts` ("lists unfinished unassigned and on-stage threads while omitting ended or off-stage
  threads" now expects the `paused` thread among the excluded with `on-hold`, the one changed expectation; an on-hold
  thread is reported even with a zero lane target), `shared/contextReport.test.ts` (a report with the new reason is
  valid; the cap keeps its rank), `prompts.test.ts` (a `paused` thread is in the writer's list),
  `src/lib/ChatScreens/ContextMeter.svelte.test.ts` (the manifest shows the reason's text).

### 2. The reminder field and its edit (_small_)

- `shared/structuredMemory.ts` (`MemoryThread`, the thread variant of `StructuredMemoryEdit`),
  `server/src/prompt/memory/structured/edits.ts` (`parseMemoryEdit`, `applyThreadEdit`), `restore.ts` (`isThread`),
  `src/ts/process/structuredMemory.svelte.ts` (nothing but the type flows through `editStructuredMemory`): D4.
- Tests: `edits.test.ts` (each of `never`, `on`, `{ from }`; `{ from }` over a stored `never` changes nothing;
  a state change with `{ from }` writes both; an edit with neither field is malformed; an invalid `from` is
  malformed; reopening an ended thread still clears `closedBy`), `server/src/tests/structuredMemoryRoutes.test.ts`
  (a reminder edit persists and answers the next revision; the field survives a retraction that replays the thread's
  state), `restore.test.ts` (a valid reminder passes, a malformed one fails the thread),
  `importPackage.test.ts` and `src/ts/process/structuredMemory.test.ts` (the field round-trips through a package),
  `inherit.test.ts`, `reconcile.test.ts`, `pages.test.ts` (one case each: the field is carried).

### 3. The setting (_small_)

- `shared/structuredMemory.ts` (`StructuredMemorySettings`, `normalizeStructuredMemorySettings`),
  `src/lib/Setting/Pages/MemorySettings.svelte`, `src/lang/en.ts`, `src/lang/ko.ts`
  (`structuredMemory.settings`): D6.
- Tests: `MemorySettings.structuredMemory.test.ts` (the control is in the editable list and writes the selected
  preset), `server/src/tests/normalizeCollections.test.ts` (default 10; 0 kept; a negative, fractional or oversized
  value falls back), `MemorySettings.hypaV3Export.test.ts` (round trip), and
  `src/ts/storage/tests/fixtures/boot/boot-snapshot.json` (the new default).

### 4. Quiet threads in the report (_hard_)

Depends on 2 and 3.

- A new `server/src/prompt/memory/structured/quietThreads.ts`, `step.ts` (`selectMemory` and `sendManifest`),
  `server/src/prompt/assemble.ts` (where the manifest becomes the report), `shared/contextReport.ts` (the two fields
  and their validation), `shared/structuredMemory.ts` (`reportedQuietThreads`): D5, D7.
- Tests: a new `quietThreads.test.ts` (the anchor is the latest of the opening event, a moving event and
  `reminder.from`; a retracted event gives no anchor; unrecorded turns, the greeting, a blank reply and a user message
  do not count; exactly `threadReminderTurns` quiet turns is due and one fewer is not; 0 lists nothing; `never`, on
  hold and ended threads are not listed; a thread with no position is not listed; a `from` naming a message that is
  not in the chat falls back to the events; the list is ordered and cut at 20 with the full total),
  `server/src/tests/assemble.test.ts` (the report carries the list for a send and for a preview; absent when none
  is due), `shared/contextReport.test.ts` (valid and invalid shapes; a report without the fields is valid).

### 5. The Threads tab (_hard_)

Depends on 1, 2 and 4.

- `src/ts/process/chatStatus.svelte.ts` (`memoryQuietThreads` and its reads),
  `src/ts/process/structuredMemory.svelte.ts` (`MemoryPanelTarget`),
  `src/lib/Others/StructuredMemory/ThreadsTab.svelte`, `StructuredMemoryPanel.svelte` (the label count, the target),
  `src/lang/en.ts`, `src/lang/ko.ts` (`structuredMemory.threads`): D8 to D11.
- Tests: `src/ts/process/chatStatus.test.ts` (the list follows the newest valid report; each of ended, on hold,
  removed, `never` and a later `from` drops a thread; an earlier `from` does not; the thread records are read on the
  three triggers and not on a send, and not at all with an empty list; an own edit applies without a read),
  `StructuredMemoryPanel.test.ts` (the filter's counts and default; newest first; the title filter; the used badge
  and the quiet mark; Done and Cancel send the state with `{ from }`; the three reminder controls; the label count;
  a `threads` target with `view: "quiet"` opens that filter; the existing refusal and recovery case, with the row
  opened first; `chooseTab` matches a label that carries a count).

### 6. The chip and its popover (_hard_)

Depends on 5.

- A new `src/lib/ChatScreens/MemoryThreadReminder.svelte`, `src/lib/ChatScreens/DefaultChatScreen.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts`: D12, D13.
- Tests: a new `MemoryThreadReminder.svelte.test.ts` (no chip with an empty list; the count; the popover lists
  titles after the contents read; each of the five buttons sends its edit and removes the row; a refusal shows its
  text and reads again; Escape and an outside press close it; the "more in the panel" line; both bottom buttons
  queue their target and open the panel), `DefaultChatScreen.drafts.test.ts` (the chip shows with
  `settings.ui.contextMeter` off and not with memory off).

### 7. The review (_hard_)

Depends on 5 and 6.

- `shared/jobs.ts` (`GenerationCommand`), `shared/structuredMemory.ts` (the result type and the two limits),
  `server/src/routes/generations.ts` (`parseCommand`), `server/src/jobs/commandRunner.ts`, a new
  `server/src/prompt/memory/structured/threadReview.ts`, `prompts.ts` (`assembleThreadReviewPrompt`),
  `src/ts/process/serverCommands.ts` (the job label), `src/ts/process/structuredMemory.svelte.ts`
  (`memoryThreadReviewView`), `src/lib/Others/StructuredMemory/memoryRecordPress.ts` (`pressMemoryThreadReview`),
  `ThreadsTab.svelte`, the language files: D14 to D17.
- Tests: a new `threadReview.test.ts` on the pattern of `chapters.test.ts` (the prompt holds the listed threads and
  the newest 20 events and no retracted one; unknown, on-hold and ended ids are dropped; an unknown or repeated
  `threadId` and an unknown verdict are dropped; a long reason is cut; a non-object answer fails; nothing is written
  to the store), `server/src/tests/generations.test.ts` (the command's shape: no ids, more than 40, and an id that
  is not a resource id are refused), `server/src/tests/memoryJobs.test.ts` (the command's result arrives in `done.result`; refused during
  a rebuild and while a memory task is queued; the chat and its records are unchanged), `prompts.test.ts` (the frame),
  `StructuredMemoryPanel.test.ts` (the button sends the current filter's ids, quiet first, 40 at most; it is off
  while read-only and while running; proposals show with their reasons; Accept sends the edit and clears the
  proposal; Dismiss clears it; accept all stops at a refusal; a `review: true` target starts one; a lost result
  toasts).

### 8. Close-out (_small_)

Depends on 1 to 7.

- Run the whole suite once on the integrated tree (V1), with the type check, `pnpm check:tests` and the format check.
- Guides: [read](../structure/structured-memory/read.md) (Files, the read path's report fields, the panel and
  Threads sections, a section for the chip, the Limitations above, Tests), [records](../structure/structured-memory/records.md)
  (the thread shape and the edit route), [writer](../structure/structured-memory/writer.md) (the writer still lists
  threads on hold), [rebuild](../structure/structured-memory/rebuild.md) (reminder answers do not survive), the
  command list wherever `memoryChapters` and `memoryTest` are described; then `pnpm check:docs`. `read.md` is 198
  bytes under its byte budget at `118d6c762`: the tab, the chip and the review go in a new guide
  `docs/structure/structured-memory/threads.md`, routed from the folder README's Guides table, and `read.md` keeps
  one pointer line.
- Move the Manual Checks below to [manual checks](../backlog/manual-checks.md), and the items of Outside this plan
  that are still wanted to [deferred work](../backlog/deferred-work.md).

## Outside this plan

- A writer rule to cancel a thread that became moot, rotating old threads into the writer's 40, and putting quiet
  threads on hold automatically.
- Editing a thread's title, deleting, adding and merging threads.
- Keeping a person's state changes and reminder answers across a rebuild.
- An edit route that takes several edits in one request.
- A cost preview for the review, and starting it through the remote host relay.
- Quiet threads on the sidebar's character and folder badges.

## Manual Checks

- On a phone-width screen the tab's filter, a row's buttons and the opened row fit without horizontal scrolling.
- The chip's popover stays on screen above the composer on a phone, with the keyboard open and after rotating.
- In a long existing chat, the first reply after the update lists quiet threads and the chip's count matches the
  tab's "Needs a look" filter.
- With a real memory model, the review's proposals are sensible for a chat whose threads are known to be finished,
  and the reasons are in the chat's recording language.
- A thread put on hold is absent from the next send's prompt (Preview) and listed as left out for being on hold.
