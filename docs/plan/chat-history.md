# Chat History Plan

Status: drafted 2026-11-28 at `4908fb363` from the owner's request and answers of 2026-11-28 (Owner decisions). The owner
confirmed the proposed defaults the same day (Q1 to Q6). Not audited. Landed: none.

Sources: `server/src/data/checkpointStore.ts` (`CHECKPOINT_TABLES_SQL`, `putRowPages`, `save`, `prune`,
`removeFreedPages`), `server/src/data/checkpointService.ts` (`autoSave`, `load`), `shared/chatCheckpoints.ts`,
`server/src/data/snapshots.ts` (`createSnapshotManager`), `server/src/data/chatTrashPurge.ts`, `server/src/data/chatStore.ts`
(the chat tables), `shared/chats.ts` (`ChatOp`), and `server/src/app.ts` (`startBackgroundTasks`), read at `4908fb363`;
the [server resources](../structure/server-resources.md), [server backups](../structure/server-backups.md) and
[chat store](../structure/chat-store.md) guides; and a seven-question read-only fan-out over the same commit (asset
roots, the chat file import, memory capture and restore, the archive and the side databases, write hooks and revisions,
the settings and backup UI, server wiring and tests). What the fan-out reported is used under Current State and in the
slices with its identifiers; its line references were not re-read one by one, so the audit checks them. Identifiers are
the anchors; re-verify each cited location before editing (STRUCTURE.md protocol step 5).

## Goal

The server keeps dated copies of every chat in a file of its own, so a person can bring back one chat as it was at an
earlier time without touching anything that exists now.

- **Every chat is copied once, then only when it changed.** A first pass copies all chats; later passes, at an interval
  the user sets, copy the chats that changed since their last copy.
- **A copy comes back only as a new chat.** Nothing overwrites a chat, and no route replaces one from a copy.
- **Copies outlive their chat.** A chat deleted forever, or whose character is gone, still has its copies until the
  cleanup or the user removes them; the management screen shows these and can remove them.
- **Cleanup is by age and by total size, together.**
- **The history is not part of a backup.** It has its own export and import.
- **Whole-store snapshots and chat checkpoints stay as they are**, the turn-based automatic checkpoints included.

Not goals: restoring over an existing chat; a history of characters, settings, or other records; replacing the
whole-store snapshots or the checkpoints.

Terms: a _capture_ is one dated copy of one chat. A _lineage_ is the captures of one `(characterId, chatId)`. A _pass_
is one run of the timed task. "Snapshot" keeps its present meaning (a copy of the whole store under `save/backups/`).

## Current State

- **Whole-store snapshots** (`server/src/data/snapshots.ts`): a ten-minute timer copies `resources.sqlite` when
  `store.writeCount` changed and keeps the newest 20 unpinned files, so they reach back a few hours of use. A restore
  replaces the whole store (`replaceAll`), under a new epoch.
- **Chat checkpoints** (`server/src/data/checkpointStore.ts`, `checkpointService.ts`): manual, automatic (every N user
  turns, only for a chat with a policy) and safety captures of one chat, stored in the main database as
  content-addressed pages. `putRowPages` cuts message rows into pages at ids whose hash ends a page, so a chat that
  only grew shares every page but its last with its earlier checkpoint. A checkpoint holds the fields
  `CHECKPOINT_CHAT_FIELDS` marks `capture` and takes the `keep` fields from the chat it is loaded into. A load
  replaces that chat. Checkpoints belong to a chat incarnation (`chatSeq … ON DELETE CASCADE`): they go with the chat.
- **Chat trash** keeps a deleted chat for `chatTrashDays`; the hourly purge (`createChatTrashPurge`) then deletes it
  with `changeChatTrash("delete")`.
- **Chat identity and change.** A chat row is `chats(seq, characterId, id, revision, schemaVersion, meta, trashedAt)`;
  `seq` names the incarnation and is reassigned by `replaceAll` (`copyStagedChats` inserts without it), which also
  assigns a new epoch. `applyGroup` raises `revision` by the number of ops it applied, metadata ops included; the trash
  mark raises it by one. There is no index on `revision`; `listRevisions` lists every chat's. A visible streamed reply
  commits its text about every three seconds while it runs, so a held chat's rows can hold a partial reply.
  `chatHeld` (`server/src/app.ts`) is true from a job's admission.
