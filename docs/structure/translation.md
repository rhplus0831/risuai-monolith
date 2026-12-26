# Translation: Providers, the LLM Translator, Presets, Server and Stored Translation, Bilingual Display

## Scope

Start with [server translations](#stored-request-and-refresh) for `Message.translation`, hand edits and
[bilingual rows](#bilingual-rendering). The tab runs [rendered translation](#rendered-translation) for rows and HTML
exports. [Input translation](#input-translation) shares its providers.

This guide also owns translator presets, `.risutl`, `edittrans`, caches and chat settings. See
[rendering](cbs-rendering/display.md), [composer](chat-pipeline.md#composer-and-drafts),
[playground and TTS](media-aux.md), [model slots](llm-requests.md#model-preset-slots) and [settings](settings-i18n.md).

## Files

### Translator

- `src/ts/translator/translator.ts` handles tab providers and rendering (`translate`, `runTranslator`, `translateMain`,
  `memoryTranslationContext`, `translateVox`, `isExpTranslator`, `translateHTML`, edittrans helpers). LLM requests use
  `translateProtectingLines`. Other providers use `translateUnbatchedLines`. `runTranslator` owns snapshots/chunks,
  `fetchTranslationProvider` deadlines, and `translateHTML` traversal, cancellation and publication.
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

- `src/ts/translator/translator.ts` owns the LLM adapter and cache (`translateLLM`, `llmTranslationContext`,
  `llmTranslationCacheKey`, `writeLLMCacheEntry`, `importLLMCacheFromJSON`, `clearLLMCache`). See `translateLLM` for
  placeholders and step routing.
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

- `server/src/translation/runner.ts` runs detached stored translations (`createTranslationRunner`, `handOff`, `cancel`,
  `snapshot`, `TRANSLATION_DEADLINE_MS`, `MAX_RUNNING_TRANSLATIONS`). Its contract owns admission, lifetime/write
  fencing and detached request restrictions.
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
- `src/ts/translator/storedTranslation.svelte.ts` owns tab requests, display choices and edits
  (`requestStoredTranslation`, `heldMessage`, `freshTranslation`, `usesStoredTranslation`, `activeStoredTranslations`,
  `storedTranslationChoice`, `setStoredTranslationChoice`, `beginStoredTranslationEdit`, `saveStoredTranslationEdit`).
- `src/ts/translator/translationRuns.svelte.ts` tracks feed runs (`replaceTranslationRuns`, `noteTranslationFrame`,
  `resetTranslationRuns`, `translationRunFor`, `runningTranslationRuns`, `onTranslationRunEnd`).
- `src/ts/translator/translationBusy.svelte.ts` delays busy indication via `delayedBusySince` by
  `TRANSLATION_BUSY_DELAY_MS` (300 ms). `registerRenderedTranslation` / `runningRenderedTranslations` report rendered
  message work to the floating progress window.
- `shared/translation/messageTranslation.ts`: stored-record validation and freshness; `isMessageTranslation`,
  `storedTranslation`, `dropInvalidTranslation`.

### Chat row on the stored path

- `src/lib/ChatScreens/Chat.svelte` handles row display and edits (`storedWanted`, `toggleStoredTranslation`,
  `requestRetranslation`, `getTranslationPartialEditContext`, `savePartialTranslation`).
- `src/lib/ChatScreens/ChatBody.svelte` renders translations (`markParsing`, `storedPath`, `storedTranslationShown`,
  `shownBody`).
- `src/lib/ChatScreens/TranslationStatus.svelte` sits below `bodyRoot`. Active states move to
  `GenerationProgressWindow.svelte` when enabled, otherwise stay inline. The row keeps failures, Retry and Dismiss.
  Stored-path Cancel calls `cancelStoredTranslation`.
- `src/lib/ChatScreens/PartialEditController.svelte` dispatches partial edits and retains drafts (`translatedView`,
  `saveTranslation`, `writeTranslation`).

### Bilingual display

- `src/ts/translator/bilingualInterleave.ts`: positional Markdown pairing and rendered-pair pruning;
  `bilingualInterleave`, `BilingualInterleaveOptions`, `BILINGUAL_PAIR_CLASS`, `BILINGUAL_MUTED_CLASS`,
  `pruneEmptyBilingualPairs`, `pruneEmptyBilingualPairsIn`.
- `src/ts/parser/sentenceBreaks.ts`: `insertSentenceParagraphBreaks` groups sentences before pairing. It keeps quotes
  and Markdown emphasis together within a line.
- `src/styles.css`: bilingual wrapper styling under `.chattext`; `x-risu-bilingual-muted`.

### Translator pipeline and slots

- `shared/translation/pipeline.ts` runs steps and protects lines (`translatorStepsToRun`, `fillTranslatorSlots`,
  `translatorHistorySlotCounts`, `parseTranslatorChatML`, `stripTranslatorReasoning`, `translatorPipelineSignature`,
  `runTranslatorPipeline`, `isProtectedTranslationLine`, `translateProtectingLines`).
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

- `src/lib/Setting/Pages/Translation/TranslatorPresetSettings.svelte` edits global presets (`current`, `addStep`,
  `setSendTextAsIs`, `setExcludeThoughts`). `TranslatorStepEditor.svelte` has step controls/drafts (`liveStep`,
  `setName`, `setModel`, `setMaxResponse`, `setOutputKey`, `move`, `remove`, `missingProfileId`).
- `src/ts/storage/collectionStore.svelte.ts` uses `translatorPresetsUsingModelProfile` to find presets affected by
  profile deletion.
- `src/lib/Setting/Pages/TranslationSettings.svelte` composes `/settings/translation` (`translationSettingsHeader`,
  `translationSettingsSections`, `TRANSLATION_SETTINGS_MENU`). `src/ts/setting/translationSettingsData.ts` defines
  `translationSettingsItems`, visibility and sections. DeepL/DeepLX credentials live on `secrets`
  ([credential renderers](settings-i18n.md#renderers-and-credential-links)).
- `src/lib/SideBars/ChatTranslationPanel.svelte` edits chat settings. `OpenChatPanel` checks the target language.

## Flows

### Rendered translation

- `ChatBody` leaves rendered-path streaming text untranslated. `markParsing` orders `ParseMarkdown`, `translateHTML` and
  `postTranslationParse`, including `legacyTranslation`, `translateBeforeHTMLFormatting` and `autoTranslateCachedOnly`.
  Cache-only auto renders use a cached LLM result or input even with a request in flight. Manual translation can call
  the provider.
- With [stored translations](#stored-translation) on, `exportChat` shows each message's fresh one in the current target
  language, or the typed `original`, and asks only for the other messages and the greeting.
- `exportChat` passes chat, owner lifetime and optional transform with parsed text. Transformed paragraphs run
  `editdisplay` on the chat owner. `renderedLLMContext` uses its preset, card note and
  [display ids](chat-metadata.md#chat-binding). `ChatlessRequestIds` preserve tab hooks, MCP and CBS callbacks even
  before first save, without sending `chatRef`.
- Combined paragraphs re-enter `serverProcessScript` as `editdisplay` with target `translation`, then Markdown and
  `edittrans`. Mounted rows pass an index getter so edittrans CBS uses the current held offset after paging.
- The full and partial editors in `Chat.svelte` keep the key returned by `getTranslationCacheKey` for their write. The
  partial one keeps another tab's text. See [message editor drafts](chat-transcript.md#message-editors) for reply
  identity, retention and the full editor's overwrite notice.
- After style placeholder restoration, `translateLLM` treats a blank result for nonblank pipeline input as an
  `EmptyTranslationError`. It alerts, returns the original input and skips cache publication.
- Token limits prevent caching truncated text. `translator.ts` keeps it in page state (`cutOffTranslations`) with
  request settings, so redraws/remounts preserve the source without retrying. Translate, Retranslate or a setting change
  retries it.
- Retranslate replaces only the text its question was about (`shownTranslation`). `translateLLM` compares the stored one
  before the request and any write, and keeps another tab's. The memory window asks too if one is stored.
- `playMessageOnTranslateEnd` plays audio once per rendered LLM result, also when rows share it. Cache hits and failures
  stay silent.
- Toggle spinner/status waits 300 ms (`delayedBusySince`) because cache hits and probes flip `translating` briefly.

### Stored request and refresh

1. `requestStoredTranslation` shares one request per message. `runRequest` checks
   [withheld plugins](plugin-sandbox.md#off-on-this-device) through `auxRequestRefusal` at entry and before dispatch,
   including follows. This gates the tab's POST. An admitted detached server run can continue.
2. A manual request captures `chatDisplayIds` and the source hash. An unforced request for a hand-edited translation
   (`edited: true`) whose source changed asks `translationReplaceEdited` and continues as forced only on consent.
3. It saves pending changes through [`flushResources`](resource-sync.md#flushresources) because POST needs committed
   text. After 30 seconds `waitForResourceFlush` stops the request, not the shared save. Generation locks
   (`GenerationBlockedError`), discarded work and refused chat or order drafts also stop it.
4. Manual requests after saving and follows share a FIFO queue, with two concurrent requests per tab. The 21-minute
   deadline covers queueing, authentication and the response body. Expired requests leave the queue. Reading the answer
   releases the slot before confirmation or refresh.
5. On admission, a manual request reports `translationSourceChanged` for changed text, `chatBinding.mismatch` for new
   display ids and `translationEditPreserved` if the tab holds a hand edit the user has not agreed to replace, now or in
   an earlier question (step 6). A forced POST names the latest one (`replaces`, a `translationTextHash`). The
   epoch-bearing POST to `/api/translate/message` enters `server/src/routes/translate.ts`, then
   `server/src/translation/runner.ts` (contract: `shared/translation/route.ts`). See `requestStoredTranslation` for
   epoch mismatches.
6. Admission, including a retry after an older run, reads committed text. Conflicts return 409 for trash
   (`chatTrashed`), stale hand edits (`staleEditedTranslation`) or a forced request whose `replaces` misses the current
   edit (`editedTranslation`). A follow reports `translationEditStale`. Otherwise consent retries forced for the
   returned `edit`, preserving intervening edits.
7. Around each history count and provider attempt, the runner rechecks source, trash and epoch. Changed source ends the
   run as `ignored` without another provider call. A newer-source request ends the old run before admission. Trash
   during a run returns 409 `chatTrashed`, and the chat store refuses `setTranslation` on trashed chats. See
   [chat trash](chat-checkpoints.md#chat-trash).
8. A successful `setTranslation` publishes a `chats` resource event. The row displays the held record.
   `isTranslateMessageAnswer` validates the HTTP answer. Only `applied` can play completion audio. For `applied` and
   `fresh`, `heldCatchesUp` waits up to 15 seconds for the held translation, source change or removal.

The write carries the starting translation (`expectTranslation`). Changed source or translation yields `ignored`,
preserving a hand edit saved meanwhile. `EmptyTranslationError` maps to 502. Comments and hidden keys
(`withoutHiddenCalls`) stay out of source and history. Filtering or Exclude Chain-of-Thought can leave a blank source
whose translation is stored empty.

This tab's request is `waiting` through the save and the slot queue, then `running` from the POST's `beforeDispatch`
until it settles, `heldCatchesUp` included. A follow runs from its start, which a repeated follow (`followAgain`) keeps.
The `translationFailed` paths (failed save or transport, deadline, non-OK or malformed answer) keep a failure for manual
requests and follows: its force, the edits agreed to, the source hash and the held `translatedAt`. Refusals and cancels
keep none. `storedTranslationStatus` shows a [server run](#server-progress-and-cancel) of the message first, else this
tab's request, else the failure while the message is not pending and both values still match. A new request or
`dismissStoredTranslationFailure` clears the failure.

### Send hand-off

Hand-off requires target language, stored LLM path and chat `autoTranslate`. It skips fresh and hand-edited translations
unless joining a run, reuses display bindings, and loads one read-only job scope per chat revision. Each run keeps its
provider settings, deadline, CBS budget and guarded write.

1. After final writes and before `done`, `handOffTranslations` offers replies before user messages to `handOff`. Aborted
   jobs skip this step. Translation runs independently of the next send. The runner checks settings, chat summary and
   display binding, looks up sent ids and returns only active runs. It preserves stale hand edits. The `translating`
   notice reaches `src/ts/network/jobChannel.ts`, which calls `followStoredTranslations` for those ids.
2. Follows use the same POST and refresh flow with `follow: true`. They join or retry and skip the save barrier. A
   follow after a token-limit cutoff gets `cutOffEnds` without a second paid run. `follow.report` queues `alertError`
   behind any question so it cannot replace the next send's question.
3. Notices are best effort. A disconnected tab gets no follow or failure alert, but the feed shows runs after reconnect
   (including reload/other devices), preserves a seen `failed` end for the row, and chat refresh supplies the result.
4. A Draft hook in translation mode sends typed main-box text as `context.inputOriginal`. The input stage appends it as
   fresh (`targetLanguage: "original"`, no `presetId`). The unforced hand-off finds it fresh. `translateBotOnly` skips
   handing off user messages.
5. Auto Translate Input supplies `inputOriginal` when stored LLM translation would translate the user message. Typed and
   main-box text must match a completed reverse translation in this chat and language. Both carry the same queued
   attachments. A failed send restores the match (`sentPair`). Reload loses it and server translation resumes.
6. The record is visible on the [stored path](#stored-display-and-edits). In a bilingual pair the sent text is the
   original and the typed text the translation.

### Server progress and cancel

1. Each run's `runId` is also its request job id. `publishTranslation` sends [content-free frames](live-update-feed.md)
   in the run's epoch. It sends `running` at start and when part/retry changes, then one `ended` after its write's
   `change` frame. Joiners publish nothing. `snapshot` supplies `hello.translations`. Publisher exceptions are logged
   and isolated.
2. `part` counts provider requests across batches and steps, shown only above one. `translateProtectingLines` plans and
   reports batches before requests. `runTranslatorPipeline` supplies `step` to `runStep`. Send Text As-Is is one batch.
   Per-chunk fallback requests count in its parts.
3. `retry` counts resent attempts of the current request (outer loop and adapter `reportRetry`) and resets at the next.
   Runs end as `applied`, `ignored` (including 404/409 and superseded), `cancelled`, or `failed` (429/5xx).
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

- Rendered translation uses the parser (`ParseMarkdown`, `applyMarkdownToNode`, `postTranslationParse`,
  `risuChatParser`), `serverProcessScript`, platform flags and localforage.
- Tab LLM calls use `requestChatData`. The stored path runs
  [without plugin hooks](plugin-sandbox.md#where-plugin-hooks-apply). API v3 `getLLMCache` and `searchLLMCache` take
  source text in the current context.
- Inherited steps use the [translate slot](llm-requests.md#model-preset-slots). Explicit steps pass `profileId` with
  captured request ids. The server counts source and translation newest first until over budget, then fills both slots
  chronologically with the same retained entries. The tab leaves both empty.
- [`runInputHook`](chat-pipeline.md#input-hooks) shares `buildTranslatorHistory` and `translatorHistoryMaxTokens` with
  scoped tab counts (`countTokensBatchInScope`) and no thought exclusion. Only the stored path shows history controls.
- The [popup](ui-theming.md#gui-primitives) counts literal step prompts (`popupMode="literal"`).
  `buildTranslatorStepMessages` fills slots for dispatch.
- [Suggestions](chat-screen.md#automatic-suggestions) initialize from `chatAutoTranslate`. `translateSuggest` translates
  labels only.

## Invariants

- Server translation preserves a failed WebLLM request's `localModelRefusal` status: 429 for a full local model queue,
  503 for an expired queue wait. Other failed provider requests remain 502 with their redacted failure text.
- Keep the `.risutl` format constants stable.
- Preset writes and imports must round-trip through `createTranslatorPreset`. See `normalizeTranslatorSteps` for the
  one-to-five-step contract and legacy shape. Nested steps have no record-level identity. Preserve the editor's
  `liveStep` lookup by preset id and step id and the write rules in its `Props` comment.
- `translationCharacter` uses the chat's [pinned card](persistence.md#character-versions) for notes and `edittrans`.
  `translateHTML` loads it before capturing LLM context. Missing or unloaded snapshots mean no note or character
  scripts, with no head fallback.
- After translation, `applyEdittransRegex` collects preset, module and character scripts in order, then applies
  priorities. Input CBS and move actions run without Lua or triggers. See
  [server stages](scripts-triggers.md#script-stages).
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

No `slow` tests.

- `e2e`: `e2e/welcomeAndChatSettings.spec.ts` checks the auto-translate input toggle and its saved setting. See
  [settings tests](settings-i18n.md#tests) for page navigation and spacing.
- Tab and shared:
  `pnpm --silent test:agent src/ts/translator shared/tests/translat*.test.ts shared/tests/chatTranslationSettings.test.ts shared/tests/messageTranslation.test.ts`.
- Server translation: `pnpm --silent test:agent server/src/tests/translate*.test.ts`.
- Chat row:
  `pnpm --silent test:agent src/lib/ChatScreens/Chat.test.ts src/lib/ChatScreens/PartialEditController.test.ts src/lib/SideBars/ChatTranslationPanel.test.ts`.
- For rendered rows run `pnpm --silent test:agent src/lib/ChatScreens/ChatBody.svelte.test.ts`. See
  [rendering tests](cbs-rendering/display.md#tests) for bilingual styles.
- For grouping, controls, cache import and preset steps run
  `pnpm --silent test:agent src/ts/parser/tests/sentenceBreaks.test.ts src/ts/setting/translationSettingsData.test.ts src/lib/Setting/Pages/Translation/TranslatorPresetSettings.test.ts`.
- `translationExport.test.ts` checks bindings, callbacks, card snapshot and masked HTML download for saved/unsaved
  chats. `storedTranslation.test.ts` controls save, POST, confirmation and refresh for queue, edit checks, follows,
  phases, failures, feed runs and cancels. `translationRuns.test.ts` covers the feed's run set. `Chat.test.ts` covers
  the status line, its Cancel and the rendered path's delay. `DefaultChatScreen.drafts.test.ts` checks the composer's
  indicator.
- For `.risutl` files, `presets.test.ts` uses identity transforms for encryption and RPack to construct malformed inputs
  and check version selection. `presetsCodec.test.ts` runs encrypted round trips and checks the wire payload. Both use
  `withoutIds` from `src/ts/translator/tests/presetFields.ts` to omit generated preset and step IDs while comparing
  profile references.
- `server/src/tests/translate.test.ts` uses the real-app `Echo` harness. `translateHarness.ts` supplies fake LLM, token
  counts and maintenance gate (`createTranslationRunnerHarness`) for `translate.runner.test.ts`,
  `translate.pipeline.test.ts` and `translate.progress.test.ts` (feed frames and cancel).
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
