# Structured Memory Store: Tables, Writes, Chapters, Receipts

## Scope

- Owns the memory tables and their open-time migrations, the `store.memory` write and `store.memory.chapters`
  transactions, the run receipt cap and rollups, and native snapshot admission of memory rows.
- See [records](records.md) for record and chapter shapes, the read and edit routes, the tab's client and the Markdown
  package, [rebuild](rebuild.md#state) for the staged tables, and [server resources](../server-resources.md) for
  database transactions, snapshots and epochs. Follow [the area index](README.md) for the other Structured Memory tasks.

## Files

- `server/src/data/memory/schema.ts` owns the shared memory table, column, chapter, event-source, rebuild/staging,
  rollup, and index SQL definitions (`MEMORY_TABLES_SQL`, `MEMORY_REBUILD_TABLES_SQL`, `MEMORY_EVENT_SOURCES_SQL`,
  `MEMORY_CHAPTERS_SQL`, `MEMORY_ROUND_INDEXES_SQL`, `MEMORY_TABLES`, `MEMORY_RECORD_TABLES`, `MEMORY_STAGED_TABLES`,
  `MEMORY_TABLE_COLUMNS`, `openMemoryRollups`, `snapshotRunIndexesSql`).
- `server/src/data/memoryStore.ts` re-exports `MEMORY_RECORD_TABLES`, `openMemoryRollups`, and `snapshotRunIndexesSql`
  and owns `createMemoryTables`, `checkMemoryRow`, `readKindPage`, `appendRun`, `summarizeRuns`, `pruneRunReceipts`,
  `createChapterTables`, `walkMemorySnapshot`, and the source hashes.
- `server/src/data/chatStore.ts` embeds the schema SQL in `CHAT_OPEN_SCHEMA_SQL` and runs the open-time migrations in
  `openChatSchema`. `server/src/data/resourceStore.ts` supplies the `store.memory` transaction and epoch boundary.

## Flows

### A memory write

`store.memory.write(characterId, chatId, { epoch, baseRevision }, changes)` in `server/src/data/resourceStore.ts`
commits one declarative change set in its own synchronous transaction. After its epoch check,
`server/src/data/memoryStore.ts`'s synchronous `write` owns revision checks, validation, no-ops and write ordering; any
failure rolls back. Inherit and restore share this boundary. `dropChapters`, which only
[the clear route](records.md#the-clear-route) passes, deletes the chat's chapters after a real write in the same
transaction. `copyChaptersFromChatId`, which only [the inherit route](lifecycle.md#copies-and-branches) passes, copies
eligible chapters in that transaction, so a failed copy rolls the records back too.

The write publishes nothing: the chat's revision and the change feed stay as they were, and a real write counts toward
snapshots like a checkpoint write.

### Chapter writes

The `store.memory.chapters` mutations (`add`, `replace` and `remove`) each take the caller's epoch and own one
synchronous transaction. They count one store write when rows change and leave the memory revision unchanged. See
`createChapterTables` for return values and validation.

- Add and replace recheck the event marks and claims at commit. Replace uses a fresh chapter ID so a stale removal of
  the replaced chapter leaves its successor alone.
- Cost preview and batch creation share `chapterPlan` and `plannedUnits`. The store's `claimedEventIds` accounts for
  claims even in malformed stored chapters. TEMP triggers maintain `memory_chapter_claims` on this connection.
  `refreshClaims` rebuilds it after an external commit.
- `makeChapters` in `server/src/prompt/memory/structured/chapters.ts` uses
  `readRevision(chaId, chatId, { chapters: true })` with the chat revision and group size to decide when to replan. This
  adds a connection and chapter change stamp to the memory token for internal comparisons only. See
  [the chapter call](writer.md#the-chapter-call).
- [Inherit](lifecycle.md#copies-and-branches) runs the table's `copy` in the `store.memory.write` transaction
  ([A memory write](#a-memory-write)). A [rebuild swap](rebuild.md#what-a-rebuild-keeps) remaps, deletes or keeps them
  by mode.
- `reconcileChapters` deletes a chapter none of whose listed events still exists. A memory write that changes or removes
  events, a checkpoint load's `replace`, a swap, and each chapter add, replace, remove or copy run it in their
  transaction. A chapter that keeps one member stays.

## State

### Memory tables

The tables in `data/resources.sqlite` use `chats.seq` with `ON DELETE CASCADE`, so a recreated chat inherits nothing.
Routes address chats by `(characterId, chatId)`. Opening a store creates missing tables without a version change. The
record tables have an autoincrement `seq`, a unique `(chatSeq, id)` pair, listed fields and `data` (the whole record as
JSON).

- `memory_state` (`chatSeq` primary key, `revision`, `adoptionDeclined`, `heldCandidates`) stores the chat's memory
  revision, [a person's decline](lifecycle.md#the-adoption-choice), and a bounded JSON list of held candidates. A change
  to either field moves the revision.
- `openChatSchema` adds missing state columns. `MEMORY_TABLES_SQL` supplies the same defaults for newly created stores.
  The native snapshot walk accepts older layouts, defaulting a missing decline to 0 and a missing candidate list to
  `[]`. A chat checkpoint load keeps the current decline and held candidates.
- `memory_event_sources` and `memory_staged_event_sources` map `(chatSeq, messageId)` to citing events for
  `readContents`' `citing`. Derived, outside the group: event-write triggers keep them, an older build's too;
  `openChatSchema` backfills them.
- `memory_chapters` belongs to the chat incarnation and sits outside the memory snapshot group. Its table definition is
  `MEMORY_CHAPTERS_SQL`. The native snapshot walk checks its rows as an optional group of their own
  (`walkMemoryChapters`) and a native restore installs them; a snapshot without the table restores none. The
  upstream-compatible export omits them. See [Limitations](records.md#limitations) for what other copies carry.
- `seq` records storage order. Upserts keep it. `MEMORY_ROUND_INDEXES_SQL` and `createRecordSet` install
  `(chatSeq, seq)` indexes for cursor reads. `createRecordSet` also maintains partial run indexes on live and staged
  tables. A new auxiliary kind changes the writer indexes' name hash and the next open rebuilds them.
- `memoryStateLayout` accepts all or none of `memory_state`, `memory_pages`, `memory_events`, `memory_threads` and
  `memory_runs` (`MEMORY_TABLE_COLUMNS`). `walkMemoryFacts` checks `memory_facts` separately, so older snapshots without
  it restore empty facts. [Staged rebuild records](rebuild.md#state) stay out of the native restore.
- A native restore keeps the memory revisions and stored `data`. `walkMemorySnapshot` derives listed columns from the
  record, even if a source column differs. `createMemoryStagingSink` and `copyStagedMemory` preserve storage order while
  assigning fresh record sequences and mapping chats to their live incarnations.

### Receipts and rollups

- `store.memory.appendRun` accepts settled auxiliary runs without prompts outside a rebuild. It counts a snapshot write
  without moving the chat revision, feed or an existing memory revision. When absent, `memory_state` starts at
  revision 1. A missing or trashed chat is refused with a conflict before anything is inserted, pruned or counted.
  Descending run cursors still reach older rows.
- `pruneRunReceipts` retains `maxRunReceipts` (default 500) **in addition to** protected rows. Those include pending,
  `retryable` or `active` runs, the latest writer retry and recorded writer run, the five latest recorded or failed
  writer runs, and IDs in chat metadata or `pendingPatch.runId`.
- `prepareReceiptProtection` reads `chatMetadata.meta` and reuses one scan for identical text up to 64 KiB. TEMP
  triggers maintain patch candidates for the last chat checked over the cap. Switching chats or another connection's
  commit requires a fresh scan.
- Writes with runs, `appendRun`, a prompt prune and `replace` trigger receipt pruning. `openMemoryRollups` creates
  `memory_run_rollups` to hold usage totals for evicted runs by chat. `replace` resets prior totals, as does a clear or
  run removal leaving no run. Native snapshots preserve rollups. Their evicted count also supplies the
  [Log's `logGeneration`](records.md#log-and-health).

### Health reads

- `readHealth` and `readContentsHealth` share `liveHealth`. Stored bytes of live pages, events, facts and runs determine
  whether the scan fits. It counts `unsupportedFacts` separately from `unsupportedSections`, which includes unsupported
  relationships and entries. Contents collects flagged and over-budget page IDs (`overBudgetPages`) in the same scan.
  When only the pages fit, it calls `readUnsupportedPages` and `readOverBudgetPages` for those IDs.
- Both page queries skip scalar elements in `$.sections`, `$.relationships` and `$.entries` preserved by native
  restores. Relationships and entries must be arrays. Only prose section bodies count toward `overBudgetSections`.

## Coupling

- The tables follow the [epoch rules](../server-resources.md#epoch-and-response-rules) and the
  [native snapshot walk](../server-backups.md#snapshots-and-restore). The export's walk of them is
  [projection](projection.md#the-upstream-export)'s.
- A whole-chat `replace` keeps `chats.seq` and the live memory revision. It advances the chat's source generation, which
  background tasks and in-job recording check before writing. A checkpoint load can replace the memory rows in its
  transaction. [A checkpoint](lifecycle.md#a-checkpoint)
- The records guide's [read routes](records.md#the-read-routes) and [edit route](records.md#the-edit-route) read and
  write through `store.memory`.

## Invariants

- Keep the SQL in `pageHealth` aligned with `memorySectionOverBudget` in `shared/structuredMemory.ts`. Character
  `identity` uses `MEMORY_CHARACTER_IDENTITY_BUDGET` (600, matching the analysis preview). Other headings use
  `MEMORY_SECTION_BUDGETS`. SQLite counts code points and JavaScript counts UTF-16 units, so the advisory badge can
  disagree for astral characters near the limit.
- Server code writes the tables only through `store.memory`, synchronously, after the task's or route's fence check. The
  exceptions are a restore's staged writer and install copy, a checkpoint load's `tx.restoreMemory`, in the load's
  transaction under its writer lease, a [chat history](../chat-history.md) restore's `tx.restoreMemory` in its create
  transaction, and `reconcileMessageChanges`, which holds no fence
  ([Retraction and edits](lifecycle.md#retraction-and-edits)). A rebuild writes
  [staged tables of its own](rebuild.md#a-run), and its swap is one `write`.
- Native snapshot admission accepts rows a live write can leave. A record needs its chat's `memory_state` row, and
  `checkMemoryRow` bounds its `createdRevision` by that state. A state row can stand alone, and multiple events can
  share a creation revision. Each chat can have at most one run rollup. Validation failures are
  `ResourceValidationError` before the install.
- A memory revision is a token, `<epoch>:<chatSeq>:<revision>`, never a bare number: a chat recreated under the same ids
  restarts at 0, and only the token's `seq` tells the two apart. `readContents` and `readRecord` both answer one.
- A stale record write is refused whole. A retry requires a fresh revision. The store performs no field merge.
- `createdRevision` is the store's (`MemoryEventWrite`): the committing revision on insert, the stored value on update,
  whatever the input held.
- Every stored record must fit `MAX_READ_RESPONSE_BYTES`, including all of a page's embedded sections. Individual input
  limits such as `sectionBodyChars` also apply to edits. The round budget can serve an oversized first row and charges
  the stored representation. See [Limitations](#limitations) for the difference between stored and re-serialized bytes.
- Contents listings omit `data`. SQLite takes `octet_length(data)` from the row header and reads JSON for event
  `pendingPatch` (objects only), run `kind` and fact `believes` and `suppressed` flags. Unparseable JSON leaves these
  marks absent. Listed columns come from the serialized record so `toJSON` cannot make them disagree with `data`. Use
  `readKindPage` for a single kind's IDs and sizes without JSON parsing.
- Native snapshot and checkpoint admission use `checkMemoryRow` for row constraints and keep the JSON verbatim.
  `/restore` and Markdown import validate full record shapes with `parseRestoredRecords`. In particular, native rows can
  hold non-object `sources` elements that those routes refuse. Coverage uses `storedMemorySources` to skip them.

## Recipes

- A new column: `CREATE TABLE IF NOT EXISTS` never extends a table, so it needs its own migration in `openChatSchema`
  and the `CREATE` too, and `MEMORY_TABLE_COLUMNS` matches exactly, so the walk must also take a snapshot of the old
  layout. `adoptionDeclined` shows all of it, and [its rollback cost](#limitations) applies again. Read a new listed
  field through `json_extract` over `data` first when that is enough.
- When changing partial run indexes, check `snapshotRunIndexesSql` against the reference schema in `resourceStore.ts`.
  Restore checks expressions against current and previously shipped definitions.

## Tests

- Focused command: `pnpm --silent test:agent memorySchema memoryStore restoreStage backups storageGc`. No dedicated
  `e2e` cases. The archive record cap case in `backups.test.ts` is tagged `slow`.
- `server/src/tests/memorySchema.test.ts` checks memory schema DDL, descriptor/column parity, re-export identity,
  citation triggers, partial run indexes, and open-time upgrades. `server/src/tests/memoryStore.test.ts` checks real
  writes, rollback, auxiliary append, writer isolation, and run summaries. `memoryStore.history.test.ts` covers
  chapters, citations, staged rebuilds, and historical rows. `storageGc.test.ts` "Structured Memory bounds..." covers
  the receipt cap and rollups, orphan chapter removal, and Page Trash accounting.
- `server/src/tests/restoreStage.test.ts` drives a crafted source through the real staging and install.
  `backups.chats.test.ts` drives the snapshot and archive routes. Both take their records from `memoryFixtures.ts`.
- `memoryStoreHarness.ts` gives the two `memoryStore` test files file-backed stores, a read-only reader, feed events and
  a frozen `Date`.

## Known Hazards

### Limitations

- The `adoptionDeclined` column costs a rollback. Builds before it refuse later snapshots whole
  (`invalid memory table columns`), even without a decline. They open and write upgraded live databases, but then refuse
  their own snapshots because those include the column. Their upstream export reads no memory events, so a chat needing
  the projection exports as `memory-unreadable`. They ignore declines and can record or adopt despite one. Decision:
  Structured Memory slice 6c, archive.
- Native snapshot and checkpoint rows keep their original JSON. Read rounds charge the stored bytes and re-serialize the
  response (three to five times larger for crafted numbers). Measuring each record cost about 18% of a `/package` round.
  See [Gotchas](records.md#gotchas) for sparse event fields. Decision: owner, 2026-11-12 and 2026-11-24.

### Gotchas

- `store.memory.pruneTrashedPages` checks no epoch, base revision or rebuild and has no caller outside its tests.
  [The trash](pages.md#the-trash) prune route uses `pruneTrash`.