- **Paths that destroy chat content**: a `replace` op (whole-chat writers, Lua `setFullChatMain`, a checkpoint load), a
  `remove` op (one id or several; Lua `removeChat` and `cutChat`, reroll by removal), `changeChatTrash("delete")` and
  the purge, a character's delete (`chatTables.deleteCharacter`), and `replaceAll`. `applyChanges` offers
  `inTransaction.before`, which only the checkpoint load passes; the invalidation listeners run after commit.
- **Side databases** live under `save/data/` (`request-history.sqlite`, `generation-jobs.sqlite`, `tokenCounts.sqlite`,
  `vectors.sqlite`, `asset-lifecycle.sqlite`). None is in a snapshot or a version-2 archive. They open with WAL and
  `synchronous = NORMAL`; `generationReceipts.ts` checks `PRAGMA user_version` and, when the file cannot be used,
  closes it and degrades to doing nothing. Request history is kept across a restore; the vector cache and the receipts
  are cleared for another epoch.
- **The version-2 archive** is a list of named records. Its importer (`server/src/routes/backups.ts`) rejects a record
  name it does not expect, except `coldstorage_*.json`, which it ignores.
- **The asset mark** (`server/src/data/assetLifecycle.ts`) opens the live database read-only on its own connection
  (`readRoots`) and reads resource text, `chats.meta`, `messages.data`, the memory tables, the pages checkpoints name,
  and every retained snapshot for asset references and inlay ids (`recognize`, `walkJson`). The sweep is started by the
  user, re-checks references through `ResourceStore.readAssetReferenceText`, and re-marks when `store.writeCount()`
  changed.
- **A chat file** (`exportChat` in `src/ts/characters.ts`) is `{ type: "risuChat", ver: 2, data, folders,
structuredMemory? }`, with `structuredMemory` a list of `{ chatId, pages, events, threads }`. `importChat` validates,
  gives the chat a new id, drops `pinned`, keeps only bindings that exist here and sets `bindingReview`, calls
  `createChat`, and sends the file's memory through `restoreChatMemory`. That work is an inner function (`addChats`)
  behind the file picker. The memory restore route takes pages, events and threads, no runs, strips an event's
  `createdRevision` and `rerecord`, and is capped at `MEMORY_RESTORE_BODY_BYTES` (32 MiB).
- **Settings.** `chatTrashDays` is the model of a numeric `ui` setting: `shared/database.ts` (range, normalizer, the
  `Database` field), `shared/sections.ts`, `server/src/data/normalize/ui.ts`, `src/ts/setting/storageSettingsData.ts`,
  the two language files, and `server/src/data/upstream/exportDatabase.ts` (Metatron-only). A custom panel on a settings
  page is an item with `type: "custom"` and a `componentId` registered in `customComponents.ts` (`TrafficPanel`,
  `StorageSnapshots`).
- **Per-chat dialogs.** The chat row options in `SideChatList.svelte` set `chatCheckpointsDialog`, and `App.svelte`
  mounts `ChatCheckpointsDialog`. Checkpoint requests go through `src/ts/checkpoints/chatRequest.ts` over `authFetch`.

## Decisions

### The store

- **D1. A file of its own.** `save/data/chat-history.sqlite`, owned by a new `server/src/data/chatHistoryStore.ts`. It
  opens as `generationReceipts.ts` does (WAL, `synchronous = NORMAL`, `PRAGMA user_version = 1`), with
  `PRAGMA auto_vacuum = INCREMENTAL` set before its first table. A file that cannot be opened, or has another version,
  is left untouched: the store is _unavailable_, captures are skipped, the routes say so, and one warning is logged. The
  file is in no snapshot, no version-2 archive and no upstream export, and a restore or an import of the store leaves
  it as it is.
- **D2. Tables.**
  - `historyChats`: one row per lineage, keyed `(characterId, chatId)`, with the chat's and the character's name as of
    the last capture, the `(epoch, chatSeq, revision)` last examined (D5), and `orphanedAt` (D9).
  - `historyCaptures`: `id` (a UUID), its lineage, `createdAt` (server clock), `reason` (`first`, `timed`,
    `beforeLoss`), `pinned`, `messageCount`, `userTurns`, `preview` (the `CheckpointPreview` shape), the ordered page
    hashes of the messages, the page hash of each metadata field, the memory manifest's page hash, and `contentHash`.
  - `historyPages(hash, bytes, text)` and `historyPageRefs(captureSeq, hash)`, as the checkpoint tables are.
  - `historyMeta`: the counted bytes (D12) and the last pass's time and result.
