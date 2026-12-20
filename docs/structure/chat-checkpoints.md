# Chat Checkpoints and Trash: Client Requests, Restore Floor

## Scope

- Owns the checkpoint dialog, automatic checkpoint policy controls, trash and checkpoint requests, and the restore
  floor's effect on tab writes. Checkpoint loads replace the chat. [Chat history](chat-history.md) restores a capture as
  a new chat.
- See [chat store](chat-store.md) for trash marks, active lists and writes, [resource sync](resource-sync.md#save-cycle)
  for the save loop, and server resources for [checkpoints](server-resources.md#chat-writes-and-checkpoints) and
  [Chat Trash](server-resources.md#chat-trash).

## Files

- `src/ts/checkpoints/chatCheckpoints.svelte.ts` owns checkpoint requests and `chatCheckpointsDialog`.
  `SideChatList.svelte` opens it and `src/App.svelte` mounts `src/lib/Others/ChatCheckpointsDialog.svelte` by chat. See
  [dialog UI](ui-theming.md#dialogs-popovers-and-portals).
- `src/ts/checkpoints/chatTrash.ts` (`confirmTrashChat`, `trashChat`, `restoreChat`, `deleteChatForever`) and
  `src/ts/checkpoints/chatRequest.ts` (flush, admission, and epoch transport shared with checkpoints).

## Flows

### Request preparation

- Trash actions, Save As and Load call `prepare` in `chatRequest.ts`. It checks generation and refused chat or order
  work before and after `waitForResourceFlush`, and stops on a discard for either target. A 30 s wait timeout returns
  `not-sent` while the shared save can still settle.
- `request` sends the resource epoch for mutations and checks save admission in `beforeDispatch`. Checkpoint requests
  have a separate 30 s deadline for fetch and JSON after sign-in. Trash requests omit it. See the
  `chatCheckpoints.svelte.ts` header for response, timeout and epoch handling.

### Chat Trash

- Capture the acknowledged `chatTrashRevision` before a confirmation or await. `confirmTrashChat` refuses the last
  active chat and checks for a generation lock. After preparation, `changeTrash` sends the captured token to the
  [trash route](server-resources.md#chat-trash). The tab applies the answer or a server update outside the save queue
  and journal. A 409 or uncertain result after dispatch triggers `refreshChatEntry` and a notice.
- Moving to trash keeps membership and drafts. `installChatTrashState` notifies `onChatTrashed` listeners synchronously
  on an accepted trash revision so [OOC](ooc-session.md#ooc-question) can cancel in-flight work.
- Permanent deletion settles once for the deleted incarnation across the answer, feed, and collection read. See
  `settleDeletedChat` and `removeRemoteChat` for the removal fence and collection refresh when only one member is held.
- Journaled hard deletes can receive `useTrash`. [Conflict recovery](resource-sync.md#chat-and-order-conflicts) rereads
  the collection for the retained chat's server position even if the tab already recreated the same id.

### Chat checkpoints

- The dialog reads `listCheckpoints` and `readCheckpointPolicy` together on mount and after actions that answered or
  threw. An unavailable policy hides the controls. A null policy means off.
- `renameCheckpoint` and `deleteCheckpoint` send the selected checkpoint row's revision. These actions and
  `writeCheckpointPolicy` skip the flush.
- A restored checkpoint whose `createdAt` exceeds the JavaScript `Date` range stays selectable without a timestamp.
- `checkpointLoadBusy` disables the modal controls and keeps Escape from closing it in `hotkey.ts`. A remote trash mark
  closes it with a notice. `loadCheckpoint` and `deleteCheckpoint` recheck activity at dispatch (`requireActive`). A
  trash that wins after dispatch returns 409 `chatTrashed`.
- The dialog disables Save As and Load while `isChatGenerating`. If `heldChatRevision` changes or first arrives during
  `loadConfirm`, it asks again (`loadChangedConfirm`). The server checks the post-flush `chatBaseRevision` at `load` in
  `server/src/data/checkpointService.ts`.
- `cardForLoad` resolves a captured pin against the owner's version list. An unlisted pin drops to the current card. A
  listed pin with no snapshot retains its overrides. If the resolved card lacks entries named by overrides,
  `reconcileCard` returns 409 `chatLoreOverrideOrphaned` before writing. The dialog asks permission to omit them. A
  retry keeps the original chat base and sends the `pruneToken` for that checkpoint and those ids. A changed set
  requires fresh consent.
- A 200 on load means committed. `refresh` pins the target and calls `loadChat` for an unloaded chat or uses
  [idle refresh](chat-store.md#summaries-and-refresh) for a held window or full chat behind the restore.
  `readSharedIdleChats` can join a feed read covering both the restored and latest known revisions. That read keeps its
  20 s bound. A new confirmation read gets 60 s. A current chat needs no read.
- `loaded` requires `refresh` to finish without throwing and the held revision to reach or exceed `chatRevision`. Other
  200 outcomes, including unreadable bodies, report `refresh-pending`. A `generating` or well-formed
  `chatLoreOverrideOrphaned` refusal returns immediately. A revision conflict or lost answer requests fresh data without
  replaying the load.

### Restore floor

- A checkpoint load sets its replacement revision as the floor. In `server/src/data/chatStore.ts`, `applyGroup` checks
  replay and retry expiry, then the legacy delete and trash refusals, then generation locks before checking the base.
  Revision and floor conflicts carry no `reason`; the tab reads back and discards stale work through `acceptRemoteChat`,
  or [defers](chat-store.md#deferral) for a local stream. `flushResources` reports a discard as
  `chats/<chaId>/<chatId>`.
- Preserve the pre-restore base of queued work. `installRead` keeps a busy chat's old save base.
  `acceptRemoteCollection` retains a create's replay and the old base of later edits.
- One by-id case takes two rounds: an `append` whose `after` anchor the load removed keeps epoch and incarnation
  (`replace` keeps `seq`), so `reanchorGoneAppends` rewrites it and resends alone with a new `groupId` on its old base.
  The floor refuses it again; recovery finds no gone anchor and discards it with the notice.

## State

- `CHECKPOINT_CHAT_FIELDS` in `shared/chatCheckpoints.ts` governs `compose` in `server/src/data/checkpointStore.ts`. A
  load restores story fields and messages while keeping current bindings, prompt toggles and `memos`. A memo source
  created after the checkpoint can now be missing. See [Structured Memory](structured-memory/lifecycle.md#a-checkpoint)
  for the separate manifest.
- [Chat store](chat-store.md#state) holds the trash mark, its acknowledged revision and active membership.

## Coupling

- The HypaV3 modal and local lore draft follow an external replacement without writing it back.
- `installChatTrashState` reconciles trash answers and [feed updates](chat-store.md#summaries-and-refresh).

## Invariants

- Use [active readers](chat-store.md#invariants) for visible chats. Keep the restore floor check even for
  [by-id ops](chat-store.md#by-id-ops) that normally accept a stale base.

## Recipes

- Route new mutations through `chatRequest.ts`. Follow [request preparation](#request-preparation) for actions that need
  a flush and [chat checkpoints](#chat-checkpoints) for checkpoint row revisions.

## Tests

- Run `pnpm --silent test:agent chatCheckpoints chatTrash ChatCheckpointsDialog`. See
  [server resource tests](server-resources.md#tests) for routes and the storage policy.
- `src/ts/checkpoints/tests/checkpointServer.ts` wraps [`StoreBackedServer`](resource-sync.md#tests) with the real
  checkpoint service and controls load admission, commit, and lost answers; its policy routes are real too.
- `src/lib/Others/ChatCheckpointsDialog.test.ts` mocks the checkpoint client to check dialog actions.
- `e2e/multiClient.spec.ts` exercises recovery after another client trashes and permanently deletes a chat.
- `chatCheckpoints.test.ts` checks that a discarded reorder stops a checkpoint save before dispatch.
- Not tested: the client's two-round gone-anchor repair after a checkpoint load (`resourceSyncChats.test.ts` exercises
  it for another cause).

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
