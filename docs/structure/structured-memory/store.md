# Structured Memory Store: Tables, Writes, Chapters, Receipts

## Scope

- Owns the memory tables and their open-time migrations, the `store.memory` write and `store.memory.chapters`
  transactions, the run receipt cap and rollups, and native snapshot admission of memory rows.
- See [records](records.md) for record and chapter shapes, the read and edit routes, the tab's client and the Markdown
  package, [rebuild](rebuild.md#state) for the staged tables, and [server resources](../server-resources.md) for
  database transactions, snapshots and epochs. Follow [the area index](README.md) for the other Structured Memory tasks.

## Files

- `server/src/data/memoryStore.ts` owns `createMemoryTables`, `checkMemoryRow`, `readKindPage`, `appendRun`,
  `summarizeRuns`, `pruneRunReceipts`, `openMemoryRollups`, `createChapterTables`, `walkMemorySnapshot`, and the source
  hashes. `server/src/data/chatStore.ts` declares `MEMORY_TABLES_SQL`, `MEMORY_CHAPTERS_SQL`, and
  `MEMORY_ROUND_INDEXES_SQL`. `server/src/data/resourceStore.ts` supplies the `store.memory` transaction and epoch
  boundary.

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

- `store.memory.appendRun` appends a settled auxiliary run under the current epoch. Its body owns the refusals, a
  rebuild-held chat among them. It counts a snapshot write without moving an existing memory revision, chat revision, or
  feed. The first append creates `memory_state` at revision 1 so native snapshot admission remains valid. Descending run
  cursors continue through older rows after an append.

### Memory tables

The tables sit in `data/resources.sqlite`, keyed by the chat's incarnation `chats.seq` with `ON DELETE CASCADE`, so a
deleted and recreated chat inherits nothing. Routes still address a chat by `(characterId, chatId)`. The five record
tables (`memory_pages`, `memory_events`, `memory_threads`, `memory_facts`, `memory_runs`) and `memory_state` are created
when missing without a version change. The four core record tables and `memory_state` form the required snapshot group,
while `memory_facts` forms an optional snapshot group (`walkMemoryFacts`) so older snapshots lacking it restore cleanly
with empty facts; a partial group is refused. [A rebuild's staged tables](rebuild.md#state) are not of the group: no
walk reads them.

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
- `memory_run_rollups` (`chatSeq` primary key, `data`) holds a chat's usage totals of evicted run receipts.
  `openMemoryRollups` creates it on first use. `pruneRunReceipts` rolls up older settled runs beyond `maxRunReceipts`
  (500). It protects pending runs, the latest writer retry and recorded writer run, the five latest recorded or failed
  writer runs, `retryable` or `active` runs, and ids in chat metadata or a `pendingPatch.runId`.
- TEMP triggers maintain patch candidates for the last chat checked over the cap. A chat switch or external commit
  rebuilds them. One metadata walk is reusable for identical stored text up to 64 KiB.
- Writes with runs, `appendRun`, a prompt prune and `replace` run the receipt prune. `replace`, and a clear or run
  removal that leaves the chat with no run, delete the rollup. The native snapshot walk validates and restores rollups.
- `MEMORY_TABLE_COLUMNS` lists the columns of `memory_state`, `memory_pages`, `memory_events`, `memory_threads` and
  `memory_runs`. `walkMemoryFacts` checks the optional `memory_facts` layout separately. Each of the five record tables
  has an autoincrement `seq`, `chatSeq`, `id`, listed fields and `data` (the whole record as JSON), with a unique
  `(chatSeq, id)` pair.
- `readHealth` and `readUnsupportedPages` scan the page's embedded `$.sections`, `$.relationships` and `$.entries` for
  `unsupported` flags. `readHealth` also counts `unsupportedFacts` on `memory_facts`. `readContentsHealth` collects
  flagged page IDs in the same scan as the counts. When the combined charge exceeds the cap but live pages alone fit,
  contents uses `readUnsupportedPages` for those IDs.
- `seq` is storage order, not message order; an update keeps it, because upserts never use `INSERT OR REPLACE`.
  `MEMORY_ROUND_INDEXES_SQL` and `createRecordSet` make the `(chatSeq, seq)` and partial run indexes on the live and
  staged tables at every open, outside the snapshot layout, so a cursor round sorts nothing. A new run kind changes the
  writer indexes' name hash, and the next open rebuilds them once.
- A native restore keeps the memory revisions and stored `data`. `walkMemorySnapshot` derives listed columns from the
  record, even if a source column differs. `createMemoryStagingSink` and `copyStagedMemory` preserve storage order while
  assigning fresh record sequences and mapping chats to their live incarnations.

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

- Health's `unsupportedSections` includes unsupported structured entries and relationships. `readUnsupportedPages` finds
  all three forms. Both readers skip non-object elements, which a native restore can preserve. Entry scans also check
  JSON validity and array shape.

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
- Table-of-contents statements never return `data`; `octet_length(data)` takes the size from the row's header. The
  events listing reads `data`, in SQLite, for a row's `pendingPatch` mark; runs read their `kind`. An event has the mark
  when SQLite reads the field as an object, and text its JSON functions reject has none. Column values come from the
  serialized record, so `toJSON` cannot make a column disagree with `data`.
- Native snapshot and checkpoint admission use `checkMemoryRow` for row constraints and keep the JSON verbatim.
  `/restore` and Markdown import validate full record shapes with `parseRestoredRecords`. In particular, native rows can
  hold non-object `sources` elements that those routes refuse. Coverage uses `storedMemorySources` to skip them.

## Recipes

- A new column: `CREATE TABLE IF NOT EXISTS` never extends a table, so it needs its own migration in `openChatSchema`
  and the `CREATE` too, and `MEMORY_TABLE_COLUMNS` matches exactly, so the walk must also take a snapshot of the old
  layout. `adoptionDeclined` shows all of it, and [its rollback cost](#limitations) applies again. Read a new listed
  field through `json_extract` over `data` first when that is enough.

## Tests

- Focused command: `pnpm --silent test:agent memoryStore restoreStage backups storageGc`. No dedicated `e2e` cases. The
  archive record cap case in `backups.test.ts` is tagged `slow`.
- `server/src/tests/memoryStore.test.ts` checks real writes, rollback, auxiliary append, writer isolation, and run
  summaries. `memoryStore.history.test.ts` covers chapters, citations, staged rebuilds, and historical rows.
  `storageGc.test.ts` "Structured Memory bounds..." covers the receipt cap and rollups, orphan chapter removal, and Page
  Trash accounting.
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
