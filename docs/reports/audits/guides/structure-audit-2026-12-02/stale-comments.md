# Source comments that the guide audit of 2026-12-02 found out of date

The guide sessions of the [audit](../structure-audit-2026-12-02.md) compared source comments with the code at
`af26a16c2` while checking the guides. A second reader re-read each comment and its code. This list holds the 29
comments that contradict the code and the 41 that are true but omit a case the guide had to state. Nothing was run, and
no comment was edited. Headings name the guide whose audit found the comment.

## Comments that contradict the code

### app-shell

- `src/App.svelte` `contract comment`: it says `gridOpenStore` opens `GridChars`; the screen is `gridCatalog`, a
  `lazyComponent` of `./lib/Others/GridCatalog.svelte` (`src/App.svelte:10,281-283`). It also leaves out that screens
  and overlays load through `lazyComponent` and that `OocPanel` and `MessageSearch` mount at first open and stay mounted
  (`openedOoc`, `openedMessageSearch`, `src/App.svelte:134-138,421-428`).

### backup-sync-hub

- `server/src/data/upstream/exportDatabase.ts` `module header` and `UpstreamExport.db`: they say
  `encodeUpstreamDatabase` turns the result into `database.risudat`; the production path is `writeUpstreamDatabase`,
  called from `exportStage.ts:42`, and `encodeUpstreamDatabase` has no production caller
  (`server/src/data/upstream/exportDatabase.ts:64,118`; `server/src/data/upstream/risuSave.ts:384,442`).
- `shared/backups.ts` `selectPartialBackupAssets`: it says `server/src/routes/backups.ts` selects from the snapshot it
  archives; the route does not call it, the export-scrub worker does (`server/src/data/exportScrub/worker.ts:40`; the
  route only imports `runExportScrubWorker`, `server/src/routes/backups.ts:18`).

### chat-history

- `server/src/data/chatHistoryStore.ts` `ChatHistoryStore.cleanup` and `oldestUnpinned`: the cleanup doc says the size
  rule deletes the oldest unprotected captures one at a time; the code evicts a computed prefix per batch (`TRIM_BATCH`,
  `batchFreedBytes`, `server/src/data/chatHistoryStore.ts:2000-2070`). The `oldestUnpinned` comment says
  `(createdAt, seq)` order, while the key is `((reason = 'beforeLoss'), createdAt, seq)`
  (`server/src/data/chatHistoryStore.ts:401-410,865-870`).
- `server/src/data/chatHistoryPass.ts` `module header`: it says the free-space estimate is the live database's size
  while a chat has no lineage; the code asks for `2 * (await databaseBytes())` (`server/src/data/chatHistoryPass.ts:217`).
  It also leaves out `requestCleanup` at the run's end (`:397`).

### chat-pipeline

- `src/ts/process/rerollHistory.ts` `module header` and `restoreRerolledReplies`: they say recovery first withdraws an
  unsent removal; since `c7f9f2269` `DefaultChatScreen.svelte` queues no tab-side removal (the tail deletion runs in the
  server reroll job, `rerollByRemoval: true`), so the branch has nothing to withdraw, and `restoreUnsentRemoval` has no
  other production caller (`src/ts/process/rerollHistory.ts:20-21,182-183,201`;
  `src/ts/storage/chatStore.svelte.ts:4591`).

### chat-store

- `src/ts/storage/chatStore.svelte.ts` `module header`: it says each chat is loaded whole, on demand by
  `ensureChatLoaded`; the selected chat opens as a bounded window (`ensureChatWindowLoaded`,
  `src/ts/storage/chatStore.svelte.ts:4102,8971`), `ensureChatLoaded` is the legacy alias of `ensureFullChatLoaded`
  (`:8983-8989`), and a windowed chat refuses whole-chat writes through `assertCompleteChat` (`:5111`).

### chat-transcript

- `src/lib/ChatScreens/Chats.svelte` `lockRowsAboveView`: it lists a far row's size estimate among the growth the lock
  keeps out; the pass iterates only `nearRows` (intersecting rows), so far rows are never locked
  (`src/lib/ChatScreens/Chats.svelte:239-246,259,699-700`).

### diagnostics

- `server/src/data/requestHistory.ts` `module header`: it says a job row stays outside the byte cap; `pruneTo` deletes
  the oldest job rows whose running byte sum passes `maxBytes`, separately from request rows, from `pruneAfterWrite`
  and `pruneNow` (`server/src/data/requestHistory.ts:60,803-825,846,1377`).