- **D3. Pages are cut as checkpoints cut them.** The cutting rule of `putRowPages` (the id anchor, `MAX_PAGE_ROWS`,
  `MAX_PAGE_BYTES`) moves to a helper both stores call, so the two cannot drift. The checkpoint store's behavior and
  stored format do not change.
- **D4. What a capture holds.** The message rows' stored text in position order; every top-level field of the stored
  `chats.meta`, each as a page (no `keep` or `split`: a capture must stand without its chat); and the structured
  memory rows of the four `MEMORY_RECORD_KINDS`, as a checkpoint's manifest holds them. `trashedAt`, generation fences,
  checkpoints, the checkpoint policy, and `memory_state` are not captured.

### Captures

- **D5. A chat is examined when its `(epoch, chatSeq, revision)` differs from the lineage's.** Examining reads the
  chat, cuts its pages, and compares `contentHash` (a hash over the ordered page hashes, the field hashes and the
  memory manifest) with the lineage's newest capture. Equal content only updates the triple. Different content, or no
  capture yet, inserts a capture. So a trash mark, a metadata op that changed nothing, and a restore that brought back
  the same content write no capture, and after a restore every chat is examined once at the cost of a first pass in
  time and of nothing in space.
- **D6. Reads use the history store's own read-only connection to `resources.sqlite`**, as the asset mark's
  `readRoots` does. The pass reads one chat inside a read transaction and yields after each page, so the chat is read
  as of one commit while the server keeps writing. The store's schema is the main store's at open; the reader names
  the chat and memory tables through what `chatStore.ts` and `memoryStore.ts` export.
- **D7. The pass.** A timer started once by `startBackgroundTasks` runs two minutes after start and then every
  `chatHistoryMinutes`, read from the `ui` record at each run. A run does nothing while the setting is off, the store
  is unavailable, maintenance is active, or the server is shutting down. It lists every chat's revision, examines the
  chats D5 names one at a time, skips a chat `chatHeld` holds (its turn comes at the next pass), marks and clears
  orphans (D9), then runs the cleanup (D13). It registers an `onMaintenance` listener that ends the chat in hand and
  drops its read transaction before the gate closes, `beginShutdown` stops the timer, and disposal drains the pass and
  closes the history file before the resource store closes.
- **D8. The first pass is the same pass.** A chat without a lineage counts as changed, and its capture's reason is
  `first`. A pass needs 512 MiB of free space, plus the live database's size (`liveDatabaseBytes`) while any chat has
  no lineage; short of that the pass is skipped, the shortage is logged once and shown in the status (D17).
- **D9. Captures before a loss.** The resource store calls a `beforeChatLoss(characterId, chatId)` hook, set once at
  construction, before it applies a `replace` op, a `remove` op naming two or more ids, a permanent chat delete
  (`changeChatTrash("delete")`, the purge included), and each chat of a character's delete. The hook examines that one
  chat as D5 says, synchronously and whole, from the last committed state (D6's connection does not see the open
  transaction), and writes a capture with reason `beforeLoss` when the content is not captured yet. It never fails
  the write it precedes: an error is counted in the status and logged once per run of the server. It does nothing
  while the setting is off or the store is unavailable. A single-id `remove`, `setText`, `setMessage`, `patchMessage`,
  and `replaceAll` do not call it.
- **D10. Orphans.** A pass sets `orphanedAt` on a lineage whose `(characterId, chatId)` the store no longer has, and
  clears it when a chat with that key exists again. The list (D16) also reports a state it computes from the store
  when asked: `active`, `trashed`, `chatGone`, or `characterGone`.

### Retention

- **D11. Protected captures.** A pinned capture (at most 200 in all), and the newest capture of every lineage whose
  chat exists, trashed or not. Without the second rule a chat untouched for longer than the retention would have no
  earlier state left when it is next edited.
- **D12. Age and size.** `chatHistoryDays` (default 30): an unprotected capture older than that is deleted; the newest
  capture of an orphaned lineage ages from `orphanedAt`. `chatHistoryMaxMb` (default 2048; 0 means no cap): while the
  counted bytes exceed it, the oldest unprotected capture is deleted. The counted bytes are the pages' text bytes plus
  the capture rows' bytes, kept in `historyMeta` by the transactions that change them and recomputed at open from
  `historyPages.bytes`. When the protected captures alone exceed the cap, nothing more is deleted and the status says
  so.
