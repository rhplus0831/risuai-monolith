# Structured Memory Lifecycle: Reconciliation, Retraction, Checkpoints, Copies

## Scope

- Owns reconciliation against the transcript, repairs after message edits and deletes, checkpoint restore, copy and
  branch inheritance, chat-file records, and adoption of HypaV3 summaries.
- See [store](store.md) for storage, [records](records.md#the-edit-route) for the edit route, [writer](writer.md) for
  re-recording, [rebuild](rebuild.md) for staged replacement, and [server resources](../server-resources.md) for
  checkpoint tables and transactions.

## Files

- `shared/structuredMemory.ts`: shared reconciliation rules; `reconcileMemoryEvents`, `memoryAnchorState`,
  `memoryRerecordTarget`, `storedMemorySources`. Other parts: [records](records.md#files).
- `server/src/prompt/memory/structured/reconcile.ts`: server reconciliation and reactions; `reconcileEvents`,
  `retireRerecorded`, `withRetractedEvidence`, `removeRetractedEvents`, `automaticRerecords`, `reconcileMessageChanges`,
  `unmarkedRepairGaps`.
- `server/src/prompt/memory/structured/edits.ts`: event repairs and section flags; `applyEventRepair`,
  `flagUnsupportedSections`. Other edits: [records](records.md#files).
- `server/src/prompt/memory/structured/inherit.ts`: copy and branch record builder, and the heading restore a confirmed
  delete shares; `inheritedRecords`, `MemoryInheritance`, `rewindPageHeadings`, `historyIntroducesEvents`.
- `server/src/prompt/memory/structured/facts.ts` replays knowledge for affected facts through `rewindFact`.
- `server/src/prompt/memory/structured/restore.ts`: chat-file record admission; `parseRestoredRecords`,
  `RestoredRecords`.
- `server/src/prompt/memory/structured/adopt.ts`: HypaV3 summary conversion; `adoptedEvents`, `HypaV3Adoption`.
- `shared/chatCheckpoints.ts`: checkpoint memory manifest contract; `CHECKPOINT_MEMORY_FIELD`,
  `CheckpointMemoryManifest`.
- `server/src/data/checkpointStore.ts`: memory capture and snapshot admission; `createCheckpointTables`, `save`,
  `readMemory`, `walkCheckpointSnapshot`, `checkMemoryChunk`. Owner: [server resources](../server-resources.md).
- `server/src/data/resourceStore.ts`: checkpoint transaction access and message notices;
  `CheckpointTransaction.restoreMemory`, `onMessagesChanged`.
- `server/src/data/memoryStore.ts`: record storage and replacement; `rows`, `replace`. Owner: [store](store.md).
- `server/src/data/checkpointService.ts`: checkpoint save/load orchestration; `createCheckpointService`, `load`.
- `server/src/data/chatStore.ts`: message-change classification; `applyGroup`, `ChatMessageChanges`.
- `server/src/app.ts`: message-notice subscription; `onMessagesChanged`, `reconcileMessageChanges`.
- `server/src/routes/structuredMemory.ts`: lifecycle HTTP routes; `registerStructuredMemoryRoutes` header's `inherit`,
  `restore`, `adopt`, `decline`, and the event-repair part of `edits`.
- `src/ts/process/structuredMemory.svelte.ts`: the tab's lifecycle client and file adapter; `inheritStructuredMemory`,
  `restoreStructuredMemory`, `adoptStructuredMemory`, `declineStructuredMemory`, `readStructuredMemoryFile`,
  `exportChatMemory`, `chatFileMemory`. `resetStructuredMemorySummaries` belongs to
  [projection](projection.md#the-reset).
- `src/ts/process/chatMemoryInherit.svelte.ts` coordinates new chats through `createInheritingChat`, `createSettled`,
  `restoreChatMemory` and `waitForChatMemoryTransfer`. `withoutMessageMemoryReceipts` also serves character duplication.
- `src/ts/storage/chatStore.svelte.ts`: delete confirmation and marks; `removeMessages`, `removeAfterAsking`,
  `removeMessagesUnasked`. Owner: [chat store](../chat-store.md).
- `src/ts/characters.ts`: chat-file orchestration; `exportChat`, `exportAllChats`, `importChat`, its v2 importer
  `importChatEnvelope`, `addChats`.
- `server/src/prompt/memory/structured/writer.ts`: adoption hold shared with the routes; `adoptionHold`,
  `chatAdoptionHold`. Owner: [writer](writer.md).

## Flows

### Reconciliation and repairs

A send calls `reconcileEvents` against stored messages. The tab's `reconcileMemoryCoverage` calls the same
`reconcileMemoryEvents` rule with the tab's hash. See `staleReasonOf` for reason precedence and `memoryRerecordTarget`
for repair eligibility.

The panel sends repairs through [the edit route](records.md#the-edit-route). A `rerecord` mark only requests a writer
run: the old event remains until [the writer commit](writer.md#the-writer-task) replaces it, and a replacement older
than later evidence uses the [historical path](writer.md#a-writer-run).

To cite a previously unrecorded greeting, re-record the earliest eligible event. The greeting joins its window without a
separate analysis call. [Writer windows](writer.md#the-writers-windows) own the eligibility check.

The panel withholds re-record, keep and the orphan sweep until `memoryTranscriptGate` reports the whole transcript
([memory panel](panel.md#the-memory-panel)).

The [edit route](records.md#the-edit-route) sets or releases `userCorrected`. `retireRerecorded` defines what a
re-record inherits from the event it replaces, including corrected text and thread ownership.
[Rebuild preservation](rebuild.md#what-a-rebuild-keeps) carries corrected text by its own rule in `swappedEvent`.

### Retraction and edits

`applyGroup` reports by-ID changes as `ChatMessageChanges`. After commit and publication, `onMessagesChanged` delivers
the notice to the `app.ts` subscriber, `reconcileMessageChanges`. That entrypoint owns hash-version handling, including
stored `stale`/`changed` for an active v1 event on a speaker change, and applies the reaction to live records before any
staged rebuild records. This is a separate write: a crash before the notice leaves hash-detectable changes reading
`missing` or `changed` for panel repair.

`removeAfterAsking` pins a Structured Memory chat and checks coverage. Only a confirmed deletion of cited messages
carries `retract`. If a jump moves an id outside the window while waiting, it calls `ensureFullChatLoaded` before
checking which messages still exist. A failed coverage read allows deletion without the mark. `removeMessagesUnasked`
skips the question and accepts a recovered draft's earlier confirmation. Without the mark a removal can leave an event
reading `missing`. [Chat store](../chat-store.md) owns save and lock checks.

`withDeletedTailRewound` undoes eligible page changes before `withRetractedEvidence` replays threads and flags
unsupported sections. A thread whose opening event is retracted retires when no surviving event moves it and its stored
state still matches the replay of its events, unless it holds a reminder preference: then it stays open without
`openedBy` (`withReconciledThreads`). A thread whose state a person changed is left alone. Panel retractions and
re-records use the rules in [Limitations](#limitations).

On deletion, panel retraction or a branch cut, `rewindFact` replays affected writer facts from surviving events in
transcript order. It uses the fact's bounded provenance and each holder's acquisition id. A later promotion can change
certainty or make a secret common without changing that id. Replay restores the surviving wording, quote, subject,
scores, visibility and holder stances. Locked and user-corrected facts keep their values. A writer re-record uses its
own replacement and evidence checks. The writer saves the resolved `factId` on each accepted knowledge item and a
backfill redirects staged ids to matching live facts. On older events, replay can match by wording or an unambiguous
acquisition. It cannot recover a renamed value from multiple indistinguishable items without ids, or changes whose
evidence has aged out. A branch can recover a crossing holder's acquisition even when all recent evidence falls after
the cut. A trashed primary holder still supplies the original wording for surviving co-holders. Merging a believer and a
knower preserves the stronger stance in the event and the fact. A fact left with no surviving evidence on retraction
keeps its values for evidence review.

When every window records, a recording task looks for standing events reading `changed` or `missing` with no `rerecord`
mark (`unmarkedRepairGaps`), the trace of a lost by-ID notice. [The writer task](writer.md#the-writer-task) owns the
`repairGap` reason that reports them and which reason wins.

`applyEventRepair` clears `pendingPatch` on retraction and carries it on other repairs. `retireRerecorded` clears it on
the old event. The replacement takes only its own pending targets, if it defers. An event-text edit preserves the field.
A page merge remaps the target to the surviving page, keeping the first target and reason on collision. A split keeps
the target on the original page. [Flushing](page-updates.md#settling-a-batch) clears eligible fields.

A retracted event stays stored so the writer treats its sources as recorded. Timeline's Manage view uses
[the remove route](records.md#the-remove-route) to release those sources for another recording. `removeRetractedEvents`
cleans live page and fact provenance, clears affected holders' `sinceEventId` and passes adoption lineage to the newest
remaining event if necessary. The orphan sweep (`orphans: true`) checks the server's transcript. It skips events citing
any stored message, even one disabled or before a history reset, or a greeting while the chat has one.

### A checkpoint

A checkpoint stores all five `MEMORY_RECORD_KINDS` (`pages`, `events`, `threads`, `facts`, `runs`) as chunks named by
`CheckpointMemoryManifest`. The checkpoint store header owns the chunk format and reuse. Legacy four-kind manifests
lacking `facts` restore the four kinds and clear `memory_facts`. New checkpoints write a manifest even when empty. A
legacy checkpoint without a manifest leaves memory and its revision alone on load.

`checkpointService.load` captures a safety checkpoint, replaces the chat and restores memory through one `applyChanges`
transaction. `tx.restoreMemory` moves the memory revision once even for an empty capture. `replace` keeps the current
adoption and held-candidate state, clears the run rollup, reconciles chapters and prunes run receipts. A future
`createdRevision` can pass [snapshot validation](../server-resources.md#checkpoint-tables) and then fail `replace` with
400, rolling back the safety checkpoint too. [Server resources](../server-resources.md#chat-writes-and-checkpoints) owns
the transaction.

`load` takes `acquireSummaryWriter(..., "checkpoint-load")` before the transaction. Taking the lease cancels a running
writer with `writerLease`. Only a committed chat replacement invalidates retained task input
([summary writers](../memory.md#summary-writers)). Loading starts no recording. A later hand-off uses
`automaticRerecords` to pick from the restored marks.

### Copies and branches

Copying a chat row or branching from a message calls `createInheritingChat`. Both strip message and reroll receipts
because their runs stay in the source. A settings-only copy, plugin-created chat or recovered chat has its own create
path.

- `SideChatList.svelte` checks generation before and after `ensureChatLoaded` for a full copy.
- `Chat.svelte` pins the branch source and checks the cut message by id and lock. A locally streaming window uses
  `readChatRefsDetached` to avoid replacing live chunks. It refuses unsaved work or a read behind the held revision.
  Otherwise the branch uses `ensureFullChatLoaded`.
- [`duplicateCharacter`](../characters-modules.md#character-duplicate) strips receipts and sealed `hypaV3Data` and calls
  no memory route. The duplicate starts without records, chapters or a decline.

After `createSettled` checks the [save loop](../resource-sync.md#flushresources), the tab posts `{ sourceChatId }` to
`POST .../inherit` using `createChat`'s returned id. Every full copy and branch requests inheritance. Only a chat using
Structured Memory shows the failure notice. `trackTransfer` holds an unload warning for inheritance or import until the
transfer settles.

Copy and file restore both use `readAnswer`: after `ensureAuth`, the 30 s `CHAT_MEMORY_WRITE_DEADLINE_MS` covers the
request through its response body. Timeout returns a failure result. The create can already have committed.

The route checks the epoch and target fence, then reads, builds with `inheritedRecords` and writes at the target's read
revision in one synchronous step. The source can be read while fenced because a source writer cannot enter between
reads. `holdsRows` checks the target for records, including runs and trashed pages, while chapters live separately. The
builder owns evidence mapping, greeting carry and page-history rewind. Crossing events keep their pending targets.
Thread moves replay from unretracted crossing events. A retracted event can still lie beyond the cut in `sortEvents` and
affect page history. The panel's `memoryGreetingChanged` can label a carried citation "changed" against the target's
greeting.

[Chapters](store.md#chapter-writes) cross in [the record write's transaction](store.md#a-memory-write): the route passes
`copyChaptersFromChatId`, and `memoryStore.ts`'s chapter `copy` runs after the records are written. It checks membership
and claims, including claims from malformed target chapters. A branch that cuts through a chapter leaves it behind.
Creation's newest-ten rule does not apply to copying.

### Character versions

A merge, an activation, or a snapshot deletion ([store side](../server-resources.md#character-version-store-side))
writes at most a chat's `characterVersionId`, `fmIndex`, and `loreOverrides` through `writeChatMeta`, and a Chat Binding
switch the same fields through `setChatMeta`. The chat keeps its seq, so its records, chapters, and runs stay as they
are. A pinned chat records with its snapshot's greeting and the head's `structuredMemoryLanguage` and
`structuredMemoryInstructions` ([effective character](../server-generation.md#effective-character)). The panel, evidence
retrieval, and repeat consolidation match historical greeting citations by normalized text hash, so moving unchanged
text across `fmIndex` slots keeps the match (Keep and freshness checks still require exact index and hash). A
[character duplicate](../characters-modules.md#character-duplicate) leaves pinned chats out.

### Chat files

JSON chat files carry live and trashed pages, events, threads and facts. Coverage and Page Trash survive a round trip to
another server on an unchanged transcript. Chat files omit the run history, which can contain prompts kept for writer
retries. The imported Log starts empty.

The greeting citation and `greetingKept` cross as stored, with the same "changed" label when the imported chat's
greeting differs.

`risuChat` and `risuAllChats` use `ver: 2`. Keep the optional `structuredMemory` list beside `data`, as specified by
`StructuredMemoryFileEntry`. An older reader can ignore the envelope field, while `normalizeChatMeta` would store an
extra field inside a chat.

The export path starts in `src/ts/characters.ts`.

1. `exportChat` pins the chat through `ensureFullChatLoaded`, the memory read and the detached copy, releasing in
   `finally`. It checks transcript bounds and omitted metadata after the read, retrying full hydration once if a window
   intervened. Reading records before copying the chat keeps pages from getting ahead of their messages.
   `exportAllChats` reads detached active chats first, then records serially ([Limitations](#limitations)).
2. `readStructuredMemoryFile` uses the contents route's `?view=export` to check for records at a revision. Empty and
   runs-only chats finish there, as do all HTML files. JSON binds `/package?includeTrash=1`, `/threads` and `/facts` to
   that revision when records are present. Its comment defines retries, the whole-read deadline and when a `chatGone`
   lets a refused chat export.
3. `exportChatMemory` changes only the exported copy. Its comment defines receipt removal and the seal-only rule that
   keeps [projections](projection.md#the-hypav3-projection) out of files under any algorithm or read outcome, while real
   summaries stay.

A failed memory read leaves receipts and real summaries in the JSON file so refused chat data can still be rescued. One
dialog, `structuredMemory.memoryFile.exportedWithoutRecords`, replaces `successExport` for JSON. `exportAllChats` names
the failed-chat count and continues past failures. HTML files hold
[no memory, summaries or receipts](../characters-modules.md#chat-exports). Their export uses the summary alone for the
success notice, which says the file omits records when the chat holds a row or the read failed. See
[Limitations](#limitations) for formats without records.

Import links the file adapter, chat creation, save loop and restore route.

1. Only a `ver: 2` envelope supplies records, through `importChat`'s JSON branch and `importChatEnvelope`. A chat
   history capture restores its records on the server instead ([chat history](../chat-history.md#routes-and-client)).
   `chatFileMemory` indexes the envelope; its comment owns malformed-list and duplicate-id handling. Lookup uses the
   file id before `chat.id = v4()`. No entry means no request.
2. `addChats` starts a mutation scope before the first `createChat` and calls `restoreChatMemory` in `finally`, so
   already-created chats get their restore even if a later create throws. `restoreChatMemory` attempts each chat in
   order, using `createSettled` and `restoreStructuredMemory` with the id returned by `createChat`. `importChat` awaits
   `waitForChatMemoryTransfer` for every created chat and shows `successImport` only when all restores succeeded.
3. `POST .../restore` takes `{ pages, events, threads, facts }` through `parseRestoredRecords`, which stores
   [the facts of old events](records.md#state) when a file has none. Its header owns nested-shape checks, field
   preservation and exclusions. The epoch, fence, maintenance and empty-target checks share the synchronous write step
   at the read revision. See the route header for `restored: false` and [the store](store.md#a-memory-write) for row
   validation after shape admission.

Chat files and [Markdown packages](records.md#the-markdown-package) carry `pendingPatch` and share
`parseRestoredRecords` checks for optional greeting citations, story dates, pending targets and character headings (the
`restore.ts` header). `isEvent` accepts a missing field or a well-shaped target list. Its checks leave the writer's
target cap to the writer. Native checkpoints preserve the field as part of event JSON. Earlier builds that preserve
event JSON carry the key without applying the updates.

The body cap is `RouteLimits.memoryRestoreBodyBytes`, default `MEMORY_RESTORE_BODY_BYTES` (32 MiB). `restoreMemory`
treats `restored: false` as failure and leaves an `epoch` refusal to the tab's epoch handler. `restoreRefusalOf` maps
413 to `tooLarge` for the size notice. `restoreChatMemory` names failed chats under any algorithm. Its notice accounts
for a lost answer after commit and for [the race with a send](#limitations).

### Adopting HypaV3 summaries

The [memory panel](panel.md#the-memory-panel) calls `adoptStructuredMemory`, then bodyless `POST .../adopt`. The route
reads stored `hypaV3Data`, builds with `adoptedEvents` and commits at the read revision in one synchronous step. The
`adopt.ts` header defines summary conversion, including seal rejection and greeting citation. Adoption writes only
events and makes no model call. `ADOPTED_WRITER_RUN` names no run row.

The route calls `requireEffectiveCharacter` before `writerGreeting` so adoption uses a pinned card's greeting. A missing
snapshot returns 409 `characterVersionGone`. Greeting repairs and orphan checks use the same lookup.

Adopted sources enter the normal read path. `recordedMessages` counts a stale adopted event's sources for the writer,
while `coveredMessages` requires a readable, active, unsuppressed event for the send.

### The adoption choice

`adoptionHold` and `POST .../adopt` share eligibility. A chat with adoptable summaries and no live page, event, thread,
fact or decline waits for the panel's choice, a status row that ranks below failures and above a run. Runs and trashed
pages are excluded from this test. The held chat gets no send gap question or writer hand-off
([writer](writer.md#the-writer-task)), keeping one memory owner until the choice. Plugins read real summaries while they
remain ([projection](projection.md#the-hypav3-projection)).

The route header defines when bodyless `POST .../decline` sets `adoptionDeclined` and moves the memory revision. The
writer then starts from the oldest turn.

Snapshots carry a decline. A checkpoint's `replace` preserves the live decline, even when loading a pre-decline
checkpoint. Inherit carries the decline even when `inherited` reports no records transferred. Chat files omit it, so an
import with adoptable summaries and no records asks for a choice. The restore route preserves an existing decline.
[Reset](projection.md#the-reset) separately hands an adopted chat's summary field to the projection.

## State

- `keptState` records a person's acknowledgment of the current anchors. `rerecord` requests a writer run. A checkpoint
  keeps both in the stored event. Copy and chat-file restore keep `keptState` and drop `rerecord`.
- `unsupported` reflects the evidence left after a retraction. For sections, entries and relationships,
  `flagUnsupportedSections` requires every provenance id to name a retracted event. For facts, `flagUnsupportedFacts`
  also counts missing events. Both ignore empty provenance. See [evidence review](panel.md#the-missing-evidence-tab).
- A checkpoint holds a manifest of each kind's chunks beside its messages, and a chunk is the rows' `data` verbatim
  ([A checkpoint](#a-checkpoint)).

## Coupling

- `chatStore.ts` classifies message changes. `chatStore.svelte.ts` sends the delete mark through
  [the chat write protocol](../chat-store.md). `reconcileMessageChanges` writes without a fence, so a running writer
  must handle a changed revision or window at [commit](writer.md#a-writer-run).
- The tab and send both read the shared reconciliation rule ([panel](panel.md#the-memory-panel),
  [read path](read.md#the-read-path)); [records](records.md#the-edit-route) owns repair admission and memory revisions.
- Checkpoint chunks and the load transaction are owned by
  [server resources](../server-resources.md#chat-writes-and-checkpoints).
- [Chat Trash](../server-resources.md#chat-trash) keeps the trashed chat readable. Memory lifecycle mutations that check
  the target fence return `fenced` for a trashed target. Checkpoint mutations return `chatTrashed`, and `autoSave` skips
  trashed chats.
- Chat-file `hypaV3Data` handling follows the [projection seal](projection.md#the-hypav3-projection); lifecycle owns
  which records the file carries and how restore admits them.
- Copy, restore, and adoption all write through [the memory store](store.md#a-memory-write); their source records come
  from `inherit`, `restore`, or `adopt`, respectively.

## Invariants

- A branch or confirmed tail deletion that rewinds a converted character's legacy `relationships` section restores the
  earlier standings as structured rows. `rewindPageHeadings` matches targets using live titles and aliases, preserves
  matching IDs and controls, and respects surviving per-target edits and deletions. A relationship the cut does not
  touch keeps its target. A restored one is dropped with its history if another row holds its target or adding it would
  exceed `relationshipsPerPage`. Restore rejects a page with both the prose section and the structured list.

- Entry history uses `entryId`/`entryBefore` independently of prose and relationships. Branch and confirmed-tail rewinds
  restore entry content, and retraction flags entry evidence just like section evidence. Inherited entries and their
  snapshots keep links only to inherited live non-scene pages and inherited threads. Restored entries reconcile
  duplicate slot/label keys in favor of a standing protected entry and stay within `entriesPerPage`. Rewinding a legacy
  section that became entries sets those without their own surviving change to its lines at the cut
  (`rewindConvertedEntries`).

- A reader deciding whether evidence still covers the transcript uses `reconcileMemoryEvents`'s copy. `readContents`
  supplies stored metadata. Restoring a message can make a computed stale event read active again, while stored `stale`
  and `retracted` statuses survive reconciliation.

## Recipes

- A new reconciliation reason: add it to the ordered checks in `staleReasonOf` in `shared/structuredMemory.ts`.
- A new repair: add it to the `repair` cases `applyEventRepair` applies, through
  [the edit route](records.md#the-edit-route), and send any retraction through `withRetractedEvidence`.
- A new field on a record a copy must carry: check `inheritedRecords` for fields tied to the source chat.
- A new thing a checkpoint holds: it needs its own chunks in the manifest under `CHECKPOINT_MEMORY_FIELD`, a check in
  `walkCheckpointSnapshot`, and a place in `replace`, which restores all of a chat's memory in one transaction.
- A new field on a record a chat file carries: `parseRestoredRecords`' checks cover every field of the type, so
  `pnpm check` asks for one. Make it `optional` unless every file ever written holds the field.

## Tests

- Pure record cases are in `structured/{reconcile,inherit,restore,adopt,facts,entries}.test.ts` and
  `shared/structuredMemory.test.ts`. The reconciliation tests also use a real store for live and staged reactions.
- `structuredMemoryRoutes*.test.ts` uses real apps and stores for the lifecycle routes, including round trips between
  stores. `memoryStore.history.test.ts` covers checkpoint citation replacement and staged citations.
  `memoryTasks*.test.ts` and `memoryJobs*.test.ts` cover writer repairs.
- `chatCheckpoints.test.ts` and `chatCheckpointRoutes.test.ts` exercise the checkpoint service. `restoreStage.test.ts`
  supplies crafted manifests and chunks.
- `src/ts/process/structuredMemory.test.ts` checks client hashes and scripts `authFetch` for file reads and write
  deadlines. `chatMemoryInherit.test.ts` scripts the save loop and requests and uses fake timers for the waits.
- `Chat.test.ts` and `SideChatList.test.ts` cover branch and copy. `characters.test.ts` covers receipt removal on
  duplication. `StructuredMemoryPanel*.test.ts` covers the adoption choice.
- `src/ts/storage/tests/chatStore*.test.ts`, `command.test.ts` and `RecoveryDrafts.test.ts` cover the tab's question and
  retraction mark.
- `charactersCapture.test.ts` and `charactersImportChat.test.ts` use `storeBackedServer.ts`. Its optional projection
  routes do not serve chat-file reads. An export gets the failure notice unless the test answers them, as `serveMemory`
  does.
- Server:
  `pnpm --silent test:agent structuredMemoryRoutes memoryStore server/src/tests/memoryTasks memoryJobs server/src/tests/chatCheckpoint restoreStage structured/reconcile structured/inherit structured/restore structured/adopt structured/facts structured/entries`.
- Tab and shared:
  `pnpm --silent test:agent structuredMemory.test chatMemoryInherit characters.test charactersCapture charactersImportChat StructuredMemoryPanel SideChatList ChatScreens/Chat.test storage/tests/chatStore command.test RecoveryDrafts`.
  No lifecycle cases are tagged `slow`.
- `pnpm --silent test:agent --e2e e2e/structuredMemoryUi.spec.ts` checks that HTML downloads omit page data and show the
  localized exclusion notice.

## Known Hazards

### Limitations

Unless a decision names another plan, its reference points to the
[Structured Memory archive](../../archived-plan/README.md). A number such as 5b identifies the archived slice.

- A tail deletion or branch keeps a batch change with surviving evidence (`historyIntroducesEvents`). A branch flags the
  mixed text `unsupported`. A deletion leaves it unflagged. A later cut removing the last contributor can rewind it if
  history remains. (Structured Memory Writer Cost D29)
- [Flush](page-updates.md#settling-a-batch) drops targets lost to rebuild or omitted from a copy. Refused or trashed
  targets stay queued. (Structured Memory Writer Cost D30)
- Stale events and those marked for re-record wait for eligibility or replacement. Keep clears a mark only when it
  writes a repair. (Structured Memory Writer Cost D28)
- `removeRetractedEvents` leaves historical references in receipts and runs. Chapters can be out of date and flagged
  sections keep [revert offers](panel.md#the-missing-evidence-tab). Losing the last event while pages, threads or facts
  remain prevents summary reset. (Owner, 2026-11-20)
- `staleReasonOf` sees relative source order and gaps. The stored `index` has no capture boundary, so a repeat following
  an earlier deletion can read as `inserted`. Keep can accept it. (D4)
- A send can start during delete confirmation and use a message later deleted. A new message lock stops the deletion,
  but otherwise the job can outlast retraction. A hung coverage read can delay the question and deletion indefinitely.
  (5b)
- Only confirmed tail deletes rewind page changes. `withDeletedTailRewound` uses storage order, so a backfill or
  historical re-record can block rewind of the newest turn. Middle deletes, panel retractions and re-records can flag
  the text while preserving it. (Owner, 2026-11-10)
- Edits, reverts, reshaping and bounded history can block a cut. A tail-created, unreshaped page with a retained
  creation goes to trash intact, personal edits included, unless a surviving event still supports its content. Scene
  attendance clears. (Owner, 2026-11-10)
- A `rerecord` mark can outlive a reverted edit. If the event reads active again, `automaticRerecords` skips it and
  `applyEventRepair` treats Keep as a no-op. (5b)
- Retrying a refused save as a whole `replace` loses by-ID `retract` and `rewritten` notices. Hash-detectable changes
  remain for panel repair. (5b)
- Checkpoint save synchronously reads and hashes every record
  ([measurement](../../reports/measurements/server/structured-memory-2026-11-03.md#checkpoint-save)). Load parses every
  record. Retained old runs keep prompts until a [settling commit](writer.md#a-writer-run) prunes them. (5d and owner,
  2026-11-08)
- [Chapters stay local](records.md#limitations). Checkpoint load removes chapters with no restored event.
  `memoryChapterOutOfDate` and `memoryChapterLayout` compare survivors to restored events, so a chapter made later can
  still be current. `remakeChapter` touches only its target. (Timeline Chapter Synopses C9, 2026-11-18)
- Closing the tab despite the unload warning before [inheritance](#copies-and-branches) or file restore posts leaves the
  new chat without records, notice or retry. (5c and 5f)
- A send can fence inheritance or restore, or leave target rows first. A copy can keep a coverage gap and an import
  reports a failed restore. (5c and 5f)
- A branch keeps changes whose history expired, including a page whose `create` expired. Bounded provenance may lose the
  evidence needed to flag them. `shownSections` can send `unsupported` text. Personal edits after the cut cross unless
  their heading rewinds past them. (5c)
- `duplicateCharacter` skips [memory inheritance](#copies-and-branches). Both duplication and single-chat Copy strip
  message and candidate receipts. (Owner, 2026-12-09, found-issues review)
- Export silently includes records over [the restore body cap](#chat-files). Import warns and cannot restore them. (5f)
- An all-chats export's transcript can predate its records. A stalled server can delay the file 60 seconds per chat.
  (5f)
- HTML and JSONL imports start without records. TXT exports also omit them and `importChat` has no TXT branch. Only
  HTML-file export warns of the omission. (5f)
- [Adoption](#adopting-hypav3-summaries) cannot merge summaries with existing events, live pages, threads or facts. (6a)
- `doNotSummarizeUserMessage` leaves only reply citations, so adopted user turns need [backfill](rebuild.md#backfill)
  for coverage. (6a)
- With `omitUserMessages`, [backfill folds](rebuild.md#the-swap) can attach user anchors to active events. Messages
  without a suitable event remain uncovered. (Structured Memory Reply-Only Recording D5 and D11–D13, 2026-11-13)
- Decline blocks Structured Memory's reset. Plugins keep reading stored summaries until removed through the HypaV3
  modal. A held chat can trim older history without summary coverage. The evidence lane can still return excerpts. (6c)
- A whole adopted summary can miss the card budget (`budget`) while its messages leave the prompt. Its flow title may
  fit. If embedding fails, the event lacks participants for fallback. Compaction edits pages only. (6a)
- An adopted event's `pinned` flag gives an important HypaV3 summary no guaranteed prompt slot. (6a)
- Keeping a stale adopted event leaves missing evidence missing. See `memoryRerecordTarget` for eligible replies and
  greeting fallback. An unanchored source prevents that event crossing. (6a and Greeting Source)

### Gotchas

- A chat's `firstMessageDisabled` makes `memoryChatGreeting` return no greeting. Existing greeting citations then read
  "changed" in the panel (`memoryGreetingChanged`), adoption and event repairs see no current greeting, and the orphan
  sweep no longer keeps a retracted event for its greeting citation. The writer cites no greeting either
  ([writer windows](writer.md#the-writers-windows)).
