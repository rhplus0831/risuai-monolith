# Structured Memory Rebuild: Runs, Staging, the Swap, Backfill, the Cost Preview

## Scope

- Owns Rebuild (`rebuild`), Start over (`fresh`) and Fill gaps (`backfill`), staging, the swap, the chat lock and the
  cost preview shared with Record now.
- Start with `rebuildPlan` for transcript selection, `rebuildWork` for execution and `rebuildChanges` for the swap. The
  [writer](writer.md) owns each recording, the [memory task service](../memory.md#background-memory-task) owns task
  admission, and [server resources](../server-resources.md) owns snapshots and transactions.

## Files

- `server/src/prompt/memory/structured/rebuild.ts`: `rebuildPlan` and `rebuildWindow` select sources, `rebuildSeed` and
  `rebuildChanges` govern preservation (see `rebuiltFacts` and `backfilledFacts` for facts), `backfillFolds` attaches
  sources, and `rebuildStore` adapts the writer. `memoryWorkCost` previews work and `runMemoryRebuild` starts or resumes
  it.
- `server/src/prompt/memory/memoryTasks.ts`: rebuild task execution and chaining; `createMemoryTasks`' rebuild comments,
  `rebuildWork`, `rebuildOpen`, `commitOfRebuild`, `commitRebuildFlush`, `swapRebuild`, `noteRebuildStop`.
- `server/src/data/memory/schema.ts`: rebuild schema and table descriptors (`MEMORY_REBUILD_TABLES_SQL`,
  `MEMORY_STAGED_TABLES`).
- `server/src/data/memoryStore.ts`: the shared `createRecordSet` write path and the `createMemoryTables` rebuild
  contract; `chapters.planRemap` for the swap's chapter members. Other surfaces: [store](store.md).
- `server/src/data/chatStore.ts`: open-time schema installation and migrations (`CHAT_OPEN_SCHEMA_SQL`,
  `openChatSchema`).
- `server/src/data/resourceStore.ts`: rebuild transaction boundary and staged writer access; `store.memory.rebuild`,
  `staged`, `rebuilding` and `versionChangeHeld`. Owner: [server resources](../server-resources.md).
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
- `server/src/app.ts` wires `fenced` and `chatHeld` for the memory routes and `loadLocked` for
  `server/src/data/checkpointService.ts`.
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

The run row outlives its tasks and the server process. `rebuildWork` uses the Structured Memory task kind with separate
staging tables until [the swap](#the-swap).

1. `pressMemoryRebuild` or `pressMemoryRebuildResume` submits `memoryRebuild`.
   [Generation admission](../server-generation.md#generation-admission) refuses trashed chats and archived groups.
   `runMemoryRebuild` applies `admitRecord` (including the adoption hold) and requires a task service, no queued or
   running task and a model path that can run without the tab.
2. `store.memory.rebuild.begin` and `MemoryTaskService.rebuild` share one synchronous step. A queue refusal removes a
   just-created run but leaves a resumed run intact. Job `done` acknowledges the queue. Recording starts on a later
   turn. `rebuildStore` directs reads, writes and [failed-window replay](writer.md#a-writer-run) to staging.
3. `commitOfRebuild` uses `commitWindow` and `requireStructured` (rechecking the algorithm and explicit
   `memoryEnabled: false`) to check live evidence and adoption. `rebuildStore` advances the cursor with each `recorded`
   run passing `isWriterRun`. Auxiliary runs leave it alone. Unreadable windows advance separately without spending a
   call.
4. At `maxWriterWindows` or half the task deadline, unfinished work queues again with the same input. `startChecks`
   rejects a changed settings fingerprint. Resume takes current settings with the stored plan. Rebuild and fresh use
   [batching](page-updates.md#deferring-page-updates) without the important-event override. The task flushes eligible
   staged events and finishes compaction before swap.

`DELETE /api/memory/tasks/...` pauses work and leaves the run. Its opaque `runId` survives restart and resume.
`abandonStructuredMemoryRebuild` sends the ID captured before confirmation to `POST .../rebuild/abandon`. A different
run returns 409 `changed`. A missing run returns `abandoned: false`. Neither cancels a task. A match cancels and clears
staging synchronously unless a job holds the chat or the chat is trashed.

The panel combines contents and the tab's task fence. The status count never hides the run row (`data-memory-rebuild`).
After loading contents, Settings shows `data-memory-rebuild-offer` when no adoption choice is pending and no run exists.
The panel rereads contents when a known run's task ends and after abandon. Both `/threads` and `/facts` rounds include
rebuild status.

Run controls use `StructuredMemoryRebuildMode`. The `memoryRebuilding` refusal lacks run details, so its localized
message names all three modes.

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

A regular rebuild starts with `rebuildSeed` and no events. `rebuildChanges` checks live records again at swap, so a
retraction during the run counts.

- **Pages.** `seededPage` keeps chosen identities, marked sections, entries and relationships with their history.
  [Reshaped pages](pages.md#what-a-merge-or-split-does-to-history) keep all of them. Protected links keep page IDs
  usable. `namedPages` includes relationship `target.pageId` (`target.kind === "page"`), entry targets, retained
  threads' `who` and retained facts' holders and subjects.
- **Entries and relationships.** `restoreMarkedRows` matches ID or key (slot and label for entries, target for
  relationships), taking the first live mark on disagreement. Unmatched marks follow in live order. `withMarkedSections`
  meets `entriesPerPage` by dropping the oldest unmarked staged entries and their history. A marked legacy section whose
  slot the rebuild filled returns as its lines' entries. Structured relationships supersede legacy `relationships`
  sections and history, except locked legacy sections. The rule leaves `note` pages alone.
- **Threads.** The seed includes threads without `openedBy` and those a retained entry names by `targetThreadId`, with
  their [reminder answers](threads.md#state). The writer must regenerate unlinked automatic threads. The swap installs
  staged threads.
- **Facts.** Marked facts (locked, `pinned`, `suppressed`, `userCorrected`) and provenance-free ones enter the seed, so
  a recording with the same text finds them. `rebuiltFacts` protects locked facts and restores corrected text and
  subject while merging holders and evidence. Marks are the live fact's at the swap, and one suppressed during the run
  also suppresses the copy the run recorded. It removes replaced event IDs from provenance and holder `sinceEventId` and
  flags newly unsupported facts. The swap removes live facts absent from the result.
- **Events.** `swappedEvent` carries trust marks from overlapping unretracted events. It joins corrected titles and
  summaries verbatim in live storage order, without writer length limits. One correction can also carry its story time.
  Adoption lineage crosses even a retracted overlap.
- **Chapters.** The swap remaps members by shared sources and keeps old synopsis marks. Changed or unmatched members
  read stale. Chapters with no live member disappear. Backfill keeps chapters, though a fold can change placement and
  `memoryChapterOutOfDate` can flag reordered members. `chapterAuto` runs only after ordinary detached recording.

Rebuild and backfill skip staged copies of pages now in live trash, including pages trashed by
[confirmed deletion](lifecycle.md#retraction-and-edits) after seeding.

Start over (`fresh`) seeds nothing. Its swap replaces events, pages, threads and facts, including personal edits, and
clears page trash and chapters. It retains adoption lineage, the live adoption decline and the Log. Stored HypaV3
summaries keep their [reset path](projection.md#the-reset).

Regular and fresh swaps require a staged event. If Start over previews zero calls, `pressMemoryClear` reads the revision
and asks before removing pages, page trash, events, threads or facts via [the clear route](records.md#the-clear-route).
No model job runs.

### Backfill

Backfill starts from live pages without threads, facts or events. An uncited greeting can form the only window if an
eligible anchored message remains. See `rebuildPlan` for placement and [cost preview](#the-cost-preview) for counting.

An uncited user message can enter the plan even when its reply is recorded. With `omitUserMessages` a user-only window
advances without a call. The swap can fold those anchors into live events.

`rebuildWork` supplies live page IDs as `historical.frozenPages` per task. `historicalAnalysis`, `withoutFrozenTargets`
and `commitPages` preserve existing pages, links, scene and threads while adding events and new pages. Historical
windows patch their own targets without deferral.

At swap `backfilledFacts` matches staged facts by ID or normalized text and redirects event `factId` references. A chat
without stored facts takes [those of its old events](records.md#state) as the live ones and stores them too. It adds
unmatched facts and skips locked matches. Others keep their wording and marks but can gain evidence, holders, common
visibility and a newer timestamp. Restored support clears `unsupported`.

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

The run row holds the lock even between tasks. A send on a stopped run could record a gap or hand off work that the swap
would lose. Two checks guard different operations.

- **Algorithm-dependent lock.** `rebuilding` reads the chat's stored `memoryMode` (`storedMemoryAlgorithm`). While the
  chat selects Structured Memory, `rebuildLocks` in `server/src/jobs/generationJobs.ts` refuses send, continue, reroll
  and all commands except `memoryRebuild` with 409 `memoryRebuilding`. An existing run requires resume.
- **Run presence.** `fenced` in `server/src/app.ts` checks `status` regardless of algorithm. Memory mutations via
  `registerStructuredMemoryRoutes`, including inheritance into this chat, return 409 `fenced` except for
  `rebuild/abandon`. An admitted live writer meets `windowChanged` at `commitWindow`. The staged `rebuildStore` reports
  no run to its own writer.

**Previews and copies**

- `preview` and `previewPrompt` bypass the rebuild lock. Neither runs the Structured Memory writer. Ordinary previews
  can still apply [start triggers](../server-generation.md#prompt-job-execution).
- Checkpoint save, chat file export and inheritance from this chat read live records. Checkpoint load checks
  `loadLocked` (`rebuilding`) and refuses as `generating`. Using `busy` for rebuilds would also bar saves.
- Card merge and activation check `versionChangeHeld` across each affected character's chats, even trashed ones. Any
  `rebuilding` chat blocks the change as `generating`.

**Changes and recovery**

- Switching away releases algorithm-dependent locks. `rebuildOpen` rechecks at window, commit, advance, chain and swap
  boundaries. A mismatch ends work with `notStructuredMemory` and preserves the run.
- A whole-chat replace, including a checkpoint load after switching away, ends the task. `noteSourceReplaced` drops
  staging and leaves only abandon available.
- Message edits and confirmed deletes reach `reconcileMessageChanges` on live records and then staging. A changed source
  during recording stops the window with `windowChanged`. Resume rereads it.
- Moving to trash invalidates the task but preserves the run and its resume flag. Generation and abandon refuse while
  trashed. Permanent deletion or purge ends the task through `invalidate` and cascades to run and staging.
- Maintenance, shutdown or restart stops work. The run survives without startup scan or automatic resume. Snapshot
  restore cascades through `DELETE FROM chats` and explicitly clears orphan staging rows.

### The cost preview

`readStructuredMemoryCost` calls `GET .../cost`. The route uses `memoryWorkCost` and returns
`StructuredMemoryCostAnswer` without writing. `rebuildCost` supplies the synchronous preview for all three rebuild modes
and is also called in [the clear route](records.md#the-clear-route)'s write step. The route owns query admission and
`memoryCostTokens` estimates analysis input as total UTF-8 bytes divided by three, rounded up, plus
`MEMORY_CALL_OVERHEAD_TOKENS` per call.

`rebuildCost` includes the greeting's bytes in any window that cites it. Record now's `windowsCost` includes greeting
bytes only for a greeting-only window. Both count such a window as one call and zero messages, so the confirmation
includes a greeting repair's call.

`groupedOlder` is present only when an older-zone window has readable messages or a greeting. The confirmation then
shows the preset's grouping limits. These planning settings stay outside the settings fingerprint and affect new plans,
leaving a persisted plan unchanged.

The server accepts `turns` 1 or 2 without checking cadence. An unreadable preview prompts at unknown cost.

- `pressMemoryRebuild` asks for one turn with `everyTurn`, otherwise two. It confirms even one call. With
  `omitUserMessages` a backfill preview counts possible `folds` by stored status. The swap reconciles targets against
  the chat. A fold-only confirmation omits model cost. Zero calls and folds means no work except
  [Start over](#what-a-rebuild-keeps).
- `pressMemoryRecord` asks before two or more calls. `recordTurns` uses two turns for token cadence and `everyK` above
  one, otherwise one. The preview stops at `maxWriterWindows`.

### The language change

`openRun` captures `language`. The contents route returns `recordedLanguage` from the newest `recorded` writer run,
ignoring auxiliary runs. The panel's `languageChange` compares it with `structuredMemoryWriterLanguage`. With the
rebuild offer available, a difference warns in Settings or adds a status row (`data-memory-language-notice`) opening
Settings. Missing recorded language suppresses the warning. Only a press starts work.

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

- For a new mark check `sectionMarked`, `relationshipMarked` or `swappedEvent`, plus `seededPage` for pages and
  `rebuildSeed`, `rebuiltFacts` and `backfilledFacts` for facts.
- A new record kind: add it to `MEMORY_STAGED_TABLES` and `MEMORY_REBUILD_TABLES_SQL` beside `MEMORY_TABLES`, and decide
  in `rebuildChanges` whether a run replaces it.
- A new path that writes live memory: refuse it in `fenced` or at job admission, or a swap loses what it wrote.

## Tests

- `server/src/prompt/memory/structured/rebuild.test.ts` exercises planning, preservation, folds and cost calculations.
  `entries.test.ts` covers entry retention.
- `memoryStore.history.test.ts` uses a real SQLite file to check staging, cursor advances, rollback, reopen, and
  snapshots.
- `memoryTasks.rebuild.test.ts` uses the real store with a scripted provider. A new service over the same store stands
  in for a restart.
- `structuredMemoryRoutes*.test.ts` drives the routes, the lock, the fence, the command's admission, and the reaction to
  a chat write on a real app.
- `characterVersions.test.ts` checks activation and merge refusal, including a rebuild on a trashed chat.
- `StructuredMemoryPanel.records.test.ts` and `MemoryReceiptLine.svelte.test.ts` drive the controls and presses.
  `src/ts/process/structuredMemory.test.ts` scripts `authFetch` at the client transport boundary.
- Focused command
  `pnpm --silent test:agent rebuild server/src/prompt/memory/structured/entries.test.ts memoryStore memoryTasks structuredMemoryRoutes characterVersions StructuredMemoryPanel MemoryReceiptLine src/ts/process/structuredMemory.test.ts`.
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
- A fresh rebuild discards personal edits to memory records. Stored HypaV3 summaries keep their own reset. Decision:
  owner, 2026-11-09.
- A regular rebuild loses status and rename edits on writer threads unless a retained entry links to them. Decision:
  [thread retention](threads.md#limitations).
- Old receipts stay on their messages with their event and run ids. Fill gaps can record a reply while its receipt line
  still says failed. The context meter clears that writer state when [the health read](read.md#the-read-path) returns
  `lastRunFailed: false`.
- Seeded and carried text stays in its language, and a resume under another language leaves a mix.
- A pin spreads to every staged event sharing a message or greeting, so an adopted summary's pin reaches all its turns'
  events.
- The cost preview's `record` mode approximates cadence, so `everyK` above 2 can overstate calls.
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
