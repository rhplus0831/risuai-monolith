# Draft Recovery: Journal, Composer Rows, Recovery Drafts

## Scope

- Owns journal durability and eligibility, composer-row storage, boot recovery, and recovery drafts.
- Not here: save cycle and conflicts → [resource sync](resource-sync.md); chat module → [chat store](chat-store.md);
  composer timing, hand-off, and guarded restore → [chat pipeline](chat-pipeline.md#composer-and-drafts); the dialog →
  [UI and theming](ui-theming.md); `sync` events → [diagnostics](diagnostics.md).
- A `Decision:` plan name resolves through [the archive](../archived-plan/README.md).

## Files

- `src/ts/storage/draftJournal.ts`: durable store and tab ownership; `createDraftJournal`, `pageDraftJournal`,
  `DraftJournal`, `JournalBefore`, `JournalChatOp`, `checkComposerValue`.
- `src/ts/storage/journalEligibility.ts`: content admission boundary; `isJournalEligible`, `JOURNAL_EXCLUDED_KINDS`.
- `src/ts/storage/journalRecovery.ts`: boot classification and explicit Apply; `recoverJournal`, `decideRecordRecovery`,
  `decideChatRecovery`, `decideUnsentChatRecovery`, `decideChatOpsRecovery`, `decideOrderRecovery`,
  `recoveryDraftDetails`, `applyRecoveryDraft`.
- `src/ts/storage/chatStore.svelte.ts`: chat and order journal projections and installation; `chatJournal`,
  `captureChatConflict`, `beforeValues`, `installRecoveredChat`, `installRecoveredOrder`, `onChatRemoved`,
  `captureRecoveryChatWrites`.
- `src/ts/storage/resourceSync.svelte.ts`: journal adapter; `journalRecords`, `journalChatViews`,
  `refreshJournalRecord`, `flushJournal`, `queueConflictDraft`, `captureRecordConflict`, `captureRestoreJournal`,
  `writeRestoreJournal`, `heldRecordSnapshot`, `adoptRecoveredRecord`, `adoptRecoveredChat`, `watchRecoverySave`.
- `src/ts/storage/recoveryDrafts.svelte.ts`: reactive draft view; `recoveryDrafts`, `exportDrafts`.
- `src/ts/storage/editorDraftGuard.svelte.ts`: close warning and journal copies of
  [editor drafts](ui-theming.md#editor-drafts); `guardEditorDrafts`, `storeEditorDrafts`.
- `src/lib/Others/ReloadNotice.svelte`: draft notice and Review entrypoint; `recoveryDrafts.open`. Owned by
  [global API](global-api.md#terminal-and-reload-notices).
- `src/lib/Others/RecoveryDrafts.svelte`: review dialog; `recoveryDraftDetails`, `applyRecoveryDraft`. Owned by
  [UI and theming](ui-theming.md).
- `src/ts/process/composerDrafts.svelte.ts`: composer timing and journal-row lifecycle; `createComposer`,
  `restoreComposerDraft`. Owned by [chat pipeline](chat-pipeline.md#composer-and-drafts).

## Flows

### Journal store

- `createDraftJournal` and `DraftJournal` own the store contract: keys, layers, version fences, reservations, budgets,
  expiry, owner locks, and transaction failure behavior. Read the module header and the `checkJournalRow` comment in
  `src/ts/storage/draftJournal.ts`; `pageDraftJournal` owns the page's shared instance.

### Eligibility

- `isJournalEligible` gates journal writes and recovery. Read the `journalEligibility.ts` header for the free-text
  policy before widening admission. An editor field that can hold a key, or belongs to a provider or plugin, sets
  `mayHoldKey`, which keeps its text out. Decision: Durable Drafts D1, Q2, archive.

### Composer API

- `composerDrafts.svelte.ts` keeps separate browser-wide rows for editable text and a send hand-off. Clear and send
  match the observed writer id and version, or the entire legacy value (`ComposerMatch`). `beginSend` reschedules edits
  made while the captured snapshot waited for history. See [chat pipeline](chat-pipeline.md#composer-and-drafts) for
  timing and guarded restore. `checkComposerValue` checks the `sent: "draft"` marker against its `userMessageId`.
- A row stores the link between its boxes (`pair`, without `language` while the translation is missing) and whether the
  Draft is still as its hook wrote it (`hookDraft`). `linkBoxes` puts both back with the text after a reload, another
  window's write or Apply. That translates nothing by itself.
- A new hand-off carries the sending page's `tabId`. `readComposerSend` hides another tab's hand-off while that tab
  holds its owner lock. Reclaiming the id clears the prior page's ownership before writes start. Older rows remain
  readable.
- When a different send displaces an unlanded hand-off, `putComposerSend` moves the snapshot to a recovery draft in the
  same transaction, preserving its expiry. The chat and message id identify it. Without storage it stays on the page.
  `settleSend` reaches displaced rows too. Success removes the hand-off and recovery row, while failure updates matching
  request identities and releases ownership even if the request id stays the same.
- Text typed before `restore` has shown the stored draft moves that draft to a recovery draft too (`putComposer` with
  `unseen`), and the notice offers it. The app's own writes (a failed send put back, a closed screen's text, the rest of
  a landed send) do the same to another tab's newer draft. Otherwise the later write of two open tabs wins.
- Back from Settings, the box takes what another window wrote over its stored text, or empties if that window sent or
  cleared it. Text typed or put back here becomes a recovery draft first (`fileTyped`), unless it was that window's own
  (`theirs`), that window went on with it, the list has it already, or a user message added since the screen closed is
  this text or begins with it (`isSentText`). If that window took the row while the box still showed the text, the box
  drops it only when a new message sent elsewhere is this very text (`sentElsewhere`).
- When `restore` finds a failed send landed, only what it sent goes (`besideSent`). `state` on an editable row marks a
  send put back whole and unchanged since, so an unchanged original does not come back.
- `putComposer` with `takeOver` clears the page's own copies of that hand-off (`handoffs`, a displaced one in
  `memoryDrafts`) only after the draft was written. A skipped, failed or stale write leaves them as the send's remaining
  copy. Without a journal (`off`) only the hand-off the call found is dropped.
- Apply restores the snapshot into the original chat's empty composer. Dropping a deleted attachment removes both ids.
  With no message id, `restoreRecovered` clears the chat's earlier retry. Discard removes the snapshot. The dialog
  checks `composerDraftLanded` to disable Apply when the mirror holds the user message.
- For automatic cleanup of a listed snapshot, mirror evidence starts `retireConfirmedComposerDraft`. A detached
  `chatRows` read must confirm the user row at the requested revision in the current epoch. The pass retries a moved
  revision once, shares a 15 s deadline and aborts on rerun. A failed read or delete keeps the snapshot and its inlay
  claim for a later attempt.
- The composer's module-level `onChatRemoved` listener clears browser rows even without a mounted screen. It receives
  permanent deletions, including a retained last-chat placeholder, and character removal (`chatId: null`). Moving to
  [Chat Trash](chat-checkpoints.md#chat-trash) keeps the chat and its drafts. Unloading also keeps them.

### Journal writes

- The adapter's `refreshJournalRecord` projects intent independently of sendable operations. After startup seeds
  versions, `flushJournal` sends record and chat/order deltas through `draftJournal.ts` in one serialized transaction.
  [Boot recovery](#boot-recovery) hands old rows to the adapter.
- `DraftJournal.write(items, removals, drafts)` returns commit status and outcomes for writes and drafts. `writeBatch`
  stages a key's replacement and paired removals together. It checks budgets in write order and stores the final row
  once. If a replacement exceeds budget, its source row and removal fences stay unchanged. `flushJournal` tries a
  skipped write again when its target changes, at hide, and after 30 s.
- The save cycle flushes pending deltas before its first dispatch, including conservative `sent` marks for every batch
  in that cycle. Creates alone wait for IndexedDB, bounded to 200 ms by `waitForCreateJournal`; chat prefixes also
  require [split confirmation](#split-confirmation).
- A record layer's `before` (`journalBefore`) is the patch back to the saved copy its edit was made on, empty when the
  edit was set back by hand to that copy. It is left out when it could hold a header the journal may not store, when the
  row lacks an unanswered save for that reason (`before` would deny it), or when the row fits only without it.
- Later outcomes and changes outside a cycle use the 500 ms journal timer. After a failed transaction automatic retries
  start at 1 s and double up to 30 s until a write commits. Pre-dispatch and split confirmation flushes can still run
  immediately. `visibilitychange` to hidden and `pagehide` flush even during a running save, including deferred large
  values. See `flushJournal` for throttling and size handling.
- On [restore halt](live-updates.md#restore-halt), `haltForRestore` takes the record, chat and order views through
  `captureRestoreJournal` and copies pending conflict drafts separately, all before any write settles.
  `writeRestoreJournal` writes them under their old epochs outside the normal queue. Late answers and lifecycle handlers
  cannot replace them. The next boot drafts surviving old-epoch rows. Unsaved editor text goes along through
  `storeEditorDrafts`, before the notice and again after its OK.

### Chat journal

- `chatJournal` supplies detached cached layers to the adapter; it never takes work or changes the mirror. By-id ops'
  local `before` sidecars belong to this projection (`JournalBefore`/`JournalChatOp` in `draftJournal.ts`); only ops
  travel on the wire. A resend or refused layer keeps the sidecar only of an op that replaces a whole list
  (`replacesChatList`), in `befores` beside its exact ops. Sidecar retention and layer invalidation are documented on
  `beforeValues` and `chatJournal`.
- Compact wire ops (`patchText`, `patchLore`) use whole values in `journalForms`. An in-flight, requeued or parked
  resend containing `patchText` projects as `refused`. Unless the chat holds it, boot drafts it, because replaying the
  whole value would bypass the wire preconditions. A `patchLore` resend keeps its op, and boot replays an unsent lore
  list as the entries it changed (`replayedOp`), so an entry saved elsewhere refuses it. Every unsent op goes out with
  the [expectation](chat-store.md#by-id-ops) from its `before`.
- Chat/order deltas share the adapter's journal queue and transaction. See `flushJournal` for layer bookkeeping.
- A lost reorder answer returns the current vector to `latest`. The older attempts used by conflict readback stay in
  `lostOrderAttempts` in memory. See [By-id ops](chat-store.md#by-id-ops) for live reconciliation and
  `decideOrderRecovery` for boot's use of durable vectors.
- Character removal journals the record delete and invents no per-chat deletes. Parked resends and unanswered in-flight
  groups stay until an authoritative outcome; re-add restores them, and an acknowledged parent deletion replaces old
  intent with creates for the re-added chats.
- `stopResourceSync` and restore halt detach the journal listeners and clear queued keys and timers.

### Split confirmation

- A [split batch's](resource-sync.md#batch-composition) prefix is a resend marked `unconfirmed` under the batch's id.
  `takeChatWork` withholds it until the journal confirms: the id must not reach the server as a prefix while its
  recoverable row still names the whole batch.
- The adapter's `flushJournal` hands the per-item outcome to `chatJournal.confirmSplit` or requeues the write. A stale
  outcome retries. Skipped, ineligible, or repeatedly failed writes permit dispatch as described in
  [Limitations](#limitations). A [flush](resource-sync.md#flushresources) can time out while waiting for confirmation
  without releasing the prefix.

### Conflict capture

- Before accepting the server copy after a failed merge, `captureRecordConflict` and `queueConflictDraft` capture
  discarded local edits for a recovery draft; the next journal flush persists it. Chat and order losses enter through
  `chatJournal.setConflictListener` and `captureChatConflict`. Those comments define which intent is abandoned; explicit
  `discardRefused` omits the chosen discard while capturing collateral losses. A chat held only as a window keeps its op
  layers without a `createSnapshot`, as a recovered resend does ([selection](chat-store.md#selection)).
- A merge that gives up a value left as a [lost write](resource-sync.md#record-merge) sent it queues the same draft.
- A draft lasts `JOURNAL_ENTRY_TTL_MS` from the conflict or from the boot that files it, however long its change had
  waited for the server. A filed row's `changedAt` keeps the time of its change.
- `flushJournal` writes conflict drafts in the transaction that removes replaced layers. Read `queueConflictDraft` and
  `flushJournal` for failure and retry behavior, including the stable ids shared with restore snapshots.
- A draft that cannot be cloned fails alone (`journalFailed` `uncloneable`, answer `failed`). The cleanup, writes and
  other drafts of its batch still commit, so its replaced layers go without a draft and `flushJournal` does not retry
  it.
- `showReloadedNotice` links the notice of refused work to its captured drafts by id (`refusedDrafts` in
  `src/ts/alert.ts`), before they are stored. That notice offers Review and ends with its drafts. For a draft that was
  not stored, `tellUnkeptDrafts` shows a plain notice in its place, once, with a chat's text up to the limit in
  `refusedText`.
- Committed captures refresh `recoveryDrafts`.

### Boot recovery

- `loadData` awaits `recoverJournal` after first-boot defaults and before maintenance and `initializeChats`. Recovery
  classifies rows against the server baseline. It installs recovered character fields through `writeCharacterFieldsAt`
  and other records through normal writers before installing chats/orders, then reconciles selection and language. This
  preserves recovered first chats and avoids running import transforms again. See
  [boot load](resource-sync.md#boot-load).
- A recovered character deletion keeps the adapter's delete-first path: if an earlier update wins the race, the delete
  conflicts, `adoptInDoubt` recognizes the update during the read, and the next cycle deletes on its revision.
- Replayed and satisfied rows hand their stored epoch, layers and versions to `adoptRecoveredRecord` or
  `adoptRecoveredChat`. Their comments explain the first flush after sync starts and the effect of an intervening
  reload. An installation that throws reports `journalSkipped` `format` and retains the row for another boot. A failed
  move to drafts reports differently (below).
- `recoverJournal` adopts orphaned rows, purges expired drafts and reserves this tab's rows before classification. On
  failure or the shared 5 s deadline, boot continues and a healthy journal stays open for this page's writes.
- A record that cannot move to drafts, for want of room for example, stays reserved and reports `journalFailed` with
  reason `write`. So does a chat whose newer pending work could not move to its draft, and a chat or order row that boot
  would not send any more (too old, or another epoch). The other entries are still recovered. Any other whole chat or
  order row that cannot move stops installation.
- A row's age never deletes it, but a row older than `JOURNAL_ENTRY_TTL_MS` is never sent.
- Before a row becomes a draft, `recordHolds`, `chatHolds` and `orderHolds` look for its changes in the server's copy,
  because only the answer to its save may have been lost. A row whose changes are there is settled. A saved value that
  another device changed again becomes a draft, since the copy cannot tell it from an unsaved one.
- A settled row is gone for good, so these comparisons never guess. Where a row does not tell what its edit changed (a
  list or a record without its `before`, a `createSnapshot`), only an equal copy counts. Newer work behind a save that
  can still arrive is not settled either, because that save could undo it.
- Once recovery has ended (`yieldReserved`), newer work for a target whose row is still reserved takes the row's key and
  moves the row to a recovery draft in the same transaction. The other reserved rows wait for the next boot.
- A row that needs its chat's whole text is settled after everything else was installed, each chat on its own. Boot
  waits for these reads until the deadline. A chat still unread keeps its row and is read again at growing intervals
  while the page lives. By then this page may have edited the chat (`hasChatJournal`), which makes the old row a draft.
- `ReloadNotice.svelte` says that edits still wait while `recoveryDrafts.waiting`, the number of reserved rows, is above
  zero.
- Neither boot nor Apply checks character trash expiry; the server expires trashed characters
  ([purge](server-resources.md#character-trash-store-side)).

### Chat recovery

- `recoverJournal` classifies with `decideChatRecovery` and `decideOrderRecovery`, then installs admitted work through
  `installRecoveredChat` and `installRecoveredOrder`. Rows with missing parents, malformed data, or refusals become
  drafts.
- Only chat and order rows in the current epoch require membership. Recovery snapshots their parents' `memberIds`,
  including trash, and again for each chat it reads, since the read may reveal a deletion.
- `decideChatOpsRecovery` checks final values for landed by-id work and uses before-values to qualify replay, against
  the revision the whole-chat read installed.
- Resends preserve original ops, base and id for `retry: true`. Newer pending work must move to a draft first. A pending
  `selectCandidate` also goes to a draft even on an unchanged chat, unless it shows that reroll already. Apply reports
  this click as skipped and leaves the current selection alone.
- An installed resend puts its fields, map entries and lore entries in the chat's summary and in a chat that is held or
  loaded at its base revision before the acknowledgement (`showRecoveredFields`), so an edit typed meanwhile starts from
  them. On another revision the older value stays shown, and an edit that [names it](chat-store.md#by-id-ops) conflicts
  once the resend has landed. Its message edits, list ids and memo pins appear with the read after the acknowledgement.
- A legacy journaled hard delete can still reach `installRecoveredChat`, together with its character's order. Once boot
  is over, both become drafts instead. The batch route refuses a fresh hard delete with `useTrash` for a retained chat.
  Readback captures abandoned work and restores the chat's server position. See
  [Chat and order conflicts](resource-sync.md#chat-and-order-conflicts).
- Before replay, `replayedHypaV3Data` identifies real summary values a Structured Memory projection could supersede.
  `keepRecoveryMemory` files each distinct value as a memory-only draft. If filing fails, the row becomes a draft whole.
  The scratch walk accounts for mode changes inside the group and in recovered settings, preserving the original ops,
  base revision and retry id. See the [projection rules](structured-memory/projection.md#the-hypav3-projection).

### Recovery drafts

- `recoveryDrafts` mirrors `listDrafts` and includes page-only displaced composer sends when storage is unavailable. Its
  module header and `remove` comment define filtering, expiry and failed-delete behavior. `recoveryDraftDetails` names
  drafts, determines Apply availability and marks a character `deletion`, which the row and its Apply question state.
  Export keeps the draft and reads its original intent even after a partial Apply. A composer snapshot shows the text to
  copy (`messageText`).
- The date shown is `changedAt`, or `createdAt` without one; the time left counts from `createdAt`. The oldest change
  stands first (`inOrder` in `src/ts/storage/recoveryDrafts.svelte.ts`), so applying from top to bottom repeats the
  changes in their order.
- A hidden page files each changed editor draft (`putEditorText`) as a displaced send with `editor` set. `listDrafts`
  offers it once that page is gone, to copy or discard. A text saved, cancelled, emptied or discarded in its page takes
  its row along.
- [Reload Notice's Review](global-api.md#terminal-and-reload-notices) and Settings → Advanced "Recovered changes"
  (`adv.recoveredChanges`, shown while drafts exist) both call `recoveryDrafts.open`.

### Apply

- The dialog calls `applyRecoveryDraft` to apply explicit intent through normal writers in a mutation scope. Its comment
  defines admission, expiry, layer priority and the stable id for a recreated chat. `recoveryDraftDetails` blocks edits
  to [archived groups](characters-modules.md#archived-groups), leaving Export and Discard available. A chat made offline
  in a character made offline names that character's draft, which has to be applied first.
- Apply does not check character trash for record, chat and order drafts. A composer snapshot waits until its
  [character](characters-modules.md#character-trash) and chat are out of the trash. It also needs the chat open with an
  empty box: without one (`hasEmptyBox`) a refused Apply says so.
- A fresh Apply to a chat in [Trash](chat-checkpoints.md#chat-trash) requires restoration. The dialog shows the block
  and `writeRecoveryDraft` rechecks it after loading. A repeat Apply with an existing confirmation still checks that
  save.
- `loadChatForApply` calls `ensureChatLoaded` for full history and metadata, then refreshes a stale chat after any
  blocking recovered resend. Apply keeps the draft if it cannot verify the current target. An OOC exchange the server
  already holds exactly counts as saved.
- A server memory or OOC refusal marks the draft's chat discarded in the scoped flush. `ackChatWork` passes the group's
  `refusedMeta` to Apply, including on a remembered answer. Apply stores the narrowed remainder in the draft's format 3
  row. Ambiguous legacy receipts keep the source without guessing which edits landed.
- A translation the server ignores and a by-id edit whose target it answers `missing` go to Apply's skipped content
  (`settleRecoveryWrites`). `ackChatWork` leaves their preservation to Apply, so they do not also generate a conflict
  draft.
- A draft holds a chat's lore, lore overrides, bookmarks and modules as whole lists. `mergeChatLists` applies only what
  the edit changed, by entry id and compared with its `before`, so entries added since stay. Without a `before` nothing
  counts as removed. A lore change that was on its way holds single entries instead (`patchedLore`). Both pair two
  versions of a lore entry without an id by its name, or by a folder's key, and put an entry whose folder is gone at the
  top level.
- A HypaV3 list is not merged: Apply skips it, and the draft keeps it, while the chat holds another list than the one
  the edit replaced or made (`staleHypaV3Data`).
- The question before Apply names what the draft replaces although it changed since its edit
  (`recoveryDraftReplacements`). Apply compares again: with a unit the question did not name it writes nothing and
  returns `superseded`.
- For a chat draft the question loads the chat and walks the ops by the rules of Apply (`draftOutcome`). It names each
  message field, chat field, and entry of a lore list or map, that changes and holds none of the draft's own values:
  those its ops replaced and those they write. An op that does not tell what it replaced names every difference. What
  Apply skips is not named.
- A chat order is named unless the held one is the one the edit was made on, the draft's own `sent` one or already as
  the draft puts it (`replacesNewerOrder`).
- A record draft goes into the current record by the units of a [live merge](resource-sync.md#record-merge)
  (`mergeRecordDraft`), compared with the held copy at its base revision or else the one its `before` leads back to. The
  draft wins a unit that changed since, and the question names it.
- Without either copy nothing counts as removed and every difference is named. Apply then answers with the list entries
  the draft lacks (`maybeDeleted`), because they stay whether they were deleted in it or added since.
- An applied `characterOrder` goes in whole and then through `checkCharOrder`, which adds the characters it lacks.
- An earlier `sent` text of the draft may have landed. As in a live merge, a unit that still holds it is this client's
  own, so the draft's newer value goes in without being named.
- Memo pin changes use the [targeted memo write](chat-store.md#map-merges) to preserve concurrent edits. Apply reports
  missing memo ids and keeps their flags as skipped work. If no write is possible, it keeps the original draft.
- A recovered delete leaves a message whose text changed since the delete was made. Apply reports it as skipped, like a
  missing one.
- Apply skips an edit of a reply's text while another reroll is shown than the one it was made on, and the draft keeps
  it for when that one is shown (`editsOtherReroll`). An edit made before the reply had rerolls belongs to the first.
- `recoveryApplyAttempts` keeps the save answer for this page across the dialog's bounded wait. A repeat Apply checks it
  without issuing fresh edits or asking for confirmation. Once a partial answer settles, a fresh Apply sends only the
  durable remainder, including after reload.
- For records and orders, `watchRecoverySave` verifies the applied value or vector against the save result or server
  state. A later edit can satisfy the flush without saving the draft's content. In that case the dialog reports
  `superseded`, keeps the draft and asks for confirmation before the next write.
- For a real `hypaV3Data` refused by Structured Memory, see `applyRecoveryDraft`'s filing contract and the
  [projection rules](structured-memory/projection.md#the-hypav3-projection).
- `flushResources({ scope })` must save the affected keys without `discarded` or `refused` before removal. A conflict
  keeps the draft for a fresh Apply on the revision the conflict reload installed. `applyChatOps` and
  `applyRecoveryDraft` specify which skipped content is kept in an ops-only draft. The dialog uses `kept` to show
  `recoveryDrafts.skippedKept`. A whole-chat replacement with no by-id write against an existing chat writes nothing and
  keeps the draft, and so does a `createSnapshot` without ops; `applied: false` drops the dialog's applied line.
- If removing the source fails after a confirmed save, `appliedNotRemoved` tells the user to discard it. If filing
  skipped content fails, `appliedNotFiled` names the items only the source still holds and asks to export it first.
  Either way Apply is disabled for the page (`recoveryDrafts.markApplied` keeps the reason); after reload, its question
  names the later edits it would replace.

## State

- `draftJournal` keeps a page-local version counter, removal fences, and reservations. The adapter's `journalRecords`,
  `journalChatViews`, and pending-key sets are described under [Journal writes](#journal-writes); the chat module's
  `journalChats`, `journalOrders`, `createSnapshots`, and `beforeValues` under [Chat journal](#chat-journal).
- `conflictDrafts` holds detached captures with stable ids until [their commit](#conflict-capture).
- `recoveryDrafts` is the reactive view, tagging rows from another epoch as `otherEpoch`. The notice of refused changes
  and the reminder of other drafts are dismissed each for itself, page-locally and for the rows they spoke for: one
  filed later brings them back. Discard and confirmed Apply remove rows from the view, the journal and that notice.

## Coupling

- `startResourceSync` connects the chat module (`chatJournal.setListener`, `setConflictListener`).
- The adapter alone writes mutation rows; `journalRecovery.ts` moves and releases them.
- `composerDrafts.svelte.ts` journals composer text with its [input translation](translation.md#input-translation) pair.
  That text (`kept`), the pairs (`reverseDrafts`) and [message editor drafts](chat-store.md#message-editor-drafts)
  survive a remount in tab memory. Composer text that was stored when the screen closed then follows its row
  (`recheckComposer`): another window may have changed, sent or cleared it.
- A remote send ([network jobs](network-jobs.md#remote-send)) ends with the local send's shapes, so a hand-off row's
  restore and its retained request id follow the same rules; the relay command id is that request id.
- Characters hold no TTS key ([character creation](characters-modules.md#character-creation)), so they need no journal
  exclusion. A change that lets a character carry a key must exclude it in `journalEligibility.ts`.
- [Inlay claims](assets.md#inlay-claims) renew attachments from the unexpired rows `DraftJournal.listComposerValues`
  returns, including active hand-offs and displaced sends. Removing a row ends its renewal.

## Invariants

- Journal failures never fail a save. See the `draftJournal.ts` header for transaction and failure rules.
- [`isJournalEligible`](#eligibility) gates every incoming layer; a refusal excludes the layer wholesale rather than
  stripping fields. Layer roles determine intent, while versions only fence writes and removals within a page.
  [Boot recovery](#boot-recovery) replays only safe work from the same epoch and the last two days; other eligible work
  that the server lacks becomes a draft, never a direct replay.
- Recovery never seeds the server baseline with local intent: `persisted` and the boot cache's captured texts stay
  unchanged.

## Recipes

- Changing a composer payload requires checking the old and new row formats in `checkComposerValue`, draft and hand-off
  writes in `createDraftJournal`, and restoration in `createComposer`.
- For a new record kind, decide its [journal eligibility](#eligibility) and check its [boot recovery](#boot-recovery)
  alongside the [persistence recipe](persistence.md#recipes).

## Tests

- Run
  `pnpm --silent test:agent draftJournal editorDraftGuard journalEligibility journalRecovery resourceSyncJournal RecoveryDrafts bootstrap.restoreSnapshot`.
  No cases are tagged `slow`.
- `e2e/multiClient.spec.ts` checks recovery drafts for edits to a chat another tab deleted and for overlapping edits to
  one message.
- `src/ts/storage/tests/fakeLockManager.ts` models callback turns, `ifAvailable` and waiting-request signals.
  `src/ts/storage/tests/draftJournal.test.ts` and `draftJournal.durability.test.ts` use it with `fake-indexeddb`, an
  injected clock and fake timers. Include `src/ts/process/composerDrafts*.test.ts` for hand-offs, inlay claims and
  closed chat screens, and `src/lib/ChatScreens/DefaultChatScreen.unsentText.test.ts` for unsent text on the mounted
  chat screen.
- `src/ts/storage/tests/resourceSyncJournal.test.ts` uses `src/ts/storage/tests/mutationStoresHarness.ts`,
  `fake-indexeddb`, the lock fake, fake timers, captured lifecycle listeners, and a transaction-completion barrier for
  adapter journal writes.
- `src/ts/storage/tests/recoveryBootServer.ts` adds the real boot route to [`StoreBackedServer`](resource-sync.md#tests)
  and can force a fallback read.
- `src/ts/tests/bootstrapPage.ts` supplies a browser per case. Closing a page stops sync, closes the journal and removes
  listeners. The caller resets modules for a reload while keeping IndexedDB, the lock manager and simulated time.
- `src/ts/tests/bootstrapJournalRecoveryHarness.ts` checks the same tab ID and durable rows on reopen in
  `src/ts/bootstrap.journalRecovery.test.ts` and `src/ts/bootstrap.journalRecovery.chats.test.ts`.
  `src/ts/bootstrap.restoreSnapshot.test.ts` switches servers and checks that old-epoch work becomes export-only drafts.
- Manual crash coverage: `util/playwright/checkDurableDrafts.mjs` uses a persistent Chrome profile to exercise a kill
  before dispatch, after server commit with the answer held, and during an uncommitted journal transaction.
- Not tested in a browser: pending writes across a back/forward cache return. `runBfcache` navigates after a flush.
  `resourceSyncChats.test.ts` simulates a page surviving `pagehide` to check keepalive answers and later edits.

## Known Hazards

### Limitations

- After reload, retrying a missing-chat Apply recreates its destination if another writer permanently deleted it after
  the original create. The destination uses the draft's id and the server keeps no tombstone. Decision: DD3,
  [durable drafts audit](../reports/audits/finished-plans/durable-drafts-2026-10-29.md#dd3--retrying-a-missing-chat-apply-creates-another-copy).
- [Split confirmation](#split-confirmation) can release a prefix without a durable split record after two failed writes,
  when journaling is off, or when the row is skipped or ineligible. See `decideChatRecovery` for the oversized pending
  batch rule. Decision: Durable Drafts D7, archive.
- Quarantined chat intent stays local: eligible, in-budget refusals are journaled and become recovery drafts on the next
  boot. Server backups omit them. File backups, compatible exports and Storage snapshots report them through
  `backupRefusedNote` in `src/ts/drive/backuplocal.ts`. Decision: Durable Drafts D5, D8, archive.
- A Retry or edit that releases a complete loaded chat's refusal as a whole-chat replacement can conflict on a stale
  base. A windowed chat replays its retained ops instead, and a multi-id removal or a text edit whose expectation no
  longer matches conflicts on an older base too. The [normal conflict path](resource-sync.md#chat-and-order-conflicts)
  drafts eligible abandoned work. Decision: as above.
- An `expired` answer quarantines a recovered group's rejected and newer ops. Retry uses those ops and a fresh id
  because its message edits never entered the mirror. Discard accepts the server; boot drafts the refused layer.
  Decision: the archive's Durable Drafts entry; no automatic fresh id is D2 (f).
- A recovered acknowledgement with a chat revision, including a remembered answer, marks the chat stale. Its
  [idle refresh](live-updates.md#chat-live-updates) follows the held coverage. The mirror can lack recovered message
  edits until then and newer local work can delay the read. Decision: Durable Drafts D2 (a), archive.
- An IndexedDB write started in `pagehide` can be lost on unload. The hide flush can protect a page that stays alive
  while hidden. See the [Chrome observation](../reports/measurements/client/durable-drafts-observations-2026-10-29.md)
  for the lifecycle and lack of a `localStorage` fallback. Decision: the archive's Durable Drafts entry.
- A kill before the journal commit loses an edit unless its batch already committed on the server. Queueing, throttling
  and failed transactions can extend the loss window past the 500 ms save debounce and journal timer. Decision: Durable
  Drafts D7, archive.
- If a create's dispatched mark misses its 200 ms bound, and the create lands, its answer is lost, and another writer
  deletes it, recovery can recreate it once after a crash. Decision: Durable Drafts D7, Out of scope, archive.
- The journal drops oversized changed layers and retains unchanged ones. The large-record throttle adds a nominal 5 s to
  the loss window. See the `draftJournal.ts` header and `flushJournal`'s comment. Decision: Durable Drafts D3, D7, Q4,
  archive.
- Conflict cleanup can commit without a draft when the journal is off or the draft is ineligible, over budget or
  uncloneable. See [Conflict capture](#conflict-capture). Decision: Durable Drafts D1, D6, archive.
- A conflicted Apply keeps its source and can also draft the abandoned edit. A superseded parked resend can become a
  draft even if it landed, because a list cannot verify that. See [By-id ops](chat-store.md#by-id-ops) for edits
  answered `missing`. Decision: Durable Drafts D8, archive.
- An early cycle exit can leave a `sent` or `resend` mark for a batch that never dispatched. Recovery drafts such a
  create if its target is still absent. Decision: owner, 2026-11-10 (known-issues review): the conservative draft is
  preferred.
- A metadata before captured from an unloaded summary may differ from raw storage (for example, omitted `pinned:false`),
  so recovery may conservatively draft it. Decision: owner, 2026-11-10 (known-issues review): the conservative draft is
  preferred.
- A composer draft retyped during a send can inherit its message id through `retryIdFor`. A landed send's same-page
  settlement removes the id and keeps the text. After a reload before settlement, `restore` finds the message and
  deletes that text; other boxes stay. Keeping it would also restore sent text after uncertain delivery
  ([JR1](../reports/audits/finished-plans/cross-plan-2026-10-29.md#jr1--a-landed-send-deletes-an-identical-drafts-journal-row)).
  Decision: owner, 2026-11-10.
- A refused send settling after a chat screen remount calls `placeSend` on the destroyed composer. The new screen stays
  empty until a chat switch, remount or reload restores the hand-off, including a draft send's whole snapshot. Decision:
  owner, 2026-11-21 (found-issues review): the text is kept and the trigger is uncommon.
- A first chat Apply that fully succeeds after its 30 s wait lacks a durable completion marker. After reload, a fresh
  confirmed Apply can overwrite an intervening edit, which its question names. A reload before the answer can also
  resend the journaled group, whose identity is independent of the draft. Decision: owner, 2026-11-24 (known-issues
  review): a client-only checkpoint was tried and reverted (`913806ba3`), and a server-side condition for it needs the
  edit's before-values carried through the journal; the confirmation stays the defense.
- Apply treats matching refused HypaV3 summaries in another draft as filed. If that copy expires or is applied first, a
  later Apply can remove the last copy. Format 3 keeps both original and remaining ops, so a refused value over about 8
  MiB can exceed the row budget. Concurrent Apply can leave one tab failing the progress version check until reload.
  Decision: owner, 2026-11-24 (known-issues review): each needs independent events to coincide.

### Gotchas

- A back/forward cache return with the owner lock held is possible
  ([observed](../reports/measurements/client/durable-drafts-observations-2026-10-29.md) in one headless configuration,
  no guarantee for headed Chrome or an installed PWA): do not assume the lock keeps the page out of the cache.
- See `sameJson` in `resourceSync.svelte.ts` for recovery's compact JSON comparison and its equal-length guard.
