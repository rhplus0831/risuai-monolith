# Source comments that the guide audit of 2026-11-27 found out of date

The guide sessions of the [audit](../structure-audit-2026-11-27.md) compared source comments with the code at
`b87c3f84d` while checking the guides. A second reader re-read each comment and its code. This list holds the 45
comments that contradict the code and the 32 that are true but omit a case the guide had to state. Nothing was run, and
no comment was edited. Headings name the guide whose audit found the comment.

## Comments that contradict the code

### assets

- `server/src/routes/assetLifecycle.ts` `module header`: “Unlike ordinary asset reads” implies ordinary reads renew
  leases; `/api/read` and `/api/assets/read` stream without renewal, while direct `/api/asset` display renews
  (`server/src/routes/storage.ts:41-56,578-620,693-695`).

### backup-sync-hub

- `src/ts/drive/backuplocal.ts` `LoadLocalBackup`: it says “existing files are kept,” but `restoreValidated` repairs a
  damaged content-named asset when the archived copy matches its expected bytes
  (`server/src/routes/backups.ts:463,644-659`).
- `src/ts/drive/backuplocal.ts:31` `referencedAssets`: it says the full export includes “every existing asset file”; the
  route adds only resolved regular files within the size limit and records the rest as missing
  (`server/src/routes/backups.ts:351-375`).
- `src/ts/drive/backuplocal.ts:291` `SaveLocalBackup`: it describes “every server asset” as included; the route adds
  only resolved regular files within the size limit and records the rest as missing
  (`server/src/routes/backups.ts:351-375`).

### build-test-platforms

- `util/changedChecks.mjs` `module header`: it says `types --all` does “no git lookup,” but the type-check cache still
  calls `workingTreeFiles` to build Git-backed keys; only changed-path discovery and the owner line are bypassed
  (`util/changedChecks.mjs:252-258,308-313`; `util/typeCheckCache.mjs:33,49-50`).
- `util/docsContracts.mjs` `module header`: it says a directly named file is read “whatever its name,” but direct file
  inputs must have a supported source extension (`util/docsContracts.mjs:379-383`).
- `util/docsBudget.mjs:420` `pathChecker`: it says the path span’s first segment must be a tracked directory; the code
  uses existing root directories and explicit exclusions (`util/docsBudget.mjs:427-435`).
- `util/docsLedger.mjs:86` `isPathSpan`: it says the first segment must be tracked; the selector checks membership in
  the existing root-directory set and explicit exclusions (`util/docsLedger.mjs:90-94,423-427`).

### cbs-rendering

- `src/ts/parser/chatML.ts` `module header`: it says the end token is cut and then the part is trimmed; the code trims
  first and cuts the token second, leaving whitespace before the marker (`src/ts/parser/chatML.ts:51-55`; pinned by
  `src/ts/parser/tests/chatML.test.ts:84-89`).
- `src/lib/ChatScreens/ChatBody.svelte:235`: “flag on” implies a gated capture, but each new render calls
  `captureTransform` and retries reuse the earlier capture; that call returns null when the server path does not apply
  (`src/lib/ChatScreens/ChatBody.svelte:235-236`; `src/ts/parser/transformClient.ts:187-204`).

### chat-pipeline

- `src/lib/SideBars/DevTool.svelte:282`: it says the server chooses group speakers for autopilot, but archived groups
  cannot be selected and generation creation refuses group owners before the occupied-slot check
  (`src/ts/storage/selection.svelte.ts:162-166`; `server/src/jobs/generationJobs.ts:2350-2357`).

### diagnostics

- `shared/diagnostics.ts` `durationMs`: comment says “time in no stage is `durationMs` less the stages”; stage totals
  aggregate retained, rounded spans with a leading null-stage span, while duration uses a separate `Date.now` clock
  (`server/src/jobs/generationJobs.ts:929-931,1777,1815`; `server/src/jobs/jobTiming.ts:32-33,64,70,83-85`;
  `shared/requestHistory.ts:168-185,267-274`).

### global-api

- `src/ts/globalApi.svelte.ts` `createChatCopyName`: comment says a copy name is unique among all character chats; the
  code checks only `activeChatList`, leaving a matching trashed-chat name available (`src/ts/globalApi.svelte.ts:1578`;
  `src/ts/storage/chatStore.svelte.ts:1691-1697`).
- `src/lib/Others/ReloadNotice.svelte` `module header`: comment says Dismiss clears the conflict store; the handler
  advances to the next queued distinct reason and clears only when the queue is empty (`src/ts/alert.ts:272-285`).

