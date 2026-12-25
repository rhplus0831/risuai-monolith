# Resource Sync: Boot, Save Adapter, Conflicts, Transport

## Scope

- Owns boot data and caching, save cycles, conflict recovery, credential writes, direct character changes, atomic plugin
  removal and transport in the tab.
- Related guides cover [live updates, locks and the restore halt](live-updates.md), [chat work](chat-store.md),
  [journal recovery](draft-recovery.md), [records](persistence.md) and [server storage](server-resources.md).
- A `Decision:` plan name resolves through [the archive](../archived-plan/README.md).

## Files

- `src/ts/storage/resourceSync.svelte.ts` owns the adapter from `startResourceSync` to `stopResourceSync`. Start with
  `runCycle` for saves, `runRefresh` for reads, `recoverFromConflict` for batch conflicts and `flushResources` for
  callers.
- `src/ts/storage/resourceClient.ts` handles resources and backups, the loaded epoch (`setResourceEpoch`,
  `getResourceEpoch`, `epochMismatch`), read continuation (`readRefs`) and write deadlines (`requestAllowanceMs`).
- `src/boot.ts` starts the read. `src/ts/bootstrap.ts` installs it in `loadData`. For startup see
  [app-shell](app-shell.md).
- `src/ts/storage/bootCache.ts` implements `loadBootSnapshot`, answer validation and the `BootCacheStore` interface
  (`indexedDbBootCacheStore`).
- `src/ts/storage/recordMerge.ts` sets `SECTION_MERGE_GROUPS`, `CHARACTER_MERGE_GROUPS` and `COLLECTION_MERGE_POLICIES`
  for `mergeSectionFields`, `mergeCharacterFields`, `mergeItemCollection` and `mergeSelectedItems`.
- `src/ts/storage/readDeadline.ts` bounds reads. `src/ts/storage/resourceFlushWait.ts` bounds a caller's save wait.
  `src/ts/storage/utf8ByteLength.ts` measures payloads for batching, deadlines and keepalive.
