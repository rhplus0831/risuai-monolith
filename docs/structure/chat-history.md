# Chat History

## Scope

- Owns the chat history: dated, content-addressed captures of single chats in `save/data/chat-history.sqlite`, a file of
  its own beside the resource store, and the store that writes, lists, reads back, pins, and deletes them.
- A capture comes back only as a chat file envelope; nothing here writes the resource store.
- Neighbors: [server resources](server-resources.md) owns the resource store, the chat tables, and the checkpoint pages
  whose cutting rule captures share. [Structured memory](structured-memory/README.md) owns the record tables a capture
  reads. Whole-store snapshots and archives belong to [server backups](server-backups.md); the history is in neither.
  The chat file envelope and its import belong to [chat store](chat-store.md).

## Files

- `server/src/data/chatHistoryStore.ts`: `createChatHistoryStore` and the `ChatHistoryStore` contract. Its header states
  what a capture holds and leaves out, the examined key, the read connection rule, the unavailable state, and the
  counted bytes. `HISTORY_TABLES_SQL` defines `historyChats` (one row per lineage), `historyCaptures`, `historyPages`,
  `historyPageRefs` and `historyMeta`.
- `server/src/data/contentPages.ts`: `cutRowPages`, `contentPageHash`, `MAX_PAGE_ROWS` and `MAX_PAGE_BYTES`, the
  page-cutting rule `checkpointStore.ts` and the history store both call.
- `shared/chatHistory.ts`: the reasons (`CHAT_HISTORY_REASONS`), lineage states, capture and lineage summaries,
  `ChatHistoryEnvelope`, `ChatHistoryPassResult`, `ChatHistoryDeleteScope`, and the list and pin limits.
- `server/src/data/memoryStore.ts` `MEMORY_RECORD_TABLES`: each memory record kind's live table name, which the history
  store's reader uses on its own connection.
- `server/src/data/resourceStore.ts` `BUSY_TIMEOUT_MS`: the busy timeout the read connection shares with the main one.

## Flows

- `examine(characterId, chatId, reason)` reads the chat's key,
  `(epoch, chats.seq, chats.revision, memory_state.revision)`. A key equal to the lineage's, with a capture present,
  answers `upToDate`. Otherwise, in the same read transaction, it reads the message rows in position order, every
  top-level field of `chats.meta`, and the memory pages, events and threads, and cuts them into pages.
- It then compares `contentHash` with the lineage's newest capture: equal content moves only the key (`unchanged`);
  different content, or no capture, writes one (`captured`). A `timed` capture of a chat without a lineage is recorded
  as `first`.
- The read transaction and the history write both run in one synchronous call, so a capture is the chat as last
  committed, also when called from inside an open resource-store write transaction.
- `read(captureId)` composes the envelope `{ type: "risuChat", ver: 2, data, folders: [], structuredMemory? }`, with
  each page checked against its hash. Candidates are normalized with `normalizeCandidateFields` as a checkpoint's
  `compose` does. It answers `memoryRows` beside the envelope; removing memory receipts and a sealed `hypaV3Data` is
  left to the client that writes the chat or file.
- `chatKeys()` answers every chat's key with its lineage standing (`none`, `same`, `changed`) as a plain array, and
  `markOrphans()` stamps `orphanedAt` once when a lineage's chat is gone and clears it when the chat exists again.
  `recordPass` and `lastPass` keep a pass's result in `historyMeta`. Nothing calls these on a timer yet, and nothing
  constructs the store in `server/src/app.ts`.

## State

- Authoritative: the history file. `historyChats` holds per lineage the names of its last capture, the key it was last
  examined at, and `orphanedAt`. A capture row holds its message page hashes in order, a field-to-page map, the memory
  manifest's page hash, `memoryRows`, `contentHash`, and a `CheckpointPreview`.
- Derived: the counted bytes in `historyMeta`, the sum of `historyPages.bytes`, kept by every transaction that adds or
  removes pages and recounted at open. A lineage's state (`active`, `trashed`, `chatGone`, `characterGone`) is read from
  the resource store when a list or a "not connected" delete asks.
- Process memory: `writeCount()`, from 0 at each open, advanced by each commit that adds or removes a capture or page.

## Coupling

- [Server resources](server-resources.md#checkpoint-tables): a change to the page-cutting rule in `contentPages.ts`
  changes checkpoint pages too; the checkpoint tests guard their stored format.
- [Structured memory](structured-memory/records.md): a new record kind, or a renamed table, reaches the capture reader
  through `MEMORY_RECORD_TABLES`; a kind a chat file does not carry stays out of captures but counts toward
  `memoryRows`.
- [Chat store](chat-store.md): the envelope must stay one the chat file import accepts.

## Invariants

- A capture never writes the resource store, and no SQLite failure in the history store throws into its caller: each
  method answers `failed` or `unavailable`, and a failed write rolls back whole.
- An unsupported file (not a database, another `user_version`, or version 0 with tables) stays byte for byte as it was:
  an existing file is checked on a read-only connection before the read-write open.
- `PRAGMA auto_vacuum = INCREMENTAL` is set before WAL on a new file; set after it, the file has no auto-vacuum.
- `contentHash` covers `memoryRows`: a run-only memory write that changes it writes a capture, because restoring a chat
  decides its memory receipts from it.
- A failure to read the resource store answers `failed`, never `missing`: no lineage is marked orphaned or deleted as
  not connected on a failed read.
- Deleting captures removes, in the same transaction, the pages only they named, lowers the counted bytes by those
  pages' bytes, and clears the lineage's key, so a stored key always names content its newest capture holds.

## Recipes

- Capture another chat field or record kind: extend the reader in `examineChat` and the composer in `compose` together,
  keep `contentHash` over everything a restore depends on, and raise `SCHEMA_VERSION` if stored rows change meaning.

## Tests

- Store: `pnpm --silent test:agent server/src/tests/chatHistoryStore.test.ts`, on a real resource store and history file
  in the Node environment with a fixed clock.
- The page-cutting rule: the checkpoint tests in [server resources](server-resources.md#tests) guard that checkpoint
  pages did not change.

## Known Hazards

### Limitations

- A capture holds memory pages, events and threads, trashed pages included, which a chat export leaves out; runs,
  chapters, staged rebuild rows and `memory_state` are not captured.
- Reading a chat for a capture takes one synchronous turn that grows with the chat's size.
- A chat created again under the id of a deleted one continues the old lineage. The names a lineage shows are those of
  its last capture.