### llm-requests

- `server/src/llm/auxOps.ts` `module header`: comment lists memory completions as an auxiliary client caller; the row
  remains registered, but the job's completion request posts directly to OpenAI (`server/src/llm/auxOps.ts:95-101`;
  `server/src/prompt/runner.ts:923-930`).
- `server/src/prompt/memory/host.ts` `completions`: comment describes the client `auxFetchJson` transport; the job host
  posts directly with the stored key, and the detached task host refuses completions
  (`server/src/prompt/runner.ts:923-930`; `server/src/prompt/memory/memoryTaskHost.ts:254`).

### mcp

- `server/src/mcp/jobTools.ts` `CALL_ONLY_IDENTIFIER`: comment says Anthropic dispatches a name it did not offer; the
  request wrapper rejects names outside `arg.tools`, and Anthropic calls that guarded wrapper
  (`server/src/mcp/jobTools.ts:318-324`; `server/src/llm/request.ts:507-516`; `server/src/llm/anthropic.ts:1164-1166`).

### memory

- `src/ts/plugins/apiV3/v3.svelte.ts` `applyPluginCharacter`: comment equates the owner-level `supaMemoryOnCount`
  transition with the sidebar toggle; the sidebar writes the addressed chat and clears only its trim acknowledgement
  (`src/ts/plugins/apiV3/v3.svelte.ts:2314-2327`; `src/ts/storage/chatMemory.svelte.ts:25-27`).

### network-jobs

- `server/src/llm/auxOps.ts` `module header`: comment lists memory completions as an auxiliary client caller; the row
  remains registered, but the job's completion request posts directly to OpenAI (`server/src/llm/auxOps.ts:95-101`;
  `server/src/prompt/runner.ts:923-930`).
- `server/src/prompt/memory/host.ts` `completions`: comment describes the client `auxFetchJson` transport; the job host
  posts directly with the stored key, and the detached task host refuses completions
  (`server/src/prompt/runner.ts:923-930`; `server/src/prompt/memory/memoryTaskHost.ts:254`).
- `src/ts/network/pushNotifications.ts` `startPushNotifications`: comment says the worker message represents a push it
  showed; the worker sends that message before attempting display, including when display later fails
  (`public/sw.js:495,509-516`).
- `src/ts/network/pushNotifications.ts` `risu-push-completion handler`: comment says the worker showed this completion;
  the worker posts the message before display, regardless of display success (`public/sw.js:495,509-516`).

### persistence

- `src/ts/storage/chatSettingsCopy.ts` `chatSettingsCopy`: the comment says “the messages a group chat starts with” are
  supplied by the caller; the function returns `message: []`, and `SideChatList.svelte` attaches
  `openingMessages(owner)` separately before `createChat` (`src/ts/storage/chatSettingsCopy.ts:88`,
  `src/lib/SideBars/SideChatList.svelte:225`).

### plugin-chat-instances

- `src/ts/process/serverCommands.ts` `ownCreation`: the comment infers “this create's own first answer was lost”; replay
  classification actually uses prior uncertainty, ownership, running state, cancellation, and whether there was a prior
  cancel (`src/ts/process/serverCommands.ts:1356`).

### plugin-sandbox

- `src/ts/plugins/apiV3/v3.svelte.ts` `module header`: the comment says selection-dependent calls use `currentContext`
  and otherwise the tab selection; `targetContext` resolves hook context, then a chat instance's fixed target, then tab
  selection (`src/ts/plugins/apiV3/v3.svelte.ts:2925`).
- `src/ts/plugins/apiV3/pluginContext.ts` `module header`: the comment names the API object as stack owner;
  `createPluginInstanceRecord` supplies the opaque `contextOwner` passed to `makeRisuaiAPIV3` and used to key the stack
  (`src/ts/plugins/apiV3/v3.svelte.ts:748, 2911`).

### scripts-triggers

- `src/lib/SideBars/Scripts/RegexData.svelte` `RegexData` header: the comment says literal `<cbs>` expands in the cache
  key regardless of `ableFlag`; `regexScriptCacheKey` calls `parse` only when `ableFlag` is true
  (`shared/scripts/regex.ts:285`).
- `server/src/jobs/runSetup.ts` `moduleTriggers`: the comment includes character Lua triggers, but this collector
  returns only module triggers and copies each module's grant; callers assemble the character triggers
  (`server/src/jobs/runSetup.ts:271`, `server/src/prompt/scripts.ts:78-80`).