- `src/ts/storage/records.svelte.ts` owns [record wrappers](persistence.md#record-wrappers), including
  `characterFieldStamp`, `itemFieldStamp`, `adoptCharacterValue` and `adoptItemValue`.
- `src/ts/storage/chatStore.svelte.ts` owns [chat and order work](chat-store.md), including `assembleChats`,
  `orderChats`, `takeChatWork`, `ackChatWork` and `recoverChatConflicts`.

## Flows

### Boot load

1. `readBoot` and its fallback `readKinds` request chat summaries, orders and `BOOT_RESOURCE_KINDS`
   (`shared/resources.ts`). Only `characterVersions` is excluded. Snapshots load by id.
2. `loadData` seeds records, chats, inlays and plugin permissions before `installBootRecords`. `seedResources` retains
   boot revisions and `cursor`, including through `expandBootAnswer`. Missing sections, settings collections or
   `presets` fail installation. The server owns defaults. First-boot overrides precede
   [journal recovery](draft-recovery.md#boot-recovery). Saving starts before browser-local import, feed and plugins.
3. `startEventFeed` takes the listing and cursor once via `takeBootEventFeedSeed`. Keep the import from the feed to the
   adapter one-way. Snapshots absent from this seed can force a full listing at
   [first connect](live-updates.md#feed-connection).

### Boot cache

- Server projection vetoes caching regardless of `BOOT_CACHE_ELIGIBILITY` in `shared/resources.ts`. Whole characters
  carry TTS credential ids. Free-form content can still contain secrets.
- `prepareBootRequest` and `expandBootAnswer` share `isValidResourceId` with the server. A cached `@chatCollection`
  (`chatCollectionClaim`) requires matching `chatSummaryFormat`. Bump `CHAT_SUMMARY_FORMAT` for summary projection
  changes.
- `seedResources` reuses captured texts (items in server order). After router start, `scheduleBootCacheCommit` writes
  only server data. `loadBootSnapshot` starts a generation-checked clear before fallback for unreadable contents or an
  unusable answer. Read timeouts and failed requests keep the cache. A new epoch needs no clear. Independent servers
  behind one origin need distinct epochs.

### Dirty marking

`startResourceSync` marks initial collections and characters for comparison. Settings and character writes at any depth
mark immediately (`setRecordWriteListener`, `setCharacterWriteListener`), regardless of selection. `chats`, `chatPage`
and `reloadKeys` are outside the character record. Use `characterStore` for membership. Chat work has its own listener
and credential values a [separate queue](#credential-writes).

### Save cycle

- `runCycle` serializes saves. `cycle` applies ready feed patches before collecting records and `takeChatWork`.
  Acknowledgement saves the sent baseline and calls `ackChatWork`. Later marks stay dirty.
- `batchAttempts` tracks deadline aborts by record base, chat group id or reorder sequence. The largest count extends
  `requestAllowanceMs` for the batch. Credentials track queue ids.
- `runRefresh` independently applies feed records and reads lists, deferred chats and idle summaries and chats. Conflict
  readback and credential revision rereads can still block a save.

### Read deadlines

- `deadlineRead` allows 20 s across `readRefs` rounds. Consecutive conflict read timeouts double the next conflict
  allowance up to 160 s. A successful save cycle resets it. Owner replacement blocks adoption. `watchForRestore` allows
  5 s.
- A [checkpoint](chat-checkpoints.md#restore-floor) confirmation that starts its own read gets the
  [chat load deadline](chat-store.md#limitations). `readSharedIdleChats` can join a feed read that already knew the
  restore revision. Job preflight uses a fresh `refreshStaleChat` check.
- External callers pick a bound via `readWithDeadline`, including
  [browser-local import](persistence.md#browser-local-import), [plugin permissions](plugin-sandbox.md#permission-list)
  and boot (120 s per read after sign-in and any password prompt).

### Serialization

`characterProjection` and `cachedItemProjection` reuse character, module and preset field text by identity and
[wrapper stamp](persistence.md#record-wrappers). See `projectCollection` for other records, `canonicalCharacter` for
repairs and `savedProjection` / `shareSavedText` for string sharing with the journal. Wrappers detach record state
assigned to `reloadKeys`. Preserve the cache checks in `adoptItemValue` and `adoptCharacterValue` when changing
wrappers.

### Batch composition

- `planBatches` packs records, whole chat groups, then reorders. Each `POST /api/resources/batch` is one transaction.
  New characters travel with or before their chats. See `splitBatches` and `MAX_BATCH_BYTES`.
- `batchBody` reuses the planned text and UTF-8 sizes except orders rebased by `rebaseChatOrders` after earlier
  membership acknowledgements. It supplies `applyBatchText` with the byte count and the
  [traffic meter](diagnostics.md#browser) with the record boundary.
- Above 5,000 unsent ops for one chat, `takeChatWork` holds a prefix under the original group id until
  [split confirmation](draft-recovery.md#split-confirmation). The suffix follows acknowledgement under a fresh id.
- `collectOperations` compares membership by `chaId`. The server refuses duplicate targets and chat changes beside a
  parent delete. [Same-id recreation](chat-store.md#character-lifecycle) saves replacement chats without deleting old
  ones, then `listRefresh` restores retained chats. Only legacy journaled deletes precede chat recreation.
- An order acknowledgement naming unknown chats keeps the old revision and queues `listRefresh`. `holdOrders` delays the
  reorder until `applyRemoteCollection` with `keepPendingOrder` rebases it, appending new chats even during generation.
  A missing kept chat with a held revision discards the reorder with notice.
- `stale: true` keeps a chat's base and queues silent rebase. Busy chats keep the mark until idle.

### Record patches

- `updateOperation` sends the patch from `recordPatchText` only if smaller. `shared/recordPatch.ts` defines the wire
  forms. The server rejects patches to projected kinds, even readable siblings of `llmSecrets` or `secrets`.
- `applyRemotePatch` can splice `pluginStorage` on a clean mirror (`applyPluginStorageEntryPatch`,
  `patchRawPluginStorage`) or apply raw character fields (`applyCharacterPatch`). `patchedRecord` reconstructs detached
  data for conflicts and whole-record adoption.

### Lost answers

- A deadline, network failure, 5xx or unreadable success after dispatch can leave a write in doubt. `notSent` preserves
  prior doubt without adding any. Known unsent work loses its conservative journal dispatch marks.
- `requeueChatWork` with `lost: true` replays the exact group with `retry`, also after failed pagehide requests
  (`settleUnloadWork`). Even an empty newer sequence gets its own id. A definitely unapplied group merged ahead of newer
  work keeps its id. Rollback preserves resend status until a named conflict clears doubt.
- An exact conflict-read match can confirm a lost create unless expired. A conflict read also confirms a lost create of
  a trashed character when the record differs only in the server-stamped `trashTime` (`isRestampedTrashCreate`). That
  create settles like an answered one: the sent text stays the saved base and `characterTrashReadbacks` reads the
  server's mark back. Membership alone proves nothing. Reorders wait behind uncertain creates and deletes for the
  acknowledged order revision or a successful `listRefresh`, including after a confirmed-absent delete. See
  [expiry](#limitations).
- A character that another writer changed since its lost create confirms that create too, because its id is its own (the
  playground's is shared, but starts from the same text). `recoverConflictedWork` merges on the sent text and queues
  `listRefresh`. A record that every device creates under one name, such as `pluginStorage`, confirms nothing and merges
  against an empty base.
- `noteInDoubt`, `resendInDoubt` and `adoptInDoubt` replay records before newer edits. See `inDoubt` for advancing the
  saved base without replacing the local mirror. Eligible record deletes retry while persisted and locally absent.

### Refusals and quarantine

- An indexed `chats[i]` 400 goes to `quarantineChat` and requeues the rest. An indexed `ops[i]` 400/413 goes to
  `quarantineRecord`, clearing that key's `inDoubt`. Unindexed 400/413 on several units makes `planBatches` isolate each
  until a response quarantines one. A local size check or a refusal no unit reproduces leaves isolation active.
- `refusalText` reuses confirmed collection equality only for the same dirty generation and record identity. Characters
  and dynamic JSON need fresh comparisons. Quarantine alone wakes no save.
- Size checks precede dependent chat work. A quarantined character create stays out of `creating`, holding its chats and
  membership acknowledgement. Oversized chat groups alert again on each edit or Retry still over the cap.
- `isOrderQuarantined` holds a refused reorder until sendable ids change or Retry. It still protects page close. See
  `releaseChatRefusal` and `retryRefusedChat` in `chatStore.svelte.ts` for chat groups.
- Pass an opaque `refusedItems` key to `retryRefused` or `discardRefused`. Check the latter's read fences before
  changing the inventory.

### Conflicts

- A batch 409 enters `recoverFromConflict`. `recoverConflictedWork` checks a matching feed patch, exact-revision job
  hydration or `readRefs` for a lost reply or merge. Taking the server copy triggers a reload notice,
  [drafts](draft-recovery.md#conflict-capture) eligible local intent and returns home if the selected character went
  away.
- Accept records even during generation. Jobs refresh at barriers and locks guard messages. Only `hydrate` list reads
  wait on `isCharacterStreamedHere`.
- An adopted create queues `listRefresh` with `keepPendingOrder`, allowing one flush. Losing a same-id create calls
  `forgetCharacter` with `capture`, reports only the character and queues `hydrate`.

### Record merge

- `mergeConcurrentChange` uses the field, tuple or item policy in `recordMerge.ts`. `adoptMergedBase` signals
  `onRemoteRecordApplied` for adopted remote values. Check `itemIds` on all inputs, even normalized `customModels` and
  `modules`.
- Modules and folders (`moduleFolders`, `personaFolders`, `presetFolders`, `modelPresetFolders`, `pluginFolders`) merge
  by id, including independent additions. One folder's name and membership conflict as a unit. Differing edits to it
  take the [server record](#conflicts). Moves into separate folders can retain both memberships. `folderOfItem` in
  `shared/itemFolders.ts` resolves by folder order.
- A character's answers about servers (`remoteMedia`) merge by server (`mergeMediaAnswers`), and refusing wins.
- Installed plugins merge by name, a row by field and its `realArg` by argument (`mergePlugin`). Repeated names or the
  same argument changed on both sides take the server list.
- After a lost answer the merge also gets the sent text (`lostWrite`). A unit the server holds exactly as sent is this
  client's own write, so newer local work stands. Any other unit keeps the saved base, since the write may never have
  landed; at the first revision after its base it certainly did not, unless the record is the sent one with the server's
  defaults for emptied numbers (`keptAs`).
- After such a write, a unit changed by another writer takes theirs with the reload notice, and the rest still merges,
  when it was set back here or left as sent. One left as sent may never have been saved, so it also counts as a discard,
  with a recovery draft and the plugin storage event. A unit typed further conflicts as usual.
- `mergePluginStorage` and `mergePluginNamespace` distinguish whole keys from reserved dictionaries.
  `onPluginStorageDiscarded` reports replaced keys after settlement. `benignChanges` adds local `statics` increments to
  server counts on a best-effort basis.
- `adoptSecretSiblings` serves conflicts, credential replies and live updates. `llmSecrets` siblings are one body.
  `secrets` merges by top-level field. Only the server supplies masked status, including on conflict shortcuts.

### Chat and order conflicts

- A chat conflict can read the whole chat through `readRefs` in the write cycle. `recoverChatConflicts` handles
  [per-group recovery](chat-store.md#by-id-ops) and the [restore floor](chat-checkpoints.md#restore-floor).
- `useTrash` and `chatTrashed` take readback, draft recovery and notice without anchor repair or lost-create
  recognition. `useTrash` also drops queued recreation and rereads the list for server position. User actions use the
  [direct client](chat-checkpoints.md#chat-trash).
- A conflicting reorder keeps its sent vector until a successful `hydrate` list read. See
  [By-id ops](chat-store.md#by-id-ops) for later reorders and membership holds. Discards report `chats/<chaId>` for
  orders and `chats/<chaId>/<chatId>` for missing chats with work. Idle removals are silent.
- Only `hydrate` reads the character beside its list. Parent removal checks the held revision and `chatOwnerToken`. See
  `readCharacter` for write fences. Settlement wakes waiting list reads. `hydrateCharacters` parks an absent local
  character's `listRefresh` until re-add or confirmed deletion.
- `isChatDeferred` postpones reload until local streaming locks release. Like idle refresh, `readDeferredChat` uses
  `readChatRefreshes` for [live tails and detached windows](chat-store.md#summaries-and-refresh).

### Generating refusals

- `recoverConflictedWork` handles `reason: "generating"` before unrelated conflict reads. Its contract gives the
  named-message discard and `JOB_RETRY_MS` retry rules shared with `recoverChatConflicts` and `dropLockedEdits`.
  `chatGenerating` shows once per episode. The server's message ids also cover edits sent before the
  [feed lock](live-updates.md#feed-locks) arrives or while an observer has no local job lock.
- Undo Reroll of a locked reply falls as a whole (`replySwaps`), and a notice names the reply that was to come back. It
  holds what the locked one [had cost](chat-metadata.md#messages), which would count twice, and brings older variables.

### Record hydration

`applyHydration` handles whole job records. Owners registered through `setRemoteResourceOwner` receive an `apply`
notification. [Job chats](chat-store.md#job-hydration) enter `hydrateChat`. Patches use `applyPatchHydration` /
`hydrateChatPatch` and windows use `applyWindowHydration` / `hydrateChatWindow`.

### Chat Trash sync

`eventFeed.ts` and the adapter pass through the [trash mark](live-update-feed.md#feed-chat-entries) from live updates
and reconnect listings. Cursor replay needs a retained payload to carry it. Otherwise the
[chat store](chat-store.md#summaries-and-refresh) handles readback.

### Direct writes

Character trash, character version changes and plugin uninstall each make one attempt under `requestAllowanceMs`.
[Chat Trash](chat-checkpoints.md#chat-trash) has a separate client. These three adapter operations flush first and
recheck their targets before dispatch. `characterTrashWrite` or `pluginUninstallWrite` holds `runCycle`,
`flushResources` and feed or job adoption of the affected records. Local edits queue, `pagehide` skips chat sends and
deferred hydrations replay on release.

### Character trash

- `removeChar` and `restoreChar` in `src/ts/characters.ts` use `trashCharacter`, `restoreCharacter` and
  `deleteCharacterForever`. `changeCharacterTrash` sends a [direct](#direct-writes)
  `POST /api/character-trash/{trash,restore,delete}`. Only the [server](server-resources.md#character-trash-store-side)
  timestamps and expires trash.
- `captureCharacterTrash` rereads and freezes epoch, revision and `trashTime` before permanent-delete confirmation.
  `assertCharacterTrashCapture` also checks unsaved edits and pending feed/job revisions.
- On success `adoptCharacterTrashRecord` takes the server mark, merges later edits or captures conflict drafts and
  [repairs order](persistence.md#character-order-repair). A 409 shows `characterGenerating` for `generating` or the
  changed notice otherwise. Failure triggers `refreshCharacterTrash`, retried through `characterTrashReadbacks`.
- `canonicalCharacter` restores the held mark and `versions` on ordinary writes. Creates with valid `trashTime` need
  readback for server stamps. Batch deletion of a trashed character gets `reason: "useCharacterTrash"` and readback with
  notice.

### Character versions

- `mergeCharacterVersions`, `activateCharacterVersion` and `deleteCharacterVersion` in
  `src/ts/storage/characterVersions.svelte.ts` use `submitCharacterVersionChange` and `changeCharacterVersions` for a
  [direct](#direct-writes) `POST /api/character-versions/{merge,activate,delete}`. `captureCharacterTrash` covers each
  named character, target and source for merge.
- A 200 or [recognized 409](server-resources.md#character-version-store-side) resolves. A changed capture, unsent
  request or lost or unreadable answer rejects. After success the adapter tries to reread the changed character.
  Refusal, uncertainty or changed ownership prompts readback of all named characters unless halted. A failed read can
  stay queued after the call resolves. Pins arrive as chat updates.

### Plugin uninstall

- [`PluginSettings.svelte`](plugin-sandbox.md#uninstall) calls `uninstallPluginWithStorage`. Via
  `uninstallPluginAtomic`, a [direct](#direct-writes) `POST /api/plugins/uninstall` removes one plugin and optionally
  its owned storage in [one transaction](server-resources.md#plugin-uninstall-store-side). With no held `plugins` record
  it returns `false` unsent and the caller uses an ordinary save.
- Check the held revision, unique name and `expectedRow` again in `beforeDispatch`. Pending writes, doubt, quarantine or
  newer feed or hydration notices on either `plugins` or `pluginStorage` block dispatch.
- Keep unchanged records at the acknowledged revision. Apply removal summaries only on the exact base. Otherwise read
  back under the hold. Concurrent edits merge through `mergeConcurrentChange`; a conflict takes the server record with
  the reload notice, as neither kind is [journaled](draft-recovery.md#eligibility).
- Failures reach the caller. Except on epoch mismatch, 409 or `notSent`, queue both records in `remoteRecords` for
  refresh (`readback: true`).

### Credential writes

- After resource batches, `sendSecretOps` drains the captured `llmSecrets.svelte.ts` queue through `sendSecretRequest`
  (`/api/llm-secrets/*` or `/api/secrets/*`). Each attempt uses the held revision and [save deadline](#save-cycle).
  Cleanup waits for owner deletion. A stale write conflicts and rereads.
- Before each attempt `secretOpState` compares the path's mask with the one shown when the set was queued. Another mask
  means somebody else changed the key: the set is dropped and reported with the reload notice, unless the mask shows the
  queued key itself. Two keys of the same mask (no hint under 16 characters) cannot be told apart, so the queued one
  wins. A dropped key without a hint may still be the one shown when its answer was lost, so the sets queued after it
  are compared with the new mask.
- A dropped set, a 400 and a 404 report the LLM path or `secrets/main` in `discarded`.
  [`auxFetch`](network-jobs.md#auxiliary-credentials) checks relevant flush results, then calls `awaitSecretWrites`
  before using a stored key. A failed auxiliary call leaves retryable writes queued.

### flushResources

- `flushResources` captures obligations. Writes, retryable failures and reads that leave a dependency pending share a
  ten-attempt budget. `discarded` covers losses since the call or `beginMutationScope`. `refused` lists currently held
  refusals. A quarantined record rejects the flush. Refused chats and orders can appear in a successful result.
- `waitForResourceFlush` stops a caller's wait after 30 s or cancellation while the shared save continues.
  `syncRerolledChat` waits for the full retry budget before refreshing. `generatingNoticeCount` prevents duplicate
  notices.
- `prepareServerJob` uses `deferStatics` outside command jobs, so usage counts alone can wait for a scheduled save.
  Another cycle can still save them. See [remote send](network-jobs.md#remote-send).
- Job admission, `startMemoryTask` and new `requestStoredTranslation` requests check for refused target chats and
  orders. `readChatsDetached` also checks character keys. Backup export reports refused changes.
- [Recovery Apply](draft-recovery.md#apply) takes separate proof from `watchRecoverySave` for a record or an order. A
  later edit can settle the flush without saving the draft's value. A locally equal order can still need readback when
  chat membership writes were pending and the batch supplies no matching order.

### Unload

- See `startResourceSync` for visibility handling, close warnings and the shared keepalive budget. `prepareUnloadAuth`
  in `resourceClient.ts` keeps a signed token ready while unsaved work exists.
- `holdUnloadWarning` protects work only this page can finish, including a [removal reroll](chat-pipeline.md#reroll)'s
  removed replies, a [send that waits](chat-screen.md#composer-controls) and, through `guardEditorDrafts`, changed
  [editor drafts](ui-theming.md#editor-drafts).
- `pagehide` passes `unloadPendingChatWork` to `sendBatchOnUnload`. Only a dispatched request reaches `trackUnloadWork`,
  and answers return through `settleUnloadWork`. See those contracts for eligible groups and late answers. Keepalive is
  best effort and has no request deadline. See [Limitations](#limitations) for restored pages.

### Transport

- `authFetch` in `serverAuth.ts` checks for abort after [sign-in](persistence.md#access) and signing. `send` records
  dispatch after mutation admission. `sendWriteJson` bounds the whole save attempt. `ResourceRequestDeadlineError` has
  status 0 and preserves `notSent` for deadlines before dispatch.
- Reads answering with a different epoch trigger the [restore halt](live-updates.md#restore-halt), even a 404 with an
  epoch. The data health client also reports mismatches through `epochMismatch`.
- `readRefs` reissues entries left [unanswered](server-resources.md#read-budget) and merges rounds in request order. A
  character and its collections share a round. Rounds share only the epoch and caller deadline.
- `importBackup` keeps 409 refusals as `ResourceRequestError`. An unreadable success has status 0 after dispatch. See
  `isGatewayFailureStatus` and [`restoreErrorText`](backup-sync-hub.md#flows) for uncertain outcomes.

## State

- Live wrappers hold editable values. `persisted` holds each mirrored record's saved JSON and revision.
  `heldRecordRevision` also consults `externalRevisions`, seeded only at boot. Feed and job notifications go to external
  owners without advancing this map.
- `dirty`, `discarded`, `quarantinedRecords` and `inDoubt` track intent and outcomes. `refusalVersion` signals changes
  to the refusal inventory. `saving` indicates cycle activity. `unloadWarning.active` keeps the
  [headless host](build-test-platforms.md#headless-host-startup) busy across debounce, retries, refusals and explicit
  holds.
- `refreshUnconfirmed` sets `unconfirmedSave` after 15 s unanswered since dispatch or while any record, chat, order or
  credential remains in doubt. `SavePopupIcon.svelte` shows `resourceSaveUnconfirmed` even with `showSavingIcon` off,
  with a tooltip on hover or keyboard focus.
- The [draft journal](draft-recovery.md#journal-writes) shares one serialized queue for record and chat/order deltas.
  `Pending.groupId` is independent of the resend id. See [split confirmation](draft-recovery.md#split-confirmation).
- The browser harness uses `resourceSyncIdle` to wait for write and refresh activity to settle.

## Coupling

- Records and chat work → `resourceSync.svelte.ts` → `resourceClient.ts` → `authFetch` → `/api/resources`.
- `watchRemoteRecords` in `bootstrap.ts` registers `onRemoteRecordApplied` for `clearMissingInlayCache`,
  [character order repair](persistence.md#character-order-repair) and remote UI changes. Chat updates also clear missing
  inlay markers.
- File export, Storage's Take snapshot action and the data health repair (`StorageHealth.svelte`) call `flushResources`
  before their server request. Snapshot restore replaces the live epoch. See [backup and sync](backup-sync-hub.md) and
  [restore halt](live-updates.md#restore-halt).
- `setRemoteResourceOwner` routes inlays, plugin permissions and character version snapshots out of the mirror. See
  `refreshPluginPermissions` for its revision guard, `getMeta` in `src/ts/process/files/inlays.ts` for cache
  invalidation and read retry, and `noteRemoteCharacterVersion` in `src/ts/storage/characterVersions.svelte.ts`.
- [Job callbacks](network-jobs.md#job-callbacks) check non-chat receipts through `heldRecordRevision`.
  `sectionHasPendingChanges` guards UI settings during detached chat reads for `chatOutput`.
- `setResourceEpoch` starts and `epochMismatch` stops persistence for the tab's
  [transform caches](cbs-rendering/transforms.md#caches).

## Invariants

- Apply a server copy through `applyRaw`, `patchRawItems`, `applyRawCharacter` or `patchRawCharacter` without marking a
  local edit. Advance the saved baseline with the adoption so key-order differences do not cause an echo write.
  `applyCollectionPatch` reuses unedited modules and presets only for a clean, cacheable list without an order change.
  Reorders install fresh data so retained wrappers follow the same paths as a whole read.
- Every mutation carries the loaded epoch. A restore halts writes until reload.
- Serialize `pluginStorage` and credential maps from the proxy. `$state.snapshot` drops an own `__proto__` key.
- A remote `plugins` list applied through `applyToMirror` or `acceptRemote` calls `notePluginArgumentListChange`, so
  `transformClient.ts` drops a transform batch started under the old arguments
  ([plugin invariants](plugin-sandbox.md#invariants)).

## Recipes

- To add a setting or resource, follow [persistence](persistence.md#recipes). Check its [merge unit](#record-merge),
  [patch eligibility](#record-patches) and [boot cache policy](#boot-cache).
- When adding a save barrier, choose the [flush scope and wait](#flushresources), then handle rejected saves and both
  result lists before reading the server's copy.

## Tests

### Focused checks

- Run `pnpm --silent test:agent src/ts/storage/tests/resourceSync*.test.ts`. The long-chat case in
  `src/ts/storage/tests/resourceSyncHydration.test.ts` is tagged `slow`.
- For transport and merge run
  `pnpm --silent test:agent src/ts/storage/tests/resourceClient.test.ts src/ts/storage/tests/recordMerge.test.ts`. See
  [app-shell](app-shell.md#tests) for boot-cache suites and [live updates](live-updates.md#tests) for feed checks.
- `resourceSyncChats.test.ts` covers batching and flush admission, `resourceSyncChats.conflicts.test.ts` isolation,
  `resourceSyncChats.retries.test.ts` replay and `resourceSyncRefresh.test.ts` list reads alongside writes.
  `resourceSyncHydration.test.ts` covers record and chat patch adoption. `resourceSyncHydration.generation.test.ts`
  covers streaming locks and refusals.
- `resourceSync.test.ts` covers character trash and refused records. `resourceSyncModuleCache.test.ts` covers module and
  preset field text reuse. `resourceSyncAuxiliarySecrets.test.ts` covers the `secrets` queue.
- `resourceSyncBatchDeadlines.test.ts` covers conflict read allowances, lost uninstall answers, compact acknowledgements
  and edits during readback. `src/lib/Setting/Pages/PluginSettings.uninstall.test.ts` drives 409 and retry with a
  stubbed route. The `pluginUninstallWrite` hold on feed and job adoption remains untested.
- `src/ts/storage/tests/serverAuth.test.ts` and `src/lib/Others/SavePopupIcon.test.ts` cover auth and save warnings.
- Browser specs include `e2e/multiClient.spec.ts`, `e2e/multiClientGeneration.spec.ts` and `e2e/lazyChats.spec.ts`.
  `util/playwright/measureHeap.mjs` checks for likely duplicate large record texts.

### Fixtures

- `src/ts/storage/tests/fakeResourceServer.ts` fakes `authFetch` for resources and `/api/character-trash/*` with hooks
  for failures, lost answers and request ordering.
- `src/ts/storage/tests/serverKinds.ts` fills missing server records through `materialize(fake)`.
- `src/ts/storage/tests/storeBackedServer.ts` uses the real SQLite store in memory. `streamingForChat` can supply
  whole-read lock lists. By default they are absent as on an older server.
- `mutationStoresHarness.ts` loads all chats through the test-only `StoreBackedServer.readAllWithChats` (`chats=1`). If
  sync startup or the first flush fails, `bootMutations` stops that adapter and closes its server. For summary boot see
  `resourceSyncLazyChats.test.ts`, `resourceSyncAbsentSingleton.test.ts` and `resourceSyncFeedPatches.test.ts`.
- `resourceSyncLifecycle.ts` tracks each adapter across module resets. In `bootMutations` suites, call
  `mutationSync.stopAll()` in `afterEach` before restoring timers or closing the server. The `onTestFinished` hook
  covers interrupted teardown.
- [`createServerAuthMockForFetch`](test-harness.md#mock-factories) runs `beforeDispatch` before forwarding a request.
  Override `authFetch` directly to simulate slow signing, as in `resourceSyncBatchDeadlines.test.ts`.
- `resourceSyncChatsHarness.ts` boots with generation locking, captures boot batches and isolates unload listeners.
- `resourceSyncHydrationHarness.ts` drives job patches and chunks with controllable animation frames.
- `resourceSyncScheduling.test.ts` controls `hasIdleRefresh` and refresh timers.

## Known Hazards

### Limitations

- A tab running a build without Chat Trash keeps listing chats trashed elsewhere until it reloads. Edits and legacy
  deletes are refused and reread. A legacy delete replaces queued work, so readback restores the last saved chat and
  loses the unsaved message and metadata edits with its drafts. Boot replay of a legacy journaled delete also recovers
  the chat and clears its drafts. Decision: owner, 2026-11-22 (the user intended to delete the chat).
- A chat remembers its newest 100 groups (`MAX_CHAT_GROUP_IDS`). On `reason: "expired"` a live resend takes conflict
  recovery without a fresh identity. A recovered one enters durable quarantine for Retry or Discard. Resends skip page
  unload (`unloadPendingChatWork`). Decision: Durable Drafts Out of scope, D2 (f) and archive entry.
- A live resend of a lost chat create can recreate a chat another writer deleted; boot instead drafts it. Decision:
  Durable Drafts D2 (d), Out of scope, archive.
- A same-item or both-reordered `togglePresets` conflict takes the whole server list, so a local addition can vanish
  while its chat link lands. Decision: Durable Drafts D11, archive; F03 in
  `docs/reports/audits/codebase/server-client-stabilization-2026-10-26.md`.
- A quarantined resource stays in the mirror until a changed projection or Retry saves or Discard applies. It survives a
  reload, as a recovery draft at boot, only when the journal runs and its content is eligible and within budget. Other
  edits do not retry it. `resourceSync.svelte.ts` `retryRefused` and edits keep the saved base; a stale attempt can
  therefore discard the mirror draft with the normal 409 reload notice. Decision: Static Audit Fixes SA3, archive.
- A refused chat create stays quarantined in the mirror when readback finds it absent. Edit, Retry, recreation or
  Discard can release it. If the server never held the chat, Discard removes it from the list and asks for the
  character's chat list, because creates wait until a list read supplies the order revision. See `discardRefusedChat`
  and `removeRemoteChat`. The parent's server-side deletion clears the refusal. Decision: as above.
- [Isolated](#refusals-and-quarantine) requests are atomic only per request. Decision: `resourceSync.svelte.ts`
  `isolateBatches`.
- A preset's record and credential are separate requests: a refused credential leaves the entry keyless, and a deleted
  owner's entry stays until cleanup succeeds. Decision: a preset is saved before its key (`resourceSync.svelte.ts`
  credential writes).
- Keepalive has no prefix send and no records: an ineligible batch, or a record edit no cycle saved before a close,
  waits for normal saving or the journal's next boot. Decision: Durable Drafts D7, archive.
- Creates carry whole records. `loreBook` and `globalscript` lack item ids, so one edit saves the list. A one-byte text
  edit uploads the field whole. Oversized [feed patches](live-update-feed.md#publication-budget) force a reread. Measure
  against asset-scale slice 3c before changing. Decision: Audit Findings and Performance Leftovers, archive, Found
  Issues Clearance (owner, 2026-11-09) and transport-traffic audit (owner, 2026-12-09, text-splice patches, item ids and
  compressed uploads deferred).
- A page restored from the back-forward cache may leave chat work in flight indefinitely if its keepalive answer never
  arrives. `flushResources` waits at most 20 s for it. Requeuing in the tab would let the original arrive after newer
  work. (Bounded Resource Writes D8, 2026-11-24)
- The server refuses an incomplete request body. A transport or intermediary that holds a complete abandoned request can
  deliver it after a resend and newer writes are acknowledged. A late create or chat group can recreate deleted content
  or overwrite newer content, and a late permanent character delete can remove a re-added transcript. (Bounded Resource
  Writes D1, 2026-11-24)
- Each attempt is bounded, but work planned after a unit that never answers or exceeds every allowance, even at 8×,
  still waits behind it. Work planned before it can save. The indicator stays on while the unanswered work remains in
  doubt. (Bounded Resource Writes D5–D7, D10, 2026-11-24)
- A credential set whose first answer is lost after commit can advance the `llmSecrets` revision again with the same
  value when retried on a refreshed base. (Bounded Resource Writes D7, 2026-11-24)
- A lost record-delete answer adds no `inDoubt` entry for that delete. Its own warning is limited to the overdue portion
  of the attempt, starting 15 s after dispatch. (Bounded Resource Writes D10, 2026-11-24)
- A save's echo arriving before its acknowledgement can schedule a cycle 50 ms later (`noteRemoteChanges`). This can
  shorten the debounce while typing. The [measurement](../reports/measurements/client/projection-bindings-2026-10-04.md)
  at `2f658598` shows the debounce cadence. Decision: owner, 2026-11-10 (known-issues review): coalescing waits for a
  measurement that shows them.
- `prepareBootRequest` admits records, then chat collections, then item hashes within `MAX_BOOT_CLAIMS` (5,000) and
  `MAX_BOOT_BODY_BYTES`. Unclaimed data can download on every boot, including large modules. Decision: owner,
  2026-12-09, transport-traffic audit (claim priority deferred).

### Gotchas

- A quarantined chat a list shows deleted stays in the mirror, left out of reorders. A reorder queued before that list
  blocks the live update (`canApplyRemoteCollection`), conflicts on the order revision (never the permutation refusal),
  and settles with the notice and an order discard.