- `server/src/diagnostics/journal.ts` `DiagnosticsJournal.listShares`: its doc ("The targets with a copy, newest
  first...") sits above `reconcileShares?()`, so `reconcileShares` carries the wrong comment and `listShares` has none
  (`server/src/diagnostics/journal.ts:159-161`).

### draft-recovery

- `src/ts/storage/recoveryDrafts.svelte.ts` `refresh`: it says an unavailable journal can still offer displaced sends
  from this page; the line keeps view rows with `scope !== "composer"`, and the page-only composer recoveries come from
  `listDrafts`'s `memoryDrafts` (`src/ts/storage/recoveryDrafts.svelte.ts:107-108`;
  `src/ts/storage/draftJournal.ts:1960-1964`).

### llm-requests

- `server/src/llm/util.ts` `toolRetryDelay`: it lists a Gemini overload re-request among the callers; Gemini
  `RESOURCE_EXHAUSTED` returns `failByServerError` to the outer loop, and the Gemini callers are tool follow-ups
  (`server/src/llm/util.ts:20-24`; `server/src/llm/google.ts:678,711,842,1069`).

### media-aux

- `src/ts/process/tts.ts` `sayTTS`: it says the translators get the run's signal and the Hugging Face 503 wait runs on
  the same signal; that loop runs inside `synthesize`, whose `signal` is the shared synthesis signal from
  `sharedSynthesis`, not the run's own (`src/ts/process/tts.ts:399-404,495-497,518-522,722`).

### memory

- `server/src/prompt/memory/supaMemory.ts` `supaMemory`: it says each mode refuses the other's text except that
  `asHyper` starts over from a SupaMemory text; the code refuses that conversion too, answering "Existing SupaMemory
  text is preserved..." (`server/src/prompt/memory/supaMemory.ts:31-32,54-60`).

### persistence

- `src/ts/storage/characterStore.svelte.ts` `replaceCharacterAt` and the admission comment: they say every creator and
  importer goes through `addCharacter` or `replaceCharacterAt`, and mention internal structural replacements; the only
  non-test reference to `replaceCharacterAt` is its definition and that comment, so it is test-only
  (`src/ts/storage/characterStore.svelte.ts:143,371-379`).

### playwright-harness

- `util/agentE2e.mjs` `module header`: it says "See `docs/structure/test-harness.md`"; `docs/structure/ownership.json`
  routes `util/agentE2e.mjs` to `playwright-harness` (`util/agentE2e.mjs:16`; `docs/structure/ownership.json:814`).

### plugin-data-access

- `src/ts/plugins/apiV3/risuai.d.ts` `setCharacterToIndex`: it says new or missing ids create chats; an id the plugin
  read (`knownChatIds` or a taken baseline) that is gone is refused with `chat.<id>.deleted`, and only other ids are
  created (`src/ts/plugins/apiV3/risuai.d.ts:1411-1413`; `src/ts/storage/chatStore.svelte.ts:5485-5490`).

### self-host-server

- `server/src/app.ts` `module header`: it lists "chat-history read/pin/delete/run/export (64 KiB)"; there is no read
  route, and `CHAT_HISTORY_POST_PATHS` is download, restore, pin, delete, run and export
  (`server/src/routes/chatHistory.ts:67-74`). Its no-store list leaves out character trash and the OOC answer
  (`server/src/app.ts:983-985`), and the 16 KiB character-trash cap is unlisted (`server/src/routes/characterTrash.ts:34`)
  (`server/src/app.ts:162-178`). The chat-history session reported the same line.
- `server/src/app.ts` `ownLimit`: it says "Only those five chat history paths" and lists five bodies against six paths;
  the character-trash POSTs (`CHARACTER_TRASH_PATH/`) are in `ownLimit` but not in its list
  (`server/src/app.ts:993-1002,1023,1029`).
- `server/src/data/assetLifecycle.ts` `sweep`: it says "User-started deletion, never maintenance"; `tick` calls `sweep`
  for automatic reclamation when `autoSweep !== false` (`server/src/data/assetLifecycle.ts:1310,1655-1672`).

### server-resources

- `server/src/routes/resources.ts` `read route` and `module header`: they say the budget applies only with
  `continue: true` and that otherwise everything is read; the route uses `readRefsWithinBudget` also when
  `chatWindows.length > 0`, and the body and answer lists leave out `chatWindows` and `chatSummaries`
  (`server/src/routes/resources.ts:58,204-216,226-228,360-363`).
