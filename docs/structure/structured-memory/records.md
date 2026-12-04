# Structured Memory Records: Shapes, Tables, Store, Routes, Package

## Scope

- Owns record and chapter shapes and limits, the tables and store, read and edit routes, and the tab's client and
  Markdown package export.
- For algorithm selection and enablement, see [Selection in assemblePrompt](../memory.md#selection-in-assembleprompt).
- Follow [the area index](README.md) for projection, writer jobs, prompt reads, threads, lifecycle, rebuild and page
  tools, or [server resources](../server-resources.md) for database transactions, snapshots and epochs.

## Files

- `shared/structuredMemory.ts` defines persisted record shapes (`MemoryEvent`, `MemoryPage`, `MemoryThread`,
  `MemoryRun`), their limits (`STRUCTURED_MEMORY_LIMITS`), evidence (`MemorySource`, `MemoryGreetingSource`) and the
  tab/server routes under `STRUCTURED_MEMORY_PATH`.
- `server/src/data/memoryStore.ts` owns `createMemoryTables`, `checkMemoryRow`, `readKindPage`, `appendRun`,
  `summarizeRuns`, `pruneRunReceipts`, `openMemoryRollups`, `createChapterTables`, `walkMemorySnapshot`, and the source
  hashes. `server/src/data/chatStore.ts` declares `MEMORY_TABLES_SQL`, `MEMORY_CHAPTERS_SQL`, and
  `MEMORY_ROUND_INDEXES_SQL`. `server/src/data/resourceStore.ts` supplies the `store.memory` transaction and epoch
  boundary.
- `server/src/routes/structuredMemory.ts` owns `registerStructuredMemoryRoutes`, `roundOf`, and `savedSceneBudget`.
  `server/src/app.ts` supplies `chatHeld` and `fenced`.
- `server/src/prompt/memory/structured/edits.ts` owns `parseMemoryEdit` and the pure edit functions.
  `server/src/prompt/memory/structured/pages.ts` owns `revertChange`, `revertGroup`, and `laterEventCount`.
- `src/ts/process/structuredMemory.svelte.ts` supplies the route client, `buildStructuredMemoryPackage`,
  `buildStructuredMemoryLog`, and `memoryGreetingHash`.

## Flows

### The read routes

The tab's reads reach `server/src/routes/structuredMemory.ts` through `STRUCTURED_MEMORY_PATH`. Routes authenticate,
rate-limit and check the epoch (412 `EpochMismatch`). The route header owns paths, answers, round ordering, limits and
refusals. Epoch check and store reads share one synchronous step. The opaque `revision` ties rounds together.

- Contents and record reads use `store.memory.readContents` and `store.memory.readRecord`. See
  `registerStructuredMemoryRoutes` and `writerBlockingReason` for the contents fields. Tab callers in the same epoch
  share an in-flight `readStructuredMemoryContents` until a non-GET request settles. Each caller's signal leaves on its
  own; the last one to leave, or `CHAT_MEMORY_WRITE_DEADLINE_MS`, aborts the shared request.
- A scene read with `sceneBudget=1` adds the saved scene and total required-page charges against `requiredCap`.
  `savedSceneBudget` passes request cancellation to the tokenizer.
  [Pages in the panel](read.md#pages-timeline-and-threads)
- `/coverage` normalizes citations and reads no chat. The tab reconciles those facts against the transcript it holds.
  See `registerStructuredMemoryRoutes` and `firstSourceIndex` for the fields and ordering.
  [The memory panel](read.md#the-memory-panel)
- `/story` sends stored display fields, including for retracted events, to join by id with coverage. `parseStoryRound`
  preserves a valid date or ordinal independently of missing time text and validates grades through `storedGrade`.
  [Timeline](read.md#pages-timeline-and-threads)
- Windowed reads keep a long chat's panel bounded. `/coverage` and `/story` take `direction` and `limit` (1 to 500,
  `windowOptions`) and then page events by `seq` through `readKindPage`; a windowed coverage round adds the unrecorded
  writer runs only at cursor 0. `/story?ids=` (up to 200) and `/threads?ids=` (up to 20) read by id (`requestedIds`).
  `/runs?view=summary` drops the detail fields (`summarizeLogRun`), and `GET .../runs/:runId` reads one run whole.
- `/chapters` returns displayable rows at the current memory revision. Its whole-list byte cap is checked before body
  reads and charges even malformed rows, which both server and tab omit from the display. See
  `registerStructuredMemoryRoutes` for chapter read, cost and remove contracts, and [Chapter writes](#chapter-writes)
  for what can change without a revision.
- `/find` takes one text query or one page id. See `registerStructuredMemoryRoutes`, `findPageHits` and `findEventHits`
  for matches, `pageMention` and the round cap. The tab's `findStructuredMemory` restarts on revision change. Text
  search stops at its hit cap, while page lookup reads all rounds to keep the newest events by current transcript
  position and the newest threads by storage order. [Pages and Timeline](read.md#pages-timeline-and-threads)

- A round reads the revision alone and lists only its kinds: `/runs`, `/threads` and windowed event reads by `seq`
  cursor (`readKindPage`), the others by position. The byte budget is `RouteLimits.memoryPackageRoundBytes` in
  `server/src/app.ts`, default `MAX_READ_RESPONSE_BYTES`; `roundOf` defines charging before body reads and the soft
  first-record rule. `/cost` is [rebuild's cost preview](rebuild.md#the-cost-preview), with no record sent.
- `GET /default-prompts` returns the server's prompt frames and slot text for the settings editor.
  [Prompt fine-tuning](read.md#prompt-fine-tuning) owns that flow. The plugin's batched `POST /revisions` and per-chat
  `GET .../projection` are in [projection](projection.md).
- `GET /runs` feeds the Log: all kinds newest first, with a chat-wide `summary` at cursor 0. `total` counts stored runs,
  while the summary includes evicted receipts. `summarizeRuns` checks `MEMORY_HEALTH_ROUND_BYTES` before aggregating.
  Above the cap the summary is `"unavailable"` and pages still work. `prepareRunSummary` defines the SQLite totals and
  groups. Malformed metrics count zero. Coverage and `recordedLanguage` select writer runs.
- Both `/runs` views and run detail return `logGeneration`, the chat's eviction count. Later reads can supply it as a
  non-negative safe integer. Invalid values return 400. A stale value returns 409 `changed`, so the Log refreshes from
  cursor 0 and export restarts.
- `readStructuredMemoryHealth` calls `POST /health` for [the badge](read.md#the-health-badge), charging live pages,
  events and runs, reading no messages. `StructuredMemoryHealthFacts.lastRunFailed` is `writerFailing` over the runs'
  results, the rule a send's `writerState` reports `failed` by. An answer can be a prefix the tab resumes. A chat over
  the round budget answers `unavailable`, in contents too. The route header defines the caps.
- `readHealth` omits `StructuredMemoryHealthFacts.pendingPatches` at zero. It counts live stored active events with a
  pending object before eligibility checks. The tab's `isHealthFacts` accepts an absent count or a nonnegative integer.
  `NO_HEALTH` defaults it to zero.
- Timeline's edits, removals and reads, chapter reads and checks, and record-now estimates use
  `CHAT_MEMORY_WRITE_DEADLINE_MS`; panel callers opt into it for coverage rounds. Chapter generation and remakes use a
  [server job](writer.md#the-chapter-call). `readAnswer` starts the deadline after sign-in, covers the response body and
  forwards caller cancellation. [Panel edits](read.md#panel-edits)

### The edit route

The panel calls `editStructuredMemory` with the revision of its read and one `StructuredMemoryEdit`. The route header
defines the request, body cap and refusals; `parseMemoryEdit`, `applyPageEdit`, `applyThreadEdit`, `applyEventText`, and
`applyEventRelease` own admission and the changes to stored records.

Every structured-memory mutation checks the restore maintenance gate after body reads, in the same synchronous step as
the mutation, and refuses with the resource routes' 503 and `Retry-After` while maintenance is active.

1. The route checks ids, body and edit shape, then the epoch, then the fence. From the epoch check through
   `store.memory.write` there is no await. `fenced` in `server/src/app.ts` also refuses writes to a trashed chat. Its
   comment explains the task, job and rebuild checks. A send's gap run has no task. In-job
   [record now](writer.md#record-now) publishes `openJobStatus` when the service exists. The job fence keeps
   [a writer's retry](writer.md#a-writer-run) of an old answer, and the rebuild fence its swap, from overwriting the
   edit.
2. The route reads the stored record, applies the pure edit and calls `store.memory.write` at the client's revision. A
   no-op still sends an empty change set through the revision check, so a stale edit is refused too.
3. `StructuredMemoryEditAnswer` gives the current record and the revision the next edit must name.

A `thread` edit goes through `applyThreadEdit` for its title, state, and reminder rules. A title follows the `threadAdd`
limits; a rename or reopen that leaves the thread unresolved refuses 400 when another unresolved thread has the same
title key, while a state- or reminder-only edit applies beside a duplicate already stored. The route reads contents'
threads only for an edit that carries `title` or `state`. Both `parseMemoryEdit` and `isThreadReminder` validate `from`
as a resource id and accept it even when the message is absent.
[Threads tab and edits](threads.md#threads-tab-and-edits)

A `threadAdd` names no stored record. The route reads contents, refuses while `chatAdoptionHold` waits, and writes what
`addedThread` makes at the client's revision.

[Event repairs](lifecycle.md#reconciliation-and-repairs) call `applyEventRepair`, reading the stored chat in the same
step except for retract. Retraction also passes through `withRetractedEvidence` before the write. For `keepGreeting`,
the route supplies the owner's current stored greeting to `applyEventRepair` for comparison with what the tab saw.
Keeping the same greeting again is a revision-checked no-op.

Timeline sends `eventText` or `eventRelease`, both of which read only the event. See `applyEventText` and
`applyEventRelease` for the stored fields they change. [Re-records](lifecycle.md#reconciliation-and-repairs) and
[rebuilds](rebuild.md#what-a-rebuild-keeps) consult the mark when replacing an event.

`sectionCompact` applies a [compaction preview](page-updates.md#compaction) as a person's body edit that leaves
`userCorrected` as it stood. It rechecks eligibility, refuses 409 `changed` when `bodyHash` of the stored body is not
the preview's, and needs a strictly shorter body, which skips the `sectionBodyChars` cap so an oversized imported
section can shrink. The panel sends the preview's memory revision.

`sectionKeep` also reads event statuses so it can drop retracted provenance when clearing `unsupported`. See
`parseMemoryEdit` and `applyPageEdit` for the page and section edit rules, and [Limitations](#limitations) for what a
rebuild or compaction keeps.

### The revert route

The tab's `revertStructuredMemoryChange` reads the page's current revision, then calls `POST .../revert`. The route uses
the edit route's admission order and fence. The route header owns `StructuredMemoryRevertAnswer`, the cap and refusals.

The route passes the stored page to `revertChange` in `server/src/prompt/memory/structured/pages.ts`, flags restored
evidence through `flagUnsupportedSections`, then commits through `store.memory.write`. See `revertChange` and
`revertGroup` for grouping, no-ops and the newest-first rule. `revertedSection` defines which marks come back, and
`laterEventCount` the notice's count. The new `revert` history entry is read by the writer's next input.

### The remove route

`POST .../events/remove` `{ revision, ids, orphans? }` deletes retracted events for good, the tab's
`removeStructuredMemoryEvents` from [Timeline's Manage view](read.md#pages-timeline-and-threads). With `orphans: true`
(the bulk orphan sweep; a boolean when present) the route skips each retracted event that still cites a stored message,
or the greeting while the chat has one, checked against the server's transcript in the write's step. It follows the edit
route's admission order and fence, and `removeRetractedEvents` in `server/src/prompt/memory/structured/reconcile.ts`
builds the change set: [what a removal takes away](lifecycle.md#retraction-and-edits) is the lifecycle guide's. The
route header owns the refusals, the count, and the adoption decline of a chat the removal empties, as
[the clear route](#the-clear-route) declines.

### Held candidates

`GET STRUCTURED_MEMORY_PATH/:characterId/:chatId` includes `heldCandidates` with the contents revision. The panel uses
`POST .../held` with that `revision`, an `action`, and the candidate `id` except when clearing all dismissed entries.
Promotion reuses a live page of the same type that shares a title or alias. Otherwise it creates a page with user naming
and keeps the proposal's reason as its first section when `useReason` is omitted or true. The section can cite the
latest event if it still exists. The same write removes the proposal. Dismiss, restore, remove, and `clearDismissed`
only change the held list.

### The clear route

`POST .../clear` `{ revision }` is a start over for a chat with no turn left to record, the tab's
`clearStructuredMemory` ([rebuild](rebuild.md#what-a-rebuild-keeps) owns when the press takes it). The route header owns
what the one write removes, the 409 `changed` while `rebuildCost` still finds a call, and the adoption decline. The
write passes `allowSceneRemoval` and `dropChapters`; runs remain in the Log.

### The restore route

`POST STRUCTURED_MEMORY_PATH/:characterId/:chatId/restore` gives an imported chat the records its file held, after the
whole shape check of `parseRestoredRecords`. `holdsRows` counts live records, trash and runs when deciding whether the
target is empty. Chapter rows and `memory_state` are outside that check. Its steps are in
[Chat files](lifecycle.md#chat-files).

### The Markdown package

`buildStructuredMemoryPackage` collects the contents and thread rounds at one revision, then renders and zips for
`downloadFile`. The builder's comment defines retries and the file set. The package takes live pages only.
`renderMemoryPage`, `renderMemoryTimeline`, `renderMemoryThreads` and `memoryPagePath` define the format and ordering.
See `StructuredMemoryResult` and `refusalOf` for failures and epoch handling.

[Package import](pages.md#the-import-route) reads those files back on the server. Metadata is authoritative, and line
counts bound text that holds headings, fences or `---`.

### A memory write

`store.memory.write(characterId, chatId, { epoch, baseRevision }, changes)` in `server/src/data/resourceStore.ts`
commits one declarative change set in its own synchronous transaction. After its epoch check,
`server/src/data/memoryStore.ts`'s synchronous `write` owns revision checks, validation, no-ops and write ordering; any
failure rolls back. Inherit and restore share this boundary. `dropChapters`, which only
[the clear route](#the-clear-route) passes, deletes the chat's chapters after a real write in the same transaction.
`copyChaptersFromChatId`, which only [the inherit route](lifecycle.md#copies-and-branches) passes, copies eligible
chapters in that transaction, so a failed copy rolls the records back too.

The write publishes nothing: the chat's revision and the change feed stay as they were, and a real write counts toward
snapshots like a checkpoint write.

### Chapter writes

Each `store.memory.chapters` mutation takes the caller's epoch and owns one synchronous transaction. It counts one store
write when rows change and leaves the memory revision unchanged. See `createChapterTables` for the `list`, `add`,
`replace`, `remove` and `copy` return values and validation.

- Add and replace recheck the event marks and claims at commit. Replace uses a fresh chapter ID so a stale removal of
  the replaced chapter leaves its successor alone.
- Cost preview and batch creation share `chapterUnits` and the store's `claimedEventIds`. Like chapter writes they honor
  ID claims in malformed stored chapters. [The chapter call](writer.md#the-chapter-call)
- [Inherit](lifecycle.md#copies-and-branches) copies eligible chapters in the record write's transaction
  ([A memory write](#a-memory-write)). A [rebuild swap](rebuild.md#what-a-rebuild-keeps) remaps, deletes or keeps them
  by mode.
- `reconcileChapters` deletes a chapter none of whose listed events still exists. A memory write that changes or removes
  events, a checkpoint load's `replace`, a swap, and each chapter add, replace, remove or copy run it in their
  transaction. A chapter that keeps one member stays.

## State

- A chat's records are events, pages, threads and runs. An event can cite transcript messages, the eligible solo
  greeting, or both. A recorded window has a receipt on its run. [Writer commits](writer.md#the-writer-task) also copy
  the receipt to eligible assistant messages.
- `MemoryEventDraft` is what the writer returns; `MemoryEvent` adds what code owns (id, sources, status, grade, repeat
  count). `MemoryRun.analysis` keeps the bounded draft before evidence checks and deduplication, so the log shows what
  the model said even when `eventId` names something else. `MemoryRun.receipt` holds what the run listed; a message's
  `generationInfo.memory` is its copy, or what the send said ([Receipts](read.md#receipts)).
- An event's `storyTime` is the writer's free `text`, an optional `ordinal`, and an optional `date` (`MemoryStoryDate`,
  `{ year?, month, day }`), asked for only when the recorded messages state it. Admission validates its calendar values;
  existing records can omit it. `parseStoryDate`, `formatStoryDate` and `isStoryDate` in `shared/structuredMemory.ts`
  define the shared contract.
- The writer computes event and knowledge grades as the sum of their axes, omitting `grade` without axes. A page can
  hold a person's grade without axes. `applyPageEdit` sets `gradeByUser` with that choice and clears it with the grade.
- A send's report is no record, but its codes are persisted: a character item's `slots` keep slot keys and
  `MEMORY_SLOT_OMISSION_REASONS` codes, never section text, and `eventsStatus` is one of `MEMORY_EVENTS_STATUSES`.
  `parseContextReport` reads reports without them and refuses malformed ones.
- `MemoryThread.reminder` lives in the record JSON and is accepted by `isThread` on restore. See
  [the edit route](#the-edit-route) for how it changes.
- `MemoryChapter` stores the synopsis and its event IDs and marks in story order. `isMemoryChapter` defines its field
  bounds and accepted shape.
- The chapter mark reads the event's JSON body so title, summary and date agree with coverage and story. The tab,
  `memoryChapterMark` and grouping share `storedStoryDate`.
- `memoryChapterUnits` gathers whole `memoryEventGroups` of loose, placed, unretracted events in story order into units
  of `size` to `2 * size - 1`, setting the newest `chapterRecentEvents` aside. A shorter tail closes only when the next
  event, set aside or not, already belongs to a chapter. Invalid dates count as absent.

### Run fields

- [Page updates](page-updates.md#state) owns patch ops, delta bounds, `pendingPatch`, `patchDeferred` and flush results.
- The Log can fall back to legacy `MemoryRun.stageModels` when stage usage is missing.
- `MemoryRun` and `MemoryRunUsage` define the optional run fields, among them `kind` (`MEMORY_RUN_KINDS`), `trigger`,
  `usage.stages` and the auxiliary `subject`. `isWriterRun` accepts an absent kind or `record` for replay, prompt
  pruning, pause and health, coverage, recorded language, and rebuild progress. Listings attach a kind only for known
  auxiliary rows. A `compact` run's subject names the page id and title, the heading and both lengths.
- `store.memory.appendRun` appends a settled auxiliary run under the current epoch, refusing writer or pending runs,
  retained prompts, duplicate ids, missing chats, and rebuild-held chats. It counts a snapshot write without moving an
  existing memory revision, chat revision, or feed. The first append creates `memory_state` at revision 1 so native
  snapshot admission remains valid. Descending run cursors continue through older rows after an append.

### Memory tables

The tables sit in `data/resources.sqlite`, keyed by the chat's incarnation `chats.seq` with `ON DELETE CASCADE`, so a
deleted and recreated chat inherits nothing. Routes still address a chat by `(characterId, chatId)`. The four record
tables and `memory_state` are created when missing without a version change. They form an optional snapshot group, like
the [checkpoint tables](../server-resources.md#checkpoint-tables). A snapshot from before them restores with none, a
partial group is refused, and a full one is checked and restored. [A rebuild's staged tables](rebuild.md#state) are not
of the group: no walk reads them.

- `memory_state` (`chatSeq` primary key, `revision`, `adoptionDeclined`, `heldCandidates`) stores the chat's memory
  revision, [a person's decline](lifecycle.md#the-adoption-choice), and a bounded JSON list of held candidates. An
  existing chat with no row is at revision 0. A change to either field moves the revision.
- `openChatSchema` adds missing state columns. `MEMORY_TABLES_SQL` supplies the same defaults for newly created stores.
  The native snapshot walk accepts older layouts, defaulting a missing decline to 0 and a missing candidate list to
  `[]`. A chat checkpoint load keeps the current decline and held candidates.
- `memory_event_sources` and `memory_staged_event_sources` map `(chatSeq, messageId)` to citing events for
  `readContents`' `citing`. Derived, outside the group: event-write triggers keep them, an older build's too;
  `openChatSchema` backfills them.
- `memory_chapters` belongs to the chat incarnation and sits outside the memory snapshot group. Its table definition is
  `MEMORY_CHAPTERS_SQL`. The native snapshot walk checks its rows as an optional group of their own
  (`walkMemoryChapters`) and a native restore installs them; a snapshot without the table restores none. The
  upstream-compatible export omits them. See [Limitations](#limitations) for what other copies carry.
- `memory_run_rollups` (`chatSeq` primary key, `data`) holds a chat's usage totals of evicted run receipts.
  `openMemoryRollups` creates it on first use. `pruneRunReceipts` rolls up older settled runs beyond `maxRunReceipts`
  (500). It protects pending runs, the latest writer retry and recorded writer run, the five latest recorded or failed
  writer runs, `retryable` or `active` runs, and ids in chat metadata or a `pendingPatch.runId`.
- Writes with runs, `appendRun`, a prompt prune and `replace` run the receipt prune. `replace`, and a clear or run
  removal that leaves the chat with no run, delete the rollup. The native snapshot walk validates and restores rollups.
- `memory_pages` (`type`, `title`), `memory_events` (`title`, `status`, `createdRevision`), `memory_threads` (`title`,
  `state`), `memory_runs` (`result`): each with `seq` autoincrement, `chatSeq`, `id`, and `data`, the whole record as
  stored JSON, unique `(chatSeq, id)`. Sections stay embedded in the page's row.
- `seq` is storage order, not message order; an update keeps it, because upserts never use `INSERT OR REPLACE`. The four
  live record tables have a `(chatSeq, seq)` index (`MEMORY_ROUND_INDEXES_SQL`), made at open and outside the snapshot
  layout, so a cursor round sorts nothing.
- `createRecordSet` makes the same `<table>_chat_seq` index on the four staged tables at every open, existing stores
  included, so staged `ORDER BY seq` reads sort nothing either. It adds partial run indexes for prompt pruning and
  writer status. The writer indexes' names end in a hash of the auxiliary kinds their predicate excludes, and opening
  drops other `_writer_` indexes, so a new kind rebuilds them once.
- A native restore keeps the memory revisions and stored `data`. `walkMemorySnapshot` derives listed columns from the
  record, even if a source column differs. `createMemoryStagingSink` and `copyStagedMemory` preserve storage order while
  assigning fresh record sequences and mapping chats to their live incarnations.

## Coupling

- `chatMemoryAlgorithm` in `shared/chatMemory.ts` resolves a chat's explicit mode or the global legacy settings.
  Switching modes changes the send and projection readers while the stored records remain available through the panel
  routes. [Selection in assemblePrompt](../memory.md#selection-in-assembleprompt)

- The tables follow the [epoch rules](../server-resources.md#epoch-and-response-rules) and the
  [native snapshot walk](../server-backups.md#snapshots-and-restore). The export's walk of them is
  [projection](projection.md#the-upstream-export)'s.
- A whole-chat `replace` keeps `chats.seq` and the live memory revision. It advances the chat's source generation, which
  background tasks and in-job recording check before writing. A checkpoint load can replace the memory rows in its
  transaction. [A checkpoint](lifecycle.md#a-checkpoint)
- Route answers are shared types since tab code never imports `server/`; each answers with `satisfies`, so a drifting
  store type fails `pnpm check`.
- `app.ts` admits the routes as resource handlers: tracked, refused during shutdown, and `no-store`. `ROUTE_TEMPLATES`
  in `shared/diagnostics.ts` lists each route.

## Invariants

- Server code writes the tables only through `store.memory`, synchronously, after the task's or route's fence check. The
  exceptions are a restore's staged writer and install copy, a checkpoint load's `tx.restoreMemory`, in the load's
  transaction under its writer lease, a [chat history](../chat-history.md) restore's `tx.restoreMemory` in its create
  transaction, and `reconcileMessageChanges`, which holds no fence
  ([Retraction and edits](lifecycle.md#retraction-and-edits)). A rebuild writes
  [staged tables of its own](rebuild.md#a-run), and its swap is one `write`.
- A route writes a closed edit applied to the record as stored ([the edit route](#the-edit-route)), or on
  [the inherit route](lifecycle.md#copies-and-branches) the records it builds from the source chat, or on
  [the adopt route](lifecycle.md#adopting-hypav3-summaries) the events it builds from the chat's summaries, or on the
  decline route a held chat's decline. [The restore route](#the-restore-route) and
  [the import route](pages.md#the-import-route) alone write records the tab sent: for a chat with no rows, after
  `parseRestoredRecords`.
- [The remove](#the-remove-route) and [clear](#the-clear-route) routes take ids or nothing and write a removal the route
  works out from the stored records.
- Native snapshot admission accepts rows a live write can leave. A record needs its chat's `memory_state` row, and
  `checkMemoryRow` bounds its `createdRevision` by that state. A state row can stand alone, and multiple events can
  share a creation revision. Validation failures are `ResourceValidationError` before the install.
- A memory revision is a token, `<epoch>:<chatSeq>:<revision>`, never a bare number: a chat recreated under the same ids
  restarts at 0, and only the token's `seq` tells the two apart. `readContents` and `readRecord` both answer one.
- A stale record write is refused whole. A retry requires a fresh revision. The store performs no field merge.
- `createdRevision` is the store's: the committing revision on insert, the stored value on update, whatever the input
  held. A caller holds an opaque token, so a write takes `MemoryEventWrite`.
- Every stored record must fit `MAX_READ_RESPONSE_BYTES`, including all of a page's embedded sections. Individual input
  limits such as `sectionBodyChars` also apply to edits. The round budget can serve an oversized first row and charges
  the stored representation. See [Limitations](#limitations) for the difference between stored and re-serialized bytes.
- Table-of-contents statements never return `data`; `octet_length(data)` takes the size from the row's header. The
  events listing reads `data`, in SQLite, for a row's `pendingPatch` mark; runs read their `kind`. An event has the mark
  when SQLite reads the field as an object, and text its JSON functions reject has none. Column values come from the
  serialized record, so `toJSON` cannot make a column disagree with `data`.
- Native snapshot and checkpoint admission use `checkMemoryRow` for row constraints and keep the JSON verbatim.
  `/restore` and Markdown import validate full record shapes with `parseRestoredRecords`. In particular, native rows can
  hold non-object `sources` elements that those routes refuse. Coverage uses `storedMemorySources` to skip them.
- A package path never holds a raw id: a resource id may hold `/`, so the id part is `encodeURIComponent` with `*` also
  encoded. It alone makes a path unique; the title part is display.
- `structuredMemory` and every value in the module's `const` lists are persisted: never rename one (repository invariant
  D5). A new value is added to its list.
- Event status is `active`, `retracted`, or `stale`. Unfinished recording lives on the run and the receipt: a failed
  first recording commits no event, and a failed re-record leaves the committed event in place until its replacement
  succeeds.
- Tab and server hash anchors by the stored hash version. See `messageSourceHash` and `memorySourceHashFields`. The chat
  store's `rewritten` notice stays raw, and the [memory reaction](lifecycle.md#retraction-and-edits) applies
  stored-version and speaker-change rules.
- A `MemoryUnanchoredSource` forces its event `stale` until a person keeps it. See `MemorySource` for the distinction
  from a known anchor whose message disappears. A run's window holds only anchored sources.
- A solo chat's greeting is cited apart from the message sources: `MemoryEvent.greeting` and `MemoryRun.greeting`, a
  `MemoryGreetingSource` (`fmIndex`, the effective index `greetingIndex` reads, and `hash`). It is no `MemorySource`, so
  the reverse source tables, reconciliation, page sections, and adoption's memo lookup stay message-only, and a record
  without it reads as before.
- Server `greetingSourceHash` and tab `memoryGreetingHash` share `memoryGreetingHashFields` on the stored, unexpanded
  text, so markup and a changing CBS value leave the hash stable. `memoryChatGreeting` selects the eligible greeting and
  `greetingCited` checks its identity.
- Normalize stored greeting citations with `storedMemoryGreeting`, including in raw runs. The same shape applies to
  `greetingKept`. `parseRestoredRecords` refuses malformed values for either field.
- A greeting citation covers whether or not it still matches: `coveredMessages` lets the greeting leave the prompt once
  an active, unsuppressed event cites one. `greetingCited` decides only the panel's changed label (where a matching
  `greetingKept` also hides it) and the evidence lane, which excerpts a dropped greeting under
  `MEMORY_GREETING_EVIDENCE_ID` (`.`, never a message id) only for a matching recorded citation.
- A history entry's `before` pairs its body with its provenance and sources so a revert restores them together. See
  `MemoryPageHistoryEntry` for how history represents section and whole-page changes.
- A character section's `heading` holds a `CHARACTER_SECTION_SLOTS` key. A stored page can lack a slot until a patch
  adds it. See `MemorySection` and `applyPageEdit` for heading rules.
- `MemoryPage.namedByUser` marks a title or alias list a person chose with a [page tool](pages.md#rename-and-aliases);
  absent means the writer's naming.

## Recipes

- A new persisted record field: add it to the shape in `shared/structuredMemory.ts`, optional unless every stored record
  will have it, give it [a check](lifecycle.md#recipes) in `structured/restore.ts`, and extend this guide's contract.
- A new closed value: append to its `const` list; a validator reads the list, so it follows.
- A new column: `CREATE TABLE IF NOT EXISTS` never extends a table, so it needs its own migration in `openChatSchema`
  and the `CREATE` too, and `MEMORY_TABLE_COLUMNS` matches exactly, so the walk must also take a snapshot of the old
  layout. `adoptionDeclined` shows all of it, and [its rollback cost](#limitations) applies again. Read a new listed
  field through `json_extract` over `data` first when that is enough.

## Tests

- `shared/structuredMemory.test.ts` exercises the shared contract on plain records.
- `server/src/tests/memoryStore.test.ts` checks real writes, rollback, auxiliary append, writer isolation, and run
  summaries. `memoryStore.history.test.ts` covers chapters, citations, staged rebuilds, and historical rows.
  `storageGc.test.ts` "Structured Memory bounds..." covers the receipt cap and rollups, orphan chapter removal, and Page
  Trash accounting.
- `server/src/tests/restoreStage.test.ts` drives a crafted source through the real staging and install.
  `backups.chats.test.ts` drives the snapshot and archive routes. Both take their records from
  `tests/memoryFixtures.ts`.
- `server/src/tests/structuredMemoryRoutes*.test.ts` drives the routes on a real app, seeded through a second store on
  the same file, since the app does not export its own. A frozen `Date` holds the rate limit window.
- `src/ts/process/structuredMemory.test.ts` runs in Node with `authFetch` scripted. It dynamically imports
  `parseMemoryPackage` by computed path, keeping the server module graph out of the client type check, and round-trips
  the tab's rendered files through that parser. It cannot use `testSupport.ts`: a `src/` test puts its imports under the
  root `tsconfig.json`, where the server routes do not type-check.
- `server/src/prompt/memory/structured/edits.test.ts` drives the edit rules with plain records. See
  `structuredMemoryRoutes*.test.ts` for the real fence and restore maintenance harnesses.
- `src/lib/Others/StructuredMemory/TimelineTab.test.ts` controls edit and reread timing with scripted route replies and
  fake timers. See [read](read.md#tests) for the panel and [lifecycle](lifecycle.md#tests) for the adoption flow.
- Focused command:
  `pnpm --silent test:agent structuredMemory memoryStore restoreStage backups edits TimelineTab storageGc`. No dedicated
  `slow` or `e2e` cases. The archive record cap case in `backups.test.ts` is tagged `slow`.

## Known Hazards

### Limitations

- Stage counts use the chat's main-model tokenizer. See [writer accounting](writer.md#run-accounting) for the measured
  quantities. Decision: Structured Memory Writer Cost D23.
- Chapters are local display data. A chat file and its restore, an import, the Markdown package, a checkpoint and a chat
  history capture do not carry them; a native snapshot or backup restore and an inherit do. Prompt construction and the
  HypaV3 projection read the underlying memory records. Decision: owner, 2026-11-18.
- The `adoptionDeclined` column costs a rollback. Builds before it refuse later snapshots whole
  (`invalid memory table columns`), even without a decline. They open and write upgraded live databases, but then refuse
  their own snapshots because those include the column. Their upstream export reads no memory events, so a chat needing
  the projection exports as `memory-unreadable`. They ignore declines and can record or adopt despite one. Decision:
  Structured Memory slice 6c, archive.
- Native snapshot and checkpoint rows keep their original JSON. Read rounds charge the stored bytes and re-serialize the
  response (three to five times larger for crafted numbers). Measuring each record cost about 18% of a `/package` round.
  See [Gotchas](#gotchas) for sparse event fields. Decision: owner, 2026-11-12 and 2026-11-24.
- The package holds no runs and no page history. Decision: Structured Memory slice 1d, archive.
- A round is bounded but the tab holds the whole package, and `zipSync` runs on the main thread. The table of contents
  has no budget of its own: it grows with the record count and the titles. Decision: Server Byte Budgets D2, archive.
- A `sectionKeep` without `preserve` adds no protection. A regular rebuild drops an unmarked section on a page that
  lacks `reshaped`. With `preserve` the section is `userCorrected`, so a regular rebuild keeps it and compaction skips
  it until the writer replaces the text or a person releases the mark. A fresh rebuild discards both kinds. A person's
  body edit still keeps `unsupported`. Decision: owner, 2026-11-10.
- A page's creation cannot be reverted: that would delete the page and everything citing it. Decision: Structured Memory
  slice 7b, archive.
- Two reverts newest first and then a branch cut between them keep the older entry's `revertedBy`, though the cut
  brought its text back: the badge is wrong and the entry cannot be undone, and the writer is told nothing, since its
  list comes from the `revert` entries the cut dropped. Decision: Structured Memory slice 7b, archive.

### Gotchas

- The limits are starting values. Only `keyLinesPerEvent`, `pageCandidates`, `consecutiveFailures`, `axisMax`,
  `gradeMax`, `importantEventGrade`, and `dedupeSimilarity` are design numbers.
- Native rows can lack `storyTime`, `keyLines`, or `participants` or carry an invalid date. Use the missing-field
  handling in `eventBody`, `eventVectorTexts` and `remappedEvent`, and `storedStoryDate` for dates.
  `memoryEventHasReadableFields` gates send-side coverage, retrieval, vector warming and recording. Panel coverage
  instead reads selected fields and normalizes citations without filtering whole events on that predicate.
- Page Trash has no automatic expiry. `store.memory.pruneTrash` (the trash prune route) checks the epoch, base revision,
  and rebuild like a write; `pruneTrashedPages` checks none and has no caller outside its tests.
