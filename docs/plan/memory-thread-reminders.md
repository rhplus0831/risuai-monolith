# Memory Thread Reminders Plan

Status: third draft, 2026-11-25. Audited at `6579f0990` and revised twice
([report](../reports/audits/plan-runner/memory-thread-reminders-2026-11-25.md)). No P1 is open. Narrowed by the
audit, for the owner to confirm: the count starts where the writer last named a thread, not at its last change of
state (A3); the chip and the filter count the 20 threads a report names (A7); "accept all" is gone (A9). Limitations
added: an answer followed by a reroll of the same reply (A20), an answer given while the newest reply is disabled
(A21), a streaming continue that stores no report today (A24), an earlier build's tab, the 32-exclusion cap. The
corrections to A23 and A25 follow the auditor's wording and were not read again. Holds the owner's answers of the
same day (Owner decisions). Landed: 2 (`3a404997e`), 1 (`04aa5732c`), 3 (`98d030f90`), 4 (`b1d3f9caf`), 5 (`36d901787`), 6 (`6e967d172`), 7 (`e01fde29f`), 8 (`963362bd8`).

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
- An unresolved thread that the writer has not named and a person has not answered for a set number of recorded
  turns (10 by default) is marked, and a chip beside the context meter counts such threads for the open chat. From
  the chip a person closes a thread, puts it on hold, answers "still going", or turns its reminder off.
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
- **A send already holds what the count needs** (read). `readMemoryRecords` (`step.ts`) reads every readable event,
  retracted ones included, and every thread that has not ended once per send, and `readEntries` gives the eligible
  history with each entry's role, text, message id and greeting mark. `prepareRetrieval` places an event at its
  newest cited entry, but only the events it keeps (not retracted, stale, suppressed or unplaced), and its position
  map is local to it. The send passes `writerState` the recorded message ids (`recordedMessages` in `window.ts`: the
  sources of readable events of any status). The health route reads no message and is not called on a send (traced).
- **The report reaches the screen without a fetch** (traced). The meter reads the newest valid
  `generationInfo.context` report of the open chat. `newestMemoryReport`, a private function of
  `chatStatus.svelte.ts`, makes the same scan for the health states, and `memoryItemsUsed` makes it for the "used in
  the last send" badges; that one already returns thread ids for the kind `thread`, though no tab asks for them.
  `DefaultChatScreen` draws the health badge beside the meter's chip whether or not `settings.ui.contextMeter` is on,
  but only while one of the seven health states holds.
- **A reroll in place keeps its reply's message id** (read). While the send assembles, prompt readers get a history
  without that reply (`rerollHistoryMessageId` in `runner.ts`, `scopeHistoryMessages` in `jobScope.ts`), and the new
  report takes the old one's place in the same message. A reroll of a turn with several replies removes them and
  sends again, under a new id. Switching to a saved candidate sends nothing and restores that candidate's metadata,
  which holds no report (`shared/rerollCandidates.ts`), so the newest valid report is then an earlier message's. A
  continue keeps the id of the message it extends.
- **Every thread record can be read in one walk** (read). `GET .../threads` answers the threads whole, in rounds, with
  the memory revision an edit names; `readThreads` (`structuredMemory.svelte.ts`) walks it and is not exported.
- **Model calls a person starts** (traced). `memoryChapters`, `memoryRecord` and `memoryTest` are command jobs
  (`GenerationCommand` in `shared/jobs.ts`, `parseCommand` in `server/src/routes/generations.ts`,
  `server/src/jobs/commandRunner.ts`). `memoryTest` is the one that returns a parsed answer in
  `done.result` and writes no record; `memoryChapters` uses a code-owned prompt frame with the preset's bounded
  `instructions` and parses with `answerJson`. A single call is not confirmed first: record now asks only from two
  calls up or when the cost is unknown.
- **Lifecycle** (traced). Reconciliation, re-recording, a page merge, a branch copy, a chat file and a package all
  spread or pass a thread's unknown fields through; `restore.ts`'s `isThread` checks the known fields. A rebuild
  replaces every thread that has `openedBy` and keeps the others whole (`retainedThreads`, read); a fresh rebuild
  removes all; a backfill touches none.
