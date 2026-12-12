# Structured Memory Rebuild: Runs, Staging, the Swap, Backfill, the Cost Preview

## Scope

- Owns a chat's rebuild, fresh rebuild, and backfill: a run from its plan to its swap, the staged tables, what a rebuild
  keeps of a person's work and a fresh rebuild discards, the lock a run puts on the chat, and the cost preview that
  rebuild, backfill, and record now share.
- Start with `rebuildPlan` for transcript selection, `rebuildWork` for execution and `rebuildChanges` for the swap. The
  [writer](writer.md) owns each recording, the [memory task service](../memory.md#background-memory-task) owns task
  admission, and [server resources](../server-resources.md) owns snapshots and transactions.

## Files

- `server/src/prompt/memory/structured/rebuild.ts`: `rebuildPlan` and `rebuildWindow` select sources, `rebuildSeed` and
  `rebuildChanges` govern preservation, `backfillFolds` attaches sources, and `rebuildStore` adapts the writer.
  `memoryWorkCost` previews work and `runMemoryRebuild` starts or resumes it.
- `server/src/prompt/memory/memoryTasks.ts`: rebuild task execution and chaining; `createMemoryTasks`' rebuild comments,
  `rebuildWork`, `rebuildOpen`, `commitOfRebuild`, `commitRebuildFlush`, `swapRebuild`, `noteRebuildStop`.
- `server/src/data/memoryStore.ts`: `MEMORY_STAGED_TABLES`, the shared `createRecordSet` write path, and the
  `createMemoryTables` rebuild contract; `chapters.planRemap` for the swap's chapter members. Other surfaces:
  [store](store.md).
- `server/src/data/chatStore.ts`: rebuild schema; `MEMORY_REBUILD_TABLES_SQL`, `CHAT_OPEN_SCHEMA_SQL`.
- `server/src/data/resourceStore.ts`: rebuild transaction boundary and staged writer access; `store.memory.rebuild`,
  `staged`, `rebuilding`. Owner: [server resources](../server-resources.md).
- `shared/structuredMemory.ts`: rebuild and cost contracts; `STRUCTURED_MEMORY_REBUILD_MODES`,
  `StructuredMemoryRebuild`, `StructuredMemoryCostAnswer`, `StructuredMemoryAbandonAnswer`, `memoryCostTokens`,
  `MEMORY_CALL_OVERHEAD_TOKENS`, `structuredMemoryWriterLanguage`.
- `shared/jobs.ts`: rebuild command and task contracts; `GenerationCommand`'s `memoryRebuild`,
  `StructuredMemoryTaskInput` and `MemoryTaskService`'s `rebuild`.
- `server/src/routes/structuredMemory.ts`: rebuild HTTP surface; `registerStructuredMemoryRoutes`' `cost`, `clear`, and
  `rebuild/abandon` comments, contents' `rebuild` and `recordedLanguage`.
- `src/ts/process/structuredMemory.svelte.ts`: the tab's cost, clear, and abandon client; `readStructuredMemoryCost`,
  `clearStructuredMemory`, `abandonStructuredMemoryRebuild`.
- `src/lib/Others/StructuredMemory/memoryRecordPress.ts`: command presses and confirmation; `pressMemoryRecord`,
  `pressMemoryRebuild`, `pressMemoryClear`, `pressMemoryRebuildResume`, `recordTurns`.
- `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`: the run's row and contents refresh; component
  contract, `rebuild`, `rebuildOffer`, `readOnly`, `languageChange`. Other controls: [panel](panel.md#the-memory-panel).
- `src/lib/Others/StructuredMemory/SettingsTab.svelte`: the rebuild offer's three buttons, from the panel's
  `rebuildOffer`.
- `server/src/routes/generations.ts` parses the rebuild command in `parseCommand`. `server/src/jobs/commandRunner.ts`
  dispatches it in `createGenerationRunner`.
- `server/src/jobs/generationJobs.ts`: run-based job lock; `rebuildLocks`, `memoryRebuilding`.
- `server/src/app.ts`: rebuild route and checkpoint-load fences; `fenced`, `chatHeld`, `loadLocked`.
- `server/src/prompt/memory/structured/recordJob.ts`: shared command admission; `admitRecord`. Owner:
  [writer](writer.md).
- `server/src/prompt/memory/structured/reconcile.ts`: rebuild's message-change reaction; `reconcileMessageChanges`.
  Owner: [lifecycle](lifecycle.md).
- `server/src/prompt/memory/structured/writer.ts`: staged writer, replay and historical writes;
  `createStructuredWriter`, `commitWindow`, `openRun`, `admissionState`, `historicalAnalysis`. Owner:
  [writer](writer.md).
- `server/src/prompt/memory/structured/pages.ts`: historical page-target filtering; `withoutFrozenTargets`. Owner:
  [pages](pages.md).

## Flows

### A run

A run is a persisted row, outliving tasks and processes. The Structured Memory writer task kind works it through
`rebuildWork`, with records in its own staged tables until [the one live write](#the-swap).

1. The tab's `pressMemoryRebuild` or `pressMemoryRebuildResume` submits `memoryRebuild`. Generation admission refuses
   trashed chats and archived groups before dispatch. `runMemoryRebuild` owns start and resume checks, including the
   live adoption hold through `admitRecord`.
2. `store.memory.rebuild.begin` and `MemoryTaskService.rebuild` share one synchronous step. Refusing the queue removes a
   run created by that press. The job's `done` acknowledges the queue; recording starts on a later turn. The writer gets
   `rebuildStore`, so its reads, writes, and [failed-window replay](writer.md#a-writer-run) use staged records.
3. `rebuildStore` advances the cursor in the same write as a `recorded` run that passes `isWriterRun`. Auxiliary runs
   leave the cursor in place. `commitOfRebuild` calls `commitWindow`, which checks the live adoption hold. The task
   service owns window ceilings, explicit advances for empty windows, chaining, and stops.
4. Chaining reuses the task input, and `startChecks` stops it on a settings fingerprint mismatch. Resume uses current
   settings with the stored plan. Staged windows use the [batching rules](page-updates.md#deferring-page-updates), with
   rebuild and fresh ignoring the important-event override. At the cursor's end, the task flushes eligible staged events
   and finishes section compaction before the swap.

`DELETE /api/memory/tasks/...` pauses the task and keeps the run. Every persisted rebuild has an opaque `runId`,
retained across restart and resume. The panel's `abandonStructuredMemoryRebuild` sends the `runId` captured before
confirmation to `POST .../rebuild/abandon`; a replacement run returns 409 `changed` without cancelling its task or
deleting staging, and a matching run cancels and clears staging in one synchronous step. Its comment owns refusals and
no-run behavior.

The panel uses the run from contents in addition to the tab's task fence. Its run row (`data-memory-rebuild`) is never
hidden behind the status count, and the offer (`data-memory-rebuild-offer`) is in the Settings tab only while no run
exists. It rereads contents when a known run's task ends and after a successful abandon. `/threads` rounds also carry
rebuild status for revision-bound reminder actions.

Run-specific controls use the mode in `StructuredMemoryRebuildMode`. The job refusal `memoryRebuilding` has no run
details, so its localized message names all three modes.

### The plan

`rebuildPlan` supplies message ids and optional greeting citations for `begin` to persist. `rebuildWork` rereads the
chat and the owner before handing each entry to `rebuildWindow`. The writer's `commitWindow` checks the sources again,
including the greeting. `rebuildPlan` and `rebuildWindow` own mode exclusions, grouping, and the window ceiling. The
cost preview shares planning through `rebuildEntryPlan`. The owner here is the chat's
[effective character](../server-generation.md#effective-character): with its pinned snapshot gone, the cost preview and
the routes answer 409 `characterVersionGone`, and the window loop and the swap stop as `windowChanged` without writing.

`rebuildOlderGrouping` enables larger older windows only when `rebuildCompactOlder` is explicitly true. Normalized
settings enable it by default, keeping the latest 30 confirmed turns at the requested one- or two-turn cadence and
grouping earlier turns up to 5 turns or 6,000 estimated tokens. The boundary precedes citation exclusions. Readable
UTF-8 bytes divided by three, rounded up, supply the token cap; the first window includes any attached greeting.
Unreadable turns stand alone, and a single oversized turn remains intact. Without grouping, planning is unchanged.

A chat with `firstMessageDisabled` has no greeting: `memoryChatGreeting` returns null, so the plan, `rebuildWindow`'s
check, `rebuildCost` and the swap's `hasCurrentGreeting` all read none ([records](records.md#invariants)). Message
planning does not change. Disabling the greeting before its planned window records stops that window with
`windowChanged`, as a greeting change does. Each resume stops there again until the greeting returns or the run is
abandoned.

### What a rebuild keeps

`rebuildSeed` supplies pages and threads before the writer starts. `seededPage` owns page choices and marked sections,
including the [reshaped mark](pages.md#what-a-merge-or-split-does-to-history). Marked entries and their history also
survive; `rebuildSeed` includes retained relationship `target.pageId` targets (`target.kind === "page"`) and linked
entry/thread pages in `namedPages` so protected entries keep usable links and unmarked targets survive. Stable page ids
let writer patches address the seeded records. Events are never seeded. `rebuildChanges` compares live records at the
swap, so a retraction during the run counts. `swappedEvent` owns the transfer of corrected wording, trust marks and
adoption lineage, including lineage through a retracted overlap. Corrected title and summary cross verbatim; several
overlapping corrections are joined in live storage order, so writer length targets never shorten a person's text.

At the swap, `restoreMarkedRows` matches each staged row by id or by key (slot and label for entries, target for
relationships). If these identify different marked rows, the first in live order wins. Unmatched marked rows follow in
live order. After restoring marked entries, `withMarkedSections` drops the oldest unmarked staged entries and their
history when necessary to stay within `entriesPerPage`, and drops stale legacy `relationships` sections and legacy
history whenever structured relationships exist while protecting locked legacy sections and leaving `note` pages
untouched. Retained marked entries are never discarded for capacity.

`rebuildSeed` keeps threads without `openedBy` and threads linked by retained entries, including their stored reminder
answers and the ids of the pages their `who` names. Other threads with `openedBy` lose those answers at the swap. A
fresh rebuild removes all old threads and their answers. See [reminder state](threads.md#state).

Stored HypaV3 summaries keep their [reset path](projection.md#the-reset). The live store's write preserves an adoption
decline. `rebuildChanges` carries adoption lineage into a fresh rebuild so the summaries stay resettable.

When Start over's preview finds no call, `pressMemoryClear` reads contents for the revision and asks if there are pages,
trashed pages, events, or threads to remove. It calls [the clear route](records.md#the-clear-route) instead of a command
job. `rebuildChanges` requires a staged event for an ordinary or fresh rebuild to swap.

A fresh rebuild (`fresh`, the panel's Start over) seeds an empty record set. Its completed swap removes old records and
page trash. A regular rebuild and a backfill skip staged pages whose ids appear in live page trash at the swap. This
keeps the stored page and its marks intact when a [confirmed delete](lifecycle.md#retraction-and-edits) trashes a page
after the run seeds it. See `rebuildChanges` for the write sets.

During a run, chapters change only at a completed [swap](#the-swap). A rebuild's swap remaps the members of replaced
events onto the staged events that cite the same sources and keeps the old synopsis marks, so a changed or unmatched
member reads stale. A chapter left with no live member goes. Fresh deletes every chapter and backfill keeps them. A fold
can change event placement without changing event ids or text. Timeline's `memoryChapterOutOfDate` can then flag a
chapter whose member order changed. The `chapterAuto` follow-up runs only after ordinary detached recording.

### Backfill

An uncited greeting can be the only planned window and still start a backfill if an eligible anchored message remains.
See `rebuildPlan` for its placement and [the cost preview](#the-cost-preview) for how it is counted.

Backfill can plan uncovered user messages whose replies are already recorded. With `omitUserMessages`, a user-only
window advances without a model call and the swap can fold those anchors into live events. `rebuildWork` supplies the
live page ids as `historical.frozenPages` for each task. The staged writer's `historicalAnalysis`,
`withoutFrozenTargets` and `commitPages` leave existing pages, their links, the scene and threads alone while adding
events and new pages. Historical windows patch their own targets and never defer.

### The swap

`rebuildWork` calls [`flushPendingPatches`](page-updates.md#flushing-without-a-window) over staged records before the
swap if any staged event qualifies. When the window or time share is spent, it queues a continuation first.
`commitRebuildFlush` checks the rebuild fence, live chat, adoption hold, and staged revision. It saves the `flush` run
with trigger `rebuild` alongside staged pages and events. The swap moves that row to the live Log. A failed flush stops
the task with pending events available for resume and writes no flush row.

For rebuild and fresh, an active flush also compacts other eligible over-budget staged sections. When no pending batch
existed or the flush wrote nothing, a subsequent staged scan calls `compactStagedPages` if targets remain. It shares the
flush's commit fence and task limits, logs an auxiliary `compact` run, and warms the final changed sections. With no
eligible target it makes no call or write. Single-target runs name the section; multiple targets use receipt pages and
warnings.

`swapRebuild` rechecks the live hold, reads live records and their revision, builds `rebuildChanges`, then calls
`store.memory.rebuild.swap`. `server/src/data/resourceStore.ts` wraps `server/src/data/memoryStore.ts`'s swap in one
transaction. The live write moves the memory revision once. The store's `swap` contract owns the chapter remap and
deletion by stored mode, staged-run transfer, prompt pruning, and rollback.

Each run tracks held candidates within its staged windows so repeat mentions can qualify for auto-promotion. A rebuild
or backfill keeps live held candidates except those represented by a page after the swap. A fresh rebuild clears the
live list.

For backfill, `swapRebuild` reads the current chat and stored preset for `omitUserMessages` and screening. With omission
on, it calls `backfillFolds` to attach uncited user anchors to the live events that cover their replies. Its source
contract owns target selection, insertion order, and rejection of invalid merges. A fold-only swap preserves the events'
`createdRevision` and ends `rebuilt`.

An ordinary rebuild carries pending fields on live events it leaves in place. A fresh rebuild replaces the live set with
staging. Staged events that still have pending fields carry them through the swap.

Only the swap exposes staged records to live readers. Staged writes publish no live change. An eligible
[plugin projection refresh](projection.md#a-plugins-read) can pick up the swap's new revision. Failure and abandon leave
live records and their revision alone.

### During a run

The lock is the run row, lasting until a completed resume or abandon. Job admission is the chokepoint: a stopped run's
send could write live records through a gap run or hand-off that the swap would lose. The fences span
`server/src/jobs/generationJobs.ts`, `server/src/app.ts`, the writer's commit and the store's `rebuilding` read.

| During a run                                        | What happens                                                                                                |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Send, continue, commands other than `memoryRebuild` | Admission refuses 409 `memoryRebuilding` while the chat selects Structured Memory                           |
| Preview                                             | Allowed: no write                                                                                           |
| `memoryRebuild`                                     | Reaches admission; an existing run requires resume                                                          |
| Memory write routes, inherit into this chat         | 409 `fenced`: each write route of `registerStructuredMemoryRoutes` but `rebuild/abandon` checks it          |
| Inherit from, chat file, checkpoint save            | Allowed: reads live records                                                                                 |
| Checkpoint load                                     | Refused as `generating` via `loadLocked`; `busy` would also bar saves                                       |
| Move chat to trash                                  | Invalidates the task and preserves the run and its resume flag. Generation and abandon refuse while trashed |
| Permanent chat deletion or purge                    | `invalidate` ends the task. The chat cascade removes the run and staging                                    |
| Whole-chat replace                                  | Task ends; `noteSourceReplaced` drops staging and prevents resume; abandon still works                      |
| Message edit or confirmed delete                    | `reconcileMessageChanges` reacts on live records, then staging                                              |
| In-flight window's source changed                   | Stops `windowChanged`; resume rereads that window                                                           |
| Live writer past admission                          | `commitWindow` refuses `windowChanged`; staged `rebuildStore` reports no run                                |
| Algorithm switched away                             | `rebuilding` releases job/load locks; run waits for the panel to return                                     |
| Maintenance, shutdown, restart                      | Task ends, run stays; no automatic resume or startup scan                                                   |
| Snapshot restore                                    | `DELETE FROM chats` cascades the run away; the install also clears orphan staged rows                       |

The job and checkpoint-load lock follows `rebuilding`, which uses the chat's stored mode and the global fallback for
Legacy chats. A detached task checks the current algorithm in `rebuildOpen` at window, commit, advance, chain, and swap
boundaries. A switch away ends the task with `notStructuredMemory` and leaves the run. Memory mutation routes use
`status` so they still fence it. A checkpoint load allowed after the switch marks the run's source replaced, leaving
only abandon.

### The cost preview

`readStructuredMemoryCost` calls `GET .../cost`. The route uses `memoryWorkCost` and returns
`StructuredMemoryCostAnswer` without writing. `rebuildCost` supplies the synchronous preview for all three rebuild modes
and is also called in [the clear route](records.md#the-clear-route)'s write step. The route owns query admission and
`memoryCostTokens` owns the estimate for analysis input.

`rebuildCost` includes the greeting's bytes in any window that cites it. Record now's `windowsCost` includes greeting
bytes only for a greeting-only window. Both count such a window as one call and zero messages, so the confirmation
includes a greeting repair's call.

`groupedOlder` is present only when an older-zone window has readable messages or a greeting. The confirmation then
shows the preset's grouping limits. These planning settings stay outside the settings fingerprint and affect new plans,
leaving a persisted plan unchanged.

A backfill preview with `omitUserMessages` on also returns possible `folds` from stored event status. The swap
reconciles those targets against the chat. `pressMemoryRebuild` and `pressMemoryRecord` own confirmation thresholds and
cadence conversion. The server accepts `turns` 1 or 2 without checking cadence.

### The language change

The writer's `openRun` stores `language`; the contents route reads the newest `recorded` run's language as
`recordedLanguage`. The panel's `languageChange` compares it with `structuredMemoryWriterLanguage` and warns beside the
rebuild buttons in Settings; outside Settings a status row (`data-memory-language-notice`) says so and opens Settings.
The comparison starts no work; a person must press. The panel owns the no-language case.

## State

- `memory_rebuilds` holds at most one run per chat, including the fixed plan, cursor, and staging revision. See
  `MEMORY_REBUILD_TABLES_SQL` for the columns and constraints on the run and its staged tables.
- Staged `readContents` says declined so the writer's adoption hold is checked against live records.
- `sourceReplaced` is a column, not a stored source generation: those live in memory and start over with a process, so
  `commitTransaction` sets it inside the replace's own transaction.
- `MemoryRun.language` and `MemoryEvent.adoptedSummaries` are optional fields of the JSON records, with no column.
- Resume after a restart takes a fresh task input. The run and staged records supply durable progress.

## Coupling

- A native snapshot contains staged rows as SQLite bytes and `PRAGMA integrity_check` sees them. Staging is outside
  `MEMORY_TABLE_COLUMNS`, so the validation walk and install copy omit it. Checkpoint saves, chat files, and inheritance
  also read only live records. See [copies and files](lifecycle.md#copies-and-branches).
- `createRecordSet` is `write`'s one path, so a rule added there holds for staged records too.
- `reconcileMessageChanges` calls the same reaction twice, so a staged event gains a `rerecord` mark or a retraction as
  a live one does, and a commit in flight gets `revisionConflict` and readmits.
- `commitWindow` reads `store.memory.rebuild.status` on the live path, and `rebuildStore` answers null to pass.

## Invariants

- Only `swap` installs a rebuild's staged records in live memory. Staged writes leave the live revision and projection
  alone.
- A rebuild writes no chat: no receipt, no `hypaV3Data`. What its runs change of the writer's state reaches the context
  meter through [the health facts](read.md#the-read-path), not a receipt.
- A failed or refused recording stops spending until resume. An unreadable planned window can advance without recording.
- Regular rebuild replaces only unretracted events whose sources are covered by staging. See `rebuildChanges` for the
  exception when the chat has no current greeting, removed or disabled. Fresh removes every live event at the swap.

## Recipes

- A new mark on a record: add it to `sectionMarked` or `swappedEvent`, and to `seededPage` if it is a page's.
- A new record kind: add it to `MEMORY_STAGED_TABLES` and `MEMORY_REBUILD_TABLES_SQL` beside `MEMORY_TABLES`, and decide
  in `rebuildChanges` whether a run replaces it.
- A new path that writes live memory: refuse it in `fenced` or at job admission, or a swap loses what it wrote.

## Tests

- `structured/rebuild.test.ts` drives planning, preservation, folds, and cost calculations on plain records.
- `memoryStore.history.test.ts` uses a real SQLite file to check staging, cursor advances, rollback, reopen, and
  snapshots.
- `memoryTasks*.test.ts` uses the real store with a scripted provider. A new service over the same store stands in for a
  restart.
- `structuredMemoryRoutes*.test.ts` drives the routes, the lock, the fence, the command's admission, and the reaction to
  a chat write on a real app.
- `StructuredMemoryPanel*.test.ts` and `MemoryReceiptLine.svelte.test.ts` drive the controls and presses.
  `src/ts/process/structuredMemory.test.ts` scripts `authFetch` at the client transport boundary.
- Focused command
  `pnpm --silent test:agent rebuild memoryStore memoryTasks structuredMemoryRoutes StructuredMemoryPanel MemoryReceiptLine src/ts/process/structuredMemory.test.ts`.
  No `slow` or `e2e` membership of its own.
- Not tested: a real browser or a real provider; `firstMessageDisabled` in a rebuild's plan, window check, cost or swap.

## Known Hazards

### Limitations

Decisions: Structured Memory slice 6b, archive, unless an entry names another.

- A staged event that is stale or marked for re-record waits through the pre-swap flush and keeps its pending field in
  the live records. It takes part once eligible again or is replaced by re-recording. Decision: Structured Memory Writer
  Cost D28.

- A stopped run keeps its lock across restarts while the chat selects Structured Memory. Pausing leaves the run in
  place.
- Backfill leaves existing pages, the scene, and threads as they stand. See [Backfill](#backfill) for historical writes.
- A rebuild forgets reverts on sections with no mark: such a section is written anew, its history goes, and the writer
  can propose the change again. Decision: Structured Memory slice 7b, archive.
- A fresh rebuild forgets everything a person did to the records, and the confirmation says so; it does not touch the
  chat's stored HypaV3 summaries, which keep their own reset. Decision: owner, 2026-11-09.
- A person's state change or rename on a writer's thread does not survive a rebuild: only `openedBy` says whose a thread
  is ([threads](threads.md#limitations)).
- Old receipts stay on their messages with their event and run ids. Fill gaps can record a reply while its receipt line
  still says failed. The context meter clears that writer state when [the health read](read.md#the-read-path) returns
  `lastRunFailed: false`.
- Seeded and carried text stays in its language, and a resume under another language leaves a mix.
- A pin spreads to every staged event sharing a message or greeting, so an adopted summary's pin reaches all its turns'
  events.
- The cost preview's `record` mode has no cadence, so `everyK` above 2 overstates calls.
- The analysis input estimate can run high in English and low in Korean. It excludes patches, compaction, and output.
  See the [measured range](../../reports/measurements/server/structured-memory-2026-11-03.md#the-cost-preview).
  Decision: owner, 2026-11-08.
- A build that predates the rebuild tables ignores them, including the run lock. A later swap can lose records that
  build writes while a run is stopped. Snapshot validation accepts the extra tables and restore drops their rows.

### Gotchas

- A snapshot's size includes a stopped run's staged rows, prompts in `input` included, until the run ends.
- Corrected wording spreads like a pin: each staged event overlapping a corrected event takes its title and summary, so
  a regroup that splits one corrected event repeats that text on each part.
- A rebuild's run rows join the Log, but prompt retention follows [the writer's replay rule](writer.md#a-writer-run):
  staged settlements prune staged prompts and the swap prunes the combined history. Checkpoint saves still read the
  remaining run text ([Limitations](lifecycle.md#limitations)).
- `seq` is storage order. After a backfill that adds events, the next ordinary `admissionState` can read a historical
  event as the last stored event, and the analysis prompt's `previousTitle` can use it if active. The read path sorts by
  place.
- The swap reads live and staged records and writes the result in one synchronous step, so its event-loop hold grows
  with the record sets.
