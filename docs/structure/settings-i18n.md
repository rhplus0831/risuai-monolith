# Settings UI, Bot Presets, Prompt Template Editor, i18n

## Scope

- Owns the settings registry, wrappers, navigation, search and pages, Model and Prompt preset pickers, prompt preset
  files, template editing and diff, and UI languages.
- Start in `src/ts/setting/` for registry data, `src/lib/Setting/` for pages and `src/lang/` for copy. For pages owned
  by another feature, see [Coupling](#coupling) or run `pnpm docs:owner <path>`.
- See [persistence](persistence.md#recipes) for defaults and migrations and [chat pipeline](chat-pipeline.md#flows) for
  prompt item execution.

## Files

Look for contracts in module headers, export comments, and component `<script>` blocks.

### Registry and helpers

- `src/ts/setting/types.ts`: the schema, `SettingItem`, `SettingContext`, `SettingSection`, `SettingType`,
  `SettingOptions`. `bindKey` and `bindPath`'s first segment are a `SettingsRootKey` of
  `src/ts/storage/settingsViews.svelte.ts`.
- `itemsById` in `src/ts/setting/sections.ts` builds a section from the leaf array's own item objects.
- `src/ts/setting/settingRegistry.ts` `settingRegistry` (a `SettingType` to its wrapper) and
  `src/ts/setting/customComponents.ts` (`PagePanels`, `setCustomComponents` and `getCustomComponents`). A page imports
  and provides its own custom panels so even a first jump finds the target row on the next tick.
- `src/ts/setting/utils.ts`: `getSettingValue`, `setSettingValue`, `updateSettingValue` (the wrappers' write),
  `checkCondition`, `getLabel`, `settingContext` (the context both renderers build) and `sectionHasVisibleItems`.

### Settings search and jumps

- `src/ts/setting/searchIndex.ts` builds the catalog in `getFullSettingsData()`. `searchSettings` ranks localized and
  English labels above keywords and containing sections using `matchText` in `src/ts/util/koreanSearch.ts`, then applies
  `SETTING_HIT_LIMIT`. See `SETTING_LOCATIONS`, `settingLocation`, `SettingOpener` and `SettingHit` for destinations.
- `src/ts/setting/settingJump.svelte.ts`: `openSetting` (the in-app deep link, from a `SettingHit`), `jumpVersion`,
  `currentJump`, `finishJump`, `scrollToSetting`, `scrollToSection`, `SETTING_HIGHLIGHT_MS`, `requestDisplayTab` and
  `takeRequestedDisplayTab`.
- Jump mount points under `src/lib/Setting/`: `Settings.svelte`, `SettingsSections.svelte`, and
  `Pages/{ModelSettings,ModelProfilesSettings,Model/ModelProfileEditor,PromptPresetSettings,DisplaySettings}.svelte`.
  See [Flows](#flows).

### Data arrays

- Page data:
  `src/ts/setting/{accessibility,interaction,advanced,storage,translation,chatFormat,memory,voice,deviceLink}SettingsData.ts`.
- `src/ts/setting/displaySettingsData.svelte.ts` (Display's tabs and sections), `src/ts/setting/modelSettingsData.ts`
  and `src/ts/setting/promptSettingsData.ts` (global items below the Model and Prompt pages' handwritten controls);
  `src/ts/setting/botSettingsParamsData.ts` (`allBasicParameterItems`, `modelParameterItems`);
  `src/ts/setting/languageSettingsData.svelte.ts` (`langState`, the `translang` export).

### Renderers and credential links

- `src/lib/Setting/SettingRenderer.svelte` wraps each visible item with a `data-setting-id` anchor. Its `spacingKinds`
  and `data-spacing-kind` rule govern row and field margins. `src/lib/Setting/SettingsSections.svelte` skips groups with
  no visible items and renders the rest as regions or accordions with `data-settings-section`.
- `src/lib/Setting/Wrappers/Setting*.svelte`: registry controls. See `updateSettingValue` in `src/ts/setting/utils.ts`
  for function-binding writes and [Invariants](#invariants) for normalization and unavailable choices.
- `src/ts/setting/credentialLinks.ts`: `CREDENTIAL_OWNERS` (a shared credential's one editing place),
  `openCredentialOwner`, `takeCredentialRequest`, `scrollToCredential`. `src/lib/Setting/CredentialStatusLink.svelte` is
  the status and "Edit in …" link elsewhere.

### Settings navigation

- `src/lib/Setting/Settings.svelte` owns `navGroups`, search (`language.settingsSearch`) and `runJump`. The `pages`
  table loads each page on first open with `lazyComponent` in `src/ts/gui/lazyComponent.svelte.ts`. The shell imports
  `searchIndex.ts` on the first nonblank query. Enter during import opens the first match unless another edit,
  navigation or unmount cancels it.
- `SettingsMenuIndex` uses named values from `src/ts/settingsMenu.ts` (re-exported by `src/ts/stores.svelte.ts`) and
  numbers such as 13 for the prompt template editor. `src/ts/router/routes.ts` owns
  [URL slugs](app-shell.md#url-routes).
- `src/lib/Setting/Pages/Model/ModelMenuTabs.svelte` shares one Model sidebar entry across Preset, Connections
  ([LLM settings](llm-requests.md#settings-pages)) and [API Keys](llm-credentials.md#key-settings-pages).

### Pages

Pages live in `src/lib/Setting/Pages/`.

#### Core input and display pages

- Declarative: `AccessibilitySettings`, `InteractionSettings`, `AdvancedSettings`, `StorageSettings`, and
  `DeviceLinkSettings` (the header array, then `SettingsSections`), `DisplaySettings` (sectioned per tab),
  `ChatFormatSettings`, and `LanguageSettings` (the UI language only).
- In Interaction › Input, `acc.sendWithEnter` edits `sendKeyDesktop` and `interaction.sendKeyMobile` edits
  `sendKeyMobile`. Both use `resolveSendKeyMode` in `shared/database.ts` with legacy `sendWithEnter` fallback. A desktop
  edit saves an unset mobile mode at its current value before updating the desktop and legacy fields in the same batch.
  See [composer controls](chat-screen.md#composer-controls).
- Advanced › Requests & tools registers `DiagnosticsPanel`, `BrowserLogPanel`, and `TrafficPanel` as searchable custom
  items in `src/ts/setting/advancedSettingsData.ts`. See [browser diagnostics](diagnostics.md#browser).
- Under `DeviceLinkSettings`, `Device/DeviceNameInput.svelte` publishes after 300 ms idle or on change, page hide or
  unmount. A newer `clientName` from another tab replaces a pending edit. `Device/RemoteHostControls.svelte` owns host
  selection by name, reload and fallback. Turning remote send on with no name picks the sole connected host.
  `Device/HostModeButton.svelte` enters the host lock screen and `Device/HandoffToggles.svelte` edits handoff
  preferences.
- Display's Notifications section holds `display.notification` (`NotificationToggle`) and then
  `display.completionWaitMaxSeconds`. See [Invariants](#invariants) for commits and
  [plugin sandbox](plugin-sandbox.md#state) for the remote completion hold.
- Display's Custom CSS section includes `Display/CssImportHosts.svelte`. It validates exact domains or HTTPS URLs
  through `shared/cssImportPolicy.ts`, then writes `ui.allowedCssImportHosts` through the CSS trust actions so chat
  styles update immediately. The approval policy and session banner belong to
  [CSS rendering](cbs-rendering/display.md#shared-styles).

#### Model, memory, and page-level settings

- `ModelSettings` and `PromptPresetSettings` mix handwritten controls and registry items. `ModelSettings` shows
  `saveSignatures` when any slot has `geminiThinking`, regardless of streaming. See
  [settings pages](llm-requests.md#settings-pages) and [aux selectors](media-aux.md#settings).
- `MemorySettings.svelte` combines `memorySettingsData.ts` (`memoryTopItems` and `memorySettingsSections`) with the
  shared HypaV3 and Structured Memory [preset](#state), budget mode and memory maximum, both algorithm sections, the
  [embedding model](embeddings.md#ui) (`hypaModel`) and `supaMemoryKey`. The HypaV3 ratio estimate counts zero tokens
  for a missing or null template. It samples CBS during streaming and recounts at stream end.
- Structured Memory's Recording block edits `stageProfiles` by [writer stage](structured-memory/writer.md#a-writer-run).
  The first option stores `""`. Deleted connections retain their id and show a warning. Display edits `eventsPerGroup`,
  `threadReminderTurns` and `chapterAuto`. See [writer settings](structured-memory/writer.md#state).
- `advancedWriterInput` saves numbers immediately if `storedStructuredMemorySettings` keeps them unchanged, otherwise
  applies limits on change. It discards unfinished input on a preset switch. See
  [page batching](structured-memory/page-updates.md#deferring-page-updates) for `patchBatchEvents` and
  `patchFlushImportant`, [rebuild grouping](structured-memory/rebuild.md#the-plan) for `rebuildCompactOlder` and
  [relationship patches](structured-memory/page-updates.md#relationship-patches) for the separate nullable hard cap.
- `DynamicCompactionSettings.svelte` edits the [compaction limits](structured-memory/read.md#dynamic-section-compaction)
  for a memory preset and, with `inheritable`, for a connection in `ModelProfileEditor`.
- `StructuredMemoryPrompts.svelte` captures the preset ID before confirming fine-tuning and fetching defaults.
  `setStructuredForPreset` finds that preset again before writing and skips a deleted one.

#### Media, storage, and hotkey pages

- `ImageGenerationSettings` owns image providers, `NAIApiKey` and WaveSpeed LoRA rows. `VoiceSettings` owns TTS and
  Emotion Images. See [media](media-aux.md).
- In `ImageGenerationSettings.svelte`, `importComfyWorkflow` writes the original JSON text to
  `settings.memoryTranslateMedia.comfyConfig.workflow` only after a syntax check. Cancel and errors leave it intact.
- The NovelAI Vibe picker validates every model's encoding parameters and saves the version, identifier, thumbnail and
  encodings. A malformed saved file keeps its upload and Delete controls. An absent reference strength displays the
  generation default of 0.5 until edited.
- After saving the asset, `uploadImage` sets the reference ID and clears legacy inline bytes in one `batchRecordWrites`
  call. A new pick, clear or unmount invalidates previous uploads for the slot. See
  [image reads](media-aux.md#image-generation).
- WaveSpeed sorts models by display name or ID if unnamed. Choosing text-to-image clears reference mode and image and
  ignores pending upload results. Image-to-image keeps the reference. See the component header for LoRA draft conflicts.
- `StorageSettings` (menu 23) owns polling. Sections share `Storage/storageController.svelte.ts` through
  `Storage/storageContext.ts`. `Storage/storageUsage.ts` computes usage cards, segments and top owners.
- Storage › Data health (`storage.healthPanel`, `Storage/StorageHealth.svelte`) uses
  `src/ts/storage/dataHealthClient.ts`. Repair calls `flushResources` and passes the
  [scan epoch](persistence.md#settings-records) so a restore invalidates the repair. The server
  [snapshots first](self-host-server.md#data-health).
- Storage › Chat trash writes `storage.chatTrashDays` in `src/ts/setting/storageSettingsData.ts` to `ui`. Lowering it
  can delete chats at the [next purge](server-resources.md#chat-trash-retention).
- Storage › Chat history groups four `ui` fields (enable, interval, retention, size cap) above
  `storage.chatHistoryPanel`. [Chat history](chat-history.md#files) owns `Storage/StorageChatHistory.svelte`, its
  status, Run now and capture list.
- The [backup guide](backup-sync-hub.md#file-backups-and-snapshots) explains the draft exclusion notice beside Take
  snapshot in `Storage/StorageSnapshots.svelte`.
- `HotkeySettings` (menu 15): see `activeHotkeys` in `src/ts/hotkey.ts` for the list.

#### Input tools, plugins, and other handwritten pages

- `InputHookSettings.svelte` edits `settings.inputHooks` by hook id. The prompt popup uses the hook id as context and
  opens in `literal` mode, like translator step prompts. See [GUI primitives](ui-theming.md#gui-primitives) for popup
  modes.
- `RequestInterceptionSettings.svelte` is Request Rules (route `request-interception`). Its header, `liveRule`,
  `setPrompt`, and `setMinimumLength` describe writes from the two sections. See
  [Prompt insertion](llm-requests.md#request-interception) and [Response checks](llm-requests.md#response-checks) for
  request order and behavior, including Half Streaming and continuations.
- Search indexes both page titles. Neither page exposes individual `SettingItem` anchors.
- For `PluginSettings` per-device controls and the withheld banner see
  [Off on this device](plugin-sandbox.md#off-on-this-device).
- `CreditsPage` (menu `CREDITS_SETTINGS_MENU`, route `credits`): project names and links in the component's `groups`,
  descriptions and license in `creditsPage` in `src/lang/en.ts`. Update the component's references and the
  Acknowledgements in `README.md` together.
- Other handwritten pages: `PromptSettings`, `OobaSettings`, `OpenrouterSettings`, `UserSettings`, `ThanksPage`,
  `UpstreamImportReport`, `Advanced/BanCharacterSetSettings`, `Display/*`, and `Device/*`.

### Preset lists

- `src/lib/Setting/botpreset.svelte` (both preset lists). `App.svelte` mounts one list per store (`openPresetList`,
  `openModelPresetList`).
- `src/ts/storage/presets.svelte.ts` owns `importPreset`, `downloadPreset` and `changeToPreset`. See
  [preset file limits](persistence.md#settings-records) and [Flows](#flows) for picks and shares.
- `src/lib/Setting/presetFolders.ts` `presetFolderCatalog` groups either list by `presetFolders` or `modelPresetFolders`
  without changing the list order or the Ctrl+1..9 numbers. The archived view shows no folders. Membership follows
  `shared/itemFolders.ts` ([item folders](characters-modules.md#state)). Fold state is per device
  (`src/ts/gui/itemFolderFold.svelte.ts`, [UI state](ui-theming.md#state)). Concurrent filing across tabs can conflict
  ([folder merge](characters-modules.md#limitations)).
- A drop onto a row of another folder moves the membership with `moveItemToFolder`, then the position, except in the
  archived view. Deleting a preset drops its id from the folders: `removeListed` for prompt presets, `removeModelPreset`
  for model presets.
- `src/lib/Setting/Pages/pluginCatalog.ts` (`pluginCatalog`, `folderEnableAction`) groups Plugin Settings rows into
  `pluginFolders` by plugin name. The page belongs to [plugins](plugin-sandbox.md#files).

### Prompt editors

- `src/lib/UI/PromptDataItem.svelte` edits a `PromptItem`. Switching to `plain`, `jailbreak` or `cot` preserves valid
  `text`, `PromptRole` and `type2` (`isPlainRole`, `isPlainSpecialType`). `normalizePlainRole` maps `"assistant"` to
  `"bot"` and unknowns such as cache `"all"` to `"system"`. Request Rules supplies only `plain`, `showType2={false}`,
  `cbs={false}` and its `extra` controls. See `Props` and `popupMode` for literal editing.
- `PromptSettings.svelte` expands or collapses all rows (Ctrl+Alt+O) and opens each added row. A preset switch clears
  `openedItemIndices`. The toolbar lists every `itemDefaults` type. The row selector filters `cot` by the preset's
  `promptSettings.customChainOfThought`. Add types to `itemDefaults` (checked by `satisfies`),
  `language.promptEditor.types` and the row's `ALL_PROMPT_TYPES`, `typeLabel` and `getName`.
- The Template tab runs `templateCheck` and counts both token totals only while visible. The Settings tab skips both,
  including inline under Others. `PromptPresetSettings.svelte` counts the three legacy prompts separately when visible
  without a template. Its `trackTokens` tracks CBS changes. See [Limitations](#limitations) for template counts.
- The Use Prompt Template box and Add on the Template tab build a first template from the preset's texts
  (`templateFromTexts`, `shared/prompt.ts`). Add opens a section they bring instead of adding a second. An empty
  template offers the texts by a button, since it sends next to nothing.
- `botpreset.svelte` passes both preset ids to `src/lib/Others/PromptDiffModal.svelte`. It tracks both across reorders
  and closes if either disappears. A missing or null template has no cards. `getPromptCards` includes prompt roles,
  Cache items, the Author's Note default and the Chat card's original-role toggle. Card, Raw and Legacy treat a missing
  default as empty and a missing toggle as off. Line and Intraline share word comparisons. Above `MAX_WORD_EDITS`, both
  sides highlight the entire changed line or Legacy block. See [preferences](#state).
- `src/lib/Setting/OocToggleEditor.svelte` edits a forced-toggle map through `definitionsText`, `value` and `onchange`.
  `PromptSettings` supplies the preset's definitions and map inside an accordion with an `oocForcedCount` badge. The
  [OOC panel](ui-theming.md#dialogs-popovers-and-portals) supplies the chat's map.
- `PromptPresetSettings.svelte`'s Parameters & Cache tab hosts the Prompt Cache section: dynamic-slot status, warnings,
  `insertDynamicSlotBeforeLastTurn`, `promptSettings.ignoreDynamicSlotPreference`, `promptSettings.loreCacheMode`
  (`"split"`, `"snapshot"`, or Off; warns when `loreCacheApplies` rejects the template), and global experimental
  `automaticCachePoint` (`adv.exp.cachePoint`, via `promptCacheGlobalItems`). Global `preferDynamicSlot` sits at the top
  of `MemorySettings.svelte` (`memoryTopItems`).

### Languages

- `src/lang/index.ts` exports `language` and `changeLanguage`. `src/lang/en.ts` exports `languageEnglish`, the full key
  set and type. Locale files provide `DeepPartial` overrides. Follow [UX copy and glossary](../ux-copy.md) for wording,
  slot budgets, and Korean terminology. See [Recipes](#recipes).

## Flows

- A registry binding writes synchronously through its wrapper and the settings view to the owning record. The
  [save cycle](resource-sync.md#save-cycle) queues the record write.
- `searchSettings` → `openSetting` → page keyed by menu and `jumpVersion()`. After the import, the page consumes the
  [jump](#settings-search-and-jumps) before `Settings.svelte` runs `runJump`. Display and Prompt select the target tab
  (legacy GUI stacks all tabs). Connections selects the main-slot profile before mounting its editor.
- Available item and section hits open their accordion and highlight the row or section after a tick. Unavailable hits
  navigate and show a note. A missing main profile gives `noMainProfile` for Connections items.
- `finishJump` clears the pending destination while preserving its page key. A new jump or an unmount invalidates a
  pending scroll. Available page and tab hits only navigate.
- `botpreset.svelte` and `listedPersona.svelte` pass the [tab or chat target](chat-metadata.md#chat-binding) to
  `pickBinding` in `src/ts/storage/chatBindingPick.ts`. Both close if the named chat disappears or enters Trash.
  `pickBinding` also rejects inactive chats before changing the binding or tab selection.
- The share receiver in `src/ts/characterCards.ts` consumes a cached preset only after `importPreset` returns its new
  id. See the `importPreset` contract for cancelled and refused files.
- The preset list and Playground share [SillyTavern prompt conversion](chat-pipeline.md#prompt-and-templates). Both
  prefer the global order, falling back to the first usable order. In the preset list, a file lacking `presence_penalty`
  produces `NaN` during conversion. `normalizePreset` supplies the `PRESET_DEFAULTS.PresensePenalty` value.
- Memory preset Select, Create, and Import call `selectMemoryPreset` in `MemorySettings.svelte`. Import captures its
  target before the file chooser. If that chat disappears, the newly imported preset stays in the list and the default
  selection stays put. Delete repairs `selectedId` only when it names the deleted preset.
- See [backup flows](backup-sync-hub.md#flows) for the Storage page's snapshot wait, refusals and notices.
- `src/ts/bootstrap.ts` installs records before applying the UI locale and awaits it before and after journal recovery.
  `watchRemoteRecords` reapplies the locale and display settings on a remote `ui` record.
- In `src/ts/setting/languageSettingsData.svelte.ts`, `lang.uiLanguage`'s `setValue` writes a local choice and awaits
  `changeLanguage`. The `translang` action stays local while pending. Completing the export downloads `lang.json` and
  switches the stored locale to English. A newer picker choice cancels earlier work.

## State

- `src/ts/storage/settingsViews.svelte.ts` exposes resource records through `settings` and the active and edited preset
  families. See its module header for default objects and writes across awaits, and
  [Chat binding](chat-metadata.md#chat-binding) for selection and fallback.
- Registry context and bindings use `settingContext`, `readEditedRoot`, and `writeEditedRoot`. The Model and Prompt
  pages use `editedScope()` for `getModelInfoForMode`. Memory, module and plugin pages, token counts, and popup previews
  use active views for the open chat's runtime state.
- `MemorySettings.svelte` resolves the open chat with `currentChatRef()` and `chatEntry`. An existing `memoryPresetId`
  selects that stored record for editing and marks it as the chat's preset. At home or when the binding is absent or
  dangling, the page uses `settings.hypaV3Presets.selectedId`. See [Flows](#flows) for writes.
- The device name and handoff controls use browser-local stores. Host commands and handoff share `clientName`. Its
  generated `<browser> · <OS>` default and user-agent migration are documented on `clientName` in
  `src/ts/network/handoff.ts`.
- Enabling `maxContextOverride` seeds an unset `maxContextOverrideSize` from the edited main profile.
  `maxContextOverrideOf` in `shared/sections.ts` applies a positive finite override to tab CBS and the main slot.
  `resolveRequestModel` in `server/src/llm/request.ts` keeps the profile's `maxContext` for named, sub and auxiliary
  requests even when they use the same profile. Plugin and settings roots also expose the profile value.
- `settings.ui.memoMarkdown` is an optional synced boolean with no default. The
  [memo panel](ui-theming.md#dialogs-popovers-and-portals) changes it for all chats.
- `PromptDiffModal.svelte` saves view preferences to `settings.ui.promptDiffPrefs` in `handleClose`. Legacy flat text
  stays local. If a compared preset disappears, the modal closes without saving preferences.
- `oocToggles` (prompt preset, default `{}`, bare toggle keys) holds the toggle values an OOC question forces; a chat's
  own `oocToggles` replaces it whole. `normalizePreset` checks only that it is an object, and its reader
  (`oocToggleValues` in `shared/ooc.ts`) ignores non-string values. It travels in `.risup` files; the upstream export
  omits it.
- Await `changeLanguage` before reading the new `language` object. Read strings at the point of use. English ships with
  the app. Other locales load on demand and merge over English. Only the latest request applies. A failed load falls
  back to English and can be retried.
- `settingsOpen` and `SettingsMenuIndex` control the page. The picker stores `openPresetList`, `openModelPresetList`,
  and `openPersonaList` hold `false` when closed, `true` for a tab pick, or `{ chatRef }` for a chat binding.

## Coupling

- Follow [Input hooks](chat-pipeline.md#input-hooks) for how the composer uses the saved list and each chat's selection.
- Follow [LLM settings](llm-requests.md#settings-pages) for Connections and slot edits,
  [API Keys](llm-credentials.md#key-settings-pages) for the key pages, and [media settings](media-aux.md#settings) for
  auxiliary slots and image providers.
- Follow [characters and modules](characters-modules.md#files) for the module and persona pages,
  [translation settings](translation.md#settings) for the translator pages, and
  [Structured Memory](structured-memory/writer.md#recipes) for writer prompt editing.
- Follow [backups](backup-sync-hub.md#flows) for file import and export, [diagnostics](diagnostics.md#files) for support
  reports, and [plugins](plugin-sandbox.md#files) for Plugin Settings and Plugin Data.
- For device controls, follow [Remote send](network-jobs.md#remote-send) for delivery and
  [Home screen](app-shell.md#home-screen) for the host entry point.
- The candidate and inlay lists in `Storage/StorageCleanup.svelte` have separate page controls. Select all covers the
  entire filter. `src/lib/Setting/Pages/Storage/StorageAssetPreview.svelte` shares one observer and uses the lease-free
  `loadAssetPreview` in `src/ts/storage/assetLifecycleClient.ts` ([asset client](assets.md#asset-client)).

## Invariants

- Keep `SettingItem` and `SettingSection` ids stable. Move a definition between leaf arrays with its id and update both
  pages' `itemsById` lists. Each non-header item needs exactly one search destination, even when two pages render it.
  Chat-format items also appear in `OobaSettings` and always jump to Connections.
- In a collapsible section, `CustomModelsSettings` takes `componentProps: { noAccordion: true }` and
  `BanCharacterSetSettings` renders the toggles directly.
- Keep a conditional item with the item its condition reads. A page-wide gate such as `translator` or `translatorType`
  can span sections, including Translation's Behavior and Cache.
- See `getSettingValue` and `setSettingValue` in `src/ts/setting/utils.ts` for read and write precedence.
- `SettingCheck` leaves an absent optional field unset on mount, including in collapsed groups. `CheckInput` displays it
  as false until a user edit.
- `SettingNumber` with `clampOnCommit` ignores non-finite input while typing and restores the default on empty commit.
  `display.completionWaitMaxSeconds` and `storage.chatTrashDays` use `wholeNumber`. Chat history uses its shared
  normalizers. See `COMPLETION_WAIT_MAX_SECONDS`, `CHAT_TRASH_DAYS` and `CHAT_HISTORY_*` in `shared/database.ts`. The
  limits the server deletes data by (request history size, chat trash days, chat history days and size) set
  `writeOnCommit`: only `change` writes, and an emptied box or one the page closes over keeps the saved number.
- `SettingSelect.svelte` and `SettingSegmented.svelte` preserve the saved value on mount and when available options
  change. A select shows an unavailable value as disabled. A segmented control with no matching value leaves every
  segment unpressed. Only explicit choices write through `updateSettingValue`.
- Keep secrets out of preset fields. Use `llmSecrets` for profile credentials and `src/lib/UI/GUI/SecretInput.svelte`
  with a `SecretPath` for replacements and clears. See [API Keys](llm-credentials.md#key-settings-pages) and
  `downloadPreset` in `src/ts/storage/presets.svelte.ts`.
- Render an auxiliary credential as `<SecretInput kind="secrets" path=…>`, or a data-driven `credential` setting item
  (`SettingCredential.svelte`). Bind only the readable `secrets` siblings through `settings.secrets.<field>`. Every
  credential value reads as `""` through the settings views; ask `auxSecretSet` or `secretStatus` whether one is set.
- Bind a Connections field through `profileForSlot(() => ({ profileId }))`, as in `Model/ModelProfileEditor.svelte`. A
  root binding would edit the main slot instead of the connection on screen.
- A setting textarea tied to a selected record passes its id as `popupEditorContext`, including Memory's preset
  screening textareas. See [GUI primitives](ui-theming.md#gui-primitives) for popup write-back rules.
- Preserve misspelled keys: `PresensePenalty`, `seperateParameters`, `seperateModels`, `JinjaTemplate`.
- Preserve the prompt preset's `seperateParametersEnabled` and `seperateParameters` for saved records and preset files.
  The live `providers` record omits these compatibility fields.
- Prompt edits must keep the `PromptItem` discriminated shape and reassign arrays after splicing.
  `normalizePromptTemplate` (`shared/presets.ts`) handles imports.
- The Prompt page imports images and Bias by the preset id captured before the file chooser. Bias import requires every
  row to pass `isBiasEntry` (`shared/presets.ts`). For whole presets, `normalizePreset` keeps valid rows and drops
  malformed ones on client and server.
- Prompt and Request Rules drag previews and drops recheck that the source index still exists in the live list.
  `PromptSettings.svelte` also clears the drag when the edited preset changes.
- Item and section labels accept dotted keys via `languageText`. Select and segmented option `labelKey` values index
  `language` directly and need top-level keys.
- A prompt preset's `archived` (`PROMPT_PRESET_LOCAL_FIELDS`) controls the list view and Ctrl+1..9 numbering. Selection,
  chat bindings and `presetChain` read the whole list.
- `PromptSettings.svelte` displays and counts a missing `editedPreset.promptTemplate` as empty without initializing it.
  Pass the original value to `templateCheck` in `shared/prompt/templateCheck.ts`. A missing template has no warnings,
  while an explicit `[]` raises missing-entry warnings.

## Recipes

- For a page, add a menu index in `src/ts/settingsMenu.ts`, a slug in `SETTINGS_PAGES`, entries in `navGroups` and
  `pages` in `Settings.svelte`, and a page hit in `searchIndex.ts` (`PAGES`). Check routing, search and
  `e2e/settingsPages.spec.ts`.
- For a declarative setting, [define and default its field](persistence.md#recipes). Add a `SettingItem` to the page's
  leaf array in `src/ts/setting/*Data.ts` or `*Data.svelte.ts` and English keys in `src/lang/en.ts`. Leave spacing to
  the [renderer](#renderers-and-credential-links). Check `pnpm check`, an old DB, language switching and search.
- For a sectioned page, place the item's id in `itemsById`, just after any item it depends on. Give a new section a
  globally unique `id` and English keys for the title and any description or badge. Add new sectioned pages to `PAGES`
  in `src/ts/setting/settingsPageSections.test.ts`.
- For a new leaf array, include its items exactly once in `getFullSettingsData` in `searchIndex.ts` and register their
  destinations with `placeSections` or `placeItems`. Test both with `src/ts/setting/searchIndex.test.ts`.
- To add a custom setting, add its ID to `PagePanels` in `customComponents.ts` and the page's `setCustomComponents`
  call. Set `type:'custom'`, `componentId` and any `componentProps` on the item.
- For a preset field, give it a default in `shared/presets.ts` and use that module's field ownership contract. Edit
  connection and capacity fields on Connections, slot choices in Model, and prompt fields in Prompt. Verify switching,
  hotkeys, and export/import.
- Edit copy with its component. Add strings to `en.ts`, use `language.<path>` and optionally add locale overrides.
- To expose a locale, update `localeLoaders` in `src/lang/index.ts` and the picker in
  `src/ts/setting/languageSettingsData.svelte.ts`. Check first-boot matching in `src/ts/bootstrap.ts`
  (`BROWSER_UI_LANGUAGES`, `BROWSER_UI_LANGUAGE_MAP`) and the separate `translang` export list (`langs`).

## Tests

- Focused:
  `pnpm --silent test:agent src/ts/setting src/lib/Setting src/ts/storage/tests/settingsViews.test.ts src/ts/storage/tests/settingWrappers.test.ts src/lib/UI/GUI/guiRendering.test.ts src/lang`.
- Shared prompt row and popup identity:
  `pnpm --silent test:agent src/lib/UI/PromptDataItem.test.ts src/lib/UI/popupRowContext.svelte.test.ts`. The Request
  Rules page also exercises the row over real settings records in `RequestInterceptionSettings.test.ts`.
- `pnpm --silent test:agent src/lib/Setting/botpreset.test.ts src/lib/Others/PromptDiffModal.escape.test.ts` covers
  template comparisons from the picker and Escape handling. The Escape test's header describes alert and global-hotkey
  isolation.
- `slow`: none in this area.
- `e2e`: `e2e/settingsPages.spec.ts` for page traversal and writes, `e2e/settingsSpacing.spec.ts` for registry spacing,
  `e2e/presetSelection.spec.ts` for tab selection, and `e2e/chatBinding.spec.ts` for chat binding versus a settings
  pick.
- `installFlatDatabase` (`src/ts/storage/tests/`) installs a fixture into the records, so wrapper and page tests run
  over the real views.
- `src/ts/storage/tests/settingWrappers.test.ts` mounts the wrappers and `SettingRenderer` over the production
  forwarding layer. See its header for mocks.
- `src/lib/Setting/Settings.search.test.ts` mounts the real `Settings.svelte` shell and its jump consumers.
- `src/ts/setting/settingsPageSections.test.ts` checks placement and identity across sectioned pages.
- `pnpm --silent test:agent src/ts/storage/tests/presetIds.test.ts` covers preset files, round trips and conversion.
- `src/lang/index.test.ts` controls locale imports. `languageSettingsData.svelte.test.ts` covers picker and export
  races.
- `src/lang/triggerDescPlaceholders.test.ts` checks placeholder parity for `TriggerV2List`.
- `src/lang/koreanTexts.test.ts` names the questions and failure notices that need a Korean text.
- `MemorySettings.maxMemoryEstimate.test.ts` checks streaming and context edits.
  `MemorySettings.structuredMemory.test.ts` checks the editable settings and preset targeting.
  `MemorySettings.hypaV3Export.test.ts` covers [screening limits](structured-memory/read.md#reply-screening) on import.

## Known Hazards

### Limitations

- `PromptSettings.svelte` updates its token-count fields from template items and `tokenScopeKey` only;
  `tokenCountField.ts` `createTokenCountField` runs counts untracked, so changing a CBS value alone does not refresh
  prompt-template totals. Decision: Combine Audit Fixes, slice 2, [archive](../archived-plan/README.md).
- A row drag within one list remembers the row's index (`PromptDataItem.svelte`): when another tab removes or reorders
  rows of the same preset, or of the request interception rules, during the drag, the drop moves the row that slid into
  that index. A drag onto another preset drops nothing. Decision: owner, 2026-11-21 (found-issues review): visible,
  undone by one move, and it needs another tab's change inside one gesture.
- A live update of the `providers` section installs new rule objects, so an unchanged rule's row identity changes
  (`recordValueIdentity` in `PromptDataItem.svelte`), `TextAreaInput.svelte` closes the popup session as stale, and text
  typed in a rule's popup editor is not written back but kept as an unsaved draft (`src/ts/gui/editorDrafts.svelte.ts`).
  Removing an earlier rule also collapses the row. Saved text and inline edits are kept. Decision: owner, 2026-11-21
  (found-issues review): it needs the user's second device, and a fix changes the shared popup guard.

### Gotchas

- Conditions read `ctx.preset` for prompt fields, `ctx.modelPreset` for slot configuration, and `ctx.modelProfile` for
  connection and capacity fields; model capability gates read `ctx.modelInfo`.
- Search an item by id before locating its definition. Prefixes such as `acc.`, `adv.`, and `display.` follow the item
  across page moves.
- Extra margins can add to `SettingRenderer.svelte`'s gaps. Custom components set their own outer margins, as in
  Display's `ColorSchemeSelect`, `CustomColorSchemeEditor`, `CustomTextThemeEditor` and `CustomBackgroundToggle`. After
  registry controls, use `first-handwritten-parameter` in `PromptPresetSettings.svelte` to add a gap after a row and
  reuse a field's bottom margin.
- The preset list (`botpreset.svelte`) reads each row through its record wrapper. Check the
  [preset reorder measurements](../reports/measurements/client/preset-reorder-2026-10-05.md) before changing that path.
- `pluginDevelopMode`, `forceProxyAsOpenAI`, `moveInsteadOfCopyOnCMPConvert`, and `personaNote` are persisted `ui`
  toggles with no reader and no settings item; their fields, defaults, and `shared/sections.ts` places stay for saved
  data.
- Archived group prompt fields `groupOtherBotRole` and `groupTemplate` remain in the preset schema.
  `PromptSettings.svelte` leaves them out of the editor. See [Archived groups](characters-modules.md#archived-groups).
- `PromptSettings.svelte` shows the `promptSettings.sendName` checkbox only while it is `true`, so it can be turned off
  but not on. Prompt assembly still reads it.
- `globalscript` (`settings.globalscript`) and the global lore-book pages (`settings.loreBook`,
  `selectedLoreBookPage()`) have no settings page.