- **Settings** (traced). A count such as `eventsPerGroup` is a field of `StructuredMemorySettings`, defaulted and
  bounded in `normalizeStructuredMemorySettings`, edited in `MemorySettings.svelte`, and listed in
  `MemorySettings.structuredMemory.test.ts`. The server reads a chat's preset with `readWriterSettings`.

## Decisions

### On hold

- **D1. On hold stays out of the chat prompt.** `threadItems` tests for `paused` before its lane-target and stage
  tests, leaves the thread out of the threads lane and reports it as excluded with the new reason `on-hold`, so also
  with a lane target of zero. The reason is added to the union in `lanes.ts` and to `CONTEXT_MEMORY_EXCLUSIONS`
  (`shared/contextReport.ts`) after `never`. `MemoryManifest` shows it with a new string. `memoryThreadEnded` and
  everything built on it (replay, edit rules, the records read) are unchanged.
- **D2. The writer still sees it.** `promptThreads` keeps listing `paused` threads, so the writer can close one the
  story settles, pick one up again, and not open a duplicate. No writer prompt text changes.
- **D3. The state's name.** The label of `paused` becomes "On hold" (`보류`). `MemoryEventFacts.svelte`, which
  Timeline and Log share, prints the state an event moved a thread to through the same label map, where it prints the
  stored code today; a code the map lacks is printed as stored.

### The reminder

- **D4. One field a person sets.** `MemoryThread` gains `reminder?: "never" | { from: string }`. `never` turns the
  thread's reminder off; `from` is a message id, where the count starts again. The thread edit becomes
  `{ kind: "thread", threadId, state?, reminder? }` with at least one of the two, where the edit's `reminder` is
  `"never"`, `"on"` or `{ from }`. `applyThreadEdit` stores `never`; removes the field for `on`; stores `{ from }`
  unless the stored value is `never`, which stays. An edit that changes nothing writes nothing and answers the
  current revision, as a same-state edit does today. The client names `from`: the newest message of the held chat's
  eligible history (`eligibleHistory` in `shared/eligibleHistory.ts`, the messages a send reads), so a disabled
  message at the end, such as a branch's comment, is never named. It sends `{ from }` with every state change and
  alone for "Still going". With no such message it sends the state alone and does not offer "Still going". `from`
  must be a valid resource id; whether the message exists is not checked. `isThread` (`restore.ts`) gains the
  optional check. No column is added.
- **D5. When a reminder is due.** For an unresolved thread whose `reminder` is not `never`:
  - its **anchor** is the latest entry position among the newest source of each event that is not retracted and
    either opened it (`openedBy`) or names it in `openThreads.close` or `transitions`, and the entry `reminder.from`
    names. Stale and suppressed events count. The function places events itself, from their `sources` and greeting
    citation over the send's entries, because `prepareRetrieval`'s list leaves those events out. An event body
    without a well-formed `openThreads` names nothing. An event or message that is not among the entries gives no
    position, and a thread with no position has no reminder.
  - its **quiet turns** are the entries after the anchor that `rawWindow` counts as a turn (a character's entry with
    text that is not the greeting) and whose message id is in the recorded set the send passes to `writerState`.
    Turns the writer has not recorded do not count.
  - the reminder is due when the quiet turns reach the chat preset's `threadReminderTurns`.

  So the count starts where the writer last named the thread or a person last edited it. The writer naming a thread
  with the state it already has starts the count again.

- **D6. The setting.** `StructuredMemorySettings.threadReminderTurns`: an integer from 0 to 200, default 10; 0 turns
  reminders off. It sits with the display settings in `MemorySettings.svelte`, and like `eventsPerGroup` it is left
  out of the writer's settings fingerprint (`structuredMemoryFingerprint` in `server/src/jobs/jobScope.ts`), so
  changing it does not make a queued recording stale.
- **D7. Computed by the send.** A new `server/src/prompt/memory/structured/quietThreads.ts` holds the pure function
  of D5. The send computes it from the records and entries of the selection the prompt is finally built from (after
  a gap recording, if one ran) and puts it in the manifest, which `memoryManifestFields` copies into the report:
  `memory.quietThreads?: { id, turns }[]`, most quiet turns first, at most
  `STRUCTURED_MEMORY_LIMITS.reportedQuietThreads` (20), and `memory.quietTotal?: number`. Both are absent when none
  is due. The report validator accepts a list of at most 20 entries with distinct valid resource ids and whole turn
  counts of 1 or more, and a whole total not below the list's length. No route computes this, and no memory record,
  column or separate write is added: the two fields are stored with the reply's report like the rest of the manifest
  (about 1.2 KB with 20 entries).
