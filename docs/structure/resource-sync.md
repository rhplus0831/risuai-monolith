# Resource Sync: Boot, Save Adapter, Conflicts, Transport

## Scope

- Owns the boot load and boot cache, the save adapter, conflicts and merges, credential writes, the tab side of the
  atomic plugin uninstall, and the resource transport.
- Not here: [the live-update client, feed locks, and the restore halt](live-updates.md),
  [the chat module](chat-store.md), [the journal and recovery](draft-recovery.md), [records and shapes](persistence.md),
  [the server](server-resources.md).
- A `Decision:` plan name resolves through [the archive](../archived-plan/README.md).

## Files

- `src/ts/storage/resourceSync.svelte.ts`: save and refresh adapter; `startResourceSync`, `runCycle`, `cycle`,
  `runRefresh`, `collectOperations`, `planBatches`, `recoverFromConflict`, `mergeConcurrentChange`, `inDoubt`, `saving`,
  `heldRecordRevision`, `flushResources`, `watchRecoverySave`, `captureCharacterTrash`, `trashCharacter`,
  `uninstallPluginWithStorage`, `takeBootEventFeedSeed`, `stopResourceSync`.
- `src/ts/storage/resourceClient.ts`: resource and backup transport; `readBoot`, `readKinds`, `readRefs`,
  `setResourceEpoch`, `getResourceEpoch`, `epochMismatch`, `applyBatchText`, `sendSecretRequest`,
  `changeCharacterTrash`, `uninstallPluginAtomic`, `requestAllowanceMs`, `ResourceRequestError`,
  `ResourceRequestDeadlineError`, `prepareUnloadAuth`, `sendBatchOnUnload`.
- `src/ts/storage/bootCache.ts`: boot cache and answer validation; `loadBootSnapshot`, `prepareBootRequest`,
  `expandBootAnswer`, `BootCacheStore`, `indexedDbBootCacheStore`, `scheduleBootCacheCommit`.
- `src/ts/storage/recordMerge.ts`: pure record merge policy; `mergeSectionFields`, `mergeCharacterFields`,
  `mergeItemCollection`, `mergeSelectedItems`, `SECTION_MERGE_GROUPS`, `CHARACTER_MERGE_GROUPS`,
  `COLLECTION_MERGE_POLICIES`.
- `src/ts/storage/readDeadline.ts`: caller-selected read bounds; `readWithDeadline`.
- `src/ts/storage/resourceFlushWait.ts`: caller-side save wait bound; `waitForResourceFlush`.
- `src/ts/bootstrap.ts`: boot ordering and handoff; `loadData`. The rest belongs to [app-shell](app-shell.md).
- `src/ts/storage/records.svelte.ts`: live record wrappers and cache stamps; `characterFieldStamp`, `itemFieldStamp`,
  `adoptCharacterValue`, `adoptItemValue`. Owned by [persistence](persistence.md).
- `src/ts/storage/chatStore.svelte.ts`: chat/order work and acknowledgement policy; `takeChatWork`, `ackChatWork`,
  `requeueChatWork`, `recoverChatConflicts`, `dropLockedEdits`, `applyRemoteCollection`, `unloadPendingChatWork`,
  `settleUnloadWork`, `assembleChats`, `orderChats`. Owned by [chat-store](chat-store.md).

## Flows

### Boot load

