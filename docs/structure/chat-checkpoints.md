# Chat Checkpoints and Trash: Client Requests, Restore Floor

## Scope

- Owns the tab side of chat checkpoints (save, list, load) and their dialog, chat trash requests (trash, restore,
  permanent delete), the flush and admission they share in `chatRequest.ts`, and the client side of the restore floor.
- The chat module, its trash mark, active lists, write protocol and save loop belong to [chat store](chat-store.md).
  Server checkpoints and the trash route are in [server resources](server-resources.md#chat-writes-and-checkpoints) and
  [its Chat Trash](server-resources.md#chat-trash). Chat history captures are in [chat history](chat-history.md).

## Files

- `src/ts/checkpoints/chatCheckpoints.svelte.ts` owns checkpoint requests and `chatCheckpointsDialog`, opened by
  `SideChatList.svelte`. `src/lib/Others/ChatCheckpointsDialog.svelte` owns modal actions. See
  [dialog UI](ui-theming.md#dialogs-popovers-and-portals).
- `src/ts/checkpoints/chatTrash.ts` (`confirmTrashChat`, `trashChat`, `restoreChat`, `deleteChatForever`) and
  `src/ts/checkpoints/chatRequest.ts` (flush, admission, and epoch transport shared with checkpoints).

## Flows

### Chat Trash

- User chat deletion moves the chat to its character's trash. The caller captures `chatTrashRevision` before a
  confirmation or await. The client requires an acknowledged token, flushes through `chatRequest.ts`, and sends the
  captured token to the [trash route](server-resources.md#chat-trash). The mutation takes effect in the tab through the
  answer or a server update, outside the save queue and journal. A 409 or uncertain result after dispatch triggers
  readback and a notice.
- Moving to trash keeps membership and drafts. `installChatTrashState` notifies `onChatTrashed` listeners synchronously
  on an accepted trash revision so [OOC](ooc-session.md#ooc-question) can cancel in-flight work.
- Permanent deletion settles once for the deleted incarnation across the answer, feed, and collection read. See
  `settleDeletedChat` and `removeRemoteChat` for the removal fence and collection refresh when only one member is held.
- Journaled hard deletes can receive `useTrash`. [Conflict recovery](resource-sync.md#chat-and-order-conflicts) rereads
  the collection for the retained chat's server position even if the tab already recreated the same id.

### Chat checkpoints

- The client protocol (request, preparation, and answer rules) is the module header of `chatCheckpoints.svelte.ts`; the
  server side is [chat writes and checkpoints](server-resources.md#chat-writes-and-checkpoints). The HypaV3 modal and
  the local lore draft follow a loaded chat's external replacement without writing it back.
- Checkpoint save and load share trash's bounded flush wait in `chatRequest.ts`'s `prepare`. If that wait times out,
  preparation reports `not-sent` while the shared save can still settle.
- A checkpoint load keeps the current chat's `memos`. A source created after the checkpoint reads as gone after load.
- The confirmation uses the [idle refresh](chat-store.md#summaries-and-refresh) for a loaded chat, preserving its
  window. The feed and confirmation share a pending read that covers the restored revision and the latest known
  revision. A read started by the load keeps its 60 s bound. A shared feed read keeps its 20 s bound. An already current
  chat needs no further read. A conflict or lost answer still requests fresh data.
- A restored checkpoint whose `createdAt` exceeds the JavaScript `Date` range stays selectable without a timestamp.
- The checkpoint module header gives the post-sign-in deadline and the outcome of each answer and timeout. Chat trash
  sends without that deadline.
- `checkpointLoadBusy` disables the modal controls and keeps Escape from closing it in `hotkey.ts`. A remote trash mark
  closes the modal with a notice. `loadCheckpoint` checks activity again in `beforeDispatch` (`requireActive`); a trash
  that wins after dispatch comes back as the 409 `chatTrashed` the header describes.
- The dialog disables Save As and Load while `isChatGenerating` and reconfirms (`loadChangedConfirm`) if
  `heldChatRevision` changes while `loadConfirm` is open. Their client requests recheck the lock in `prepare`.
- The server protects a repeat restore by checking `chatBaseRevision` in `server/src/data/checkpointService.ts`'s
  `load`.
- `cardForLoad` checks the captured pin against the owner's version list. An unlisted pin drops to the current card. If
  the resulting card lacks an entry a saved override names, load returns 409 `chatLoreOverrideOrphaned` before writing.
  The dialog lists those entries and asks whether to omit their overrides from the restored chat. A confirmed retry
  keeps the original chat revision and sends a `pruneToken` for that checkpoint and those entries. A different set of
  missing entries requires fresh consent.

### Restore floor

- A checkpoint load sets its replacement revision as the floor. In `server/src/data/chatStore.ts`, `applyGroup` checks
  replay and retry expiry, then the legacy delete and trash refusals, then generation locks before checking the base.
  Revision and floor conflicts carry no `reason`; the tab reads back and discards stale work through `acceptRemoteChat`,
  or [defers](chat-store.md#deferral) for a local stream. `flushResources` reports a discard as
  `chats/<chaId>/<chatId>`.
- Old work is refused only while its base is below the floor, so nothing moves that base past it (`installRead` holds no
  revision for a busy chat; `acceptRemoteCollection` keeps a create's replay and the old base of later edits).
- One by-id case takes two rounds: an `append` whose `after` anchor the load removed keeps epoch and incarnation
  (`replace` keeps `seq`), so `reanchorGoneAppends` rewrites it and resends alone with a new `groupId` on its old base.
  The floor refuses it again; recovery finds no gone anchor and discards it with the notice.

## State

- The trash mark, its acknowledged revision and the active membership these requests change are chat store state
  ([State](chat-store.md#state)).

## Coupling

- `installChatTrashState` in the chat module takes the trash mark from trash route answers as from every other delivery
  ([summaries and refresh](chat-store.md#summaries-and-refresh)).
- Which ops a stale base may still carry is the [by-id ops](chat-store.md#by-id-ops) contract that the restore floor
  enforces.

## Invariants

- Visible lists and opening a chat use the active readers in [chat store invariants](chat-store.md#invariants);
  `confirmTrashChat`'s generation check is stated there too.

## Recipes

- A new trash or checkpoint action goes through `chatRequest.ts`'s flush and admission, as [Chat Trash](#chat-trash) and
  [Chat checkpoints](#chat-checkpoints) describe.

## Tests

- Focused: `pnpm --silent test:agent chatCheckpoints chatTrash`.
- `src/ts/checkpoints/tests/checkpointServer.ts` wraps [`StoreBackedServer`](resource-sync.md#tests) with the real
  checkpoint service and controls load admission, commit, and lost answers; its policy routes are real too.
- `src/lib/Others/ChatCheckpointsDialog.test.ts` mocks the checkpoint client to check dialog actions.
- Not tested: the client's two-round gone-anchor repair after a checkpoint load (`resourceSyncChats.test.ts` exercises
  it for another cause); checkpoint preparation after a conflicting reorder is reported by `markOrderDiscarded`.

## Known Hazards

### Limitations

- The chat trash view hides group-owned chats. The server purges them after `chatTrashDays`, and a trashed group owner
  expires from the character trash on its usual schedule. Decision: owner, 2026-11-23
  ([archive boundary](../../STRUCTURE.md#data-and-persistence)).
- A drag or plugin reorder built before another tab trashes a chat can still be a valid permutation. It can move the
  trashed chat's slot and change where it reappears on restore. Decision: owner, 2026-11-22 (fencing order writes on
  active membership is a server change for a cosmetic effect).
- A checkpoint request abandoned at its 30 s bound may still land: a restore pressed again is refused by its base
  revision or repeats harmlessly, and a Save As can appear in the list after its failure message. Decision: Bounded
  Client Waits D2 and D4, [archive](../archived-plan/README.md).