- **D8. What stands on the client.** `memoryQuietThreads(ref)` in `src/ts/process/chatStatus.svelte.ts` answers the
  open chat's standing list.
  - Its base is the newest valid report's `quietThreads`, so a reply that carries a list shows at once, with no read.
    `newestMemoryReport` is changed to answer the memory report with the id of the message that carries it.
  - What the tab learns about the chat's threads is kept until a report arrives in a later message of the chat. A
    reroll or a continue puts another report in the same message, and a switch to a saved candidate moves the base
    to an earlier message: both keep it, since an answer that held for a later message holds for an earlier one.
  - A thread this tab edited leaves the list by the edit's answer, which is the whole record.
  - Once a read of the chat's thread records has succeeded, every listed thread that is gone, ended, on hold, has
    `reminder: "never"`, or has a `reminder.from` at or after the base's message in the held chat leaves the list. The
    read is `readThreads`, exported from `structuredMemory.svelte.ts` and answering the records with the revision they
    were read at: one walk of one or more requests at one memory revision. It runs only for a base that is not empty: as
    the chat becomes the open chat with its messages loaded, when the memory panel closes, on the health read's
    page-return trigger, and as the chip's popover opens (D13); never on a send.
  - A failed or refused read changes nothing. An answer is applied only when the chat is still the one it was started
    for and no report has arrived in a later message since, and it does not bring back a thread this tab edited after
    the read started.
  - The list is empty for a chat whose memory is off or is not Structured Memory, and when the chat preset's
    `threadReminderTurns` is 0. It is not rolled up to character or folder badges.

### The Threads tab

- **D9. Filter and order.** Above the list, a `SegmentedControl` in a horizontal scroller, as the panel's tab control
  is: Unresolved, On hold, Ended, All, each with its count, and "Needs a look" with the size of the standing list
  when it is not empty. Unresolved is chosen on mount, and again when "Needs a look" goes away while chosen. Rows are
  newest first (storage order reversed); All orders unresolved, on hold, ended. A `TextInput` filters by title as it
  is typed, as Pages does. "Show more" applies to the filtered list.
- **D10. A row.** A state badge, the title, a "used in the last send" badge (`memoryItemsUsed(..., "thread")`), a
  "quiet for N turns" mark for a thread in `memoryQuietThreads`, and on an unresolved row the buttons Done and
  Cancel. The opened row keeps the `SelectInput` of all six states (`data-memory-thread-state`), the links (`who`,
  `openedBy`, `closedBy`), and the reminder controls: "Still going" (when there is a message to name, D4) and "Don't
  remind again" on an unresolved thread whose reminder is on, "Remind again" on one whose reminder is `never`. The
  edit contract is unchanged: one edit at a time against the tab's revision, applied to the tab's copy first, undone
  and reread on a refusal. Only an edit that names a state changes the state in the copy, and on success the tab
  takes the answer's record and revision.
- **D11. The label and the target.** The panel's Threads label shows the unresolved count when it is not zero. The panel
  keeps the count from its contents read (`keepContents`), and the Threads tab reports each contents read it accepts and
  each edit's result through `onContents`, so the count follows the tab. `MemoryPanelTarget` gains
  `{ tab: "threads"; view?: "quiet"; review?: true }`; `PagesTab.svelte` narrows its focus to the `pages` variant before
  it reads `id`, as Timeline does for its own. The Threads tab applies `view` once its contents have arrived and acts on
  `review` once, sending the quiet threads only, and nothing when none is left.

### The chip

- **D12. A chip beside the meter.** A new `src/lib/ChatScreens/MemoryThreadReminder.svelte`, drawn by
  `DefaultChatScreen` in the health badge's row under a condition of its own: a displayed chat whose
  `memoryQuietThreads` is not empty or whose popover is open, since the read that opens it can empty the list. It
  depends neither on a health state (a healthy chat has no badge) nor on `settings.ui.contextMeter`. It shows the size
  of the standing list. Pressing it opens a popover rendered through `Portal.svelte` and placed by the rules of
  `ContextMeter`'s popover, whose code stays in that component: above the chip, else below, inside the viewport, placed
  again on resize, scroll and composer growth, closed by an outside press or Escape.
