# Chat Pipeline: Send → Prompt → Request → Reply

## Scope

This guide covers tab sends and retries, composer hooks, drafts, slash commands, search, inlays, shared lore, context
reports and prompt editing.

- [Server generation](server-generation.md#prompt-job-execution) covers assembly, trimming, scripts and replies. See
  also [requests](llm-requests.md), [tokenizers](tokenizers.md) and [memory](memory.md).
- See [CBS rendering](cbs-rendering/README.md), [regex and Lua](scripts-triggers.md), [TTS and images](media-aux.md),
  [MCP PDFs](mcp.md) and [OOC](ooc-session.md).
- Message search spans the [panel](ui-theming.md) and [endpoint](server-resources.md#message-search-route).

## Files

### Send client and registries

- `src/ts/process/index.svelte.ts` exposes `sendChat`, `previewChat` and `previewChatReport`.
  `src/ts/process/serverGeneration.ts` maps `ServerSendArg` to a job and its outcome to `ServerSendResult`
  (`sendChatOnServer`).
- `src/ts/process/serverCommands.ts` owns `runServerJob`, `followJobToEnd` and `refreshChatAfterPush`. Remote sends
  share `prepareServerJob` and `readRecoveringChat`.
- `src/ts/network/generationJobs.ts` provides `createGenerationJob`, `stopChatGeneration` and `followGenerationJob`. See
  [network jobs](network-jobs.md).
- `src/ts/process/localSends.ts` owns `localSends`, `beginLocalSend`, `isLocalSend` and `anyLocalSend`.
  `src/ts/process/chatStatus.svelte.ts` combines [status sources](#state) by `chatStatusKey`.
- `src/ts/process/jobStages.ts` tracks stage and retries (`setJobStage`, `setJobRetry`, `dropJobStage`, `chatStageOf`).
  `src/ts/process/sendAborts.svelte.ts` provides per-chat Stop controllers (`createSendAborts`).
- `src/ts/process/loreBudgetStop.ts` owns the stop policy (`wantsLoreBudgetStop`) and dialog queue
  (`askLoreBudgetStop`). `src/ts/process/jobLoreStop.ts` reads the terminal.

### Prompt and templates

- `shared/openai.ts` defines prompt and media types (`OpenAIChat`, `MultiModal`).
- `src/ts/process/prompt.ts` owns `tokenizePreset` and SillyTavern import (`promptConvertion`).
  `convertSillyTavernPrompts` in `src/ts/process/sillyTavern.ts` selects chat-completion order for
  [Playground](media-aux.md#playground) and the [preset list](settings-i18n.md#preset-lists).
- `shared/prompt/chatTemplateMetadata.ts` keeps `chatTemplates` and `templateEffect` independent of Jinja. See
  `renderChatTemplate` in `shared/prompt/chatTemplate.ts` for role folding and system blocks. `applyChatTemplate` in
  `src/ts/process/templates/chatTemplate.ts` loads Jinja on first render.
- The tab re-exports `prebuiltPresets` from `shared/presetTemplates.ts` and `templateCheck` from
  `shared/prompt/templateCheck.ts` through `src/ts/process/templates/{templates,templateCheck}.ts`.
- `src/ts/process/stringlize.ts` trims WebLLM output at system and speaker markers (`unstringlizeChat`).

### Lore

- `shared/lore/activation.ts`: shared activation (`activateLore`, `LoreHost`, `LoreBudget`, `searchMatch`). See
  `LoreActivation` for the `stopOverBudget` result and [Lore matching](#lore-matching) for the host boundary.
- `shared/lore/overrides.ts`: chat overrides of the owner's lore (`mergeOwnerLore`, `offOverrideIds`,
  `orphanedOverrideEntries`).
- `src/ts/process/loreOverrides.ts`: the local refusal and the alert both refusals share (`refuseOrphanedOverrides`,
  `chatLoreOverrideRefusalText`).
- `server/src/prompt/lorePlacement.ts`: lore cache placement (`loreCachePlacement`, `splitLore`, `composeLoreSnapshot`)
  and the process-local snapshot store (`createLoreSnapshotStore`).
- `server/src/prompt/dynamicSection.ts`: the `dynamic` card's lore and Structured Memory as a base plus one patch per
  request, and the store of the last one sent. `dynamicPlacement.ts` beside it plans
  [each send's section](structured-memory/read.md#dynamic-section-placement).
- `server/src/prompt/loreDynamicItems.ts`: entries moved off the card (`planLoreDynamicUpdate`), by list and unshared
  id. Carried versions (off, superseded, removed) count once in the lore budget; non-`cacheable` or edited off ones are
  removed. Placement off, moved entries/injectors, or gone entries/sources (`@@inject_lore`, `{{position::}}`,
  `{{lorebook}}`) rebuild.
- `src/ts/process/lorebook.svelte.ts` hosts DevTool and slash-command activation (`loadLoreBookV3Prompt`) and
  [editor actions](lorebook-editor.md#files) (`importLoreBook`, `exportLoreBook`, `addLorebook`).

### Context report

- `shared/contextReport.ts`: generation context accounting (`ContextReport`, `parseContextReport`, `historyDigest`),
  including `memory.placement` and `lore.cache` diagnostics shown in `AlertComp.svelte`.
- `shared/eligibleHistory.ts`: stored-history selection (`eligibleHistory`, `continueTurn`).

### Composer and drafts

- `src/ts/process/sendDraft.ts` owns failed sends (`SendDraft`, `createSendDrafts`, `idsFor`, `takeUnplaced`). Sending,
  retry lookup and journal recovery share `composerSendText`.
- `src/ts/process/composerDrafts.svelte.ts` manages per-chat `ComposerDraft` values and `textRevision`. See
  `createComposer`, `beginSend`, `settleSend`, `placeSend` and `restore` for timing and guarded restore. The
  [journal](draft-recovery.md#composer-api) owns persisted rows.
- `src/ts/process/inputTranslation.svelte.ts` owns `createInputTranslation` and keyboard handling. See
  [input translation](translation.md#input-translation) for reverse drafts and [Send](#send) for submission. The pair
  survives chat switches and remounts on the same page. Text file tags follow translated text.
- `handleComposerKeydown` skips IME composition in all three boxes. See `sendsOnEnter` for each `SendKeyMode` (`enter`,
  `ctrlEnter`, `shiftEnter`, `buttonOnly`) and [composer controls](chat-screen.md#composer-controls) for device
  selection ([settings rows](settings-i18n.md#pages)).

### Reroll modules

- `src/ts/process/rerollCandidates.ts`: candidate navigation (`switchCandidate`, `rerollCarrier`,
  `neighborCandidateId`).
- `src/ts/process/rerollHistory.ts`: screen reroll history and failed-reroll restoration (`createRerollHistory`,
  `restoreRerolledReplies`).
- `shared/rerollCandidates.ts`: turn boundary (`rerollTurnStart`), bounded candidate copy (`candidateOf`, retaining a
  compact `ContextReport` for per-candidate diagnostics), and the per-key merge (`restoredScriptstate`).

### Slash commands and search

- `src/ts/process/command.ts` dispatches typed commands (`processCommand`). See `processMultiCommand` for segments, chat
  loading and text fallback. `server/src/prompt/commands.ts` handles [stored triggers](scripts-triggers.md#flows). Both
  use `isRetiredMultisend` and English `/?` help from `shared/slashCommands.ts`. The retirement notice needs no chat
  load. `/trigger` returns `undefined` at line end and pipes an empty string otherwise.
- `src/ts/process/files/multisend.ts`: attachment conversion (`postChatFile`) and PO translation (`sendPofile`). See
  [Attachment and autopilot sends](#attachment-and-autopilot-sends).
- `src/ts/process/infunctions.ts` binds the shared CBS calculator (`calcString`) to tab variables.
- `shared/messageSearch.ts`: message-search wire contract (`MESSAGE_SEARCH_PATH`, `MessageSearchQuery`,
  `MessageSearchPage`). See [server search scope](server-resources.md#message-search-route).
- `src/ts/messageSearch.svelte.ts`: search requests, panel state, and message jumps (`searchMessages`,
  `messageSearchPanel`, `requestMessageJump`, `claimMessageJump`). `src/lib/ChatScreens/messageJump.ts` owns the
  transcript jump (`runMessageJump`). See [message jumps](chat-screen.md#message-jumps) for the screen hand-off.

### Input hooks

- `src/ts/process/inputHooks.ts` runs a pinned, buffered request (`runInputHook`) using
  [captured history](translation.md#translator-pipeline-and-slots). See [Gotchas](#gotchas) for windowed chats.
- `src/ts/process/inputHookRuns.svelte.ts` tracks one Draft or BTW run per chat (`createInputHookRuns`). `sendAborts`
  owns Stop. `shared/inputHooks.ts` defines limits and request rows (`inputHookMessages`).
- `ChatDraftHookPanel.svelte` stores `draftHookId`. `src/lib/ChatScreens/DefaultChatScreen.svelte` resolves it against
  `settings.inputHooks` for both [sends](#send). Only Draft hooks can set `translation`. See [State](#state) for
  `runDraftHook` and `runBtwHook` results.

### Inlays

- `server/src/prompt/inlayImages.ts` reuses data URLs (including `asset_prompt` PNGs) and successful local captions in
  separate LRUs after metadata, MIME and file identity checks. Maintenance and shutdown clear both. See
  `server/src/tests/promptRunner.inlays.test.ts` for replacement, deletion and retries.
- `updateInlayScreen` (`src/ts/process/inlayScreen.ts`) changes the view mode and its unedited built-in image texts.
  `server/src/prompt/postProcess.ts` handles replies (`runInlayScreen`).
- `src/ts/process/files/inlays.ts` stores inlays (`setInlayAsset`, `getInlayAsset`, `listInlayAssets`,
  `removeInlayAsset`, `getInlayMedia`, `getInlayObjectUrl`, `verifyInlay`, `repairInlayMedia`).
  - `putMeta` preserves `created` on rewrites and conflict retries. New ids take the supplied timestamp or current time.
  - [Plugin](plugin-sandbox.md#invariants) `createInlay` calls `createInlayFromData` with bytes or a base64 raster data
    URL (1 byte to 32 MiB, matching format, name ≤ 200 UTF-16 units). `writeInlayImage` redraws as PNG ≤ 1024² pixels.
    Preserve `check` before each asset and metadata dispatch (`beforeDispatch`) and `signal` on asset requests.
- `src/ts/bootstrap.ts` (`loadData`) seeds metadata (`seedInlays`) and routes live changes to `noteRemoteInlay` and
  `reconcileInlays`. General remote changes (`watchRemoteRecords`) clear only missing markers
  (`clearMissingInlayCache`).
- [Claim renewals](assets.md#inlay-claims) use the last targeted read or write. Boot and bulk reads keep that time for
  unchanged revisions. Ordinary reads reuse cached records until invalidated. See
  [rendering](cbs-rendering/display.md#inlays) for MIME types and `parseInlayAssets`.

## Flows

### Send

`DefaultChatScreen.svelte` routes Send and Continue through `submitTranslated` (`sendTranslated`, `sendContinue`). With
input translation on, explicit sends flush, join or retry matching reverse drafts. Changes to the chat, binding,
version, hook, draft or attachments cancel a pending send. Suggestions call `send` directly.

1. `sendMain` reserves the chat during slash dispatch. A handled command clears only unchanged input, invalidating
   translation if the chat is still displayed. An unknown command falls through only for unchanged text and an idle
   chat. Check the binding and [lore overrides](#invariants) before a Draft hook can replace a nonblank Send.
2. Empty Send with `useSayNothing` and no user row at the tail asks `sayNothingConfirm` before appending
   `*says nothing*`. Approval or a changed tail rechecks the original submission. Empty Continue targets the latest
   eligible reply by `continueMessageId`. Both sides use `continueTurn` to skip comments and disabled rows back to
   `allBefore`. Typed Continue extends its own input.
3. `sendDraftMessage` sends the Draft box with attachments. With hook translation and nonblank main text,
   `inputOriginal` carries the raw main box. Manual retries reread both. See [translation](translation.md#send-hand-off)
   for ordinary sends.
4. Check `composerSendRefusal` before `idsFor` or consumption. A [withheld plugin](plugin-sandbox.md#off-on-this-device)
   permits relay, previews and cancellation of an uncertain request. Removal rerolls and appending callers check
   `localSendRefusal` first. `sendChatOnServer` checks again before pinning (`reportError.ts`).
5. For a [detached window](#gotchas), install the tail before consumption. For nonempty input start the journal
   hand-off, clear only matching fields and enter `sendChatMain` without awaiting IndexedDB. `sendChat` reserves the
   chat across `sendChatOnServer` → `runServerJob` or [remote send](network-jobs.md#remote-send). The server skips input
   it already holds under `userMessageId`.
6. `wantsLoreBudgetStop` sets `context.stopOverLoreBudget` for first assembly on Send, Continue and either reroll. After
   recovery, `offerLoreStop` queues the `loreStop` dialog for the pinned chat. Returned input or failed reply
   restoration shows the job error instead. Resending requires the same owner token and active chat. It sets
   `loreBudgetWarnOff` and repeats with a fresh request id, keeping any input, original translation and message id.

### Reroll

- `reroll` and `unReroll` try stored `candidates`, then bundle history. `selectCandidateChange` saves the departing
  edits and translation on both sides. Over budget, drop oldest others first and refuse if the departing and requested
  pair cannot fit. `switchCandidate` reports eviction only on the saved selection.
- Past the last alternative, a sole reply waits for the connecting feed's `hello` (`awaitServerRerollsInPlace`),
  ignoring further presses. Recheck chat, busy state and tail. If `serverRerollsInPlace`, regenerate
  [in place](server-generation.md#reroll-in-place), eligible for [remote send](network-jobs.md#remote-send). Otherwise
  use removal (`localOnly`).
- `rerollTurnStart` stops before the preceding reply by the last speaker or the last user turn. Comments travel with
  preceding replies. Hold the [leave warning](resource-sync.md#unload) (`holdUnloadWarning`) for a nonempty removal
  through the restore decision.
- `rerollByRemoval` sets `beforeCreate` to compare the captured replies after `prepareServerJob` refreshes. Only an
  admitted `reroll` without `rerollMessageId` removes replies and rolls variables back (`server/src/prompt/runner.ts`).
  Refused creates delete nothing.
- Rollback and restore use the newest non-comment reply's `scriptstateCheckpoint` when it has `after`. Restore only keys
  still at rollback values. Bundle Undo/Redo (`move` in `rerollHistory.ts`) likewise replaces keys still at departing
  values with arriving values, requiring both after-snapshots.
- An uncertain send may still write. After a settled job failure the screen flushes and refreshes before calling
  `restoreRerolledReplies`. A failed refresh prevents restoration. If the helper's own read reveals a new reply, record
  it so Undo reaches the removed replies. See [by-id ops](chat-store.md#by-id-ops).

### Job client and reply

- See `sendChat` for tab admission. `sendChatOnServer` refuses archived groups. Trash remains listed.
  [Server admission](server-generation.md#generation-admission) rejects both after request replay lookup.
- Sends count `statics.messages` immediately but can defer saving counts. Commands wait for all writes.
- In [Host Mode](network-jobs.md#remote-host-commands), `runSend` calls `prepareHostCompletionHold` only for local
  non-preview sends when the caller omitted `completionHoldMs`. A settled result starts the release wait in the
  background so a plugin send can return before plugin work becomes idle.
- Local jobs capture binding ids before waiting for [plugin instances](plugin-chat-instances.md#creation-and-binding).
  Bind a new owned job before `onStart` or callbacks and keep bindings through reconnect and late listener replay.
  Relay-only preflight starts no instances.
- `prepareServerJob` retains binding ids, flushes and calls `refreshStaleChat` on the pinned chat, retrying once if
  still behind. Stop or timeout ends the wait for each flush while shared writes continue. See
  [remote send](network-jobs.md#remote-send).
- A stale detached window [refreshes in place](chat-store.md#summaries-and-refresh). A windowed follow asks for the live
  tail. `attachChatRevision` omits a detached revision so the server sends the tail even on a match. `loadJobTarget` and
  `jobChatView` require [full history](chat-store.md#selection) when tab plugins could run (`jobNeedsFullHistory`
  excludes withheld plugins from its enabled check).
- `followGenerationJob` settles on a terminal before socket close. Stop covers the chat's controller and follows. See
  [chat-slot lookup](server-generation.md#chat-slot-lookup-and-stop) for unfollowed jobs.
- A caller's `reports` sink survives a thrown send and collects admission refusals, errors and completion notices from
  new own-job follows. Existing follows keep their reporting. `reportShownElsewhere` reaches `ServerSendResult` and
  `sendChat.onEnd` only if another lifecycle submitted an error for display.
- Reports use `alert.ts`'s `jobErrorText` and `errorReportText` without debug info or network hints. Caller-owned stops
  return `loreStop`. Restore alerts, handoff, recovery, save notices and dialogs stay on the executing tab.

### Create refusal and request identity

- After an unanswered create, `registryRefusal` accepts `requestIdReused`, `requestCancelled` or 404 `Chat not found` as
  proof a delayed POST cannot create the job. Busy, rebuild, trash, archived group, incomplete binding,
  `characterVersionGone`, orphaned lore and 503 responses leave the outcome uncertain.
- `stale` and `chatBindingMismatch` settle only this tab's frozen request. An already uncertain send keeps its request
  id because a remote host may still create under that id. See
  [server admission](server-generation.md#generation-admission).
- See `createSendDrafts` in `sendDraft.ts`, `composerDrafts.svelte.ts` and [draft recovery](draft-recovery.md) for id
  retention. A lore budget stop is an admitted job's `error` terminal (`loreOverBudget`). See [Send](#send).

### Reply and recovery

- Follow [prompt job execution](server-generation.md#prompt-job-execution) for detached translation and memory work,
  [generation channels](server-generation.md#generation-channels) and [job receipts](server-generation.md#job-receipts)
  for reply events and kept outcomes, and [chat store](chat-store.md#callback-hydration) for callback hydration.
- A lost follow may still be writing. `serverCommands.ts` rereads the chat after loss and for a
  [completion push](network-jobs.md#push-delivery) the tab does not already cover. See
  [job recovery](network-jobs.md#job-recovery), [chat recovery](chat-store.md#job-hydration), and
  [feed locks](live-updates.md#feed-locks).

### Attachment and autopilot sends

- `postChatFile` and `postInlayAsset` preserve names. Match extensions case-insensitively. Unsupported uploads
  (including MKV) return `null` from `postInlayAsset`. See the [picker](global-api.md#utilts).
- Per selection, check TXT against 128 KiB before reading and 200 nonempty lines before embedding. Skip oversized files
  whole, warn once and continue.
- TXT, PDF and XML attach up to seven passages per file, ranked by composer text or in file order without embeddings for
  blank input. PDF and XML need an unrestricted picker. Parse PDF bytes directly. Alert on conversion failures and
  continue.
- `postChatFile` pins through selection and PO processing. `sendPofile` loads the tail even from a detached window and
  rechecks ownership after each send. Blank lines and EOF end entries. Preserve newlines and pass trimmed `#. Note =`
  and `#. Speaker =` values into the prompt. Download only after all entries succeed.
- PO translation and [DevTool](ui-theming.md#sidebar) autopilot call `checkServerJobBinding`, append to the captured
  chat, then call `sendChat` ([later refusals](#limitations)).

### Not in `sendChat`

- `createInputTranslation`, [suggestions](ui-theming.md#automatic-suggestions) and [input hooks](#input-hooks) use tab
  requests. Hooks use `otherAx` or an explicit model profile. The `previewRequest` hotkey calls
  `previewChat("previewPrompt")` for a server job. See also [OOC questions](ooc-session.md#ooc-question).
- The [chat screen](chat-screen.md#chat-screen) owns `loadPages`, the render window sized by `chatLoadInitialPages` and
  `chatLoadAdditionalPages`.

## State

- `chatStatus.svelte.ts` combines local sends, followed jobs and message locks for per-chat admission (`isChatBusy`).
  `anyLocalSend` is the tab-wide signal for plugin reload deferral and the rendered translator's cache check
  (`isExpTranslator`). Status also exposes [memory health](structured-memory/read.md#the-health-badge), recovery,
  unseen, and [quiet-thread observations](structured-memory/threads.md#standing-list-and-refreshes).
- `followedJobs`, `loadingJobChats`, `jobStages` and `jobRetries` drive the selected chat's Stop control, loading status
  and retry count. A socket snapshot restores the retry count on reconnect. Ending the follow drops the stage.
- `watchChatVisibility` checks the visible chat's server slot and rechecks a foreign job without a message lock.
  `foreignJobs` and the feed's `foreignGeneration` can show a spinner and Stop before a reply locks a message. Both are
  advisory. See `generatingBadgeKeys` for the sidebar and home badge count and `visibleChatKey` for the panels that hide
  the transcript. Keep `generatingChatKeys` for writes and busy checks
  ([feed connection](live-updates.md#feed-connection)).
- `chatStore.svelte.ts` owns chat writes, pins, job hydration and the streaming lock
  ([chat store](chat-store.md#pins-and-eviction)). For adoption of a job's own stored writes see
  [own chat changes](live-update-feed.md#own-chat-changes).
- The reply stores `generationInfo.context`. `previewChatReport` returns the preview's parsed report when available.
  Read stored reports with `parseContextReport`. `historyDigest`, assembly and lore scanning share `eligibleHistory`.
  See `ContextReport` and `fixedShare` for token accounting and [the context meter](chat-screen.md#state) for the
  occupied share.
- The final recheck reserves `toolSchemas` and `interceptions` beside `input`. The meter labels the latter "Inserted
  prompts (estimated)". [Request history](llm-requests.md#request-interception) counts inserted messages separately.
  Structured Memory owns [coverage](structured-memory/read.md#the-read-path) and
  [quiet-thread reporting](structured-memory/threads.md#prompt-visibility-and-quiet-turns).
- `sendDraft.ts` holds retry identities and unplaced sends in memory (see its header). When a new send displaces an
  unplaced failure, the journal can surface its whole snapshot independently through
  [recovery drafts](draft-recovery.md#composer-api).
- `runDraftHook` results require the same display lifetime and `textRevision`. `runBtwHook` reads both boxes and keeps
  the last successful nonblank answer in `btwResults` across edits and chat switches.

## Coupling

- A change to a send identity or outcome reaches both the local job and [remote send](network-jobs.md#remote-send).
  Changes to retry placement reach the [composer journal](draft-recovery.md#composer-api).
- Job startup and late listener replay share the
  [plugin instance binding](plugin-chat-instances.md#creation-and-binding). The
  [v3 plugin API](plugin-sandbox.md#invariants) owns consent, pinning and the channel guard before its `sendChat`.
- Prompt changes that affect token accounting reach [the final recheck](memory.md#protection-at-the-final-re-check) and
  the [context meter](chat-screen.md#context-meter).

## Invariants

- Pass the captured `ChatRef` to the job. Re-resolve `Message.chatId` after awaits. The job locks its reply on both
  sides. Direct writes such as `patchMessage` throw on a held lock.
- The tab and server require the chat's complete [binding](chat-metadata.md#chat-binding). Derive request, transform and
  plugin ids from the captured chat. A hook's `sendChat` passes `pluginContext`. A chatless [request](llm-requests.md)
  uses settings or explicit ids.
- Retry `userMessageId` only for matching serialized input. An unplaced Draft also requires a matching snapshot. After
  placement the sent box and ordered attachments suffice. For a legacy shared id, `idFor` also checks the user row.
  Continue and reroll presses get a fresh `requestId`. An empty Continue without a reply id stays local and gets no
  request id from the screen.
- Before appending or consuming, check orphaned lore overrides against the chat's
  [effective character](persistence.md#character-versions). See `loadOverrideOwner` and `refuseOrphanedOverrides` for
  Send, Continue, new rerolls, OOC, PO, DevTool autopilot and plugin `sendChat`. Missing versions refuse. An unresolved
  snapshot defers the check to the server.
- Generation admission and [`/api/ooc/answer`](ooc-session.md#answer-route-flow) reject orphans with 409
  `chatLoreOverrideOrphaned` and `entries: [{ id, name }]`. The guard excludes DevTool lore previews, token counts,
  `/api/llm/request` with a `chatRef` (suggestions, MCP AIAccess), detached memory and translation tasks, Plugin and
  WebLLM requests (Chat Lore Overrides, [archive](../archived-plan/README.md)).
- [Server generation](server-generation.md) owns script stages, prompt budgets and image captions.
  [Lore matching](#lore-matching) uses the captured chat and its card. Memory owns its token accounting.
- Assembly keeps static, history, memory-card and volatile-memory entries apart. `pushPrompts` merges system entries
  only within one section, never across a `cachePoint`, and never merges a Structured Memory `longTerm` entry with a
  `midTerm` entry. The latest user turn starts its own entry, so dynamic text can land right before it. With automatic
  cache points, history entries do not merge at all.
- `promptSettings.loreCacheMode` applies only with the preset's own template when `loreCacheApplies`
  (`shared/prompt.ts`) holds (one `lorebook` card and at least one `dynamic` card after it). `split` moves card-bound
  `system` entries that are not both `constant` and `cacheable` to one `<Active Lorebook Entries>` entry (`splitLore`),
  section `volatile`. Card and tail count in `lorebook` before history trimming.
- The template's first `dynamic` card takes the [dynamic section](structured-memory/read.md#dynamic-section-placement)
  and the current point, or, where no section fits, `midTerm`, the lore tail and volatile Structured Memory. Without a
  `dynamic` card in the active preset template, dynamic splitting is off: Structured Memory renders a single-tier card
  (and does not pin prefix memory or `rawBuffer`), and `loreCacheMode` does not apply.
- System entries on the two sides of a `dynamic` card never merge, even on a send with no dynamic text. Implicit
  `longTerm` memory prefix entries go in front of the card, and a character `depth_prompt` counts without the dynamic
  text.
- Global `db.preferDynamicSlot` (default `true`) is checked against the active preset template's `dynamic` card via
  `checkDynamicSlotPreference` (`shared/prompt.ts`) whenever Structured Memory or `loreCacheMode` is active, unless the
  preset sets `promptSettings.ignoreDynamicSlotPreference`. On mismatch, `DefaultChatScreen.svelte`
  (`src/ts/process/dynamicSlotGuard.ts`) prompts before sending, and `assemblePrompt` returns an alert with code
  `dynamicSlotPreferenceMismatch` (skipping utility-bot override templates).
- `snapshot` resends the last successful card (`composeLoreSnapshot`): slots keyed by an activation-field hash, off
  entries re-rendered, new entries in the tail. `loreSnapshotReasons` checks `initial`, `expired`, `entryChanged` and
  `overBudget`. `prefixChanged` uses merge-aware trimmed prefix hashing without memory tracking tags. Only sends commit,
  sharing the clock and assumed cache lifetime with Structured Memory.
- On models that merge system messages, Structured Memory counts merged entries within the snapshot card and counts the
  tail separately, both at initial selection and after a lore rebuild. The context report keeps raw card and tail
  counts. History trimming uses any decrease in the snapshot budget. The final recheck enforces post-merge growth.
- Coordination uses actual order: pre-history cards before `lorebook`/`memory` format ahead of selection so a real
  prefix change reclaims retained lore and `longTerm` space before budget rejection. When `lorebook` precedes
  `longTerm`, `loreCardHash` or an intervening change before an explicit pre-history `memory` card coalesces valid
  pending items without resetting `lorebook`. When `longTerm` precedes `lorebook`, only a sent prefix change or expiry
  rebuilds `lorebook`. Late lore shrinkage uses `retrim`; final recheck enforces post-merge growth.
- `db.automaticCachePoint` without a template `cache` card places up to four markers after the final recheck: the last
  non-blank leading static entry, the leading Structured Memory `longTerm` prefix, the static entry behind it
  (`lorebook`), the dynamic section's last entry unless an open-ended `chat` range precedes the card, then up to three
  non-blank history entries before the card. Other memory entries, shared objects and the rest from the card on stay
  unmarked ([routes](llm-requests.md#provider-caching-and-tool-replay)).
- Removing [inlay](#inlays) metadata or media leaves its tags in chat text.

### Lore matching

`shared/lore/activation.ts` defines matching and flag writes at `searchRows`, `activateLore`, and `LoreBudget`.
Activation snapshots matching fields and skips empty editor folder markers. It drops orphaned overrides, which
[admission](#invariants) refuses. Child entries and keep or don't-activate decorators use matched-entry identities. See
`searchMatch` for plain keys and CBS comments. Unchanged rows keep their normalized text and regex results, and later
rounds read only added rows. A failed test ends its query on every pass. `@@inject_replace` inserts literal text at the
first match in a lore entry or prompt card. `scanned` lists each examined entry's stored fields (read before a child
link copies its linked entry) and its text without decorators. Each `LoreActive` names its `entry` and sets `constant`
and `cacheable`. `/test_lorebook` returns the whole activation as JSON.

Server `preview` and `previewPrompt` jobs keep lore activation flags in a detached bindings-local overlay; repeated
activations read those flags without writing chat metadata. The tab's `loadLoreBookV3Prompt` uses a fresh overlay per
activation for DevTool and `/test_lorebook`, so previews preserve stored flags and real sends can still consume one-shot
lore.

## Recipes

- Add a prompt card type: `shared/prompt.ts` (`PromptItem`), both template switches in `server/src/prompt/assemble.ts`,
  `tokenizePreset`, `templateCheck`, `src/lib/UI/PromptDataItem.svelte`, and `normalizePromptTemplate` in
  `shared/presets.ts`. Verify the prompt preview in DevTool, token counts, and a preset reload.
- Change input processing: `DefaultChatScreen.sendMain` and the job's input stage (`server/src/prompt/runner.ts`).
  Verify sends and slash-command fallthrough.
- Add a response command or inlay: the job's tail (`server/src/prompt/postProcess.ts` `runInlayScreen`) and
  `files/inlays.ts` or the parser.
- Change lore activation: `shared/lore/activation.ts` (search, decorators, budget) and the position mapping in
  `assemblePrompt`.
- Add a slash command in `command.ts` (`commandNames` and `processCommand`) and update `englishSlashCommandHelp` in
  `shared/slashCommands.ts`. If trigger commands should support it, update the server dispatcher too. Cover the input
  and stored-command grammars separately.
- Change backend prompt serialization: `shared/prompt/chatTemplate.ts` or the server's request layer
  (`llm-requests.md`).

## Tests

- Focused:
  `pnpm --silent test:agent src/ts/process src/ts/messageSearch.test.ts src/lib/ChatScreens/{DefaultChatScreen.{drafts,generation,controls},messageJump}.test.ts src/lib/SideBars/DevTool.test.ts`
  for the tab.
  `pnpm --silent test:agent shared/contextReport.test.ts shared/tests/{inputHooks,rerollCandidates}.test.ts` for report
  and hook shapes and reroll boundaries.
- Server:
  `pnpm --silent test:agent server/src/tests/{promptRunner*,assemble*,promptTail,lore*,chatTemplate,postProcess}.test.ts server/src/prompt/{dynamicSection{,.manualCompaction},loreDynamicItems}.test.ts`.
  See [memory](memory.md) for memory jobs.
- `slow`: `pnpm --silent test:agent --tags-filter=slow server/src/tests/lore.test.ts`
  ([slow-test table](test-harness.md#slow-test-table)).
- `e2e`: `e2e/perChatSends.spec.ts`, `e2e/rerollCandidates.spec.ts`, `e2e/chatLoreOverrides.spec.ts`,
  `e2e/chatBinding.spec.ts`.
- `promptRunner*.test.ts` runs the send with real Lua/regex workers, a plugin hook, and a fake provider.
- `mountComposer` in `src/lib/ChatScreens/tests/defaultChatScreenHarness.ts` runs composer suites with real stores,
  controlled clocks, `FakeResourceServer`, fake IndexedDB and Web Locks, and stubbed children.
- Browser checks: `util/playwright/checkServerSend.mjs`, `checkServerJobMatrix.mjs`, `checkSidebarChatStatus.mjs`, and
  `checkStreamingModes.mjs`. `checkJobProtocol.mjs` drives the job client with a real plugin provider
  ([Playwright harness](playwright-harness.md)).
- `DefaultChatScreen.drafts.test.ts` checks picked audio through upload and preview. The paste test ends at
  `postChatFile`. A pasted image reaching the mounted list lacks coverage.
- Not tested: IME behavior on real devices (Android Korean, desktop Japanese). `checkServerSend.mjs` checks Stop after a
  reload. Stop on a resumed job beside another chat's send lacks a combined check.
- `src/lib/SideBars/DevTool.test.ts` covers preview and autopilot controls. `checkServerSend.mjs` exercises
  `previewChat` in dev. Check the full panel flows by hand.
- Not tested: killing the page after job creation but before `composerDrafts.svelte.ts` `beginSend`'s `putComposerSend`
  commits; `DefaultChatScreen.drafts.test.ts` checks recovery only after the handoff is persisted.

## Known Hazards

### Limitations

- A hook prompt fills only `{{slot::content}}`, `{{slot::draft}}`, `{{slot::history::N}}`, and
  `{{slot::historytrans::N}}`, with CBS left literal. The hook editor has no import or export. See the
  [decision in the archive](../archived-plan/README.md) at `00e88ceba`.
- Reload clears the tab's `unseenChatKeys` and `recoveryChatKeys` (Sidebar Chat Status 4,
  [archive](../archived-plan/README.md)).
- One local send and one server job can run per chat. Concurrent chats share these limits (Per-Chat Send D1 and D6,
  [archive](../archived-plan/README.md)).
  - See [chat activity](server-resources.md#chat-activity) and [last chatted](chat-store.md#last-chatted) for character
    revision and chat ordering.
  - Character patches from memory, triggers and Lua take no character lock. The last write to a field wins.
  - `CharEmotion` in `stores.svelte.ts` is per character. `stopTTS()` stops all speech. `alertToast` and the `progress`
    overlay (`jobChannel.ts`'s `progressJobId`) show the latest status or progress notice.
  - Plugin hooks and providers serialize in the [server's per-client lane](server-generation.md#generation-channels).
    One chat can delay another's hooks. Queued callback deadlines start at dispatch.
- Unrelated chat edits can enter a later prompt stage. See `refreshChat` and `refreshChatAfterWrite` in
  `server/src/jobs/jobScope.ts`. Decision: that file's header.
- A throwing `svelte/store` subscriber can stall the shared notification queue. `beginLocalSend` rolls back its
  reservation but cannot recover the queue. No known subscriber throws (Found Issues Clearance Q1, owner, 2026-11-09).
- Reroll restoration can race another tab's job before any message lock or busy refusal exposes it (owner, 2026-11-10,
  known-issues review).
- `disable_ui_prompt` fills `disabledUIPrompts`, ignored here and upstream (owner, 2026-11-10, known-issues review).
- Synchronous Jinja rendering has no deadline. Worker isolation depends on server CBS threading (`renderChatTemplate`,
  owner, 2026-11-10, known-issues review).
- Only this tab holds the replies removed by a [removal reroll](#reroll) until replacement or restoration. The leave
  warning cannot protect against a crash, a killed page or confirmed exit. See finding 6 of the
  [durable data loss audit](../reports/audits/codebase/durable-data-loss-2026-11-18.md) (Removal Reroll,
  [archive](../archived-plan/README.md), owner, 2026-11-22).
- `sendPofile` and DevTool autopilot append raw user messages before job creation, bypassing `input` triggers and
  `editinput`. An admission refusal leaves a visible, deletable message and shows the error. A remove has no refusal
  outcome (Lore Popup Through a Fence D5, [archive](../archived-plan/README.md)).
- Bundle history lives only in the screen. In-place rerolls keep previous replies in server-side `candidates` (owner,
  2026-11-10, known-issues review).
- Composer edits can be lost if the page unloads before their journal commit. The composer schedules writes after 500 ms
  of quiet, and Chrome aborts writes begun in `pagehide` during unload. See
  [journal limitations](draft-recovery.md#limitations). Decision: owner, 2026-11-10 (known-issues review).
- In-page recovery restores serialized text for an ordinary send, or the whole composer for a Send Draft. Journal
  recovery restores the pre-consumption composer. A successful job that removed its own user message restores nothing.
  Decision: owner, 2026-11-10 (known-issues review).
- Lore keys keep the inherited grammar: every key is split on commas before the `/pattern/flags` parse, so `/a{1,2}/`
  becomes two malformed keys; the last slash closes a pattern, and a bare or unclosed slash, an invalid flag, or a
  malformed later entry ends that key search instead of being skipped. Kept for parity. Decision: owner, 2026-11-10
  (known-issues review).
- With `loreCacheMode` set, moved entries read as more recent at the template's `dynamic` card, and any history placed
  after that card is not marked by `automaticCachePoint`. Decision: Lorebook Prompt Cache D2 and D4
  ([archive](../archived-plan/README.md)).
- A `dynamic` card is obeyed wherever the template has it. `dynamicSlotBeforeMemory` and `templateCheck` warn when it
  precedes an explicit `memory` card; `dynamicSlotBeforeChat` informs when placed before all `chat` cards that
  post-dynamic chat messages do not reuse cache on dynamic changes. A manual `cache` card that marks an entry behind it
  covers changing text. Behind an assistant prefill, it ends the prefill on sends with dynamic text. Decision: the block
  marks the place (owner, 2026-12-16).
- `snapshot` keeps an entry after its keyword is gone until a rebuild. A late rebuild can add tokens after the trim.
  Changing a kept entry's key, comment or order rebuilds the card. A `presetChain` switch that changes the prompt before
  the card rebuilds it. Decision: Lorebook Prompt Cache D5 and D7 ([archive](../archived-plan/README.md)).

### Gotchas

- With `chatWindow(ref).hasNewer`, the transcript hides tail-only reroll controls and disables Continue. For empty Send,
  `sendTail` peeks at the last stored row without moving the reader. Before consuming input, `sendMain` or
  `sendDraftMessage` installs a bounded live tail or stops. `sendChatMain` also checks for detachment on a lore-stop
  repeat. See [composer controls](chat-screen.md#composer-controls).
- `reroll` and `unReroll` call `ensureFullChatLoaded`. Remove subsequent (`removeFromMessage`) hydrates only for missing
  newer messages. Draft/BTW and suggestions use held history, then detached pages, with
  [full hydration as fallback](chat-store.md#selection).
- `ContextMeter.svelte` shows an unloaded report for `hasNewer`, or for `hasOlder` without a held structured report even
  if legacy counts exist. `DevTool.svelte` labels windowed counts "Loaded Messages".
- `editChatSync` in `src/ts/storage/chatEdits.ts` applies changes from a detached copy. The async `editChat` is a
  [test helper](chat-store.md#tests). Where both writers changed one field, the edit's value wins. A plugin's whole-chat
  setter prefers the retained baseline from its last read ([whole-chat writers](chat-store.md#whole-chat-writers)).