### self-host-server

- `server/src/app.ts` `dispose`: the comment puts script-worker disposal before the admitted-handler drain; the chain
  drains operations and finishes diagnostics before disposing script workers (`server/src/app.ts:1320-1332`).
- `Dockerfile` `module header`: the comment says an admitted restore finishes; shutdown aborts a restore before its
  install, while an admitted version-2 archive import is not cancelled by that signal (`server/src/app.ts:714`,
  `server/src/routes/backups.ts:114-117`).
- `server/src/llm/openAI/shared.ts` `getLocalNetworkRequestOptions`: the comment says the server request takes the
  `local_network` route; server transport fetches directly and applies the local deadline from `requestTimeoutMs`
  (`server/src/llm/transport.ts:542`).

### server-generation

- `server/src/jobs/generationJobs.ts` `hydrateJobChat`: the comment says a whole copy is required without an owner
  socket; the predicate requires one only with no baseline, zero sockets, or any socket lacking patch negotiation
  (`server/src/jobs/generationJobs.ts:1716-1721`).

### structured-memory/lifecycle

- `src/ts/process/structuredMemory.svelte.ts` `restoreStructuredMemory` comment says a send-first chat answers
  `restored: false`; the route can answer `fenced` during the send and returns false only for held rows or an empty
  restore request (`server/src/routes/structuredMemory.ts:1709-22`).

### structured-memory/rebuild

- `server/src/routes/structuredMemory.ts` route contract says cost modes are `rebuild|backfill|record`; `isCostMode`
  also accepts `fresh` (`server/src/routes/structuredMemory.ts:285-86, 783-88`).
- `server/src/prompt/memory/memoryTasks.ts` `rebuildWork` comment says the task takes at most `maxWriterWindows`
  windows; the counter increments after a successful staged writer run, while an unreadable window advances the cursor
  without incrementing it (`server/src/prompt/memory/memoryTasks.ts:1454-76`).
- `server/src/prompt/memory/memoryTasks.ts` `createMemoryTasks` rebuild-work comment says the cap is reached after
  `maxWriterWindows` windows; the loop counts recorded writer runs and skips unreadable windows without incrementing
  (`server/src/prompt/memory/memoryTasks.ts:359-72, 1454-76`).

### structured-memory/records

- `server/src/routes/structuredMemory.ts` coverage contract says message sources are carried “as stored”; the route
  applies `storedMemorySources`, which drops malformed entries and normalizes partial anchors
  (`server/src/routes/structuredMemory.ts:603-05, 1074-77`; `shared/structuredMemory.ts:2043-55`).
- `src/ts/process/structuredMemory.svelte.ts` `readStructuredMemoryContents` comment says the read has no record body;
  the contents route reads the newest recorded run’s body to return its language
  (`server/src/routes/structuredMemory.ts:890-900`).
- `src/ts/process/structuredMemory.svelte.ts` `clearStructuredMemory` comment says it removes every record; the route
  removes pages, events, threads, and trashed pages but keeps runs for the Log
  (`server/src/routes/structuredMemory.ts:2096-2111`).

### structured-memory/writer

- `server/src/prompt/memory/structured/writer.ts` `commitWindow` comment says source generation moves only on whole-chat
  replacement or deletion; the invalidation contract also advances it for trash and owner deletion
  (`server/src/data/resourceStore.ts:2893-2907`).
- `server/src/prompt/runner.ts` `handOffMemory` comment names only whole-chat replacement or deletion as
  source-generation changes; the store also invalidates on trash and owner deletion
  (`server/src/data/resourceStore.ts:2893-2907`).

### tokenizers

- `shared/tokenizerChoice.ts` `TokenizerChoice` comment says SentencePiece is used when Google counting “fails”; the
  counter falls back only on a non-200 response, while transport and body-read errors propagate
  (`server/src/prompt/tokens.ts:142-61`).

### translation

- `src/ts/setting/translationSettingsData.ts` history-budget comment says only the server runner builds history; input
  hooks also call `buildTranslatorHistory` with that budget, while the tab translator leaves history slots empty
  (`src/ts/process/inputHooks.ts:34-47`; `shared/translation/historySlots.ts:5-10`).

### ui-theming

- `src/lib/ChatScreens/DefaultChatScreen.svelte` binding comment says “both composers” and that Enter still opens setup;
  all three fields are read-only, and Draft checks `draftSendDisabled` before its send can open setup
  (`src/lib/ChatScreens/DefaultChatScreen.svelte:291-96, 1902-11, 2304-16, 2333-48`).