- **D13. The popover.** Opening runs D8's read and takes its records (titles, states) and its revision; it reads no
  contents. It lists the threads the standing list holds after that read, with each one's title, state and quiet turns,
  so a thread a recording ended or another tab answered since the reply is not offered. With none left it says so, and
  the chip goes when the popover closes; a failed read shows the panel's failure text in place of the rows. Each row has
  the buttons Done, Cancel, On hold, Still going, Don't remind again. Each press is one edit as in D10, against the
  read's revision and then each answer's; a refusal shows the panel's refusal text and runs the read again. Below the
  list: "Ask for suggestions", off while no row is left, which opens the panel at
  `{ tab: "threads", view: "quiet", review: true }`, and "Open memory panel", which opens it at
  `{ tab: "threads", view: "quiet" }`; both queue the target with `requestMemoryPanelTarget` before they open the panel,
  as `MemoryReceiptLine.svelte` does. When the report's `quietTotal` is larger than its list, a line says how many
  additional threads were quiet at the last reply; later replies list them as places open.

### The review

- **D14. One review, nothing written.** A new command `{ type: "memoryThreadReview", threadIds }` with 1 to
  `STRUCTURED_MEMORY_LIMITS.promptThreads` ids. Its handler in a new
  `server/src/prompt/memory/structured/threadReview.ts` admits as `runMemoryTest` does (`admitRecord`, then no plugin
  memory model or request trigger and no queued or running memory task; the job service already refuses a command
  during a rebuild and while the chat has a job) and drops ids that are unknown or not unresolved. With none left it
  answers an empty result and sends nothing. Otherwise it sends one review prompt in mode `memory` through the
  detached memory host, under the ordinary request retry policy and with the usual request history row. It writes no
  chat and no memory record.
- **D15. The prompt.** A code-owned frame `assembleThreadReviewPrompt` in `prompts.ts` with the preset's bounded
  `instructions`, as the chapter call. It lists each thread as JSON (`id`, `title`, `state`, the titles of its `who`
  pages, the title of its opening event) and the last `STRUCTURED_MEMORY_LIMITS.threadReviewEvents` (20) events of
  the order the chapter call reads (`chapters.ts`: by each event's earliest surviving source, with retracted events
  and events that have no surviving source left out), in the chapter call's row form (story date, title, summary).
  Restored records can exceed the writer's limits, so titles and summaries are cut to `threadTitleChars`,
  `labelChars`, `eventTitleChars` and `eventSummaryChars`, and a thread lists at most `pageRefsPerItem` people. It
  asks for `{ "reviews": [{ "threadId", "verdict": "done" | "cancelled" | "keep", "reason" }] }`, the reason in the
  language `writerLanguage` (`writer.ts`) resolves for the chat, which the prompt names.
- **D16. The answer.** The object `answerJson` (`analysis.ts`) extracts must hold a `reviews` list, or the job fails.
  A review is kept when its `threadId` is one of the ids sent and not seen before in the list, its verdict is one of
  the three, and its reason is a string, which is cut to `STRUCTURED_MEMORY_LIMITS.threadReviewReasonChars` (200). A
  thread the answer leaves out gets no review. The job's `done.result` is
  `StructuredMemoryThreadReviewResult { reviews: { threadId, verdict, reason }[] }`, at most one review per id sent.
- **D17. In the tab.** A "Review" button above the list, off while the panel is read-only or a review runs, sends the
  unresolved threads of the current filter, quiet ones first, 40 at most. It asks no confirmation: one review. The
  result stays in the tab: a row with a `done` or `cancelled` review shows the proposal and its reason with Accept
  and Dismiss. Accept sends the ordinary state edit. There is no "accept all". A proposal is dropped when its thread
  is edited, is gone, or is no longer unresolved in the tab's copy, and all are dropped when the tab unmounts or the
  chat changes. The press follows the branches of `pressMemoryChapters` with strings of its own: a lost job, a
  `done` whose result is missing or malformed (`memoryThreadReviewView`), and a chat busy with another job each say
  so. While the review runs the chat takes no send and the panel is read-only; both end with the job.