- `server/src/data/resourceStore.ts` `readRefsWithinBudget`: it says the route opts into this method only for
  `continue: true`, which the same condition contradicts, and its group-order list leaves out `chatWindows` (windows are
  grouped at `:3066`) (`server/src/data/resourceStore.ts:2991,3009`).

### structured-memory--pages

- `server/src/prompt/memory/structured/pages.ts` `module header`: it says a person's create makes a note whose title
  cannot match another live note and that other page types do not compete; `applyPageTool`'s `create` takes
  `tool.type ?? "note"` and refuses a name another live page of that type goes by
  (`server/src/prompt/memory/structured/pages.ts:62-64,1538-1543`).

### structured-memory--records

- `server/src/data/chatStore.ts` `MEMORY_CHAPTERS_SQL`: it says restore walks only the record tables in the memory
  group, even when the source database also holds chapters; `walkMemorySnapshot` hands chapters over by `seq` first
  (`server/src/data/chatStore.ts:363-364`; `server/src/data/memoryStore.ts:152`).

### structured-memory--writer

- `server/src/prompt/memory/memoryTasks.ts` `createMemoryTasks`: its Ends list leaves out the `done` reasons
  `repairGap` and `usageLogFailed` and their precedence (warming failure, then repair gap, then, only at the end, usage
  log failure; `windowsLeft` only when no reason is set), and "Its outcome never changes the recording's terminal" is
  contradicted by `usageLogFailed`, which sets a reason and an error on the `done` terminal
  (`server/src/prompt/memory/memoryTasks.ts:361-363,388,1296,1300,1316`).
- `server/src/data/memoryStore.ts` `pruneRunPrompts`: it says it strips runs that `keptPromptRunIds` does not keep;
  the code keeps the `latestRetry` id and the `selectRunsHoldingPrompts` set, and `keptPromptRunIds` has no production
  caller; the same wording is at `:484` and `:1404` (`server/src/data/memoryStore.ts:580,799,804-805`).

### translation

- `server/src/translation/runner.ts` `module header`: it says `shared/translation/pipeline.ts` runs chunks
  sequentially; `translateProtectingLines` groups chunks into framed batches of up to 6000 characters, one request per
  batch with a per-chunk fallback, the batches one after another (`server/src/translation/runner.ts:38-41`;
  `shared/translation/pipeline.ts:282-341`).

### ui-theming

- `src/ts/gui/dialogLayers.ts` `dialogLayerZ`: the comment "The topmost open chat dialog or picker list, following
  their mount order ..." describes `topBindingLayer`, not the constant it sits on, and `dialogLayerZ` and
  `alertLayerZIndex` have no comment (`src/ts/gui/dialogLayers.ts:26-29,41-45,79`).
- `src/styles.css` `screenshot selection`: it says the screen writes the selected rows' rule by key; rows carry
  `data-screenshot-selected` (from `readScreenshotSelection`) and the rule is
  `.screenshot-selecting .risu-chat[data-screenshot-selected="true"]` (`src/styles.css:652-653,672`;
  `src/lib/ChatScreens/Chat.svelte:2671`).

## Comments that omit a case

### app-shell

- `src/ts/hotkey.ts` `initHotkey`: it leaves out that the window capture listener also closes the popup editor,
  answers an alert, and stops repeated Escapes, and has no line for the `editorNavigationBlocked` gate. Its bullet that
  an auto-repeated Escape does not answer the lore budget stop dialog is true in outcome, but window capture stops the
  `ev.repeat` case first, so the document handler's check is dead (`src/ts/hotkey.ts:76-102,174,205`).
- `src/ts/popupEditorSession.svelte.ts` `module header`: there is none. Nothing states the opener protocol (`closed`
  result, `canApplyPopupEditorResult`, `finishPopupEditorSession`) or the close reasons, and `closePopupEditorSession`
  has no doc (`src/ts/popupEditorSession.svelte.ts:169`). `openPopupEditorSession`, marked "Legacy callers" (`:151`),
  has no production caller beyond the `stores.svelte.ts` re-export (`src/ts/stores.svelte.ts:58`) and the mock.

### assets

