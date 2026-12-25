# Translation: Providers, the LLM Translator, Presets, Server and Stored Translation, Bilingual Display

## Scope

Owns providers, translator presets and `.risutl`, the LLM pipeline, `edittrans`, caches and global and chat settings.

- [Stored messages](#stored-request-and-refresh) use the server runner and `Message.translation`. Start here for
  [send hand-off](#send-hand-off), hand edits and [bilingual rows](#bilingual-rendering).
- [Rendered translation](#rendered-translation) runs `translateHTML` in the tab for chat rows and translated HTML
  exports. [Message rendering](cbs-rendering/display.md) owns Markdown and sanitization.
- [Input translation](#input-translation) shares providers with renders.
  [Chat pipeline](chat-pipeline.md#composer-and-drafts) owns composer state and Send. [Media](media-aux.md) owns TTS and
  the translation playground.

For model routing see [model preset slots](llm-requests.md#model-preset-slots). For the settings registry and UI
language see [settings-i18n](settings-i18n.md).

## Files

### Translator

- `src/ts/translator/translator.ts`: tab providers and rendered translation; `translate`, `runTranslator`,
  `translateMain`, `memoryTranslationContext`, `translateVox`, `isExpTranslator`, `translateHTML`,
  `applyEdittransRegex`, `applyEdittransToStoredTranslation`, `translateUnbatchedLines`. See `runTranslator` for the
  snapshot and chunk contract: LLM chunks go through `translateProtectingLines` batching, while non-LLM providers use
  `translateUnbatchedLines`. See `fetchTranslationProvider` for per-fetch deadlines, and `translateHTML` for traversal,
  cancellation, and publication.
- `translateMain` decides keyed DeepL and DeepLX with `auxSecretSet("deeplOptions.key")` and
  `auxSecretSet("deeplXOptions.token")`. The tab holds no key. A keyed request goes through
  `auxiliaryTranslationTransport` to the `deepl-translate`, `deepl-free-translate` or `deeplx-translate`
  [auxiliary operation](network-jobs.md#auxiliary-credentials) under the same deadline; the server adds the key, and the
  DeepLX URL comes from `resolveDeepLXTarget`. Without a key, DeepL uses `globalFetch` and DeepLX keeps the direct
  `plainFetchForce` request.
- `translateHTML` flattens combineTranslation paragraphs with `getNodetextToSentence` in `src/ts/util.ts`
  ([global-api](global-api.md#utilts)).
- `src/ts/characters.ts`: chat export consumer of `translateHTML` (`exportChat`).
- `server/src/data/normalize/memoryTranslateMedia.ts`: persisted translator normalization;
  `normalizeMemoryTranslateMedia` documents the `bergamot` migration.

### LLM translation

- `src/ts/translator/translator.ts`: LLM adapter and browser cache; `translateLLM`, `llmTranslationContext`,
  `getCurrentTranslatorPreset`, `llmTranslationCacheKey`, `readLLMCacheEntry`, `writeLLMCacheEntry`, `getLLMCache`,
  `searchLLMCache`, `exportLLMCacheAsJSON`, `importLLMCacheFromJSON`, `clearLLMCache`. See `translateLLM` for style
  placeholders and LLM step routing.
- `shared/translation/hash.ts`: stored-source and cache-context hashing; `translationSourceHash`.

### Presets and `.risutl`

- `src/ts/translator/presets.ts`: selection adapter and cross-user `.risutl` codec;
  `getCurrentTranslatorPresetFromState`, `encodeTranslatorPresetFile`, `decodeTranslatorPresetFile`,
  `getTranslatorPresetDownloadName`, `translatorPresetFileExtension`, `translatorPresetImportExtensions`.
- `shared/translatorPresets.ts`: preset creation, normalization and validation; `createTranslatorPreset`,
  `createTranslatorStep`, `normalizeTranslatorSteps`, `isTranslatorPreset`, `defaultTranslatorPrompt`,
  `TRANSLATOR_PRESET_MAX_STEPS`.
- `shared/settings.ts`: persisted preset and step types; `TranslatorPreset`, `TranslatorStep`, `TranslatorStepModel`.

### Server translation

- `server/src/translation/runner.ts`: detached stored-message translator; `createTranslationRunner`, `handOff`,
  `cancel`, `snapshot`, `TRANSLATION_DEADLINE_MS`, `MAX_RUNNING_TRANSLATIONS`. The `createTranslationRunner` contract
  owns admission, lifetime/write fencing, and detached request restrictions; consult it before changing provider or
  plugin integration.
- `server/src/routes/translate.ts`: authenticated HTTP boundary, the POST and the cancel `DELETE`;
  `registerTranslateRoutes` ([server-generation](server-generation.md)).
- `shared/translation/route.ts`: tab/server request and answer contract; `TRANSLATE_MESSAGE_PATH`,
  `translateMessageCancelPath`, `TranslateMessageBody`, `TranslateMessageAnswer`, `TranslateCancelAnswer`,
  `isTranslateMessageAnswer`.

### Stored translation

- `src/ts/translator/chatTranslation.svelte.ts`: tab chat settings and preset resolution; `chatTranslationSettings`,
  `chatAutoTranslate`, `chatTranslatorPreset`, `currentTranslatorPreset`, `globalTranslatorPreset`,
  `setChatTranslationSettings`, `initialChatTranslation`, `importedChatTranslation`.
- `shared/translation/chatSettings.ts`: shared chat-list fields, defaults and preset fallback;
  `CHAT_TRANSLATION_FIELD_TYPES`, `readChatTranslationSettings`, `resolveTranslatorPreset`, `selectedTranslatorPreset`.
- `src/ts/translator/translationSlots.ts`: `createTranslationSlots` creates separate FIFO queues for rendered producers
  and stored requests in the tab.
- `src/ts/translator/storedTranslation.svelte.ts`: tab requests, display choices and edit sessions;
  `usesStoredTranslation`, `freshTranslation`, `heldMessage`, `requestStoredTranslation`, `followStoredTranslations`,
  `isStoredTranslationPending`, `storedTranslationStatus`, `activeStoredTranslations`, `cancelStoredTranslation`,
  `dismissStoredTranslationFailure`, `storedTranslationChoice`, `setStoredTranslationChoice`,
  `beginStoredTranslationEdit`, `saveStoredTranslationEdit`.
- `src/ts/translator/translationRuns.svelte.ts`: the server's runs from the feed; `replaceTranslationRuns`,
  `noteTranslationFrame`, `resetTranslationRuns`, `translationRunFor`, `runningTranslationRuns`, `onTranslationRunEnd`.
- `src/ts/translator/translationBusy.svelte.ts`: `delayedBusySince` holds a busy indicator back for
  `TRANSLATION_BUSY_DELAY_MS` (300 ms), and `registerRenderedTranslation` / `runningRenderedTranslations` report active
  rendered-path message translations to the floating progress window.
- `shared/translation/messageTranslation.ts`: stored-record validation and freshness; `isMessageTranslation`,
  `storedTranslation`, `dropInvalidTranslation`.

### Chat row on the stored path

- `src/lib/ChatScreens/Chat.svelte`: row display and translation controls; `storedPath`, `storedWanted`,
  `displayMessage`, `toggleStoredTranslation`, `requestRetranslation`, `getTranslationPartialEditContext`,
  `savePartialTranslation`.
- `src/lib/ChatScreens/ChatBody.svelte`: translation rendering; `markParsing`, `storedPath`, `storedTranslationShown`,
  `shownBody`.
- `src/lib/ChatScreens/TranslationStatus.svelte`: the status line on both paths, after `bodyRoot` and outside it. When
  `settings.ui.generationProgressWindow` is on, in-progress states (`waiting`/`running`) move to
  `GenerationProgressWindow.svelte` and the row keeps only `failed` (with Retry and dismiss); when the window is off,
  the row falls back to showing in-progress states inline too (with Cancel on the stored path). `Chat.svelte` passes
  `translationStatus`, `retryStoredTranslation` and, on the stored path only, a Cancel that calls
  `cancelStoredTranslation`.
- `src/lib/ChatScreens/PartialEditController.svelte`: partial-edit dispatch and draft retention; `translatedView`,
  `saveTranslation`, `writeTranslation`.

### Bilingual display

- `src/ts/translator/bilingualInterleave.ts`: positional Markdown pairing and rendered-pair pruning;
  `bilingualInterleave`, `BilingualInterleaveOptions`, `BILINGUAL_PAIR_CLASS`, `BILINGUAL_MUTED_CLASS`,
  `pruneEmptyBilingualPairs`, `pruneEmptyBilingualPairsIn`.
- `src/ts/parser/sentenceBreaks.ts`: `insertSentenceParagraphBreaks` groups sentences before pairing. It keeps quotes
  and Markdown emphasis together within a line.
- `src/styles.css`: bilingual wrapper styling under `.chattext`; `x-risu-bilingual-muted`.

### Translator pipeline and slots

- `shared/translation/pipeline.ts`: shared prompt/step execution and line protection; `translatorStepsToRun`,
  `fillTranslatorSlots`, `translatorHistorySlotCounts`, `buildTranslatorStepMessages`, `parseTranslatorChatML`,
  `stripTranslatorReasoning`, `translatorPipelineSignature`, `runTranslatorPipeline`, `isProtectedTranslationLine`,
  `translateProtectingLines`.
- The server runner and `runTranslator` batch LLM chunks around protected lines and the source's own reasoning blocks,
  which stay in the result as they are, unless Send Text As-Is is on. See `translateProtectingLines` for bounds and
  per-chunk fallback on bad or blank frames. The LLM branch of `translateHTML` always takes the whole input. Send Text
  As-Is bypasses its style placeholders.
- Batches are planned to fit the Translation Response Size of the last step that runs. When a token limit still cuts a
  batch's answer off, nothing of it is used and each of its chunks is requested alone. An earlier step's notes hold no
  chunk, so the run goes on with cut off ones. A single chunk or a whole input that was cut off ends the run with an
  error that names the step and its Translation Response Size.
- `shared/translation/historySlots.ts`: bounded source/translation history; `translatorHistoryCount`,
  `translatorHistoryMaxTokens`, `collectTranslatorHistory`, `translatorHistoryBlock`, `buildTranslatorHistory`. See
  [Coupling](#coupling) for the history consumers.

### Settings

- `src/lib/Setting/Pages/Translation/TranslatorPresetSettings.svelte`: global preset list and selection editor;
  `current`, `addStep`, `setSendTextAsIs`, `setExcludeThoughts`.
- `src/lib/Setting/Pages/Translation/TranslatorStepEditor.svelte`: per-step controls and drafts; `liveStep`, `setName`,
  `setModel`, `setMaxResponse`, `setOutputKey`, `move`, `remove`, `missingProfileId`.
- `src/ts/storage/collectionStore.svelte.ts`: model-profile deletion dependencies; `translatorPresetsUsingModelProfile`
  lists translator presets with a step on the deleted profile.
- `src/lib/Setting/Pages/TranslationSettings.svelte`: Translation page composition; `translationSettingsHeader`,
  `translationSettingsSections`. The page is `/settings/translation` (`TRANSLATION_SETTINGS_MENU`).
- `src/ts/setting/translationSettingsData.ts`: `translationSettingsItems` defines controls and visibility conditions,
  and `translationSettingsSections` places them on the page. The DeepL key and DeepLX token are `credential` items on
  the `secrets` record ([credential renderers](settings-i18n.md#renderers-and-credential-links)).
- `src/lib/SideBars/ChatTranslationPanel.svelte`: chat settings editor. See `OpenChatPanel` for the target-language
  gate.

## Flows

### Rendered translation

- `ChatBody` leaves rendered-path streaming text untranslated. See `markParsing` for the order of `ParseMarkdown`,
  `translateHTML` and `postTranslationParse`, including `legacyTranslation`, `translateBeforeHTMLFormatting`, and the
  `autoTranslateCachedOnly` probe. Automatic cache-only renders use a cached LLM result or return the input, even if a
  producer is in flight. A user-controlled translation can still run the provider.
- With [stored translations](#stored-translation) on, `exportChat` shows each message's fresh one in the current target
  language, or the typed `original`, and asks only for the other messages and the greeting.
- `exportChat` passes the exported chat, owner lifetime and optional transform with its parsed text. With a transform,
  combined paragraphs run `editdisplay` on the chat owner. `renderedLLMContext` uses that chat's translator preset, card
  note and [display ids](chat-metadata.md#chat-binding). Its `ChatlessRequestIds` keep tab hooks, MCP tools and CBS
  callbacks on that chat, including before its first save. The server request carries the IDs without a `chatRef`.
- See `translateHTML` for how combined paragraphs re-enter `serverProcessScript` as `editdisplay` with target
  `translation`, then go through Markdown before `edittrans`. Mounted rows pass an index getter so `edittrans` CBS uses
  the current held offset after paging during translation.
- The full and partial editors in `Chat.svelte` keep the key returned by `getTranslationCacheKey` for their write. The
  partial one keeps another tab's text. See [message editor drafts](chat-transcript.md#message-editors) for reply
  identity, retention and the full editor's overwrite notice.
- After style placeholder restoration, `translateLLM` treats a blank result for nonblank pipeline input as an
  `EmptyTranslationError`. It alerts, returns the original input and skips cache publication.
- Nothing is cached for a text that a token limit cut off. `translator.ts` remembers it in the page
  (`cutOffTranslations`) with the settings that decide its request, so a redrawn row or a remounted suggestion strip
  keeps the source without a request or a message. The Translate button, Retranslate and a changed setting request it
  again.
- Retranslate replaces only the text its question was about (`shownTranslation`). `translateLLM` compares the stored one
  before the request and any write, and keeps another tab's. The memory window asks too if one is stored.
- `playMessageOnTranslateEnd` plays audio once per rendered LLM result, also when rows share it. Cache hits and failures
  stay silent.
- The toggle spinner and a running status line appear once `ChatBody`'s `translating` has lasted 300 ms
  (`delayedBusySince`), since cached results and cache-only probes flip it briefly. The time counts from the flip.

### Stored request and refresh

1. `requestStoredTranslation` in `src/ts/translator/storedTranslation.svelte.ts` shares one request per message in the
   tab. `runRequest` checks [withheld plugins](plugin-sandbox.md#off-on-this-device) through `auxRequestRefusal` at
   entry and just before dispatch, including on follows. This gates the tab's POST. The detached server run can
   continue, with a readable result.
2. A manual request captures `chatDisplayIds` and the source hash. An unforced request for a hand-edited translation
   (`edited: true`) whose source changed asks `translationReplaceEdited` and continues as forced only on consent.
3. It then saves all pending changes through [`flushResources`](resource-sync.md#flushresources), as the POST needs
   committed text. After 30 seconds `waitForResourceFlush` stops the request, not the shared save. Generation locks
   (`GenerationBlockedError`), discarded chat work and refused chat or chat-order drafts also stop the request.
4. Manual requests after saving and tab follows share a FIFO queue. Each tab admits two at a time to leave room for
   other HTTP/1.1 traffic. The 21-minute deadline covers queueing, authentication and the response body. Expired
   requests leave the queue. Reading the answer releases the slot before confirmation or chat refresh.
5. On admission, a manual request reports `translationSourceChanged` for changed text, `chatBinding.mismatch` for new
   display ids and `translationEditPreserved` if the tab holds a hand edit the user has not agreed to replace, now or in
   an earlier question (step 6). A forced POST names the latest one (`replaces`, a `translationTextHash`). The
   epoch-bearing POST to `/api/translate/message` enters `server/src/routes/translate.ts`, then
   `server/src/translation/runner.ts` (contract: `shared/translation/route.ts`). See `requestStoredTranslation` for
   epoch mismatches.
6. The runner reads the committed source. A trashed chat refuses admission with 409 `chatTrashed`, including a request
   retrying admission after an older source's run. An unforced request for a stale hand-edited translation gets 409
   `staleEditedTranslation`, and a forced one gets 409 `editedTranslation` for a hand edit that `replaces` does not
   name. A follow reports `translationEditStale`. Otherwise the tab asks, and a yes retries forced for the hand edit the
   answer names (`edit`), so one saved meanwhile stays.
7. The runner rechecks the committed source, trash state and epoch around each history count and provider attempt. A
   changed source found there ends the run as `ignored` with no further provider call; a newer-source request ends the
   old run at once, then enters admission. A chat trashed during the run ends it with 409 `chatTrashed`, and the chat
   store refuses a trashed chat's `setTranslation` op. See [chat trash](chat-checkpoints.md#chat-trash).
8. A successful `setTranslation` publishes a `chats` resource event. The row displays the held record.
   `isTranslateMessageAnswer` validates the HTTP answer. Only `applied` can play completion audio. For `applied` and
   `fresh`, `heldCatchesUp` waits up to 15 seconds for the held translation, source change or removal.

The write carries the run's starting translation (`expectTranslation`). A changed source hash or stored translation
yields `ignored`, preserving a hand edit saved meanwhile. The runner maps the pipeline's `EmptyTranslationError` to 502.
A message's comments and hidden keys (`withoutHiddenCalls`) stay out of the source and the history slots. A source left
blank by that or by Exclude Chain-of-Thought can store an empty translation.

This tab's request is `waiting` through the save and the slot queue, then `running` from the POST's `beforeDispatch`
until it settles, `heldCatchesUp` included. A follow runs from its start, which a repeated follow (`followAgain`) keeps.
The `translationFailed` paths (failed save or transport, deadline, non-OK or malformed answer) keep a failure for manual
requests and follows: its force, the edits agreed to, the source hash and the held `translatedAt`. Refusals and cancels
keep none. `storedTranslationStatus` shows a [server run](#server-progress-and-cancel) of the message first, else this
tab's request, else the failure while the message is not pending and both values still match. A new request or
`dismissStoredTranslationFailure` clears the failure.

### Send hand-off

Hand-off requires a target language, the stored LLM path and chat `autoTranslate`. It skips fresh and hand-edited
translations unless joining an existing run. It reuses the display binding records and loads one read-only job scope for
starts at the same chat revision. Each run keeps its own provider settings, deadline, CBS budget and guarded write.

1. After the final writes and before `done`, `handOffTranslations` in `server/src/prompt/runner.ts` calls `handOff`. The
   send proceeds immediately. `handOff` checks global settings, then the
   [chat summary](server-resources.md#chat-summaries) and display binding before looking up the sent messages by id. It
   returns only ids with runs in flight and never replaces a stale hand-edited translation. The job's `translating`
   notice reaches `src/ts/network/jobChannel.ts`, which calls `followStoredTranslations` in
   `src/ts/translator/storedTranslation.svelte.ts` for those ids.
2. Follow requests use the same POST and refresh flow, with `follow: true`. See `requestStoredTranslation` for joining,
   retrying and why a follow skips the save barrier. One that comes after a token limit cut its run off gets that
   failure (`cutOffEnds` in the runner) instead of a second paid run. `follow.report` queues an `alertError` notice
   behind any question, so it cannot replace the next send's question.
3. Notices are best effort: a tab disconnected when the job sent one gets no follow request and no failure alert. Its
   row still shows the run from the feed once connected (after a reload or on another device too), keeps a `failed` end
   it saw as the row's failure ([server progress and cancel](#server-progress-and-cancel)), and gets the stored
   translation through its chat refresh.
4. A Draft hook with translation mode ([chat pipeline](chat-pipeline.md#send)) sends the typed main box text as
   `context.inputOriginal`; the input stage appends the user message with it as a fresh record
   (`targetLanguage: "original"`, no `presetId`; [server generation](server-generation.md#prompt-job-execution)). The
   unforced hand-off request finds it fresh and starts no run; with `translateBotOnly` the message is not handed off.
5. Auto Translate Input also supplies `inputOriginal` when the stored LLM path would auto-translate the user message.
   The typed text and main box must still match a completed reverse translation in this chat and language. Both texts
   carry the same queued attachments. A failed send puts the match back (`sentPair`). A page reload loses it and the
   server translates as usual.
6. The record is visible on the [stored path](#stored-display-and-edits). In a bilingual pair the sent text is the
   original and the typed text the translation.

### Server progress and cancel

1. Each run has a `runId` (also its requests' job id) and reports through `publishTranslation` to the
   [live-update feed](live-update-feed.md), content-free and in the run's epoch: `running` at its start and whenever the
   part or retry count it shows changes, and `ended` once, after the `change` frame of its write. A joiner publishes
   nothing; `snapshot` is `hello.translations`. A publisher that throws is logged and never reaches the run.
2. `part` counts provider requests over batches times steps, shown only above one. `translateProtectingLines` plans its
   batches before the first request and reports each through `onBatch`; `runTranslatorPipeline` passes `step` to
   `runStep`. Send Text As-Is is one batch, and a batch's per-chunk fallback requests stay in its parts.
3. `retry` counts the re-sent attempts of the current request (`reportRetry` of the outer loop and of the adapter) and
   starts again at the next request. The end's `outcome` is `applied`, `ignored` (also a 404 or 409 end and a superseded
   run), `cancelled`, or `failed` (429 or 5xx).
4. `translationRuns.svelte.ts` holds the runs: hello replaces them, frames upsert or remove one by `runId`, and the
   start is converted to the tab's clock once per run. `eventFeed.ts` clears them with generation progress. The row
   shows the message's newest run over this tab's request or failure, with `part`, the time and `retry`.
   `isStoredTranslationPending` stays this tab's, so a toggle in another tab joins the run through a normal request.
5. A `failed` end of a run the tab saw, while it has no request for the message and holds it, keeps a failure for the
   row without an alert; its Retry is forced when the held translation is fresh, but replaces no hand edit. A failure
   the row already shows, such as this tab's own, keeps its force.
6. The status line's Cancel (stored path only, `cancelStoredTranslation`) drops the message's `followAgain` and
   withdraws this tab's request while its POST is not dispatched (saving, queued, or a question open): it settles at
   once and never dispatches, while a save under way goes on. When the POST went out, the request is a follow, or the
   feed shows a run, it sends `DELETE /api/translate/message/:characterId/:chatId/:messageId`.
7. `cancel` in the runner ends the run: its callers get 409 `cancelled`, nothing is written, its work counts against
   capacity until it settles, and the next request starts a new run. A cancel is silent: no alert, failure record or
   sound. `cancelled: false` changes nothing; a failed `DELETE` alerts `translationStatus.cancelFailed`, and a 412 goes
   to `epochMismatch`.
8. An `ended` `cancelled` frame withdraws an undispatched follow and drops `followAgain`, so neither starts the
   cancelled translation again; this tab's own manual request stays.

### Stored display and edits

- `Chat.svelte` chooses explicit show/hide, else `chatAutoTranslate`. Auto-display uses a fresh held record. Turning
  translation on can start a request only for an unlocked message with neither a fresh translation nor a pending
  request. Retranslation uses a forced request after confirmation, for the translation held when the question opened.
  `displayMessage` passes through `risuChatParserForDisplay` before `ChatBody` applies
  `applyEdittransToStoredTranslation` and parses Markdown.
- `TranslationStatus.svelte` renders `failed` (Retry and dismiss) under the body whenever a failure applies, and renders
  `waiting`/`running` inline only when `settings.ui.generationProgressWindow` is off (otherwise active runs show in
  `GenerationProgressWindow.svelte` with Cancel for stored translations). Retry repeats the recorded force and
  `replaces` without confirmation and turns display on. The toggle spins while pending. Body loading markup still needs
  the row to want the translation and `settings.ui.showTranslationLoading` (`acc.showTranslationLoading`). An open
  editor hides the line.
- Opening the stored editor requires a wanted, fresh translation and no pending request. `beginStoredTranslationEdit`
  captures the session. A lock makes the draft read-only and disables Save; refusal keeps the editor open. An open
  editor retains its controls across settings changes. See [message editor drafts](chat-transcript.md#message-editors)
  for remounts.
- `saveStoredTranslationEdit` queues `setMessageTranslation` with `expectTranslation`: the captured base, or the
  translation the open editor's outside-change notice shows (`Chat.svelte` `saveTranslationEdit`). A mismatch in the tab
  alerts `translationEditStale`. The server ignores a mismatch, and the tab keeps the ignored edit as a recovery draft
  ([stored translations](chat-store.md#stored-translations)).
- `PartialEditController.svelte` calls `Chat.svelte`'s `savePartialTranslation` through `saveTranslation` on both paths.
  The stored path saves against the captured session and the rendered path writes the captured cache key. See the
  `PartialEditController.svelte` contract and `writeTranslation` for refusal, serialization and draft handling.

### Bilingual rendering

1. With a stored translation shown and chat `bilingualDisplay` on, `src/lib/ChatScreens/Chat.svelte` passes the stored
   source after the row's display CBS pre-pass (`displaya`), plus the chat's emphasis and pairing, to `ChatBody`.
2. `src/lib/ChatScreens/ChatBody.svelte` applies `edittrans` to the translation, calls `bilingualInterleave` (sentence
   grouping via `src/ts/parser/sentenceBreaks.ts`), then renders through the display path. Tables, fenced code and
   `<details>` blocks each form a single unit. The source's reasoning blocks are shown once, unpaired, whether or not
   the translation keeps them. The display copy closes unfinished fences and disclosures before inserting the pair
   wrappers. Display scripts see those wrappers.
3. `ChatBody` prunes through `pruneEmptyBilingualPairs` after string sanitization, or through
   `pruneEmptyBilingualPairsIn` during [style sharing](cbs-rendering/display.md#shared-styles), before the styles are
   taken out.

### Input translation

[Composer input](chat-pipeline.md#composer-and-drafts) in either box supersedes the previous timer or subscription,
unless a send waits and the text is still the one of its press. `createInputTranslation` waits 300 ms for Google. DeepL,
DeepLX and LLM clear the translation box on forward edits and wait 1.5 s for reverse edits. New non-LLM producers share
the rendered translation slots in `translateWithSlot`. `appendFile` keeps file tags and copied suggestions behind the
main box's translated text.

Its reactive `running` (the provider request, not the debounce) and `sendWaiting` describe only the current run.
`DefaultChatScreen.svelte` spins the translation box's icon once `running` has lasted 300 ms, and then shows
`sendsAfterTranslation` over the box's bottom edge while a message waits (`messageHeld`).

When typing in the translation box, the direct Google request takes its source from the translation language, including
on experimental fallback. Forward requests to that endpoint use `translatorInputLanguage`.

## State

- `llmTranslationTarget` selects the LLM path. With `"message"`, `storedTranslation` treats a valid record as fresh
  while its `sourceHash` matches `Message.data`, even after a language or preset change. An empty translation is valid.
  `"rendered"` uses `translateHTML` and the browser cache. `normalizeMemoryTranslateMedia` defaults other values to
  `"message"`. Pending requests with their phase, failure records and explicit show/hide choices are tab-local. The runs
  in flight are process-local on the server and reach every tab through the feed.
- Browser LLM cache: LocalForage `LLMTranslateCache` (`LLMCacheStorage`) is separate from `Message.translation`. See
  `llmCacheKeyPrefix`, `readLLMCacheEntry`, `searchLLMCache` and `exportLLMCacheAsJSON` for key, blank-read and raw
  export rules. `llmInFlight` and `llmGenerations` track live producers by key.
- If storage refuses a rendered result, the tab keeps up to 128 answers and four million UTF-16 units including keys.
  Reads, search and export see these answers until eviction, a successful write to the same key, cache clearing or tab
  reload. Explicit edits and imports still report storage failures.
- Translation Settings offers controls of the browser LLM cache for both LLM targets. JSON export includes full keys
  across contexts. Import merges entries and reports partial failures.
- Composer, suggestion and rendered translations share the in-memory non-LLM pair cache, producers and ten slots
  (`translateWithSlot`). Direct TTS and playground `runTranslator` calls bypass them.
- Chat metadata owns the fields in `CHAT_TRANSLATION_FIELD_TYPES`. Both runtimes project them with
  `chatTranslationSummary`; the tab can read and edit them before the transcript loads. See
  `readChatTranslationSettings` for defaults. Legacy global `autoTranslate` and `htmlTranslation` are dropped flat
  fields in `shared/sections.ts`.
- The server and rendered tab translations resolve the translated chat's preset. Other tab calls default to the selected
  chat's preset unless the caller requests the global preset (`globalPreset` in the playground). Both runtimes use
  `resolveTranslatorPreset` for missing-preset fallback.
- See `initialChatTranslation` and `importedChatTranslation` for new and imported chat policy. Copies and branches keep
  the chat's fields.
- The provider type, languages and LLM target are part of `memoryTranslateMedia`. The DeepL and DeepLX options
  (`deeplOptions`, `deeplXOptions`) are in the `secrets` section; their key and token leaves are write-only, so the tab
  reads them as `""` ([auxiliary credentials](network-jobs.md#auxiliary-credentials)). The preset list and global
  selection are the `translatorPresets` record (`{ items, selectedId }`), projected as `db.translatorPresets` and
  `db.translatorPresetId`.

## Coupling

- The translator depends on the parser (`ParseMarkdown`, `applyMarkdownToNode`, `postTranslationParse`,
  `risuChatParser`), the script transform (`serverProcessScript`), platform flags, and localforage.
- The tab's LLM translator calls `requestChatData`. Stored-message translation runs detached without plugin hooks. See
  [where plugin hooks apply](plugin-sandbox.md#where-plugin-hooks-apply).
- Plugin API v3 cache lookups (`getLLMCache`, `searchLLMCache`) take source text in the current translation context.
- Both runtimes execute `shared/translation/pipeline.ts`. Inherited steps use the
  [translate model slot](llm-requests.md#model-preset-slots); explicit steps pass `profileId` with the run's captured
  request ids. The server counts source and translation blocks newest first through the first entry over budget. Both
  history slots show the same retained entries in chronological order. The tab translator leaves history slots empty.
- `runInputHook` also calls `buildTranslatorHistory` with `translatorHistoryMaxTokens`, batched scoped tab counts
  (`countTokensBatchInScope`) and no Chain-of-Thought exclusion. The history control only shows on the stored path. See
  [input hooks](chat-pipeline.md#input-hooks).
- Translator step prompts use `popupMode="literal"`. The [popup](ui-theming.md#gui-primitives) counts the literal
  prompt. `buildTranslatorStepMessages` fills translator slots for the request.
- `Suggestion.svelte` starts its toggle from `chatAutoTranslate`. `translateSuggest` translates labels in a numbered
  batch when possible and falls back to individual calls on ambiguous output. Clicking a suggestion uses its source.

## Invariants

- Server translation preserves a failed WebLLM request's `localModelRefusal` status: 429 for a full local model queue,
  503 for an expired queue wait. Other failed provider requests remain 502 with their redacted failure text.
- Keep the `.risutl` format constants stable.
- Preset writes and imports must round-trip through `createTranslatorPreset`. See `normalizeTranslatorSteps` for the
  one-to-five-step contract and legacy shape. Nested steps have no record-level identity. Preserve the editor's
  `liveStep` lookup by preset id and step id and the write rules in its `Props` comment.
- The translator note and the character's `edittrans` scripts come from the card the chat uses (`translationCharacter`
  in `translator.ts`): a chat pinned to a [character version](persistence.md#character-versions) translates with its
  snapshot's. `translateHTML` reads an unloaded snapshot before it captures its LLM context; while a snapshot is not
  loaded or is gone, the note is empty and no character script applies, never the head's.
- `translateHTML` applies `edittrans` after translation. In the tab, `applyEdittransRegex` collects preset, module, then
  character scripts before applying explicit script priorities. It handles input CBS and move actions without Lua or
  triggers. See [script stages](scripts-triggers.md#script-stages) for the server transform boundary.
- Keep CBS evaluation out of translator prompts. See the `shared/translation/pipeline.ts` header.
- The stored display path requires `messageId` and a displayed chat. Greetings and bookmark previews take the rendered
  path and still use its options when those options are hidden. Partial edit is off while the row shows a bilingual
  pair.

## Recipes

- For a provider change, start at `translateMain` and `runTranslator`. Update persisted defaults in
  `normalizeMemoryTranslateMedia` when needed. Check the rendered, composer, cache and `translateVox` callers.
- For a stored-path change, start at `requestStoredTranslation` and the `storedPath` branches of `Chat.svelte` and
  `ChatBody.svelte`. Check the rendering and `saveTranslation` dispatch on both paths.

## Tests

Runner, slow-test, and timing rules belong to [test-harness](test-harness.md). This area has no `slow` tests.

- `e2e`: `e2e/welcomeAndChatSettings.spec.ts` checks the auto-translate input toggle and its saved setting. See
  [settings tests](settings-i18n.md#tests) for page navigation and spacing.
- Translation in the tab and shared code:
  `pnpm --silent test:agent src/ts/translator shared/tests/translat*.test.ts shared/tests/chatTranslationSettings.test.ts shared/tests/messageTranslation.test.ts`.
- Server translation: `pnpm --silent test:agent server/src/tests/translate*.test.ts`.
- Chat row:
  `pnpm --silent test:agent src/lib/ChatScreens/Chat.test.ts src/lib/ChatScreens/PartialEditController.test.ts src/lib/SideBars/ChatTranslationPanel.test.ts`.
- For rendered rows run `pnpm --silent test:agent src/lib/ChatScreens/ChatBody.svelte.test.ts`. See
  [rendering tests](cbs-rendering/display.md#tests) for bilingual styles.
- For sentence grouping, provider controls, JSON cache import and preset steps run
  `pnpm --silent test:agent src/ts/parser/tests/sentenceBreaks.test.ts src/ts/setting/translationSettingsData.test.ts src/lib/Setting/Pages/Translation/TranslatorPresetSettings.test.ts`.
- `translationExport.test.ts` checks bindings, callbacks, the card snapshot and the masked HTML download for saved and
  unsaved chats. `storedTranslation.test.ts` controls the save, POST, confirmation and refresh separately to exercise
  the tab's queue, edit checks, follows, request phases, failure records, feed runs and cancels.
  `translationRuns.test.ts` covers the feed's run set. `Chat.test.ts` covers the status line, its Cancel and the
  rendered path's delay; `DefaultChatScreen.drafts.test.ts` the composer's indicator.
- For `.risutl` files, `presets.test.ts` uses identity transforms for encryption and RPack to construct malformed inputs
  and check version selection. `presetsCodec.test.ts` runs encrypted round trips and checks the wire payload. Both use
  `withoutIds` from `src/ts/translator/tests/presetFields.ts` to omit generated preset and step IDs while comparing
  profile references.
- `server/src/tests/translate.test.ts` documents its real-app `Echo` harness. `server/src/tests/translateHarness.ts`
  `createTranslationRunnerHarness` drives the runner with fake LLM requests, token counts and maintenance gate for
  `translate.runner.test.ts`, `translate.pipeline.test.ts` and `translate.progress.test.ts` (the feed frames and
  `cancel`, with a `feed` the store and the runner publish to).
- `translateHtmlLifetime.test.ts` and `translateHtmlWorkers.test.ts` use `globalFetchFromResponse` in
  `src/ts/tests/globalApiMock.ts` to hold provider answers. The workers test controls deadlines with fake timers.
- Combine flattening: `pnpm --silent test:agent src/ts/util.test.ts`. `translatorLLM`, `translatorMedia`,
  `translatorMemoryCache` and `translatorMemoryOverhead` tests mock `src/ts/util` and its `getNodetextToSentence`;
  `translateHtmlLifetime.test.ts` runs the real one.
- `ChatBody.styles.svelte.test.ts` mounts bilingual rows through the real parser and checks paired tables, nested
  content in disclosures and unfinished code fences. `Chat.controls.test.ts` checks source hydration.

## Known Hazards

### Limitations

- The write-back's Markdown pass (`applyMarkdownToNode` in `src/ts/parser/parser.svelte.ts`, markdown-it with
  `html: true`) turns escaped markup in a translated paragraph back into tags on the single- and multi-sentence paths;
  `ChatBody` sanitizes the result. `translator.ts` `translateHTML` collects provider input from decoded `textContent`,
  so escaped markup reaches the provider as literal text. Escaping before the pass would break code spans, angle-bracket
  links, and KaTeX. Decision: owner, 2026-11-09 (Found Issues Clearance D1).
- A composer's stored original is hashed at the append. A start or output trigger of the same job that rewrites the user
  message's `data` makes it stale, and the send hand-off (when it includes user messages) may then translate over it.
  Re-hashing after the trigger would mark a record fresh that does not match the text. Decision: Input Hooks D2, D13.
- A translation deadline aborts a dispatched provider fetch, but the Google history count before it
  (`server/src/translation/runner.ts`, `tokens.count`) gets no signal: queued or in flight, it keeps the run counted
  against server capacity until it settles (Google's own 30 s timer once dispatched). Decision: owner, 2026-11-24
  (known-issues review): the signal would also end a running local encode.
- See `fetchTranslationProvider` and `translateHTML` for the per-fetch bound and Google's fallback with a fresh
  deadline. A producer can hold its permit across multiple chunks. A rendered LLM translation uses no permit and has no
  `translateHTML` deadline. Leaving the chat aborts the row's wait. Decision: Bounded Client Waits D8,
  [archive](../archived-plan/README.md).
- A stored translation reaches the requesting tab twice: in the `POST /api/translate/message` answer, which
  `heldCatchesUp` reads and `compressedJson` compresses when large, and in the feed's row delta. Decision: owner,
  2026-12-09, transport-traffic audit (no digest-only answer).