- **D13. Cleanup.** At the end of every pass and on "Run now": D12's two rules, then lineages left with no capture and
  an `orphanedAt` are removed, then `PRAGMA incremental_vacuum` runs in bounded steps with a yield between them.
  Deleting a capture deletes the pages only it named, in the same transaction, as `prune` and `removeFreedPages` do.

### Reading a capture back

- **D14. A capture is read as a chat file.** `read` composes the capture into the envelope `exportChat` writes:
  `{ type: "risuChat", ver: 2, data: <Chat>, folders: [], structuredMemory?: [{ chatId, pages, events, threads }] }`,
  with the chat normalized as a checkpoint's `compose` normalizes it and the memory lists parsed from the captured row
  texts (runs are left out, as in a file). Each page is checked against its hash as it is read; a mismatch refuses
  that capture with `corrupt`.
- **D15. Restoring is importing.** `importChat`'s inner `addChats` becomes an exported function that takes a
  character id and a parsed envelope. "New chat from this capture" fetches the envelope, names the chat
  `<name> (<the capture's local date and time>)`, drops a `folderId` the character no longer has, and calls that
  function for the lineage's character. So the new chat gets a new id, loses its pin, has its bindings reviewed, and
  its memory goes through `restoreChatMemory`, all as an imported file's does, and every write goes through
  `chatStore.svelte.ts` (STRUCTURE D1). No server route creates or replaces a chat from a capture.