- `src/ts/globalApi.svelte.ts` `getFileSrc` and `fileSources`: they leave out the 256-entry and 64 MiB LRU
  (`PINNED_BLOB_LIMIT`, `PINNED_BLOB_BYTE_LIMIT`) and that a blob over 64 MiB is not retained; `retainPinnedBlob` and
  `trimPinnedBlobs` have no comment (`src/ts/globalApi.svelte.ts:161-162,479-483`).
- `src/ts/globalApi.svelte.ts` `getThumbSrc`: the one-line comment is true but leaves out the direct-mode
  `?w=<size>&v=` URL, that a controlled non-direct worker or a non-`assets/` path returns the full image through
  `getFileSrc`, the `thumbnailSources` entry that lives until `invalidateWorkerFileSources` at controller loss, and the
  `getFileSrc` fallback on a failed variant (`src/ts/globalApi.svelte.ts:291-297,316-322`).

### build-test-platforms

- `vite.config.ts` `optimizeDeps` and `boundedImageResources`: no comment explains either; nothing says the plugin
  redirects html-to-image's `dataurl` module to `htmlToImageDataUrl.ts` or why prebundling must be skipped for that
  redirect to apply (`vite.config.ts:18-27,40`).

### cbs-rendering

- `src/ts/parser/parser.svelte.ts` `renderMarkdown`: it leaves out that `$$...$$` also stays as written while KaTeX has
  not loaded (`if (!katex) return match`; the load starts with `void loadMath(data)`)
  (`src/ts/parser/parser.svelte.ts:219-223,229,231`).
- `src/ts/parser/parser.svelte.ts` `module header`: on CSS caching it leaves out that style text without CBS markers is
  cached by its source in `literalStyleSources` and skips CBS; `decodeStyleContent`'s doc does not say so either
  (`src/ts/parser/parser.svelte.ts:73-74,1510-1531`).

### chat-history

- `server/src/data/chatHistoryStore.ts` `module header`: it leaves out that the size rule evicts `beforeLoss` captures
  last (`server/src/data/chatHistoryStore.ts:94-100,866-870`).
- `server/src/data/chatHistoryLoss.ts` `module header`: it leaves out `admit`/`hasHeadroom` (a silent skip) and
  `afterCapture` (called when the examine did not fail or answer unavailable), both declared in the options
  (`server/src/data/chatHistoryLoss.ts:29-30,103,105`).
- `server/src/data/resourceStore.ts` `beforeChatLoss` option: it leaves out `changeCharacterTrash("delete")`, which
  calls `chatTables.deleteCharacter`, whose loop invokes the hook per chat (`server/src/data/resourceStore.ts:961-968,3425`;
  `server/src/data/chatStore.ts:4033`).
- `src/lib/Setting/Pages/Storage/StorageChatHistory.svelte` `panel header`: it leaves out the 100-row window
  (`ROWS_PER_WINDOW`) and its Previous and Next controls
  (`src/lib/Setting/Pages/Storage/StorageChatHistory.svelte:30-50,58,427-432`).
- `src/lib/Others/ChatHistoryDialog.svelte` `header`: it mentions only that refreshes are bounded to the initial two
  pages, not the `ROWS_PER_WINDOW` window and its paging controls (`src/lib/Others/ChatHistoryDialog.svelte:25,40,323-332`).

### chat-transcript

- `src/lib/ChatScreens/Chats.svelte` `whenRendered`: it says it settles once every mounted row has rendered; it leaves
  out the `targetIndex` parameter, with which it awaits only the row at that index
  (`src/lib/ChatScreens/Chats.svelte:1307-1310,1321-1325`).

### diagnostics

- `server/src/diagnostics/journal.ts` `createDiagnosticsJournal`: its header leaves out `sweepTemps` for report temp
  files and the `reconcileShares` pass at creation (`server/src/diagnostics/journal.ts:231-300,754-755,833,1123`).

### global-api

- `src/ts/alertQueue.ts` `module header`: it leaves out `registerAlertLayer`, `parentAlertForElement` (only a handle in
  `visibleHandles` counts), `onVisibleAlertRemoval` (synchronous listeners before the controls are destroyed) and
  `visibleHandle` (`src/ts/alertQueue.ts:5-14,44-53,88,283`).

### live-update-feed

- `server/src/data/chatStore.ts` `chatFeedChange` and `ChatFeedPayloads`: "Metadata is whole in a patch" leaves out
  that for a targeted metadata group the whole metadata (`stored`) is withheld when the chat's bytes exceed
  `SMALL_FEED_PATCH_BYTES` (`server/src/data/chatStore.ts:585-603,2343-2354,3606-3611`).
