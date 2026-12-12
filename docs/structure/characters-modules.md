# Characters, Cards, Modules, Personas

## Scope

- Owns character CRUD (duplicate and favorites included), the group archive boundary, card import and export (PNG, JSON,
  CharX, V2/V3, off-spec Tavern), PNG tEXt chunks, CharX zip read and write, modules (the `.risum` codec, activation,
  the effective-set getters), module and character conversion, personas, the shared item folder reader, and the
  character editor UI.
- Follow [Lore matching](chat-pipeline.md#lore-matching) for activation at prompt time,
  [asset sources](assets.md#asset-sources) for `saveAsset`, [Preset lists](settings-i18n.md#preset-lists) for
  `downloadPreset` and `importPreset`, and [Realm access](backup-sync-hub.md#realm-access) for the hub. The
  [catalog's sort, menu and recent chats](ui-theming.md#character-catalog-and-recent-chats) and the
  [preset and plugin folders](settings-i18n.md#preset-lists) are other guides'. The lorebook tabs, lists, bulk actions
  and chat lore overrides are the [lorebook editor](lorebook-editor.md#scope)'s.

## Files

Read the module header or the named entrypoint with its code.

### Cards and CharX

- `src/ts/characterCards.ts`: card import, export, the drop/link import, and the Realm/hub helpers (`hubURL`). Import:
  `importCharacterProcess`, `readPngCard`, `importPngCard`, `readCharxCard`, `importCharxCard`,
  `importCharacterCardSpec`, `convertOffSpecCards`. Export: `exportChar`, `exportCharacterCard`, `createBaseV2`,
  `createBaseV3`, `JSON_EXPORT_ASSET_LIMIT`. Its header holds the `statics.imports` counting rule.
- `src/ts/pngChunk.ts`: `PngChunk` (`readGenerator`, `write`, `streamWriter`), the in-tab PNG text chunks.
- `src/ts/process/processzip.ts`: `CharXImporter` and `CharXWriter`, the in-tab CharX codecs.
- `shared/charxImport.ts`: the entry rules and zip parsers used by `server/src/routes/importCharx.ts`. See
  [server file imports](server-backups.md#file-imports), including the PNG reader in `server/src/routes/importPng.ts`.
- `src/ts/lowLevelAccessImport.ts`: `confirmLowLevelAccessImport`, the import question and the rule for retaining its
  answer.

### Characters

- `src/ts/characters.ts`: character CRUD (`createNewCharacter`, `addCharacter`, `changeChar`, `removeChar`,
  `restoreChar`, `duplicateCharacter`), favorites (`toggleCharacterFavorite`), the chat file import/export
  (`importChat`, `exportChat`), and images (`addCharEmotion`, `changeCharImage`).

### Modules

- `src/ts/process/modules.ts`: `RisuModule`, the codecs (`exportModule`, `exportModuleLegacy`, `readModule`), the
  imports, `getModules` and its `getModule*` getters, `applyModule`, and `moduleUpdate`.
- The `.risum` layout and the server reader are `shared/moduleImport.ts` (`decodeModuleMain`, the route
  `server/src/routes/importModule.ts`); `shared/rpack.ts` owns `encodeRPack`/`decodeRPack`, which `src/ts/rpack/`
  bridges for the tab.

### Module import

- `src/ts/process/modules.ts`: `importModuleFile`, `prepareModuleImport`, `addImportedModule`, and `importModule`. The
  MCP URL path `importMCPModule` in `src/ts/process/mcp/mcp.ts` adds directly. See
  [Saving imported records](#saving-imported-records) for file and share completion.

### Personas and conversion

- `src/ts/interchangeability.ts`: `convertModuleToCharacter` and `convertCharacterToModule`.
- `src/ts/persona.ts`: `changeUserPersona`, `selectUserImg`, `exportUserPersona`, and `importUserPersona`.
- `src/lib/Setting/Pages/PersonaSettings.svelte`: the tab's persona editor and grid (`editedPersonaRecord`,
  `openFolderId`). `src/lib/Setting/Pages/personaGrid.ts` owns `reorderShown`.
- `src/lib/Setting/listedPersona.svelte` is the separate flat picker, including when opened from a chat's binding panel.
  It passes its `chatRef` or `null` to `changeUserPersona`.

### Character editor

- `src/lib/SideBars/CharConfig.svelte`: the character editor with its emotion and asset tables; regex import calls
  `importRegex([])`, no-ops on cancel, re-resolves the non-trashed character, and appends to current `customscript`. Its
  Convert to module action uses `addModule` to reject invalid shapes before changing the module list. The header and the
  `createBaseV2` comment say what a private card hides or carries; see [Web Push](network-jobs.md#web-push) for
  `customNotificationMessage`.
- `CharConfig` always edits the head record. A notice above its tabs names the open chat's pinned version (or says it
  was deleted), and its share tab opens the merge dialog and lists the stored versions newest first with how many chats
  (trashed ones included) use each: clone (`extractVersionAsCharacter`), make main (`activateCharacterVersion`), and
  delete (`deleteCharacterVersion`, disabled while a chat uses it). See
  [character versions](persistence.md#character-versions).
- `src/lib/Others/GridCatalog.svelte`: the character catalog (simple, grid, list, recent chats and trash views). It
  sorts and applies the favorites-only filter through `sortAndFilterCharacters` and opens `CharacterContextMenu.svelte`
  ([ui-theming](ui-theming.md#character-catalog-and-recent-chats)).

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

- `src/ts/storage/serverImportClient.ts`: `importFileOverServer` and `withServerImportWait` own NDJSON, progress, and
  cancellation. `keepAcrossDialogs` preserves the wait and Cancel button across queued dialogs and transient toasts.
- `src/ts/storage/moduleImportClient.ts` (`importModuleOverServer`) and `src/ts/storage/charxImportClient.ts`
  (`importCharxOverServer`) select the routes. Response contracts live in `shared/moduleImport.ts` and
  `shared/charxImport.ts`. `serverImportErrorMessage` in `src/ts/process/modules.ts` maps refusals and cancellations to
  alerts.

## Flows

### Character trash

- `CharConfig.svelte`, `GridCatalog.svelte` and `CharacterContextMenu.svelte` call `removeChar` (trash, or `permanent`
  from the trash list) and `restoreChar`. They go through `trashCharacter`, `restoreCharacter`, and
  `deleteCharacterForever` ([tab request](resource-sync.md#character-trash)); the server stamps `trashTime`, refuses
  trash and delete while a reply is generated, and purges expired trash
  ([store side](server-resources.md#character-trash-store-side)).
- A permanent delete captures the epoch, revision, and `trashTime` (`captureCharacterTrash`) before its two confirmation
  dialogs (`permanentForce` skips them) and is refused as changed if another tab restores, re-trashes, or edits the
  character. A completed trash or delete deselects the character; a permanent delete from the tab also drops its id from
  the synced `settings.ui.characterFavorites` (the server's expired-trash purge does not).

### Character versions

- A character record (the head) holds the current card and lists its earlier cards in `versions`, each a read-only
  `characterVersions` snapshot. A chat whose `Chat.characterVersionId` names one runs on that card
  ([effective character](server-generation.md#effective-character)). Details: [tab](persistence.md#character-versions),
  [routes](server-resources.md#character-version-store-side), [pin](chat-metadata.md#chat-fields).
- An updated card is imported, then merged from the catalog menu or `CharConfig`'s share tab.
  `CharacterVersionMergeDialog.svelte` takes it as the source and lists the other untrashed non-group characters by
  name. The target's card becomes a snapshot and its unpinned chats are pinned to it (`pinPrevious`, the default) or
  follow the new card (`followLatest`).
- The target list, default snapshot label and snapshot metadata use `characterCardVersion`. It reads the editor's
  `additionalData.character_version`, including an explicit blank. A legacy `characterVersion` supplies the default when
  `additionalData` is missing. A blank version defaults the label to `v<count + 1>`.
- A `chatLoreOverrideOrphaned` answer lists each chat with its entries and offers back, prune or pin. `stale`,
  `generating`, `groupArchived`, and a failed request show inline. Success names the snapshot and offers Character Trash
  for the source (`removeChar`), closing once it is trashed.
- `CharConfig`'s make main asks whether unpinned chats keep their card (`pinUnpinnedChats`), then the label (same
  default), and confirms a prune; refusals alert. Speech settings stay the head's ([TTS](media-aux.md#limitations)).
- Merge and make main send the preview's `pruneToken` only on confirmation. A change to the affected chats or overrides,
  even with the same entry names, prompts a fresh review before removal.
- Once a clone is added, an unconfirmed save warns the user to check their list before cloning again. The clone opens
  only if it remains available and the user has stayed on the same character and chat.
- `createBaseV2` and `createBaseV3` list their fields, so PNG, CharX, and JSON exports carry the head card and never
  `versions`. A snapshot exports once cloned out.

### Character duplicate

- `duplicateCharacter` pins every active chat (`pinChat`), loads each in full (`ensureFullChatLoaded`) and snapshots it.
  It alerts `duplicateFailed` and adds nothing when a chat stays partial, the owner is trashed, archived or gone, or a
  chat leaves the active list. A trashed or archived source, or an id whose duplicate is still running, returns `null`
  silently.
- The copy gets new character, chat and message ids, remaps message references in each chat, and drops server-row state
  and per-message Structured Memory receipts; the function body lists each field. One `addPreparedCharacter` call adds
  the character with all its chats.
- Trashed chats and Structured Memory records (pages, events, facts, threads, chapters, and `adoptionDeclined`) are not
  copied—unlike single-chat Copy (`SideChatList`)—and sealed `hypaV3Data` is dropped
  ([copies and branches](structured-memory/lifecycle.md#copies-and-branches),
  [Limitations](structured-memory/lifecycle.md#limitations)).
- The copy holds the head without `versions`, and only the chats that follow it: a chat pinned to a version snapshot has
  no card to run on in the copy and is left out, with a notice of how many (`characterVersions.duplicateLeftOut`). With
  none left, the copy gets the first chat `prepareNewCharacter` supplies. A snapshot becomes a character of its own
  through `extractVersionAsCharacter` ([character versions](persistence.md#character-versions)).

### Card import

`importCharacterProcess` documents dispatch, PNG asset batching and the CharX `File`/`Blob` boundary. `claimCardAssets`
checks asset keys before the card is handed to the character store. A CharX file upload stores assets before the tab
asks the card's questions. A `.risum` asks before upload (`importModuleFile`).

### Realm download

Follow [Realm download](backup-sync-hub.md#realm-download) for staging, the card questions, commit, and cancellation.

### Saving imported records

- Upload completion hands the result to the importer and clears the cancellable upload wait. `addImportedCharacter` and
  `addImportedModule` then insert records locally and wait for the resource acknowledgement, including the character's
  initial chat writes, before announcing success. The save wait has its own deadline (`waitForResourceFlush` in
  `src/ts/storage/resourceFlushWait.ts`). `importSavePending` ends the UI wait while the shared flush can continue and
  the journal can recover pending records.
- `characterURLImport` states when module settings open and when `#share_module` consumes its share. See
  [Share target](build-test-platforms.md#share-target) for the cache handoff.

### Import results

- Character, chat and module lorebook pickers use `readLorebookFile` in `src/ts/process/lorebookImport.ts`. A module
  gets its new rows only after all selected files pass validation.
- `importLoreBook("global")` writes through `updateCharacter` using the character id captured before the dialog. The
  `"local"` path reloads the captured chat, checks its owner token, and applies the shared `loreWriteFenced` guard at
  the write, including running jobs from the feed ([lorebook writers](lorebook-editor.md#lorebook-rows-and-writers)).
- A chat's JSON file carries its structured memory beside `data`, which `importChat` restores behind the action:
  [Chat files](structured-memory/lifecycle.md#chat-files).
- `importChat` repairs legacy `memos` with `normalizeLegacyChatMemos` (`shared/chatMemos.ts`), dropping the field only
  when no entry survives, and validates every chat before adding folders or chats. Its v2 branch is `importChatEnvelope`
  (contract on the function). The chat history's "new chat from this capture" is a server restore instead
  ([routes and client](chat-history.md#routes-and-client)).
- The v2 branch shows its success notice only after `waitForChatMemoryTransfer` reports every created chat's memory
  restore as ok; the other formats show it without a wait.
- Every format ends in `addChats`, which keeps a chat's `characterVersionId` only when the target character's `versions`
  lists it, so a file from another character or server follows the head.
- HTML files with “Include Persona Name” escape the JSON in `.idat` with `escapeHtml`. `importChat` reads `textContent`
  and accepts an empty `note`, preserving literal entity text and angle brackets in the embedded chat. An HTML file
  without embedded chat data reports `errors.noData`.

### Card export

`exportChar` chooses the card format; `exportCharacterCard` and `exportModuleLegacy` read assets in batches and write
through a `LocalWriter`. Their source comments own the size, missing-asset, and failure contracts. Keep V2/V3 output
compatible with existing readers ([card formats](#card-formats)).

### Chat exports

- `exportAllChats` uses `readChatsDetached` to settle queued saves before reading server copies. It excludes chats in
  the [Trash](chat-checkpoints.md#chat-trash) before reading structured memory or deciding whether to ask about memos.
- Dismissing the `exportChat` format picker cancels before the chat is pinned or loaded.
- `exportChat` in JSON mode and `exportAllChats` use `confirmExportChatMemos` when any exported chat has a memo. The
  first choice is “Leave memos out,” and the answer applies to the whole file. The capture dialog reuses that prompt. An
  HTML file always omits `memos` from `.idat`. It reads only the Structured Memory row summary and notes the omission of
  records when the chat has rows or the summary read failed. TXT and HTML Embed export the conversation with its active
  greeting from `shared/greetings.ts` `greetingText`.
- For both HTML formats, “Hide Persona Name” masks user labels and case-insensitive matches of the exported chat's
  persona in greeting and message text after translation. Masking spans inline formatting within a paragraph and covers
  `alt` and `title` text. It preserves tags and leaves image URLs intact. A file with the name hidden omits the original
  chat in `.idat`, so it is view-only. Dismissing the persona choice cancels the export.
- TXT and both HTML modes take the greeting and the owner's speaker name from the card the chat uses
  (`resolveEffectiveCharacterOrAlert`), including replies whose `saying` names the owner. Other speakers keep their own
  names. A missing pinned snapshot alerts `characterVersions.gone` and exports nothing.

### Drops and deep links

`src/App.svelte` passes drops to `importDroppedFile`; `characterURLImport` handles links, shares, and launch-queue
files. Both document the dispatch to the card, preset and module importers.

### Catalog and picker actions

- `ModuleSettings` resolves a captured module id after the export dialog and passes a detached record to the exporter.
  For deletion it passes the row's captured `recordValueIdentity` to `removeModule` (its comment).
- A catalog move uses the folder id from the captured `folderChoices`. `moveModule` in `ModuleSettings` checks the
  module and folder are still present before `moveItemToFolder`, whose comment gives the store's checks. Membership is
  by id, so duplicate rows move together.
- Folder switches use all current member ids, including rows hidden by search. `ModuleChatMenu` shows globally or
  chat-enabled member counts in both toggle and Apply picker modes. Its chat switch uses `setCurrentChatMeta` once and
  skips globally enabled ids. Disabling an id removes every occurrence from the list being edited, including character
  right-clicks, whose scope is a single module. A pinned chat shows its snapshot's modules in violet when loaded.
  Right-clicks cannot edit the head while pinned, but the chat's own switches remain available.

### Asset picker writes

- The `CharConfig.svelte` contract states the save-then-append rule that its pickers, `addCharEmotion`, `ModuleMenu` and
  `AssetInput` share.
- `AssetInput` offers uploads only while the chat follows the head, rechecking after picking and saving. A pinned chat
  can select its existing stickers. The head shown while a snapshot loads is also read-only here.
- `ModuleMenu` uses `captureModule` before picking regex, lore or assets. The captured identity must still match when
  applying the import, including after a batch asset save.

## State

- Character, group, and persona fields belong to [resource records](persistence.md#resources). `shared/personas.ts` owns
  persona defaults and canonical module links.
- Folder records name member ids. The item lists remain authoritative for which items exist. Read membership with
  `folderOfItem` or `groupByFolder` in `shared/itemFolders.ts`, including for conflicting or stale member ids.
- That reader also serves `presetFolders`, `modelPresetFolders` and `pluginFolders` (plugin names, not ids); this guide
  owns `moduleFolders` and `personaFolders`. Folders affect neither `getModules` / `jobModules` nor an individual module
  or persona file. See [resource records](persistence.md#resources) for merging and
  [upstream database export](backup-sync-hub.md#upstream-database-export) for compatibility.
- Home and the catalog's recency sorts order by `characterLastChattedAt`
  ([catalog sorts](ui-theming.md#character-catalog-and-recent-chats)). See [Last chatted](chat-store.md#last-chatted)
  and that function's comment in `src/ts/storage/chatStore.svelte.ts` for active chat timestamps, the legacy
  `lastInteraction` fallback, and the detached plugin value.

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

- `groupChat` in `shared/database.ts` stays a character resource with parallel `characters`, `characterTalks` and
  `characterActive` arrays. `normalizeCharacter` in `shared/characters.ts` keeps group records on the shared data path.
  Sync, [backups and upstream conversion](backup-sync-hub.md#upstream-library-import) carry them.
- `isArchivedGroup` in `src/ts/storage/archivedGroup.ts` is the shared tab filter for
  [STRUCTURE.md D6](../../STRUCTURE.md#data-and-persistence). Character trash can restore or permanently delete a group.
  Restoring a group keeps it archived.
- The router checks `canSelectCharacter` before `ensureChat` or `selectChat` and sends group routes home.
  `selectCharacter` and selection reconciliation in `selection.svelte.ts` also send groups home. The previous and next
  character hotkeys skip them. `changeChar`, `openPinnedChat`, [remote sends](network-jobs.md#remote-host-commands) and
  recovery draft Apply refuse them.
- See `repairCharOrder` and `queueRemoteCharOrderRepair` in `src/ts/storage/characterOrder.ts` for group exclusion on
  [local and remote order repair](persistence.md#character-order-repair).
- A group record keeps all its fields. `groupTemplate` and `groupOtherBotRole` stay stored with no Prompt settings
  controls.
- `SideChatList.svelte` resolves the owner again before new-chat creation, after the chat options dialog, and after
  loading the source for either copy. A missing or archived owner ends the action.

### Card formats

- Keep the V2 `chara` and V3 `ccv3` readers, off-spec Tavern handling and `convertCharbook` migrations.
  `src/ts/characterCards.ts` imports and exports `character_version` as text, preserving numeric versions and defaulting
  a missing version to empty text. Import, the editor and V3 export treat non-string toggles as empty text.
- `importCharacterCardSpec` defaults non-string `name` and `creator_notes` to empty text, including on a CharX returned
  for module conversion. `normalizeCharacter` applies the same rule to catalog fields on older stored characters.
- Keep both CharX readers aligned with the entry rules and allowed differences in `shared/charxImport.ts`. Await
  `CharXImporter.done()` before using in-tab asset keys. `importCharxCard` defines how an embedded `module.risum`
  supplies scripts and lore and which record carries the low-level access flag.
- Keep client/server PNG card and asset-index behavior aligned; the server reader intentionally refuses more malformed
  or oversized input before writing. Reader details live in `src/ts/pngChunk.ts` and `server/src/routes/importPng.ts`.
- Card asset references are storage IDs or protocol URIs, never local filesystem paths; exporter numbering follows the
  original asset lists, not the order assets were fetched.
- V3 JSON export checks the importer's strict `CARD_DATA_URI_BASE64_LIMIT` against each asset's base64 text after
  compression, naming the asset with `jsonExportAssetTooLarge`. The total uses input bytes before compression, as
  documented on `JSON_EXPORT_ASSET_LIMIT`.
- A `.risum` module can carry up to `MAX_CHARX_ENTRIES` rows per list field, including assets. The tab and server count
  rows before parsing the JSON. The legacy writer checks that limit before copying assets and limits the main record to
  64 MiB. CharX export checks the complete embedded module against the 50 MiB entry limit.
- Modules with an icon require CharX. See `exportModuleLegacy` for refusal before it initializes the output. Iconless
  modules use the card exporter's fallback portrait. CharX module import clears it when the card carries
  `moduleNoneImage`.
- `importCharacterCardSpec` maps a well-formed `extensions.depth_prompt` to the native field. `createBaseV2` omits
  emotions and additional assets. `createBaseV3` includes both. V2 export preserves regex lore keys via `use_regex`.
  Both carry `structuredMemoryInstructions` in `extensions.risuai`.
- `createBaseV3` writes a VITS character's files as `x-risu-vits` assets mapped by name in `extensions.risuai.vits`.
  `exportCharacterCard` writes their bytes without `compressExportImage` and renames a CharX `.json` file to `.bin`,
  since CharX readers skip non-card `.json` entries. Import rebuilds `vits` from the mapping and throws when a mapped
  asset is missing.
- `selectCharImg` removes `chara`, `ccv3` and `chara-ext-asset_*` text chunks from a PNG picked as a character portrait.
  It preserves other text chunks and copies supported metadata into `extentions.pngExif`.
- Embedded card and module image assets take the `compressImage` path, which uses `db.imageCompression` and leaves
  stored originals alone. The outer portrait of a PNG card uses `reencodeImage` in `src/ts/process/files/inlays.ts`,
  preserving PNG bytes. See `doLossyCompression` in `src/ts/media/compressImage/lossyCompression.ts` for encoding, and
  `exportReencodedImages` for the export's changed-image count.
- A card whose `character_book` sets `scan_depth`, `token_budget`, and `recursive_scanning` imports as `loreSettings`,
  overriding the global lorebook settings; its success notice (`importedCharacterNotice`) appends
  `importedLoreSettings.warning` and lists each value beside the global one.
- Preserve the decision on the object passed to `confirmLowLevelAccessImport`. A `.risum` retains the local object
  across upload.
- A module file or link never brings an MCP server: `readModule`, `importModuleFile`, the module JSON branch of
  `importModule`, and `#import_module=` delete `mcp` (`stripImportedModuleMcp`); only `importMCPModule` adds one.
  `addImportedModule` owns the removal toast; `readModule` drops the field silently for CharX embeds.

### Asset list rows

- Use `matchingAssetIndices` with normalized names and query. An imported tuple with a missing or non-string name
  contributes an empty search name so the remaining rows keep their indices. `CharConfig` and `ModuleMenu` keep rename
  rows visible while their own list replacement is current.
- `AssetInput` and `ModuleMenu` check `assetPreviewKind` before mounting `LazyFileSrc`. Both preview images and MP4, and
  the module editor also previews MP3. Other rows retain their names and actions without loading the file.
- Module assets and character asset/emotion lists are immutable. Replace the whole list and copy the renamed tuple.
- The editor rows address source indices. Never carry a row index across an owner or list replacement; the sticker
  picker reads the current tuple. `AssetInput` selects but does not rename rows.
- See `guardNameFocus` in `CharConfig.svelte` and `ModuleMenu.svelte` for releasing name focus on an outside row or
  owner replacement and preserving the caret on a local rename.
- `moduleFieldPlain` and `characterFieldPlain` are read-only views, including when they return a frozen asset list as
  itself. `characterData()` is an untracked raw list for synchronous lookups only. Write through wrappers or mutations.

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

- `oaiTTSConfig.credentialId` names a write-only key; characters never hold `oaiTTSConfig.apiKey`. `normalizeCharacter`
  drops a supplied key in both runtimes, including plugin setters (its comment). Startup and snapshot staging preserve
  old keys before this boundary ([store normalization](server-resources.md#store-open-and-normalization)). Card export
  omits `oaiTTSConfig`.
- Character identity is `chaId`. Insert through `characterStore` before creating its chats through the chat module.
  `prepareNewCharacter` owns initialization of the first chat, note, greeting, and lore. See
  [Character lifecycle](chat-store.md#character-lifecycle) for the split write.

### Personas

- `PersonaSettings.svelte` edits the tab's selected persona, including with a chat open. The binding panel's
  `listedPersona` closes when its explicit chat disappears or goes to the Trash. `changeUserPersona` delegates write
  admission to `pickBinding`; see [Chat binding](chat-metadata.md#chat-binding).
- Delete through `removePersona` in `src/ts/storage/collectionStore.svelte.ts`. Its comment defines the last-persona
  guard, selection order, and folder membership removal. The folder and item records save apart, so a deletion that
  saves alone leaves a stale member id that readers ignore.
- In the grid only persona tiles drag; `reorderShown` owns the reorder rule. Changing folders, or starting or clearing a
  search, rebuilds the Sortable instance. A search lists matching personas from every folder with no drag and no add
  tile.
- The add tile and import buttons file the new persona in the folder open at the click, if it still exists
  (`fileNewPersona`). `importUserPersona` returns the imported id or `null` and leaves selection alone.

## Recipes

- Add a card field: `createBaseV2`/`createBaseV3`, `importCharacterCardSpec`, the `character` type in
  `shared/database.ts`, and its default in `normalizeCharacter` (`shared/characters.ts`;
  [persistence](persistence.md#invariants)). Verify PNG, JSON, and CharX round trips and old Tavern input.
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
- `StoreBackedServer` connects the client save adapter to the real server store.
- `createResourceTestClient` exercises the real import routes and lets tests lower limits.
- `importFixtures.ts` supplies PNG, CharX and V2/V3 cards and checks PNG CRCs. Codec tests use real RPack.
- `importRealm.test.ts` uses a local Realm stand-in to control download responses.
- Merge dialog: `pnpm --silent test:agent src/lib/Others/CharacterVersionMergeDialog.test.ts`.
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