### Limitations

- A rebuild replaces the threads the writer opened, so their reminder answers go with them; a long chat can show many
  quiet threads after one (owner decision).
- A reply's report is fixed when it is sent. Until the next reply the chip counts turns as of that send, and a change
  made on another device shows after one of D8's reads.
- The count starts where the writer last named the thread, whatever state it named. A thread the story keeps working
  on without the writer naming it becomes quiet; "Still going" answers it.
- A re-recorded event keeps only the ended moves of the event it replaces. A thread the replaced event moved to a
  state that is not ended counts from an earlier event and can be reminded sooner.
- A person's edit made before this change left no trace, and one made in a chat with no message to name starts no
  count.
- An event recorded over several windows has one place, its newest source, so a thread it moved in an earlier window
  counts from the later one.
- A thread none of whose events has a source among the send's entries, and whose `reminder.from` is not among them
  either, has no reminder: one restored without its events, or one whose messages were all cut off or removed.
- The message a `reminder.from` names can go: deleted, or lost by a branch or copy that could not keep its message
  ids. The count then falls back to the events, so the thread can be reminded again at the next reply.
- A reroll in place hides the reply it replaces from the send, so a "Still going" answer that named that reply is
  not seen and the reroll's report lists the thread again. D8 keeps it out of the list, in the tab that answered and
  after a read in any other; the next reply counts from the answer again. After a reroll that removes the reply, the
  answer names a message that is gone, as in the line above.
- With the newest reply disabled, "Still going" names the message before it, which is before the report's message.
  The tab that answered keeps the thread out, and a reload shows it again until the next reply.
- A streaming continue of a message that has no generation info stores no report today (`writeReplyGenerationInfo` in
  `runner.ts`), so the list stays as of the reply before it.
- The report lists at most 20 quiet threads. The rest are only counted; later replies list them as the listed ones are
  answered.
- The report keeps 32 exclusions, so with many candidates left out a thread on hold can be counted without being
  listed.
- A tab of an earlier build kept open across the update drops a whole report that lists an `on-hold` exclusion and
  shows the report before it; a reload fixes it.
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

Narrowed by the audit and open to the owner: the count starts where the writer last named the thread, not at its last
change of state (D5); the chip counts the threads a report names, 20 at most (D7, D12); "accept all" is gone (D17).

## Rules For Every Slice

- Read `STRUCTURE.md`, then the guide of each file the slice touches (`pnpm docs:owner <path>`), with
  `pnpm docs:read`.
- With `threadReminderTurns` at 0 and no thread on hold, a send's prompt and report are what they are today: the
  existing retrieve, card, window and assemble tests pass with no change to their expectations, except the two cases
  slice 1 names.
- Tests use fake timers and held promises; none waits in real time (V3). A new test is shown failing with its guarded
  line broken (V6). After adding a test file, run `pnpm check:tests` (V8).
- Each slice runs its focused tests (`pnpm --silent test:agent structuredMemory StructuredMemory memory/structured` plus
  the files its section names), `pnpm --silent check:changed`, and `pnpm --silent format:check`.
- User-visible strings go in `src/lang/en.ts` and `src/lang/ko.ts` (U2); colors use theme tokens (U1).
- Comments and test titles describe behavior, never this plan or its slices (T5).

## Slices

Order: 2, 1, then 3 to 8, one after the other (1, 2, 3 and 4 edit `shared/structuredMemory.ts` or the language files; 5, 6 and 7
edit `ThreadsTab.svelte` or build on it).

### 1. On hold out of the prompt (_small_)

Depends on 2 (it changes one assertion in a test file slice 2 also edits).

- `server/src/prompt/memory/structured/retrieve.ts` (`threadItems`), `lanes.ts` (the reason union),
  `shared/contextReport.ts` (`CONTEXT_MEMORY_EXCLUSIONS`), `src/lib/Others/StructuredMemory/MemoryManifest.svelte`,
  `MemoryEventFacts.svelte`, `src/lang/en.ts`, `src/lang/ko.ts` (`structuredMemory.meter.exclusions`,
  `structuredMemory.threads.states.paused`): D1, D3.