- `server/src/data/resourceStore.ts` `listChanges`: it says retained payloads accompany only keys written once in this
  interval; a chat key written more than once keeps the last write's `summary` and `trashedAt`, and only the
  base-dependent bodies need a single write (`server/src/data/resourceStore.ts:3233,3262-3274`).

### live-updates

- `src/ts/network/eventFeed.ts` `module header` and `seedEventFeedFromBoot`: the header leaves out the boot seed and
  that a digest-matching replay forwards payload hints to `reconcileRemote`; the `seedEventFeedFromBoot` comment reads
  as the production boot hook, but its only callers are tests and mocks (production boot uses `takeBootEventFeedSeed`)
  (`src/ts/network/eventFeed.ts:29,49-87,209,455-456`).

### memory

- `server/src/prompt/transformers.ts` `module header`: it covers the queue, timeout and idle limits but leaves out
  `maxCacheBytes` (`RISU_TRANSFORMERS_MAX_CACHE_BYTES`) and the model-cache eviction
  (`server/src/prompt/transformers.ts:12-33,247-261,322`).

### network-jobs

- `src/ts/network/jobChannel.ts` `module header`: its barrier bullet leaves out the batched `readRefs` of other
  receipts the tab does not hold, read under `BARRIER_READ_DEADLINE_MS` with "The callback's record read timed out";
  the constant's comment still says "the barrier's chat read" though it also bounds that read
  (`src/ts/network/jobChannel.ts:108-117,169,672-686`).

### plugin-sandbox

- `src/ts/plugins/apiV3/runtime.ts` `module header`: there is none. The dynamic-import-only rule for `v3.svelte.ts` and
  the idle fallback (`removeOrphanPluginPermissionGrants` when the runtime is not loaded) are written nowhere in code,
  and the `plugins.svelte.ts` header says only that entries run through `v3.svelte.ts` in iframes
  (`src/ts/plugins/apiV3/runtime.ts:51-53`; `src/ts/plugins/plugins.svelte.ts:34-42`).

### scripts-triggers

- `src/lib/SideBars/Scripts/TriggerV2List.svelte` `module comment`: it leaves out `opensBlock` and `affectedBlockEnd`,
  which the copy, delete and move paths and the save-time closing use; a block type missing from `opensBlock` gets no
  `v2EndIndent` (`src/lib/SideBars/Scripts/TriggerV2List.svelte:33-36,213,217,324`).
- `server/src/lua/bindings.ts` `applyGlobalLoreChange`: it says only that legacy entries without ids require an
  unchanged index; it leaves out the id rule: the id must match exactly one entry, a remove needs the entry deep-equal
  to `before`, and each set field must be at its `before` or new value (`server/src/lua/bindings.ts:167,176-190`).

### self-host-server

- `server/src/app.ts` `no-store middleware`: it leaves out character trash and the OOC answer, which the `finally`
  marks `no-store` (`server/src/app.ts:952-954,983-985`).
- `server/src/data/assetLifecycle.ts` `remark`: it says the pass reads the chat history's whole text; unless `full`, it
  reads the history only when `historyChanged` and with candidate needles
  (`server/src/data/assetLifecycle.ts:1249,1285-1296`).
- `server/src/routes/storage.ts` `module header`: "POST /api/write takes raw bytes" leaves out that the body is hashed
  incrementally (`contentNameHash`) into `save/.tmp` before the maintenance gate and the key locks; it also leaves out
  that a `v` other than `THUMBNAIL_VERSION` gets `private, no-cache` and that a malformed `v` is 400
  (`server/src/routes/storage.ts:45,671-675,732,870-880`).
- `server/src/data/assetLifecycle.ts` `trackUncommittedAssets`: it leaves out that `failedImports` is write-only; rows
  are inserted and deleted by a complete scan and no code reads them, so "a complete scan starts its ordinary grace"
  describes nothing the table causes (`server/src/data/assetLifecycle.ts:422,1221-1222,1698,1701`).

### server-backups

- `server/src/routes/backups.ts` `POST /api/backups/:id/restore`: "→ { epoch }" leaves out `omittedStagedRebuilds`
  when nonzero (`server/src/routes/backups.ts:193,282`).
