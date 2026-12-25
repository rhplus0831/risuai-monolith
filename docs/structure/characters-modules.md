# Characters, Cards, Modules, Personas

## Scope

- This guide covers character CRUD, favorites, versions, archive filters and the editor. It also covers card and chat
  files (PNG tEXt, JSON, CharX, V2/V3 and off-spec Tavern), module activation, conversion and `.risum`, personas and
  shared folder membership.
- Related owners cover [catalog sorting, menus and recent chats](ui-theming.md#character-catalog-and-recent-chats),
  [lorebook editing and overrides](lorebook-editor.md#scope), [lore activation](chat-pipeline.md#lore-matching),
  [`saveAsset`](assets.md#asset-sources), [preset files and folders](settings-i18n.md#preset-lists) and
  [Realm access](backup-sync-hub.md#realm-access).

## Files

Read the module header or the named entrypoint with its code.

### Cards and CharX

- `src/ts/characterCards.ts` owns card files, drops, links and hub helpers (`hubURL`). Its header explains
  `statics.imports`. Trace `importCharacterProcess` through `readPngCard`/`importPngCard`,
  `readCharxCard`/`importCharxCard`, `importCharacterCardSpec` and `convertOffSpecCards`. For export see `exportChar`,
  `exportCharacterCard`, `createBaseV2`, `createBaseV3` and `JSON_EXPORT_ASSET_LIMIT`.
- Tab codecs are `PngChunk` (`readGenerator`, `write`, `streamWriter`) in `src/ts/pngChunk.ts` and `CharXImporter` /
  `CharXWriter` in `src/ts/process/processzip.ts`.
- `shared/charxImport.ts` defines entry rules and ZIP parsers for `server/src/routes/importCharx.ts`. See
  [server file imports](server-backups.md#file-imports) for this route and `server/src/routes/importPng.ts`.
- `src/ts/lowLevelAccessImport.ts` owns `confirmLowLevelAccessImport` and how to retain the answer.

### Characters

- `src/ts/characters.ts` owns the add dialog (`addCharacter`), `createNewCharacter`, `changeChar`, `removeChar`,
  `restoreChar`, `duplicateCharacter`, `toggleCharacterFavorite`, chat files (`importChat`, `exportChat`,
  `exportAllChats`) and images (`addCharEmotion`, `changeCharImage`). For the store's `addCharacter` see
  [creation](#character-creation).

### Modules

- `src/ts/process/modules.ts`: `RisuModule`, the codecs (`exportModule`, `exportModuleLegacy`, `readModule`), the
  imports, `getModules` and its `getModule*` getters, `applyModule`, and `moduleUpdate`.
- `shared/moduleImport.ts` defines the `.risum` layout and `decodeModuleMain` for the tab and
  `server/src/routes/importModule.ts`. `src/ts/rpack/` re-exports `encodeRPack`/`decodeRPack` from `shared/rpack.ts`.

### Module import

- `importModule` dispatches files in `src/ts/process/modules.ts`. For `.risum` see `importModuleFile`,
  `prepareModuleImport` (including `prepareLorebookImport`) and [`addImportedModule`](#saving-imported-records).
  `importMCPModule` in `src/ts/process/mcp/mcp.ts` adds a URL directly without waiting for a save.

### Personas and conversion

- `src/ts/interchangeability.ts` converts between modules and characters. `convertCharacterToModule` marks generated
  `@@indicator` lore with `bookVersion: 2` and preserves copied entry versions. `convertModuleToCharacter` rejects MCP.
- `src/ts/persona.ts` owns `changeUserPersona`, `selectUserImg`, `exportUserPersona` and `importUserPersona`.
- `src/lib/Setting/Pages/PersonaSettings.svelte` edits `editedPersonaRecord` and tracks `openFolderId`. See
  `src/lib/Setting/Pages/personaGrid.ts` for `reorderShown` and `src/lib/Setting/listedPersona.svelte` for the flat
  picker.

### Character editor

- `src/lib/SideBars/CharConfig.svelte` edits the head, even on a pinned chat. See its header and `createBaseV2` for
  private cards, [editor token counts](ui-theming.md#editor-token-counts) for `shownTab` and
  [Web Push](network-jobs.md#web-push) for `customNotificationMessage`.
- After `importRegex([])`, `CharConfig` rechecks the character and appends to its current `customscript`. Cancel, trash
  or deletion stops the write. Convert to module uses `addModule` to validate before insertion.
- `src/lib/Others/GridCatalog.svelte` uses `sortAndFilterCharacters` and opens `CharacterContextMenu.svelte`
  ([catalog views](ui-theming.md#character-catalog-and-recent-chats)). Both the catalog and `CharConfig` open
  [`CharacterVersionMergeDialog.svelte`](#character-versions).

### Module settings

- `src/lib/Setting/Pages/Module/ModuleSettings.svelte` (edit and create modes, the share button,
  `clearStaleExportWait`), `src/lib/Setting/Pages/Module/ModuleMenu.svelte` (the module editor), and
  `src/lib/Setting/Pages/Module/ModuleChatMenu.svelte` (the chat's and character's module toggles).
- `src/lib/Setting/Pages/Module/moduleCatalog.ts` builds both the catalog and chat menu rows (`moduleCatalog`,
  `catalogRows`). `src/lib/Setting/Pages/Module/ModuleFolderRow.svelte` renders the shared folder row with
  [device-local fold state](ui-theming.md#state).

### Asset pickers and lists

- `src/lib/ChatScreens/AssetInput.svelte`: the chat's sticker picker and additional-asset upload.
- `src/ts/storage/assetQueue.ts`: `savePickedFiles` for the character emotion, sticker, and module asset pickers. See
  [Asset picker writes](#asset-picker-writes) for the record handoff.
- `src/ts/assetList.ts`: `matchingAssetIndices`, `characterAssetNames`, `moduleAssetNames`, the name search of the
  [asset list rows](#asset-list-rows).

### Import transports

- `src/ts/storage/serverImportClient.ts` owns NDJSON, progress and Cancel. `withServerImportWait` uses
  `keepAcrossDialogs` to survive queued dialogs and toasts. See `serverImportErrorMessage` in
  `src/ts/process/modules.ts` for alerts.
- `src/ts/storage/charxImportClient.ts` (`importCharxOverServer`) calls `importFileOverServer`.
  `src/ts/storage/moduleImportClient.ts` (`importModuleOverServer`) calls `importOverServer` with
  `MODULE_IMPORT_RESULT_HEADER` set to `asset-keys`. See `shared/charxImport.ts` and `shared/moduleImport.ts` for
  responses.

## Flows

### Character trash

- `CharConfig.svelte`, `GridCatalog.svelte` and `CharacterContextMenu.svelte` use `removeChar`. The catalog's trash view
  offers `restoreChar` or `permanent` removal. Follow
  [`trashCharacter`, `restoreCharacter` and `deleteCharacterForever`](resource-sync.md#character-trash) to the
  [server](server-resources.md#character-trash-store-side) for generation checks, `trashTime` and expiry.
- Permanent deletion captures epoch, revision and `trashTime` via `captureCharacterTrash` before two confirmations
  (`permanentForce` skips both). A restore, re-trash or edit invalidates it. Only tab-initiated permanent deletion drops
  the id from `settings.ui.characterFavorites`.
- Trash and delete deselect the character. A trashed one cannot be opened (`canSelectCharacter`, `changeChar`).

### Character versions

- The head lists its read-only `characterVersions` snapshots in `versions`. A `Chat.characterVersionId` pin selects the
  [effective card](server-generation.md#effective-character). See [tab](persistence.md#character-versions),
  [routes](server-resources.md#character-version-store-side) and [chat fields](chat-metadata.md#chat-fields).
- `src/lib/Others/CharacterVersionMergeDialog.svelte` takes the selected card as source. Search other untrashed,
  non-group targets by name. The target's old card becomes a snapshot. Unpinned chats keep that snapshot (`pinPrevious`,
  default) or use the new card (`followLatest`).
- Target rows, snapshot labels and metadata use `characterCardVersion` in `shared/characters.ts`. The editor's
  `additionalData.character_version` string wins, even when blank. Otherwise it checks legacy `characterVersion`. Blank
  versions default the label to `v<count + 1>`.
- `chatLoreOverrideOrphaned` lists affected chats and entries. Go back, prune or pin. The dialog shows `stale`,
  `generating`, `groupArchived` and request failures inline. Success names the snapshot and offers `removeChar` for the
  source.
- `CharConfig` shows the open chat's pin or missing snapshot. Its share tab lists snapshots newest first and disables
  `deleteCharacterVersion` for any used by a chat, including trash. Make main (`activateCharacterVersion`) asks about
  `pinUnpinnedChats`, the label and any pruning. Refusals alert. [Speech settings](media-aux.md#limitations) stay with
  the head.
- Merge and make main send the preview's `pruneToken` only after confirmation. Changed chats or overrides require fresh
  review even with identical names.
- Card exports carry only the head. To export a snapshot, clone it with `extractVersionAsCharacter`. The clone opens
  only if available and selection stayed on the same character and chat. An unconfirmed save warns before retry.

### Character duplicate

- `duplicateCharacter` ignores missing, trashed and archived sources and duplicate requests in flight. It pins every
  active chat (`pinChat`) and snapshots each as `ensureFullChatLoaded` resolves. A partial load, a lost or ineligible
  owner, or a captured chat leaving the active list alerts `duplicateFailed` before insertion.
- One `addPreparedCharacter` inserts the head without `versions` and only its unpinned active chats. The
  `characterVersions.duplicateLeftOut` notice counts skipped pins. With no copies, `prepareNewCharacter` supplies the
  first chat.
- Remap character, chat and message ids and message references. Drop server-row state, per-message memory receipts and
  sealed `hypaV3Data`. See `duplicateCharacter` for fields. No Structured Memory records transfer here. For single-chat
  Copy in `SideChatList` see [copies and branches](structured-memory/lifecycle.md#copies-and-branches).

### Card import

- `importCharacterProcess` documents dispatch, PNG batching and the CharX `File`/`Blob` boundary. PNG asset chunks and
  uploaded CharX entries are stored before the card questions. `claimCardAssets` rechecks canonical keys before
  insertion or return for conversion. Missing bytes require successful replay.
- `importModuleFile` asks before uploading a `.risum`. `copyStoredKeys` checks the declared asset count and applies the
  returned keys to the locally prepared module. It accepts older full-module replies without another upload.

### Realm download

Follow [Realm download](backup-sync-hub.md#realm-download) for staging, the card questions, commit, and cancellation.

### Saving imported records

- The cancellable wait ends at handoff. `addImportedCharacter` and `addImportedModule` insert locally and announce
  success after resource acknowledgement, including initial chat writes. The deadline in
  `src/ts/storage/resourceFlushWait.ts` (`waitForResourceFlush`) ends the UI wait with `importSavePending`. The flush
  may continue and journal recovery remains possible.
- `characterURLImport` opens module settings on confirmed save. `#share_module` consumes a locally added share even if
  the save is unconfirmed. See [share target](build-test-platforms.md#share-target).

### Import results

- `readLorebookFile` in `src/ts/process/lorebookImport.ts` serves characters, chats and modules. Validate every selected
  file before appending to a module. `importLoreBook("global")` calls `updateCharacter` by captured id. The `"local"`
  path reloads the captured chat and checks its owner token and `loreWriteFenced`, including feed jobs
  ([lore writers](lorebook-editor.md#lorebook-rows-and-writers)).
- Every supported `importChat` format reaches `addChats`. Repair `memos` with `normalizeLegacyChatMemos`
  (`shared/chatMemos.ts`), validate all chats before writing and retain `characterVersionId` only for snapshots in the
  target's `versions`. [Imported bindings](chat-metadata.md#chat-binding) require confirmation before sending.
- V2 JSON uses `importChatEnvelope` for folders, fresh ids and
  [Structured Memory](structured-memory/lifecycle.md#chat-files) beside `data`. Success requires
  `waitForChatMemoryTransfer` to report every restore ok. Other formats skip that wait. Creating a chat from a capture
  uses [server restore](chat-history.md#routes-and-client).
- HTML import reads escaped JSON from `.idat` via `textContent`, preserving literal entities and angle brackets. An
  empty `note` is valid. Missing embedded data reports `errors.noData`.

### Card export

`exportChar` chooses the format. `exportCharacterCard` and `exportModuleLegacy` read assets in batches. PNG, CharX and
standalone `.risum` downloads use [`LocalWriter`](global-api.md#files). JSON uses `downloadFile`, and embedded modules
use `VirtualWriter`. See the exporter comments for missing assets and failures, and [card formats](#card-formats) for
compatibility.

### Chat exports

- `exportChat` takes a `ChatRef` or captures the selected owner for a chat id. Dismissing the format or persona-name
  picker cancels before pinning. A jump can replace the pinned transcript during the memory read. Recheck completeness
  before copying, retry once, then alert `chatExportIncomplete`.
- `exportAllChats` settles queued saves via `readChatsDetached` and excludes [trash](chat-checkpoints.md#chat-trash)
  before memory reads or memo prompts. JSON exports and the capture dialog use `confirmExportChatMemos` when any
  exported chat has memos. “Leave memos out” comes first. One answer covers the file.
- TXT and both HTML modes use `resolveEffectiveCharacterOrAlert` for `greetingText` (`shared/greetings.ts`) and the
  owner's name, including when `saying` names the owner. Other speakers retain their names. A missing snapshot alerts
  `characterVersions.gone` and stops the export.
- HTML [translation](translation.md#rendered-translation) uses the exported chat. “Hide Persona Name” masks user labels
  and case-insensitive name matches after translation, across inline formatting and in `alt` and `title`, preserving
  tags and image URLs. Last, `mediaGate` closes media of servers the character may not load from, so the opened file
  requests nothing there. An anonymous file omits `.idat` and is view-only.
- “Include Persona Name” embeds `htmlImportCopy` via `escapeHtml` in an HTML file: the chat's name, greeting index and
  switch, and the shown messages with their ids, times and flags. No other chat field goes into the file.
  `BLANK_HTML_NOTE` stands for no note, because RisuAI's import refuses an empty one. HTML files read only the
  Structured Memory row summary and report omitted records on rows or read failure. HTML Embed copies a table. JSON
  files expand legacy Hypa prefixes via `expandLegacyHypa`.

### Drops and deep links

`src/App.svelte` passes drops to `importDroppedFile`. `characterURLImport` dispatches links, cached shares and
launch-queue files. It passes the cached response's `Blob` to the card, preset and module importers.

### Catalog and picker actions

- The + button of `ModuleSettings` stores the new module at once, so its edits save like those of any other module.
  `dropUntouchedModule` takes it away again when the create view closes without content.
- After the export dialog `ModuleSettings` resolves the captured id and exports a detached module. Deletion passes the
  row's `recordValueIdentity` to `removeModule`. `moveModule` rechecks both module and folder from `folderChoices`
  before `moveItemToFolder`. Duplicate ids move together.
- Folder switches include members hidden by search. `ModuleChatMenu` counts members enabled globally or in the chat in
  both toggle and Apply modes. A chat toggle sends only the switched ids (`patchChatList`). A folder toggle skips global
  ids and sends the rest at once. Disabling removes all occurrences in the edited list. Right-click toggles one
  character module only on the head. Pinned chats retain chat switches and show their snapshot's modules in violet once
  loaded.

### Asset picker writes

- Like `CharConfig.svelte`, `addCharEmotion`, `ModuleMenu` and `AssetInput` save every file before appending all rows to
  the latest list in one write.
- `AssetInput` rechecks the same head after picking and saving. Pins can select stickers but cannot upload, even when
  showing the head during a snapshot load.
- `ModuleMenu` checks `captureModule` identity before applying picked regex, lore or saved assets.

## State

- [Resource records](persistence.md#resources) own character, group and persona fields. `shared/personas.ts` defines
  defaults and canonical module links.
- Item lists define existence. Resolve stale or conflicting folder membership with `folderOfItem` or `groupByFolder` in
  `shared/itemFolders.ts`. They serve `moduleFolders`, `personaFolders`, `presetFolders`, `modelPresetFolders` and
  `pluginFolders` (plugin names). Folders affect neither `getModules` / `jobModules` nor individual exports. See
  [upstream compatibility](backup-sync-hub.md#upstream-database-export).
- Home and [catalog sorts](ui-theming.md#character-catalog-and-recent-chats) use `characterLastChattedAt` in
  `src/ts/storage/chatStore.svelte.ts`. See [last chatted](chat-store.md#last-chatted) for active chat timestamps, the
  `lastInteraction` fallback and detached plugin values.

## Coupling

- [Record writers](persistence.md#mutation-modules) own character and collection mutations. Follow
  [chat writes](chat-store.md#chat-writes) when an edit also creates a chat or changes its metadata.
- [Asset queues](assets.md#asset-queues) own byte publication and batch reads. Follow
  [scripts and triggers](scripts-triggers.md#invariants) when changing fields that grant imported cards or modules
  low-level access.
- `moduleUpdate` publishes the resolved background and icon state to `stores.svelte.ts`. Its comment covers the
  `ReloadGUIPointer` boundary when the resolved modules change.
- `characterCards.ts` uses `@risuai/ccardlib` types. Import checks and compatibility handling live in the readers.

## Invariants

### Archived groups

- Preserve `groupChat` in `shared/database.ts` and its parallel `characters`, `characterTalks` and `characterActive`
  arrays. `normalizeCharacter` keeps groups in sync,
  [backups and upstream conversion](backup-sync-hub.md#upstream-library-import). `groupTemplate` and `groupOtherBotRole`
  stay stored without Prompt controls.
- Use `isArchivedGroup` in `src/ts/storage/archivedGroup.ts` for [D6](../../STRUCTURE.md#data-and-persistence). Trash
  can permanently delete or restore a group. Restoration leaves it archived.
- The router checks `canSelectCharacter` (also refuses [trashed characters](#character-trash)) before `ensureChat` or
  `selectChat`. Group routes and group selections via `selectCharacter` or reconciliation in `selection.svelte.ts` go
  home. Previous/next hotkeys skip groups. `changeChar`, `openPinnedChat`,
  [remote sends](network-jobs.md#remote-host-commands) and recovery draft Apply refuse them.
- See `repairCharOrder` and `queueRemoteCharOrderRepair` in `src/ts/storage/characterOrder.ts` for
  [order repair](persistence.md#character-order-repair).
- `SideChatList.svelte` stops on a missing or archived owner before creation, after the options dialog and after loading
  either copy's source.

### Card formats

- Keep V2 `chara`, V3 `ccv3`, off-spec Tavern and `convertCharbook` migrations. `cardVersionText` preserves numbers as
  strings and defaults missing `character_version` to empty text. Import, editor and V3 export treat non-string toggles
  as empty text.
- `importCharacterCardSpec` defaults non-string `name` and `creator_notes` to empty text even for CharX conversion.
  `normalizeCharacter` does likewise for stored catalog fields.
- Follow `shared/charxImport.ts` for entry rules and reader differences. Await `CharXImporter.done()` before using
  in-tab keys. In `importCharxCard`, an embedded `module.risum` replaces both script lists. A missing list clears that
  script type. The module replaces lore entries only if it supplies a lorebook. The card controls low-level access and
  lore settings.
- Match client and server PNG card and asset indexes. The server refuses more malformed or oversized input before
  writing. See `src/ts/pngChunk.ts` and `server/src/routes/importPng.ts`.
- Use storage ids or protocol URIs for assets. Preserve source-list numbering across batched reads and use the name
  `CharXWriter.write` returns for each `embeded://` URI.
- V3 JSON limits total input bytes before compression (`JSON_EXPORT_ASSET_LIMIT`) and each asset's base64 length after
  compression (strictly below `CARD_DATA_URI_BASE64_LIMIT`, else `jsonExportAssetTooLarge` names the asset).
- For `.risum`, both readers enforce `MAX_CHARX_ENTRIES` per list before parsing JSON. The legacy writer checks before
  copying assets and caps the main record at 64 MiB. CharX export caps the embedded module and each asset after
  compression at 50 MiB (`MAX_CHARX_ENTRY_BYTES`), as importers skip a larger entry. Its asset error names PNG only for
  a character's asset that fits one upload (`MAX_BODY_BYTES`), which a PNG card can bring back.
- A module icon requires CharX. `exportModuleLegacy` refuses before opening output. Iconless modules use the fallback
  portrait, cleared on CharX module import for `moduleNoneImage`.
- Import maps valid `extensions.depth_prompt` to the native field. `createBaseV2` omits emotions and additional assets
  but preserves regex lore keys via `use_regex`. `createBaseV3` includes both asset lists. Both carry
  `structuredMemoryInstructions` in `extensions.risuai`.
- V3 maps `x-risu-vits` assets by name in `extensions.risuai.vits`. `exportCharacterCard` bypasses `compressExportImage`
  for VITS and gives its JSON files a `.bin` suffix in CharX. Readers skip non-card `.json` entries. Import rebuilds
  `vits` and throws on missing mapped assets.
- `withoutCardText` in `src/ts/pngChunk.ts` strips the text chunks of a card or persona file from a picked PNG portrait
  (`selectCharImg`), from the files of `savePickedFiles` and from the stored pictures a card embeds. PNG export skips
  them in the outer portrait. Other chunks stay in the picture. Only `isPictureTextKey` text is copied into
  `extentions.pngExif` and CharX `x_meta`.
- Embedded images use `compressImage` and `db.imageCompression` without altering originals. The outer PNG portrait uses
  `reencodeImage` in `src/ts/process/files/inlays.ts`, preserving PNG bytes. See `doLossyCompression` in
  `src/ts/media/compressImage/lossyCompression.ts` and `exportReencodedImages` for the changed-image count.
- A `character_book` with `scan_depth`, `token_budget` and `recursive_scanning` sets `loreSettings`, overriding global
  values. `importedCharacterNotice` compares both sets under `importedLoreSettings.warning`.
- Preserve the exact object passed to `confirmLowLevelAccessImport` across upload. `importModuleFile`, module JSON in
  `importModule` and `#import_module=` strip `mcp` via `stripImportedModuleMcp`. `addImportedModule` can show the
  removal toast after save. `readModule` drops it silently for CharX embeds. Only the explicit `importMCPModule` path
  imports servers.

### Asset list rows

- Pass lowercased names and a trimmed lowercase query to `matchingAssetIndices`. A missing or non-string name
  contributes an empty string to preserve source indices. `AssetInput` selects the current tuple without renaming.
- `assetPreviewKind` gates `LazyFileSrc` for images and MP4 in `AssetInput` and `ModuleMenu`. The latter also previews
  MP3. Other rows keep names and actions without loading the file.
- Replace asset and emotion lists whole, copying the renamed tuple. Never retain an index across list or owner changes.
  In `CharConfig` and `ModuleMenu`, `guardNameFocus` releases focus on an outside replacement. The local rename keeps
  its row visible and preserves the caret.
- `moduleFieldPlain` and `characterFieldPlain` are read-only, even when returning a frozen list directly.
  `characterData()` is untracked and for synchronous lookups only. Write through wrappers or mutations.

### Effective modules

- Keep `getModules` and server `jobModules` (`server/src/jobs/cbsHost.ts`) aligned. Their comments define id and
  namespace matching, embedded-module precedence, and preset scope. Both use the chat's bound persona and share
  `personaModuleIdSet` and `personaLinksModule` for the separate id-only links that skip MCP modules.
- `addModule` refuses duplicate ids. `removeModule` clears the id from global `enabledModules` and `moduleFolders` when
  the last row with that id is deleted. Persona, character and chat module links keep their ids.
- Keep `character.modules`, `chat.modules`, `enabledModules`, and `moduleIntergration` distinct. Membership revisions
  invalidate the `getModules` memo synchronously; `getModuleAssets` returns detached tuples and must not be mutated.
- `applyModule` confirms via `alertConfirm` (`language.applyModuleLowLevelWarning`) before copying triggers from a
  `!module.lowLevelAccess` module onto a `lowLevelAccess` character, aborts cleanly on decline, and re-resolves
  character and module after `await` ([STRUCTURE U4](../../STRUCTURE.md#ui)).

### Character creation

- `oaiTTSConfig.credentialId` names a write-only key. `normalizeCharacter` drops `oaiTTSConfig.apiKey` on both hosts,
  including plugin writes. Startup and snapshot staging preserve legacy keys before
  [normalization](server-resources.md#store-open-and-normalization). Card export omits `oaiTTSConfig`.
- Use `chaId` and `src/ts/storage/characterStore.svelte.ts` for insertion. `prepareNewCharacter` initializes the first
  chat, note, greeting and lore. Locally, `addPreparedCharacters` installs chats before inserting the character records.
  The save loop's [`planBatches`](resource-sync.md#batch-composition) sends characters before chats. See
  [character lifecycle](chat-store.md#character-lifecycle).

### Personas

- `PersonaSettings.svelte` edits the tab persona even with a chat open. `listedPersona` passes its `chatRef` or `null`
  to `changeUserPersona` and closes if the target chat vanishes or goes to trash.
  [`pickBinding`](chat-metadata.md#chat-binding) decides whether to write.
- `removePersona` in `src/ts/storage/collectionStore.svelte.ts` guards the last persona, selection and folder cleanup.
  Folder and item saves are separate. Readers ignore stale member ids.
- Only persona tiles drag (`reorderShown`). Changing folders or toggling search rebuilds Sortable. Search spans folders,
  disables dragging and hides the add tile.
- `fileNewPersona` uses the folder open at the click if it survives. `importUserPersona` returns the new id or `null`
  and leaves selection alone.

## Recipes

- For a new card field, update `character` in `shared/database.ts`, `normalizeCharacter` in `shared/characters.ts` and
  the [version field partition](persistence.md#character-versions) in `shared/characterVersions.ts`. Update
  `createBaseV2`/`createBaseV3` and `importCharacterCardSpec`. Verify PNG, JSON, CharX and old Tavern input.
- Add an asset kind: the tuple creation in `CharConfig.svelte`/`AssetInput.svelte`, the asset typing in `createBaseV3`,
  the embedding in `exportCharacterCard`, and the resolution in `importCharacterCardSpec`.
- Add a module capability through `RisuModule` and `normalizeModule` (`shared/modules.ts`), `ModuleMenu.svelte`,
  `exportModuleLegacy`/`readModule`, `importModuleFile`, and the [server reader](server-backups.md#file-import-routes).
  Update the `getModule*` getter and its consumers. See [Effective modules](#effective-modules) for parity and
  revisions.
- Change module or persona folders: update the shared folder reader for membership rules and the collection store for
  writes. For display or ordering, change `moduleCatalog` (catalog and chat menu) or `PersonaSettings` and
  `reorderShown` (grid). Verify deletion, a filtered or folder-only view, and a stale member id.
- Change character CRUD: `characters.ts`, `GridCatalog.svelte`, `CharConfig.svelte`. Verify trash restore and the
  [archive boundary](#archived-groups).
- Add a chat or message field that names a message id or server-row state: remap or drop it in `duplicateCharacter`
  ([Character duplicate](#character-duplicate)).

## Tests

- Focused tab tests:
  `pnpm --silent test:agent src/ts/characterCards src/ts/characters src/ts/exportBatches src/ts/assetList src/ts/personaImport src/ts/process/{modulesImport,modulesApply} src/ts/process/lorebook src/lib/SideBars/CharConfig src/lib/Setting/Pages/Module src/lib/Setting/Pages/PersonaSettings src/lib/Setting/Pages/personaGrid src/ts/storage/tests/{moduleCache,personaModuleLinks,moduleImportClient,charxImportClient,serverImportWait}`
  (`CharConfig.scripts.test.ts` covers `CharConfig` regex import).
- Persona picker and catalog UI tests:
  `pnpm --silent test:agent src/lib/Setting/listedPersona.test.ts src/lib/Others/GridCatalog.test.ts src/ts/storage/tests/chatBindingPick.test.ts`.
- Folder readers, mutations, and device-local fold state:
  `pnpm --silent test:agent shared/itemFolders.test.ts src/ts/storage/tests/collectionStore.test.ts src/ts/gui/itemFolderFold.test.ts`.
- Focused server/shared tests:
  `pnpm --silent test:agent server/src/tests/{importCharx,importModule,importRealm,jobModules}.test.ts shared/tests/{rpack,moduleImport,personaModules}.test.ts`.
  Character trash server tests are in [server resources](server-resources.md#tests).
- `slow`: `pnpm --silent test:agent --tags-filter=slow server/src/tests/{importPngCaps,importCharx}.test.ts`; `e2e`:
  `e2e/readersCharacters.spec.ts`, `e2e/recordsCharacters.spec.ts`, `e2e/personaBinding.spec.ts`,
  `e2e/chatBinding.spec.ts`, and `e2e/welcomeAndChatSettings.spec.ts`.
- `createCharacterCatalogMock` (`src/ts/tests/characterCatalogMock.ts`) stubs the `characters.ts` catalog actions for
  the catalog component tests.
- `src/ts/tests/lowLevelAccessDialog.ts` provides the expected choices and answers for card and module imports.
- `src/ts/storage/tests/importProgressStream.ts` holds the next line until the CharX or module client reports progress.
- `createImportParserMock` in `src/ts/tests/importMocks.ts` leaves chat text unchanged, returns an empty hash and
  records Markdown calls. `captureCardAssets` intercepts `saveAsset` on the freshly imported API and collects bytes in
  save order for `characterCardsImport.test.ts` and `characterCardsRoundTrip.test.ts`.
- `StoreBackedServer` connects the client save adapter to the real server store.
- `createResourceTestClient` exercises the real import routes and lets tests lower limits.
- `importFixtures.ts` supplies PNG, CharX and V2/V3 cards and checks PNG CRCs. Codec tests use real RPack.
- `importRealm.test.ts` uses a local Realm stand-in to control download responses.
- For the merge dialog and translated chat exports, run
  `pnpm --silent test:agent src/lib/Others/CharacterVersionMergeDialog.test.ts src/ts/translator/translationExport.test.ts`.
- Not tested: the `charxJpeg` export variant, and real ZIP64 or CharX imports larger than 4 GiB through
  `server/src/routes/importCharx.ts` `planCharxFile`.

## Known Hazards

### Limitations

- `importCharacterProcess` in `src/ts/characterCards.ts` keeps PNG asset text for replay from one-shot streams
  (including Chub). File-backed loaders reread the asset's byte range. Decision: Implementation Audit Fixes Q1.
- A JSON card's embedded assets (`saveEmbeddedAssets`) and a V3 card's `data:` URI assets (`src/ts/characterCards.ts`)
  keep their base64 text, about 4/3 of the decoded bytes, reachable until the import's hand-off ends: `saveAssets` and
  the hand-off replay an item's `load`, and a JSON string has no byte range to reread. Decision: Found Issues Clearance
  AUD-5 (owner, 2026-11-09).
- The first name filter for a replaced character asset list rebuilds the lowercase name array. Later queries reuse it by
  frozen list identity or wrapper stamp (`characterAssetNames` in `src/ts/assetList.ts`). The 2026-10-17 dev probes at
  100,000 assets put the first post-edit query at about 0.3 to 0.6 s in headless Chrome with previews off and in a Node
  helper scan. Decision: Heap Memory Reduction, [archive](../archived-plan/README.md); Found Issues Clearance (owner,
  2026-11-09).
- A tab without the archive filter can write a group id into the order. The archive filter hides known groups even when
  a remote order lists them. The order can arrive before the group record. The next boot or local repair that knows the
  owner is a group removes its id. Decision: owner, 2026-11-23 ([archive boundary](#archived-groups)).
- Folders are one level deep, and the chat's persona picker, the binding panel, and a persona's module links are flat.
  Folder reads ignore member ids whose items are gone, even if a remote deletion leaves the ids stored. See the
  [decision in the archive](../archived-plan/README.md) at `50c75d147`.
- `CharConfig.svelte`'s additional-asset picker and `characters.ts` `addCharEmotion` call `savePickedFiles` without
  `onProgress`, so picked-file saves show no upload progress. Decision: Large Asset Import and Export, kept limits,
  [archive](../archived-plan/README.md).
- The in-tab `CharXImporter` (tests only) runs fflate's streaming `Unzip`, which ends a data-descriptor entry (every
  `CharXWriter` entry) at the first `0x04034b50`, `0x08074b50`, or `0x02014b50` in its bytes. A stored entry holding one
  is cut short and parsing continues inside it (`unexpected EOF`, an unknown compression type), losing the later
  entries, `card.json` included. `Unzip` also keeps a skipped entry's compressed bytes until it is dropped. Decision:
  Large Asset Import and Export, kept limits, [archive](../archived-plan/README.md).
- A card reference (`embeded://` or `__asset:`) to an excluded CharX entry makes `importCharacterCardSpec` throw
  `asset … not found`. See `excludedBeforeReading` in `shared/charxImport.ts` for additional server-side exclusions.
  Decision: Large Asset Import and Export, [archive](../archived-plan/README.md).
- With two modules of one id (an upstream database import or a plugin's whole-list write can store such a pair), the
  catalog's edit, export and conversion actions and the Apply module picker find the module by id and act on the first;
  the trash button removes the row its dialog named. Decision: owner, 2026-11-21 (found-issues review): a duplicated id
  is rare and nothing is deleted.
- `src/ts/storage/recordMerge.ts` `mergeUnit` compares a folder's `data` by position, and `withItemInFolder` appends in
  click order: two tabs that file the same items into one folder in another order conflict, the losing tab takes the
  server's folder list, and an unrelated folder rename it held is dropped. Decision: owner, 2026-11-21 (found-issues
  review): it needs unsaved folder changes on one tab while another device files the same items, and costs one rename.
- A persona or module whose id is only whitespace cannot be filed (an upstream database import can store one;
  `shared/ids.ts` accepts any nonempty string): the folder helpers and `normalizeItemFolders` keep nonblank ids only,
  the persona page's Folder select returns silently, and the module move throws in the store without an alert. The item
  stays at the root. Decision: owner, 2026-11-21 (found-issues review): one item, otherwise usable.
- The module, CharX, and Realm transport waits have no deadline. A silent request waits for an answer, network failure,
  or Cancel. Cancel still applies after a result line until the complete answer arrives. The upload wait retires at
  handoff, before the tab adds records. Decision: Bounded Client Waits D3 and D6, [archive](../archived-plan/README.md).
- Snapshots are read-only by product promise: no UI and no lifecycle route edits one. The generic resource routes still
  take a hand-made PUT or DELETE of a `characterVersions` record; a snapshot removed that way reads as gone
  (`characterVersionGone`) until its chats switch version. Decision: owner, 2026-12-08.
- A merge copies no chat and writes nothing of the source, which stays in the catalog with its chats and memory; the
  dialog offers Character Trash for it. Decision: Character Versions plan audit, 2026-12-08
  ([report](../reports/audits/plan-runner/character-versions-2026-12-08.md)).
- Duplicating a versioned character copies its head and its unpinned chats only
  ([character duplicate](#character-duplicate)). Decision: Character Versions plan audit, 2026-12-08
  ([report](../reports/audits/plan-runner/character-versions-2026-12-08.md)).

### Gotchas

- In `src/ts/exportBatches.test.ts`, `afterEach` resets timers and mocks but does not cancel a timed-out async body;
  that body can resume against the next case's fakes, so later failures can be secondary.
- `characterStore.svelte.ts` imports `./selection.svelte` before anything that loads `../stores.svelte`; the other order
  makes the `stores` and parser module effects read state that is not initialized yet under Vitest (TDZ errors). An
  editor's import sorter can undo it.
- Cards carry `structuredMemoryInstructions` in `extensions.risuai`, yet it is head-local
  (`HEAD_LOCAL_CHARACTER_FIELDS`): a merge keeps the target's, and a cloned snapshot has none.