- **D16. A capture whose character is gone can only be saved as a file** ("Save as file" downloads the envelope under
  `exportChat`'s file naming); the user imports it into a character with the existing chat import.

### Asset references

- **D17. Captured pages keep their assets.** The asset mark adds the references and inlay ids found in every
  `historyPages.text` and in the capture previews to the live root, read in yielding chunks with the SQL prefilter the
  message rows use. The sweep's re-check reads them as well, and its freshness check also compares a write count the
  history store exposes. An unavailable history store makes a scan incomplete, with a reason, so no asset is deleted
  on a scan that could not read it.

### Routes and settings

- **D18. Routes** (`server/src/routes/chatHistory.ts`, over the history store): JWT, the authenticated limiter,
  `no-store`, and the shutdown classification in `server/src/app.ts`'s admission middleware. They carry no epoch
  header, since the history is not part of the store's epoch, and are not behind the maintenance gate.
  - `GET /api/chat-history/status`: availability, the setting, the last pass (time, captures written, chats skipped,
    shortage, hook errors), capture and lineage counts, counted bytes, file bytes, and the over-cap flag.
  - `GET /api/chat-history/chats`: lineages, paged by a cursor, with the state of D10, names, capture count, and the
    newest capture's time; filters: one character, and "not connected" (`chatGone` or `characterGone`).
  - `GET /api/chat-history/captures`: one lineage's captures, newest first, paged, with previews.
  - `POST /api/chat-history/read` (D14), `pin` (set or clear), `delete` (captures by id, one lineage, every lineage
    that is not connected, or everything), and `run` (a pass now; 409 while one runs).
- **D19. Settings**, in the `ui` section beside `chatTrashDays`, each with a normalizer in `shared/database.ts`, and
  classified Metatron-only in the upstream export:
  - `chatHistoryEnabled`: boolean, default `true`.
  - `chatHistoryMinutes`: integer 10 to 1440, default 60.
  - `chatHistoryDays`: integer 1 to 3650, default 30.
  - `chatHistoryMaxMb`: 0, or an integer 64 to 1048576; default 2048.
- **D20. Off means no new captures.** Passes examine nothing and D9's hook does nothing; the cleanup still runs on the
  timer, and existing captures stay readable and removable.

### UI

- **D21. The capture dialog** (`ChatHistoryDialog.svelte`), mounted from `App.svelte` through a store as the
  checkpoint dialog is, opened from the chat row options in `SideChatList.svelte` and from the panel (D22). It lists a
  lineage's captures newest first, grouped by day, 50 at a time; a row shows the time, the reason, the message count
  and a pin mark, and the selected row shows the preview. Actions: "New chat from this capture" (D15; hidden when the
  character is gone), "Save as file" (D16), pin and unpin, delete (confirmed through `src/ts/alert.ts`).
- **D22. The panel** on the Storage settings page: a "Chat history" section with the four settings as leaves and a
  custom component `StorageChatHistory`. It shows the status of D18, "Run now", and the lineages, paged, with a "not
  connected" filter; a row opens the capture dialog or deletes that lineage's captures. "Delete all not connected" and
  "Delete all history" ask once each.
- **D23. Deleting forever says a copy remains.** While the setting is on, the trash view's "delete forever" and "empty
  trash" confirmations add one sentence: a copy stays in the chat history for up to `chatHistoryDays` days and can be
  removed in Settings, Storage.

### The history as a file

- **D24. Export and import, apart from backups.** `POST /api/chat-history/export` streams a copy made with
  `VACUUM INTO` a staged file under `save/.tmp` (disk preflight first, the file removed when the stream ends).
  `POST /api/chat-history/import` spools an uploaded file (capped as archive imports are, `RISU_MAX_IMPORT_BYTES`),
  validates it in yielding chunks (the version, the exact table layouts, every page's text against its hash, every
  capture naming only pages the file has, ids that are valid resource ids, previews that parse), and then merges it:
  pages are added where the hash is new, lineages are added by key with an unexamined triple, and captures are added
  where the `id` is new, unpinned. A merge deletes nothing; the next cleanup applies the retention, and the import's
  confirmation says that captures older than the retention will then be removed. Both are buttons on the panel. The
  version-2 archive is not changed: its importer rejects a record name it does not know, so an added record would make
  a backup unreadable by an earlier build.

### Owner decisions (2026-11-28)

- **O1.** Captures are made once for every chat and then at a set interval for changed chats only.
- **O2.** A capture comes back as a new chat only; overwriting is not offered.
- **O3.** Cleanup is by days, by total size, or both.
- **O4.** A chat deleted forever keeps its captures; the management screen shows captures that are no longer connected
  and lets the user remove them (asked as "delete them at once?").
- **O5.** The history is left out of backups; it can be exported and restored on its own, or the user may choose to
  include it (D24 takes the first form).
- **O6.** The turn-based automatic checkpoints stay.

### Questions the owner answered (2026-11-28)

Each was proposed with the default it states, and the owner confirmed all six as proposed.

- **Q1. The name.** The owner calls the feature "chat snapshots". The code and guides use "snapshot" for the copy of
  the whole store, so this plan uses `chatHistory` in code, "Chat history" in English and "채팅 기록" in Korean.
  Alternative: "채팅 스냅샷" in the UI only.
- **Q2. Defaults.** On, every 60 minutes, 30 days, 2 GiB (D19).
- **Q3. Captures that are no longer connected also expire**, `chatHistoryDays` after they lost their chat (D12).
  Alternative: they stay until removed by hand.
- **Q4. Captures before a loss** (D9) are in. Alternative: the timer only, which loses what was added and destroyed
  between two passes.
- **Q5. Captured pages are asset roots** (D17). Alternative: leave the asset code alone and accept that a chat
  restored from an old capture can show missing images after a sweep.
- **Q6. A file of its own for export and import** (D24), not a record in the backup archive.

## Limitations

- A text edit over a message, or a single message's removal, made between two passes after other changes of the same
  interval is not preceded by a capture: at most one interval of such changes is not recoverable (D9 covers whole-chat
  writes, removals of several messages, and deletes).
- A restore or an import of the store is not preceded by a pass. What changed since the last pass is in the restore's
  safety snapshot only.
- A chat brought back from a capture is an imported chat: its memory has no runs, its events lose `createdRevision`
  and `rerecord`, memory over 32 MiB is not restored (the existing notice), its pin is gone, and its bindings ask for
  review.
- A capture before a loss reads the whole chat in the write that triggers it, so that write takes longer with the
  chat's size. Slice 10 measures it.
- The first pass stores about as many bytes as the chats take in the main database, and is skipped while free space is
  short (D8).
- The size cap is a target, not a bound: protected captures are outside it, and the file shrinks only as the
  incremental vacuum proceeds.
- "Delete forever" no longer removes every copy at once: captures remain until the retention passes or the user
  removes them (D23 says so in the confirmation).
- A history file that cannot be opened turns the feature off until a person removes or replaces the file, and keeps
  asset scans incomplete meanwhile (D17).
- A chat created again under the id of a deleted one continues the old lineage.
- The names a lineage shows are those of its last capture.
- The history has no copy of its own: losing `save/data/chat-history.sqlite` loses it, unless it was exported (D24).

## Rules For Every Slice

- Read `STRUCTURE.md`, then the guide of each file the slice touches (`pnpm docs:owner <path>`), with
  `pnpm docs:read`.
- With `chatHistoryEnabled` off, or the history store unavailable, every existing write, delete, restore, import, and
  asset scan behaves as it does today, D17's incomplete scan aside. No existing test changes its expectations except
  where a slice names it.
- Nothing in the history store can fail a write to the resource store or hold it without bound: errors are caught at the
  boundary, counted, and logged once.
- Server tests run on a real SQLite store in the Node environment (`@vitest-environment node`), built as
  `server/src/tests/chatCheckpoints.test.ts` and `chatTrashPurge.test.ts` build theirs; clocks and timers are faked or
  passed in, and none waits in real time (V3). A new test is shown failing with its guarded line broken (V6). After
  adding a test file, run `pnpm check:tests` (V8).
- Each slice runs its focused tests through `pnpm --silent test:agent <paths>`, then `pnpm --silent check:changed` and
  `pnpm --silent format:check`; the last code slice runs the whole suite and the browser specs the change reaches.
- User-visible strings go in `src/lang/en.ts` and `src/lang/ko.ts`, in one `chatHistory` group (U2); colors use theme
  tokens (U1); confirmations use `src/ts/alert.ts` (U3).
- Comments and test titles describe behavior, never this plan or its slices (T5).
- A slice that adds a file routes it in `docs/structure/ownership.json` and runs `pnpm --silent check:docs`. Slice 1
  adds the guide `docs/structure/chat-history.md` with its Scope and Files so later slices have an owner to route to.

## Slices

Workflows: `opus-lite` for _small_, `opus-workflow` for _hard_.

Order: 1, 2, 3, then 4, 5 and 6 one after another (all three edit `server/src/app.ts`), then 7, 8, 9, 10. Slices 3,
8 and 9 edit `src/lang/en.ts` and `src/lang/ko.ts`; 7, 8 and 9 share the client request module; 8 and 9 share
`StorageChatHistory.svelte`; 1, 2, 4 and 9 share `server/src/data/chatHistoryStore.ts`.

### 1. The store and one chat's capture (_hard_)

- New `server/src/data/contentPages.ts` with the page-cutting rule, called by `server/src/data/checkpointStore.ts`
  (D3).
- New `server/src/data/chatHistoryStore.ts`: the open and the unavailable state (D1), the tables (D2), the read-only
  connection (D6), examine and capture of one chat, both in yielding steps and whole in one turn (D4, D5), the lists
  for lineages and captures, `read` (D14), pin and delete with freed pages, the counted bytes, and a write count.
- New `shared/chatHistory.ts`: the capture and lineage summaries, the reasons, the states, and the limits.
- `docs/structure/chat-history.md` and `docs/structure/ownership.json` (the guide's Scope and Files).
- Tests (`server/src/tests/chatHistoryStore.test.ts`; the existing checkpoint tests unchanged as the guard of D3): a
  capture of a chat reads back equal to the chat, memory lists included; a chat that only grew adds only its last
  pages; equal content after a revision change writes no capture and moves the triple; a new epoch or `chatSeq`
  re-examines; a yielding capture taken while the chat is written between its pages equals the chat as of the read's
  start; a page whose text was altered is refused as `corrupt`; deleting a capture removes only the pages it alone
  named and lowers the counted bytes, which equal a recount; a file with another `user_version`, and a file that is
  not a database, leave the store unavailable and the file untouched.

### 2. Retention and cleanup (_small_)

Depends on 1.

- `server/src/data/chatHistoryStore.ts`: protected captures, the age rule with `orphanedAt`, the size rule and the
  over-cap flag, removal of empty orphaned lineages, and the bounded incremental vacuum (D11 to D13).
- Tests: with a passed-in clock, an old capture goes and the newest capture of a living chat stays whatever its age; a
  pinned capture stays; an orphaned lineage's newest capture goes `chatHistoryDays` after `orphanedAt`, not after its
  own time; over the cap the oldest unprotected captures go first until the count is under it; protected captures
  alone over the cap delete nothing and set the flag; the 201st pin is refused.

### 3. The pass, the settings, and the wiring (_hard_)

Depends on 2.

- New `server/src/data/chatHistoryPass.ts` in the shape of `chatTrashPurge.ts`: the timer, the run, held chats,
  orphan marks, the disk check, the maintenance listener, shutdown and drain (D7, D8, D10).
- `server/src/app.ts`: construction, `startBackgroundTasks`, `beginShutdown`, disposal order.
- `shared/database.ts`, `shared/sections.ts`, `server/src/data/normalize/ui.ts`,
  `server/src/data/upstream/exportDatabase.ts`: the four settings (D19, D20); `src/lang/en.ts`, `src/lang/ko.ts` and
  `src/ts/setting/storageSettingsData.ts`: their leaves in a "Chat history" section of the Storage page.
- Tests (`server/src/tests/chatHistoryPass.test.ts`, `normalizeSections.test.ts` with
  `src/ts/storage/tests/fixtures/boot/boot-snapshot.json`, `upstreamExport.test.ts`,
  `src/ts/storage/tests/settingWrappers.test.ts`, `src/ts/setting/settingsPageSections.test.ts`,
  `e2e/settingsSpacing.spec.ts`): the first pass captures every chat with reason `first` and a second pass with no
  change writes nothing; only the changed chat is captured after an edit; a held chat is skipped and captured by the
  pass after its job ends; a deleted chat's lineage gains `orphanedAt` and loses it when the id exists again; the
  interval and the switch are re-read each run; off examines nothing and still cleans up; a pass does not run during
  maintenance and gives up its read transaction when maintenance starts; after a restore every chat is examined and
  only chats whose content differs gain a capture; short free space skips the pass and reports it; the timer stops at
  shutdown and disposal waits for a running pass; normalization of each setting (missing, wrong kind, out of range,
  fractional).

### 4. Captures before a loss (_hard_)

Depends on 3.

- `server/src/data/resourceStore.ts` and `server/src/data/chatStore.ts`: the `beforeChatLoss` hook and its four call
  sites (D9); `server/src/app.ts`: the hook bound to the history store and the setting.
- Tests (`server/src/tests/chatHistoryLoss.test.ts`): a `replace`, a two-id `remove`, a permanent delete, the purge,
  and a character's delete each leave a capture of the chat as it was committed before them; none is written when
  that content is already captured; a one-id `remove` and a `setText` write none; an earlier op of the same batch is
  not in the capture; a batch that then conflicts and rolls back keeps the capture and the chat; a hook that throws
  (a closed history file) lets the write succeed and counts one error; off and unavailable call nothing.

### 5. Routes (_small_)

Depends on 4.

- New `server/src/routes/chatHistory.ts`, registered in `server/src/app.ts` with the limiter, the auth check, and the
  admission middleware's classification (D18); `shared/chatHistory.ts`: the request and answer types.
- Tests (`server/src/tests/chatHistoryRoutes.test.ts`, with `createTestServer` and `createResourceTestClient`): each
  route refuses without a token and answers `no-store`; status reflects a pass, a shortage and an unavailable store;
  the lineage list pages, filters by character and by "not connected", and reports each of the four states; the
  capture list pages newest first; `read` returns an envelope `validateChatInput` accepts; `pin`, and `delete` in its
  four scopes; `run` answers 409 while a pass runs; the routes answer during maintenance.

### 6. Asset roots (_hard_)

Depends on 5.

- `server/src/data/assetLifecycle.ts`: captured pages and previews in the mark's live root, the sweep's re-check, and
  its freshness check (D17); `server/src/data/resourceStore.ts` (`readAssetReferenceText`) or a companion reader on
  the history store; `server/src/app.ts`: the history store passed to `createAssetLifecycle`.
- Tests (the asset lifecycle's existing test files): an asset and an inlay record referenced only by a capture are not
  candidates, and become candidates a grace period after that capture is deleted; a sweep started after a capture
  added a reference re-marks and keeps the asset; an unavailable history store makes the scan incomplete with its
  reason; a store with no history file scans as today.

### 7. The client and the capture dialog (_hard_)

Depends on 5.

- `src/ts/characters.ts`: `addChats` extracted and exported, `importChat` calling it (D15); its existing tests
  (`src/ts/charactersImportChat.test.ts`) unchanged.
- New `src/ts/checkpoints/chatHistory.svelte.ts`: the requests over `authFetch` with a deadline, the dialog store, and
  "new chat from this capture" and "save as file" (D15, D16).
- New `src/lib/Others/ChatHistoryDialog.svelte`, `src/App.svelte`, `src/lib/SideBars/SideChatList.svelte` (the row
  option), `src/ts/gui/dialogLayers.ts`, the language files (D21).
- Tests (`src/ts/checkpoints/chatHistory.test.ts`, `src/lib/Others/ChatHistoryDialog.test.ts`,
  `src/lib/SideBars/SideChatList.test.ts`): the new chat has a new id, the dated name, no pin, and the lineage's
  character; a missing folder's `folderId` is dropped; the memory of the envelope is sent to `restoreChatMemory`; the
  existing chat is not written; a character deleted while the request ran writes nothing and says so; a gone
  character hides "New chat"; pin, delete and paging call their routes and refresh the list; a `corrupt` capture
  shows its error and stays listed.

### 8. The Storage panel and the trash confirmations (_hard_)

Depends on 7.

- New `src/lib/Setting/Pages/Storage/StorageChatHistory.svelte`, `customComponents.ts`,
  `src/ts/setting/storageSettingsData.ts` (the custom item), the language files (D22);
  `src/lib/SideBars/SideChatList.svelte`: the added sentence (D23).
- Tests (a panel test in `src/lib/Setting/Pages/Storage/`, written as `TrafficPanel.test.ts` is, `SideChatList.test.ts`, `src/ts/setting/searchIndex.test.ts`):
  the status rows for a healthy, a short-of-space, an over-cap and an unavailable store; the "not connected" filter;
  a row opens the capture dialog for its lineage; the two bulk deletes ask once and call the route once; "Run now" is
  disabled while a pass runs; the trash confirmations carry the sentence only while the setting is on.

### 9. The history as a file (_hard_)

Depends on 8.

- `server/src/data/chatHistoryStore.ts` (the staged copy, the validation walk, the merge), new routes in
  `server/src/routes/chatHistory.ts`, the client module, and two buttons on the panel (D24).
- Tests (`server/src/tests/chatHistoryFile.test.ts`, the route and panel tests): an export of a store written during
  the export opens and validates; importing it into an empty store gives the same lists and readable captures;
  importing it twice changes nothing the second time; an import into a store that already has some of its captures
  adds only the rest and keeps existing pins; a file with a wrong version, a missing column, a page whose text does
  not match its hash, or a capture naming an absent page is refused whole and changes nothing; an upload over the cap
  is refused; the staged files are removed on success, failure and shutdown.

### 10. Measurement, guides and close-out (_small_)

Depends on 9 and 6.

- A measurement, recorded under `docs/reports/measurements/server/`: a first pass and a `beforeLoss` capture over a
  store with a large chat, by the method of the tokenizer-worker report (an authenticated read every 50 ms during the
  work; the longest synchronous turn; total time; file size). A turn over 100 ms is filed in
  `docs/backlog/found-issues.md` with the figures.
- Guides: `docs/structure/chat-history.md` completed (Flows, State, Coupling, Invariants, Recipes, Tests, the
  Limitations above with their decisions) and listed in `STRUCTURE.md` under Choose By Task; the
  [self-host server](../structure/self-host-server.md) disk layout and asset mark,
  [server resources](../structure/server-resources.md) (the hook), [server backups](../structure/server-backups.md)
  (what a restore and an archive leave out), [settings](../structure/settings-i18n.md), and the
  [chat store](../structure/chat-store.md) (the extracted import).
- The plan is retired by `docs/plan/README.md` and `docs/archived-plan/README.md`, and unrun manual checks go to
  `docs/backlog/manual-checks.md`.

## Outside this plan

- Thinned retention (every capture for two days, one a day for a month, one a week after).
- A capture taken by hand; the manual checkpoint is that.
- Showing what differs between a capture and the chat as it is now.
- A history entry in the trash view, on a phone layout of its own, or for plugins.
- Carrying the history in a version-2 archive.
- A server route that creates the new chat with the captured memory runs and event revisions.
- A history line in the storage usage report.

## Manual Checks

- Desktop browser, a server with existing chats: after the first pass the panel shows one capture per chat; send a
  message, press "Run now", and see one new capture for that chat only.
- Open a chat's history, make a new chat from a capture of an hour ago, and see the dated name, the earlier messages,
  the memory panel's records, and the original chat unchanged.
- Delete several messages at once, then find the capture taken before the deletion and bring it back as a new chat.
- Trash a chat and delete it forever: the confirmation names the history, the panel lists the chat as not connected,
  its capture saves as a file that the chat import accepts, and "Delete all not connected" removes it.
- Restore a whole-store snapshot from before a chat's last edits: the history still lists the captures made after
  that snapshot.
- Set the retention to 1 day and the cap to 64 MB on a store past both: the next pass removes old captures, keeps each
  chat's newest, and the file shrinks over the following passes.
- Export the history, delete it all, import the file, and open a capture.
- A chat with images: delete the chat forever, run an asset scan after the grace period, and see its images kept while
  a capture names them.