- `server/src/routes/backupsUpstream.ts` `registerUpstreamImportRoutes`: the commit answer is listed as
  `{ epoch, assetsWritten, assetsSkipped, selection }`; it leaves out `omittedStagedRebuilds`, which `restoreValidated`
  adds when nonzero (`server/src/routes/backupsUpstream.ts:204,430`; `server/src/routes/backups.ts:721`).

### server-generation

- `server/src/jobs/generationJobs.ts` `handleUpgrade`: it leaves out `meta=fields`, `records=receipt` and
  `chatRevision`, which are parsed (`server/src/jobs/generationJobs.ts:3011-3019,3100-3102`).

### server-resources

- `server/src/data/chatStore.ts` `writeChatMeta`: "the one writer of `chats.meta` on a live write" leaves out that
  `openChatSchema` also runs `UPDATE chats SET meta = ?, revision = revision + 1` for reroll recovery at open
  (`server/src/data/chatStore.ts:1549-1561,2133`).

### structured-memory--pages

- `server/src/routes/structuredMemory.ts` `package route`: "the chat's pages followed by its events" leaves out that
  `includeTrash=1` adds the trashed pages (`server/src/routes/structuredMemory.ts:664-666,1109`).

### structured-memory--projection

- `server/src/data/resourceStore.ts` `overlaysMemoryProjection`: "has whole chats to answer" is true but leaves out
  that `chatWindows` and `chatRows` are deliberately not counted; the function reads only `chats` and
  `chatCollections` (`server/src/data/resourceStore.ts:1824-1826`).

### structured-memory--records

- `server/src/routes/structuredMemory.ts` `route header`: it leaves out `direction` and `limit` on coverage and story,
  `ids` on story, `view=summary` on `/runs`, `GET .../runs/:runId`, and `includeTrash=1` on `/package`
  (`server/src/routes/structuredMemory.ts:351-360,664-711,1200,1303,1329`).

### structured-memory--threads

- `server/src/routes/structuredMemory.ts` `route header`: it documents `/threads?cursor=N&revision=R` only; it leaves
  out the `ids` form (up to 20, one round with `next: null`, 400 beyond) and the `/story?ids=` form (up to 200)
  (`server/src/routes/structuredMemory.ts:707,1199-1203,1340-1350`).
- `src/ts/process/chatStatus.svelte.ts` `QUIET_CHAT_LIMIT` and `QUIET_REPORT_LOOKBACK`: no comment; the lookback caps
  `earlierReportIds` at 256 report carriers walked back from the anchor, and the chat limit evicts older chats' quiet
  knowledge except the open chat's (`src/ts/process/chatStatus.svelte.ts:329-330,350-354,362`).

### structured-memory--writer

- `server/src/prompt/memory/structured/writer.ts` `module header`: its Warming bullet says the sections an event changed
  are embedded after the recorded commit; it leaves out that rebuild and backfill windows pass `[]` as section texts
  (`server/src/prompt/memory/structured/writer.ts:178-179,1506-1510`).

### test-harness

- `src/ts/process/files/htmlToImageDataUrl.ts` `module comment`: "Vite routes html-to-image resource reads here"
  leaves out that Vitest has a second, identical `boundedImageResources` plugin that must match; neither copy is
  commented (`src/ts/process/files/htmlToImageDataUrl.ts:3`; `vitest.config.ts:8`; `vite.config.ts:18`).

### tokenizers

- `server/src/prompt/tokenizers/workerHost.ts` `module header` and `sharedCall`: "Aborting removes a queued call ...
  stops its thread" leaves out that identical concurrent `count` and `encode` calls share one lane call (`inFlight`,
  keyed by op, family and text) that is aborted only when `waiters` reaches 0; `sharedCall` has no doc
  (`server/src/prompt/tokenizers/workerHost.ts:5-16,264,268-300`).
- `server/src/routes/tokens.ts` `registerTokenRoutes`: "removes queued local work, stops a running long worker, or
  drops a running ordinary worker's answer" leaves out "once its last caller leaves" for local calls, which only the
  Google count sentence says (`server/src/routes/tokens.ts:47-49`).

### translation

- `src/ts/translator/storedTranslation.svelte.ts` `saveStoredTranslationEdit`: it leaves out the
  `options.expectTranslation` fence (default `edit.base`), whose mismatch makes `setMessageTranslation` refuse and the
  function alert and return false (`src/ts/translator/storedTranslation.svelte.ts:367-374,395`).
