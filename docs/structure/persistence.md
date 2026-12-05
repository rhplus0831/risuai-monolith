# Persistence: Database, Records, Mutation Stores

## Scope

- Owns the persisted `Database` model and field-to-resource map; the settings, preset, and character records; the
  mutation modules, settings views and selection, browser-local import, and device stores.
- Paths: `src/ts/storage/` except the files the guides below own, `src/ts/toggles/`, `src/ts/chatLoadPages.ts`, and the
  persisted shapes in `shared/` (a shape's meaning stays with its original module's guide, such as `shared/llm.ts` →
  [LLM requests](llm-requests.md)).
- Not here: [save loop, boot](resource-sync.md), [live updates](live-updates.md),
  [chat module, checkpoints](chat-store.md), [journal, recovery](draft-recovery.md),
  [server store, routes](server-resources.md), [snapshots, archives](server-backups.md),
  [backup UI, upstream converters](backup-sync-hub.md), [asset client and queues](assets.md#asset-client),
  [import transports](characters-modules.md#import-transports).
- A `Decision:` plan name resolves through [the archive](../archived-plan/README.md).

## Files

### Shared shapes

`shared/` is consumed by the client and strict server; its runtime restrictions are in
[STRUCTURE T2](../../STRUCTURE.md#repository-wide-invariants). For lore activation and template rendering, see the
[lore](chat-pipeline.md#lore) and [prompt templates](chat-pipeline.md#prompt-and-templates).

- `shared/sections.ts`: `SECTION_FIELDS`, `COLLECTION_FIELDS`, `FORWARDED_ROOT_KEYS`, `DROPPED_FIELDS`.
- `shared/resources.ts` and `shared/chats.ts`: resource and chat wire types and revision helpers.
- `shared/presets.ts`, `shared/characters.ts`, `shared/personas.ts`, `shared/translatorPresets.ts`,
  `shared/togglePresets.ts`: record schemas and normalizers.
- `shared/recordPatch.ts`, `shared/mutationValidation.ts`: patch validation/application and mutation errors.
- `shared/ooc.ts` validates stored OOC data. `shared/inputHooks.ts` owns the hook schema and defaults. The
  [chat pipeline](chat-pipeline.md) owns both features at execution time.
- `shared/itemFolders.ts` defines `ItemFolder`, `normalizeItemFolders` and membership readers for the five folder
  collections. Their [display and membership rules](characters-modules.md#state) apply even after concurrent moves.
- `shared/chatCheckpoints.ts`, `shared/jobs.ts`, `shared/chatBinding.ts`, `shared/chatLoadPages.ts`, `shared/ids.ts`:
  checkpoint, job, binding, chat load-count, and id helpers; their domain guides own semantics.
- Route wire shapes with no stored record: `shared/dataHealth.ts` (scan and repair paths, `DATA_HEALTH_REPAIR_ACTIONS`,
  `DataHealthReport`) and `shared/pluginUninstall.ts` (`PluginUninstallRequest`, `PluginUninstallResult`). The
  [storage and plugin routes](self-host-server.md#routes) own their behavior.
- `shared/naiImageOptions.ts` validates Lua `generateImage` options, including NovelAI per-character prompts. Nothing
  stores them. See [Lua callbacks](scripts-triggers.md#lua-callbacks-to-the-tab) and [media](media-aux.md).

Client entry modules re-export `shared/` modules: `src/ts/storage/database.svelte.ts` (also `appVer`, `saveImage`),
`src/ts/storage/mutationValidation.ts`, `src/ts/chatLoadPages.ts`.

### Settings records

- `src/ts/storage/selection.svelte.ts`: client selection (`selection`, `loadSelection`, `persistSelection`); character
  and chat selection are per tab. `canSelectCharacter` gates the tab's access to
  [archived groups](characters-modules.md#archived-groups).
- `src/ts/storage/settingsViews.svelte.ts`: record views and lookup/write helpers (`settings`, `activePreset`,
  `activeModelPreset`, `activePersona`, `profileForSlot`, `PresetScope`, `writeModelRoot`). The open-chat binding and
  fallback rules are in [Chat binding](#chat-binding).
- `src/ts/storage/presets.svelte.ts`: the preset list operations (`changeToPreset`, `copyPreset`, `importPreset`,
  `downloadPreset`, `applyPresetTemplate`, `copyModelPreset`, `removeModelPreset`).
- `src/ts/storage/llmSecrets.svelte.ts`: masked state per write-only kind and the one credential write queue
  (`setSecret`, `clearSecret`, `deleteEntrySecret`, `setMaskedSecrets`, `mirrorFields`), each op tagged with its kind.
  `secretStatus` applies queued writes over the mask. `auxSecretSet` in `src/ts/storage/auxSecrets.ts` reads it for a
  `secrets` path ([auxiliary credentials](network-jobs.md#auxiliary-credentials)).
- `src/ts/storage/dataHealthClient.ts`: `scanDataHealth` and `repairDataHealth` post with the tab's epoch header. A 412
  or a reply from another epoch goes through `epochMismatch` in `resourceClient.ts`. The storage page passes the scanned
  report's epoch to the repair, so a restore in between refuses it. Neither request has a deadline of its own. See the
  [storage routes](self-host-server.md#storage-routes) and [settings pages](settings-i18n.md#pages).
- `src/ts/storage/snapshots.svelte.ts`: legacy shape builders and `buildSettingsReport`. `src/ts/storage/serverAuth.ts`:
  `ensureAuth`, `authFetch`, and `getNodeServerProxyAuth`. `src/ts/storage/exportAsDataset.ts`: `dataset.json` export.

### Mutation modules

In the tab, external contracts (plugins, MCP, imports) write these records through the modules below and the chat
module. Server RisuAccess uses `server/src/mcp/internal.ts` and shared validation; see
[server job tools](mcp.md#server-job-tools). For validation and write ordering, read the mutation modules' headers and
`isPlainObject` in `shared/valueKinds.ts`. For the warning and partial-application rules of `writeModelRoot`, see
[Compatibility Model-Root Writes](llm-requests.md#compatibility-model-root-writes).

- `src/ts/storage/characterStore.svelte.ts`: characters (`characterList`, `characterSnapshot`, `selectedCharacter`,
  `addCharacter`, `updateCharacter`, `reconcileCharacterFields`, `removeCharacter`, `removeCharacters`,
  `selectCharacter`). `applySyncedCharacter` installs a synced record for resource sync. Patches refuse
  `CHARACTER_FIXED_FIELDS` from `shared/mutationValidation.ts`.
- `src/ts/storage/collectionStore.svelte.ts`: settings and collection writes (`updateSettings`, `addAuthRefresh`,
  `addCredential`, `deleteCredential`, `copyModelProfile`, `deleteModelProfile`, `incrementStatic`). See
  [LLM request invariants](llm-requests.md#invariants) for dangling credential and profile references.
  - Folder writes over the `ItemFolderKind` collections: `addItemFolder`, `renameItemFolder`, `removeItemFolder`,
    `moveItemToFolder`. A deletion calls `dropItemFromFolders`: `removeModule`, `removePersona`, `removeModelPreset`,
    the prompt preset delete in `botpreset.svelte`, and plugin removal in `PluginSettings.svelte`. See also
    [Effective modules](characters-modules.md#effective-modules) and [Personas](characters-modules.md#personas). The
    bulk setters `setModules` and `setPersonas` leave folder memberships alone.
  - Plugin installs and arguments: `upsertPlugin` and `setPluginArgument`. The `upsertPlugin` comment defines which host
    options carry over on replacement. See [plugin state](plugin-sandbox.md#state).
- `src/ts/storage/pluginStorageStore.svelte.ts`: `pluginCustomStorage` ([plugins](plugin-sandbox.md)).

### Record wrappers

`src/ts/storage/records.svelte.ts` owns settings and character record wrappers. Its module header is the wrapper
contract; use these identifiers to trace installation, writes, and save-loop coupling:

- Installation and writes: `initializeRecords`, `applyRaw`, `replaceRecord`, `batchRecordWrites`,
  `setRecordWriteListener`, `setCharacterWriteListener`.
- Wrapper identity and list operations: `trackedRecord`, `BY_ID_FIELDS`, `moveRecordListItem`, `replaceRecordList`,
  `DetachedWrapperError`, `DuplicateIdError`, `recordValueIdentity`.
- Save projections and adoption: `characterFieldStamp`, `moduleItemFieldStamp`, `adoptCharacterValue`,
  `adoptModuleValue`, `adoptPluginStorageValue`, `applyRawCharacter`, `patchRawCharacter`.
- Credential routing: `CredentialRefusedError`.

## Flows

### Resources

Kinds (`shared/resources.ts`):

- Singletons, id `main`: `presets` (`botPresets`), `modules`, `plugins`, `pluginStorage` (`pluginCustomStorage`),
  `pluginPermissions` (not in `Database`).
- The server creates and normalizes the settings singletons (`server/src/data/normalize/`). `SECTION_FIELDS` and
  `COLLECTION_FIELDS` map their payloads to the flat view. See `COLLECTION_SELECTION_FIELDS` for the selectable
  collections and `normalizeTogglePresets` in `server/src/data/normalize/collections.ts` for the plain list.
- `moduleFolders`, `personaFolders`, `presetFolders`, `modelPresetFolders` and `pluginFolders` are separate resources of
  `ItemFolder` lists, normalized in `server/src/data/normalize/collections.ts`. Members are item ids, except plugin
  names in `pluginFolders`. See the [folder merge rules](resource-sync.md#record-merge).
- A tab that does not know the `inputHooks` kind leaves it alone. It is one conflict unit. See `normalizeInputHooks` in
  `server/src/data/normalize/collections.ts` for missing versus saved lists.
- `providers.requestInterceptions` is a single field and conflict unit. `normalizeRequestInterceptions` in
  `shared/llm/interception.ts` defines admission and defaults. Native backups retain the rules. Settings reports and the
  plugin database projection omit them. See [LLM requests](llm-requests.md).
- `llmSecrets` and `secrets` reads are masked; `WRITE_ONLY_KINDS` in `shared/llmSecrets.ts` lists each kind's credential
  leaves. The `secrets` readable siblings (URLs, models, LoRAs, `freeApi`, `searchEngineId`) stay ordinary fields. The
  named credential metadata lives in `credentials`, and each value is stored by id in `llmSecrets.credentials`
  (`SECRET_ENTRY_MAPS`). See [credential writes](resource-sync.md#credential-writes), `normalizeLlmSecrets` in
  `server/src/data/normalize/llmSecrets.ts`, and the [leaf lists](llm-credentials.md#credentials).
- Read `normalizeUi` in `server/src/data/normalize/ui.ts` for `blockedRealmCreators` and `COMPLETION_WAIT_MAX_SECONDS`.
  The `ui` record also owns [Chat Trash retention](settings-i18n.md#pages), [memo display](settings-i18n.md#state), and
  the [chat history settings](chat-history.md#state), whose numeric defaults and ranges come from `shared/database.ts`.
- `ui.characterFavorites` is a `chaId` list (`normalizeIdList`). A permanent delete in `src/ts/characters.ts` prunes it;
  trash keeps it. `normalizeUi` drops a `sendKeyDesktop` or `sendKeyMobile` outside `SEND_KEY_MODES`.
  `resolveSendKeyMode` in `shared/database.ts` falls back to `sendWithEnter`
  ([interaction settings](settings-i18n.md#pages)).
- Per record: `characters` (id = `chaId`, without `chats`, `chatPage`, `reloadKeys`), `inlays`
  ([chat pipeline](chat-pipeline.md)).
- Chats use their own tables and wire ops. See [server chat summaries](server-resources.md#chat-summaries) and
  [Chat Trash](chat-store.md#chat-trash) for the separate `trashedAt` mark.
- `ChatSummary` in `shared/chats.ts` carries `lastMessageAt` and `lastMessagePreview` of the last message by position.
  The server adds both from the last message head (`summaryWithHead`), outside the stored projection.
  `formatChatMessagePreview` collapses whitespace and cuts at 120 characters. Bump `CHAT_SUMMARY_FORMAT` with any
  projection change ([summary projection](server-resources.md#summary-projection),
  [tab sources](chat-store.md#last-chatted)).

### Browser-local import

`src/ts/bootstrap.ts` starts saving and awaits `importBrowserLocalData` in `src/ts/storage/browserLocalImport.ts` before
starting the feed and loading plugins. Read the importer's header and entrypoint for legacy stores, verification before
local deletion, permission revocations, and restore handling.

- Plugin storage and settings bound each flush wait and verification read separately. On a flush timeout the save
  continues in the background, and the importer leaves the local entry for the next boot. See `waitForResourceFlush` in
  `src/ts/storage/resourceFlushWait.ts` and `VERIFICATION_READ_DEADLINE_MS` in the importer.
- An inlay with metadata but missing media goes through `repairInlayMedia` in `src/ts/process/files/inlays.ts`. The
  importer still requires a successful `verifyInlay` before deleting the browser copy.

### Access

- UI reads and mutates settings through the views and characters through `selectedCharacter()`, `characterList()`, and
  their wrappers, reactively; chats are read from the mirror and changed through `chatStore.svelte.ts` or
  `chatEdits.ts`.
- Code that serializes, exports, syncs, or hands data to plugins takes a snapshot builder, `$state.snapshot`, or
  `safeStructuredClone`.
- For full plugin database reads, `buildDatabaseSubset` uses the character ids captured before chat preparation and
  filters `characterOrder` to the surviving ids. See [plugin data access](plugin-data-access.md).
- Named credential values never reach a plugin projection. `applyPluginKey` in `src/ts/plugins/apiV3/v3.svelte.ts`
  routes a root `credentials` key to plain `pluginCustomStorage` data. `updateSettings` refuses `llmSecrets` fields and
  any `secrets` credential leaf. Direct view and wrapper writes follow the [credential boundary](#record-wrappers).
- `exportAsDataset` snapshots character fields before awaiting `readChatsDetached`, which flushes pending saves and
  refuses a stale read on a relevant discard or save refusal. The export skips archived groups and trashed chats.
- Requests share the first sign-in check (`checkAuth` in `serverAuth.ts`). A caller's signal ends only its own wait
  (`abortable`). See `authFetch` for the pre-dispatch fence.
- `authCheckStep` bounds key acquisition with signing, and each auth route's fetch with its body read, at
  `AUTH_CHECK_STEP_DEADLINE_MS`. Prompts and alerts run outside the bound. A timeout releases the shared check for the
  next caller, and a late expired step cannot install an auth result. `getKeyPair` documents why a late step starts no
  key write and a replacement joins one.

### Backend

- `server/src/routes/storage.ts` serves current storage. The block save decoder at
  `server/src/data/upstream/risuSave.ts` belongs to [.bin backup import](backup-sync-hub.md#upstream-library-import).
- Live records treat a leftover `coldstorage` field or a cold-chat marker as ordinary data. Only upstream archive import
  resolves cold payloads. See `server/src/data/upstream/importCharacters.ts`.

### Character order repair

`src/ts/storage/characterOrder.ts` documents the local and boot entrypoints `checkCharOrder` and `checkCharOrderAtBoot`.
A conflict reload or live update calls `onRemoteRecordApplied`. The boot registration `watchRemoteRecords` queues
`queueRemoteCharOrderRepair` for another writer's order. That function's comment defines `readRefs` admission and the
restart fence. See [archived groups](characters-modules.md#archived-groups) for eligibility. Adopting a character trash
answer repairs the order through `repairCharacterOrder`, the `characterStore.svelte.ts` re-export of `checkCharOrder`.

### Selection and deletion

- Local deletion of the selected prompt preset prefers an active replacement (`removeListed` in
  `src/lib/Setting/botpreset.svelte`). After a remote deletion, `resolveTabPreset` takes the first remaining preset,
  even if archived. Local model preset and persona fallback rules are on `removeModelPreset` and `removePersona`.
  Reordering keeps the selected id.
- A deletion leaves chat bindings unchanged. The binding display shows the missing record and sending requires a
  replacement. Preset and persona deletion confirmations use `chatsBoundTo`.
- A catalog delete captures `recordValueIdentity` before confirmation and passes it to `removeModule`. The same wrapper
  can point to a replacement by the time the dialog resolves, so an id or wrapper alone cannot identify the row.

## State

### Database

- `Database` is the flat compatibility shape in `shared/database.ts`; its fields' stored kinds are mapped under
  [Resources](#resources). `globalChatVariables` remains a read-only legacy toggle fallback.
- Shared `character`/`groupChat` shapes retain `chats` and `chatPage` for server job projections, cards, and plugin
  snapshots; `ClientCharacter`/`ClientGroup` in `characterStore.svelte.ts` omit them, so records hold no chats. A group
  has `type: 'group'` and member ids in `characters`, and stays an
  [archived record](characters-modules.md#archived-groups).
- The server owns `character.trashTime`. `ownCharacterTrashTime` in `server/src/data/resourceStore.ts` keeps the stored
  mark on every ordinary write, and `canonicalCharacter` in `src/ts/storage/resourceSync.svelte.ts` resets a local
  change to the held mark. Trash, restore, permanent delete and the purge are their own
  [requests](resource-sync.md#character-trash) and [server routes](server-resources.md#character-trash-store-side).
- `pluginCustomStorage` (custom `setDatabase` keys, reserved plugin storage dictionaries): the
  `src/ts/storage/pluginStorageStore.svelte.ts` module header, [plugins State](plugin-sandbox.md#state).

### Device caches

The browser keeps both rebuildable caches and original device data. In particular, composer rows and eligible unsaved
changes live in the [draft journal](draft-recovery.md). Server snapshots and file backups omit them.

- `hypaVector` (LocalForage): embeddings of the browser's `HypaProcesser`, by text and model, for file attachments,
  graph memory, the embedding playground, and the HypaV3 modal.
- `tfCache` (Cache API): downloaded Transformers.js model files (`src/ts/process/transformers.ts` header). An imported
  VITS model is server assets mapped in `character.vits`, registered from `CharConfig.svelte`
  ([VITS import](media-aux.md#coupling)).
- `LLMTranslateCache` (LocalForage): translation cache. See [translation state](translation.md#state) and
  `clearLLMCache` in `src/ts/translator/translator.ts`.
- `localStorage`: `risu-selection`, `risu-selected-chats`, the plugin `SafeLocalStorage` (`safe_plugin_*`, documented to
  plugins as device-specific), and the device link preferences. Folder fold state
  (`src/ts/gui/itemFolderFold.svelte.ts`) and the character catalog sort (`src/lib/Others/characterCatalog.ts`) stay on
  the device too.
- `sessionStorage`: `risu-selection`, `risu-generation-client` and `risu-generation-jobs` (a reloaded tab reattaches:
  `resumeServerJobs`), `risu-generation-client-claim` (a copied session gets a new id). Remote Host keeps its unfinished
  command identities there for recovery after reload ([network jobs](network-jobs.md#remote-send)).
- `risu-transform-results` (IndexedDB): confirmed message display transform text by tab identity, tagged with the
  database epoch, shared by the origin's tabs and bounded to 2,048 rows / 8 MiB. `src/ts/parser/transformResults.ts`
  owns it ([caches](cbs-rendering/transforms.md#caches)). Rows belong to one epoch, at most four epochs are kept, and it
  never holds emotions.
- `DPoPDB` (IndexedDB): this browser's non-extractable auth key pair, written and read by `src/ts/storage/serverAuth.ts`
  through the `src/ts/util.ts` keypair store ([global-api](global-api.md#utilts)) and read by `public/sw.js`.

### Chat fields

- `ChatMeta` in `shared/chats.ts` derives from `Chat` in `shared/database.ts`. Read `normalizeChatMeta` in
  `server/src/data/chats.ts` for write defaults. See [translation state](translation.md#state) for translation fields.
- Tables classify every metadata field: `CHECKPOINT_CHAT_FIELDS` (capture, keep the current value on a checkpoint load,
  or split), `SETTINGS_COPY_CHAT_FIELDS` in `src/ts/storage/chatSettingsCopy.ts` (the chat row's settings-only copy),
  and `METATRON_CHAT_FIELDS` in `server/src/data/upstream/exportDatabase.ts` (stripped on upstream export). Summaries
  carry only what `summaryFields` in `server/src/data/chatStore.ts` projects.
- Memory preferences and `memoryTrimAck` appear in [chat summaries](chat-store.md#summaries-and-refresh).
  [Memory state](memory.md#state) covers inheritance and upstream export.
- Readers default absent `loreOverrides` to an empty list. `normalizeChatMeta` validates with `assertLoreOverrides` and
  keeps the first override per entry id, matching the merge. Upstream import drops a refused value and keeps the chat.
  The transform cache key includes the list.
- `draftHookId` uses `draftHookOf` in `shared/inputHooks.ts`, so deleting a hook sweeps no chat. A fresh chat has no
  hook. Copies, branches, and chat imports carry the id.
- `Chat.loreBudgetWarnOff` is an optional boolean. The meter and send stop honor `true`, and the UI unsets it to restore
  warnings. Copies and chat imports carry it.
- `Chat.firstMessageDisabled` is an optional boolean that `normalizeChatMeta` type-checks. Checkpoints capture it and
  the settings-only copy carries it. When it is `true`, prompt assembly, memory tasks, and Structured Memory leave out
  the greeting ([assembly](server-generation.md#prompt-job-execution), [memory](memory.md#memory-writes),
  [citations](structured-memory/records.md#invariants)).
- For `oocLog` merge and first-answer rules see [Map merges](chat-store.md#map-merges). `shared/ooc.ts` defines the
  limits and validators shared by imports and server writes. A branch drops the log and segment.
- `Chat.memos` is an optional map of `ChatMemo` records kept outside summaries. A full copy or branch carries the map.
  See [memo writes](chat-store.md#map-merges), [checkpoints](chat-store.md#chat-checkpoints), and
  [chat exports](characters-modules.md#chat-exports).
- `chatMemosError` in `shared/chatMemos.ts` owns entry validation. The panel and add action cap new cards at
  `MAX_CHAT_MEMOS`. The shared validator has no map-size cap, so concurrent additions and imports can retain more. Chat
  imports and snapshot reads recover legacy cards one by one through `normalizeLegacyChatMemos`.
- An interactive chat window omits `memos` and `oocLog` until a panel loads them. See
  [Selection](chat-store.md#selection).
- `isStreaming`/`activeStreamingDisplayOptimizationMode` remain in the type for old data, never stored; a chat's
  streaming message is its `streamingEntry`.
- For the settings-only copy, `SideChatList.svelte` supplies the owner's opening messages and uses `createChat`, so the
  copy inherits no memory records.

### Chat binding

- `bindedPersona`, `promptPresetId`, `modelPresetId`, and `bindingReview` travel in chat summaries. Use `chatBinding`
  for sends, `chatDisplayIds` for rendering, and `chatBindingPatch` for writes. The first calls `resolveChatBinding` in
  `shared/chatBinding.ts`. The others document display fallback and metadata patching.
- The binding panel's pickers name a chat. Settings, their lists, and Ctrl+1..9 select for the tab. Use the explicit
  `target` in `pickBinding` (`src/ts/storage/chatBindingPick.ts`), which refuses a stale picker when the chat is in the
  [Trash](chat-store.md#chat-trash) or gone.
- Chat-side readers use the active family of `settingsViews.svelte.ts`. The chat store registers the binding source with
  `setOpenChatBindingSource`, using summary fields while the chat loads. The settings screen uses the edited family over
  the tab's selection. Its writes have no first-record fallback.
- Read `initialChatBinding` and `importedChatBinding` in `src/ts/storage/chatBinding.svelte.ts` for fresh and imported
  chats. A full copy or branch keeps its source's binding. Plugin writes preserve the four fields through
  `pluginPreservedChatKeys` ([plugin write rules](plugin-data-access.md#gotchas)).

### Chat toggles

- `GLGlobalVariables`: the chat's variable overrides, prompt toggles included (`toggle_<key>` → string), not a summary
  field. `setChatToggle` merges one entry (`mergeChatMeta`), only while loaded and only when the stored value changes. A
  plugin chat result can merge any key, and `resolveGlobalChatVar` takes overrides without the toggle prefix too.
- `initialChatToggles` in `src/ts/toggles/chatToggles.svelte.ts` documents what a new chat inherits. Opening a chat or
  mounting the panel writes no defaults.
- Checkpoint loads use the `GLGlobalVariables` split defined in `shared/chatCheckpoints.ts`.
- `Chat.togglePresetId` is outside the summary, metadata merge keys, and the transform key's metadata digest. A saved
  change still moves the chat revision, so transform results that read the transcript or a clock miss. See
  `importedChatTogglePreset` for link validation on import. Imported toggle values stay as sent.
- `togglePresets.svelte.ts`: chat operations require `findChat(ref)`; overwrite replaces both maps to drop stale keys.
  Apply projects only defined keys (`toggleValuesForChat`), defaults missing or incompatible values, merges only entries
  whose raw values differ, then links; the two unsent writes coalesce. Never replace the whole map.

### Messages

- `Message` is defined in `shared/database.ts`; `chatId` is its stable per-chat id, assigned by the module.
- `generationInfo.context` (`ContextReport`) travels with the stored message in checkpoints, exports, and backups. A
  full generation write can set it. A `setText` or `patchText` write, including a text-only generation patch, keeps the
  stored report.
- `parseContextReport` defines which stored reports a reader accepts. For report fields and budgeting see the
  [chat pipeline](chat-pipeline.md#context-report) and [Structured Memory](structured-memory/README.md).
- `candidates`, `selected`, `candidatesRevision`, `scriptstateCheckpoint` (`shared/rerollCandidates.ts`): a reply's
  alternatives, its own fields the selected one's. Op writes refuse a bad field; imports and reads drop it. The store
  owns `candidatesRevision`; an append clears other checkpoints.

## Coupling

- [Resource sync](resource-sync.md#coupling) owns save and mirror application.
  [Plugin data access](plugin-data-access.md) owns plugin projections and writes. [MCP](mcp.md#state) owns refresh
  tokens and tool call records.
- For detached character and chat exports see `src/ts/characterCards.ts` and
  [chat exports](characters-modules.md#chat-exports).

## Invariants

- `installBootRecords` installs server-normalized settings without client defaults or legacy-key cleanup. A leftover
  `pluginCustomStorage._coldplugin` key is kept as data. Initialize nested parents before assigning children (`??=`).
- Each `Database` field has one owner in the partition in `shared/sections.ts`: stored, forwarded, or dropped. Boot,
  record views, projections, and `applyToMirror` use the maps. Use the [setting recipe](#recipes) to update a field and
  its owning normalizer together.
- Register a new kind in `server/src/data/kinds.ts` and `shared/resources.ts` (`RESOURCE_KIND`,
  `BOOT_CACHE_ELIGIBILITY`). A singleton settings collection uses `COLLECTION_KIND`, `COLLECTION_FIELDS`, and a policy
  in `src/ts/storage/recordMerge.ts`. Add a `COLLECTION_SELECTION_FIELDS` entry if it carries a selected id. Kinds
  outside these generic settings maps need explicit boot and sync handling. Every job-scope kind also needs a
  `DISPLAY_KIND_CLASSIFICATION` entry ([transform keys](cbs-rendering/transforms.md#recipes)).
- A section or settings collection's projection must equal the server's normalized text for an unchanged record
  (`normalize(project(assemble(normalized))) === normalized`); otherwise every boot writes it. So the client applies no
  default to those fields, and boot code must not rewrite them.
- The tab and server share `normalizeCharacter` in `shared/characters.ts`. The tab uses it at admission
  (`prepareNewCharacter`), whole replacement (`replaceCharacterFields`), and save projection (`canonicalCharacter`). The
  server uses it on writes and in its normalization pass. Changes to fields read by value must also update
  `CHARACTER_SHAPE_FIELDS` for the save projection.
- No default is applied at boot or on selection. Neither selection nor an ordinary send writes `lastInteraction` or
  moves the character revision. The trim question's memory answer writes only the chat.
- Every write of a character's own fields is saved, whichever character is selected. Change membership through
  `characterStore.svelte.ts`, including `addPreparedCharacters` for a batch. A `chaId` never changes.
- Settings and character writes through views and wrappers queue their own saves. Read the
  [wrapper contract](#record-wrappers) for `batchRecordWrites` and the distinction between local writes and
  installation.
- Preserve [logical asset keys](assets.md#invariants).
- Add a prompt preset field to `botPreset` and `PRESET_DEFAULTS`. The shared partition and `normalizePreset` follow the
  defaults table. Read `kindsWithoutDefault` and `PRESET_NULLABLE_FIELDS` in `shared/presets.ts` for optional and
  nullable values.
- Every preset of each kind and every persona carries an `id`, assigned synchronously at creation (`normalizePreset`,
  `newPersonaId`, `createTranslatorPreset`, `createHypaV3Preset`, `createTogglePreset`). Copies and imports get fresh
  ids; the `.risup`, `.risutl`, and HypaV3 JSON exports carry none.
- Keep credentials out of preset/profile records and exports. Provider default credentials and named key values live in
  `llmSecrets`, while profiles refer to a named key by id. The server normalizers remove legacy credential fields.
  `downloadPreset` exports the preset's field lists. See [credential binding](llm-credentials.md#credentials).
- `exportAsDataset` does no redaction. `buildSettingsReport` removes approved CSS import hosts and request header
  overrides and masks URL credentials in retained top-level endpoint settings. When a new setting holds free text or
  identifies a person or service, review `buildSettingsReport` and `REPORT_REMOVED_KEYS` in
  `src/ts/storage/snapshots.svelte.ts`.
- Compatibility rule: data in an upstream RisuAI format is owed a one-way migration into the current store: an upstream
  `.bin` backup (`database.risudat`, its cold-storage records and assets) and an older metatron backup holding
  `database.risudat`. That file is upstream's legacy MessagePack save or the block save; both import, and a live block
  save whose data lies outside the file is refused (`server/src/data/upstream/risuSave.ts`).
- Formats metatron created during its own implementation phases are owed none: the version-1 and version-2 resource
  stores, fields and records marked "alpha, no migration", the removed browser stores. Those are refused or ignored,
  with a message where the user sees one, and changing them needs no converter.

## Recipes

- Add a persisted setting:
  1. Add the field to `Database` in `shared/database.ts`.
  2. Give it its place in `shared/sections.ts` (`SECTION_FIELDS`, a collection, or a preset field in `PRESET_DEFAULTS`).
  3. A section field gets its JSON kind and fresh-boot default in its `SectionSpec` (`server/src/data/normalize/`; the
     type makes a missing entry an error), and any migration there; a preset field its default in `PRESET_DEFAULTS`.
  4. A field upstream lacks goes into `METATRON_ONLY_SETTINGS`
     ([upstream export](backup-sync-hub.md#upstream-database-export)). Review `REPORT_REMOVED_KEYS` (see
     [Invariants](#invariants)).
  5. Verify: a fresh server shows the default, the value survives a reload, and an idle reload writes nothing.
- Add a collection with its own resource: see [Invariants](#invariants) and steps 4 and 5 above. Verify a save, a
  reload, a two-tab conflict, and a backup round trip.
- Add chat metadata: start with `Chat` and `ChatMeta`. Classify the field in `CHECKPOINT_CHAT_FIELDS` and
  `SETTINGS_COPY_CHAT_FIELDS`. Check server summary projection, plugin writes, and
  [upstream interchange](backup-sync-hub.md#recipes).
- Move more browser-local user data to the server: add a step to `importBrowserLocalData` and follow the
  [verification order](#browser-local-import).
- Change the asset backend: see the [asset client](assets.md#asset-client) and
  [server file layout](self-host-server.md#user-files).

## Tests

- Focused: `pnpm --silent test:agent records settingsViews presetViews characterStore collectionStore bootSnapshot`.
- Chat bindings and toggles: `pnpm --silent test:agent chatBinding chatToggles togglePresets togglePresetValues`.
- Browser-local import, sign-in, and copied chat settings:
  `pnpm --silent test:agent browserLocalImport serverAuth chatSettingsCopy`.
- Credential queue and summary preview: `pnpm --silent test:agent src/ts/storage/tests/llmSecrets shared/chats.test`.
- `src/ts/storage/tests/mutationStoresHarness.ts` boots mutation tests through `installBootRecords` against
  [`StoreBackedServer`](resource-sync.md#tests).
- `src/ts/storage/tests/installFlatDatabase.ts` installs flat fixtures into the records. `installFlatDatabaseWithChats`
  also assembles legacy chats.
- `src/ts/storage/tests/reactiveProbe.svelte.ts` checks tracked reads and untracked writes with runes.
- `src/ts/storage/tests/derivedProbe.svelte.ts` runs a callback as a `$derived` body.
- `src/ts/storage/tests/bootSnapshot.test.ts` pins server-normalized defaults. For an intentional change, update the
  normalizer or `PRESET_DEFAULTS` together with the [boot fixture](../../src/ts/storage/tests/fixtures/boot/README.md).
- `src/ts/storage/tests/presetIds.test.ts` checks preset interchange against a pre-normalization reader.
  `src/ts/storage/tests/settingsViews.test.ts` checks projections against the shared partition.
- `slow`: two timed comparisons in `src/ts/storage/tests/projectionBindings.test.ts`.
- `e2e`: `e2e/0-idleReload.spec.ts`, `e2e/settingsPages.spec.ts`, `e2e/recordsCharacters.spec.ts`,
  `e2e/presetSelection.spec.ts`, `e2e/personaBinding.spec.ts`, and `e2e/chatBinding.spec.ts`.
- For order repair across boots and delayed reads, run
  `pnpm --silent test:agent bootstrap.journalRecovery characterOrderRepair`. For report redaction, run
  `pnpm --silent test:agent snapshots`.
- Not tested: a timing bound for a lorebook drag or preset reorder in the automated suite. The slow prototype comparison
  times both. Real UI measurements use `util/playwright/measureRecords.mjs` and `util/playwright/measureCharacters.mjs`
  manually.
- Not tested: the epoch checks in `dataHealthClient.ts`. `StorageHealth.test.ts` mocks the module.

## Known Hazards

### Limitations

- A browser's LocalForage `mcp-tool-calls` store is never read: a tool call remembered only there does not resolve
  (`chat.toolCalls` holds them). Decision: owed no migration ([compatibility rule](#invariants)).
- The section normalizers apply fresh-boot defaults with no cross-section migration: a root `formatversion` is dropped,
  and `providers.loreBookToken` takes its default (8000), not a value derived from older data. Decision: owed no
  migration ([compatibility rule](#invariants)).
- A value that passes the tab's checks can still be normalized on the server. The tab then holds its own value until a
  reload or later server copy. Decision: an accepted limit (`collectionStore.svelte.ts` header).
- Two tabs counting at once in `incrementStatic` take the ordinary conflict path,
  [merged](resource-sync.md#record-merge) as a best-effort count. Decision: a whole-record write, not an atomic counter
  (`incrementStatic`).
- A dangling id that no repair remembers stays hidden in the order until the next boot. Decision: unknown ids keep their
  place, since another tab's order can arrive before its characters (`checkCharOrder`).
- A folder this tab chose for its new character is lost with a discarded order write. The remote repair appends at the
  root. For failed reads and retries, see the entrypoint's comment. Decision: the repair only adds
  (`queueRemoteCharOrderRepair`).
- A character another client trashes or deletes between the remote repair's read and its order write, with no order
  change, can be appended at the root as a hidden id. The sidebar and pins skip it; the next local add, remove, restore
  or reorder (`checkCharOrder`) or the next boot repair removes it. Decision: owner, 2026-11-22: kept, since a cleanup
  in every tab that learns of the trash raced other tabs' order writes.
- The browser-local import has no cross-tab lock: a change another tab lands between `removeIfUnchanged`'s comparison
  and its deletion is lost. Decision: owner, 2026-11-10 (known-issues review): the import is one-time.

### Gotchas

- `replaceCharacterAt` in `characterStore.svelte.ts` has only test callers. Plugin character writes go through
  `reconcileCharacterFields` with a read token, or `replaceCharacterFields` on the legacy path.
- Plugin removal removes the row, through the [atomic uninstall](resource-sync.md#plugin-uninstall) when exactly one row
  has the name. Only when no row with that name remains does a separate ordinary write drop it from `pluginFolders`. If
  that write is lost, a plugin installed later under the same name joins the old folder.
- `setCharacterOrder` in `collectionStore.svelte.ts` refuses a folder without a `data` list. `checkCharOrder` documents
  how repair handles a missing list or a folder emptied by filtering.
- A server job's MCP login writes `authRefreshes` through `refreshChanges` in `server/src/mcp/registry.ts`. The feed
  announces the revision for a read. Job hydration omits this kind. A concurrent tab save of the list can lose its
  addition on conflict and require another login. See [MCP limitations](mcp.md#limitations).
- The sidebar hides a held deletion or trash at once, resolving only own ids; its drag targets use persisted order
  positions, hidden slots included.
- Reads resolve through the wrappers on each access. In large lists a bulk writer changes the list in one write to limit
  re-renders ([measurements](../reports/measurements/client/projection-bindings-2026-10-04.md)).
- With large plugin data a warm boot's answer is mostly `plugins` and `pluginStorage`, which stay out of the boot cache
  ([measurements](../reports/measurements/client/boot-measurements-2026-10-29.md)).
