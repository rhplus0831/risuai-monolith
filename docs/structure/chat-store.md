# Chat Store: Chat Module, Write Protocol, Checkpoints

## Scope

- Owns the chat module and write protocol, chat field and editor drafts, memos, chat trash, checkpoints, the client side
  of the restore floor, and the tab's view of server jobs (locks, stream buffer, and hydration).
- For save loop and conflicts, see [resource sync](resource-sync.md#save-cycle). For the feed, see
  [live updates](live-updates.md#chat-live-updates). For the journal and drafts, see
  [draft recovery](draft-recovery.md#chat-journal). Record ownership is in [persistence](persistence.md#state), server
  chat writes in [server resources](server-resources.md#chat-writes-and-checkpoints), and send in
  [chat pipeline](chat-pipeline.md#send).
- Plan names resolve through [the archive](../archived-plan/README.md).

## Files

Module headers and export comments hold the contracts; these lists give lookup identifiers.

- `src/ts/storage/chatStore.svelte.ts` owns membership, summaries, loaded chats, queued writes, refusals, and generation
  locks. Start with `chatEntry` for summary metadata, `findChat` for a loaded chat, `ensureChatWindowLoaded` to open it
  or `ensureFullChatLoaded` for its whole history ([selection](#selection)), and `chatMemberPage` for a page of active
  ids. See the module header and the reader comments.
- Write through the by-id or metadata operations below. For a bulk edit start at `captureChatBaseline` and
  `applyChatResult`. For synchronization start at `takeChatWork`, `ackChatWork`, `requeueChatWork` and
  `recoverChatConflicts`. The module header groups the other readers, writers and job boundaries.
- `src/ts/storage/chatEdits.ts` provides the synchronous copy editor `editChatSync` and the direct metadata helper
  `setCurrentChatMeta`. For detached reads, see `readChatsDetached` for export and `readChatRefsDetached` for
  [plugin reads](plugin-data-access.md#files). Their comments describe the save and restore-halt fences.
- `src/ts/chatMemos.ts` provides `listChatMemos`, `chatMemoSourceLine` and [memo writers](#map-merges). See
  [the memo panel](ui-theming.md#files).
- `src/ts/storage/chatFieldDraft.svelte.ts` (`createChatFieldDraft`, `loreWriteFenced`),
  `src/ts/storage/{localLoreDraft.svelte,loreOverridesDraft.svelte}.ts`: the editing copies of a selected chat's array
  fields and their send fence.
- `src/ts/storage/messageEditorDrafts.svelte.ts` holds [message editor drafts](#message-editor-drafts).
- `src/ts/checkpoints/chatCheckpoints.svelte.ts` owns checkpoint requests and `chatCheckpointsDialog`, opened by
  `SideChatList.svelte`. `src/lib/Others/ChatCheckpointsDialog.svelte` owns modal actions. See
  [dialog UI](ui-theming.md#dialogs-popovers-and-portals).
- `src/ts/checkpoints/chatTrash.ts` (`confirmTrashChat`, `trashChat`, `restoreChat`, `deleteChatForever`) and
  `src/ts/checkpoints/chatRequest.ts` (flush, admission, and epoch transport shared with checkpoints).
- `src/ts/network/jobChannel.ts`: `rememberHydration`, `rememberJobStreaming`, `endJobChannel`, and the callback barrier
  (its module header); chat installation stays in `chatStore.svelte.ts`.

### Character lifecycle

- `adoptCharacter`, `installCharacterChats`, `settleCharacterDelete`, `ackCharacterDelete`, `forgetCharacter`,
  `forgetCharacterChats`: each comment states what it queues, settles, keeps, or retires (`parkedResends`,
  `retireCharacterGroups`). `characterStore.svelte.ts` calls them around its add, replace, and delete.

## Flows

Only sequences crossing a module, process, or tab; one inside `chatStore.svelte.ts` is its entrypoint's comment.

### Chat writes

- The [save loop](resource-sync.md#save-cycle) takes queued ops through `takeChatWork`. Its comment describes the order
  of creates, exact resends and later work. Preserve generation fences in `coalesce` and the
  [journal's before values](draft-recovery.md#chat-journal).
- `setMessageText` sends a small edit of a long text as `patchText`, and `setChatMeta` sends an id-keyed `localLore` or
  `loreOverrides` change as `patchLore`, when that is smaller. `patchText` replaces a span only in the exact text its
  `baseLength` and `baseHash` name; `patchLore` names entries by `id` (an override's `entry.id`) and conflicts on a
  stored entry it omits. The journal stores the whole-value op (`journalForm`). An unanswered compact resend is
  journaled as refused work for explicit recovery, since an unconditional replay could overwrite text or bring back lore
  another writer removed.
- The comments on `prepareMessages` and `validateChatInput` define tab and server validation parity. Follow
  [import results](characters-modules.md#import-results) before adding an import writer.

### By-id ops

- By-id reads and writes share `positionOf`'s index with translation and the transcript through `heldMessageById` and
  `messagePositionOf`. `appendMessage` extends the index for tail inserts and drops it for inserts that shift existing
  rows. Both paths notify readers of cached misses.
- Which ops apply on a stale revision and which need the current one is the `ChatOp` contract in `shared/chats.ts`,
  enforced by the server ([chat writes](server-resources.md#chat-writes-and-checkpoints)) and the
  [restore floor](#restore-floor). A `remove` may carry `retract`,
  [a person's yes](structured-memory/lifecycle.md#retraction-and-edits).
- `setText` and `patchText` carry the `TextEditExpectation` they were edited from: base length and hash, selected
  candidate id and `candidatesRevision`. `setMessageText` takes them from the mirror unless an editor passes its draft's
  `textExpectation`. A stored row that differs conflicts the group, so the edit reaches
  [conflict recovery](resource-sync.md#chat-and-order-conflicts) instead of overwriting another writer or a switched
  candidate. `coalesce` folds two `setText` ops only when the second accepts the first's output.
- A stale acknowledgement keeps the old save base. `ackChatWork` records the newer result in `ackedRevisions`, so an
  idle read cannot replace the mirror with a copy that lacks that edit. A message edit answered as `missing` becomes a
  recovery draft via the conflict listener. See [conflict recovery](resource-sync.md#chat-and-order-conflicts) for
  readback, including a gone append anchor.
- `requeueChatWork` keeps a lost reorder's sent vector and sequence in memory for conflict readback. A read matching the
  conflicting vector settles it quietly. If the read matches an older lost vector, the newer reorder stays queued
  without a discard notice and resends on the learned revision with a vector rebuilt from current membership. With no
  newer reorder, a read matching neither the sent nor a kept vector takes the `markOrderDiscarded` path.
- `waitsForLostOrderRead` holds a character's chat creates and deletes behind that read (`takeChatWork`'s comment).
  `hasChatWorkInDoubt` feeds the [unconfirmed save warning](resource-sync.md#state) for unresolved groups and reorders
  outside quarantine.
- `adoptCandidateRows` installs compatible server corrections in the mirror and clears superseded snapshots from unsent
  ops. An incompatible receipt or a refused `selectCandidate` marks the chat stale for readback.
- `captureRecoveryChatWrites` keeps Apply's writes identifiable through coalescing and resends. `ackChatWork` uses
  `refusedMeta` from the current group's receipt so [Recovery Apply](draft-recovery.md#apply) can retry only the
  outstanding edits. `settleRecoveryWrites` records a `missing` target or ignored translation on the receipt, so Apply
  keeps it as skipped work in the draft's retry record (`journalRecovery.ts`).
- An idle re-base can refresh a send still building its prompt without a lock: its baseline protects changes made
  meanwhile ([chat pipeline](chat-pipeline.md)).

### Map merges

- For `CHAT_META_MERGE_KEYS`, use `mergeChatMeta`'s entry protocol. `applyChatResult` emits the same merges from its
  diff, and `setChatVar` and `setChatVarOf` use it for one `scriptstate` entry.
- The server validates `toolCalls` and `oocLog` when normalizing chat metadata. It stores the resulting map as a whole
  without eviction. It refuses an `oocLog` merge past its limit, so the writer prunes first.
- `src/ts/ooc/oocSession.svelte.ts` owns interactive `oocLog` writes: a new exchange alone, within the
  [size slack](ooc-session.md#gotchas); the answer as the whole exchange again with the prune removals in one merge; and
  deletions as removals. It checks each entry with `oocExchangeError` before the merge, since a refused merge refuses
  the chat's queued work. `oocSegment` is a plain field (`setChatMeta`).
- The answer's merge carries `ifOocUnanswered`: the server skips it when the stored exchange is gone or already answered
  (`oocAnswerRefusals`), so the first stored answer wins, and the losing tab rereads with a notice.
- Memo actions in `MemoPanel.svelte` use `src/ts/chatMemos.ts` to merge by card id. The tab checks individual entries
  before queuing; the server checks the [combined map](server-resources.md#chat-writes-and-checkpoints).
  `ChatMemoWriteResult` reports local admission. See `saveChatMemo` for recreating a removed card.
- Two `meta` conditions never coalesce with other ops. `setChatMemoPinned` sends `memoPins`, which changes only the flag
  of a memo still stored. `setChatMeta`'s `expectFolderId` unsets only the folder the caller saw, for folder deletion in
  `SideChatList.svelte`.
- The memo panel uses `chatMemoSourceLine` for the current source preview, role, and speaker. A missing source is shown
  as gone and leaves the card intact.

### Stored translations

- `Message.translation` shows only while its `sourceHash` matches (`storedTranslation`, [translation](translation.md)).
  `setMessageTranslation` queues a [tab edit](translation.md#stored-display-and-edits) to an existing row. The server
  independently checks the source hash. A tab edit carries `expectTranslation`: the server ignores it when the stored
  translation differs, and `ackChatWork` keeps an ignored manual edit as a recovery draft. See the `ChatOp` contract in
  `shared/chats.ts` for whole-chat changes and candidate switches.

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

### Selection

- Interactive selection uses `ensureChatWindowLoaded`: `chatWindows` on the resource read route returns a byte-bounded
  tail, total count, absolute start, and older/newer flags. SQL sizes rows before loading their bodies; one oversized
  row remains readable. `loadChatWindow` pages adjacent slices or replaces the slice around a message id. The route also
  serves whole `chats`, collections, summaries and revision-guarded `chatRows`.
- `chatWindow` describes the held slice: `message` then holds only the rows from `startIndex`. `chatCoordinates` gives
  the optimistic transcript's coordinates (its comment). `ensureFullChatLoaded` (also the legacy `ensureChatLoaded`) and
  `loadChats` give plugins, exports and whole-chat writers the complete history. A whole-chat write or
  `captureChatBaseline` without a copy throws on a windowed chat (`assertCompleteChat`, `sendChat`). Decoded read
  payloads transfer ownership to the store; unchanged rows retain their identity.
- Ordinary consumers keep the window: `withRequestChat`, every `requestServer` target (a `cbs` parse hydrates at
  `parseInLoadedChat`), and the send preflight and job follow (`loadJobTarget` in `serverCommands.ts`). The last two
  hydrate in full when a tab plugin could run during the job: a plugin getter or `chatOutput` cannot complete a window
  later, since `canRefreshChat` refuses a copy while `isChatStreamedHere`.
- `readDetachedChatRows` reads a `chatWindows` slice without installing rows, metadata, revision or locks. Suggestions
  (last 10 rows) and input hooks (`collectTranslatorHistory`'s rule) use held rows when the held tail suffices, else
  page it from the server tail at one revision, restarting when it moves, and fall back to `ensureFullChatLoaded`.
- A partial window takes a patch only when every removed row is held and each anchor is held or inserted earlier in the
  patch (`localWindowPatch`); otherwise the patch misses and recovery runs.
- Quarantine blocks the read that would complete a window, so a refused windowed chat never builds a whole-chat
  snapshot: an edit or Retry replays the retained ops (`releaseChatRefusal`), and a `gone` capture keeps op layers
  without a `createSnapshot` (`captureChatConflict`).
- Writers run `planChatRefusalRelease` before their first mirror write; it refuses with `chatGenerating` when a released
  op targets a locked message or a snapshot would cover a generating chat. `refusedChatOperations` gives the
  refused-data banner a JSON of the retained intent, marked as not a complete chat, for a partial, unloaded or recovered
  chat.
- Initial windows omit `memos` and `oocLog`. Counts come from `chatMetaCount`; panels hydrate named fields through
  `ensureChatMetaLoaded` before editing. Omitted fields cannot be submitted as empty replacements. Memo and bookmark
  previews use `loadChatMessageRows`, without expanding the transcript. Reads retain pins and check revisions, owner
  lifetimes and local work before installation.
- `selectChat` and `loadSelectionPreference` own selection persistence; `selectedChatLoad` drives loading/error/retry
  ([chat screen](chat-screen.md#chat-screen)). `selectedChatId` and `selectChat` keep the selection on active members
  (their comments). A trash update that affects the open chat closes it with a notice and runs `syncSelection`.
- `selectChat` resolves numeric indices against full membership. Convert active-list positions to ids first, as the
  [plugin index accessors](plugin-data-access.md#gotchas) do with `chatMemberPage`.
- Opening a chat also requires a selectable owner. See [archived groups](characters-modules.md#archived-groups).

### Summaries and refresh

- `ChatSummary`, server `summaryFields`, and tab `metaOf` share `chatMemorySummary` and `chatTranslationSummary`.
  `SUMMARY_FIELD_TYPES` lets the tab edit or unset projected fields while a chat is unloaded.
- A live update reaches `noteRemoteChat` ([chat live updates](live-updates.md#chat-live-updates)); its comment gives
  what a loaded chat, an unloaded member and a new chat take. The idle refresh does not load an unloaded member.
- The idle and deferred refreshes in `resourceSync.svelte.ts` read a tail window (`chatRefreshWindow`: held rows plus
  80, at most 2000) and install it through `finishIdleChatWindowRefresh` or `finishDeferredChatWindowReload`: from the
  first held row on when the answer holds that row (`windowRefreshCopy`), else as returned. Chats without a window and
  detached older windows are read whole. Whole copies the feed, deferred or conflict paths install over a tail window
  keep it from a surviving first held row (`projectChatTail`); `loadChat` installs whole, so `ensureFullChatLoaded`
  completes.
- The refresh queue in `resourceSync.svelte.ts` reads summary lists for live list updates, for characters a recovery
  inserted or refreshed (`hydrate`: what the server's list has no room for is discarded with the notice), for characters
  an acknowledgement showed another writer's chats of (`listRefresh`, keeping a queued reorder), and for idle stale or
  noticed unloaded chats (`idleSummaryRefreshes`, `settleSummaryRefresh`).
- `refreshIdleSummaries` reads those idle chats by name (`chatSummaries` entries, `applyNamedChatSummary`) and falls
  back to the list for an uncertain member or a server that refuses the named read.
- `installChatTrashState` takes the mark from summaries, whole reads, [sync updates](resource-sync.md#chat-trash-sync),
  and trash route answers. It ignores older deliveries and requests readback for a newer bare revision when needed.
  `readChatsDetached` and `readChatRefsDetached` carry the mark beside the data so chat and dataset exports can omit
  trash and plugin reads can apply their [active-chat contract](plugin-data-access.md#files).

### Whole-chat writers

- Plugin setters, `chatEdits.ts`, and the reroll paths capture a baseline and call `applyChatResult`
  (`captureChatBaseline` can copy an already assembled read copy; `aliasedChatBaseline` takes one without copying, for a
  caller that serializes it at once); `reconcileCharacterChats` takes a plugin's whole list and an optional supplier of
  read-time baselines ([plugin read tokens](plugin-data-access.md#writes); its comment gives the rules). A structured
  chat's `hypaV3Data` is a projection the mirror holds and no send carries:
  [the rules](structured-memory/projection.md#the-hypav3-projection).
- Under a strict `PluginChatConflictPolicy` ([when](plugin-data-access.md#writes)), `applyChatResult` refuses an id
  change, and `reconcileCharacterChats` skips a chat without a read baseline, a reorder after membership changed, and a
  known chat that is gone, each reported through `onConflict`.
- `createChatFieldDraft` explains why `loreWriteFenced` protects the editing copy from a job's server-side lorebook
  upserts. Structural override actions in `LoreOverrideList.svelte` honor the same fence via `refuseFenced`.

### Locks and streaming

- `retireGeneration` releases the generation's feed lock before the feed's own release can arrive on its separate
  socket. [Feed lock installation](live-updates.md#feed-locks) excludes retired generations from every delivery.
  `detachServerJob` leaves the feed lock in place so the tab can follow the generation again.
- `refreshCharacter`'s `hydrate` list read waits for `isCharacterStreamedHere`. A flush that needs this read rejects
  with `GenerationBlockedError`. The owning character record is [accepted immediately](resource-sync.md#conflicts).
- Character permanent deletion and different-id replacement refuse locally on `isCharacterGenerating` in
  `characterStore.svelte.ts`. See [feed locks](live-updates.md#feed-locks) for which readers count other tabs' jobs.

### Deferral

- A conflict on a chat this tab's job streams into is deferred until the job's locks release (`deferredReloads`,
  `finishDeferredReload`); `reloadDeferredChats` in `resourceSync.svelte.ts` shows the notice only when a chat was
  replaced or removed. A group refused for a generating message is not deferred:
  [generating refusals](resource-sync.md#generating-refusals), `JOB_RETRY_MS`.

### Job chunks

- Generation updates and hydration share the [by-id index](#by-id-ops). `applyGenerationEvent` describes the separate
  reply-chunk and [chat patch](#job-hydration) recovery paths. `requestReplyResync` holds one `resyncReply` at a time
  until an `accepted` frame or the follow's end.
- `runServerJob` (`process/serverCommands.ts`) saves and reads a chat it knows is behind (`refreshStaleChat`, true once
  `isChatBehind` is false) before creating a job, once more when a change or notice arrived meanwhile; a chat still
  behind goes as it is and the server refuses its old revision ([chat pipeline](chat-pipeline.md)).

### Job hydration

- A job chat's whole `resource` event reaches `hydrateChat` via `applyHydration`; a `chatPatch` reaches
  `hydrateChatPatch` (`network/generationJobs.ts`); its comment and `resolveJobChatPatch` give the `streamed` and
  `mismatch` rules; a `mismatch` keeps revision and watermark. Then `requestResync` in `generationJobs.ts` may ask for
  the whole chat when it is stale and the local hold is clear. The next whole `resource` for the job chat clears the
  request.
- A whole job copy over a tail window installs from the first held row on when that row survives (`projectChatTail`),
  keeping the held window's omitted metadata. The wire copy and the job's remembered hydration stay whole.
- On `busy` or a whole copy refused for local work, the job socket's `resyncAfterLocalWork` coordinates a resync with
  `flushResources` and `chatHydrationHold`. See that function's contract and `MAX_RESYNC_WAIT_MS` for retry bounds.

### Callback hydration

- See `jobChannel.ts`'s module header and `readChatForReceipt` for the socket receipt's flush and fenced read through
  `prepareChatHydrationRefresh` and `applyHydration`.

### Server memory writes

- Server jobs and [detached memory tasks](memory.md#background-memory-task) merge each HypaV3 summary onto the currently
  stored field. `mergeHypaV3Write` and `mergeHypaV3SelectionWrite` own these rules. The epoch, admitted chat incarnation
  and source generation fence the task. A whole-chat replacement or deletion advances that source generation in the
  store transaction. An ordinary by-id or metadata edit leaves it alone. A new epoch ends the task with
  `ResourceEpochError`.
- The HypaV3 modal waits until the tab reaches the task's `terminalRevision`, a newer incarnation, or a confirmed
  deletion before allowing a whole-field edit. Preserve that fence across disconnects and dirty reads. See
  [memory writes](memory.md#memory-writes).
- For HypaV2 and SupaMemory, `memoryEditorWriteFence` observes `isChatBehind`. The server can
  [skip a stale field](memory.md#ui) while accepting the rest of its group. `ackChatWork` reports that outcome as a
  discard to the flush, shows a notice and leaves the chat for readback.

### Chat checkpoints

- The client protocol (request, preparation, and answer rules) is the module header of `chatCheckpoints.svelte.ts`; the
  server side is [chat writes and checkpoints](server-resources.md#chat-writes-and-checkpoints). The HypaV3 modal and
  the local lore draft follow a loaded chat's external replacement without writing it back.
- Checkpoint save and load share trash's bounded flush wait in `chatRequest.ts`'s `prepare`. If that wait times out,
  preparation reports `not-sent` while the shared save can still settle.
- A checkpoint load keeps the current chat's `memos`. A source created after the checkpoint reads as gone after load.
- The checkpoint module header gives the post-sign-in deadline and the outcome of each answer and timeout. Chat trash
  sends without that deadline.
- `checkpointLoadBusy` disables the modal controls and keeps Escape from closing it in `hotkey.ts`. A remote trash mark
  closes the modal with a notice. `loadCheckpoint` checks activity again in `beforeDispatch` (`requireActive`); a trash
  that wins after dispatch comes back as the 409 `chatTrashed` the header describes.
- The dialog disables Save As and Load while `isChatGenerating`. Their client requests recheck the lock in `prepare`.
- The server protects a repeat restore by checking `chatBaseRevision` in `server/src/data/checkpointService.ts`'s
  `load`.

### Restore floor

- A checkpoint load sets its replacement revision as the floor. In `server/src/data/chatStore.ts`, `applyGroup` checks
  replay and retry expiry, then the legacy delete and trash refusals, then generation locks before checking the base.
  Revision and floor conflicts carry no `reason`; the tab reads back and discards stale work through `acceptRemoteChat`,
  or [defers](#deferral) for a local stream. `flushResources` reports a discard as `chats/<chaId>/<chatId>`.
- Old work is refused only while its base is below the floor, so nothing moves that base past it (`installRead` holds no
  revision for a busy chat; `acceptRemoteCollection` keeps a create's replay and the old base of later edits).
- One by-id case takes two rounds: an `append` whose `after` anchor the load removed keeps epoch and incarnation
  (`replace` keeps `seq`), so `reanchorGoneAppends` rewrites it and resends alone with a new `groupId` on its old base.
  The floor refuses it again; recovery finds no gone anchor and discards it with the notice.

## State

- At boot, `assembleChats` seeds summaries; only on-demand loading brings in the transcript. The live mirror holds
  optimistic edits, and server reads and saves reconcile it.
- Per chat: revision, `absentChats`, unsent and in-flight ops, local version, job locks, deferrals, refused intent (with
  object identity fencing an asynchronous discard). Per character: selection, chat order revision, refused order.
- A member's trash mark and its acknowledged revision are held apart from its transcript and save base. They survive
  eviction and busy loads, so active membership is available before the transcript loads.
- Refusal reads use the module's own counter and local projections without changing state. Forgetting a character
  removes its refusal entries; session alert guards survive release and recreation.
- `pinned` is stored as sent and summarized only when `true`. First-party UI keeps it only while pinned and clears it on
  copy, branch, and import; creation, plugin reconciliation, and remote acceptance preserve it.

### Last chatted

- See `characterLastChattedAt` for how loaded rows, detached older windows and summaries derive activity from active
  chats. A detached older window keeps the server summary's tail time (`lastMessageTime`), and plugin copies
  (`withChatsCopy`) and eviction use it too, not the last held older row.
- `lastMessagePreview` follows the same sources in `chatSummaryList`: the last held row, a detached window's server
  preview, or the summary. A loaded chat derives it from its rows at read time with the server's
  `formatChatMessagePreview` (`shared/chats.ts`), so a local write changes it at once and the saved summary agrees
  ([server side](server-resources.md#chat-summaries)). Both are summary fields of `ChatEntryMeta` that `ChatListEntry`
  omits.
- `loadChatWindow` reads the named summary beside the window. When the answer carries `chatSummaries`, a detached window
  installs only at the summary's revision. When it omits them, a same-revision page keeps the held activity and preview,
  and another revision leaves both unknown.
- `applyPluginCharacter` preserves frozen `lastInteraction` for same-character setters; imports and new characters keep
  their input.

### Pins and eviction

- See `pinChat`, `pinChats` and `trimLoadedChats` for the pin lifetime and eviction rules. Save cycles in
  `resourceSync.svelte.ts` and selection changes schedule trimming alongside the chat module's load and release paths.

### Message editor drafts

- `messageEditorDrafts.svelte.ts` keeps editor text across remounts and eviction. Its owner token and removal
  subscription clear drafts when the character is replaced or the chat or message is deleted. An open message or
  stored-translation editor warns if its base changed and keeps its draft until saved, discarded, deleted or reloaded. A
  message draft records its base's `textExpectation` for [the save](#by-id-ops).
- [Message editors](chat-transcript.md#message-editors) describes how the transcript, bookmarks, and translation and
  partial editors share this store. In the store, start at `messageEditorReplyKey`, `openCachedTranslationDraft`, or
  `openPartialEditorDraft` for reply identity. The [composer journal](draft-recovery.md#composer-api) is separate.

## Coupling

- The chain is in [resource sync](resource-sync.md#coupling). `characterStore.svelte.ts` installs and adopts a
  character's chats, `network/generationJobs.ts` delivers job events, `process/serverCommands.ts` starts and follows
  jobs.
- `Chat.svelte` renders rows again on `chatSaveVersion`. `transformClient.ts` uses `chatInstallVersion` and
  `chatHasUnackedWork` for server transform admission, and `settledRender.svelte.ts` uses `chatHasUnackedWork` and
  `isChatGenerating` to wait for a settled render. See [CBS rendering](cbs-rendering/README.md).
- `MainMenu.svelte` and `GridCatalog.svelte` build the recent chats list from `chatSummaryList` through
  `collectRecentChats` in `src/lib/UI/recentChatsProjection.ts`
  ([UI](ui-theming.md#character-catalog-and-recent-chats)). It reads only held chats and summaries, so a change to
  either source changes the list.
- [Chat history](chat-history.md#routes-and-client): `newChatFromCapture` asks the server to restore a capture as a
  fresh chat, and every tab receives it through the live updates as another writer's create. Nothing replaces an
  existing chat from a capture.

## Invariants

- Chats are their own records: two tabs editing different chats, or different messages of one chat, save independently.
  A chat change never rewrites its character.
- Every write to a character's `ids`, and every creation or removal of its holding, calls `bumpChatMembership` in the
  same step: `isMember` answers from a set that call drops, and reactive readers of membership re-run on it.
- Only `chatStore.svelte.ts` writes the chats; writing, defining, or deleting `chats`/`chatPage` on a character wrapper
  throws. A changed copy goes through `applyChatResult` or `chatEdits.ts`, a chat field through `setChatMeta`, a map
  entry through `mergeChatMeta`, and some fields of a message through `patchMessage`.
- Use `activeChatList`, `activeChatCount`, and `isActiveChat` for visible lists, counts, and opening a chat, and
  `trashedChatList` for [the sidebar trash view](ui-theming.md#sidebar). `chatList`, `chatEntry`, `chatCount`, and
  `memberIds` keep the full membership for structural readers. Use `reorderActiveChats` for drag and plugin writes so
  omitted members retain their slots.
- When a `ChatSummary` field changes, derived ones such as `lastMessagePreview` included, bump `CHAT_SUMMARY_FORMAT` to
  invalidate warm boot projections. When the stored projection (`summaryFields`) changes, also bump
  `SUMMARY_PROJECTION_VERSION` to rebuild stored summaries at their existing chat revisions.
- A message being generated is changed only by its generation; other writers get an error from the module. `Chat.svelte`
  disables its controls through `isMessageLocked` until the generation lock releases and checks affected ids again at
  the write. The screen's reroll checks `isScreenBusy`, and `confirmTrashChat` checks `isChatGenerating`. Both alert
  `chatGenerating` when blocked.

## Recipes

- A new chat writer follows [Invariants](#invariants); other recipes are in [persistence](persistence.md#recipes).

## Tests

- Focused:
  `pnpm --silent test:agent chatStore resourceSyncChats resourceSyncRecreation chatCheckpoints chatTrash chatMemos`.
- Loading and editor drafts:
  `pnpm --silent test:agent chatLazyLoading chatWindowClient resourceSyncLazyChats loreOverridesDraft.fence Chat.draft.test.ts`.
  Server text expectations and windows are in the [server resource tests](server-resources.md#tests). The
  [memory tests](memory.md#tests) cover the local lore fence.
- `src/ts/storage/tests/chatStoreHarness.ts` boots the split chat-store suites with real stores and
  [`StoreBackedServer`](resource-sync.md#tests). The `resourceSyncChats*.test.ts` suites use the same server fixture.
- `src/ts/storage/tests/editChat.ts` holds the test-only async copy editor `editChat`: pin, full load, baseline,
  `applyChatResult`.
- `src/ts/storage/tests/chatStoreMock.ts` provides the empty store for UI tests through `createChatStoreMock`.
- `src/ts/checkpoints/tests/checkpointServer.ts` wraps that store with the real checkpoint service and controls load
  admission, commit, and lost answers; its policy routes are real too.
- `src/lib/Others/ChatCheckpointsDialog.test.ts` mocks the checkpoint client to check dialog actions.
- Slow: `pnpm --silent test:agent --tags-filter=slow src/ts/storage/tests/chatStore*.test.ts resourceSyncHydration`. See
  the [slow-test table](test-harness.md#slow-test-table).
- `e2e`: `e2e/lazyChats.spec.ts`, lazy loading; `e2e/multiClient.spec.ts`, two clients;
  `e2e/multiClientGeneration.spec.ts`, lock readers.
- Not tested: the client's two-round gone-anchor repair after a checkpoint load (`resourceSyncChats.test.ts` exercises
  it for another cause); checkpoint preparation after a conflicting reorder is reported by `markOrderDiscarded`.

## Known Hazards

### Limitations

- At boot and during collection reconciliation, `ensureChat` creates an empty `Chat 1` for any chatless owner, including
  an archived group. The tab cannot open it. Decision: owner, 2026-11-23
  ([archive boundary](../../STRUCTURE.md#data-and-persistence)).
- The chat trash view hides group-owned chats. The server purges them after `chatTrashDays`, and a trashed group owner
  expires from the character trash on its usual schedule. Decision: owner, 2026-11-23
  ([archive boundary](../../STRUCTURE.md#data-and-persistence)).
- A drag or plugin reorder built before another tab trashes a chat can still be a valid permutation. It can move the
  trashed chat's slot and change where it reappears on restore. Decision: owner, 2026-11-22 (fencing order writes on
  active membership is a server change for a cosmetic effect).
- Same-id character recreation keeps omitted chats the server still holds. `installCharacterChats` queues no deletes and
  the collection refresh appends those members after the replacement's chats. An omitted chat whose create this tab has
  yet to send is discarded with its unsaved content. Decision: owner, 2026-11-22 (recreation must happen during the save
  delay of a new chat).
- `CHAT_READ_DEADLINE_MS` bounds each read. A whole load can make multiple calls in each retry round, including a
  summary list read when a chat is gone. See `readUnloaded`, `MAX_LOAD_READS` and `LOAD_CHUNK`. Decision: U1,
  [durable drafts audit](../reports/audits/finished-plans/durable-drafts-2026-10-29.md).
- A same-id recreation reconciles only the chats this client knows: a chat another tab created survives, and a reused
  id's `replace` on a changed base conflicts (409), eligible content kept as a recovery draft. Explicit recreation
  releases old chat refusals from holding the reorder. Decision: `chatStore.svelte.ts` re-add reconciliation.
- A same-id re-add after a failed or generating-refused deletion reconciles like one before the deletion was sent: a
  whole `replace` per reused chat, also for an undo; a replace of a chat the job still locks waits behind its retry
  block (the flush rejects until then). Decision: Durable Drafts Out of scope (no server create tombstone), archive.
- A lost-answer deletion that landed is not known as such: a same-id re-add conflicts or meets a missing parent, and the
  recovery removes it with the notice. Another writer deleting a character between the conflict read that adopts its
  lost create and the summary-list read leaves no order to learn; that refresh ends. Decision: as above.
- A stored chat row without `fmIndex` is not backfilled: a summary reads `-1`, a whole read can omit it. Decision:
  metatron-only formats are owed no migration ([compatibility rule](persistence.md#invariants)).
- A callback can fail as `barrier` while the job channel dispatcher loads (`onChannel`): a job's chat event moves
  `jobMetadata` at once and `rememberJobStreaming` waits on the socket-ordered chain, so a callback from that chain can
  find metadata newer than its list and is refused. The send ends with its job error (no hook ran; the job's writes
  stay; a resend works). Decision: a barrier that cannot prove its `streaming` list current fails rather than install an
  older read that could retire live generations (`jobChannel.ts` `recoverJobChat`).
- A character this client never persisted (`takeChatWork`'s absent-character sweep, `dropCharacterWork(id, false)`)
  keeps its parked resends (`parkedResends`) until a same-id re-add, which replays one harmless resend first, or the
  next boot: no deletion acknowledgement or `forgetCharacter` comes for it. The leak is bounded to that session's
  resend-bearing chats, whose payloads can be whole chat snapshots. Decision: Found Issues Decisions (owner,
  2026-11-08).
- A checkpoint request abandoned at its 30 s bound may still land: a restore pressed again is refused by its base
  revision or repeats harmlessly, and a Save As can appear in the list after its failure message. Decision: Bounded
  Client Waits D2 and D4, [archive](../archived-plan/README.md).
- The own-save echo of an unloaded chat's list field can ask for a summary-list read. Decision: Found Issues Decisions
  (owner, 2026-11-08).
- A followed job's generation that never got a `serverGenerations` entry keeps its feed lock past the job's terminal
  until the feed catches up: its early job copy was refused for local work (an edit, a background plugin's
  `setChatToIndex`), or the job socket attached after the reply ended. A send or command attempted at that end is
  refused with `chatGenerating`. A fix would have the terminal name the job's generations. Decision: owner, 2026-11-13
  (rare, no data lost; reproduced in `/home/codex/review-reports/feed-lock-retire-2026-11-13`).
- The chat settings panels that patch chat metadata through `setChatMeta`, `setCurrentChatMeta` or `mergeChatMeta`
  (author's note, bindings, memory and translation preferences, chat variables, memos, rename, folder moves and the
  like) stay editable while a reply generates, unlike the chat lorebook and the messages. The server does not lock
  metadata ops for a job, and a change made then does not reach the running reply. Decision: owner, 2026-11-21
  (found-issues review): a single-field patch needs no lock.

### Gotchas

- `selectedChat()` and `findChat` return the live read-only chat: take `$state.snapshot` before passing it to mutating
  code. A snapshot or spread of a character has no chats: build the legacy shape with `withChatsCopy`.
- See [Sidebar](ui-theming.md#sidebar) for unknown folder ids and which chat lists show folders.
- A job's membership changes are not hydrated on its socket; they reach every tab through the live updates.
- An observer that follows the job socket can receive reply chunks. Through the feed alone, a tab sees the job's
  persisted checkpoints and final text. Reconnecting the feed reconciles its stored view. See the runner's
  `CHECKPOINT_INTERVAL_MS` in `server/src/prompt/runner.ts`.
- A character wrapper's `chats` view builds a fresh array per read: read one chat through `findChat`, not by scanning
  `chats` ([observation](../reports/measurements/server/chat-scan-observations-2026-10-24.md)).
- Use real revision tokens to test read ordering. With an identical unparseable fixture token such as `r1`,
  `installRead` retries while `adoptChatRead` can pass the revision check. Both reject a different incomparable token
  when a revision is held.
