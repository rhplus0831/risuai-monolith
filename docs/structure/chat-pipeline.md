# Chat Pipeline: Send → Prompt → Request → Reply

## Scope

This guide owns the tab’s send and retry lifecycle, composer hooks and drafts, slash commands, message search and
inlays. It also owns the shared lore engine, context report, and helpers for editing or previewing prompts.

Follow [server generation](server-generation.md#prompt-job-execution) for assembly, trimming, scripts and the reply,
[LLM requests](llm-requests.md) for provider requests, [tokenizers](tokenizers.md) for token counts, and
[memory](memory.md) for memory algorithms. Rendering belongs to [CBS](cbs-rendering/README.md), regex and Lua to
[scripts and triggers](scripts-triggers.md), TTS and image generation to [media](media-aux.md). For message search use
[UI](ui-theming.md) for the panel and [server resources](server-resources.md#message-search-route) for the endpoint. For
PDF conversion in MCP tools see [MCP](mcp.md). OOC questions and their answer route belong to
[OOC session](ooc-session.md).

## Files

### Send client and registries

- `src/ts/process/index.svelte.ts`: the send and preview API (`sendChat`, `previewChat`, `previewChatReport`).
- `shared/openai.ts`: shared prompt message and media types (`OpenAIChat`, `MultiModal`).
- `src/ts/process/serverGeneration.ts`: the send as a server job (`sendChatOnServer`, `ServerSendArg`,
  `ServerSendResult`).
- `src/ts/process/serverCommands.ts`: tab job admission, follows and recovery (`runServerJob`, `followJobToEnd`,
  `refreshChatAfterPush`). `prepareServerJob` and `readRecoveringChat` also serve the remote send.
- `src/ts/network/generationJobs.ts`: job transport (`createGenerationJob`, `stopChatGeneration`,
  `followGenerationJob`); protocol details are in [network jobs](network-jobs.md).
- `src/ts/process/localSends.ts`: the tab's send registry (`localSends`, `beginLocalSend`, `isLocalSend`,
  `anyLocalSend`).
- `src/ts/process/jobStages.ts`: job presentation stages and retry counts (`setJobStage`, `setJobRetry`, `jobRetries`,
  `dropJobStage`, `chatStageOf`).
- `src/ts/process/chatStatus.svelte.ts`: per-tab status sources ([State](#state)), `chatStatusKey`, `isChatBusy`,
  `foreignJobs`.
- `src/ts/process/sendAborts.svelte.ts`: the screen's Stop controllers by chat (`createSendAborts`).
- `src/ts/process/loreBudgetStop.ts`: whether a screen send asks for the lore budget stop (`wantsLoreBudgetStop`) and
  the dialog's queue (`askLoreBudgetStop`); `src/ts/process/jobLoreStop.ts` reads a stop from a terminal.

### Prompt and templates

- `src/ts/process/prompt.ts`: `tokenizePreset` and the SillyTavern preset import (`promptConvertion`).
- `src/ts/process/sillyTavern.ts`: `convertSillyTavernPrompts` selects and converts the chat-completion order for both
  the [Playground](media-aux.md#playground) and the [preset list](settings-i18n.md#preset-lists).
- `shared/prompt/chatTemplate.ts`: Jinja rendering (`renderChatTemplate`). `shared/prompt/chatTemplateMetadata.ts` holds
  the template strings and effects (`chatTemplates`, `templateEffect`) without importing Jinja. Llama2, Gemma and
  Mistral fold adjacent turns of the same role and insert an empty user turn before a leading assistant. Llama2
  preserves a leading system block. Other system messages reaching these templates join user turns in place.
- `src/ts/process/templates/chatTemplate.ts`: the tab's instruct-template adapter (`applyChatTemplate`). It loads Jinja
  on the first render.
- `shared/presetTemplates.ts`: built-in preset data and prompt strings (`prebuiltPresets`, `prebuiltNAIpresets`,
  `PresetTemplate`), re-exported by `src/ts/process/templates/templates.ts`.
- `shared/prompt/templateCheck.ts` owns prompt-template warnings. The client re-exports `templateCheck` from
  `src/ts/process/templates/templateCheck.ts`.
- `src/ts/process/stringlize.ts`: serializers for other backends and stop strings (`stringlizeChat`, `unstringlizeChat`,
  `getStopStrings`).

### Lore

- `shared/lore/activation.ts`: shared activation (`activateLore`, `LoreHost`, `LoreBudget`, `searchMatch`). See
  `LoreActivation` for the `stopOverBudget` result and [Lore matching](#lore-matching) for the host boundary.
- `shared/lore/overrides.ts`: chat overrides of the owner's lore (`mergeOwnerLore`, `offOverrideIds`,
  `orphanedOverrideEntries`).
- `src/ts/process/loreOverrides.ts`: the local refusal and the alert both refusals share (`refuseOrphanedOverrides`,
  `chatLoreOverrideRefusalText`).
- `src/ts/process/lorebook.svelte.ts` hosts DevTool and slash-command activation (`loadLoreBookV3Prompt`) and the
  lorebook codecs (`importLoreBook`, `exportLoreBook`, `addLorebook`).

### Context report

- `shared/contextReport.ts`: generation context accounting (`ContextReport`, `parseContextReport`, `historyDigest`).
- `shared/eligibleHistory.ts`: stored-history selection (`eligibleHistory`).

### Composer and drafts

- `src/ts/process/sendDraft.ts`: failed sends' text and ids (`SendDraft`, `createSendDrafts`, `idsFor`, `takeUnplaced`).
  `composerSendText` is shared by sending, retry lookup and journal recovery.
- `src/ts/process/composerDrafts.svelte.ts`: the screen's per-chat composer and browser journal (`createComposer`,
  `beginSend`, `settleSend`, `placeSend`, `restore`). See `ComposerDraft` and `textRevision` for hook invalidation.
- `src/ts/process/inputTranslation.svelte.ts`: input auto-translation (`createInputTranslation`) and the composer keys
  (`handleMainComposerKeydown`, `handleTranslationComposerKeydown`). Send and the translation box's shortcut call
  `sendTranslated` to flush or join pending reverse translation, retrying a failure on the next press. Changes to the
  displayed chat, drafts, binding or attachments cancel that send. See
  [input translation](translation.md#input-translation).
- `sendsOnEnter` maps each `SendKeyMode`: `enter` sends on Enter without Shift or Alt, `ctrlEnter` on Ctrl or Cmd+Enter
  without Shift or Alt, `shiftEnter` on Shift+Enter without Ctrl, Cmd or Alt, and `buttonOnly` never. The main box uses
  `handleMainComposerKeydown`, the Draft and translation boxes `handleTranslationComposerKeydown`; both skip IME
  composition. The screen picks the mode per device class ([composer controls](chat-screen.md#composer-controls),
  [settings rows](settings-i18n.md#pages)).

### Reroll modules

- `src/ts/process/rerollCandidates.ts`: candidate navigation (`switchCandidate`, `rerollCarrier`,
  `neighborCandidateId`).
- `src/ts/process/rerollHistory.ts`: screen reroll history and failed-reroll restoration (`createRerollHistory`,
  `restoreRerolledReplies`).
- `shared/rerollCandidates.ts`: turn boundary (`rerollTurnStart`) and the per-key merge (`restoredScriptstate`) used for
  candidate and bundle switches and recovery.

### Slash commands and search

- `src/ts/process/command.ts` handles typed slash commands (`processCommand`). `processMultiCommand` documents segment
  recognition, the chat load and the text fallthrough; the retired multisend notice needs no chat load.
  `server/src/prompt/commands.ts` handles the [stored trigger path](scripts-triggers.md#flows). Both dispatchers use
  `isRetiredMultisend` and the English `/?` help in `shared/slashCommands.ts`. In both, `/trigger` returns `undefined`
  at the end of a line and pipes an empty string to a following command.
- `src/ts/process/files/multisend.ts`: attachment conversion (`postChatFile`) and PO translation (`sendPofile`). See
  [Attachment and autopilot sends](#attachment-and-autopilot-sends).
- `src/ts/process/infunctions.ts` binds the shared CBS calculator (`calcString`) to tab variables.
- `shared/messageSearch.ts`: message-search wire contract (`MESSAGE_SEARCH_PATH`, `MessageSearchQuery`,
  `MessageSearchPage`). See [server search scope](server-resources.md#message-search-route).
- `src/ts/messageSearch.svelte.ts`: search requests, panel state, and message jumps (`searchMessages`,
  `messageSearchPanel`, `requestMessageJump`, `claimMessageJump`). `src/lib/ChatScreens/messageJump.ts` owns the
  transcript jump (`runMessageJump`). See [message jumps](chat-screen.md#message-jumps) for the screen hand-off.

### Input hooks

- `src/ts/process/inputHooks.ts`: see `runInputHook` for captured
  [history](translation.md#translator-pipeline-and-slots), the buffered request and pin. For a windowed chat see
  [Gotchas](#gotchas).
- `src/ts/process/inputHookRuns.svelte.ts`: `createInputHookRuns` tracks one Draft or BTW run per chat. `sendAborts`
  owns Stop.
- `shared/inputHooks.ts` defines the list, limits and rows (`inputHookMessages`). Only Draft hooks carry the optional
  `translation` flag.
- `ChatDraftHookPanel.svelte` stores the chat's `draftHookId`. `src/lib/ChatScreens/DefaultChatScreen.svelte` resolves
  it against `settings.inputHooks` for both composer sends ([Send](#send) step 2 for `inputOriginal`).
- `runDraftHook` and `runBtwHook` apply results. See [State](#state) for lifetimes and
  [chat controls](chat-screen.md#chat-screen).

### Inlays

- For prompt assembly, `server/src/prompt/inlayImages.ts` reuses image data URLs and successful local captions in
  separate server LRUs. Each read checks the current metadata, MIME and opened file's identity. A text-only model caches
  just the caption. Maintenance and shutdown clear both caches. See `server/src/tests/promptRunner.inlays.test.ts` for
  replacement, deletion and caption retries.
- `src/ts/process/inlayScreen.ts` (`updateInlayScreen`) derives character generation data from the view settings. For
  the reply-side inlay operation see `server/src/prompt/postProcess.ts` (`runInlayScreen`).
- `src/ts/process/files/inlays.ts`: server-backed inlays (`writeInlayImage`, `setInlayAsset`, `getInlayAsset`,
  `listInlayAssets`, `removeInlayAsset`, `getInlayMedia`, `getInlayObjectUrl`, `verifyInlay`, `repairInlayMedia`).
  - `created` records creation time: `putMeta` keeps the stored value on a rewrite or conflict retry, and a new id takes
    the caller's value (`setInlayAsset` on import) or the current time.
  - `createInlayFromData` backs the v3 `createInlay` call ([plugin sandbox](plugin-sandbox.md#invariants)). It takes
    bytes or a base64 raster data URL of 1 byte to 32 MiB whose detected format matches, and a name of at most 200
    UTF-16 units. `writeInlayImage` redraws it as a PNG of at most 1024² pixels. `check` runs before each asset and
    metadata dispatch (`beforeDispatch`); `signal` aborts the asset requests.
  - `src/ts/bootstrap.ts`: `loadData` seeds metadata (`seedInlays`) and routes remote inlay records to `noteRemoteInlay`
    and `reconcileInlays`. On a remote record or chat change, `watchRemoteRecords` clears only the missing markers
    (`clearMissingInlayCache`); cached metadata and media URLs stay.
  - Rendering and MIME types: [CBS rendering](cbs-rendering/display.md#inlays) `parseInlayAssets`.
  - Attachment leases follow the [inlay claim ownership rule](assets.md#inlay-claims).

## Flows

### Send

`DefaultChatScreen.svelte` (`send` or `sendContinue`, then `sendMain`, `sendChatMain`) calls `sendChat`, which routes to
`sendChatOnServer` and `runServerJob` or to [remote send](network-jobs.md#remote-send) under the same reservation.

1. `sendMain` reserves the chat during slash dispatch. A handled command clears the unchanged line and invalidates input
   translation only for the same displayed chat. An unknown command can send only while the line still matches and the
   chat is available and idle. Flush and server admission can still refuse it.
2. `sendDraftMessage` sends the draft box and attachments through the same job path. The raw snapshot stays with the
   composer. With hook translation enabled and nonblank main text, the job receives the raw main box as `inputOriginal`
   ([translation](translation.md#send-hand-off)).
3. For nonempty serialized input, the screen starts the journal hand-off before clearing the composer and enters
   `sendChat` without awaiting IndexedDB. The server appends processed input under the supplied `userMessageId` and
   skips an input it already holds under that id. See [Create refusal](#create-refusal-and-request-identity) for the
   separate request id.
4. When `wantsLoreBudgetStop` is true, Send, Continue and either reroll set `context.stopOverLoreBudget` on the first
   assembly. The caller handles its own `loreStop` after failed-send or reroll recovery. `offerLoreStop` queues the
   dialog for the pinned chat. If recovery returned input to the composer or could not restore the removed replies, the
   screen shows the job's error instead.
5. Choosing to send again sets `loreBudgetWarnOff` and repeats the same operation with a fresh request id. An input
   repeat keeps its text, original translation and message id. The owner token and chat entry must still match. A later
   manual draft retry reads the main box and translation option again.
6. While a plugin is [withheld here](plugin-sandbox.md#off-on-this-device), composer sends ask `composerSendRefusal`
   before `idsFor` or any consumption (a relayable send goes on); removal rerolls and appending callers ask
   `localSendRefusal` first; `sendChatOnServer` refuses all but previews before the pin (`reportError.ts`).
7. An empty Send (never Continue) that would append `*says nothing*` (`useSayNothing` on, the tail not the user's) asks
   `sayNothingConfirm` after that refusal and before anything is consumed. A yes runs `sendMain` again from the top
   while the same chat is shown; empty Continue stays on the character reply, and the server stops an explicit Continue
   before locking a user row unless its own input stage supplied that row.

### Reroll

- `reroll`/`unReroll` switch the newest reply's `candidates`, then the bundle history; past the last, a one-reply tail
  rerolls [in place](server-generation.md#reroll-in-place) while the current `hello` allows it (`serverRerollsInPlace`),
  else the tail is removed and sent again.
- The tab and server use `selectCandidateChange` to save the departing reply's edits and translation. If the refreshed
  list exceeds its byte budget, both keep the departing and requested ids and drop the oldest other candidates first. If
  that pair cannot fit, the switch is refused. `switchCandidate` reports dropped candidates after the save settles.
- A one-reply press waits for a connecting feed's `hello` (`awaitServerRerollsInPlace`) and ignores further presses.
  `reroll` rechecks the chat, busy state and tail on return; a connection still without the capability uses removal.
- A removal of a non-empty tail holds the page's leave question (`holdUnloadWarning`,
  [resource sync](resource-sync.md#unload)) from the press until its send ended and the restore is decided.
- [Remote send](network-jobs.md#remote-send) owns routing and request identity for Continue and the in-place reroll. The
  removal reroll passes `localOnly` and stays on this tab.
- `rerollByRemoval` removes nothing itself. Its `beforeCreate` check runs in `prepareServerJob` after the preflight
  refresh and refuses the create unless the turn's tail still equals the captured replies. The admitted `reroll` job
  without `rerollMessageId` then removes the tail and rolls back variables (`server/src/prompt/runner.ts`), so a refused
  create deletes nothing.
- `rerollTurnStart` takes replies back to the preceding reply by the last speaker or the last user message, excluding
  that boundary. Comments such as a branch marker travel with the replies they follow and never determine the speaker.
- The job's rollback and the tab's restore expectation both use the last non-comment reply's `scriptstateCheckpoint`
  when its `after` snapshot exists. Restoration undoes that rollback only for keys still at the rollback values. After a
  settled failure the tab flushes and refreshes the chat before restoring; a failed refresh skips the restore.
- Undo and Redo over a multi-reply bundle (`move` in `rerollHistory.ts`) move the variables with the messages by the
  candidate switch's rule: with the after-snapshot of each bundle's newest reply present, a key still at the departing
  bundle's value takes the arriving one, a key changed since keeps its value, and a missing snapshot leaves the
  variables alone.
- `restoreRerolledReplies` owns the guard for restoring a removed tail. An uncertain send may still write to the chat.
  When a refresh brings the previously unseen new reply, `rerollHistory.ts` records it so Undo reaches the removed
  replies. See [by-id ops](chat-store.md#by-id-ops) and the [in-place server job](server-generation.md#reroll-in-place).

### Job client and reply

- `sendChat` documents its tab admission. `sendChatOnServer` refuses an archived group owner. A trashed chat is still a
  list member: the server refuses trash and archived groups after request replay lookup and before reserving a slot
  ([generation admission](server-generation.md#generation-admission)).
- `prepareServerJob` captures binding ids, waits for the save and refreshes the pinned chat before create. A stale
  refresh that fails to take can trigger one more flush and refresh. A tail window stays windowed through the preflight
  (a detached older window is refreshed whole) and the follow unless a tab plugin could run during the job
  ([selection](chat-store.md#selection)). Stop or the deadline ends each flush wait while the shared write continues.
  See [remote send](network-jobs.md#remote-send) for the common preflight and timeout.
- `loadJobTarget` counts an enabled plugin as one that could run unless it is
  [withheld on this device](plugin-sandbox.md#off-on-this-device).
- In Host Mode, `runSend` uses `prepareHostCompletionHold` for a local non-preview send unless a caller supplied its own
  hold. A settled result starts the release wait in the background so a plugin send can return before plugin quiet.
- A local job takes the binding ids before waiting for opted-in
  [plugin chat instances](plugin-chat-instances.md#creation-and-binding). It binds a new owned job before `onStart` or
  any followed callback, and holds that binding through reconnect and late listener replay. A relay-only preflight
  starts no instances.
- `followGenerationJob` documents terminal settlement before socket close. Stop clears for an ended follow even if the
  close handshake stays open. The screen's Stop targets this chat's controller and followed jobs. The
  [chat-slot lookup](server-generation.md#chat-slot-lookup-and-stop) handles an unfollowed generation.
- A caller's `reports` sink stays available even if `sendChat` throws. It collects admission refusals and errors and
  completion notices from the new own-job follow. Existing follows keep their reporting. `reportShownElsewhere` reaches
  `ServerSendResult` and `sendChat.onEnd` only if another lifecycle submitted an error for display.
- Returned reports use `alert.ts`'s `jobErrorText` and `errorReportText`, without debug info or network hints.
  Caller-owned lore stops still return `loreStop`. Maintenance restore alerts, handoff and recovery notices, save-layer
  notices and dialogs during the job stay on the executing tab.

### Create refusal and request identity

- An unanswered create remains uncertain until a decoded result fences a delayed POST. `registryRefusal` accepts
  `requestIdReused`, `requestCancelled` and a 404 `Chat not found` as fences. A busy, rebuilding, trashed, archived,
  incompletely bound or lore-orphaned chat leaves uncertainty, as does a 503. See
  [generation admission](server-generation.md#generation-admission) for the server's checks.
- `stale` and `chatBindingMismatch` fence only this tab's frozen request. A send already marked uncertain keeps its
  request id through one (`registryRefusal`): a remote host may still create under that id.
- Request-id and message-id retention live in `createSendDrafts` (`sendDraft.ts`), `composerDrafts.svelte.ts` and
  [draft recovery](draft-recovery.md).
- A lore budget stop arrives on the admitted job's `error` terminal (`loreOverBudget`). See [Send](#send) for its
  repeat.

### Reply and recovery

- Follow [prompt job execution](server-generation.md#prompt-job-execution) for detached translation and memory work,
  [generation channels](server-generation.md#generation-channels) and [job receipts](server-generation.md#job-receipts)
  for reply events and kept outcomes, and [chat store](chat-store.md#callback-hydration) for callback hydration.
- A lost follow may still be writing. `serverCommands.ts` rereads the chat after loss and for a
  [completion push](network-jobs.md#push-delivery) the tab does not already cover. See
  [job recovery](network-jobs.md#job-recovery), [chat recovery](chat-store.md#job-hydration), and
  [feed locks](live-updates.md#feed-locks).

### Attachment and autopilot sends

- `postChatFile` and `postInlayAsset` match extensions case-insensitively and preserve the selected or pasted filename.
  Use the [file picker](global-api.md#utilts) extension format for the offered types.
- TXT retrieval reads at most 128 KiB and embeds at most 200 nonempty lines per selection. Check each size before
  reading and the line count before any vector lookup. Skip the whole file on either limit and alert once. Other files
  can still attach.
- TXT, PDF and XML attach up to seven passages each. Rank by composer text or, if blank, take the first seven without
  embeddings. Pass PDF bytes directly to the parser. Alert and skip only the file whose conversion failed.
- `postChatFile` pins the captured chat across the picker and all PO files. `sendPofile` rechecks its owner after each
  send. It loads a tail window, including when the held window is detached from the tail, without loading older history.
  A PO file downloads once after every entry succeeds. The parser accepts blank lines and EOF as boundaries, preserves
  newlines, and passes the trimmed value of `#. Note =` into the prompt.
- PO translation and DevTool autopilot call `checkServerJobBinding` before each raw append. They append to the captured
  chat before calling `sendChat`. See [Limitations](#limitations) for a later admission refusal.

### Not in `sendChat`

- Input auto-translation (`createInputTranslation`) and suggestions call the tab request layer; the `previewRequest`
  hotkey calls `previewChat("previewPrompt")` for a server preview job. Display translation is a UI concern.
- An OOC question's prompt and answer: [OOC session](ooc-session.md#ooc-question).
- An input hook ([Input hooks](#input-hooks)) uses a tab request on `otherAx` or the hook's model profile.
- `chatLoadInitialPages` and `chatLoadAdditionalPages` size the render window over loaded messages. See the
  [chat screen](chat-screen.md#chat-screen) for `loadPages`.

## State

- `chatStatus.svelte.ts` combines local sends, followed jobs and message locks for per-chat admission (`isChatBusy`).
  `anyLocalSend` is the tab-wide signal for plugin reload deferral and translator cache-only mode. Status also exposes
  [memory health](structured-memory/read.md#the-health-badge), recovery, unseen, and
  [quiet-thread observations](structured-memory/threads.md#standing-list-and-refreshes).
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
- Draft hook results require the same display lifetime and `textRevision`. `runBtwHook` reads both boxes and keeps the
  last successful nonblank answer in `btwResults` across edits and chat switches.

## Coupling

- A change to a send identity or outcome reaches both the local job and [remote send](network-jobs.md#remote-send).
  Changes to retry placement reach the [composer journal](draft-recovery.md#composer-api).
- Job startup and late listener replay share the
  [plugin instance binding](plugin-chat-instances.md#creation-and-binding). The
  [v3 plugin API](plugin-sandbox.md#invariants) owns consent, pinning and the channel guard before its `sendChat`.
- Prompt changes that affect token accounting reach [the final recheck](memory.md#protection-at-the-final-re-check) and
  the [context meter](chat-screen.md#context-meter).

## Invariants

- Address a message write with its `ChatRef` and stable `Message.chatId`. Resolve that id again after an await.
- A send captures its target chat before any await and passes it to the job; the job's prompt and model presets and
  persona are the chat's binding, fixed at its creation (a plugin's `sendChat` inside a hook passes `pluginContext`, so
  the job acts on the hook's chat and preset). Nothing falls back to the tab's selection: a chat whose binding is
  incomplete is not sent, and the server refuses it independently ([chat bindings](chat-metadata.md#chat-binding)).
- Requests, transforms, and plugin contexts derive ids from their captured chat, never current views. A request without
  a chat is a settings-view request, not a send ([LLM requests](llm-requests.md)).
- The reply being generated is locked by its server job: the tab's writes to it are refused by the server and skipped by
  the chat module.
- Retrying a failed send reuses the `userMessageId` only when `createSendDrafts` matches the serialized input. A draft
  send that has yet to be placed back also requires the full snapshot to match. After placement, the sent box and
  ordered attachments determine the match. Continue and both reroll paths take a fresh `requestId` per press.
- The server refuses every generation job for a chat with orphaned lore overrides at admission with 409
  `chatLoreOverrideOrphaned` and `entries: [{ id, name }]`. [`/api/ooc/answer`](ooc-session.md#answer-route-flow)
  refuses the same way.
- The tab refuses first, with the same alert, wherever a send would write the chat before that admission: Send,
  Continue, Reroll, an OOC question, the PO file run, DevTool autopilot, and plugin `sendChat`. The DevTool lore preview
  and token counting do not refuse.
- Requests that are not generation jobs run for such a chat: `/api/llm/request` with a `chatRef` (suggestions, MCP
  AIAccess), the detached memory and translation tasks, and the tab's plugin-provider and WebLLM requests. Most of them
  do not activate lore. Decision: Chat Lore Overrides, [archive](../archived-plan/README.md).
- Lore activation uses the captured chat and owner's lore ([Lore matching](#lore-matching)). The generation job owns
  script stages, prompt budgets, and image captioning ([server generation](server-generation.md)); memory owns its token
  accounting.
- Assembly keeps static, history, memory-card and volatile-memory entries apart. `pushPrompts` merges system entries
  only within one section and never across a `cachePoint`. The latest user turn starts its own entry, so volatile
  Structured Memory lands right before it. With automatic cache points, history entries do not merge at all.
- `db.automaticCachePoint` without a template `cache` card places markers after the final recheck, in template and
  legacy layouts. It marks the last entry of the leading static run unless it is blank, and the last three non-blank
  history entries before the volatile entry or the prompt's end. It never marks a memory entry or an object that
  overlapping ranges share. The provider-side marker cap is in [LLM requests](llm-requests.md#invariants).
- Inlay tags live in chat text while metadata and media live in server resources; removing an inlay does not rewrite
  messages ([inlays](#inlays)).

### Lore matching

`shared/lore/activation.ts` defines matching and flag writes at `searchRows`, `activateLore`, and `LoreBudget`.
Activation drops orphaned overrides; [admission](#invariants) refuses them. Child entries and keep or don't-activate
decorators use matched-entry identities. See `searchMatch` for plain keys and CBS comments. Each activation caches
normalized text and regex results per unchanged row. A failed test ends its query on every pass. `@@inject_replace`
inserts literal text at the first match in a lore entry or prompt card.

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
  for the tab. `pnpm --silent test:agent shared/contextReport.test.ts shared/tests/inputHooks.test.ts` for report and
  hook shapes.
- Server:
  `pnpm --silent test:agent server/src/tests/{promptRunner*,assemble*,promptTail,lore,chatTemplate,postProcess}.test.ts`.
  See [memory](memory.md) for memory jobs.
- `slow`: `pnpm --silent test:agent --tags-filter=slow server/src/tests/{promptRunner*,lore}.test.ts`
  ([slow-test table](test-harness.md#slow-test-table)).
- `e2e`: `e2e/perChatSends.spec.ts`, `e2e/rerollCandidates.spec.ts`, `e2e/chatLoreOverrides.spec.ts`,
  `e2e/chatBinding.spec.ts`.
- `promptRunner*.test.ts` runs the send with real Lua/regex workers, a plugin hook, and a fake provider.
- `mountComposer` in `src/lib/ChatScreens/tests/defaultChatScreenHarness.ts` runs composer suites with real stores,
  controlled clocks, `FakeResourceServer`, fake IndexedDB and Web Locks, and stubbed children.
- Browser checks: `util/playwright/checkServerSend.mjs`, `checkServerJobMatrix.mjs`, `checkSidebarChatStatus.mjs`, and
  `checkStreamingModes.mjs`. `checkJobProtocol.mjs` drives the job client with a real plugin provider
  ([test-harness](test-harness.md)).
- The paste test checks the chat passed to `postChatFile`. A successful upload reaching the mounted attachment list
  lacks coverage.
- Not tested: IME behavior on real devices (Android Korean, desktop Japanese). `checkServerSend.mjs` checks Stop after a
  reload. Stop on a resumed job beside another chat's send lacks a combined check.
- Not tested: the DevTool preview and autopilot beyond `src/lib/SideBars/DevTool.test.ts`; check by hand.
- Not tested: killing the page after job creation but before `composerDrafts.svelte.ts` `beginSend`'s `putComposerSend`
  commits; `DefaultChatScreen.drafts.test.ts` checks recovery only after the handoff is persisted.

## Known Hazards

### Limitations

- A hook prompt fills only `{{slot::content}}`, `{{slot::draft}}`, `{{slot::history::N}}`, and
  `{{slot::historytrans::N}}`, with CBS left literal. The hook editor has no import or export. See the
  [decision in the archive](../archived-plan/README.md) at `00e88ceba`.
- `src/ts/process/chatStatus.svelte.ts` keeps `unseenChatKeys` and `recoveryChatKeys` only in this tab's memory, so
  reloading clears both marks; they are not durable unread or recovery records. Decision: Sidebar Chat Status 4,
  [archive](../archived-plan/README.md).
- Accepted limits of sends in different chats at once (each chat has one local send and one server job; different chats
  of a tab run together). Decision: Per-Chat Send D1 and D6, [archive](../archived-plan/README.md).
  - See [chat activity](server-resources.md#chat-activity) and [last chatted](chat-store.md#last-chatted) for the
    character revision and chat-based ordering.
  - Explicit character effects (memory enable, triggers, Lua setters) patch the character without a character lock:
    simultaneous writes of the same field are last writer wins.
  - `CharEmotion` (`stores.svelte.ts`) is keyed by character, so two chats of one character share its emotion history;
    `stopTTS()` (`tts.ts`) stops every chat's speech; `alertWait`'s single status slot and the legacy `progress` overlay
    (`jobChannel.ts` `progressJobId`) show the newest job.
  - Plugin hooks and providers of one tab stay serialized by the server's per-client channel lane
    (`server-generation.md`): a slow provider in one chat delays another chat's hooks; a queued callback's deadline
    starts at dispatch.
- Unrelated chat edits can enter a later prompt stage. See `refreshChat` and `refreshChatAfterWrite` in
  `server/src/jobs/jobScope.ts`. Decision: that file's header.
- `svelte/store` runs every `writable.set` subscriber through one module-level subscriber queue: a subscriber that
  throws leaves the queue mid-run for the whole page, so later store updates anywhere may not notify. `beginLocalSend`
  (`src/ts/process/localSends.ts`) rolls back its own entry on a throw but cannot repair the queue; no known subscriber
  throws. Decision: Found Issues Clearance Q1 (owner, 2026-11-09): moving `localSends` to `$state` touches every
  consumer for no reproduced defect.
- A reroll's restore cannot see another tab's job that holds no lock yet and was not met at this tab's create: the
  restored replies land while that job runs, like any other edit. Decision: owner, 2026-11-10 (known-issues review),
  together with the live-updates reservation window.
- `disable_ui_prompt` lore decorators fill `disabledUIPrompts`, which nothing consumes. Decision: owner, 2026-11-10
  (known-issues review): upstream has no consumer either; the decorator is accepted and ignored.
- See `renderChatTemplate` in `shared/prompt/chatTemplate.ts` for the synchronous Jinja rendering limit. Decision:
  owner, 2026-11-10 (known-issues review): worker isolation would be designed together with the server CBS thread
  (server-generation).
- A removal reroll (a turn of several replies, or a one-reply turn whose `hello` did not come in time) can lose the
  replies it removes: only this tab's memory holds them from the job's removal until its send brought a reply or the
  restore ran. Leaving the page asks first; a crash, a killed page (a phone may not ask), or a confirmed leave before a
  failed send loses them. Reproduced: finding 6 of the
  [durable data loss audit](../reports/audits/codebase/durable-data-loss-2026-11-18.md). Decision: owner, 2026-11-22: an
  edge case; Removal Reroll retired ([archive](../archived-plan/README.md)).
- The PO translator and DevTool autopilot save their appended user message before the job is created: a refusal only
  admission finds, such as a binding mismatch, leaves it in the transcript, visible and deletable, with the refusal
  shown. A job `input` would run the `input` trigger and `editinput`, which the raw append skips; a remove has no
  refusal outcome. The appends are in `sendPofile` and the autopilot button of `DevTool.svelte`. Decision: Lore Popup
  Through a Fence D5, [archive](../archived-plan/README.md).
- The screen's per-chat reroll history (the bundles of multi-reply tails) is in memory only; a single reply's reroll
  keeps the previous reply as that message's `candidates` on the server. Decision: owner, 2026-11-10 (known-issues
  review).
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

### Gotchas

- The selected chat can hold only a window of its messages (`chatWindow`, [selection](chat-store.md#selection)).
  `reroll` loads the full chat with `ensureFullChatLoaded` before it reads candidates and the turn's tail.
- While `hasNewer` holds, `Chats.svelte` hides the tail-only reroll controls and the screen disables Continue;
  `sendMain` and `sendChatMain` load the authoritative tail before reading its role (`useSayNothing`) or capturing the
  send anchor, and stop without consuming the composer when it cannot load. `Remove subsequent` (`removeFromMessage` in
  `Chat.svelte`) hydrates a windowed chat before capturing the suffix. Draft/BTW history (`runInputHook`) and
  suggestions read held rows or detached server pages and hydrate only when paging cannot supply them. A complete chat
  keeps the synchronous path.
- `ContextMeter.svelte` takes the newest structured report from the held rows only when they prove it newest: with
  `hasNewer`, or with `hasOlder` and no structured report held (a legacy count included), it shows that the report is
  not loaded instead of a figure or "No reply yet". `DevTool.svelte` labels its chat token count "Loaded Messages" while
  the transcript is a window.

- `editChatSync` in `src/ts/storage/chatEdits.ts` applies changes from a detached copy. The async `editChat` is a
  [test helper](chat-store.md#tests). Where both writers changed one field, the edit's value wins. A plugin's whole-chat
  setter prefers the retained baseline from its last read ([whole-chat writers](chat-store.md#whole-chat-writers)).
