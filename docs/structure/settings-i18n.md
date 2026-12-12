# Settings UI, Bot Presets, Prompt Template Editor, i18n

## Scope

- Owns:
  - the declarative settings registry and its wrappers,
  - settings navigation and pages,
  - the Model and Prompt pages, their preset lists and switching, and prompt preset import and export,
  - the prompt template editor and prompt diff,
  - language files and switching.
- Paths: `src/ts/setting/*`, `src/ts/settingsMenu.ts`, `src/lib/Setting/**`, `src/lang/*`,
  `src/lib/UI/PromptDataItem.svelte`, and `src/lib/Others/PromptDiffModal.svelte`. Check individual settings files with
  `pnpm docs:owner <path>`.
- DB defaults and migrations → [persistence](persistence.md#recipes). Prompt item execution →
  [chat pipeline](chat-pipeline.md#flows). Feature-owned settings pages → [Coupling](#coupling).

## Files

Look for contracts in module headers, export comments, and component `<script>` blocks.

### Registry and helpers

- `src/ts/setting/types.ts`: the schema, `SettingItem`, `SettingContext`, `SettingSection`, `SettingType`,
  `SettingOptions`. `bindKey` and `bindPath`'s first segment are a `SettingsRootKey` of
  `src/ts/storage/settingsViews.svelte.ts`.
- `src/ts/setting/sections.ts` `itemsById`: a section's items, taken from a leaf array.
- `src/ts/setting/settingRegistry.ts` `settingRegistry` (a `SettingType` to its wrapper) and
  `src/ts/setting/customComponents.ts` (`PagePanels`, `setCustomComponents` and `getCustomComponents`). A page imports
  and provides its own custom panels so even a first jump finds the target row on the next tick.
- `src/ts/setting/utils.ts`: `getSettingValue`, `setSettingValue`, `updateSettingValue` (the wrappers' write),
  `checkCondition`, `getLabel`, `settingContext` (the context both renderers build) and `sectionHasVisibleItems`.

### Settings search and jumps

- `src/ts/setting/searchIndex.ts` supplies the full catalog through `getFullSettingsData()` and ranks queries through
  `searchSettings` (`src/ts/util/koreanSearch.ts` `matchText`, `SETTING_HIT_LIMIT`). See its module header for placement
  and `SETTING_LOCATIONS`, `settingLocation`, `SettingOpener` and `SettingHit` for destinations.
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

- `src/lib/Setting/SettingRenderer.svelte` renders individual items (`data-setting-id`).
  `src/lib/Setting/SettingsSections.svelte` renders groups (`data-settings-section`) and their optional accordions.
- For item spacing, see `spacingKinds` and the `data-spacing-kind` rule in `SettingRenderer.svelte`.
- `src/lib/Setting/Wrappers/Setting*.svelte`: registry controls. See `updateSettingValue` in `src/ts/setting/utils.ts`
  for function-binding writes and [Invariants](#invariants) for normalization and unavailable choices.
- `src/ts/setting/credentialLinks.ts`: `CREDENTIAL_OWNERS` (a shared credential's one editing place),
  `openCredentialOwner`, `takeCredentialRequest`, `scrollToCredential`. `src/lib/Setting/CredentialStatusLink.svelte` is
  the status and "Edit in …" link elsewhere.

### Settings navigation

- `src/lib/Setting/Settings.svelte`: `navGroups`, the search field (`language.settingsSearch`), and `runJump`. Its
  module-script `pages` table maps each menu index to a page imported on first open (`lazyComponent` in
  `src/ts/gui/lazyComponent.svelte.ts`). The page container, and with it `runJump`, mounts only after that import. The
  shell imports `searchIndex.ts` on the first nonblank query. Enter during the import opens the first match unless the
  query changes, the page changes or the input unmounts.
- `SettingsMenuIndex` selects the page: the named values in `src/ts/settingsMenu.ts` (re-exported by
  `src/ts/stores.svelte.ts`), the URL slugs in `src/ts/router/routes.ts` ([app-shell](app-shell.md)). Other pages go by
  number, such as 13, the prompt template editor.
- `src/lib/Setting/Pages/Model/ModelMenuTabs.svelte`: the Model menu, one sidebar entry over Preset, Connections, and
  API Keys (Connections in `llm-requests.md`, API Keys in `llm-credentials.md`).

### Pages

Pages live in `src/lib/Setting/Pages/`.

#### Core input and display pages

- Declarative: `AccessibilitySettings`, `InteractionSettings`, `AdvancedSettings`, `StorageSettings`, and
  `DeviceLinkSettings` (the header array, then `SettingsSections`), `DisplaySettings` (sectioned per tab),
  `ChatFormatSettings`, and `LanguageSettings` (the UI language only).
- Interaction › Input holds the send key per platform: `acc.sendWithEnter` binds `sendKeyDesktop` and
  `interaction.sendKeyMobile` binds `sendKeyMobile`. Both read through `resolveSendKeyMode` in `shared/database.ts`,
  which falls back to legacy `sendWithEnter`. A desktop edit first materializes an unset `sendKeyMobile` to its current
  resolved mode, then updates `sendKeyDesktop` and `sendWithEnter` in one batch. See
  [Composer and drafts](chat-pipeline.md#composer-and-drafts).
- Advanced › Requests & tools registers `DiagnosticsPanel`, `BrowserLogPanel`, and `TrafficPanel` as searchable custom
  items in `src/ts/setting/advancedSettingsData.ts`. See [browser diagnostics](diagnostics.md#browser).
- `DeviceLinkSettings` publishes a device name after 300 ms of quiet or on change, page hide or unmount.
  `Device/DeviceNameInput.svelte` follows newer `clientName` values from other tabs. `Device/RemoteHostControls.svelte`
  selects the host by name, requests a host reload, and sets the browser's local fallback preference.
  `Device/HostModeButton.svelte` enters the host lock screen and `Device/HandoffToggles.svelte` edits handoff
  preferences. See [State](#state).
- Display's Notifications section holds `display.notification` (`NotificationToggle`) and then
  `display.completionWaitMaxSeconds`. See [Invariants](#invariants) for commits and
  [plugin sandbox](plugin-sandbox.md#state) for the remote completion hold.
- Display's Custom CSS section includes `Display/CssImportHosts.svelte`. It validates exact domains or HTTPS URLs
  through `shared/cssImportPolicy.ts`, then writes `ui.allowedCssImportHosts` through the CSS trust actions so chat
  styles update immediately. The approval policy and session banner belong to
  [CSS rendering](cbs-rendering/display.md#shared-styles).

#### Model, memory, and page-level settings

- `ModelSettings` and `PromptPresetSettings` combine handwritten preset controls with registry items. See
  [Model settings pages](llm-requests.md#settings-pages) and [aux selectors](media-aux.md#settings).
- `ModelSettings` shows `saveSignatures` for a `geminiThinking` model regardless of streaming. See
  [LLM requests](llm-requests.md#flows) for signature handling and [Settings pages](llm-requests.md#settings-pages) for
  the streaming controls shared with Connections.
- `MemorySettings` combines handwritten memory providers, presets, embedding model and `supaMemoryKey` controls with
  `memorySettingsData.ts`. Its module header describes the Legacy selector and always-available HypaV3 and Structured
  Memory blocks. The HypaV3 ratio estimate counts zero template tokens for a missing or null template. During a stream
  it samples CBS without tracking the changing message and recounts when the stream ends. Search's `supaMemoryBranch`
  mirrors the SupaMemory branch.
- The Structured Memory Display block in `MemorySettings.svelte` edits `eventsPerGroup`, `threadReminderTurns`, and
  `chapterAuto` on the same memory preset as the budget controls. Follow the
  [writer guide](structured-memory/writer.md#state) for their runtime effects and limits.
- Its Recording block edits the preset's `stageProfiles`: one connection select per stage, whose first option stores
  `""`. An id that names no connection stays selected under a deleted label. See
  [a writer run](structured-memory/writer.md#a-writer-run) for the calls each stage covers.
- `advancedWriterInput` saves a typed number immediately when `normalizeStructuredMemorySettings` keeps it unchanged.
  Otherwise it waits for the change event before applying the limits. Switching presets discards unfinished input.
- The block's advanced writer settings edit `patchBatchEvents` and `patchFlushImportant`. See
  [deferring page updates](structured-memory/page-updates.md#deferring-page-updates) for when page updates wait.
- `StructuredMemoryPrompts.svelte` captures the memory preset ID before confirming fine-tuning and fetching defaults.
  `setStructuredForPreset` resolves that ID again before writing, so a switch preserves the target and a deletion skips
  the write.
- `ImageGenerationSettings` (provider controls, `NAIApiKey`, WaveSpeed LoRA rows) and `VoiceSettings` (TTS, Emotion
  Images): runtime behavior is in [media](media-aux.md).

#### Media, storage, and hotkey pages

- `ImageGenerationSettings.svelte` edits the ComfyUI API workflow as text at
  `settings.memoryTranslateMedia.comfyConfig.workflow`. `importComfyWorkflow` stores the original JSON text after a
  syntax check and keeps the current workflow on cancel or a parse error.
- The NovelAI Vibe picker validates every model's encoding parameters and saves the version, identifier, thumbnail and
  encodings. A malformed saved file keeps its upload and Delete controls. An absent reference strength displays the
  generation default of 0.5 until edited.
- After saving the asset, `uploadImage` sets the reference ID and clears any legacy inline bytes in a single
  `batchRecordWrites` call. A new pick or clear supersedes earlier uploads for its slot. Unmount fences pending commits.
  See [image generation](media-aux.md#image-generation) for reads.
- Choosing a WaveSpeed text-to-image model clears the reference mode and image and ignores any pending upload's result.
  Image-to-image models keep the reference. The picker sorts by display name, using the model ID for a missing name.
- `StorageSettings` (menu 23): its sections read the page's `Storage/storageController.svelte.ts` (via
  `Storage/storageContext.ts`), so polling ends with the page.
- Storage › Data health (`storage.healthPanel`, `Storage/StorageHealth.svelte`) scans and repairs through
  `src/ts/storage/dataHealthClient.ts` ([client](persistence.md#settings-records)). Repair saves pending changes with
  `flushResources` first and sends the scanned report's epoch, so a changed resource epoch refuses it. The server
  snapshots before repairing ([Data health](self-host-server.md#data-health)).
- Storage › Chat trash renders `storage.chatTrashDays` from `src/ts/setting/storageSettingsData.ts` and writes the `ui`
  record. The help warns that lowering the value can delete chats at the
  [next purge](server-resources.md#chat-trash-retention).
- Storage › Chat history renders the four `ui` settings the [chat history pass](chat-history.md#flows) reads at each
  run: the switch, the interval, the retention days, and the size cap. The custom item `storage.chatHistoryPanel`
  follows them: `Storage/StorageChatHistory.svelte` shows the history's status, "Run now", and the chats with captures
  ([chat history](chat-history.md#files) owns it).
- The [backup guide](backup-sync-hub.md#upstream-database-export) explains the draft exclusion notice beside Take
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
- `PluginSettings`: its per-device controls and withheld banner are in [off here](plugin-sandbox.md#off-on-this-device).
- Input hooks and Request Rules are handwritten pages. Their titles are searchable through `searchIndex.ts` and their
  rows have no individual `SettingItem` anchors.
- `CreditsPage` (menu `CREDITS_SETTINGS_MENU`, route `credits`): project names and links in the component's `groups`,
  descriptions and license in `creditsPage` in `src/lang/en.ts`. Update the component's references and the
  Acknowledgements in `README.md` together.
- Other handwritten pages: `PromptSettings`, `OobaSettings`, `OpenrouterSettings`, `UserSettings`, `ThanksPage`,
  `UpstreamImportReport`, `Advanced/BanCharacterSetSettings`, `Display/*`, and `Device/*`.

### Preset lists

- `src/lib/Setting/botpreset.svelte` (both preset lists). `App.svelte` mounts one list per store (`openPresetList`,
  `openModelPresetList`).
- `src/ts/storage/presets.svelte.ts`: `importPreset`, `downloadPreset`, and `changeToPreset`. See [Flows](#flows) for
  picking and the share consumer.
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

- `src/lib/UI/PromptDataItem.svelte` edits one `PromptItem`, preserving/normalizing `text`, narrow `PromptRole`
  (`"assistant"` to `"bot"`, cache `"all"` or other values to `"system"` via `normalizePlainRole` and `isPlainRole`),
  and `type2` (`isPlainSpecialType`) across `plain`/`jailbreak`/`cot` type transitions. `PromptSettings` supplies the
  preset's `promptSettings`. Request Rules supplies a single plain type, `showType2={false}`, `cbs={false}`, and its
  `extra` rule controls. See the component's `Props` and `popupMode` for how those options affect the editor.
- `PromptSettings.svelte`'s toolbar expands or collapses every row (also Ctrl+Alt+O) and adds a row of the chosen type
  from `itemDefaults`, opened. A new `PromptItem` type needs an `itemDefaults` entry, which its `satisfies` check
  enforces, and a `language.promptEditor.types` label. Open rows are indices in `openedItemIndices`, cleared on a preset
  switch. The Template tab checks the template and counts both token totals while visible. The Settings tab skips both,
  including when opened inline under Others.
- `botpreset.svelte` passes both preset ids to `src/lib/Others/PromptDiffModal.svelte`. It tracks both across reorders
  and closes if either disappears. A missing or null template has no cards. `getPromptCards` includes prompt roles,
  Cache items, the Author's Note default and the Chat card's original-role toggle. Card, Raw and Legacy treat a missing
  default as empty and a missing toggle as off. Line and Intraline share word comparisons. Above `MAX_WORD_EDITS`, both
  sides highlight the entire changed line or Legacy block. See [preferences](#state).
- `src/lib/Setting/OocToggleEditor.svelte` edits a forced-toggle map through `definitionsText`, `value`, and `onchange`.
  `PromptSettings` supplies its own definitions and map inside the OOC session toggles accordion, with `oocForcedCount`
  for the badge. The [OOC panel](ui-theming.md#dialogs-popovers-and-portals) supplies the chat's map.

### Languages

- `src/lang/index.ts` exports `language` and `changeLanguage`. `src/lang/en.ts` exports `languageEnglish`, the full key
  set and type. Locale files provide `DeepPartial` overrides. Follow [UX copy and glossary](../ux-copy.md) for wording,
  slot budgets, and Korean terminology. See [Recipes](#recipes).

## Flows

- A registry edit writes synchronously through its wrapper and the settings view to the owning record. The
  [save cycle](resource-sync.md#save-cycle) queues the record write.
- Search: `searchSettings` → `openSetting` → page keyed by menu and `jumpVersion()`. The page's mount points consume the
  destination before `Settings.svelte` handles the scroll, highlight or unavailable note in `runJump`. Display takes the
  requested tab, Prompt reads its submenu, and Connections selects the hit's main-slot profile before the editor mounts.
  Only available hits open sections or accordions. See [jump entrypoints](#settings-search-and-jumps).
- `finishJump` clears the pending destination while preserving its page key. A new jump or an unmount invalidates a
  pending scroll. Available page and tab hits only navigate.
- Pickers pass their explicit target to `pickBinding` in `src/ts/storage/chatBindingPick.ts`. Follow
  [Chat binding](chat-metadata.md#chat-binding) for the tab and chat targets.
- When the named chat disappears or enters the Trash, `botpreset.svelte` and `listedPersona.svelte` close. If a pick
  reaches `pickBinding` first, it refuses an inactive target and leaves both the binding and tab selection alone.
- The share receiver in `src/ts/characterCards.ts` consumes a cached preset only after `importPreset` returns its new
  id. See the `importPreset` contract for cancelled and refused files.
- The preset list and Playground share [SillyTavern prompt conversion](chat-pipeline.md#prompt-and-templates). Both
  prefer the global order, falling back to the first usable order. In the preset list, a file lacking `presence_penalty`
  produces `NaN` during conversion. `normalizePreset` supplies the `PRESET_DEFAULTS.PresensePenalty` value.
- Memory preset Select, Create, and Import call `selectMemoryPreset` in `MemorySettings.svelte`. Import captures its
  target before the file chooser. If that chat disappears, the newly imported preset stays in the list and the default
  selection stays put. Delete repairs `selectedId` only when it names the deleted preset.
- See [backup flows](backup-sync-hub.md#flows) for the Storage page's snapshot wait, refusals and notices.
- `bootstrap.ts` installs records before applying the UI locale and awaits the locale before and after journal recovery.
  Its `watchRemoteRecords` reapplies the locale and display settings after a remote `ui` record is installed. A local
  change uses `lang.uiLanguage`'s `setValue` in `src/ts/setting/languageSettingsData.svelte.ts`.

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
- `maxContextOverride` / `maxContextOverrideSize` (zero means unset) replace the main profile's `maxContext` for the
  server request and tab CBS roots; plugin roots and the settings root still expose the profile value.
- `settings.ui.memoMarkdown` is an optional synced boolean with no default. The
  [memo panel](ui-theming.md#dialogs-popovers-and-portals) changes it for all chats.
- `PromptDiffModal.svelte` saves its view preferences in `settings.ui.promptDiffPrefs`.
- `oocToggles` (prompt preset, default `{}`, bare toggle keys) holds the toggle values an OOC question forces; a chat's
  own `oocToggles` replaces it whole. `normalizePreset` checks only that it is an object, and its reader
  (`oocToggleValues` in `shared/ooc.ts`) ignores non-string values. It travels in `.risup` files; the upstream export
  omits it.
- `changeLanguage` replaces the exported `language` object. Read it at the point of use so module initialization cannot
  capture stale strings. It is async: English is bundled and the other locales are imported on first use. Only the
  latest call applies, and a failed import falls back to English. Await it before reading `language` for the new locale,
  as the `lang.uiLanguage` setter and the `translang` export do.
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

- Follow `SettingItem` and `SettingSection` in `src/ts/setting/types.ts` for stable item ids and section ids.
- A moved item's definition moves to its new page's data file (its leaf array), keeping its id, and leaves its old leaf
  array, so it disappears from its old page by itself.
- Build sections with `itemsById` from the leaf arrays in `getFullSettingsData`. See `SettingSection` for which sections
  collapse. In a collapsible section, `CustomModelsSettings` takes `componentProps: { noAccordion: true }` and
  `BanCharacterSetSettings` renders the toggles directly.
- Keep a conditional item with the item its condition reads. A page-wide gate such as `translator` or `translatorType`
  can span sections, including Translation's Behavior and Cache.
- See `getSettingValue` and `setSettingValue` in `src/ts/setting/utils.ts` for read and write precedence.
- `SettingCheck` leaves an absent optional field unset on mount, including in collapsed groups. `CheckInput` displays it
  as false until a user edit.
- `SettingNumber` commits a `clampOnCommit` item as that option's comment in `src/ts/setting/types.ts` describes:
  `display.completionWaitMaxSeconds` and `storage.chatTrashDays` with `wholeNumber`, and the chat history numbers
  through the server's normalizer. While typing, non-finite input leaves the record alone. Bounds and defaults come from
  `COMPLETION_WAIT_MAX_SECONDS`, `CHAT_TRASH_DAYS`, and the `CHAT_HISTORY_*` ranges in `shared/database.ts`.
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
- The Prompt page replaces Bias only when every row in the JSON file passes `isBiasEntry` (`shared/presets.ts`). For
  whole presets, `normalizePreset` keeps valid rows and drops malformed ones on the client and server.
- Prompt and Request Rules drag previews and drops recheck that the source index still exists in the live list.
  `PromptSettings.svelte` also clears the drag when the edited preset changes.
- See `SettingSelect.svelte` for option labels and `changeLanguage` in `src/lang/index.ts` for the English fallback.
- A prompt preset's `archived` (`PROMPT_PRESET_LOCAL_FIELDS`) controls the list view and Ctrl+1..9 numbering. Selection,
  chat bindings and `presetChain` read the whole list.
- `PromptSettings.svelte` reads a missing `editedPreset.promptTemplate` as an empty list for display, checks and token
  counts. Its mount leaves the field unset.

## Recipes

- Add a settings page: give it a menu index in `src/ts/settingsMenu.ts`, a slug in `SETTINGS_PAGES`, a navigation entry
  and a `pages` entry in `Settings.svelte`, and a page hit in `searchIndex.ts` (`PAGES`). Register its section arrays
  for item search with `placeSections` or standalone arrays with `placeItems`. Check the route, page search and
  `e2e/settingsPages.spec.ts`.
- Add a declarative setting:
  1. Define and default its field using the [persisted field recipe](persistence.md#recipes).
  2. A `SettingItem` in the page's data file (`src/ts/setting/*Data.ts` or `*Data.svelte.ts`). It takes no margin: the
     renderer spaces it by its kind ([Renderers](#renderers-and-credential-links)).
  3. The English key in `src/lang/en.ts`, plus optional locale keys.
  4. Verify `pnpm check`, loading an old DB, language switching, and settings search.
- Add a setting to a sectioned page: add the `SettingItem` to the page's leaf array as above, then its id to the
  section's `itemsById` list (right under the item its condition reads, if any). A new section needs a globally unique
  section `id` and `en.ts` keys (dotted paths allowed) for its title and any description or badge.
  `src/ts/setting/settingsPageSections.test.ts` fails on an unplaced or doubled item; a new sectioned page goes into its
  `PAGES`.
- To add a custom setting, add its ID to `PagePanels` in `customComponents.ts` and the page's `setCustomComponents`
  call. Set `type:'custom'`, `componentId` and any `componentProps` on the item.
- Add a preset field: give it a default in `shared/presets.ts` and use that module's field ownership contract. Edit
  connection and capacity fields on Connections, slot choices in Model, and prompt fields in Prompt. Verify switching,
  hotkeys, and export/import.
- Add a string: add it to `en.ts`, use it as `language.<path>`, and optionally add partial locale entries. Keep wording
  and Korean terms aligned with [UX copy and glossary](../ux-copy.md) and edit strings alongside their rendering
  components rather than bulk-paraphrasing a locale file in isolation.
- Expose a UI locale using the module header in `src/lang/index.ts`. First-boot browser matching is separate from manual
  selection. The `translang` picker action has its own export-only `langs` list in
  `src/ts/setting/languageSettingsData.svelte.ts`.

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
- `src/ts/setting/settingsPageSections.test.ts` `PAGES`: the sectioned-page inventory that the placement check runs
  over.
- `src/lang/triggerDescPlaceholders.test.ts` checks placeholder parity for `TriggerV2List`.
- `MemorySettings.maxMemoryEstimate.test.ts` checks initial estimates, streaming replies and max context edits.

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
- Leave per-item margin utilities out. Margins outside the properties governed by `SettingRenderer.svelte` still apply
  and can add to the gap. See its `data-spacing-kind` rule for precedence and handwritten neighbors.
- The rule does not reach inside a custom component: one that sits beside a row or a field sets its own margins so its
  edges read as that neighbour's kind would (Display's `ColorSchemeSelect`, `CustomColorSchemeEditor`,
  `CustomTextThemeEditor`, and `CustomBackgroundToggle` say which side they supply).
- For a handwritten parameter after registry controls, follow `first-handwritten-parameter` in
  `PromptPresetSettings.svelte`. It supplies the gap after a row and uses the existing spacing after a field.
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