`loadData` in `src/ts/bootstrap.ts` seeds the server baselines for records, chats, inlays and plugin permissions before
installing the [boot snapshot](#boot-cache). A missing section, settings collection or `presets` record fails
installation. The server owns their defaults.

The `loadData` contract gives the startup order, including first-boot defaults before
[journal recovery](draft-recovery.md#boot-recovery) and saving before the browser-local import, feed and plugins. See
`watchRemoteRecords` for the remote adoption handoff under [Coupling](#coupling).

In `src/boot.ts`, `readBoot` and its fallback `readKinds` request chat summaries, orders and `BOOT_RESOURCE_KINDS`
(`shared/resources.ts`). Only `characterVersions` is excluded. Its snapshots load by id. `seedResources` also keeps the
boot revision listing and `cursor`. `startEventFeed` takes them once through `takeBootEventFeedSeed`, so the first
connect advertises the boot revisions instead of reading a full listing. That listing has no snapshot rows, so while any
snapshot is stored the first connect's digest misses and the feed reads the full listing once. `expandBootAnswer`
carries the cursor through a cache-assisted boot. The feed imports `resourceSync.svelte.ts`, never the reverse, to avoid
a circular import.

### Boot cache

- `bootCache.ts` `loadBootSnapshot` combines IndexedDB and `resourceClient.ts`'s `readBoot` for installation; its module
  header holds cache claims, validation, fallback and write fences.
- See `BOOT_CACHE_ELIGIBILITY` in `shared/resources.ts` for the server projection veto. Characters are cached whole: TTS
  bindings hold credential ids, never keys. Secrets embedded in other cached content can remain.
- The `@chatCollection` claim (`chatCollectionClaim`) requires matching `chatSummaryFormat`: bump shared
  `CHAT_SUMMARY_FORMAT` when the server summary projection changes.
- `prepareBootRequest` and `expandBootAnswer` use the same `isValidResourceId` predicate as the server's boot route.
- `seedResources` reuses the expanded answer's captured record texts as the mirrored baselines, joining item texts in
  server order. It keeps only revisions for external owners such as inlays and plugin permissions.
- `loadData` schedules `scheduleBootCacheCommit` after installation and router start. The cache outlives the tab. A new
  epoch needs no clear. Independently written servers behind one origin need distinct epochs.

### Dirty marking

- Local settings writes in `records.svelte.ts` mark the adapter immediately. Character own-field writes at any depth,
  selected or not, do too (`setCharacterWriteListener`); `chats`, `chatPage`, `reloadKeys` are outside the record.
  Membership changes go only through `characterStore`, and chat work wakes the adapter through its listener.
- The write-only kinds (`llmSecrets`, `secrets`) project readable siblings; credential values take the
  [separate queue](#credential-writes).

### Save cycle

- See `runCycle` and `cycle` for scheduling, dirty generations and baseline acknowledgement. The cycle applies ready
  feed patches before collecting records and `takeChatWork`. A batch answer updates the resource baseline and reaches
  the chat module through `ackChatWork`.
- Batches and credential writes share `requestAllowanceMs` in `resourceClient.ts`. See `cycle` and `batchAttempts` for
  how the adapter extends the allowance for the same record base, chat group id or reorder sequence. Credential attempts
  track their own queue id.
- `runRefresh` owns the independent queue that reads deferred chats and lists through `resourceClient.ts`, applies feed
  records, and refreshes idle summaries and chats through the chat module. See its contract for wakeups and backoff. The
  write cycle can still wait for conflict readback or a credential revision reread.

### Read deadlines

- See `deadlineRead` for the adapter's bound across `readRefs` continuations and the adoption fence on owner
  replacement. Record and chat conflict readbacks start at 20 s. Each consecutive readback timeout doubles the next
  allowance up to 160 s. A successful save cycle resets it. Independent refresh reads keep their 20 s bound.
  `watchForRestore` has its own 5 s bound. `authFetch` checks for abort before dispatch.
- Reads outside the adapter pick their own bound with `readWithDeadline` in `readDeadline.ts`, for example 120 s per
  boot read after the shared sign-in check finishes (including any password prompt), the
  [browser-local import](persistence.md#browser-local-import)'s verification reads and the
  [plugin-permission refresh](plugin-sandbox.md#permission-list). Chat loads have [their own](chat-store.md#limitations)
  bound. Some callers that need a save first, such as the browser-local import, bound their wait with
  `waitForResourceFlush` while the shared save continues.

### Serialization

- `characterProjection`, `cachedItemProjection`, and `projectCollection` use the
  [record wrapper stamps](persistence.md#record-wrappers). Serialization must succeed before the wrapper commits cache
  taint. The wrapper detaches record state assigned to its local `reloadKeys` field. `canonicalCharacter` repairs a
  character projection before saving.
- `savedProjection` and `shareSavedText` let field caches and the journal reuse equal saved strings.

### Batch composition

- `planBatches` sends records, whole `takeChatWork` groups, then reorders through `POST /api/resources/batch`. Each
  request is one server transaction. See `splitBatches` for packing and `MAX_BATCH_BYTES` for the hard limit. A new
  character travels with or before its chats. `rebaseChatOrders` uses earlier batches' membership acknowledgements
  before later reorders dispatch.
- `batchBody` gives the opt-in [traffic meter](diagnostics.md#browser) the record boundary in the serialized request so
  it counts record and chat work separately.
- See `collectOperations` for the `chaId` membership diff and [chat reconciliation](chat-store.md#character-lifecycle)
  when a character is removed and re-added. The server refuses duplicate resource targets and chat changes beside their
  parent's delete.
- Above 5,000 unsent chat ops, the chat module holds a resend prefix under the batch id and a suffix under a fresh id;
  neither sends that cycle. `takeChatWork` withholds the prefix until
  [split confirmation](draft-recovery.md#split-confirmation); the suffix follows its acknowledgement.
- A same-id character recreation queues no chat deletes. Replacement chats save first and `listRefresh` returns the
  chats the server retained. Only a legacy journaled chat delete takes the delete-before-recreate path in
  `takeChatWork`. A `useTrash` refusal drops the queued recreate and restores the kept chat through
  [conflict readback](#chat-and-order-conflicts).
- An acknowledged order naming unknown chats keeps its old revision and queues `listRefresh`. The read enters
  `applyRemoteCollection` with `keepPendingOrder`, even during generation; `holdOrders` holds a queued reorder until it
  can use the new revision with new chats after its own. A missing kept chat with a held revision instead discards and
  reports the reorder with the notice.
- A chat result with `stale: true` keeps its base and queues idle rebase: the idle read takes the server copy without
  discard/notice, while a busy chat keeps the mark.

### Record patches

- See `updateOperation` and `recordPatchText` for patch admission, including the size comparison with a whole-record
  write. Shared forms, validation and application live in `shared/recordPatch.ts`. The server refuses `llmSecrets`
  patches even to readable sibling fields.
- See `applyRemotePatch` for feed patch admission. A `pluginStorage` entry patch can splice held text only on a clean
  mirror (`applyPluginStorageEntryPatch`, `patchRawPluginStorage`). Character field patches can apply raw through
  `applyCharacterPatch`. `patchedRecord` reconstructs detached records for the whole-record path.

### Lost answers

- After dispatch, a deadline, network failure, 5xx, or unreadable success body can leave the write in doubt. A failure
  marked `notSent` creates no new doubt and preserves doubt from earlier attempts. The adapter still clears conservative
  journal dispatch marks for work it knows was unsent.
- `requeueChatWork({ lost: true })` replays exactly the sent chat group, alone with `retry`, before newer work. Newer
  work, even an empty newer sequence, uses another id, so the replay's answer cannot settle it. Failed pagehide requests
  take the same path through `settleUnloadWork`.
- A definitely unapplied group merged in front of newer work keeps that group's id. A rolled-back unanswered resend
  remains a resend; a named 409 clears doubt. Expired live groups discard with the notice and no fresh identity; expired
  recovered groups quarantine for explicit Retry/Discard.
- A lost chat create replays and is recognized by an exact conflict-read match unless expired. Collection membership
  acknowledges nothing. Reorders wait behind in-doubt creates/deletes for the acknowledgement's order revision or
  `listRefresh`, also after a confirmed-absent delete; failed refresh keeps the hold.
- `noteInDoubt`, `resendInDoubt` and `adoptInDoubt` bridge a lost write to feed and job adoption. See the contract on
  `inDoubt` for the replay order and readback that can advance the saved base while keeping the local mirror.
- A record delete is collected again while the record is persisted, locally absent and eligible. A same-id re-add stops
  that retry.

### Refusals and quarantine

- The adapter routes an indexed `chats[i]` 400 to `quarantineChat` and requeues the rest. An indexed `ops[i]` refusal
  quarantines the record after the response. The client size check runs before dependent chat work is taken.
- See `quarantineRecord` and `cycle` for automatic retry suppression and alerts. After an unindexed 400/413 on a batch
  with several units, `planBatches` puts each sendable unit in its own request. The next quarantine from a 400/413
  answer ends isolation. A pre-dispatch size quarantine or a refusal no individual unit reproduces leaves it active.
- A quarantined character create is excluded from `creating`: its chats wait and membership stays unacknowledged, while
  other work saves. `quarantineRecord` clears that record's `inDoubt` entry. Quarantine alone schedules no idle cycle.
- A refused order keeps its intent until sendable ids change or Retry. While `isOrderQuarantined` holds it, it is
  outside flush obligations, in `refused`, and still protects page close.
- Chat refusal retention and release: `quarantineChat`, `releaseChatRefusal`, and `retryRefusedChat` in
  `chatStore.svelte.ts`.
- A chat group above the batch cap is quarantined before dispatch. Each edit or Retry that still exceeds the cap shows
  the quarantine notice again; unchanged quarantined work is not retried automatically.
- See the contracts on `refusedItems`, `retryRefused` and `discardRefused` for the refusal inventory, admission and read
  fences.

### Conflicts

- A 409 enters `recoverFromConflict`. The server copy can come from a fitting feed patch, exact-revision job hydration
  or a `readRefs` readback. See `recoverFromConflict` for lost-reply recognition, merge and the reload notice. Whole
  acceptance [drafts](draft-recovery.md#conflict-capture) eligible local intent and returns to home if it removes the
  selected character.
- Conflict read-back is a write dependency under `deadlineRead`; queued `hydrate` lists run in the independent refresh
  queue. Acceptance is immediate even during generation: the job refreshes records at barriers and server locks guard
  messages. Only `hydrate` list reads wait on this tab's `isCharacterStreamedHere`.
- An adopted create queues `listRefresh` with `keepPendingOrder`, allowing chat work in one flush. A same-id create lost
  to another writer calls `forgetCharacter` with `capture`, reporting the loss on the character only, then reads the
  server list through `hydrate`.

### Record merge

- `mergeConcurrentChange` uses `recordMerge.ts`'s three-way field/tuple/item policy. `adoptMergedBase` notifies
  `onRemoteRecordApplied` when the merge adopts a remote value. See its contract for the rebase and echo rule.
- Modules and the folder collections (`moduleFolders`, `personaFolders`, `presetFolders`, `modelPresetFolders`,
  `pluginFolders`) use item ids. A fresh addition merges with independent remote changes. Each folder is one conflict
  unit, including its name and all membership. Concurrent moves of one item into separate folders can retain both
  memberships. `folderOfItem` in `shared/itemFolders.ts` resolves this by folder order. Differing edits to the same
  folder take [whole-record acceptance](#conflicts).
- See `mergePluginStorage` and `mergePluginNamespace` for reserved dictionary and whole-key merge rules.
  `onPluginStorageDiscarded` hears replaced keys after acceptance settles the record.
- `statics` counts are best effort: server counts plus local increments (`benignChanges`). Write-only sibling rules live
  on `adoptSecretSiblings`, shared by save conflicts, credential replies and live updates: `llmSecrets` siblings are one
  body, `secrets` merges three sibling-only projections by top-level field. Masked status always comes from the server,
  on the conflict shortcuts too.
- `customModels` and `modules` normalizers do not guarantee `itemIds`: merge admission checks all inputs.

### Chat and order conflicts

- A chat conflict can read the whole chat through `readRefs` in the write cycle. `recoverChatConflicts` handles
  [per-group recovery](chat-store.md#by-id-ops) and the [restore floor](chat-checkpoints.md#restore-floor). An order
  conflict queues a summary-list read in the refresh queue.
- `useTrash` and `chatTrashed` take the standard conflict path through readback, recovery of eligible work, and a reload
  notice. They skip missing-anchor repair and the shortcut for a create whose answer was lost. A `useTrash` refusal also
  reads the character's list again, which returns the chat the server kept to its server position. User trash actions
  use the [direct client](chat-checkpoints.md#chat-trash).
- A conflicted reorder keeps its sent vector until the `hydrate` list read. A failed or deferred read settles nothing.
  See [By-id ops](chat-store.md#by-id-ops) for how a matching older attempt preserves a newer reorder and when that read
  also holds membership writes. Discard reports use `chats/<chaId>` with the reload notice.
- See `readCharacter` for list adoption fences; only a `hydrate` reads the character record beside its list. A list
  reports work of missing chats as `chats/<chaId>/<chatId>`; idle ones go silently. If the parent disappeared, `hydrate`
  checks its held revision and `chatOwnerToken` before removal. `hydrateCharacters` leaves an absent local character's
  `listRefresh` waiting for re-add or confirmed deletion.
- A chat streamed into by this tab defers reload until its locks release (`isChatDeferred`); the deferred reload follows
  chat-store's discard rules. It reads a held tail window as a window
  ([summaries and refresh](chat-store.md#summaries-and-refresh)).

### Generating refusals

- `recoverConflictedWork` handles `reason: "generating"` before unrelated conflict reads. Its contract gives the
  named-message discard and `JOB_RETRY_MS` retry rules shared with `recoverChatConflicts` and `dropLockedEdits`.
  `chatGenerating` shows once per episode. The server's message ids also cover edits sent before the
  [feed lock](live-updates.md#feed-locks) arrives or while an observer has no local job lock.

### Record hydration

Server job records enter the adapter's `applyHydration`; read its comment for admission and deferred adoption. A record
of a kind `setRemoteResourceOwner` routes goes to that owner's `apply` instead. Chats enter the chat module's
[`hydrateChat`](chat-store.md#job-hydration); job patches use `applyPatchHydration` / `hydrateChatPatch`.

### Chat Trash sync

- `eventFeed.ts` and `resourceSync.svelte.ts` pass through the
  [feed's trash mark](live-update-feed.md#feed-chat-entries), including from the full revision listing on reconnect.
  Cursor replay carries the mark only while the server retains the entry's payload
  ([feed chat entries](live-update-feed.md#feed-chat-entries)); otherwise the
  [chat store](chat-store.md#summaries-and-refresh) handles readback.

### Character trash

- Trash, restore and permanent delete are not record writes. `trashCharacter`, `restoreCharacter` and
  `deleteCharacterForever` send one `POST /api/character-trash/{trash,restore,delete}` through `resourceClient.ts`'s
  `changeCharacterTrash` with the captured epoch and character revision. The server stamps `trashTime` and expires the
  trash; the client never prunes by its own clock. Callers: `removeChar` and `restoreChar` in `src/ts/characters.ts`.
- `captureCharacterTrash` flushes, reads the character back and freezes its epoch, revision and `trashTime`. A permanent
  delete captures before its confirmation dialogs. `assertCharacterTrashCapture` rechecks the capture before dispatch,
  including unadopted feed or job revisions and unsaved local edits.
- The request is one attempt under `requestAllowanceMs`, never retried. While it runs, `characterTrashWrite` holds
  `runCycle`, `flushResources`, pagehide chat sends, and feed or job adoption of that character; edits stay queued. A
  failed or lost answer reads the character back (`refreshCharacterTrash`); a failed read stays in
  `characterTrashReadbacks` for the refresh queue.
- A 200 goes through `adoptCharacterTrashRecord`: it adopts the server's `trashTime`, merges later local edits or keeps
  conflicting work as recovery drafts, and repairs the order ([order repair](persistence.md#character-order-repair)). A
  409 `generating` shows `characterGenerating`; other refusals show the changed notice. The
  [server side](server-resources.md#character-trash-store-side) owns the refusals and the purge.
- `canonicalCharacter` resets a local `trashTime` to the held server value before saving, so a record write never
  changes trash state. A batch delete of a trashed character conflicts with `reason: "useCharacterTrash"`;
  `recoverConflictedWork` reads it back with the reload notice. A created character that carries a valid `trashTime`,
  such as an import, is read back after its batch for the server-stamped fields.

### Character versions

- `mergeCharacterVersions`, `activateCharacterVersion` and `deleteCharacterVersion`
  (`src/ts/storage/characterVersions.svelte.ts`) send one `POST /api/character-versions/{merge,activate,delete}` through
  `submitCharacterVersionChange` and `resourceClient.ts`'s `changeCharacterVersions`. Each named character is captured
  as a trash request captures it (`captureCharacterTrash`), so the request carries stored revisions with no unsaved edit
  behind them; a merge names its target and its source.
- The request is one attempt and shares the trash request's fence (`characterTrashWrite`, here for every named
  character): saves, feed and job adoption of those characters, and pagehide chat sends wait. The captures are rechecked
  right before dispatch.
- A 200 or a route refusal (409 with its `error`) resolves; a changed capture, an unsent request, and a lost or
  unreadable answer reject. After a 200 the changed character is read back and adopted (`adoptCharacterTrashRecord`)
  before the call resolves, since the feed announces its new revision without a body; any other outcome reads every
  named character back. The chats' pins arrive as chat updates. The
  [server side](server-resources.md#character-version-store-side) owns the refusals.

### Plugin uninstall

- `uninstallPluginWithStorage`, called from `PluginSettings.svelte` ([plugin uninstall](plugin-sandbox.md#uninstall)),
  removes one plugin and optionally its owned storage. It flushes, waits out the save cycle, then sends one
  `POST /api/plugins/uninstall` through `uninstallPluginAtomic` on the held `plugins` revision. The
  [route](self-host-server.md#routes) and [store](server-resources.md#plugin-uninstall-store-side) change both records
  in one transaction.
- Before the request and again in `beforeDispatch`, it refuses while `plugins` or `pluginStorage` is unsaved, sending,
  in doubt, quarantined or behind a newer feed notice or deferred hydration, and when the name no longer matches exactly
  one entry (`expectedRow`). With no held `plugins` record it returns `false` unsent; the caller then removes the entry
  through an ordinary save.
- While the request runs, `pluginUninstallWrite` holds `runCycle`, `flushResources`, pagehide chat sends, and feed or
  job adoption of both records; edits stay queued. The compact acknowledgement keeps matching unchanged records, applies
  bounded removal summaries only to the exact base revision, and otherwise reads the canonical resource under the hold.
  Local edits made meanwhile merge through `mergeConcurrentChange` or become conflict drafts, then held hydrations
  replay.
- `uninstallPluginAtomic` bounds its single attempt with `requestAllowanceMs` and throws `ResourceRequestDeadlineError`
  with `notSent` if it expires.
- A 409 or failed request reaches the caller; nothing is adopted, and an uncertain failure (neither epoch mismatch, 409,
  nor `notSent`) queues readback of `plugins` and `pluginStorage` in `remoteRecords` (`readback: true`) for the refresh
  that follows.

### Credential writes

- After resource batches, `sendSecretOps` sends the captured `llmSecrets.svelte.ts` queue through `resourceClient.ts`'s
  credential transport: `/api/llm-secrets/*` or `/api/secrets/*` by each op's kind, on that record's revision. A refused
  `secrets` write is reported as `secrets/main`, which `auxFetch` refuses on. See `cycle` and `sendSecretOps` for owner
  ordering, cleanup and retry on the held revision. Every attempt uses the [save deadline](#save-cycle). A late original
  on a stale base conflicts at the server, while retry on a fresh base allows the last writer to the credential path to
  win.
- `auxFetch` calls `awaitSecretWrites` before using a stored key. See its contract for the conditions that reject the
  barrier. The save loop can retry a queued op after the auxiliary call has failed.

### flushResources

- See the `flushResources` contract for captured obligations, the ten-attempt budget, write-dependency waits,
  `{ discarded, refused }`, and failure admission. A caller using `waitForResourceFlush` can stop waiting while the
  shared save continues. See [remote send](network-jobs.md#remote-send).
- Reroll reply restoration waits on this retry budget before refreshing its chat (`syncRerolledChat`).
- `generatingNoticeCount` lets callers avoid repeating a generation refusal notice.
- Send admission, `startMemoryTask` and `requestStoredTranslation` check the target chat and order in the refusal
  result. `readChatsDetached` also checks character keys. Backup export reports refused changes.
- [Recovery Apply](draft-recovery.md#apply) takes separate proof from `watchRecoverySave` for a record or an order. A
  later edit can settle the flush without saving the draft's value. A locally equal order can still need readback when
  chat membership writes were pending and the batch supplies no matching order.

### Unload

- See `startResourceSync` for visibility handling, close warnings and the shared keepalive budget. `prepareUnloadAuth`
  in `resourceClient.ts` keeps a signed token ready while unsaved work exists.
- `holdUnloadWarning` protects work only this page can finish, including a [removal reroll](chat-pipeline.md#reroll)'s
  removed replies.
- `pagehide` passes `unloadPendingChatWork` to `sendBatchOnUnload`. Only a dispatched request reaches `trackUnloadWork`,
  and answers return through `settleUnloadWork`. See those contracts for eligible groups and late answers. Keepalive is
  best effort and has no request deadline. See [Limitations](#limitations) for restored pages.

### Transport

- `src/ts/storage/resourceClient.ts` owns loaded-epoch checks, `readRefs` continuation and pre-signed unload transport.
  Mutations carry the loaded epoch; a read of another epoch reaches the adapter's restore halt through the registered
  listener. Normal requests pass through `authFetch` (`serverAuth.ts`).
- See `resourceClient.ts`'s `sendWriteJson` for the full-request deadline and `send` for dispatch tracking after auth,
  signing and mutation admission. `ResourceRequestDeadlineError` has status 0 and preserves the `notSent` flag.
- `importBackup` reports an unreadable success body as a dispatched status-0 `ResourceRequestError`.
  `isGatewayFailureStatus` names the proxy statuses that leave a request uncertain. See
  [restore flows](backup-sync-hub.md#flows) for how `restoreErrorText` reports them.
- Requests wait for the shared sign-in check; its deadlines are in [persistence access](persistence.md#access).
- The data health client also reports an epoch mismatch through `epochMismatch`
  ([settings records](persistence.md#settings-records)).
- See the `readRefs` contract for completeness, result order and the shared epoch across continuation rounds. A
  character's record and its collection entries share one round. See
  [the server read budget](server-resources.md#read-budget).

## State

- `persisted` is the tab's held revision and saved JSON for each mirrored record. The live wrappers hold the editable
  values. `dirty`, `discarded`, `quarantinedRecords` and `inDoubt` track local intent and outcomes in plain maps.
  `saving`, `unconfirmedSave`, `unloadWarning` and `refusalVersion` are reactive. `unloadWarning.active` keeps the
  [headless host](build-test-platforms.md#headless-host-startup) busy across debounce, retry and held refusals.
- See `unconfirmedSave` and `refreshUnconfirmed` for the dispatch timer and doubt carried across cycles. The warning
  takes account of record, chat, order and credential work. An empty cycle or unrelated success leaves it on while doubt
  remains.
- `SavePopupIcon.svelte` shows the warning regardless of `showSavingIcon`. Its tooltip is available by pointer or
  keyboard focus and asks the user to keep the tab open while saving retries (`resourceSaveUnconfirmed`). The
  [page-close warning](#unload) follows unsaved or refused work and explicit holds.
- The [draft journal](draft-recovery.md#journal-writes) shares one serialized queue for record and chat/order deltas.
  `Pending.groupId` is independent of the resend id. See [split confirmation](draft-recovery.md#split-confirmation).
- The browser harness uses `resourceSyncIdle` to wait for write and refresh activity to settle.

## Coupling

- The chain is the records and the chat module → `resourceSync.svelte.ts` → `resourceClient.ts` → `authFetch`
  (`serverAuth.ts`) → `/api/resources`.
- `bootstrap.ts` registers `watchRemoteRecords` on `onRemoteRecordApplied`; it clears the inlay missing marks
  (`clearMissingInlayCache`), queues [character order repair](persistence.md#character-order-repair) and reapplies
  remote UI settings.
- File export, Storage's Take snapshot action and the data health repair (`StorageHealth.svelte`) call `flushResources`
  before their server request. Snapshot restore replaces the live epoch. See [backup and sync](backup-sync-hub.md) and
  [restore halt](live-updates.md#restore-halt).
- `setRemoteResourceOwner` routes inlays, plugin permissions and character version snapshots out of the mirror. See
  `refreshPluginPermissions` for its revision guard, `getMeta` in `src/ts/process/files/inlays.ts` for cache
  invalidation and read retry, and `noteRemoteCharacterVersion` in `src/ts/storage/characterVersions.svelte.ts`.
- `setResourceEpoch` starts and `epochMismatch` stops the persistence of the tab's transform results; see
  [transform caches](cbs-rendering/transforms.md#caches).

## Invariants

- Apply a server copy through `applyRaw`, `patchRawItems`, `applyRawCharacter` or `patchRawCharacter` without marking a
  local edit. Advance the saved baseline with the adoption so key-order differences do not cause an echo write.
  `applyCollectionPatch` reuses unedited modules and presets only for a clean, cacheable list without an order change.
  Reorders install fresh data so retained wrappers follow the same paths as a whole read.
- Every mutation carries the loaded epoch; after a restore every write is refused until the page reloads.
- `pluginStorage` serializes straight from the proxy: `$state.snapshot` drops an own `__proto__` key.
- A remote `plugins` list applied through `applyToMirror` or `acceptRemote` calls `notePluginArgumentListChange`, so
  `transformClient.ts` drops a transform batch started under the old arguments
  ([plugin invariants](plugin-sandbox.md#invariants)).

## Recipes

- Adding a setting or resource → [persistence](persistence.md#recipes).

## Tests

- Focused: `pnpm --silent test:agent src/ts/storage/tests/resourceSync*.test.ts`. `slow`: a long-chat case in
  `src/ts/storage/tests/resourceSyncHydration.test.ts`. Browser coverage lives in `e2e/multiClient.spec.ts`,
  `e2e/multiClientGeneration.spec.ts` and `e2e/lazyChats.spec.ts`. See [live updates](live-updates.md#tests) for feed
  checks.
- `resourceSyncChats.test.ts` covers batching and flush admission. `resourceSyncChats.conflicts.test.ts` and
  `resourceSyncChats.retries.test.ts` cover conflict isolation and lost-answer replay. `resourceSyncHydration.test.ts`
  covers record and chat patch adoption and readback. `resourceSyncHydration.generation.test.ts` covers streamed
  replies, locks and generating refusals. `resourceSync.test.ts` covers [character trash](#character-trash).
  `resourceSyncAuxiliarySecrets.test.ts` covers the `secrets` credential queue and its conflicts.
- `src/lib/Setting/Pages/PluginSettings.uninstall.test.ts` drives the real adapter over `storeBackedServer.ts` with a
  stubbed `/api/plugins/uninstall` answer: a 409 keeps the local list, a retry adopts the server's. Not tested: the
  `pluginUninstallWrite` hold of feed and job adoption and the merge of an edit made during the request.
- Boot-cache suites: see [app-shell](app-shell.md#tests).
- Transport and pure merge:
  `pnpm --silent test:agent src/ts/storage/tests/resourceClient.test.ts src/ts/storage/tests/recordMerge.test.ts`.
- Auth and save warning coverage: `src/ts/storage/tests/serverAuth.test.ts` and `src/lib/Others/SavePopupIcon.test.ts`.
- `src/ts/storage/tests/resourceSyncScheduling.test.ts` controls `hasIdleRefresh` and the refresh timers.
- `src/ts/storage/tests/fakeResourceServer.ts`: an in-memory `authFetch` fake of the resource and
  `/api/character-trash/*` routes with batch, lost-answer, failure, and ordering hooks;
  `src/ts/storage/tests/serverKinds.ts` and `materialize(fake)` keep its record set aligned with the server.
- `src/ts/storage/tests/storeBackedServer.ts`: an `authFetch` stand-in over the real store (SQLite in memory);
  `streamingForChat` selects whole-read lock lists, with no locks by default to model an older server.
- For summary boot, see `src/ts/storage/tests/resourceSyncLazyChats.test.ts`,
  `src/ts/storage/tests/resourceSyncAbsentSingleton.test.ts` and the summary-mode fixture in
  `src/ts/storage/tests/resourceSyncFeedPatches.test.ts`. For loaded chats, `mutationStoresHarness.ts` and other
  fixtures use `StoreBackedServer.readAllWithChats` to request `chats=1` from the test server.
- `util/playwright/measureHeap.mjs` checks for retained duplicate large record texts.

## Known Hazards

### Limitations

- A tab running a build without Chat Trash keeps listing chats trashed elsewhere until it reloads. Edits and legacy
  deletes are refused and reread. A legacy delete replaces queued work, so readback restores the last saved chat and
  loses the unsaved message and metadata edits with its drafts. Boot replay of a legacy journaled delete also recovers
  the chat and clears its drafts. Decision: owner, 2026-11-22 (the user intended to delete the chat).
- A lost group is recognized only within its chat's newest 100 groups: a live resend past them answers
  `reason: "expired"` and takes conflict recovery, a recovered one durable refusal quarantine. A resend skips page
  unload (`unloadPendingChatWork`). Decision: Durable Drafts Out of scope, D2 (f), archive; the recovered case is
  Durable Drafts' archive entry.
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
  Discard can release it. Its parent's server-side deletion clears it. Decision: as above.
- [Isolated](#refusals-and-quarantine) requests are atomic only per request. Decision: `resourceSync.svelte.ts`
  `isolateBatches`.
- A preset's record and credential are separate requests: a refused credential leaves the entry keyless, and a deleted
  owner's entry stays until cleanup succeeds. Decision: a preset is saved before its key (`resourceSync.svelte.ts`
  credential writes).
- Keepalive has no prefix send and no records: an ineligible batch, or a record edit no cycle saved before a close,
  waits for normal saving or the journal's next boot. Decision: Durable Drafts D7, archive.
- Some saves still travel whole: `loreBook` and `globalscript` are collections without item ids, so an edit of one entry
  saves the whole list, and a create carries its whole record. Measure before changing (the asset-scale slice 3c numbers
  are the baseline). A one-byte edit of a large text field uploads the field whole, and other tabs read the record
  again. Decision: Audit Findings and Performance Leftovers, archive; Found Issues Clearance (owner, 2026-11-09);
  transport-traffic audit (owner, 2026-12-09: text-splice patches, item ids and compressed uploads deferred).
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
- A boot request claims at most `MAX_BOOT_CLAIMS` (5,000) cached records, hashes and chat collections (`bootCache.ts`);
  in a larger library the rest, a large module among them, download whole on every boot. Decision: owner, 2026-12-09,
  transport-traffic audit (claim priority deferred).

### Gotchas

- A quarantined chat a list shows deleted stays in the mirror, left out of reorders. A reorder queued before that list
  blocks the live update (`canApplyRemoteCollection`), conflicts on the order revision (never the permutation refusal),
  and settles with the notice and an order discard.