- Tests: `retrieve.test.ts` ("lists unfinished unassigned and on-stage threads while omitting ended or off-stage
  threads" now expects the `paused` thread among the excluded with `on-hold`, the one changed expectation; an on-hold
  thread is reported with `on-hold` at a zero lane target and when its people are off stage),
  `shared/contextReport.test.ts` (a report with the new reason is valid; the cap keeps its rank), `prompts.test.ts`
  (a `paused` thread is in the writer's list), `src/lib/ChatScreens/ContextMeter.svelte.test.ts` (the manifest shows
  the reason's text), `StructuredMemoryPanel.test.ts` (Timeline shows the label for a move to `paused` and the
  stored code for an unknown one), `server/src/tests/structuredMemoryRoutes.test.ts` ("preserves user-edited
  cancelled and paused thread states when their supporting events are retracted" now expects no thread id in the
  retrieval lane, since the retained thread is `paused`; its two `readThread` assertions stay).

### 2. The reminder field and its edit (_small_)

- `shared/structuredMemory.ts` (`MemoryThread`, the thread variant of `StructuredMemoryEdit`),
  `server/src/prompt/memory/structured/edits.ts` (`parseMemoryEdit`, `applyThreadEdit`), `restore.ts` (`isThread`,
  whose `FieldChecks` needs a check for the new key that accepts its absence),
  `src/ts/process/structuredMemory.svelte.ts` (nothing but the type flows through `editStructuredMemory`),
  `ThreadsTab.svelte` (`setState` compiles against a `state` that may be absent; no behavior change yet): D4.
- Tests: `edits.test.ts` (each of `never`, `on`, `{ from }`; `{ from }` over a stored `never` changes nothing;
  a state change with `{ from }` writes both; an edit with neither field is malformed; an invalid `from` is
  malformed; reopening an ended thread still clears `closedBy`), `server/src/tests/structuredMemoryRoutes.test.ts`
  (a reminder edit persists and answers the next revision; an edit that changes nothing answers the current one; the
  field survives a retraction that replays the thread's state), `restore.test.ts` (a valid reminder passes, a
  malformed one fails the thread, a thread without one passes), `importPackage.test.ts` and
  `src/ts/process/structuredMemory.test.ts` (the field round-trips through a package), `inherit.test.ts`,
  `reconcile.test.ts`, `pages.test.ts` (one case each: the field is carried).

### 3. The setting (_small_)

- `shared/structuredMemory.ts` (`StructuredMemorySettings`, `normalizeStructuredMemorySettings`),
  `server/src/jobs/jobScope.ts` (`structuredMemoryFingerprint`), `src/lib/Setting/Pages/MemorySettings.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts` (`structuredMemory.settings`): D6.
- Tests: `MemorySettings.structuredMemory.test.ts` (the control is in the editable list and writes the selected
  preset), `server/src/tests/normalizeCollections.test.ts` (default 10; 0 kept; a negative, fractional or oversized
  value falls back), `server/src/tests/memoryTaskHost.test.ts` (the field joins `changesOutsideRecording`: changing
  it leaves a queued recording current), `MemorySettings.hypaV3Export.test.ts` (round trip), and
  `src/ts/storage/tests/fixtures/boot/boot-snapshot.json` (the new default).

### 4. Quiet threads in the report (_hard_)

Depends on 2 and 3.

- A new `server/src/prompt/memory/structured/quietThreads.ts`, `step.ts` (`selectMemory`, `sendManifest`),
  `server/src/prompt/assemble.ts` (`memoryManifestFields`; the list is taken from the final selection),
  `shared/contextReport.ts` (the two fields and their validation), `shared/structuredMemory.ts`
  (`reportedQuietThreads`): D5, D7. The send already holds the chat's resolved preset; no extra read is needed for
  `threadReminderTurns`.