- `src/lib/ChatScreens/ClosedChatScreen.svelte` module comment says chats open only here or from the sidebar;
  `openPinnedChat` and router `openRoute` also open chat routes (`src/ts/globalApi.svelte.ts:1555-65`;
  `src/ts/router/router.svelte.ts:628-44`).

## Comments that omit a case

### app-shell

- `src/ts/router/router.svelte.ts` `module header`: it omits that archived characters go home and that a trashed member
  falls back to the closed chat or playground in `applyBase` (`src/ts/router/router.svelte.ts:274-284`).
- `src/ts/storage/chatStore.svelte.ts` `selectChat`: it omits that selection accepts only active members
  (`src/ts/storage/chatStore.svelte.ts:3820-3822`).
- `src/ts/bootstrap.ts` `updateErrorHandling`: it omits that error alerts require a non-null object whose target is not
  a Worker, while rejection alerts always forward the reason (`src/ts/bootstrap.ts:443-456`).

### backup-sync-hub

- `src/ts/drive/upstreamBackupClient.ts` `commitAnswerLost`: it omits unreadable JSON from a successful response, which
  throws a `TypeError` and is classified as a possibly lost commit answer
  (`src/ts/drive/upstreamBackupClient.ts:141-145,188-199`).

### characters-modules

- `src/lib/Setting/listedPersona.svelte` `module header`: it omits that the chat-bound picker also closes when its chat
  is in the Trash (`src/lib/Setting/listedPersona.svelte:27-30`).

### chat-store

- `src/ts/storage/chatStore.svelte.ts:1502` `selectedChatId`: it omits that the chosen chat and fallback are active
  chats (`src/ts/storage/chatStore.svelte.ts:1511-1512`).
- `src/ts/storage/chatStore.svelte.ts:3830` `syncSelection`: it omits that the fallback is the first active member
  (`src/ts/storage/chatStore.svelte.ts:3835-3839`).
- `src/ts/storage/chatStore.svelte.ts:1621` `chatMemberPage`: it omits that the returned member ids exclude trashed
  chats (`src/ts/storage/chatStore.svelte.ts:1622-1627`).
- `src/ts/storage/chatStore.svelte.ts:1635` `characterLastChattedAt`: it omits that activity is derived only from active
  chats (`src/ts/storage/chatStore.svelte.ts:1642-1649`).

### draft-recovery

- `src/ts/storage/journalRecovery.ts` `decideChatRecovery`: omits that recovered batch hard-delete replay is legacy; a
  fresh retained-chat batch reaches `useTrash` after remembered-result lookup, while user trash uses the direct
  `/api/chat-trash` client (`server/src/data/chatStore.ts:2300-2314`; `src/ts/checkpoints/chatTrash.ts:42-53`).
- `src/ts/storage/chatStore.svelte.ts` `installRecoveredChat`: omits the legacy status; its install guard still checks
  membership, generation, and the last-chat rule, while fresh batch deletes get `useTrash` and user trash uses the
  direct client (`src/ts/storage/chatStore.svelte.ts:5093-5107`; `server/src/data/chatStore.ts:2300-2314`;
  `src/ts/checkpoints/chatTrash.ts:42-53`).

### live-updates

- `src/ts/storage/resourceSync.svelte.ts` `noteRemoteChanges`: omits the separately applied trash mark and optional
  `rows` readback from its chat contract (`src/ts/storage/resourceSync.svelte.ts:5217-5226`).
- `src/ts/storage/resourceSync.svelte.ts` `reconcileRemote`: omits a verified replay as an input source; the caller
  tries replay and accepts it on a matching digest before falling back to a fetched listing
  (`src/ts/network/eventFeed.ts:392-403`).

### media-aux

- `src/ts/process/tts.ts` `sayTTS`: omits that a 503 without a usable estimate falls through to an HTTP alert containing
  the response body (`src/ts/process/tts.ts:438-455`).

### memory

- `server/src/jobs/jobScope.ts` `memorySettingsFingerprint`: omits optional `ownerInstructions` from Structured Memory
  writer inputs; the helper adds it only while set, preserving the absent-value compatibility rule
  (`server/src/jobs/jobScope.ts:492-499`).
- `server/src/prompt/memory/memoryTasks.ts` `service header`: omits trashed chats from the rebuild-stop persistence
  exceptions; `noteRebuildStop` returns without writing when the chat is trashed
  (`server/src/prompt/memory/memoryTasks.ts:645-660`).

