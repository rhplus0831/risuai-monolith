# Chat Store: Chat Module, Write Protocol

## Scope

- Owns tab chat loading, writes, drafts, memos, active lists, trash marks, job locks, streaming and hydration.
- See [chat checkpoints](chat-checkpoints.md) for trash and checkpoint requests,
  [resource sync](resource-sync.md#save-cycle) for saves and conflicts,
  [live updates](live-updates.md#chat-live-updates) for the feed and [draft recovery](draft-recovery.md#chat-journal)
  for the journal.
- See [persistence](persistence.md#state) for record ownership, [chat metadata](chat-metadata.md#state) for fields,
  [server resources](server-resources.md#chat-writes-and-checkpoints) for server writes and
  [chat pipeline](chat-pipeline.md#send) for sends. Plan names resolve through
  [the archive](../archived-plan/README.md).

## Files

- `src/ts/storage/chatStore.svelte.ts` owns the mirror and write queue. Start with `chatEntry` for list metadata,
  `chatMemberPage` for active ids, `findChat` for held data and [Selection](#selection) for loaders.
- Bulk edits use `captureChatBaseline` and `applyChatResult`. The save loop uses `takeChatWork`, `ackChatWork`,
  `requeueChatWork` and `recoverChatConflicts`.
- `src/ts/storage/chatEdits.ts` provides `editChatSync` for synchronous copy edits, `setCurrentChatMeta` for direct
  metadata writes, `readChatsDetached` for exports and `readChatRefsDetached` for
  [plugins](plugin-data-access.md#files). See their comments for save and restore-halt fences.
- `src/ts/chatMemos.ts` provides `listChatMemos`, `chatMemoSourceLine` and [memo writers](#map-merges). See
  [the memo panel](ui-theming.md#files).
- `src/ts/storage/chatFieldDraft.svelte.ts` (`createChatFieldDraft`, `loreWriteFenced`),
  `src/ts/storage/{localLoreDraft.svelte,loreOverridesDraft.svelte}.ts`: the editing copies of a selected chat's array
  fields and their send fence.
- `src/ts/storage/messageEditorDrafts.svelte.ts` holds [message editor drafts](#message-editor-drafts).
- `src/ts/network/jobChannel.ts` owns `rememberHydration`, `rememberJobStreaming`, `endJobChannel` and the callback
  barrier. The chat store installs the data.

### Character lifecycle

- For `characterStore.svelte.ts` add, replace and delete, follow `adoptCharacter`, `installCharacterChats`,
  `settleCharacterDelete`, `ackCharacterDelete`, `forgetCharacter` and `forgetCharacterChats`. See
  `retireCharacterGroups` for in-flight writes and `parkedResends` for lost answers.

## Flows

### Chat writes

- Follow `takeChatWork` for create, exact resend and later op ordering in the [save loop](resource-sync.md#save-cycle).
  Preserve generation fences in `coalesce` and [journal before values](draft-recovery.md#chat-journal).
- `setMessageText` can use `patchText` for a small edit to a long message. It requires the exact `baseLength` and
  `baseHash`.
- `setChatMeta` sends `localLore` and `loreOverrides` as `patchLore`: the changed entries and the order, by `id` (an
  override's `entry.id`) or by content hash without one (`loreEntryNames`). A stored entry the op leaves out conflicts,
  and so does a changed one that is gone or stored with a third value. The refused change becomes a recovery draft, and
  the reload notice names it (`takeRefusedChanges`). Consecutive edits to the same entries can fold if order and
  required stored ids agree.
- The journal keeps whole values (`journalForm`). It records an unanswered `patchText` resend as refused work for
  explicit recovery, since unconditional replay could overwrite text. A `patchLore` resend stays exact.
- `chatWorkBody` requests `omitUnchangedMessageIds` on creates and replacements. A message id repair returns all ids by
  position, even on replay, so `adoptMessageIds` can update the mirror and queued edits.
- [Imports](characters-modules.md#import-results) call `validateChatInput` before writing. `prepareMessages` repairs
  missing, invalid or duplicate ids and drops invalid translations. Whole-chat writers share
  [metadata checks](chat-metadata.md#files) with the server. `applyChatResult` validates surviving changes before
  writing.
- Quarantine blocks full reads of partial chats. An edit or Retry replays retained ops (`releaseChatRefusal`). A `gone`
  conflict keeps those layers without a `createSnapshot` (`captureChatConflict`). `refusedChatOperations` exports
  partial, unloaded or recovered intent with `completeChatSnapshot: false`.
- Before a mirror edit, `planChatRefusalRelease` fails with `chatGenerating` if released work would touch a locked
  message or replace a generating chat.

### By-id ops

- By-id reads and writes share the `MessagePositions.positionOf` index (`src/ts/storage/messagePositions.ts`) with
  translation and the transcript through `heldMessageById` and `messagePositionOf`. `appendMessage` extends the index
  for tail inserts and drops it for inserts that shift existing rows. Both paths notify readers of cached misses.
- `ChatOp` in `shared/chats.ts` defines which operations accept stale revisions. See
  [server checks](server-resources.md#chat-writes-and-checkpoints) and the
  [restore floor](chat-checkpoints.md#restore-floor). Use `patchMessage` for field edits. A stale `setMessage` can
  overwrite another writer's fields.
- In Structured Memory chats, `removeMessages` returns before the deletion decision. Commands and recovered drafts use
  `removeMessagesUnasked`. A `remove` can carry `retract` only with
  [consent](structured-memory/lifecycle.md#retraction-and-edits).
- `setText` and `patchText` carry the `TextEditExpectation` they were edited from: base length and hash and selected
  candidate id, not `candidatesRevision`, which the server also raises when a message is added below. `setMessageText`
  takes them from the mirror unless an editor passes its draft's `textExpectation`. A stored row that differs conflicts
  the group, so the edit reaches [conflict recovery](resource-sync.md#chat-and-order-conflicts) instead of overwriting
  another writer or a switched candidate. `coalesce` folds two `setText` ops only when the second accepts the first's
  output.
- A change of a chat's `name`, `note` or `hypaV3Data`, of a memo or of a lore entry carries the `heldHash` of the value
  it replaced (`expect`, `expectMemos`). A `patchMessage` of the text (a plugin's write) and a `remove` of one message
  carry the `TextEditExpectation` of the row they replaced. `expectationOf` takes them from the
  [journal before value](draft-recovery.md#chat-journal) when the op leaves the queue. Another stored value than this
  one or the op's own conflicts the group in the same way.
- `expectationOf` names nothing that the server changes on its own: not `candidatesRevision`, not the text of a finished
  reply that still shows its stream (`unstoredReplies`), and not the HypaV3 `metrics` (`heldField`). A tab that holds no
  summary list names none, so its first list is saved without the check.
- A delete names no text while the tab does not yet show a closed page's edit of that message (`recoveredOps`). Another
  edit or a plugin's rewrite does, so it is refused instead of replacing the recovered text.
- A stale acknowledgement keeps the old save base. `ackChatWork` records the newer result in `ackedRevisions`, so an
  idle read cannot replace the mirror with a copy that lacks that edit. A message edit answered as `missing` becomes a
  recovery draft via the conflict listener, or without the journal a notice with its text. See
  [conflict recovery](resource-sync.md#chat-and-order-conflicts) for readback, including a gone append anchor.
- `requeueChatWork` remembers a lost reorder's vector and sequence. On conflict, `acceptRemoteCollection` quietly
  settles an exact match. A match to an older attempt leaves the newer reorder queued for the learned revision and
  current membership. A mismatch with every attempt discards the conflicting reorder (`markOrderDiscarded`).
- `waitsForLostOrderRead` holds creates and deletes behind this read. `hasChatWorkInDoubt` feeds the
  [unconfirmed save warning](resource-sync.md#state) for unresolved groups and reorders outside quarantine.
- `selectCandidate` names the candidate it leaves (`expect.candidateId`), so a switch made elsewhere refuses it. The
  server compares `candidatesRevision` only for an older page, which names none.
- `adoptCandidateRows` installs compatible server corrections in the mirror and clears superseded snapshots from unsent
  ops. An incompatible receipt, a refused `selectCandidate` or one on a corrected row marks the chat stale for readback.
- `captureRecoveryChatWrites` keeps Apply's writes identifiable through coalescing and resends. `ackChatWork` uses
  `refusedMeta` from the current group's receipt so [Recovery Apply](draft-recovery.md#apply) can retry only the
  outstanding edits. `settleRecoveryWrites` records a `missing` target or ignored translation on the receipt, so Apply
  keeps it as skipped work in the draft's retry record (`journalRecovery.ts`).

### Map merges

- Use `mergeChatMeta` for entries in `CHAT_META_MERGE_KEYS`. `applyChatResult` also emits merges, as do `setChatVar` and
  `setChatVarOf` for `scriptstate`. The server validates `toolCalls` and `oocLog` without evicting entries. A result
  that starts or drops `oocToggles` writes it whole, since a chat without the map uses the preset's. A single toggle
  [conflicts](#by-id-ops) when another device has dropped the map.
- Use `patchChatList` for single ids of a list in `CHAT_META_LIST_KEYS`. The server applies `listAdd` and `listRemove`
  to the stored list (`patchIdList`), so a tab that is behind keeps ids changed elsewhere. `applyChatResult` sends ids
  too, unless the result reordered the list.
- `src/ts/ooc/oocSession.svelte.ts` writes `oocSegment` via `setChatMeta`. It adds a question within the
  [size slack](ooc-session.md#gotchas), merges the answered exchange with prune removals and removes deleted exchanges.
  `oocExchangeError` checks each entry first because a refused merge blocks the chat's queued work.
- `ifOocUnanswered` makes the first stored answer win. The server skips a missing or answered exchange
  (`oocAnswerRefusals`), and the losing tab rereads with a notice.
- `MemoPanel.svelte` merges cards by id via `src/ts/chatMemos.ts`. The tab checks each entry and the server checks the
  [combined map](server-resources.md#chat-writes-and-checkpoints). Omitted memos disable writes (`missing` in
  `ChatMemoWriteResult`) even with old cards visible. See `saveChatMemo` for recreation. A card another device changed
  or removed first [refuses](#by-id-ops) a save.
- The panel uses `chatMemoSourceLine` for the preview and speaker role. A missing source leaves the card intact.
- Keep conditional `meta` ops separate. `setChatMemoPinned` sends `memoPins` for flags on surviving cards only.
  `SideChatList.svelte` passes `expectFolderId` to `setChatMeta` to clear only the folder seen before deletion.

### Stored translations

- `Message.translation` shows only while its `sourceHash` matches (`storedTranslation`, [translation](translation.md)).
  `setMessageTranslation` queues a [tab edit](translation.md#stored-display-and-edits) to an existing row. The server
  independently checks the source hash. A tab edit carries `expectTranslation`: the server ignores it when the stored
  translation differs, and `ackChatWork` keeps an ignored manual edit as a recovery draft. See the `ChatOp` contract in
  `shared/chats.ts` for whole-chat changes and candidate switches.

### Selection

- `selectChat` selects an active member immediately. Numeric indices address full membership, so convert active
  positions to ids with `chatMemberPage` first ([plugins](plugin-data-access.md#gotchas)). See
  [archived groups](characters-modules.md#archived-groups) for owner eligibility.
- `loadSelectionPreference` reads saved choices at boot. `selectedChatId` falls back to an active member. Trashing the
  open chat closes it with a notice and runs `syncSelection`. `selectedChatLoad` drives
  [loading, error and retry](chat-screen.md#chat-screen).
- `ensureChatWindowLoaded` opens an unloaded member with a byte-bounded `chatWindows` tail. For a loaded chat,
  `chatWindow` reports missing rows or omitted metadata. Check `chatCoordinates(ref)?.partial` for missing rows alone.
  `message` starts at `startIndex`, and the total includes optimistic structural edits.
- Initial windows omit `memos` and `oocLog`. Use `chatMetaCount` for counts and `ensureChatMetaLoaded` before editing.
  Writers reject edits of omitted maps. `installRead` takes ownership of decoded data and records `noteWindow` before
  `changed`. `ownChatRead` reuses unchanged rows on replacement.
- `loadChatWindow` replaces a slice or joins adjacent rows at the same body revision. It and `ensureChatTailLoaded` send
  `metaIfNotRevision` for the held body, which can lag a trash mark. Only an answer at that revision may omit all
  metadata. The tail loader retries an overtaken read.
- For whole-history edits, plugins and exports, call `ensureFullChatLoaded` (legacy `ensureChatLoaded`). `loadChats` and
  `chatsLoaded` cover all active members including metadata. A window fails `assertCompleteChat` in
  `captureChatBaseline` and `replaceChat`. `sendChat` rejects incomplete snapshots and `applyChatResult` reports a
  `target` conflict if the mirror has become a window.
- `withRequestChat` and `requestServer` use windows. A `cbs` callback loads its target in full at `parseInLoadedChat`.
  Send preflight and job follow use `loadJobTarget` in `serverCommands.ts`. They load in full when a plugin could run
  because `canRefreshChat` blocks later full reads during `isChatStreamedHere`, including for getters and `chatOutput`.
- `readDetachedChatRows` requests `omitAllMeta` and installs no rows, revision or locks. For an empty send from an older
  window, `sendTail` peeks one row. A send passing the checks installs the bounded tail with `ensureChatTailLoaded`
  ([composer](chat-screen.md#composer-controls)).
- Suggestions (last ten rows), input hooks (`collectTranslatorHistory` rules) and RisuAccess `historyPage` prefer held
  rows. They page detached rows at one revision when needed and can fall back to a full load. Suggestions and input
  hooks restart on revision changes. The [context meter](chat-screen.md#context-meter) uses `readChatHistoryDigest` for
  a revision check without paging.
- Memo and bookmark previews use `loadChatMessageRows`. A checked patch retains untouched detached rows and confirmed
  misses. `isChatMessageMissing` requires a complete transcript or a cached miss at this revision. After job
  replacement, only `heldMessageById` in preview mode shows prior rows from the same chat while revalidating.

### Summaries and refresh

- `ChatSummary`, server `summaryFields`, and tab `metaOf` share `chatMemorySummary` and `chatTranslationSummary`.
  `SUMMARY_FIELD_TYPES` lets the tab edit or unset projected fields while a chat is unloaded, the version pin
  `characterVersionId` among them. `chatCharacterVersionId` reads that pin from the loaded chat or its summary and
  tracks only that field, for the readers of a chat's [effective character](persistence.md#character-versions).
  `pinnedActiveChatIds` reads only active membership and pin flags for the
  [health badge](structured-memory/read.md#the-health-badge).
- [Live updates](live-updates.md#chat-live-updates) reach `noteRemoteChat`. A partial window takes a patch only if every
  removal and anchor fits (`localWindowPatch`). Earlier inserts can supply anchors. A checked feed patch removing the
  entire held tail retires its drafts and requests surviving older rows before advancing the revision.
- `readIdleChats` in `resourceSync.svelte.ts` tries named `chatRows` for an eligible manifest. A miss uses
  `readChatRefreshes` under the same deadline. Job preflight issues its own idle read, while
  [checkpoint confirmation](chat-checkpoints.md#chat-checkpoints) can join a current feed read.
- Idle and deferred reads use `chatRefreshWindow` and preserve `omitMeta`. Live tails use `tailFromMessageId`. Detached
  windows use `fromMessageId` with `startIndex` fallback and a named summary. A cut past the end of a nonempty chat gets
  one bounded tail retry. Complete chats, missing window answers and HTTP 400 on window reads use
  [whole reads](server-resources.md#read-budget).
- `windowRefreshCopy` guards `finishIdleChatWindowRefresh` and `finishDeferredChatWindowReload` against navigation
  (`sameSliceView`) and lost metadata. Only idle reads at the held body revision can keep a map hydrated meanwhile.
  Whole feed, deferred, job and conflict copies preserve a surviving tail anchor (`projectChatTail`). `loadChat` on a
  loaded member bypasses that projection for explicit full reads.
- Idle refresh leaves unloaded members unloaded. `refreshIdleSummaries` uses `chatSummaries` (`applyNamedChatSummary`)
  and falls back to lists for uncertain membership or refused named reads. See `idleSummaryRefreshes` and
  `settleSummaryRefresh` for notice handling.
- List reads also cover feed membership, recovery (`hydrate`, discarding excess work with notice) and acknowledgements
  revealing another writer's chats (`listRefresh`, preserving queued reorders).
- `installChatTrashState` takes the mark from summaries, whole reads, [sync updates](resource-sync.md#chat-trash-sync),
  and [trash route](chat-checkpoints.md#chat-trash) answers. It ignores older deliveries and requests readback for a
  newer bare revision when needed. `readChatsDetached` and `readChatRefsDetached` carry the mark beside the data so chat
  and dataset exports can omit trash and plugin reads can apply their
  [active-chat contract](plugin-data-access.md#files).

### Whole-chat writers

- Plugin setters, `chatEdits.ts`, and rerolls capture a baseline and call `applyChatResult`. `captureChatBaseline`
  copies the held chat. `aliasedChatBaseline` reuses an assembled read copy, which must stay unchanged while the
  baseline references it. `reconcileCharacterChats` takes a plugin's whole list and an optional supplier of read-time
  baselines. See its comment and [plugin read tokens](plugin-data-access.md#writes). The mirror holds a structured
  chat's [`hypaV3Data` projection](structured-memory/projection.md#the-hypav3-projection) and omits it from sends.
- Under a strict `PluginChatConflictPolicy` ([when](plugin-data-access.md#writes)), `applyChatResult` refuses an id
  change, and `reconcileCharacterChats` skips a chat without a read baseline, a reorder after membership changed, and a
  known chat that is gone, each reported through `onConflict`.
- `createChatFieldDraft` explains why `loreWriteFenced` protects the editing copy from a job's server-side lorebook
  upserts. Structural override actions in `LoreOverrideList.svelte` honor the same fence via `refuseFenced`.

### Locks and streaming

- `isChatGenerating` includes locks from the feed and this tab's job socket. Only the latter (`isChatStreamedHere`)
  block idle reads that could overwrite streamed text. The mirror can refresh while a send is still preparing its
  prompt. See [send](chat-pipeline.md#send) for job admission.
- `retireGeneration` releases the generation's feed lock before the feed's own release can arrive on its separate
  socket. [Feed lock installation](live-updates.md#feed-locks) excludes retired generations from every delivery. The tab
  keeps retired ids for the session because even a delayed read can name one. It stores canonical UUIDs as 128-bit
  integers. `detachServerJob` leaves the feed lock in place so the tab can follow the generation again.
- `refreshCharacter`'s `hydrate` list read waits for `isCharacterStreamedHere`. A flush that needs this read rejects
  with `GenerationBlockedError`. The owning character record is [accepted immediately](resource-sync.md#conflicts).
- Character permanent deletion and different-id replacement refuse locally on `isCharacterGenerating` in
  `characterStore.svelte.ts`. See [feed locks](live-updates.md#feed-locks) for which readers count other tabs' jobs.

### Deferral

- A conflict requiring replacement during a local stream waits for the job's locks and in-flight work to clear
  (`deferredReloads`, `finishDeferredReload`). `reloadDeferredChats` in `resourceSync.svelte.ts` reports discarded work.
  `recoverChatConflicts` handles [generating refusals](resource-sync.md#generating-refusals) (`JOB_RETRY_MS`) and
  eligible gone-anchor repairs before considering deferral.

### Job chunks

- Generation updates and hydration share the [by-id index](#by-id-ops). `applyGenerationEvent` describes the separate
  reply-chunk and [chat patch](#job-hydration) recovery paths. `requestReplyResync` holds one `resyncReply` at a time
  until an `accepted` frame or the follow's end.
- `runServerJob` calls `prepareServerJob` in `process/serverCommands.ts`. It flushes and calls `refreshStaleChat` up to
  twice while `isChatBehind`. The server can still refuse an old revision ([send](chat-pipeline.md#send)).

### Job hydration

- `jobChatView` requests whole copies for a complete mirror or plugin-capable job, otherwise a tail.
  `attachChatRevision` withholds a tail revision for a detached or unloaded chat so it receives a window
  ([job recovery](network-jobs.md#job-recovery)).
- In `network/generationJobs.ts`, `applyGenerationEvent` routes `resource` through `applyHydration` to `hydrateChat`,
  `chatWindow` through `applyWindowHydration` to `hydrateChatWindow`, and `chatPatch` through `applyPatchHydration` to
  `hydrateChatPatch`. See `resolveJobChatPatch` for `streamed` rows. The callback barrier remembers copies as sent and
  only the streaming list for patches.
- A partial copy cannot replace a complete chat. Only a pinned unloaded member (`hasChatPin`) installs rows from a
  `chatWindow` event. Other unloaded members take revision and summary. A whole job copy over a tail preserves its
  surviving anchor and omitted fields.
- A `mismatch` keeps revision and watermark. `requestResync` asks once per outstanding request with the current view
  when stale and unblocked. The next job chat copy clears it. On `busy` or refused whole copies, `resyncAfterLocalWork`
  coordinates `flushResources` and `chatHydrationHold` up to `MAX_RESYNC_WAIT_MS`.

### Callback hydration

- The `jobChannel.ts` barrier flushes, replays remembered copies and batches missing non-job records and chats.
  `readChatForReceipt` uses `prepareChatHydrationRefresh` for a fenced read. Only the job chat with a window or no held
  body requests a bounded window. A missing streaming row gets a second window anchored there. A row still missing or a
  window mismatch can trigger a whole read.

### Server memory writes

- Server jobs and [detached memory tasks](memory.md#background-memory-task) merge each HypaV3 summary onto the currently
  stored field. `mergeHypaV3Write` and `mergeHypaV3SelectionWrite` own these rules. The epoch, admitted chat incarnation
  and source generation fence the task. A whole-chat replacement or deletion advances that source generation in the
  store transaction. An ordinary by-id or metadata edit leaves it alone. A new epoch ends the task with
  `ResourceEpochError`.
- The HypaV3 modal waits until the tab reaches the task's `terminalRevision`, a newer incarnation, or a confirmed
  deletion before allowing a whole-field edit. Preserve that fence across disconnects and dirty reads. See
  [memory writes](memory.md#memory-writes).
- For preserved `hypaV2Data`/`supaMemoryData` ops, the server still skips fields predating `chatMemoryWrites`
  (`memoryRefused`). `ackChatWork` settles recovery, shows a notice and leaves the chat for readback.

## State

- At boot, `assembleChats` seeds summaries; only on-demand loading brings in the transcript. The live mirror holds
  optimistic edits, and server reads and saves reconcile it.
- Per chat: revision, `absentChats`, unsent and in-flight ops, local version, job locks, deferrals, refused intent (with
  object identity fencing an asynchronous discard). Per character: selection, chat order revision, refused order.
- A member's trash mark and its acknowledged revision are held apart from its transcript and save base. They survive
  eviction and busy loads, so active membership is available before the transcript loads. The requests that change them
  are [chat trash](chat-checkpoints.md#chat-trash).
- Refusal reads use the module's own counter and local projections without changing state. Forgetting a character
  removes its refusal entries; session alert guards survive release and recreation.
- `pinned` is stored as sent and summarized only when `true`. First-party UI keeps it only while pinned and clears it on
  copy, branch, and import; creation, plugin reconciliation, and remote acceptance preserve it.

### Last chatted

- `characterLastChattedAt` and `chatSummaryList` use active chats. Loaded chats supply the last row's time and
  `formatChatMessagePreview` (`shared/chats.ts`). Unloaded chats supply summaries. Detached windows use the
  [server summary](server-resources.md#chat-summaries) for both, including on eviction. See `lastMessageTime` and
  `lastMessagePreview`. `ChatListEntry` omits these activity fields of `ChatEntryMeta`.
- `loadChatWindow` accepts a detached window only with a matching revision when `chatSummaries` is returned. Without
  summaries, a same-revision page retains activity and preview. A new revision leaves them unknown.
- Plugin copies (`withChatsCopy`) derive `lastInteraction` from activity. `applyPluginCharacter` keeps the stored value
  for same-character setters. Imports and new characters keep their input.

### Pins and eviction

- Hold `pinChat` or `pinChats` across awaits and release in `finally`. Pins prevent eviction. Navigation can still
  replace the slice and character replacement changes `chatOwnerToken`. Before taking a whole snapshot, recheck the
  owner, `findChat` and `chatWindow`, as `exportChat` in `src/ts/characters.ts` does.
- `trimLoadedChats` evicts the oldest idle candidates above `MAX_LOADED_CHATS`. Save cycles in `resourceSync.svelte.ts`,
  selection changes, loads and releases schedule trimming. The background pass can trim noticed chats before a refresh.

### Message editor drafts

- `messageEditorDrafts.svelte.ts` keeps tab drafts through remounts, eviction and partial window shifts. Only a complete
  transcript (`chatCoordinates` with `partial: false`) proves a missing row deleted. A changed base warns the message or
  stored-translation editor. Message drafts capture `textExpectation` for [save](#by-id-ops). A draft that moves to the
  first reroll, when its reply gains them, expects that one (`assignReply`).
- Until it is saved or cancelled, a changed text is also an unsaved [editor draft](ui-theming.md#editor-drafts). It is
  listed there while no editor shows it (`isShown`): a paragraph or rendered translation that was left, or a reply in
  whose place another one stands. Discarding it in the list drops the draft too.
- Owner changes, `onChatRemoved`, `onMessagesRemoved` and the eviction of inactive drafts drop a draft. Text a person
  had changed then stays in the list of unsaved editor drafts. `onMessagesRemoved` takes explicit `ids` from
  `applyRemoval` or `installChatPatch`, or `survivingIds` from whole copies projected to tails by `applyChatHydration`
  or `applyRemoteChat`.
- For [editor](chat-transcript.md#message-editors) reply identity, see `messageEditorReplyKey`,
  `openCachedTranslationDraft` and `openPartialEditorDraft`. The latter two share `MAX_INACTIVE_DRAFTS` per message. The
  [composer journal](draft-recovery.md#composer-api) is separate.

## Coupling

- The chain is in [resource sync](resource-sync.md#coupling). `characterStore.svelte.ts` installs and adopts a
  character's chats, `network/generationJobs.ts` delivers job events, `process/serverCommands.ts` starts and follows
  jobs.
- `Chat.svelte` renders rows again on `chatSaveVersion`. `transformClient.ts` uses `chatInstallVersion` and
  `chatHasUnackedWork` for server transform admission, and `settledRender.svelte.ts` uses `chatHasUnackedWork` and
  `isChatGenerating` to wait for a settled render. See [CBS rendering](cbs-rendering/README.md).
- [Recent chats](ui-theming.md#character-catalog-and-recent-chats) use `collectRecentChats` in
  `src/lib/UI/recentChatsProjection.ts`. `MainMenu.svelte` requests `chatSummaryList` in `live` mode so visible rows and
  searches read streaming previews without re-sorting. `GridCatalog.svelte` uses snapshot previews.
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
  entry through `mergeChatMeta`, a list id through `patchChatList`, and some fields of a message through `patchMessage`.
- Use `activeChatList`, `activeChatCount`, and `isActiveChat` for visible lists, counts, and opening a chat, and
  `trashedChatList` for [the sidebar trash view](ui-theming.md#sidebar). `chatList`, `chatEntry`, `chatCount`, and
  `memberIds` keep the full membership for structural readers. Use `reorderActiveChats` for drag and plugin writes so
  omitted members retain their slots.
- When a `ChatSummary` field changes, derived ones such as `lastMessagePreview` included, bump `CHAT_SUMMARY_FORMAT` to
  invalidate warm boot projections. When the stored projection (`summaryFields`) changes, also bump
  `SUMMARY_PROJECTION_VERSION` to rebuild stored summaries at their existing chat revisions.
- A message being generated is changed only by its generation; other writers get an error from the module. `Chat.svelte`
  disables its controls through `isMessageLocked` until the generation lock releases and checks affected ids again at
  the write. The screen's reroll checks `isScreenBusy`, and `confirmTrashChat`
  ([chat trash](chat-checkpoints.md#chat-trash)) checks `isChatGenerating`. Both alert `chatGenerating` when blocked.

## Recipes

- For a new writer, choose the narrowest [operation](#invariants), check [window coverage](#selection) and
  [locks](#locks-and-streaming), then test its receipt and conflict paths. For new fields, see
  [chat metadata](chat-metadata.md#recipes) and [persistence](persistence.md#recipes).

## Tests

- Run
  `pnpm --silent test:agent chatStore resourceSyncChats resourceSyncRecreation chatMemos chatLock.svelte networkDeltaClient`.
  Checkpoint and trash tests are in [chat checkpoints](chat-checkpoints.md#tests).
- For windows and refreshes run
  `pnpm --silent test:agent chatLazyLoading chatWindowClient resourceSyncLazyChats resourceSyncLive`. Server text
  expectations and windows are in the [server resource tests](server-resources.md#tests).
- For editor drafts run `pnpm --silent test:agent localLoreDraft.fence loreOverridesDraft.fence Chat.draft.test.ts`. See
  also the [memory tests](memory.md#tests).
- `src/ts/storage/tests/chatStoreHarness.ts` boots the split chat-store suites with real stores and
  [`StoreBackedServer`](resource-sync.md#tests). The `resourceSyncChats*.test.ts` suites use the same server fixture.
- `src/ts/storage/tests/editChat.ts` holds the test-only async copy editor `editChat`: pin, full load, baseline,
  `applyChatResult`.
- `chatStoreSave.ts` decodes `chatWorkBody` groups and orders for chat and [binding tests](chat-metadata.md#tests).
  Store tests can delay acknowledgement.
- `chatStoreDependencyMocks.ts` routes `authFetch` to the current test server.
- `src/ts/tests/moduleParserMocks.ts` supplies typed empty module readers and an identity parser.
- `chatStore.messages.test.ts` observes subscribers to missing IDs after tail and middle insertions.
- `src/ts/storage/tests/chatStoreMock.ts` provides the empty store for UI tests through `createChatStoreMock`.
- `chatWindowFixture.ts` serves one indexed slice or a full read. It rejects message anchors. Use `StoreBackedServer`
  for anchored refreshes.
- `observeMessagePositions.ts` counts index builds and lookups in the current module graph.
- `expectNoChatWork.ts` checks for unsaved work, deferred reloads and idle refreshes without taking them.
- Slow: `pnpm --silent test:agent --tags-filter=slow src/ts/storage/tests/chatStore*.test.ts resourceSyncHydration`. See
  the [slow-test table](test-harness.md#slow-test-table).
- `e2e`: `e2e/lazyChats.spec.ts`, lazy loading; `e2e/multiClient.spec.ts`, two clients;
  `e2e/multiClientGeneration.spec.ts`, lock readers; `e2e/transformAndWindowedSeam.spec.ts`, windowed sends and job
  sockets.

## Known Hazards

### Limitations

- At boot, during collection reconciliation and after discarding a never-saved only chat, `ensureChat` creates an empty
  `Chat 1` for any chatless owner, including an archived group. The tab cannot open it. Decision: owner, 2026-11-23
  ([archive boundary](../../STRUCTURE.md#data-and-persistence)).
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
- While `onChannel` loads, a chat event can advance `jobMetadata` ahead of the queued `rememberJobStreaming`. A callback
  seeing an older list fails as `barrier`. The send fails before the hook, leaving job writes intact. Resending works.
  Decision: `recoverJobChat` in `jobChannel.ts` refuses a stale list that could retire live generations.
- `takeChatWork` sweeps never-persisted characters via `dropCharacterWork(id, false)`. Without a deletion
  acknowledgement or `forgetCharacter`, `parkedResends` can retain whole chat snapshots until reboot or a same-id re-add
  that replays a harmless resend first. Decision: Found Issues Decisions (owner, 2026-11-08).
- Reroll, unReroll, screenshots, slash commands, the input-hook fallback, 409 recovery (`recoverChatConflicts`) and
  plugin-capable job follows can read whole chats. Recovery can still [retain a tail](#summaries-and-refresh). A
  live-tail refresh past 2000 rows or the byte budget installs the newest bounded tail. Decision: Windowed Chat
  Completion (Limitations).
- The own-save echo of an unloaded chat's list field can ask for a summary-list read. Decision: Found Issues Decisions
  (owner, 2026-11-08).
- A generation missing from `serverGenerations` can keep its feed lock past the followed job's end. Local work may have
  blocked the first copy, or the socket attached after the reply ended. Sends and commands see `chatGenerating` until
  the feed catches up. Decision: owner, 2026-11-13 (rare, no data loss,
  `/home/codex/review-reports/feed-lock-retire-2026-11-13`).
- The server permits metadata patches during generation. Changes to notes, bindings, preferences, variables, memos,
  names and folders via `setChatMeta`, `setCurrentChatMeta` or `mergeChatMeta` do not reach the running reply. Chat lore
  and the generating row have separate fences. Decision: owner, 2026-11-21 (single-field patches).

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