- Tests: a new `quietThreads.test.ts` (the anchor is the latest of the opening event, a moving event and
  `reminder.from`; a retracted event gives no anchor and a stale or suppressed one does; an event whose `openThreads` is
  missing or malformed names no thread through it, without a throw, and still anchors a thread it opened; the writer
  naming a thread with its current state starts the count again; unrecorded turns, the greeting, a blank reply and a
  user message do not count; exactly `threadReminderTurns` quiet turns is due and one fewer is not; 0 lists nothing;
  `never`, on hold and ended threads are not listed; a thread with no position is not listed; a `from` naming a message
  that is not among the entries falls back to the events; the list is ordered and cut at 20 with the full total),
  `server/src/tests/assemble.test.ts` (the report carries the list for a send and for a preview; absent when none is
  due; after a gap recording the list is the final selection's), `shared/contextReport.test.ts` (a report without the
  fields is valid; 21 entries, a repeated id, an invalid id, a fractional or zero turn count and a total below the
  list's length are each invalid).

### 5. The Threads tab (_hard_)

Depends on 1, 2 and 4.

- `src/ts/process/chatStatus.svelte.ts` (`memoryQuietThreads` and its reads, `newestMemoryReport` with the message id),
  `src/ts/process/structuredMemory.svelte.ts` (`MemoryPanelTarget`, `readThreads` exported with its revision; its two
  callers, the chat file and the package export, take the records from the new answer),
  `src/lib/Others/StructuredMemory/ThreadsTab.svelte`, `PagesTab.svelte` (the focus narrowed to `pages`),
  `StructuredMemoryPanel.svelte` (the label count kept in `keepContents`, the target), `src/lang/en.ts`,
  `src/lang/ko.ts` (`structuredMemory.threads`): D8 to D11. `chatStatus.svelte.ts` already imports
  `structuredMemory.svelte.ts`; nothing is imported the other way.
- Tests: `src/ts/process/chatStatus.test.ts` (a reply whose report carries a list shows it with no read; each of ended,
  on hold, removed, `never` and a later `from` drops a thread after a read, and an earlier `from` does not; the thread
  records are read on the three triggers and not on a send, and not at all with an empty base; a failed read changes
  nothing; an own edit applies without a read, and a read that started before it does not bring the thread back; an
  answer for another chat, or one that arrives after a reply in another message brought a report, is dropped; a reroll's
  report in the same message, and a switch to a saved candidate that moves the base to an earlier message, keep an
  edited thread out and keep a read's subtraction, and a reply in a later message keeps neither; a preset with 0 turns
  empties the list), `StructuredMemoryPanel.test.ts` (the filter's counts and default; "Needs a look" appears with a
  standing list and the filter returns to Unresolved when it goes; newest first; the title filter; the used badge and
  the quiet mark; Done and Cancel send the state with `{ from }` naming the newest eligible message, and with a disabled
  message last it is not the one named; the three reminder controls, and no "Still going" in a chat with no message; the
  label count, and that it follows an edit made in the tab; a `threads` target with `view: "quiet"` opens that filter
  once the contents arrive; a `pages` target still opens its page).
- The existing panel tests: the fixture's only thread is `done`, which the default filter hides, so the refresh,
  link and refusal cases choose All or get an unresolved thread; the refusal case reads the select right after the
  optimistic change, so it runs under All; `chooseTab` finds the panel's tab switcher by its group instead of by
  exact text over every segmented control, and the two assertions on the full tab-label order allow the count. The
  Pages assertion on the order of a page's related threads is about another list and stays.

### 6. The chip and its popover (_hard_)

Depends on 5.

- A new `src/lib/ChatScreens/MemoryThreadReminder.svelte`, `src/lib/ChatScreens/DefaultChatScreen.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts`: D12, D13.
- Tests: a new `MemoryThreadReminder.svelte.test.ts` (no chip with an empty list; the count; opening runs the thread
  read and asks for no contents, and lists titles from it; a thread the read finds ended is not listed and leaves the
  count; with none left the popover says so and the chip goes when it closes; a failed read shows its text; each of the
  five buttons sends its edit and removes the row; a refusal shows its text and reads again; Escape and an outside press
  close it; with a total of 21 the list has 20 rows and the line says one more, and after all 20 are answered the
  popover says none is left, "Ask for suggestions" is off, and the chip goes when the popover closes; both bottom
  buttons queue their target before the panel opens), `DefaultChatScreen.drafts.test.ts` (in a chat with no health state
  the chip shows with `settings.ui.contextMeter` off, and not with memory off).

### 7. The review (_hard_)

Depends on 5 and 6.

- `shared/jobs.ts` (`GenerationCommand`), `shared/structuredMemory.ts` (the result type and the two limits),
  `server/src/routes/generations.ts` (`parseCommand`), `server/src/jobs/commandRunner.ts` (the dispatch, before its
  fallback), a new `server/src/prompt/memory/structured/threadReview.ts`, `prompts.ts`
  (`assembleThreadReviewPrompt`), `src/ts/process/serverCommands.ts` (`ServerJobLabel`, `commandLabel`),
  `src/ts/process/structuredMemory.svelte.ts` (`memoryThreadReviewView`),
  `src/lib/Others/StructuredMemory/memoryRecordPress.ts` (`pressMemoryThreadReview`), `ThreadsTab.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts` (the tab's strings, the job label under `serverJob.discarded`): D14 to D17.
- Tests: a new `threadReview.test.ts` on the pattern of `chapters.test.ts` (the prompt holds the listed threads and the
  last 20 events of the chapter order, with a re-recorded early event in its story place and no retracted or unplaced
  one; over-long restored titles and summaries are cut; the prompt names the resolved language; unknown, on-hold and
  ended ids are dropped, and with none left no request is sent; a review for an id that was not sent, a repeated one and
  an unknown verdict are dropped; a long reason is cut; an answer whose extracted object has no `reviews` list fails;
  nothing is written to the store), `server/src/tests/generations.test.ts` (the command's shape: no ids, more than 40,
  and an id that is not a resource id are refused), `server/src/tests/memoryJobs.test.ts` (the command's result arrives
  in `done.result`; refused during a rebuild and while a memory task is queued; the chat and its records are unchanged),
  `prompts.test.ts` (the frame), `StructuredMemoryPanel.test.ts` (the button sends the current filter's ids, quiet
  first, 40 at most; it is off while read-only and while running; proposals show with their reasons; Accept sends the
  edit and clears the proposal; Dismiss clears it; a proposal goes when its thread is edited another way; a
  `review: true` target starts one review of the quiet threads and not a second on a refresh, and none when no quiet
  thread is left; a lost job, a `done` without a result and a busy chat each show their own text).

### 8. Close-out (_small_)

Depends on 1 to 7.

- Run the whole suite once on the integrated tree (V1), with the type check, `pnpm check:tests` and the format check.
- Guides: [read](../structure/structured-memory/read.md) (Files, the read path's report fields, the Limitations above,
  Tests), [records](../structure/structured-memory/records.md) (the thread shape and the edit route),
  [writer](../structure/structured-memory/writer.md) (the writer still lists threads on hold),
  [rebuild](../structure/structured-memory/rebuild.md) (reminder answers do not survive), [server
  generation](../structure/server-generation.md) (the new command); then `pnpm check:docs`.
- `read.md` is 198 bytes under its byte budget at `118d6c762`: the tab, the chip and the review go in a new guide
  `docs/structure/structured-memory/threads.md`, with the nine level-two headings and the rules `util/docsBudget.mjs`
  checks, routed from the folder README's Guides table, and `read.md` keeps one pointer line. In
  `docs/structure/ownership.json` the chip and its test, which `pnpm docs:owner` gives to `ui-theming` by path, and
  the two new server modules are routed to the new guide.
- Move the Manual Checks below to [manual checks](../backlog/manual-checks.md), and the items of Outside this plan
  that are still wanted to [deferred work](../backlog/deferred-work.md).

## Outside this plan

- A writer rule to cancel a thread that became moot, rotating old threads into the writer's 40, and putting quiet
  threads on hold automatically.
- Editing a thread's title, deleting, adding and merging threads.
- Keeping a person's state changes and reminder answers across a rebuild.
- An edit route that takes several edits in one request, and accepting every proposal of a review at once.
- A cost preview for the review, and starting it through the remote host relay.
- Quiet threads on the sidebar's character and folder badges.

## Manual Checks

- On a phone-width screen the tab's filter, a row's buttons and the opened row fit without horizontal scrolling.
- The chip's popover stays on screen above the composer on a phone, with the keyboard open and after rotating.
- In a long existing chat, the first reply after the update lists quiet threads and the chip's count matches the
  tab's "Needs a look" filter.
- With a real memory model, the review's proposals are sensible for a chat whose threads are known to be finished,
  and the reasons are in the language the chat's recordings are written in.
- A thread put on hold is absent from the next send's prompt (Preview) and listed as left out for being on hold.