### plugin-sandbox

- `src/ts/storage/pluginStorageStore.svelte.ts` `module header`: the claim that a removed plugin in another tab cannot
  restore deleted data omits that the writing tab must first receive the updated plugin list; the write check reads that
  tab's `settings.plugins` mirror (`src/ts/storage/pluginStorageStore.svelte.ts:247`).

### resource-sync

- `src/ts/bootstrap.ts` `installBootRecords`: the record list does not clearly distinguish required presets from
  optional modules and plugins; `presets` is required, while only modules and plugins default to `[]`
  (`src/ts/bootstrap.ts:265-267`).

### self-host-server

- `server/src/app.ts` `module header`: the route-family summary omits chat trash from tracking and no-store coverage;
  the predicates include it in the tracked resource family and no-store responses
  (`server/src/app.ts:788, 796, 856-858`).
- `server/src/app.ts` `module header`: the route-local body-cap list omits chat trash and message search, though
  `ownLimit` includes both (`server/src/app.ts:890, 896`).

### server-backups

- `server/src/routes/backupsUpstream.ts` `commit-route module comment`: it omits the disk preflight and fresh-TTL
  hand-back on disk shortage, and describes only linking new assets; `restoreValidated` also verifies and repairs
  content-named assets (`server/src/routes/backupsUpstream.ts:478-509`, `server/src/routes/backups.ts:651-660`).

### server-generation

- `server/src/jobs/jobScope.ts` `memorySettingsFingerprint`: the listed Structured Memory inputs omit the owner's
  writer-instruction override, which the projection includes when set (`server/src/jobs/jobScope.ts:438-441`,
  `492-499`).

### server-resources

- `server/src/data/resourceStore.ts` `writeValidatedStore`: the empty snapshot state lists `chatGroups` and
  `chatRestoreFloors` but omits `chatMemoryWrites`; the staged schema creates that job-only table without copying its
  rows (`server/src/data/resourceStore.ts:771`, `server/src/data/chatStore.ts:153, 409`).

### settings-i18n

- `src/lib/Setting/botpreset.svelte` module header: omits that Trash also closes the picker through `isActiveChat`, and
  `pickBinding` independently refuses inactive targets (`src/lib/Setting/botpreset.svelte:88-92`;
  `src/ts/storage/chatBindingPick.ts:20-26`).
- `src/lib/Setting/listedPersona.svelte` module header: omits that Trash also closes the picker; its effect closes
  whenever `isActiveChat(chatRef)` is false (`src/lib/Setting/listedPersona.svelte:27-31`).

### structured-memory/pages

- `src/ts/process/structuredMemory.svelte.ts` `renderMemoryTimeline` comment: omits that a valid greeting citation sorts
  first, including on a greeting-only event (`src/ts/process/structuredMemory.svelte.ts:1890-1900`).

### structured-memory/read

- `server/src/data/memoryStore.ts` `checkMemoryRow` comment: omits that snapshots, checkpoints, and replacements
  preserve non-object source-array entries because the original JSON text is stored verbatim
  (`server/src/data/memoryStore.ts:378-392`).
- `shared/structuredMemory.ts` `coveredMessages` comment: omits that non-object source entries are ignored while valid
  neighboring entries still cover messages (`shared/structuredMemory.ts:1907-11`).
- `server/src/prompt/memory/structured/retrieve.ts` `prepareRetrieval` contract: omits that non-object source entries
  are skipped while valid neighbors still place the event (`server/src/prompt/memory/structured/retrieve.ts:1021-25`).

### structured-memory/records

- `server/src/routes/structuredMemory.ts` records-route contract: omits the optional `sceneBudget=1` read, which uses
  the bound tokenizer for the tagged scene line in the required lane and still returns the record when the estimate is
  unavailable (`server/src/routes/structuredMemory.ts:931-50, 240-56`).

### test-harness

- `util/agentTestScope.mjs` module header: omits this module’s own neutral-path filter and whole-suite fallbacks;
  `changedChecks.mjs` separately resolves bases and filters type-check targets
  (`util/agentTestScope.mjs:8-12, 36-37, 193-204`; `util/changedChecks.mjs:43, 135`).

### translation

- `server/src/translation/runner.ts` `createTranslationRunner` comment: omits that same-result joining requires a
  matching source after display-binding checks; changed-source callers wait and re-enter admission, which checks Trash
  (`server/src/translation/runner.ts:171-83, 474-98`).
